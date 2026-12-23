"use client";
/**
 * Home widgets from Attendance & leave (M7) and Performance (M6).
 * Live (HOME_LIVE) each takes its slice of GET /dashboard/home; in the demo each reads its module's own hooks.
 */
import { CalendarDays, Clock, Gauge, TriangleAlert, Users } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/misc";
import { Tip } from "@/components/ui/overlays";
import { StatusBadge } from "@/components/shared/chips";
import { EmpChip } from "@/components/shared/emp-chip";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { CheckInCard as AttendanceCheckInCard } from "@/features/attendance/components/check-in-card";
import { TeamTodayCard as AttendanceTeamTodayCard, TODAY_STATE } from "@/features/attendance/components/team-attendance";
import { useLeaveBalances } from "@/features/attendance/hooks";
import { hoursMinutes, minutesBetween } from "@/features/attendance/logic";
import { ScoreDialOrNone } from "@/features/performance/components/parts";
import { useLatestScorecard, useLivePerformance } from "@/features/performance/hooks";
import { formatMonthKey, formatTime } from "@/lib/dates";
import { minutesLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useHomeSlice, type HomeDataOf } from "../home-data";
import { useRefreshHomeOnCheckChange } from "../hooks";
import { HOME_LIVE } from "../live";
import { cardFrame, LiveSlot } from "./live-slot";
import { Widget, WidgetEmpty, WidgetSkeleton } from "./widget";

/* ------------------------------------------------------------------ check-in */

type CheckInProps = React.ComponentProps<typeof AttendanceCheckInCard>;

export function CheckInCard(props: CheckInProps) {
  return HOME_LIVE ? <CheckInLive {...props} /> : <AttendanceCheckInCard {...props} />;
}

/**
 * The card itself stays Module 7's: its buttons call Module 7, and it reads today's record that the top bar already holds (the home data
 * has no work schedule, which the card needs). The home data decides whether it is shown, and is read again after a check-in or out.
 */
function CheckInLive(props: CheckInProps) {
  const slice = useHomeSlice("check_in");
  useRefreshHomeOnCheckChange();
  const frame = cardFrame({ title: "Today", icon: <Clock /> });
  switch (slice.status) {
    case "hidden":
      return null;
    case "empty":
      return frame(<WidgetEmpty>Nothing to show for today.</WidgetEmpty>, "empty");
    case "unavailable":
      return frame(<WidgetEmpty>{slice.message}</WidgetEmpty>, "unavailable");
    case "error":
      return frame(<ErrorState error={new Error(slice.message)} onRetry={slice.retry} />, "error");
    default:
      // ok, still loading, or the home call failed: checking in does not depend on it.
      return <AttendanceCheckInCard {...props} />;
  }
}

/* ------------------------------------------------------------------ team today */

const TEAM_TODAY_CARD = { title: "My team today", icon: <Users />, href: "/attendance?tab=team" };
const NO_TEAM_TODAY = "People who report to you appear here.";

export function TeamTodayCard() {
  return HOME_LIVE ? <TeamTodayLive /> : <AttendanceTeamTodayCard />;
}

function TeamTodayLive() {
  return (
    <LiveSlot widgetKey="team_today" frame={cardFrame(TEAM_TODAY_CARD)} emptyText={NO_TEAM_TODAY}>
      {(data) => <TeamTodayRows data={data} />}
    </LiveSlot>
  );
}

