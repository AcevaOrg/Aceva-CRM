"use client";
/**
 * Today's check-in for every place that offers it: the check-in card, the top bar button and the command palette.
 * Live (m7): the server decides (its clock, its schedule, whether check-in is open); this only presents it and asks again
 * the moment working hours start or end. Mock mode: the same rules on the browser's clock and the demo schedule.
 */
import * as React from "react";
import { toast } from "sonner";
import { PAKISTAN_UTC_OFFSET_MS, type CheckInWindow } from "@aceva/contracts";
import { useNow } from "@/hooks/use-now";
import { isLive } from "@/lib/api/http";
import { useSession } from "@/lib/auth/session";
import { formatTime, isoDay } from "@/lib/dates";
import { minutesLabel, minutesToHours } from "@/lib/format";
import { HOLIDAYS } from "@/mocks/seed/calendar";
import { canCheckInNow, checkInMessage, checkInPhase, checkInWindow, DEFAULT_HOURS, hoursOf, lateMinutes, onTimeUntilLabel, type CheckInMessage, type CheckInPhase, type WorkHours } from "./logic";
import { useLiveCheck, useLiveToday } from "./today";

const PKT_OFFSET_MS = PAKISTAN_UTC_OFFSET_MS;

export function useTodayCheck() {
  const empId = useSession((s) => s.empId);
  const checks = useSession((s) => s.checks);
  // Live (m7): the server's record of today is the only source; the browser store is the mock-mode demo.
  const live = useLiveToday();
  const server = live.data;
  return React.useMemo(() => {
    if (isLive("m7")) return server?.checkIn ? { date: server.date, in: server.checkIn, out: server.checkOut ?? undefined } : undefined;
    const c = empId ? checks[empId] : undefined;
    return c && c.date === isoDay(new Date()) ? c : undefined;
  }, [empId, checks, server]);
}

/** Today's working hours: the server's schedule when m7 is live, the demo one otherwise. Null: none has been set. */
export function useWorkHours(): WorkHours | null {
  const schedule = useLiveToday().data?.schedule;
  return React.useMemo(() => {
    if (!isLive("m7")) return DEFAULT_HOURS;
    return schedule ? hoursOf(schedule) : null;
  }, [schedule]);
}

