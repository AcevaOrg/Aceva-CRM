/**
 * Module 7 · Attendance and leave (plan §11)
 * Built by: Developer A (cycle 3). Spec §9.7.
 * API contract for the module.
 */
import type { AttendanceSessionView, DayHoursView } from "@aceva/contracts";
import type { ApprovalStep } from "@/types";

/**
 * One check-in to check-out of a work day (attendance sessions: many a day, at any time). Same shape as the API's view, so live and
 * mock screens read the same fields. Times are effective (corrected where a correction was approved).
 */
export type AttendanceSession = AttendanceSessionView;
/** A day's hours from its closed sessions: worked, the first 7 hours (the threshold) regular, the rest additional (information only). */
export type DayHours = DayHoursView;

export type DayStatus = "on_time" | "late" | "missed_checkout" | "absent" | "leave" | "holiday" | "weekend" | "future";

export interface AttendanceDay {
  empId: string;
  /** ISO day, e.g. 2026-11-09 */
  date: string;
  checkIn?: string;
  checkOut?: string;
  status: DayStatus;
  lateMinutes?: number;
  /** First login that day, from Module 4 (activity tracking). */
  firstLogin?: string;
  correctionId?: string;
  /** Name of the holiday or leave type when relevant. */
  note?: string;
  /** The day's sessions, oldest first. `checkIn` above is the first check-in, `checkOut` the last check-out. */
  sessions?: AttendanceSession[];
  /** Stored hours of the closed sessions (none when there was no session). */
  hours?: DayHours;
  /** Sessions closed by the 30-minute inactivity rule (never counted as missed check-outs). */
  autoCheckouts?: number;
}

export interface AttendanceCorrection {
  id: string;
  empId: string;
  date: string;
  original: { checkIn?: string; checkOut?: string };
  requested: { checkIn?: string; checkOut?: string };
  /** The session the request fixes (none for an old one-row day, or when it adds a session). */
  sessionId?: string;
  /** The request adds a missing session (both times given). */
  addSession?: boolean;
  reason: string;
  status: "pending" | "approved" | "rejected";
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  at: string;
  /** Live (m7): who must decide now, from the server's Module 1 routing (null = nobody above). */
  approverEmpId?: string | null;
  /** Live (m7): the server says the viewer is that approver. */
  canDecide?: boolean;
}

export interface LeaveType {
  id: string;
  name: string;
  /** 0 = no yearly limit (unpaid). */
  yearlyDays: number;
  paid: boolean;
  /** CSS colour, e.g. "var(--chart-1)". */
  color: string;
}

export interface LeaveBalance {
  leaveTypeId: string;
  total: number;
  used: number;
  pending: number;
}

/** Balance joined with its leave type, ready for display. */
export interface LeaveBalanceView extends LeaveBalance {
  leaveType: LeaveType;
  /** null when the type has no yearly limit. */
  remaining: number | null;
}

/**
 * pending_manager: waiting for the person's manager (first step: the CTO for Development, the Director for the CTO,
 *   Sales and Finance, the CEO / Founder / Owner only for the Director's own leave).
 * pending_director: the CTO approved an developer's leave and it now waits for the Director (second step).
 */
export type LeaveStatus = "pending_manager" | "pending_director" | "approved" | "rejected" | "cancelled";

export interface LeaveRequest {
  id: string;
  number: string;
  empId: string;
  leaveTypeId: string;
  from: string;
  to: string;
  days: number;
  halfDay?: boolean;
  reason: string;
  status: LeaveStatus;
  chain: ApprovalStep[];
  at: string;
  /** Live (m7): the server says the viewer must decide the current step. */
  canDecide?: boolean;
  /** Live (m7): the server says the viewer (the requester) may cancel it now. */
  canCancel?: boolean;
}

export interface Holiday {
  date: string;
  name: string;
}

export interface WorkSchedule {
  startHour: number;
  startMinute: number;
  graceMinutes: number;
  endHour: number;
  workingDays: number[];
  officeOnlyCheckIn: boolean;
  /** Regular minutes per day (default 420 = 7 hours); time above it is additional, information only. */
  regularMinutesPerDay?: number;
}

export type TodayState = "in" | "late" | "not_in" | "leave" | "checked_out" | "off";

export interface TeamTodayRow {
  empId: string;
  state: TodayState;
  checkIn?: string;
  checkOut?: string;
  firstLogin?: string;
  lateMinutes?: number;
  leaveTypeName?: string;
  /** Worked minutes of the closed sessions so far that day. */
  workedMinutes?: number;
}

export interface TeamMonthRow {
  empId: string;
  present: number;
  late: number;
  leave: number;
  absent: number;
  missedCheckout: number;
  /** Sessions closed by the 30-minute inactivity rule, counted apart from missed check-outs. */
  autoCheckouts: number;
  workedMinutes: number;
  regularMinutes: number;
  additionalMinutes: number;
  workingDays: number;
  /** Average minutes between check-in and first login (positive = login after check-in). */
  avgLoginGapMin: number | null;
  avgCheckIn: string | null;
  /** Hours behind the month's regular hours (the current month up to today, a past month in full). Null: no work schedule set. */
  behindMinutes: number | null;
}

export interface LeaveCalendarEntry {
  requestId: string;
  empId: string;
  /** "" when the viewer may only see that the person is away (a teammate or their manager, not in their scope). */
  leaveTypeId: string;
  from: string;
  to: string;
  status: LeaveStatus;
  /** Task deadlines that fall inside this leave (plan §11). */
  deadlineClashes: { taskId: string; number: string; title: string; deadline: string }[];
}

export interface NewLeaveInput {
  leaveTypeId: string;
  from: string;
  to: string;
  halfDay: boolean;
  reason: string;
}

export interface NewCorrectionInput {
  date: string;
  checkIn?: string;
  checkOut?: string;
  /** The session to fix (needed when the day has more than one). */
  sessionId?: string;
  /** Add a missing session instead (both times required). */
  addSession?: boolean;
  reason: string;
}
