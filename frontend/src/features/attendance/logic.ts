/**
 * Pure attendance and leave rules (plan §11). Mirrored on the server; unit-test these.
 */
import type { CheckInWindow } from "@aceva/contracts";
import { minutesLabel } from "@/lib/format";
import { addDays, startOfDay } from "date-fns";
import { formatClock, formatTime, formatWeekdayLong, isoDay, isWorkingDay } from "@/lib/dates";
import { ROLE_LABEL } from "@/lib/auth/permissions";
import type { BadgeTone } from "@/components/ui/badge";
import type { ApprovalStep, Employee } from "@/types";
import type { DayStatus, LeaveStatus, WorkSchedule } from "./types";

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

/* ---------- Check-in: only inside working hours ---------- */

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
 * The same rule as the server (attendance-rules.ts, checkInWindowAt and shiftNow): from the start up to, not including, the end.
 * `minute` counts from the midnight of the work day, so 1:00 AM on the night of a 7 PM shift is 1500 (the server's `date` says which day).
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

/** What the check-in card has to say right now. `serverAllows` is false for a locked month or outside employment dates. */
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
  if (s.window !== "open") return s.window;
  if (!s.allowedHere) return "office_only";
  if (!s.serverAllows) return "unavailable";
  // The whole of the grace-end minute is still on time.
  return !s.hours || Math.floor(s.minute) <= s.hours.start + s.hours.graceMinutes ? "on_time" : "late";
}

export const canCheckInNow = (phase: CheckInPhase) => phase === "on_time" || phase === "late";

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
  s: { minute: number; hours: WorkHours | null; today: string; next: { date: string; start: string } | null; holiday?: string | null; lateMinutes?: number; checkIn?: string; checkOut?: string },
): CheckInMessage {
  const h = s.hours;
  const opensAgain = s.next ? ` Check-in opens again ${nextCheckInLabel(s.next, s.today)}.` : "";
  switch (phase) {
    case "before_hours": {
      const wait = h ? Math.max(1, Math.ceil(h.start - s.minute)) : 0;
      return {
        title: h ? `Check-in opens at ${startLabel(h)}` : "Check-in is not open yet",
        detail: h ? `${wait >= 60 ? `${Math.floor(wait / 60)} h ${wait % 60} min` : `${wait} min`} to go. You can check in once working hours start.` : "You can check in once working hours start.",
      };
    }
    case "on_time": {
      if (!h) return { title: "You can check in now", detail: "Press Check in to start your day." };
      const until = h.start + h.graceMinutes;
      const left = Math.max(1, Math.ceil(until + 1 - s.minute));
      return { title: "Check in now to be on time", detail: `On time until ${onTimeUntilLabel(h)} (${left} min left).` };
    }
    case "late":
      return {
        title: "You can still check in",
        detail: h ? `It will be marked late: on time ended at ${onTimeUntilLabel(h)}. Check-in closes at ${endLabel(h)}.` : "It will be marked late.",
      };
    case "after_hours":
      return { title: "Check-in is closed for today", detail: `${h ? `Working hours ended at ${endLabel(h)}.` : "Working hours are over."}${opensAgain}` };
    case "day_off":
      return { title: "No check-in today", detail: `${s.holiday ? `${s.holiday} is a public holiday.` : "Today is not a working day."}${opensAgain}` };
    case "office_only":
      return { title: "Connect to the office network to check in", detail: "Check-in is only allowed from the office network." };
    case "unavailable":
      return { title: "Check-in isn't available", detail: "This month may be locked for payroll, or today is outside your employment dates. Ask the Director." };
    case "working":
      return {
        title: "You're checked in",
        detail: `Since ${s.checkIn ? formatTime(s.checkIn) : "—"}${s.lateMinutes ? `, ${minutesLabel(s.lateMinutes)} late` : ", on time"}.${h && s.minute < h.end ? ` Check out before ${endLabel(h)}: at that time the day closes automatically.` : " Remember to check out."}`,
      };
    case "done":
      return { title: "Your day is complete", detail: `${s.checkIn ? formatTime(s.checkIn) : "—"} to ${s.checkOut ? formatTime(s.checkOut) : "—"}.${s.lateMinutes ? ` Marked late by ${minutesLabel(s.lateMinutes)}.` : ""}` };
  }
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
