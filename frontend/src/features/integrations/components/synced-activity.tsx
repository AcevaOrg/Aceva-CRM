"use client";
/**
 * The sales team's side of Module 16 (live only): how fresh each tool is, a salesperson's synced work of today with
 * "this count is wrong", and the flags waiting for the sales manager (plan §21, fair use).
 */
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import type { SalesToolStatusView, ToolActivityItemView } from "@aceva/contracts";
import { Flag, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FreshnessStamp } from "@/components/shared/chips";
import { useReason } from "@/components/shared/dialogs";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { useViewer } from "@/lib/auth/viewer";
import { formatDateTime, formatTime } from "@/lib/dates";
import { useFlagToolItem, useResolveToolFlag, useToolActivity, useToolFlags, useToolStatus } from "../hooks";
import { ACTIVITY_KIND_TEXT, toolFamily } from "../logic";

const failed = (fallback: string) => (e: unknown) => toast.error(e instanceof Error ? e.message : fallback);
const SHOWN = 8;

/** "Apollo: last updated 2 hours ago", so nobody reads old numbers as today's. */
function Freshness({ status }: { status: SalesToolStatusView }) {
  const synced = [
    { name: "Apollo", s: status.apollo },
    { name: "Mailboxes", s: status.mailboxes },
  ].filter((x) => x.s.connected);
  if (!synced.length && !status.millionverifier.connected) return <p className="text-[12.5px] text-muted-foreground">No sales tool is connected yet. What you log by hand still counts.</p>;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {synced.map((x) => (
        <span key={x.name} className="inline-flex items-center gap-1.5">
          <FreshnessStamp source={x.name} at={x.s.lastSuccessAt ?? undefined} />
          {x.s.failing && <Badge tone="danger">Not syncing</Badge>}
        </span>
      ))}
      {status.millionverifier.connected && (
        <span className="text-[11.5px] text-muted-foreground">
          MillionVerifier{status.millionverifier.creditsLeft !== null ? `: ${status.millionverifier.creditsLeft.toLocaleString()} credits left` : ""}
        </span>
      )}
    </div>
  );
}

/** The page header's stamp on a sales day. */
export function ApolloFreshness() {
  const q = useToolStatus();
  if (!q.data?.apollo.connected) return null;
  return <FreshnessStamp source="Apollo" at={q.data.apollo.lastSuccessAt ?? undefined} />;
}

