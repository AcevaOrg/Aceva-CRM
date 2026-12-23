"use client";
/**
 * Today's check-in for every place that offers it: the check-in card, the top bar button and the command palette.
 * Check-in is possible at any time and many times a day (attendance sessions); the official hours only decide late and absent and
 * give the information line. Live (m7): the server decides (its clock, its schedule, canCheckIn / canCheckOut, the hours); this only
 * presents it and asks again the moment the official hours start or end. Mock mode: the same rules on the browser's clock.
 */
import * as React from "react";
import { toast } from "sonner";
import { PAKISTAN_UTC_OFFSET_MS, type CheckInWindow, type TodayResponse } from "@aceva/contracts";
import { useNow } from "@/hooks/use-now";
import { isLive } from "@/lib/api/http";
import { mockSessionsOf, useSession, type MockSession } from "@/lib/auth/session";
import { formatTime, isoDay } from "@/lib/dates";
import { minutesLabel } from "@/lib/format";
import { HOLIDAYS } from "@/mocks/seed/calendar";
import {
  canCheckInNow, checkInMessage, checkInPhase, checkInWindow, dayHoursOf, DEFAULT_HOURS, DEFAULT_REGULAR_MINUTES, hoursMinutes, hoursOf, lateMinutes, liveWorkedMinutes,
  officialHoursLine, onTimeUntilLabel, sessionViewsOf, type CheckInMessage, type CheckInPhase, type WorkHours,
} from "./logic";
import type { AttendanceSession, DayHours } from "./types";
import { useLiveCheck, useLiveToday } from "./today";

const PKT_OFFSET_MS = PAKISTAN_UTC_OFFSET_MS;

/** Demo mode: the browser's sessions in the same shape as the server's. */
export const mockSessionViews = (sessions: MockSession[]): AttendanceSession[] => sessionViewsOf(sessions);

/** The server's sessions, or one built from the first check-in and last check-out of an API that sends none yet. */
function serverSessions(t: TodayResponse): AttendanceSession[] {
  if (t.sessions) return t.sessions;
  if (!t.checkIn) return [];
  return mockSessionViews([{ in: t.checkIn, out: t.checkOut ?? undefined }]);
}

export interface TodayCheck {
  date: string;
  /** The first check-in of the day. */
  in: string;
  /** The last check-out; none while a session is open. */
  out?: string;
  sessions: AttendanceSession[];
  /** A session is open now. */
  open: boolean;
}

