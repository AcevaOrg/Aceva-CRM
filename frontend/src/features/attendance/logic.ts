/**
 * Pure attendance and leave rules (plan §11). Mirrored on the server; unit-test these.
 */
import { ATTENDANCE_DAY_CHANGES_AT_MINUTE, type CheckInWindow } from "@aceva/contracts";
import { minutesLabel } from "@/lib/format";
import { addDays, startOfDay } from "date-fns";
import { formatClock, formatTime, formatWeekdayLong, isoDay, isWorkingDay } from "@/lib/dates";
import { ROLE_LABEL } from "@/lib/auth/permissions";
import type { BadgeTone } from "@/components/ui/badge";
import type { ApprovalStep, Employee } from "@/types";
import type { AttendanceDay, AttendanceSession, DayHours, DayStatus, LeaveStatus, WorkSchedule } from "./types";

/**
 * Who approves a leave request (decision D24, replacing plan §11's "team lead, then the Director"): one step, the same
 * person as for attendance corrections. The Director, for everyone below the Director (the CTO's team included); the
 * Director's own leave goes to the CEO / Founder / Owner. Maker-checker: nobody approves their own leave.
 * The CEO / Founder / Owner has no one above, so their chain is empty and the leave is recorded straight away.
 * Returns steps in "pending" state; callers set the states.
 */
export function buildLeaveChain(empId: string, employees: Employee[]): ApprovalStep[] {
  const approver = correctionApprover(empId, employees);
  return approver ? [{ label: ROLE_LABEL[approver.role], empId: approver.empId, state: "pending" }] : [];
}

/**
 * Who approves this person's attendance corrections (decision D23): the Director, for everyone the Director is
 * above, whatever their own manager. Otherwise (the Director's own, or anyone not below the Director) their
 * manager, one level further up if the manager has left, so the Director's own correction goes to the
 * CEO / Founder / Owner. Null for the CEO / Founder / Owner at the top (nobody approves their own correction).
 * The live server also routes the Director's step to a stand-in while the Director is away; the mock does not.
 */
export function correctionApprover(empId: string, employees: Employee[]): Employee | null {
  const find = (id?: string | null) => (id ? employees.find((e) => e.empId === id) : undefined);
  const director = employees.find((e) => e.role === "director" && e.status !== "left");
  if (director && director.empId !== empId) {
    const seen = new Set<string>();
    for (let up = find(find(empId)?.reportsTo); up && !seen.has(up.empId); up = find(up.reportsTo)) {
      if (up.empId === director.empId) return director;
      seen.add(up.empId);
    }
  }
  let manager = find(find(empId)?.reportsTo);
  while (manager && manager.status === "left") manager = find(manager.reportsTo);
  return manager && manager.empId !== empId ? manager : null;
}

/** "Hamza Qureshi (CEO / Founder / Owner)" style label for an approver. */
export function approverLabel(e: Employee | null | undefined) {
  return e ? `${e.name} (${ROLE_LABEL[e.role]})` : "their manager";
}

export const DEFAULT_SCHEDULE: WorkSchedule = {
  startHour: 9,
  startMinute: 0,
  graceMinutes: 15,
  endHour: 18,
  workingDays: [1, 2, 3, 4, 5],
  officeOnlyCheckIn: false,
};

/** Minutes late after start + grace (0 = on time). */
export function lateMinutes(checkIn: string | Date, s: WorkSchedule = DEFAULT_SCHEDULE) {
  const d = new Date(checkIn);
  const limit = new Date(d);
  limit.setHours(s.startHour, s.startMinute + s.graceMinutes, 0, 0);
  return Math.max(0, Math.round((d.getTime() - limit.getTime()) / 60_000));
}