/** Today's synced work of the signed-in salesperson, or (for the sales manager) of the person being shown. */
export function SyncedActivityCard({ empId, isMe }: { empId: string; isMe: boolean }) {
  const q = useToolActivity(isMe ? undefined : empId);
  const flag = useFlagToolItem();
  const askReason = useReason();
  const [all, setAll] = React.useState(false);

  const report = async (item: ToolActivityItemView) => {
    const reason = await askReason({
      title: "This count is wrong",
      description: `${ACTIVITY_KIND_TEXT[item.kind]} (${toolFamily(item.tool).name}) at ${formatTime(item.at)}. Your sales manager decides whether it stays counted.`,
      confirmLabel: "Send to the sales manager",
      placeholder: "What is wrong with it?",
    });
    if (!reason) return;
    flag.mutate({ itemId: item.id, reason }, { onSuccess: () => toast.success("Sent to your sales manager"), onError: failed("Couldn't send it.") });
  };

  const items = q.data?.items ?? [];
  return (
    <Card>
      <CardHeader>
        <div className="grid gap-1">
          <CardTitle>{isMe ? "Synced from your tools" : "Synced from their tools"}</CardTitle>
          {q.data && <Freshness status={q.data.status} />}
        </div>
        <RefreshCw className="size-4 text-muted-foreground" aria-hidden />
      </CardHeader>
      <CardContent className="grid gap-3">
        {q.isPending ? (
          <ListSkeleton rows={3} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(Object.keys(ACTIVITY_KIND_TEXT) as Array<keyof typeof ACTIVITY_KIND_TEXT>).map((k) => (
                <div key={k} className="rounded-lg border border-border p-2.5">
                  <dt className="text-[11.5px] text-muted-foreground">{ACTIVITY_KIND_TEXT[k]}</dt>
                  <dd className="text-xl font-semibold tabular">{q.data.counts[k]}</dd>
                </div>
              ))}
            </dl>
            {items.length ? (
              <ul className="grid gap-1.5">
                {(all ? items : items.slice(0, SHOWN)).map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/50 px-3 py-2 text-[12.5px]">
                    <span className="font-mono tabular text-muted-foreground">{formatTime(item.at)}</span>
                    <span className={item.excluded ? "line-through opacity-60" : "font-medium"}>{ACTIVITY_KIND_TEXT[item.kind]}</span>
                    <Badge tone="signal">Auto ({item.tool === "mailboxes" ? "Mailbox" : toolFamily(item.tool).name})</Badge>
                    {item.lead && (
                      <Link href={`/sales/leads/${item.lead.id}`} className="truncate hover:underline">
                        {item.lead.fullName}
                      </Link>
                    )}
                    <span className="ml-auto flex items-center gap-2">
                      {item.excluded ? (
                        <Badge tone="outline">Left out</Badge>
                      ) : item.flag?.status === "open" ? (
                        <Badge tone="warning">With the sales manager</Badge>
                      ) : (
                        <>
                          {item.flag?.resolution === "kept" && <Badge tone="outline">Kept</Badge>}
                          {isMe && (
                            <Button size="sm" variant="ghost" onClick={() => report(item)}>
                              <Flag /> This count is wrong
                            </Button>
                          )}
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-muted-foreground">Nothing synced today yet.</p>
            )}
            {items.length > SHOWN && (
              <Button size="sm" variant="ghost" className="w-fit" onClick={() => setAll((v) => !v)}>
                {all ? "Show fewer" : `Show all ${items.length}`}
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Flags waiting for this sales manager. Nothing is shown when there is nothing to decide. */
export function ToolFlagsCard() {
  const viewer = useViewer();
  if (!viewer?.can("sales.targets")) return null;
  return <FlagsInner />;
}

function FlagsInner() {
  const q = useToolFlags();
  const resolve = useResolveToolFlag();
  const askReason = useReason();
  const waiting = (q.data ?? []).filter((f) => f.canResolve);

  const decide = async (flagId: string, resolution: "kept" | "excluded") => {
    const note = await askReason({
      title: resolution === "kept" ? "Keep it counted" : "Leave it out of the counts",
      description: "The note is sent to the salesperson and saved in the audit log.",
      confirmLabel: resolution === "kept" ? "Keep it counted" : "Leave it out",
    });
    if (!note) return;
    resolve.mutate({ flagId, resolution, note }, { onSuccess: () => toast.success("Decided"), onError: failed("Couldn't save the decision.") });
  };

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (q.isPending || !waiting.length) return null;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Synced counts flagged as wrong</CardTitle>
          <p className="text-[12.5px] text-muted-foreground">Keep each count, or leave the item out of it. The synced record itself is never changed.</p>
        </div>
        <Badge tone="warning">{waiting.length}</Badge>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-2">
          {waiting.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium">
                  {f.person.name} <span className="font-mono text-[11.5px] text-muted-foreground">{f.person.empId}</span>
                </p>
                <p className="text-[12.5px] text-muted-foreground">
                  {ACTIVITY_KIND_TEXT[f.item.kind]} ({toolFamily(f.item.tool).name}), {formatDateTime(f.item.at)}
                </p>
                <p className="text-[12.5px]">{f.reason}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => decide(f.id, "kept")}>
                Keep it counted
              </Button>
              <Button size="sm" onClick={() => decide(f.id, "excluded")}>
                Leave it out
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
