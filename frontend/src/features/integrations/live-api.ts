/**
 * Module 16 against the REAL API (NEXT_PUBLIC_LIVE_MODULES contains m16; it needs m1, m2 and m15 live too). Same function
 * names and result shapes as the mock in api.ts. The server decides everything: who may see or change a connection, who a
 * tool user may be linked to, and which changes need "confirm again". No key or password ever comes back.
 */
import type {
  CreateApolloAccountRequest, HubspotDealsView, IntegrationConnectionView, IntegrationOverviewView, IntegrationRunView, IntegrationTestResultView, IntegrationToolDetailView,
  MailboxesView, MailboxView, SalesToolStatusView, ToolActivityFlagView, ToolActivityView, ToolUserView, UnmatchedItemView,
} from "@aceva/contracts";
import { http } from "@/lib/api/http";
import { ACTIVITY_KIND_TEXT } from "./logic";
import type {
  IntegrationsApi, MailboxStat, SyncRun, TestResult, ToolConnection, ToolDetail, ToolId, ToolUserLink, UnmatchedItem,
} from "./types";

const opt = <T>(v: T | null | undefined): T | undefined => v ?? undefined;

export function mapConnection(v: IntegrationConnectionView): ToolConnection {
  return {
    tool: v.tool,
    status: v.status,
    label: v.label,
    displayName: opt(v.displayName),
    removable: v.removable,
    keyLast4: opt(v.keyLast4),
    keySetAt: opt(v.keySetAt),
    keyRotationDueAt: opt(v.keyRotationDueAt),
    testedAt: opt(v.testedAt),
    syncEveryMin: v.syncEveryMin,
    lastSuccessAt: opt(v.lastSuccessAt),
    failingSince: opt(v.failingSince),
    lastError: opt(v.lastError),
    nextSyncAt: opt(v.nextSyncAt),
    itemsToday: v.itemsToday,
    callsUsed: v.callsLimit === null ? undefined : (v.callsUsed ?? 0),
    callsLimit: opt(v.callsLimit),
    // HubSpot's limit is per day; Apollo's is per hour.
    callsWindow: v.callsLimit === null ? undefined : v.tool === "hubspot" ? "today" : "this hour",
    creditsLeft: opt(v.creditsLeft),
    creditAlertAt: opt(v.creditsAlertBelow),
    creditsUsedPerDay: opt(v.creditsUsedPerDay),
    creditsRunwayDays: opt(v.creditsRunwayDays),
    connectedBy: v.connectedBy ? `${v.connectedBy.name} (${v.connectedBy.empId})` : undefined,
    connectedAt: opt(v.connectedAt),
  };
}

export function mapRun(v: IntegrationRunView): SyncRun {
  return {
    id: v.id,
    tool: v.tool,
    startedAt: v.startedAt,
    finishedAt: opt(v.finishedAt),
    items: v.items,
    duplicates: v.duplicates,
    unmatched: v.unmatched,
    result: v.result,
    attempt: v.attempt,
    error: opt(v.error),
  };
}

export function mapToolUser(v: ToolUserView): ToolUserLink {
  return {
    tool: v.tool,
    externalUserId: v.externalUserId,
    name: v.name,
    email: v.email,
    empId: v.linkedTo?.empId,
    closedAt: opt(v.closedAt),
    gone: v.gone,
    waitingItems: v.waitingItems,
    suggestedEmpId: v.suggestedEmpId ?? undefined,
  };
}

export function mapMailbox(v: MailboxView): MailboxStat {
  return {
    id: v.id,
    mailbox: v.address,
    domain: v.domain,
    imapHost: v.imapHost,
    ownerEmpId: v.owner?.empId,
    sentToday: v.sentToday,
    repliesToday: v.repliesToday,
    bouncesToday: v.bouncesToday,
    sentWeek: v.sentWeek,
    bouncesWeek: v.bouncesWeek,
    paused: v.paused,
    overLimit: v.overLimit,
    lastSuccessAt: opt(v.lastSuccessAt),
    failingSince: opt(v.failingSince),
    lastError: opt(v.lastError),
  };
}

export function mapUnmatched(v: UnmatchedItemView): UnmatchedItem {
  return {
    id: v.id,
    tool: v.tool,
    externalUserId: v.externalUserId,
    userName: v.userName,
    userEmail: v.userEmail || undefined,
    kind: v.kind,
    at: v.at,
    summary: ACTIVITY_KIND_TEXT[v.kind],
  };
}

const mapTest = (v: IntegrationTestResultView): TestResult => ({ ok: v.ok, canRead: v.canRead, cannotRead: v.cannotRead, error: opt(v.error) });

/** Salesforce is not connectable on the server (plan §21): the screens only show the advice. */
const SALESFORCE: ToolConnection = { tool: "salesforce", status: "not_connected", syncEveryMin: 30, itemsToday: 0 };