/** Minutes after midnight, in Pakistan time (live) or on this computer's clock (mock). */
function minuteOfDay(at: Date, pakistan: boolean) {
  const d = pakistan ? new Date(at.getTime() + PKT_OFFSET_MS) : at;
  return pakistan ? d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 : d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

/** Minutes from the midnight that starts the Pakistan day `day` to `at`: 1500 for 1:00 AM the morning after (a night shift's work day). */
function minutesSinceDay(at: Date, day: string) {
  return (at.getTime() - Date.parse(`${day}T00:00:00+05:00`)) / 60_000;
}

/** The first working day after today on the demo calendar (mock mode only). */
function mockNextCheckIn(now: Date, window: CheckInWindow) {
  if (window === "open") return null;
  const start = "09:00";
  if (window === "before_hours") return { date: isoDay(now), start };
  const d = new Date(now);
  do d.setDate(d.getDate() + 1);
  while (!DEFAULT_HOURS.weekdays.includes(d.getDay()) || HOLIDAYS.some((h) => h.date === isoDay(d)));
  return { date: isoDay(d), start };
}

export interface CheckInState {
  phase: CheckInPhase;
  message: CheckInMessage;
  /** The server's clock (live) or this computer's (mock). */
  now: Date;
  /** Today as 'YYYY-MM-DD'. */
  today: string;
  minute: number;
  hours: WorkHours | null;
  next: { date: string; start: string } | null;
  checkIn?: string;
  checkOut?: string;
  /** Minute of the day of the check-in and check-out, for the day bar. */
  inMinute: number | null;
  outMinute: number | null;
  workedMinutes: number;
  lateMinutes: number;
  holiday: string | null;
  leave: string | null;
  dayOff: boolean;
  missedCheckout: boolean;
}

export function useCheckInState(tickMs = 1000) {
  const live = isLive("m7");
  const tick = useNow(tickMs);
  const today = useLiveToday();
  const server = today.data;
  const check = useTodayCheck();
  const liveCheck = useLiveCheck();
  const mockCheckIn = useSession((s) => s.checkIn);
  const mockCheckOut = useSession((s) => s.checkOut);

  // Live: the SERVER's time (the offset is measured when today's record was fetched).
  const offset = live && server ? Date.parse(server.serverTime) - today.dataUpdatedAt : 0;
  const nowMs = tick ? tick + offset : 0;
  const ready = !!nowMs && (!live || !!server);

  // When this screen's clock says working hours have just started or ended, ask the server again at once.
  const serverWindow = server?.checkInWindow;
  const localWindow =
    live && ready && server ? checkInWindow(minutesSinceDay(new Date(nowMs), server.date), server.schedule ? hoursOf(server.schedule) : null, !server.workingDay) : undefined;
  const refetch = today.refetch;
  React.useEffect(() => {
    if (localWindow && serverWindow && localWindow !== serverWindow) void refetch();
  }, [localWindow, serverWindow, refetch]);

  let state: CheckInState | null = null;
  if (ready) {
    const now = new Date(nowMs);
    const day = live ? server!.date : isoDay(now);
    // Live: counted from the midnight of the WORK day (the server's date), which is yesterday during the end of a night shift.
    const minute = live ? minutesSinceDay(now, server!.date) : minuteOfDay(now, false);
    const hours = live ? (server!.schedule ? hoursOf(server!.schedule) : null) : DEFAULT_HOURS;
    const holiday = live ? server!.holiday : (HOLIDAYS.find((h) => h.date === day)?.name ?? null);
    const dayOff = live ? !!hours && !server!.workingDay : !!holiday || !DEFAULT_HOURS.weekdays.includes(now.getDay());
    // An API that has not been updated yet sends no window: work it out from its schedule instead of breaking the page.
    const window = live ? (server!.checkInWindow ?? localWindow!) : checkInWindow(minute, hours, dayOff);
    const next = live ? (server!.nextCheckIn ?? null) : mockNextCheckIn(now, window);
    const checkIn = check?.in;
    const checkOut = check?.out;
    const late = live ? server!.lateMinutes : checkIn && !dayOff ? lateMinutes(checkIn) : 0;
    const phase = checkInPhase({
      window,
      minute,
      hours,
      checkedIn: !!checkIn,
      checkedOut: !!checkOut,
      allowedHere: live ? server!.checkInAllowedHere : true,
      serverAllows: live ? server!.canCheckIn : true,
    });
    state = {
      phase,
      message: checkInMessage(phase, { minute, hours, today: day, next, holiday, lateMinutes: late, checkIn, checkOut }),
      now,
      today: day,
      minute,
      hours,
      next,
      checkIn,
      checkOut,
      inMinute: checkIn ? (live ? minutesSinceDay(new Date(checkIn), day) : minuteOfDay(new Date(checkIn), false)) : null,
      outMinute: checkOut ? (live ? minutesSinceDay(new Date(checkOut), day) : minuteOfDay(new Date(checkOut), false)) : null,
      workedMinutes: checkIn ? Math.max(0, Math.round(((checkOut ? Date.parse(checkOut) : nowMs) - Date.parse(checkIn)) / 60_000)) : 0,
      lateMinutes: late,
      holiday,
      leave: live ? server!.leave : null,
      dayOff,
      missedCheckout: live ? server!.missedCheckout : false,
    };
  }

  const hoursNow = state?.hours ?? null;
  const doCheckIn = async () => {
    if (live) {
      try {
        const res = await liveCheck.checkIn.mutateAsync();
        const until = res.schedule ? onTimeUntilLabel(hoursOf(res.schedule)) : "the grace period";
        toast.success(`Checked in at ${formatTime(res.checkIn!)}`, { description: res.lateMinutes ? `${minutesLabel(res.lateMinutes)} after ${until}. It is marked late.` : "You're on time." });
      } catch (e) {
        toast.error((e as Error).message);
        void refetch();
      }
      return;
    }
    if (!state || !canCheckInNow(state.phase)) return void toast.error(state?.message.detail ?? "Check-in is not open.");
    mockCheckIn();
    const late = lateMinutes(new Date());
    toast.success(`Checked in at ${formatTime(new Date())}`, { description: late && hoursNow ? `${minutesLabel(late)} after ${onTimeUntilLabel(hoursNow)}. It is marked late.` : "You're on time." });
  };
  const doCheckOut = async () => {
    const worked = `Time at work today: ${minutesToHours(state?.workedMinutes ?? 0)}.`;
    if (live) {
      try {
        const res = await liveCheck.checkOut.mutateAsync();
        toast.success(`Checked out at ${formatTime(res.checkOut!)}`, { description: worked });
      } catch (e) {
        toast.error((e as Error).message);
        void refetch();
      }
      return;
    }
    mockCheckOut();
    toast.success(`Checked out at ${formatTime(new Date())}`, { description: worked });
  };

  return {
    state,
    /** Live only: the server could not be asked about today. */
    error: live && today.isError && !server ? (today.error as Error) : null,
    retry: () => void refetch(),
    checkIn: doCheckIn,
    checkOut: doCheckOut,
    checkingIn: liveCheck.checkIn.isPending,
    checkingOut: liveCheck.checkOut.isPending,
  };
}
