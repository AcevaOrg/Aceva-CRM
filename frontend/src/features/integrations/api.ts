/**
 * Module 16 service functions. Live (NEXT_PUBLIC_LIVE_MODULES contains m16; it needs m1, m2 and m15 too) they call the
 * real API (live-api.ts); otherwise they work on the in-browser demo data below. Keys never come back to the browser:
 * only the last 4 characters (plan §21).
 * Access: the CTO and the Director manage connections (integrations.manage): keys, tests, syncs, pauses and user
 * links. The CEO / Founder / Owner views everything (integrations.view) and changes nothing. Sales, Finance and
 * Development have no access. Tool users link only to people in Sales.
 */
import { APOLLO_ACCOUNTS_MAX, createApolloAccountSchema, isApolloTool } from "@aceva/contracts";
import { isLive } from "@/lib/api/http";
import { ApiError, forbidden, mock, notFound } from "@/lib/api/mock";
import { getViewer } from "@/lib/auth/viewer";
import { findEmployee } from "@/lib/directory";
import { uid } from "@/lib/utils";
import { table } from "@/mocks/db";
import { seedConnections, seedMailboxes, seedSyncRuns, seedToolUsers, seedUnmatched } from "@/mocks/seed/integrations";
import { liveIntegrationsApi } from "./live-api";
import { BOUNCE_LIMIT_PCT, buildAlerts, domainStats, rate, toolMeta } from "./logic";
import type { IntegrationsApi, MailboxStat, SyncRun, ToolConnection, ToolId, ToolUserLink, UnmatchedItem } from "./types";

const connections = () => table<ToolConnection>("integrations.connections", seedConnections);
const users = () => table<ToolUserLink>("integrations.users", seedToolUsers);
const runs = () => table<SyncRun>("integrations.runs", seedSyncRuns);
const mailboxes = () => table<MailboxStat>("integrations.mailboxes", seedMailboxes);
const unmatched = () => table<UnmatchedItem>("integrations.unmatched", seedUnmatched);
/** Names of removed Apollo accounts: like the server, a name is never used again. */
const removedApollos = () => table<ToolId>("integrations.removedApollos", () => []);

function requireManage() {
  if (!getViewer().can("integrations.manage")) forbidden("View only. The CTO and the Director manage sales tool connections.");
}
function requireView() {
  if (!getViewer().can("integrations.view")) notFound("Integration");
}
function conn(tool: ToolId) {
  const c = connections().find((x) => x.tool === tool);
  if (!c) notFound("Integration");
  return c;
}
function box(id: string) {
  const m = mailboxes().find((x) => x.id === id);
  if (!m) notFound("Mailbox");
  return m;
}
/** Sales tool accounts only count work for people in Sales, never managers or developers. */
function requireSalesperson(empId: string) {
  const e = findEmployee(empId);
  if (!e || e.status === "left") throw new ApiError("validation", "That Emp-ID doesn't exist.");
  if (e.role !== "sales") throw new ApiError("validation", "Tool users can only be linked to people in Sales.");
}

function unmatchedUserNames() {
  return users()
    .filter((u) => (isApolloTool(u.tool) || u.tool === "mailboxes") && !u.empId && !u.closedAt)
    .map((u) => u.name);
}

/* ---------- Read by other modules in mock mode (Sales) ---------- */

export function apolloLastSyncAt() {
  return connections().find((c) => c.tool === "apollo")?.lastSuccessAt;
}

export function millionVerifierCredits() {
  return connections().find((c) => c.tool === "millionverifier")?.creditsLeft ?? 0;
}

/** Used by Sales → Verify emails: each check costs 1 credit. */
export function consumeMillionVerifierCredits(n: number) {
  const c = connections().find((x) => x.tool === "millionverifier");
  if (!c || c.creditsLeft === undefined) return 0;
  if (c.creditsLeft < n) throw new ApiError("credits", `Only ${c.creditsLeft} MillionVerifier credits left.`);
  c.creditsLeft -= n;
  c.itemsToday += n;
  c.lastSuccessAt = new Date().toISOString();
  runs().unshift({ id: uid("run"), tool: "millionverifier", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), items: n, result: "ok", attempt: 1 });
  return c.creditsLeft;
}

const testedNow = (c: ToolConnection) => {
  c.testedAt = new Date().toISOString();
};