export const liveIntegrationsApi: IntegrationsApi = {
  /** GET /integrations */
  async overview() {
    const v = await http.get<IntegrationOverviewView>("/integrations");
    return {
      connections: [...v.connections.map(mapConnection), SALESFORCE],
      alerts: v.alerts.map((a) => ({ id: a.id, tool: a.tool, kind: a.kind, severity: a.severity, title: a.title, detail: a.detail })),
      unmatchedUsers: v.unmatchedUsers,
      unmatchedItems: v.unmatchedItems,
    };
  },

  /** GET /integrations/:tool (mailboxes: GET /integrations/mailboxes) */
  async get(tool: ToolId): Promise<ToolDetail> {
    if (tool === "salesforce") return { connection: SALESFORCE, users: [], runs: [] };
    if (tool === "mailboxes") {
      const v = await http.get<MailboxesView>("/integrations/mailboxes");
      return { connection: mapConnection(v.connection), users: [], runs: v.runs.map(mapRun) };
    }
    const v = await http.get<IntegrationToolDetailView>(`/integrations/${tool}`);
    return { connection: mapConnection(v.connection), users: v.users.map(mapToolUser), runs: v.runs.map(mapRun) };
  },

  /** POST /integrations/:tool/key (step-up) */
  async saveKey(tool, key) {
    const v = await http.post<IntegrationConnectionView>(`/integrations/${tool}/key`, { apiKey: key.trim() });
    return { keyLast4: v.keyLast4 ?? "" };
  },

  /** DELETE /integrations/:tool (step-up) */
  async removeConnection(tool) {
    await http.delete(`/integrations/${tool}`);
  },

  /** POST /integrations/apollo-accounts (step-up): Option B, another Apollo account. It starts with no key and turned off. */
  async addApolloAccount(input) {
    const body: CreateApolloAccountRequest = { label: input.label.trim(), displayName: input.displayName.trim() };
    return mapConnection(await http.post<IntegrationConnectionView>("/integrations/apollo-accounts", body));
  },

  /** POST /integrations/:tool/test */
  async test(tool) {
    return mapTest(await http.post<IntegrationTestResultView>(`/integrations/${tool}/test`));
  },

  /** PUT /integrations/:tool/users/:externalUserId */
  async linkUser(tool, externalUserId, empId) {
    await http.put(`/integrations/${tool}/users/${encodeURIComponent(externalUserId)}`, { empId });
  },

  /** PATCH /integrations/:tool (turning off needs step-up) */
  async update(tool, patch) {
    await http.patch(`/integrations/${tool}`, patch);
  },

  /** POST /integrations/:tool/sync-now */
  async syncNow(tool) {
    const run = await http.post<IntegrationRunView>(`/integrations/${tool}/sync-now`);
    return { items: run.items, failed: run.result === "ok" ? undefined : (run.error ?? "The sync did not finish") };
  },

  /** GET /integrations/sync-runs */
  async syncRuns() {
    return (await http.get<IntegrationRunView[]>("/integrations/sync-runs")).map(mapRun);
  },

  /** GET /integrations/mailboxes */
  async mailboxes() {
    const v = await http.get<MailboxesView>("/integrations/mailboxes");
    return { mailboxes: v.mailboxes.map(mapMailbox), domains: v.domains, bounceLimitPct: v.bounceLimitPct };
  },

  /** PATCH /integrations/mailboxes/:id */
  async pauseMailbox(id, paused) {
    await http.patch(`/integrations/mailboxes/${id}`, { paused });
  },

  /** POST /integrations/mailboxes (step-up) */
  async addMailbox(input) {
    await http.post("/integrations/mailboxes", {
      address: input.address.trim(),
      imapHost: input.imapHost.trim(),
      password: input.password,
      ownerEmpId: input.ownerEmpId || undefined,
    });
  },

  async setMailboxOwner(id, empId) {
    await http.patch(`/integrations/mailboxes/${id}`, { ownerEmpId: empId });
  },

  /** PUT /integrations/mailboxes/:id/password (step-up) */
  async changeMailboxPassword(id, password, imapHost) {
    await http.put(`/integrations/mailboxes/${id}/password`, { password, imapHost: imapHost?.trim() || undefined });
  },

  /** DELETE /integrations/mailboxes/:id (step-up) */
  async removeMailbox(id) {
    await http.delete(`/integrations/mailboxes/${id}`);
  },

  /** POST /integrations/mailboxes/:id/test */
  async testMailbox(id) {
    return mapTest(await http.post<IntegrationTestResultView>(`/integrations/mailboxes/${id}/test`));
  },

  /** GET /integrations/unmatched */
  async unmatched() {
    return (await http.get<UnmatchedItemView[]>("/integrations/unmatched")).map(mapUnmatched);
  },
};

/** The sales team's side (live only): freshness, each person's synced work and the "this count is wrong" flags. */
export const salesToolsApi = {
  status: () => http.get<SalesToolStatusView>("/sales/tool-status"),
  activity: (empId?: string) => http.get<ToolActivityView>("/sales/tool-activity", { empId }),
  hubspotDeals: (empId?: string) => http.get<HubspotDealsView>("/sales/hubspot-deals", { empId }),
  flags: () => http.get<ToolActivityFlagView[]>("/sales/tool-activity/flags", { status: "open" }),
  flag: (itemId: string, reason: string) => http.post<ToolActivityFlagView>(`/sales/tool-activity/${itemId}/flag`, { reason }),
  resolve: (flagId: string, resolution: "kept" | "excluded", note: string) => http.post<ToolActivityFlagView>(`/sales/tool-activity/flags/${flagId}/resolve`, { resolution, note }),
};
