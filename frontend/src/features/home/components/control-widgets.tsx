"use client";
/**
 * Home widgets from Activity tracking (M4).
 * Live (HOME_LIVE) each takes its slice of GET /dashboard/home; in the demo each reads its module's own hooks.
 */
import Link from "next/link";
import { Radio, ShieldAlert } from "lucide-react";
import { StatusBadge } from "@/components/shared/chips";
import { EmpChip } from "@/components/shared/emp-chip";
import { useOnlineNow, useSecurityAlerts } from "@/features/activity/hooks";
import type { OnlineSession, SecurityAlert } from "@/features/activity/types";
import { formatRelative } from "@/lib/dates";
import { cn } from "@/lib/utils";
import type { HomeDataOf } from "../home-data";
import { HOME_LIVE } from "../live";
import { cardFrame, LiveSlot } from "./live-slot";
import { Widget, WidgetEmpty, WidgetSkeleton } from "./widget";

/* ------------------------------------------------------------------ security alerts */

const NO_ALERTS = "No open alerts.";

const alertsCard = (open: number) => ({ title: "Security alerts", icon: <ShieldAlert />, href: "/activity?tab=alerts", linkLabel: open ? `All ${open}` : "Open" });

type AlertLine = Pick<SecurityAlert, "id" | "rule" | "severity" | "details" | "at">;

function AlertList({ alerts }: { alerts: AlertLine[] }) {
  if (!alerts.length) return <WidgetEmpty>{NO_ALERTS}</WidgetEmpty>;
  return (
    <ul className="-mx-2 grid">
      {alerts.slice(0, 4).map((a) => (
        <li key={a.id}>
          <Link href="/activity?tab=alerts" className="flex items-start gap-3 rounded-lg px-2 py-2 transition hover:bg-muted">
            <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", a.severity === "high" ? "bg-danger" : a.severity === "medium" ? "bg-warning" : "bg-info")} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium">{a.rule}</span>
              <span className="block truncate text-[12px] text-muted-foreground">{a.details}</span>
            </span>
            <span className="shrink-0 text-[11.5px] text-muted-foreground">{formatRelative(a.at)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Live: the last check of the audit log's chain. A broken chain stands out. */
function ChainLine({ chain }: { chain: HomeDataOf<"security_alerts">["chain"] }) {
  if (!chain) return null;
  const when = chain.checkedAt ? ` · checked ${formatRelative(chain.checkedAt)}` : "";
  return (
    <p className={cn("mt-2 text-[12px]", chain.status === "broken" ? "font-semibold text-danger" : "text-muted-foreground")} role={chain.status === "broken" ? "alert" : undefined}>
      {chain.status === "broken" ? "Audit log check failed" : chain.status === "ok" ? "Audit log check passed" : "Audit log not checked yet"}
      {when}
    </p>
  );
}

export function SecurityAlertsWidget() {
  return HOME_LIVE ? <SecurityAlertsLive /> : <SecurityAlertsDemo />;
}

function SecurityAlertsLive() {
  return (
    <LiveSlot widgetKey="security_alerts" frame={cardFrame(alertsCard(0))} emptyText={NO_ALERTS}>
      {(data) => (
        <Widget {...alertsCard(data.open)}>
          <AlertList alerts={data.items} />
          <ChainLine chain={data.chain} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function SecurityAlertsDemo() {
  const q = useSecurityAlerts("open");
  const alerts = q.data ?? [];
  return <Widget {...alertsCard(alerts.length)}>{q.isPending ? <WidgetSkeleton /> : <AlertList alerts={alerts} />}</Widget>;
}

/* ------------------------------------------------------------------ who's online */

const NOBODY_ONLINE = "Nobody in your scope is online.";
const ONLINE_CARD = { title: "Who's online", icon: <Radio />, href: "/activity?tab=online" };

type OnlineLine = Pick<OnlineSession, "sessionId" | "empId" | "currentScreen" | "state">;

const splitLabel = (rows: OnlineLine[]) => {
  const active = rows.filter((r) => r.state === "active").length;
  return `${active} active · ${rows.length - active} idle`;
};

function OnlineList({ rows }: { rows: OnlineLine[] }) {
  if (!rows.length) return <WidgetEmpty>{NOBODY_ONLINE}</WidgetEmpty>;
  return (
    <ul className="grid gap-2">
      {rows.slice(0, 6).map((r) => (
        <li key={r.sessionId} className="flex items-center justify-between gap-3">
          <EmpChip empId={r.empId} size="sm" subtitle={r.currentScreen} />
          <span className={cn("inline-flex items-center gap-1.5 text-[12px]", r.state === "active" ? "text-foreground" : "text-muted-foreground")}>
            <span className={cn("size-2 rounded-full", r.state === "active" ? "bg-signal animate-pulse-signal" : "bg-muted-foreground/50")} />
            {r.state === "active" ? "Active" : "Idle"}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function OnlineNowWidget() {
  return HOME_LIVE ? <OnlineNowLive /> : <OnlineNowDemo />;
}

function OnlineNowLive() {
  return (
    <LiveSlot widgetKey="online_now" frame={cardFrame(ONLINE_CARD)} emptyText={NOBODY_ONLINE}>
      {(data) => (
        // The home data lists only the first few sessions: with more, active and idle cannot be counted from it, so only the total is said.
        <Widget {...ONLINE_CARD} action={<StatusBadge label={data.total > data.sessions.length ? `${data.total} online` : splitLabel(data.sessions)} tone="signal" />}>
          <OnlineList rows={data.sessions} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function OnlineNowDemo() {
  const q = useOnlineNow();
  const rows = q.data ?? [];
  return (
    <Widget {...ONLINE_CARD} action={!q.isPending && <StatusBadge label={splitLabel(rows)} tone="signal" />}>
      {q.isPending ? <WidgetSkeleton /> : <OnlineList rows={rows} />}
    </Widget>
  );
}