/** "09:15" for minutes after midnight. */
// Past midnight it wraps: 1560 is "02:00", the morning after.
const clockOfMinute = (minute: number) => {
  const m = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** "09:15" for the schedule. */
export function graceEndLabel(s: WorkSchedule = DEFAULT_SCHEDULE) {
  return clockOfMinute(s.startHour * 60 + s.startMinute + s.graceMinutes);
}

/*
 * ---------- Check-in: at any time, many sessions a day (docs/PLAN-ATTENDANCE-SESSIONS.md) ----------
 * The official hours (7:00 PM to 2:00 AM live) no longer open or close check-in: they only decide late and absent, and give the card
 * its information line ("Official hours 7:00 PM – 2:00 AM · you are early"). The server decides whether a check-in is possible
 * (canCheckIn: an open session, the office network, a locked month, employment dates).
 */

/**
 * One working day's hours, in minutes after the midnight of the day the shift STARTS. `end` is more than 1440 when the shift runs
 * past midnight: 7:00 PM to 2:00 AM is start 1140, end 1560. A shift belongs to the day it starts.
 */
export interface WorkHours {
  start: number;
  end: number;
  graceMinutes: number;
  /** ISO weekdays: 1 = Monday ... 7 = Sunday. */
  weekdays: number[];
}

export const DEFAULT_HOURS: WorkHours = {
  start: DEFAULT_SCHEDULE.startHour * 60 + DEFAULT_SCHEDULE.startMinute,
  end: DEFAULT_SCHEDULE.endHour * 60,
  graceMinutes: DEFAULT_SCHEDULE.graceMinutes,
  weekdays: DEFAULT_SCHEDULE.workingDays,
};

/** The server's schedule ('HH:MM' texts) as minutes. */
export function hoursOf(s: { start: string; end: string; endsNextDay?: boolean; graceMinutes: number; workingWeekdays: number[] }): WorkHours {
  const minute = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  const start = minute(s.start);
  const end = minute(s.end);
  // An older API sends no flag: an end that is not after the start is the next morning.
  const nextDay = s.endsNextDay ?? end <= start;
  return { start, end: nextDay ? end + 1440 : end, graceMinutes: s.graceMinutes, weekdays: s.workingWeekdays };
}

/** Does the shift run past midnight? */
export const runsPastMidnight = (h: Pick<WorkHours, "end">) => h.end > 1440;

/** "9:00 AM" for minutes after midnight. */
export const minuteLabel = (minute: number) => formatClock(clockOfMinute(Math.floor(minute)));
export const startLabel = (h: WorkHours) => minuteLabel(h.start);
export const endLabel = (h: WorkHours) => minuteLabel(h.end);
export const onTimeUntilLabel = (h: WorkHours) => minuteLabel(h.start + h.graceMinutes);
/** "9:00 AM to 6:00 PM", or "7:00 PM to 2:00 AM the next morning". */
export const hoursLabel = (h: WorkHours) => `${startLabel(h)} to ${endLabel(h)}${runsPastMidnight(h) ? " the next morning" : ""}`;

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** "Monday to Friday" for a run of days, otherwise "Mon, Wed, Sat". */
export function weekdaysLabel(weekdays: number[]) {
  const days = [...weekdays].sort((a, b) => a - b);
  if (!days.length) return "No working days";
  const run = days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  if (run && days.length > 2) return `${WEEKDAY_NAMES[days[0] - 1]} to ${WEEKDAY_NAMES[days[days.length - 1] - 1]}`;
  return days.map((d) => WEEKDAY_NAMES[d - 1].slice(0, 3)).join(", ");
}

/**
 * Where a moment falls against the OFFICIAL hours (the server's checkInWindow, information only): from the start up to, not including,
 * the end. `minute` counts from the midnight of the work day, so 1:00 AM on the night of a 7 PM shift is 1500 (the server's `date` says
 * which day).
 */
export function checkInWindow(minute: number, hours: Pick<WorkHours, "start" | "end"> | null, dayOff: boolean): CheckInWindow {
  if (!hours) return "open";
  if (dayOff) return "day_off";
  if (minute < hours.start) return "before_hours";
  return minute < hours.end ? "open" : "after_hours";
}

export type CheckInPhase =
  | "before_hours"
  | "on_time"
  | "late"
  | "after_hours"
  | "day_off"
  | "office_only"
  | "unavailable"
  | "working"
  | "done";

/**
 * What the check-in card has to say right now. `checkedIn`: the day has a check-in; `checkedOut`: it has one and no session is open
 * now (the person can check in again). `serverAllows` is false for a locked month or outside employment dates. The official hours
 * (`window`) only choose the words: early, on time, late, after hours, day off. None of them blocks a check-in.
 */
export function checkInPhase(s: {
  window: CheckInWindow;
  minute: number;
  hours: Pick<WorkHours, "start" | "graceMinutes"> | null;
  checkedIn: boolean;
  checkedOut: boolean;
  allowedHere: boolean;
  serverAllows: boolean;
}): CheckInPhase {
  if (s.checkedOut) return "done";
  if (s.checkedIn) return "working";
  if (!s.allowedHere) return "office_only";
  if (!s.serverAllows) return "unavailable";
  if (s.window !== "open") return s.window;
  // The whole of the grace-end minute is still on time.
  return !s.hours || Math.floor(s.minute) <= s.hours.start + s.hours.graceMinutes ? "on_time" : "late";
}

/** Check-in is possible at any time: only an open session, the office network or the server (locked month, employment) stops it. */
export const canCheckInNow = (phase: CheckInPhase) => phase !== "working" && phase !== "office_only" && phase !== "unavailable";

/**
 * The card's information line about the official hours: "Official hours 7:00 PM – 2:00 AM · you are early / on time / late". Before
 * the day's first check-in it says where this moment falls; afterwards how the first check-in was marked. Null without a schedule.
 */
export function officialHoursLine(
  h: WorkHours | null,
  s: { window: CheckInWindow; minute: number; dayOff: boolean; holiday?: string | null; checkedIn: boolean; lateMinutes?: number },
): string | null {
  if (!h) return null;
  const base = `Official hours ${startLabel(h)} – ${endLabel(h)}`;
  if (s.dayOff) return `${base} · ${s.holiday ? `${s.holiday}, a public holiday` : "not a working day today"}`;
  if (s.checkedIn) return `${base} · ${s.lateMinutes ? `marked late by ${minutesLabel(s.lateMinutes)}` : "you were on time"}`;
  const standing =
    s.window === "before_hours" ? "you are early" : s.window === "open" && Math.floor(s.minute) <= h.start + h.graceMinutes ? "you are on time" : "you are late";
  return `${base} · ${standing}`;
}

/** "today at 9:00 AM", "tomorrow at 9:00 AM" or "Monday 7 December at 9:00 AM". `today` is the same day format as next.date. */
export function nextCheckInLabel(next: { date: string; start: string }, today: string) {
  const days = Math.round((Date.parse(`${next.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : formatWeekdayLong(`${next.date}T12:00:00+05:00`);
  return `${day} at ${formatClock(next.start)}`;
}

export interface CheckInMessage {
  title: string;
  detail: string;
}

/** The card's headline and one sentence of explanation, in plain words. */
export function checkInMessage(
  phase: CheckInPhase,
  s: {
    minute: number;
    hours: WorkHours | null;
    today: string;
    next: { date: string; start: string } | null;
    holiday?: string | null;
    lateMinutes?: number;
    /** The day's first check-in and last check-out. */
    checkIn?: string;
    checkOut?: string;
    /** The check-in of the session running now (defaults to the first check-in). */
    since?: string;
    /**
     * Why a new check-in is not possible now, for the "done" phase: the office network, or the server (locked month, employment
     * dates). Unset: the person can check in again.
     */
    blocked?: "office_only" | "unavailable" | null;
  },
): CheckInMessage {
  const h = s.hours;
  const nextHours = s.next ? ` The next official hours start ${nextCheckInLabel(s.next, s.today)}.` : "";
  switch (phase) {
    case "before_hours": {
      const wait = h ? Math.max(1, Math.ceil(h.start - s.minute)) : 0;
      return {
        title: "You can check in now",
        detail: h ? `Official hours start at ${startLabel(h)}: ${minutesLabel(wait)} to go. Checking in early counts as on time.` : "Checking in early counts as on time.",
      };
    }
    case "on_time": {
      if (!h) return { title: "You can check in now", detail: "Press Check in to start your day." };
      const until = h.start + h.graceMinutes;
      const left = Math.max(1, Math.ceil(until + 1 - s.minute));
      return { title: "Check in now to be on time", detail: `On time until ${onTimeUntilLabel(h)} (${minutesLabel(left)} left).` };
    }
    case "late":
      return {
        title: "You can still check in",
        detail: h ? `It will be marked late: on time ended at ${onTimeUntilLabel(h)}. Official hours end at ${endLabel(h)}.` : "It will be marked late.",
      };
    case "after_hours":
      return {
        title: "Official hours are over",
        detail: `${h ? `Official hours ended at ${endLabel(h)}.` : "Official hours are over."} You can still check in; a first check-in now is marked late.${nextHours}`,
      };
    case "day_off":
      return {
        title: "Not a working day",
        detail: `${s.holiday ? `${s.holiday} is a public holiday.` : "Today is not a working day."} You can still check in: your hours are recorded, and nobody is marked late or absent.${nextHours}`,
      };
    case "office_only":
      return { title: "Connect to the office network to check in", detail: "Check-in is only allowed from the office network." };
    case "unavailable":
      return { title: "Check-in isn't available", detail: "This month may be locked for payroll, or today is outside your employment dates. Ask the Director." };
    case "working": {
      const since = s.since ?? s.checkIn;
      return {
        title: "You're checked in",
        detail: `Since ${since ? formatTime(since) : "—"}${s.lateMinutes ? `, ${minutesLabel(s.lateMinutes)} late` : ", on time"}. Check out when you stop working. After 30 minutes without activity you are checked out automatically, at your last activity.`,
      };
    }
    case "done":
      return {
        title: "You're checked out",
        detail: `${s.checkIn ? formatTime(s.checkIn) : "—"} to ${s.checkOut ? formatTime(s.checkOut) : "—"}.${s.lateMinutes ? ` Marked late by ${minutesLabel(s.lateMinutes)}.` : ""}${
          s.blocked === "office_only"
            ? " To check in again, connect to the office network."
            : s.blocked === "unavailable"
              ? " Checking in again isn't possible now: this month may be locked for payroll, or today is outside your employment dates."
              : " You can check in again at any time."
        }`,
      };
  }
}

/* ---------- Hours: worked, regular (the first 7 hours) and additional (information only) ---------- */

/** The regular minutes of a day when the schedule says nothing else: 7 hours. */
export const DEFAULT_REGULAR_MINUTES = 420;

/** "7h 05m" (hours and two-digit minutes) for a number of minutes; "0h 00m" for none. */
export function hoursMinutes(min: number) {
  const total = Math.max(0, Math.floor(min));
  return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, "0")}m`;
}

/** The first `threshold` minutes are regular, the rest additional. Regular + additional = worked. */
export function splitHours(worked: number, threshold = DEFAULT_REGULAR_MINUTES) {
  const regular = Math.min(worked, threshold);
  return { regular, additional: worked - regular };
}

/** A session that counts: closed, with both times, and not an old unclosed day. */
const counts = (s: Pick<AttendanceSession, "checkIn" | "checkOut" | "unclosed">) => !!s.checkIn && !!s.checkOut && !s.unclosed;

/**
 * A day's hours from its sessions, as the server stores them: the closed sessions' milliseconds added first, then rounded DOWN once
 * (7 h 0 m 59 s is 420). The running session is not counted (see liveWorkedMinutes).
 */
export function dayHoursOf(sessions: Pick<AttendanceSession, "checkIn" | "checkOut" | "unclosed">[], threshold = DEFAULT_REGULAR_MINUTES): DayHours {
  const ms = sessions.filter(counts).reduce((n, s) => n + Math.max(0, Date.parse(s.checkOut!) - Date.parse(s.checkIn!)), 0);
  const worked = Math.floor(ms / 60_000);
  const { regular, additional } = splitHours(worked, threshold);
  return { workedMinutes: worked, regularMinutes: regular, additionalMinutes: additional, thresholdMinutes: threshold };
}

/** Worked minutes including the running session up to `nowMs` (the check-in card only; never stored). */
export function liveWorkedMinutes(sessions: Pick<AttendanceSession, "checkIn" | "checkOut" | "unclosed" | "open">[], nowMs: number) {
  const ms = sessions.reduce((n, s) => {
    if (counts(s)) return n + Math.max(0, Date.parse(s.checkOut!) - Date.parse(s.checkIn!));
    if (s.open && s.checkIn && !s.unclosed) return n + Math.max(0, nowMs - Date.parse(s.checkIn));
    return n;
  }, 0);
  return Math.floor(ms / 60_000);
}

export interface HoursTotals {
  workedMinutes: number;
  regularMinutes: number;
  additionalMinutes: number;
  autoCheckouts: number;
}

/** Month (or any list of days) totals: the sum of the stored day values. */
export function hoursTotals(days: Pick<AttendanceDay, "hours" | "autoCheckouts">[]): HoursTotals {
  return days.reduce<HoursTotals>(
    (t, d) => ({
      workedMinutes: t.workedMinutes + (d.hours?.workedMinutes ?? 0),
      regularMinutes: t.regularMinutes + (d.hours?.regularMinutes ?? 0),
      additionalMinutes: t.additionalMinutes + (d.hours?.additionalMinutes ?? 0),
      autoCheckouts: t.autoCheckouts + (d.autoCheckouts ?? 0),
    }),
    { workedMinutes: 0, regularMinutes: 0, additionalMinutes: 0, autoCheckouts: 0 },
  );
}

/**
 * Demo mode: sessions kept as plain in / out times, in the API's shape. `closeReason` for the closed ones (default: checked out by
 * hand); `lastActivityAt` for an automatic check-out.
 */
export function sessionViewsOf(
  list: { in: string; out?: string; closeReason?: AttendanceSession["closeReason"]; lastActivityAt?: string; origin?: AttendanceSession["origin"]; original?: AttendanceSession["original"] }[],
  idPrefix = "mock-session",
): AttendanceSession[] {
  return list.map((x, i) => ({
    id: `${idPrefix}-${i + 1}`,
    checkIn: x.in,
    checkOut: x.out ?? null,
    original: x.original ?? null,
    origin: x.origin ?? "live",
    closeReason: x.out ? (x.closeReason ?? "manual") : null,
    open: !x.out,
    unclosed: false,
    lastActivityAt: x.lastActivityAt ?? null,
    minutes: x.out ? Math.floor((Date.parse(x.out) - Date.parse(x.in)) / 60_000) : null,
  }));
}

/** The day type shown beside the hours (the same 7-hour rule applies on every day): "Weekend", "Holiday: Quaid Day", "Leave: Sick". */
export function dayTypeLabel(d: Pick<AttendanceDay, "status" | "note">): string | null {
  if (d.status === "weekend") return "Weekend";
  if (d.status === "holiday") return d.note ? `Holiday: ${d.note}` : "Holiday";
  if (d.status === "leave") return d.note ? `Leave: ${d.note}` : "Leave";
  return null;
}

/** How a session ended, in plain words, for the day detail. */
export function sessionEndText(s: AttendanceSession): string {
  if (s.unclosed) return "Unclosed (old day) – ask for a correction";
  if (s.open) return "Running";
  switch (s.closeReason) {
    case "idle": {
      const at = s.lastActivityAt ?? s.checkOut;
      return `Checked out automatically at ${at ? formatTime(at) : "—"} (no activity for 30 minutes)`;
    }
    case "end_of_hours":
      return "Closed by the system at the end of hours (missed check-out)";
    case "correction":
      return "Set by an approved correction";
    default:
      return "Checked out";
  }
}

/** "7:10 PM – 11:00 PM", or "7:10 PM – running" while it is open. */
export function sessionRangeLabel(s: Pick<AttendanceSession, "checkIn" | "checkOut" | "open" | "unclosed">) {
  const from = s.checkIn ? formatTime(s.checkIn) : "—";
  const to = s.checkOut ? formatTime(s.checkOut) : s.open ? "running" : s.unclosed ? "not closed" : "—";
  return `${from} – ${to}`;
}

/* ---------- Correction times on the noon work day (instantOnWorkDay) ---------- */

/**
 * Where work day D starts on its own date, in minutes: noon, or an OLD schedule's start when that is before noon (the server uses
 * min(12:00, start of the schedule in force)). A correction time before it belongs to the morning after.
 */
export function workDayBoundary(h: Pick<WorkHours, "start"> | null) {
  return Math.min(ATTENDANCE_DAY_CHANGES_AT_MINUTE, h?.start ?? ATTENDANCE_DAY_CHANGES_AT_MINUTE);
}

/**
 * Where the screen may place a correction's typed times for work day `day` itself: noon, but only when the day is under the
 * schedule in force now (on or after its start date) and that schedule starts at or after noon. An older day may have had another
 * schedule (an old 9 AM one moves the boundary to 9:00), which this screen does not know: null, and the server places and checks
 * the times with the schedule that day had.
 */
export function correctionBoundaryFor(day: string, schedule: { effectiveFrom: string; start: string } | null | undefined): number | null {
  if (!schedule || day < schedule.effectiveFrom || schedule.start < "12:00") return null;
  return ATTENDANCE_DAY_CHANGES_AT_MINUTE;
}

/** A typed 'HH:MM' as minutes from the midnight of work day D: before the boundary it is the morning after (+1440). */
export function placedMinute(clock: string, boundaryMinute: number = ATTENDANCE_DAY_CHANGES_AT_MINUTE) {
  const minute = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  return minute < boundaryMinute ? minute + 1440 : minute;
}

/** Working days in a leave range, skipping weekends and holidays. Half day = 0.5. */
export function leaveDays(from: string, to: string, holidays: string[], halfDay = false) {
  if (!from || !to) return 0;
  let d = startOfDay(new Date(from));
  const end = startOfDay(new Date(to));
  if (end < d) return 0;
  let n = 0;
  while (d <= end) {
    if (isWorkingDay(d, holidays)) n++;
    d = addDays(d, 1);
  }
  if (halfDay && n === 1) return 0.5;
  return n;
}

/** Every ISO day in [from, to]. */
export function daysInRange(from: string, to: string) {
  const out: string[] = [];
  let d = startOfDay(new Date(from));
  const end = startOfDay(new Date(to));
  while (d <= end) {
    out.push(isoDay(d));
    d = addDays(d, 1);
  }
  return out;
}

export const DAY_STATUS: Record<DayStatus, { label: string; tone: BadgeTone; color: string }> = {
  on_time: { label: "On time", tone: "success", color: "var(--success)" },
  late: { label: "Late", tone: "warning", color: "var(--warning)" },
  missed_checkout: { label: "Missed check-out", tone: "info", color: "var(--info)" },
  absent: { label: "Absent", tone: "danger", color: "var(--danger)" },
  leave: { label: "Leave", tone: "finance", color: "var(--zone-finance)" },
  holiday: { label: "Holiday", tone: "signal", color: "var(--signal)" },
  weekend: { label: "Weekend", tone: "outline", color: "var(--muted-foreground)" },
  future: { label: "—", tone: "outline", color: "transparent" },
};

export const LEAVE_STATUS: Record<LeaveStatus, { label: string; tone: BadgeTone }> = {
  pending_manager: { label: "Waiting for manager", tone: "warning" },
  pending_director: { label: "Waiting for Director", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "outline" },
};

export const isPendingLeave = (s: LeaveStatus) => s === "pending_manager" || s === "pending_director";

/** Status label that names the approver it is waiting for ("Waiting for CTO", "Waiting for CEO / Founder / Owner"). */
export function leaveStatusLabel(r: { status: LeaveStatus; chain: ApprovalStep[] }) {
  const waiting = isPendingLeave(r.status) ? r.chain.find((s) => s.state === "waiting") : undefined;
  return waiting ? `Waiting for ${waiting.label}` : LEAVE_STATUS[r.status].label;
}

/** Minutes between two ISO times (b − a). */
export function minutesBetween(a?: string, b?: string) {
  if (!a || !b) return null;
  return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000);
}

/** Average clock time ("08:57") of a list of ISO times. */
export function averageClock(times: string[]) {
  if (!times.length) return null;
  const mins = times.map((t) => {
    const d = new Date(t);
    return d.getHours() * 60 + d.getMinutes();
  });
  const avg = Math.round(mins.reduce((a, b) => a + b, 0) / mins.length);
  return `${String(Math.floor(avg / 60)).padStart(2, "0")}:${String(avg % 60).padStart(2, "0")}`;
}

/* ---------------- Official hours: catching a 2:00 PM typed for 2:00 AM ---------------- */

const clockMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Length of the official hours in minutes. An end earlier than the start runs to the next day (7 PM to 2 AM is 420). */
export function shiftMinutes(start: string, end: string): number {
  const length = clockMinutes(end) - clockMinutes(start);
  return length > 0 ? length : length + 24 * 60;
}

/** Official hours longer than this are almost always a slip (an end of 2:00 PM chosen for 2:00 AM), so the form asks. */
export const LONG_SHIFT_MINUTES = 12 * 60;

/**
 * The time picker keeps AM/PM when only the hour changes: moving the end of 9 AM to 6 PM hours to "2" gives 2:00 PM, so
 * 7 PM to 2 PM (19 hours) is saved instead of 7 PM to 2 AM. For hours longer than 12 that end in the afternoon or evening, this
 * is the same clock time in the morning (02:00 for 14:00), when that makes the hours shorter; otherwise null.
 */
export function suggestedMorningEnd(start: string, end: string): string | null {
  if (start === end || shiftMinutes(start, end) <= LONG_SHIFT_MINUTES || clockMinutes(end) < 12 * 60) return null;
  const morning = clockOf(clockMinutes(end) - 12 * 60);
  return morning !== start && shiftMinutes(start, morning) < shiftMinutes(start, end) ? morning : null;
}

/** "the next morning" for an end before noon, "the next day" for a later one (7 PM to 2 PM is not a morning). */
export const nextDayWord = (end: string) => (clockMinutes(end) < 12 * 60 ? "the next morning" : "the next day");
