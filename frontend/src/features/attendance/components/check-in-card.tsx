"use client";
/**
 * Check-in card (spec §9.7): the time, one plain sentence about what you can do now, one button, today's sessions and hours, and the
 * day as a bar. Shares state with the top bar button (check-in-state.ts). Check-in is possible at any time and many times a day
 * (attendance sessions); the official hours only decide late and absent, and give the information line under the message.
 * Exported for the Home dashboard: <CheckInCard /> or <CheckInCard compact />.
 */
import { CalendarHeart, CheckCircle2, Clock, Hourglass, Lock, LogIn, LogOut, Timer, TimerOff, TriangleAlert, WifiOff, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/misc";
import { ErrorState } from "@/components/shared/states";
import { formatTime, formatWeekdayLong } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { useCheckInState, type CheckInState } from "../check-in-state";
import { endLabel, hoursLabel, hoursMinutes, minuteLabel, onTimeUntilLabel, runsPastMidnight, sessionRangeLabel, splitHours, startLabel, type CheckInPhase, type WorkHours } from "../logic";

interface Look {
  icon: LucideIcon;
  /** CSS colour of the left edge and the status icon. */
  color: string;
}

const LOOK: Record<CheckInPhase, Look> = {
  before_hours: { icon: Hourglass, color: "var(--info)" },
  on_time: { icon: LogIn, color: "var(--success)" },
  late: { icon: TriangleAlert, color: "var(--warning)" },
  after_hours: { icon: Clock, color: "var(--warning)" },
  day_off: { icon: CalendarHeart, color: "var(--zone-work)" },
  office_only: { icon: WifiOff, color: "var(--warning)" },
  unavailable: { icon: Lock, color: "var(--muted-foreground)" },
  working: { icon: Timer, color: "var(--zone-work)" },
  done: { icon: CheckCircle2, color: "var(--success)" },
};

/**
 * The day as a bar: the official hours (with the on-time part), each session (time at work; the gaps between sessions are not
 * counted), and where "now" is. Sessions before or after the official hours widen the bar, since check-in is possible at any time.
 */
function DayBar({ state, hours }: { state: CheckInState; hours: WorkHours }) {
  const from = Math.min(hours.start, ...state.segments.map((x) => x.from));
  const to = Math.max(hours.end, ...state.segments.map((x) => x.to), state.openSession ? state.minute : 0);
  const span = Math.max(1, to - from);
  const at = (minute: number) => Math.max(0, Math.min(100, ((minute - from) / span) * 100));
  const showNow = state.minute >= from && state.minute <= to;
  const label = `Official hours ${hoursLabel(hours)}. On time until ${onTimeUntilLabel(hours)}. ${state.segments.length} session${state.segments.length === 1 ? "" : "s"} today.`;
  return (
    <div className="grid gap-1.5">
      <div className="relative h-2.5" role="img" aria-label={label}>
        <div className="absolute inset-0 overflow-hidden rounded-full bg-muted">
          <span className="absolute inset-y-0 bg-foreground/[0.06]" style={{ left: `${at(hours.start)}%`, width: `${at(hours.end) - at(hours.start)}%` }} />
          <span className="absolute inset-y-0 bg-success/35" style={{ left: `${at(hours.start)}%`, width: `${at(hours.start + hours.graceMinutes) - at(hours.start)}%` }} />
          {state.segments.map((x, i) => (
            <span key={i} className="absolute inset-y-0 rounded-full bg-zone-work" style={{ left: `${at(x.from)}%`, width: `${Math.max(0.8, at(x.to) - at(x.from))}%` }} />
          ))}
        </div>
        {showNow && (
          <span className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${at(state.minute)}%` }} aria-hidden />
        )}
      </div>
      <div className="flex justify-between gap-2 text-[12px] font-medium tabular">
        <span>
          {minuteLabel(from)} {from === hours.start && <span className="font-normal text-muted-foreground">official start</span>}
        </span>
        <span className="text-right">
          {minuteLabel(to)} {to === hours.end && <span className="font-normal text-muted-foreground">{runsPastMidnight(hours) ? "official end, next morning" : "official end"}</span>}
        </span>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground" aria-label="Bar key">
        <li className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-foreground/[0.12]" aria-hidden /> Official hours {startLabel(hours)} – {endLabel(hours)}
        </li>
        {hours.graceMinutes > 0 && (
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-success/35" aria-hidden /> On time until {onTimeUntilLabel(hours)}
          </li>
        )}
        {state.segments.length > 0 && (
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-zone-work" aria-hidden /> Your sessions
          </li>
        )}
        {showNow && (
          <li className="flex items-center gap-1.5">
            <span className="h-3 w-0.5 rounded-full bg-foreground" aria-hidden /> Now
          </li>
        )}
      </ul>
    </div>
  );
}

/** Today's sessions (in – out, or "running") and the totals: worked, regular (up to the day's threshold), additional (information only). */
function TodaySessions({ state }: { state: CheckInState }) {
  const threshold = state.hours.thresholdMinutes;
  // While a session runs the totals include it (marked live); otherwise they are the stored totals of the closed sessions.
  const { regular, additional } = state.openSession
    ? splitHours(state.workedMinutes, threshold)
    : { regular: state.hours.regularMinutes, additional: state.hours.additionalMinutes };
  const live = state.openSession ? " (live)" : "";
  return (
    <div className="grid gap-3">
      <div>
        <p className="text-[12px] font-semibold text-muted-foreground">Today&apos;s sessions</p>
        <ol className="mt-1.5 grid gap-1">
          {state.sessions.map((x, i) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-lg bg-muted/60 px-3 py-1.5 text-[13px]">
              <span className="tabular">
                <span className="mr-2 text-muted-foreground">{i + 1}.</span>
                {sessionRangeLabel(x)}
              </span>
              <span className="flex items-center gap-2 text-[12px] text-muted-foreground">
                {x.open ? (
                  <Badge tone="signal" dot>
                    running
                  </Badge>
                ) : x.closeReason === "idle" ? (
                  <Badge tone="info">Checked out automatically</Badge>
                ) : null}
                {x.minutes !== null && <span className="tabular">{hoursMinutes(x.minutes)}</span>}
              </span>
            </li>
          ))}
        </ol>
      </div>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Fact label={`Worked${live}`} value={hoursMinutes(state.workedMinutes)} />
        <Fact label={`Regular (first ${hoursMinutes(threshold)})${live}`} value={hoursMinutes(regular)} />
        <Fact label={`Additional${live} · information only`} value={hoursMinutes(additional)} />
      </dl>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-muted/60 px-3 py-2">
      <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
      <dd className="text-[15px] font-semibold tabular">{value}</dd>
    </div>
  );
}

/** The card's shape while the day's state loads: date line, big clock, status row, button and the working-day bar. */
function CheckInSkeleton({ className }: { className?: string }) {
  return (
    <Card className={cn("h-[230px] overflow-hidden", className)} aria-busy aria-label="Loading check-in">
      <div className="grid gap-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
          <div className="grid min-w-0 flex-1 basis-72 gap-3">
            <Skeleton className="h-3 w-52" />
            <Skeleton className="h-10 w-40" />
            <div className="flex items-center gap-3">
              <Skeleton className="size-10 shrink-0 rounded-full" />
              <div className="grid gap-2">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-3 w-64 max-w-full" />
              </div>
            </div>
          </div>
          <Skeleton className="h-14 w-52 rounded-xl" />
        </div>
        <Skeleton className="h-2 w-full rounded-full" />
      </div>
    </Card>
  );
}

export function CheckInCard({ compact, className }: { compact?: boolean; className?: string }) {
  const { state, error, retry, checkIn, checkOut, checkingIn, checkingOut } = useCheckInState();

  if (error) return <ErrorState error={error} onRetry={retry} />;
  if (!state) return <CheckInSkeleton className={className} />;

  const { phase, message, official: hours } = state;
  const { icon: Icon, color } = LOOK[phase];
  const [clock, period] = formatTime(state.now).split(" ");

  return (
    <Card className={cn("relative overflow-hidden", className)}>
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: color }} aria-hidden />
      <div className={cn("grid gap-5 p-5 sm:p-6", compact && "gap-4 p-4 sm:p-5")}>
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
          <div className="grid min-w-0 flex-1 basis-72 gap-3">
            <div>
              <p className="text-[12.5px] font-medium text-muted-foreground">{formatWeekdayLong(state.now)} · Pakistan time</p>
              <p className={cn("mt-1 font-semibold leading-none tracking-tight tabular", compact ? "text-[30px]" : "text-[40px]")}>
                {clock} <span className="text-[0.45em] font-medium text-muted-foreground">{period}</span>
              </p>
            </div>
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-content-center rounded-full" style={{ color, background: `color-mix(in oklch, ${color} 14%, transparent)` }} aria-hidden>
                <Icon className="size-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-[16px] font-semibold leading-snug" role="status">
                  {message.title}
                </p>
                <p className="mt-0.5 max-w-prose text-[13px] text-muted-foreground">{message.detail}</p>
                {state.infoLine && <p className="mt-1 text-[12px] font-medium text-muted-foreground tabular">{state.infoLine}</p>}
              </div>
            </div>
          </div>

          <div className="flex w-full flex-col items-stretch gap-2 sm:w-60">
            {state.openSession ? (
              <>
                <p className="text-center">
                  <span className="flex items-center justify-center gap-2">
                    <span className="size-2.5 rounded-full bg-signal animate-pulse-signal" aria-hidden />
                    <span className="text-[26px] font-semibold leading-none tabular">{hoursMinutes(state.workedMinutes)}</span>
                  </span>
                  <span className="mt-1 block text-[11.5px] text-muted-foreground">time at work today (live)</span>
                </p>
                <Button size="lg" variant="outline" className="h-12 text-[15px]" onClick={() => void checkOut()} loading={checkingOut} disabled={!state.canCheckOut}>
                  <LogOut /> Check out
                </Button>
              </>
            ) : (
              <>
                {state.sessions.length > 0 && (
                  <p className="text-center">
                    <span className="block text-[26px] font-semibold leading-none tabular">{hoursMinutes(state.workedMinutes)}</span>
                    <span className="mt-1 block text-[11.5px] text-muted-foreground">time at work today</span>
                  </p>
                )}
                <Button
                  size="lg"
                  variant={state.canCheckIn ? (state.sessions.length ? "outline" : "signal") : "secondary"}
                  className="h-12 text-[15px]"
                  disabled={!state.canCheckIn}
                  loading={checkingIn}
                  onClick={() => void checkIn()}
                >
                  {state.canCheckIn ? <LogIn /> : <Lock />} {state.sessions.length ? "Check in again" : "Check in"}
                </Button>
              </>
            )}
            {hours && <p className="text-center text-[11.5px] text-muted-foreground">Official hours: {hoursLabel(hours)}</p>}
          </div>
        </div>

        {hours && <DayBar state={state} hours={hours} />}

        {state.sessions.length > 0 && !compact && <TodaySessions state={state} />}

        {(state.holiday || state.missedCheckout || state.autoCheckouts > 0 || (state.leave && !state.checkIn)) && (
          <div className="flex flex-wrap gap-1.5">
            {state.holiday && (
              <Badge tone="signal">
                <CalendarHeart /> {state.holiday} · public holiday
              </Badge>
            )}
            {state.leave && !state.checkIn && <Badge tone="finance">On leave · {state.leave}</Badge>}
            {state.autoCheckouts > 0 && (
              <Badge tone="info">
                <TimerOff /> Checked out automatically × {state.autoCheckouts}
              </Badge>
            )}
            {state.missedCheckout && <Badge tone="info">Missed check-out · closed by the system</Badge>}
          </div>
        )}
      </div>
    </Card>
  );
}
