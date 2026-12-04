"use client";
/**
 * Check-in card (spec §9.7): the time, one plain sentence about what you can do now, one button, and the working day as a bar.
 * Shares state with the top bar button (check-in-state.ts). Check-in is only offered inside working hours.
 * Exported for the Home dashboard: <CheckInCard /> or <CheckInCard compact />.
 */
import { CalendarHeart, CheckCircle2, Hourglass, Lock, LogIn, LogOut, Timer, TriangleAlert, WifiOff, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/misc";
import { ErrorState } from "@/components/shared/states";
import { formatTime, formatWeekdayLong } from "@/lib/dates";
import { minutesToHours } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useCheckInState, type CheckInState } from "../check-in-state";
import { canCheckInNow, endLabel, hoursLabel, onTimeUntilLabel, runsPastMidnight, startLabel, type CheckInPhase, type WorkHours } from "../logic";

interface Look {
  icon: LucideIcon;
  /** CSS colour of the left edge and the status icon. */
  color: string;
}

const LOOK: Record<CheckInPhase, Look> = {
  before_hours: { icon: Hourglass, color: "var(--info)" },
  on_time: { icon: LogIn, color: "var(--success)" },
  late: { icon: TriangleAlert, color: "var(--warning)" },
  after_hours: { icon: Lock, color: "var(--muted-foreground)" },
  day_off: { icon: CalendarHeart, color: "var(--zone-work)" },
  office_only: { icon: WifiOff, color: "var(--warning)" },
  unavailable: { icon: Lock, color: "var(--muted-foreground)" },
  working: { icon: Timer, color: "var(--zone-work)" },
  done: { icon: CheckCircle2, color: "var(--success)" },
};

/** The working day from start to end: the on-time window, the time worked, and where "now" is. */
function DayBar({ state, hours }: { state: CheckInState; hours: WorkHours }) {
  const span = Math.max(1, hours.end - hours.start);
  const at = (minute: number) => Math.max(0, Math.min(100, ((minute - hours.start) / span) * 100));
  const workedTo = state.outMinute ?? state.minute;
  const showNow = !state.checkOut && state.minute >= hours.start && state.minute <= hours.end;
  const label = `Working day from ${hoursLabel(hours)}. On time until ${onTimeUntilLabel(hours)}.`;
  return (
    <div className="grid gap-1.5">
      <div className="relative h-2.5" role="img" aria-label={label}>
        <div className="absolute inset-0 overflow-hidden rounded-full bg-muted">
          <span className="absolute inset-y-0 left-0 bg-success/35" style={{ width: `${at(hours.start + hours.graceMinutes)}%` }} />
          {state.inMinute !== null && (
            <span className="absolute inset-y-0 rounded-full bg-zone-work" style={{ left: `${at(state.inMinute)}%`, width: `${Math.max(0.8, at(workedTo) - at(state.inMinute))}%` }} />
          )}
        </div>
        {showNow && (
          <span className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${at(state.minute)}%` }} aria-hidden />
        )}
      </div>
      <div className="flex justify-between gap-2 text-[12px] font-medium tabular">
        <span>
          {startLabel(hours)} <span className="font-normal text-muted-foreground">start</span>
        </span>
        <span className="text-right">
          {endLabel(hours)} <span className="font-normal text-muted-foreground">{runsPastMidnight(hours) ? "end, next morning" : "end"}</span>
        </span>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-muted-foreground" aria-label="Bar key">
        {hours.graceMinutes > 0 && (
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-success/35" aria-hidden /> On time until {onTimeUntilLabel(hours)}
          </li>
        )}
        {state.inMinute !== null && (
          <li className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-zone-work" aria-hidden /> Your time at work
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

  const { phase, message, hours } = state;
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
              </div>
            </div>
          </div>

          <div className="flex w-full flex-col items-stretch gap-2 sm:w-60">
            {phase === "working" ? (
              <>
                <p className="text-center">
                  <span className="flex items-center justify-center gap-2">
                    <span className="size-2.5 rounded-full bg-signal animate-pulse-signal" aria-hidden />
                    <span className="text-[26px] font-semibold leading-none tabular">{minutesToHours(state.workedMinutes)}</span>
                  </span>
                  <span className="mt-1 block text-[11.5px] text-muted-foreground">at work today</span>
                </p>
                <Button size="lg" variant="outline" className="h-12 text-[15px]" onClick={() => void checkOut()} loading={checkingOut}>
                  <LogOut /> Check out
                </Button>
              </>
            ) : phase === "done" ? (
              <p className="text-center">
                <span className="block text-[26px] font-semibold leading-none tabular">{minutesToHours(state.workedMinutes)}</span>
                <span className="mt-1 block text-[11.5px] text-muted-foreground">at work today</span>
              </p>
            ) : (
              <>
                <Button size="lg" variant={canCheckInNow(phase) ? "signal" : "secondary"} className="h-12 text-[15px]" disabled={!canCheckInNow(phase)} loading={checkingIn} onClick={() => void checkIn()}>
                  {canCheckInNow(phase) ? <LogIn /> : <Lock />} Check in
                </Button>
                {hours && (
                  <p className="text-center text-[11.5px] text-muted-foreground">
                    Check-in hours: {hoursLabel(hours)}
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        {hours && !state.dayOff && <DayBar state={state} hours={hours} />}

        {state.checkIn && !compact && (
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Fact label="Checked in" value={formatTime(state.checkIn)} />
            <Fact label="Checked out" value={state.checkOut ? formatTime(state.checkOut) : "Not yet"} />
            <Fact label="Time at work" value={minutesToHours(state.workedMinutes)} />
          </dl>
        )}

        {(state.holiday || state.missedCheckout || (state.leave && !state.checkIn)) && (
          <div className="flex flex-wrap gap-1.5">
            {state.holiday && (
              <Badge tone="signal">
                <CalendarHeart /> {state.holiday} · public holiday
              </Badge>
            )}
            {state.leave && !state.checkIn && <Badge tone="finance">On leave · {state.leave}</Badge>}
            {state.missedCheckout && <Badge tone="info">Missed check-out · closed by the system</Badge>}
          </div>
        )}
      </div>
    </Card>
  );
}