/** The compact team board of Module 7, drawn from the home data (that board reads its own hooks, so it cannot be handed rows). */
function TeamTodayRows({ data }: { data: HomeDataOf<"team_today"> }) {
  return (
    <Card className="p-4">
      {!data.rows.length ? (
        <EmptyState compact icon={<Users />} title="No team to show" description={NO_TEAM_TODAY} />
      ) : (
        <div className="grid gap-4">
          {!data.workingDay && (
            <p className="rounded-lg border border-signal/60 bg-signal/20 px-3 py-2 text-[12.5px]">Today is not a working day. Check-ins today are optional, their hours are recorded, and nobody is marked late or absent.</p>
          )}
          <ul className="grid gap-2">
            {data.rows.map((r) => (
              <li key={r.empId} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2.5">
                <div className="grid min-w-0 gap-1">
                  <EmpChip empId={r.empId} size="sm" showId={false} />
                  {r.checkIn && <FirstLogin checkIn={r.checkIn} firstLogin={r.firstLogin} />}
                </div>
                <div className="grid shrink-0 justify-items-end gap-1">
                  <StatusBadge
                    {...TODAY_STATE[r.state]}
                    label={r.state === "leave" && r.leaveTypeName ? `${r.leaveTypeName} leave` : r.state === "late" && r.lateMinutes ? `Late ${minutesLabel(r.lateMinutes)}` : TODAY_STATE[r.state].label}
                  />
                  {r.checkIn && (
                    <span className="font-mono text-[11.5px] text-muted-foreground tabular">
                      {formatTime(r.checkIn)}
                      {r.checkOut ? `–${formatTime(r.checkOut)}` : ""}
                    </span>
                  )}
                  {/* Worked minutes of the closed sessions so far (attendance sessions; an older server sends none). */}
                  {!!r.workedMinutes && <span className="text-[11.5px] text-muted-foreground tabular" title="Closed sessions only; an open session is not counted yet">Worked (closed sessions) {hoursMinutes(r.workedMinutes)}</span>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

/** First login next to the check-in; a gap over 30 minutes stands out, as on the attendance screen. */
function FirstLogin({ checkIn, firstLogin }: { checkIn: string; firstLogin: string | null }) {
  const gap = minutesBetween(checkIn, firstLogin ?? undefined);
  if (!firstLogin || gap === null) return <span className="text-[11.5px] text-muted-foreground">No login yet</span>;
  const flag = gap > 30;
  return (
    <Tip content="Minutes between check-in and the first login to the system (from activity tracking).">
      <span tabIndex={0} className={cn("inline-flex items-center gap-1 text-[11.5px] outline-none", flag ? "font-medium text-[oklch(0.58_0.14_65)]" : "text-muted-foreground")}>
        {flag && <TriangleAlert className="size-3" />}
        Login {formatTime(firstLogin)} · {gap >= 0 ? "+" : ""}
        {minutesLabel(gap)}
      </span>
    </Tip>
  );
}

/* ------------------------------------------------------------------ leave */

const LEAVE_CARD = { title: "My leave", icon: <CalendarDays />, href: "/leave", linkLabel: "Request leave", seal: "own" as const };
const NO_LEAVE_TYPES = "No leave types set up yet.";

interface LeaveLine {
  id: string;
  name: string;
  color: string;
  total: number;
  used: number;
  pending: number;
  /** null when the type has no yearly limit. */
  remaining: number | null;
}

function LeaveList({ rows }: { rows: LeaveLine[] }) {
  if (!rows.length) return <WidgetEmpty>{NO_LEAVE_TYPES}</WidgetEmpty>;
  return (
    <ul className="grid gap-3">
      {rows.map((b) => (
        <li key={b.id} className="grid gap-1">
          <div className="flex items-center justify-between text-[13px]">
            <span className="flex items-center gap-2">
              <span className="size-2 rounded-full" style={{ background: b.color }} />
              {b.name}
            </span>
            <span className="text-muted-foreground tabular">
              {b.remaining === null ? `${b.used} used` : `${b.remaining} of ${b.total} left`}
              {b.pending > 0 && ` · ${b.pending} pending`}
            </span>
          </div>
          {b.remaining !== null && <Progress value={b.used + b.pending} max={b.total || 1} barClassName="bg-zone-work" />}
        </li>
      ))}
    </ul>
  );
}

export function LeaveBalanceWidget() {
  return HOME_LIVE ? <LeaveBalanceLive /> : <LeaveBalanceDemo />;
}

function LeaveBalanceLive() {
  return (
    <LiveSlot widgetKey="leave_balance" frame={cardFrame(LEAVE_CARD)} emptyText={NO_LEAVE_TYPES}>
      {(data) => (
        <Widget {...LEAVE_CARD}>
          <LeaveList
            rows={data.balances.map((b, i) => ({
              id: b.leaveTypeId,
              name: b.name,
              color: b.color ?? `var(--chart-${(i % 5) + 1})`,
              total: b.total ?? 0,
              used: b.used,
              pending: b.pending,
              remaining: b.remaining,
            }))}
          />
        </Widget>
      )}
    </LiveSlot>
  );
}

function LeaveBalanceDemo() {
  const q = useLeaveBalances();
  return (
    <Widget {...LEAVE_CARD}>
      {q.isPending ? (
        <WidgetSkeleton rows={3} />
      ) : (
        <LeaveList rows={(q.data ?? []).map((b) => ({ id: b.leaveTypeId, name: b.leaveType.name, color: b.leaveType.color, total: b.total, used: b.used, pending: b.pending, remaining: b.remaining }))} />
      )}
    </Widget>
  );
}

/* ------------------------------------------------------------------ performance */

const NO_FIGURES = "No figures yet this month.";

interface MonthSoFar {
  month: string;
  score: number | null;
  taskCount: number;
  smallSample: boolean;
}

interface LastScorecard {
  id: string;
  month: string;
  score: number | null;
}

const performanceCard = (latest?: LastScorecard | null) => ({
  title: "My performance",
  icon: <Gauge />,
  href: latest ? `/performance/scorecards/${latest.id}` : "/performance",
  linkLabel: latest ? "Latest scorecard" : "Details",
  seal: "own" as const,
});

function PerformanceBody({ month, latest }: { month?: MonthSoFar | null; latest?: LastScorecard | null }) {
  if (!month) return <WidgetEmpty>{NO_FIGURES}</WidgetEmpty>;
  return (
    <div className="flex items-center gap-5">
      <ScoreDialOrNone score={month.score} size={124} />
      <div className="grid gap-1 text-[13px]">
        <p className="font-medium">{formatMonthKey(month.month)} so far</p>
        <p className="text-muted-foreground">
          {month.taskCount} scored task{month.taskCount === 1 ? "" : "s"}
          {month.smallSample && " · small sample, one task can swing it"}
        </p>
        {latest && (
          <p className="text-muted-foreground">
            Last scorecard ({formatMonthKey(latest.month)}): <span className="font-semibold text-foreground tabular">{latest.score === null ? "no score yet" : Math.round(latest.score)}</span>
          </p>
        )}
      </div>
    </div>
  );
}

export function PerformanceWidget() {
  return HOME_LIVE ? <PerformanceLive /> : <PerformanceDemo />;
}

function PerformanceLive() {
  return (
    <LiveSlot widgetKey="my_scorecard" frame={cardFrame(performanceCard())} emptyText={NO_FIGURES}>
      {(data) => (
        <Widget {...performanceCard(data.latest)}>
          <PerformanceBody month={data.live} latest={data.latest} />
        </Widget>
      )}
    </LiveSlot>
  );
}

function PerformanceDemo() {
  const live = useLivePerformance();
  const latest = useLatestScorecard();
  return <Widget {...performanceCard(latest.data)}>{live.isPending ? <WidgetSkeleton rows={3} /> : <PerformanceBody month={live.data} latest={latest.data} />}</Widget>;
}