/** Today's check-ins: the server's (live) or the browser's demo sessions. Undefined before the day's first check-in. */
export function useTodayCheck(): TodayCheck | undefined {
  const empId = useSession((s) => s.empId);
  const checks = useSession((s) => s.checks);
  // Live (m7): the server's record of today is the only source; the browser store is the mock-mode demo.
  const live = useLiveToday();
  const server = live.data;
  return React.useMemo(() => {
    if (isLive("m7")) {
      if (!server?.checkIn) return undefined;
      const sessions = serverSessions(server);
      const open = server.openSession ?? sessions.some((x) => x.open);
      return { date: server.date, in: server.checkIn, out: open ? undefined : (server.checkOut ?? undefined), sessions, open };
    }
    const c = empId ? checks[empId] : undefined;
    if (!c || c.date !== isoDay(new Date()) || !c.in) return undefined;
    const sessions = mockSessionViews(mockSessionsOf(c));
    const open = sessions.some((x) => x.open);
    return { date: c.date, in: c.in, out: open ? undefined : c.out, sessions, open };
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

/** The regular minutes of a day under today's schedule (the first 7 hours by default); time above it is additional. */
export function useRegularMinutes(): number {
  const schedule = useLiveToday().data?.schedule;
  return isLive("m7") ? (schedule?.regularMinutesPerDay ?? DEFAULT_REGULAR_MINUTES) : DEFAULT_REGULAR_MINUTES;
}

/** Minutes after midnight, in Pakistan time (live) or on this computer's clock (mock). */
function minuteOfDay(at: Date, pakistan: boolean) {
  const d = pakistan ? new Date(at.getTime() + PKT_OFFSET_MS) : at;
  return pakistan ? d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 : d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

/**
 * Minutes from the midnight that starts the day `day` to `at`: 1500 for 1:00 AM the morning after (the work day runs noon to noon).
 * Pakistan midnight (live), or this computer's midnight (mock).
 */
function minutesSinceDay(at: Date, day: string, pakistan = true) {
  return (at.getTime() - (pakistan ? Date.parse(`${day}T00:00:00+05:00`) : new Date(`${day}T00:00:00`).getTime())) / 60_000;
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
  /** The official hours (null: no schedule set). */
  official: WorkHours | null;
  next: { date: string; start: string } | null;
  /** The day's first check-in and last check-out (no check-out while a session is open). */
  checkIn?: string;
  checkOut?: string;
  /** Today's sessions, oldest first. */
  sessions: AttendanceSession[];
  /** A session is open now. */
  openSession: boolean;
  /** The check-in of the open session. */
  since?: string;
  /** Each session as minutes from the midnight of the work day (an open one up to now), for the day bar. */
  segments: { from: number; to: number }[];
  /** Time at work today, the running session included (live: the server's liveWorkedMinutes, moved on with the clock). */
  workedMinutes: number;
  /** Stored hours of the closed sessions: worked, regular (first 7 hours), additional (information only). */
  hours: DayHours;
  /** Sessions closed by the 30-minute inactivity rule today. */
  autoCheckouts: number;
  canCheckIn: boolean;
  canCheckOut: boolean;
  /** "Official hours 7:00 PM – 2:00 AM · you are early" (null without a schedule). */
  infoLine: string | null;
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
    const sessions = check?.sessions ?? [];
    const openSession = check?.open ?? false;
    const since = sessions.find((x) => x.open)?.checkIn ?? undefined;
    const late = live ? server!.lateMinutes : checkIn && !dayOff ? lateMinutes(checkIn) : 0;
    const phase = checkInPhase({
      window,
      minute,
      hours,
      checkedIn: !!checkIn,
      checkedOut: !!checkIn && !openSession,
      allowedHere: live ? server!.checkInAllowedHere : true,
      serverAllows: live ? server!.canCheckIn || openSession : true,
    });
    const allowedHere = live ? server!.checkInAllowedHere : true;
    const canCheckIn = live ? server!.canCheckIn && !openSession : canCheckInNow(phase);
    // Checked out but the server refuses a new check-in: say why instead of "you can check in again".
    const blocked = !openSession && !canCheckIn ? (allowedHere ? "unavailable" : "office_only") : null;
    const minuteOf = (iso: string) => (live ? minutesSinceDay(new Date(iso), day) : minutesSinceDay(new Date(iso), day, false));
    const dayHours = live && server!.hours ? server!.hours : dayHoursOf(sessions);
    // Live: the server's figure at serverTime, moved on by the time since then while a session runs (never the old out minus in).
    const elapsed = live ? Math.max(0, Math.floor((nowMs - Date.parse(server!.serverTime)) / 60_000)) : 0;
    const worked = live
      ? (server!.liveWorkedMinutes ?? liveWorkedMinutes(sessions, Date.parse(server!.serverTime))) + (openSession ? elapsed : 0)
      : liveWorkedMinutes(sessions, nowMs);
    state = {
      phase,
      message: checkInMessage(phase, { minute, hours, today: day, next, holiday, lateMinutes: late, checkIn, checkOut, since, blocked }),
      now,
      today: day,
      minute,
      official: hours,
      next,
      checkIn,
      checkOut,
      sessions,
      openSession,
      since,
      segments: sessions.filter((x) => x.checkIn).map((x) => ({ from: minuteOf(x.checkIn!), to: x.checkOut ? minuteOf(x.checkOut) : minute })),
      workedMinutes: worked,
      hours: dayHours,
      autoCheckouts: live ? (server!.autoCheckouts ?? 0) : 0,
      canCheckIn,
      canCheckOut: live ? server!.canCheckOut : openSession,
      infoLine: officialHoursLine(hours, { window, minute, dayOff, holiday, checkedIn: !!checkIn, lateMinutes: late }),
      lateMinutes: late,
      holiday,
      leave: live ? server!.leave : null,
      dayOff,
      missedCheckout: live ? server!.missedCheckout : false,
    };
  }

  const hoursNow = state?.official ?? null;
  const doCheckIn = async () => {
    if (live) {
      try {
        const res = await liveCheck.checkIn.mutateAsync();
        const sessions = res.sessions ?? [];
        const started = sessions.find((x) => x.open)?.checkIn ?? res.checkIn!;
        // Lateness is decided by the day's first check-in only; a later session never changes it.
        const until = res.schedule ? onTimeUntilLabel(hoursOf(res.schedule)) : "the grace period";
        const description =
          sessions.length > 1 ? `Session ${sessions.length} of today started.` : res.lateMinutes ? `${minutesLabel(res.lateMinutes)} after ${until}. It is marked late.` : "You're on time.";
        toast.success(`Checked in at ${formatTime(started)}`, { description });
      } catch (e) {
        toast.error((e as Error).message);
        void refetch();
      }
      return;
    }
    if (!state || !state.canCheckIn) return void toast.error(state?.message.detail ?? "Check-in isn't possible right now.");
    const first = !state.checkIn;
    mockCheckIn();
    const late = first && !state.dayOff ? lateMinutes(new Date()) : 0;
    toast.success(`Checked in at ${formatTime(new Date())}`, {
      description: !first ? `Session ${state.sessions.length + 1} of today started.` : late && hoursNow ? `${minutesLabel(late)} after ${onTimeUntilLabel(hoursNow)}. It is marked late.` : "You're on time.",
    });
  };
  const doCheckOut = async () => {
    const worked = `Time at work today: ${hoursMinutes(state?.workedMinutes ?? 0)}.`;
    if (live) {
      try {
        const res = await liveCheck.checkOut.mutateAsync();
        const closed = [...(res.sessions ?? [])].reverse().find((x) => x.checkOut)?.checkOut ?? res.checkOut!;
        toast.success(`Checked out at ${formatTime(closed)}`, { description: res.hours ? `Time at work today: ${hoursMinutes(res.hours.workedMinutes)}.` : worked });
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