const mockIntegrationsApi: IntegrationsApi = {
  /** GET /integrations */
  overview: () =>
    mock(() => {
      requireView();
      const names = unmatchedUserNames();
      return { connections: connections(), alerts: buildAlerts(connections(), mailboxes(), unmatched(), names.filter((n) => !n.includes("@"))), unmatchedUsers: names.length, unmatchedItems: unmatched().length };
    }),

  /** GET /integrations/:tool */
  get: (tool) =>
    mock(() => {
      requireView();
      return { connection: conn(tool), users: users().filter((u) => u.tool === tool), runs: runs().filter((r) => r.tool === tool).slice(0, 8) };
    }),

  /** POST /integrations/:tool/key (step-up). The key is encrypted at once and never shown again. */
  saveKey: (tool, key) =>
    mock(() => {
      requireManage();
      if (key.trim().length < 10) throw new ApiError("validation", "That doesn't look like a full key.");
      const c = conn(tool);
      c.keyLast4 = key.trim().slice(-4);
      c.testedAt = undefined;
      if (c.status === "not_connected") c.status = "off";
      if (c.status === "failing") {
        c.status = "working";
        c.failingSince = undefined;
        c.lastError = undefined;
      }
      return { keyLast4: c.keyLast4 };
    }, { delay: 500 }),

  /** POST /integrations/apollo-accounts (step-up). Option B: same name rule as the server; it starts with no key, turned off. */
  addApolloAccount: (input) =>
    mock(() => {
      requireManage();
      const parsed = createApolloAccountSchema.safeParse(input);
      if (!parsed.success) throw new ApiError("validation", parsed.error.issues[0]?.message ?? "Check the account name.");
      const tool = `apollo-${parsed.data.label}` as const;
      const apollos = connections().filter((c) => isApolloTool(c.tool));
      if (apollos.some((c) => c.tool === tool) || removedApollos().includes(tool)) throw new ApiError("name_taken", `The name ${tool} is already used. Pick another.`, 409);
      if (apollos.length >= APOLLO_ACCOUNTS_MAX) throw new ApiError("too_many_accounts", `At most ${APOLLO_ACCOUNTS_MAX} Apollo accounts can be connected.`, 409);
      const team = parsed.data.displayName.toLowerCase();
      if (apollos.some((c) => c.displayName?.toLowerCase() === team)) throw new ApiError("team_name_taken", "Another Apollo account already has that team name.", 409);
      const c: ToolConnection = { tool, status: "not_connected", label: toolMeta(tool, parsed.data.displayName).name, displayName: parsed.data.displayName, removable: true, syncEveryMin: 30, itemsToday: 0 };
      connections().push(c);
      return c;
    }, { delay: 500 }),

  /** DELETE /integrations/:tool (step-up). An added Apollo account goes as a whole: key, links and card; its history stays. */
  removeConnection: (tool) =>
    mock(() => {
      requireManage();
      const c = conn(tool);
      if (c.removable) {
        connections().splice(connections().indexOf(c), 1);
        removedApollos().push(tool);
        for (const u of users()) if (u.tool === tool && !u.closedAt) u.closedAt = new Date().toISOString();
        return;
      }
      Object.assign(c, { status: "not_connected", keyLast4: undefined, testedAt: undefined, creditsLeft: undefined, callsUsed: undefined, callsLimit: undefined, failingSince: undefined, lastError: undefined });
    }),

  /** POST /integrations/:tool/test */
  test: (tool) =>
    mock(() => {
      requireManage();
      const c = conn(tool);
      if (!c.keyLast4) return { ok: false, canRead: [], error: "No key saved yet." };
      if (c.keyLast4.toLowerCase().includes("bad")) return { ok: false, canRead: [], error: "The tool rejected the key (401 Unauthorized)." };
      testedNow(c);
      const apollo = ["4 Apollo users", "Sequences and sent emails", "Replies and bounces", "Dialer calls", "New contacts"];
      const canRead: Record<"millionverifier" | "mailboxes" | "hubspot" | "salesforce", string[]> = {
        millionverifier: [`${(c.creditsLeft ?? 0).toLocaleString()} credits on the account`, "Single email checks"],
        mailboxes: ["4 mailboxes on 3 domains", "Sender, receiver, date and subject only"],
        hubspot: ["2 HubSpot owners", "Calls", "Meetings", "New contacts", "Deals (shown only, never counted)"],
        salesforce: ["Leads", "Opportunities", "Activities"],
      };
      return { ok: true, canRead: isApolloTool(tool) ? apollo : canRead[tool as keyof typeof canRead] };
    }, { delay: 900 }),

  /** PUT /integrations/:tool/users/:externalUserId { empId } */
  linkUser: (tool, externalUserId, empId) =>
    mock(() => {
      requireManage();
      const u = users().find((x) => x.tool === tool && x.externalUserId === externalUserId);
      if (!u) notFound("Tool user");
      if (empId) requireSalesperson(empId);
      u.empId = empId ?? undefined;
      if (empId) {
        const list = unmatched();
        for (let i = list.length - 1; i >= 0; i--) if (list[i].externalUserId === externalUserId) list.splice(i, 1);
      }
    }),

  /** PATCH /integrations/:tool { syncEveryMin, status } (turning off needs step-up) */
  update: (tool, patch) =>
    mock(() => {
      requireManage();
      const c = conn(tool);
      if (patch.syncEveryMin) c.syncEveryMin = patch.syncEveryMin;
      if (patch.status === "on") {
        if (tool !== "mailboxes" && !c.keyLast4) throw new ApiError("validation", "Save and test a key first.");
        c.status = "working";
        c.lastSuccessAt = c.lastSuccessAt ?? new Date().toISOString();
        c.connectedBy = c.connectedBy ?? getViewer().employee.empId;
        c.connectedAt = c.connectedAt ?? new Date().toISOString();
      }
      if (patch.status === "paused") c.status = "paused";
      if (patch.status === "off") c.status = "off";
    }),

  /** POST /integrations/:tool/sync-now */
  syncNow: (tool) =>
    mock(() => {
      requireManage();
      const c = conn(tool);
      if (c.status !== "working" && c.status !== "failing") throw new ApiError("validation", `${toolMeta(tool, c.displayName).name} isn't turned on.`);
      const items = isApolloTool(tool) ? 6 + Math.round(Math.random() * 12) : tool === "mailboxes" ? 1 + Math.round(Math.random() * 4) : Math.round(Math.random() * 20);
      const now = new Date().toISOString();
      runs().unshift({ id: uid("run"), tool, startedAt: now, finishedAt: now, items, result: "ok", attempt: 1 });
      c.lastSuccessAt = now;
      c.itemsToday += items;
      if (c.callsUsed !== undefined) c.callsUsed += 3;
      if (c.status === "failing") {
        c.status = "working";
        c.failingSince = undefined;
      }
      return { items };
    }, { delay: 1100 }),

  /** GET /integrations/sync-runs */
  syncRuns: () => mock(() => { requireView(); return runs().slice(0, 15); }),

  /** GET /integrations/mailboxes */
  mailboxes: () =>
    mock(() => {
      requireView();
      const list = mailboxes().map((m) => ({ ...m, overLimit: rate(m.bouncesToday, m.sentToday) > BOUNCE_LIMIT_PCT }));
      const domains = domainStats(list).map((d) => ({ ...d, overLimit: rate(d.bouncesToday, d.sentToday) > BOUNCE_LIMIT_PCT }));
      return { mailboxes: list, domains, bounceLimitPct: BOUNCE_LIMIT_PCT };
    }),

  /** PATCH /integrations/mailboxes/:id { paused } */
  pauseMailbox: (id, paused) =>
    mock(() => {
      requireManage();
      box(id).paused = paused;
    }),

  /** POST /integrations/mailboxes (step-up) */
  addMailbox: (input) =>
    mock(() => {
      requireManage();
      const address = input.address.trim().toLowerCase();
      if (mailboxes().some((m) => m.mailbox === address)) throw new ApiError("mailbox_exists", "This mailbox is already added.");
      if (input.ownerEmpId) requireSalesperson(input.ownerEmpId);
      mailboxes().push({ id: uid("mbx"), mailbox: address, domain: address.split("@")[1] ?? "", imapHost: input.imapHost, ownerEmpId: input.ownerEmpId, sentToday: 0, repliesToday: 0, bouncesToday: 0, sentWeek: 0, bouncesWeek: 0, paused: false });
      const c = conn("mailboxes");
      if (c.status === "not_connected") c.status = "off";
    }, { delay: 500 }),

  setMailboxOwner: (id, empId) =>
    mock(() => {
      requireManage();
      if (empId) requireSalesperson(empId);
      box(id).ownerEmpId = empId ?? undefined;
    }),

  /** PUT /integrations/mailboxes/:id/password (step-up) */
  changeMailboxPassword: (id, _password, imapHost) =>
    mock(() => {
      requireManage();
      if (imapHost) box(id).imapHost = imapHost;
    }, { delay: 500 }),

  /** DELETE /integrations/mailboxes/:id (step-up) */
  removeMailbox: (id) =>
    mock(() => {
      requireManage();
      const list = mailboxes();
      const i = list.findIndex((m) => m.id === id);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) conn("mailboxes").status = "not_connected";
    }),

  /** POST /integrations/mailboxes/:id/test */
  testMailbox: (id) =>
    mock(() => {
      requireManage();
      box(id);
      testedNow(conn("mailboxes"));
      return { ok: true, canRead: ["Inbox (read only)", "Sent mail (read only)", "Sender, receiver, date and subject only; never the message text"] };
    }, { delay: 900 }),

  /** GET /integrations/unmatched */
  unmatched: () => mock(() => { requireView(); return unmatched(); }),
};

export const integrationsApi: IntegrationsApi = isLive("m16") ? liveIntegrationsApi : mockIntegrationsApi;
