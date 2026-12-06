"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Ban, CircleAlert, CircleCheck, Coins, Eye, EyeOff, KeyRound, Mail, Pause, Play, Plus, Power, RefreshCw, Settings2, TriangleAlert, UserPlus,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress, Table, TBody, TD, TH, THead, TR } from "@/components/ui/misc";
import { Tip } from "@/components/ui/overlays";
import { PageHeader, SectionTitle } from "@/components/layout/page-header";
import { MakerCheckerNote } from "@/components/shared/approval-relay";
import { RequireAccess } from "@/components/shared/can";
import { FreshnessStamp, StatusBadge } from "@/components/shared/chips";
import { EmpChip } from "@/components/shared/emp-chip";
import { CardsSkeleton, EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { useNow } from "@/hooks/use-now";
import { useCan } from "@/lib/auth/viewer";
import { formatDateTime, formatRelative, formatTime } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { useIntegrationsOverview, useMailboxes, usePauseMailbox, useSyncNow, useSyncRuns, useUnmatched, useUpdateConnection } from "../hooks";
import { creditRunwayDays, rate, sortConnections, toolMeta } from "../logic";
import type { IntegrationAlert, ToolConnection } from "../types";
import { AddApolloAccountDialog } from "./add-apollo-account-dialog";
import { ConnectionBadge, KeyMask, ToolTile } from "./tool-ui";

const failed = (fallback: string) => (e: unknown) => toast.error(e instanceof Error ? e.message : fallback);

export function IntegrationsHealthScreen() {
  return (
    <RequireAccess permission="integrations.view">
      <HealthInner />
    </RequireAccess>
  );
}

function HealthInner() {
  const q = useIntegrationsOverview();
  const canManage = useCan("integrations.manage");
  const [adding, setAdding] = React.useState(false);
  return (
    <>
      <PageHeader
        title="Integrations"
        description="The sales tools Aceva pays for, connected read-only. Work counts sync every 15 to 30 minutes; API keys and mailbox passwords never leave the server."
        seal="highly"
        actions={
          canManage && q.isSuccess ? (
            <Button variant="outline" onClick={() => setAdding(true)}>
              <Plus /> Add Apollo account
            </Button>
          ) : undefined
        }
      />
      {canManage && adding && <AddApolloAccountDialog open onOpenChange={setAdding} />}
      {!canManage && (
        <div className="mb-5">
          <MakerCheckerNote reason="View only. The CTO and the Director manage connections, keys, syncs and user links." />
        </div>
      )}
      {q.isPending ? (
        <CardsSkeleton count={4} className="xl:grid-cols-2" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="grid gap-6">
          {q.data.alerts.length > 0 && <Alerts alerts={q.data.alerts} />}
          <div className="grid gap-5 lg:grid-cols-2">
            {sortConnections(q.data.connections).map((c) => (
              <ToolCard key={c.tool} c={c} />
            ))}
          </div>
          <MailboxesSection />
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <SyncRunsCard />
            <div className="grid content-start gap-5">
              <UnmatchedCard users={q.data.unmatchedUsers} items={q.data.unmatchedItems} />
              <FairUseCard />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function alertHref(a: IntegrationAlert) {
  if (a.kind === "unlinked_user") return `/integrations/${a.tool}?step=users`;
  if (a.tool === "mailboxes") return "/integrations/mailboxes?step=mailboxes";
  return `/integrations/${a.tool}`;
}

function Alerts({ alerts }: { alerts: IntegrationAlert[] }) {
  return (
    <ul className="grid gap-2" aria-label="Connection alerts">
      {alerts.map((a) => (
        <li key={a.id} className={cn("flex items-start gap-3 rounded-xl border px-4 py-3", a.severity === "danger" ? "border-danger/35 bg-danger/8" : "border-warning/40 bg-warning/10")}>
          {a.severity === "danger" ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[oklch(0.6_0.14_70)]" />}
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] font-medium">{a.title}</p>
            <p className="text-[12.5px] text-muted-foreground">{a.detail}</p>
          </div>
          <Button asChild size="sm" variant="ghost">
            <Link href={alertHref(a)}>Open</Link>
          </Button>
        </li>
      ))}
    </ul>
  );
}

function ToolCard({ c }: { c: ToolConnection }) {
  const m = toolMeta(c.tool, c.displayName);
  const canManage = useCan("integrations.manage");
  const sync = useSyncNow();
  const update = useUpdateConnection();
  const connected = c.status !== "not_connected";
  const on = c.status === "working" || c.status === "failing";
  const runway = c.creditsRunwayDays ?? creditRunwayDays(c);
  const now = useNow(60_000);
  const rotationDue = !!c.keyRotationDueAt && now > 0 && new Date(c.keyRotationDueAt).getTime() <= now;
  const lowCredits = c.creditAlertAt !== undefined && c.creditsLeft !== undefined && c.creditsLeft <= c.creditAlertAt * 1.5;

  const setPaused = (paused: boolean) =>
    update.mutate(
      { tool: c.tool, patch: { status: paused ? "paused" : "on" } },
      {
        onSuccess: () => (paused ? toast(`${m.name} paused`, { description: "Numbers from this tool stop updating until you resume it." }) : toast.success(`${m.name} resumed`)),
        onError: failed("Couldn't change the connection."),
      },
    );

  const syncNow = () =>
    sync.mutate(c.tool, {
      onSuccess: (r) =>
        r.failed
          ? toast.error(`${m.name} did not sync`, { description: r.failed })
          : toast.success(`${m.name} synced`, { description: `${r.items} new items. Already-counted items are skipped by their tool ID.` }),
      onError: failed("The sync could not start."),
    });

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex min-w-0 items-center gap-3">
          <ToolTile tool={c.tool} />
          <div className="min-w-0">
            <CardTitle className="truncate">{m.name}</CardTitle>
            {connected ? <FreshnessStamp source="Last sync" at={c.lastSuccessAt} /> : <p className="text-[12px] text-muted-foreground">Not connected</p>}
          </div>
        </div>
        <ConnectionBadge status={c.status} />
      </CardHeader>
      <CardContent className="grid flex-1 content-start gap-4">
        {connected ? (
          <>
            {c.status === "failing" && (
              <p className="rounded-lg border border-danger/35 bg-danger/8 px-3 py-2 text-[12.5px]">
                {c.failingSince ? `Failing since ${formatDateTime(c.failingSince)}. ` : ""}
                {c.lastError ?? "The last sync did not finish."}
              </p>
            )}
            {c.status === "off" && <p className="text-[12.5px] text-muted-foreground">Saved but turned off. Nothing is being counted.</p>}
            {rotationDue && (
              <p className="flex gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px]">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[oklch(0.6_0.14_70)]" /> The {m.name} master key is due to be changed (every 3 months).
              </p>
            )}
            <dl className="grid grid-cols-3 gap-3 text-[12.5px]">
              <div>
                <dt className="text-muted-foreground">Items today</dt>
                <dd className="text-lg font-semibold tabular">{c.itemsToday.toLocaleString()}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Sync every</dt>
                <dd className="text-lg font-semibold tabular">{c.syncEveryMin} min</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{c.tool === "mailboxes" ? "Logins" : "Key"}</dt>
                <dd className="pt-1">{c.tool === "mailboxes" ? <span className="text-[13px]">Encrypted</span> : <KeyMask last4={c.keyLast4} className="text-[13px]" />}</dd>
              </div>
            </dl>
            {c.callsLimit !== undefined && (
              <div className="grid gap-1.5">
                <div className="flex justify-between text-[12px]">
                  <span className="text-muted-foreground">API calls {c.callsWindow}</span>
                  <span className="font-mono tabular">
                    {c.callsUsed ?? 0} of {c.callsLimit}
                  </span>
                </div>
                <Progress value={c.callsUsed ?? 0} max={c.callsLimit} barClassName={(c.callsUsed ?? 0) / c.callsLimit > 0.8 ? "bg-warning" : "bg-zone-control"} />
              </div>
            )}
            {c.tool === "millionverifier" && c.creditsLeft !== undefined && (
              <div className="grid gap-1.5 rounded-lg border border-border bg-muted/40 p-3">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                    <Coins className="size-3.5" /> Credits left
                  </span>
                  <span className={cn("font-mono text-lg font-semibold tabular", lowCredits && "text-[oklch(0.6_0.14_70)]")}>{c.creditsLeft.toLocaleString()}</span>
                </div>
                <Progress value={c.creditsLeft} max={Math.max(c.creditsLeft, (c.creditAlertAt ?? 0) * 3, 1)} barClassName="bg-zone-work" />
                <p className="text-[11.5px] text-muted-foreground">
                  {c.creditsUsedPerDay !== undefined ? `About ${c.creditsUsedPerDay} used a day` : "Use per day not known yet"}
                  {runway !== undefined ? ` · about ${runway} days left` : ""}
                  {c.creditAlertAt !== undefined ? ` · alert below ${c.creditAlertAt.toLocaleString()}` : ""}
                </p>
              </div>
            )}
            {c.tool === "mailboxes" && <p className="text-[12.5px] text-muted-foreground">Read-only IMAP. Only sender, receiver, date and subject are read.</p>}
          </>
        ) : (
          <div className="grid gap-2 text-[13px]">
            <p className="text-muted-foreground">{m.reads}</p>
            {m.advice && (
              <p className="flex gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-[12.5px]">
                <CircleAlert className="mt-0.5 size-4 shrink-0 text-info" /> {m.advice}
              </p>
            )}
          </div>
        )}
      </CardContent>
      <CardFooter className="flex-wrap">
        {connected ? (
          <>
            {canManage && on && (
              <Button size="sm" variant="outline" loading={sync.isPending} onClick={syncNow}>
                <RefreshCw /> Sync now
              </Button>
            )}
            {canManage && on && (
              <Button size="sm" variant="outline" onClick={() => setPaused(true)} loading={update.isPending}>
                <Pause /> Pause
              </Button>
            )}
            {canManage && c.status === "paused" && (
              <Button size="sm" variant="outline" onClick={() => setPaused(false)} loading={update.isPending}>
                <Play /> Resume
              </Button>
            )}
            {canManage && c.status === "off" && (
              <Button asChild size="sm" variant="outline">
                <Link href={`/integrations/${c.tool}?step=schedule`}>
                  <Power /> Turn on
                </Link>
              </Button>
            )}
            {canManage && c.tool !== "mailboxes" && (
              <Button asChild size="sm" variant="ghost">
                <Link href={`/integrations/${c.tool}?step=key`}>
                  <KeyRound /> Change key
                </Link>
              </Button>
            )}
            {canManage && c.tool === "mailboxes" && (
              <Button asChild size="sm" variant="ghost">
                <Link href="/integrations/mailboxes?step=mailboxes">
                  <Mail /> Mailboxes
                </Link>
              </Button>
            )}
            <Button asChild size="sm" variant="ghost" className="ml-auto">
              <Link href={`/integrations/${c.tool}`}>
                <Settings2 /> {canManage ? "Manage" : "View"}
              </Link>
            </Button>
          </>
        ) : (
          <Button asChild size="sm" variant={c.tool === "salesforce" ? "outline" : "default"}>
            <Link href={`/integrations/${c.tool}`}>
              {canManage && c.tool !== "salesforce" ? "Connect" : "View"} {m.name}
            </Link>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

const percent = (part: number, total: number) => (total > 0 ? `${rate(part, total).toFixed(1)}%` : "—");

function MailboxesSection() {
  const q = useMailboxes();
  const pause = usePauseMailbox();
  const canManage = useCan("integrations.manage");
  const limit = q.data?.bounceLimitPct ?? 3;
  return (
    <section>
      <SectionTitle title="Outreach mailboxes and domains" description={`Bounce rate per mailbox and domain. Over ${limit}% of the day's emails, pause the mailbox before the domain's reputation is damaged.`} />
      {q.isPending ? (
        <ListSkeleton rows={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data.mailboxes.length && !q.data.domains.length ? (
        <EmptyState compact icon={<Mail />} title="No outreach mailboxes yet" description="Add a mailbox with its read-only login to count what is sent outside Apollo and to watch bounce rates." />
      ) : (
        <div className="grid gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {q.data.domains.map((d) => (
              <Card key={d.domain} className={cn("px-4 py-3", d.overLimit && "border-danger/40")}>
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate font-mono text-[13px] font-semibold">{d.domain}</p>
                  <Badge tone={d.overLimit ? "danger" : "success"}>{d.overLimit ? `Over ${limit}%` : "Healthy"}</Badge>
                </div>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  {d.mailboxes} {d.mailboxes === 1 ? "mailbox" : "mailboxes"} · today{" "}
                  <span className={cn("font-mono font-semibold tabular", d.overLimit ? "text-danger" : "text-foreground")}>{percent(d.bouncesToday, d.sentToday)}</span> · week{" "}
                  <span className="font-mono tabular">{percent(d.bouncesWeek, d.sentWeek)}</span>
                </p>
              </Card>
            ))}
          </div>
          {q.data.mailboxes.length > 0 && (
            <Card className="overflow-x-auto">
              <Table>
                <THead>
                  <tr>
                    <TH>Mailbox</TH>
                    <TH>Used by</TH>
                    <TH className="text-right">Sent today</TH>
                    <TH className="text-right">Replies</TH>
                    <TH className="text-right">Bounces</TH>
                    <TH className="w-48">Bounce rate today</TH>
                    <TH className="text-right">This week</TH>
                    <TH />
                  </tr>
                </THead>
                <TBody>
                  {q.data.mailboxes.map((mb) => {
                    const pct = rate(mb.bouncesToday, mb.sentToday);
                    const over = !!mb.overLimit;
                    return (
                      <TR key={mb.id} className={cn(mb.paused && "opacity-60")}>
                        <TD className="font-mono text-[12.5px]">
                          {mb.mailbox}
                          {mb.lastError && <span className="block font-sans text-[11.5px] text-danger">{mb.lastError}</span>}
                        </TD>
                        <TD>{mb.ownerEmpId ? <EmpChip empId={mb.ownerEmpId} size="sm" showId={false} /> : "—"}</TD>
                        <TD className="text-right tabular">{mb.sentToday}</TD>
                        <TD className="text-right tabular">{mb.repliesToday}</TD>
                        <TD className={cn("text-right tabular", over && "font-semibold text-danger")}>{mb.bouncesToday}</TD>
                        <TD>
                          <div className="flex items-center gap-2">
                            <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                              <div className={cn("h-full rounded-full", over ? "bg-danger" : "bg-success")} style={{ width: `${Math.min(100, (pct / (limit * 3)) * 100)}%` }} />
                              <span className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: "33.3%" }} aria-hidden />
                            </div>
                            <span className={cn("w-12 text-right font-mono text-[12px] tabular", over && "font-semibold text-danger")}>{percent(mb.bouncesToday, mb.sentToday)}</span>
                          </div>
                        </TD>
                        <TD className="text-right font-mono text-[12px] tabular">{percent(mb.bouncesWeek, mb.sentWeek)}</TD>
                        <TD className="text-right">
                          {mb.paused ? (
                            <span className="inline-flex items-center gap-2">
                              <Badge tone="warning">Paused</Badge>
                              {canManage && (
                                <Button size="sm" variant="ghost" onClick={() => pause.mutate({ id: mb.id, paused: false }, { onSuccess: () => toast.success("Mailbox resumed"), onError: failed("Couldn't resume it.") })}>
                                  Resume
                                </Button>
                              )}
                            </span>
                          ) : (
                            canManage && (
                              <Button
                                size="sm"
                                variant={over ? "destructive" : "ghost"}
                                onClick={() =>
                                  pause.mutate({ id: mb.id, paused: true }, { onSuccess: () => toast(`${mb.mailbox} paused`, { description: "It is no longer read. Also stop sending from it in Apollo." }), onError: failed("Couldn't pause it.") })
                                }
                              >
                                <Ban /> {over ? "Pause this mailbox" : "Pause"}
                              </Button>
                            )
                          )}
                        </TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            </Card>
          )}
        </div>
      )}
    </section>
  );
}

const RESULT = {
  running: { label: "Running", tone: "info" as const },
  ok: { label: "OK", tone: "success" as const },
  retrying: { label: "Retrying", tone: "warning" as const },
  failed: { label: "Failed", tone: "danger" as const },
};
const RETRY_AFTER = ["", "", "after 1 min", "after 5 min", "after 15 min"];

function SyncRunsCard() {
  const q = useSyncRuns();
  const overview = useIntegrationsOverview();
  const teamOf = (tool: ToolConnection["tool"]) => overview.data?.connections.find((c) => c.tool === tool)?.displayName;
  return (
    <Card className="overflow-x-auto">
      <CardHeader>
        <div>
          <CardTitle>Recent sync runs</CardTitle>
          <p className="text-[12.5px] text-muted-foreground">Each run asks only for what changed. Failures retry after 1, 5 and 15 minutes, then the CTO is alerted.</p>
        </div>
      </CardHeader>
      {q.isPending ? (
        <CardContent>
          <ListSkeleton rows={5} />
        </CardContent>
      ) : q.isError ? (
        <CardContent>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </CardContent>
      ) : !q.data.length ? (
        <CardContent>
          <EmptyState compact title="No sync runs yet" />
        </CardContent>
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>Time</TH>
              <TH>Tool</TH>
              <TH className="text-right">New items</TH>
              <TH>Result</TH>
              <TH>Try</TH>
            </tr>
          </THead>
          <TBody>
            {q.data.map((r) => (
              <TR key={r.id}>
                <TD className="font-mono text-[12.5px] tabular">
                  <Tip content={formatRelative(r.startedAt)}>
                    <span>{formatTime(r.startedAt)}</span>
                  </Tip>
                </TD>
                <TD>
                  <span className="flex items-center gap-2">
                    <ToolTile tool={r.tool} size={20} /> {toolMeta(r.tool, teamOf(r.tool)).name}
                  </span>
                </TD>
                <TD className="text-right tabular">
                  {r.items}
                  {(r.duplicates || r.unmatched) ? (
                    <span className="block text-[11px] text-muted-foreground">
                      {[r.duplicates ? `${r.duplicates} already counted` : "", r.unmatched ? `${r.unmatched} waiting` : ""].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </TD>
                <TD>
                  <span className="grid justify-items-start gap-0.5">
                    <StatusBadge label={RESULT[r.result].label} tone={RESULT[r.result].tone} />
                    {r.error && <span className="text-[11.5px] text-muted-foreground">{r.error}</span>}
                  </span>
                </TD>
                <TD className="text-[12px] text-muted-foreground">{r.attempt <= 1 ? "First" : `Retry ${r.attempt - 1} ${RETRY_AFTER[r.attempt] ?? ""}`}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}

function UnmatchedCard({ users, items }: { users: number; items?: number }) {
  const q = useUnmatched();
  const canManage = useCan("integrations.manage");
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Unmatched users</CardTitle>
          <p className="text-[12.5px] text-muted-foreground">
            Activity from a tool user not linked to an Emp-ID waits here and isn&apos;t counted for anyone.{items ? ` ${items} item${items === 1 ? "" : "s"} waiting.` : ""}
          </p>
        </div>
        <Badge tone={users ? "warning" : "success"}>{users}</Badge>
      </CardHeader>
      <CardContent className="grid gap-3">
        {q.data && q.data.length > 0 ? (
          <ul className="grid gap-1.5">
            {q.data.slice(0, 4).map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12.5px]">
                <span className="min-w-0">
                  <span className="font-medium">{u.userName}</span> <span className="text-muted-foreground">· {u.summary}</span>
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{formatRelative(u.at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          !users && (
            <p className="flex items-center gap-2 text-[13px] text-success">
              <CircleCheck className="size-4" /> Every tool user is linked.
            </p>
          )
        )}
        {canManage && users > 0 && (
          <Button asChild size="sm" className="w-fit">
            <Link href="/integrations/apollo?step=users">
              <UserPlus /> Link users
            </Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function FairUseCard() {
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Fair use</CardTitle>
          <p className="text-[12.5px] text-muted-foreground">The connected tools are named in the tracking policy every employee accepts.</p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3 text-[12.5px]">
        <div>
          <p className="mb-1 flex items-center gap-1.5 font-semibold">
            <Eye className="size-3.5 text-seal-own" /> What is read
          </p>
          <p className="text-muted-foreground">Work counts only: what was done, when, and with which lead. Only company accounts on tools Aceva pays for.</p>
        </div>
        <div>
          <p className="mb-1 flex items-center gap-1.5 font-semibold">
            <EyeOff className="size-3.5 text-muted-foreground" /> Never read
          </p>
          <p className="text-muted-foreground">Email text, call recordings, private messages, personal accounts.</p>
        </div>
        <p className="text-muted-foreground">Each salesperson sees their own synced numbers and can flag a wrong count to the sales manager.</p>
      </CardContent>
    </Card>
  );
}
