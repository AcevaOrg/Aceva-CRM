import { z } from 'zod';
import { empIdSchema } from './events';
import { clockTimeSchema, daySchema, decisionNoteSchema, decisionReasonSchema, monthSchema } from './shared';

/**
 * Module 7 attendance and leave: request schemas (validated by the server with createZodDto) and response types, shared with the website.
 * Owner: Track A. Other tracks read this file; they never edit it. A breaking change is coordinated through the schema owner.
 *
 * Days are Pakistan calendar days 'YYYY-MM-DD', months 'YYYY-MM', clock times 'HH:MM' Pakistan time, instants ISO 8601 UTC.
 * People are Emp-IDs. Leave day counts are numbers with at most one decimal (half days are 0.5).
 */

// --------------------------------------------------------------------------- queries

export const attendanceMonthQuerySchema = z.object({ month: monthSchema });
export const attendanceDayQuerySchema = z.object({ date: daySchema.optional() });
export const yearQuerySchema = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
export const attendanceHolidaysQuerySchema = yearQuerySchema.extend({ includeArchived: z.enum(['true', 'false']).optional() });

const listScope = z.enum(['mine', 'team']).default('mine');
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(200).default(50);

export const correctionListQuerySchema = z.object({
  scope: listScope,
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
  page,
  pageSize,
});
export type CorrectionListQuery = z.infer<typeof correctionListQuerySchema>;

export const leaveRequestListQuerySchema = z.object({
  scope: listScope,
  status: z.enum(['pending', 'pending_manager', 'pending_director', 'approved', 'rejected', 'cancelled']).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  page,
  pageSize,
});
export type LeaveRequestListQuery = z.infer<typeof leaveRequestListQuerySchema>;

export const leavePreviewQuerySchema = z.object({
  leaveTypeId: z.uuid(),
  from: daySchema,
  to: daySchema,
  halfDay: z.enum(['true', 'false']).optional(),
});

// --------------------------------------------------------------------------- requests

/** The body of check-in / check-out is ignored: the time always comes from the server clock. */
export const checkInRequestSchema = z.object({}).passthrough();

export const correctionRequestSchema = z
  .object({
    /** The attendance WORK day (noon to noon, docs/PLAN-ATTENDANCE-SESSIONS.md D1). */
    date: daySchema,
    /** 'HH:MM': 12:00 to 23:59 is on `date`, 00:00 to 11:59 is the morning after (instantOnWorkDay). */
    checkIn: clockTimeSchema.optional(),
    checkOut: clockTimeSchema.optional(),
    /** The session to fix. May be left out only when the day has exactly one session (otherwise 400 choose_session). */
    sessionId: z.uuid().optional(),
    /** Ask to ADD a missing session instead of fixing one: needs both times and no sessionId. */
    addSession: z.boolean().optional(),
    reason: z.string().trim().min(5, 'Please give a reason (at least 5 characters)').max(500),
  })
  // The order of the two times is checked by the server with the work-day rule: "01:30" is the morning after and comes AFTER "19:10".
  .refine((v) => v.checkIn || v.checkOut, { message: 'Give the check-in time, the check-out time or both', path: ['checkIn'] })
  .refine((v) => !v.addSession || (v.checkIn && v.checkOut), { message: 'A missing session needs both the check-in and the check-out time', path: ['checkOut'] })
  .refine((v) => !(v.addSession && v.sessionId), { message: 'Choose a session to fix, or add a missing one, not both', path: ['sessionId'] });
export type CorrectionRequest = z.infer<typeof correctionRequestSchema>;

export const leaveRequestSchema = z
  .object({
    leaveTypeId: z.uuid(),
    from: daySchema,
    to: daySchema,
    halfDay: z.boolean().default(false),
    reason: z.string().trim().min(3, 'Please give a reason').max(500),
  })
  .refine((v) => v.to >= v.from, { message: 'The end date cannot be before the start date', path: ['to'] })
  .refine((v) => !v.halfDay || v.from === v.to, { message: 'A half day is a single day', path: ['halfDay'] });
export type LeaveRequestInput = z.infer<typeof leaveRequestSchema>;

export const approveSchema = decisionNoteSchema;
export const cancelSchema = z.object({ reason: z.string().trim().max(500).optional() });

const weekdaysSchema = z
  .array(z.number().int().min(1).max(7))
  .min(1, 'Choose at least one working day')
  .max(7)
  .refine((v) => new Set(v).size === v.length, 'Each weekday once');

export const workScheduleRequestSchema = z
  .object({
    effectiveFrom: daySchema,
    start: clockTimeSchema,
    end: clockTimeSchema,
    graceMinutes: z.number().int().min(0).max(240),
    workingWeekdays: weekdaysSchema,
    officeOnlyCheckIn: z.boolean().default(false),
    /** Regular working minutes per day; time above it is additional (information only). Fixed for a day at its first check-in. */
    regularMinutesPerDay: z.number().int().min(60).max(1440).default(420),
    reason: decisionReasonSchema,
  })
  // An end earlier than the start means the shift runs past midnight and ends the next morning (7 PM to 2 AM). Only the same time is refused.
  .refine((v) => v.end !== v.start, { message: 'Working hours cannot start and end at the same time', path: ['end'] });
export type WorkScheduleRequest = z.infer<typeof workScheduleRequestSchema>;

export const holidayRequestSchema = z.object({ date: daySchema, name: z.string().trim().min(2).max(120), reason: decisionReasonSchema });
export const holidayRenameSchema = z.object({ name: z.string().trim().min(2).max(120), reason: decisionReasonSchema });
export const archiveSchema = z.object({ reason: decisionReasonSchema });

/** Leave days per year: null = no yearly limit. At most one decimal (half days). */
const leaveDaysValue = z.number().min(0).max(366).refine((v) => Number.isInteger(v * 2), 'Use whole or half days');

export const leaveTypeRequestSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_]{1,30}$/, 'A short lowercase key, e.g. maternity'),
  name: z.string().trim().min(2).max(60),
  yearlyDays: leaveDaysValue.nullable(),
  paid: z.boolean(),
  color: z.string().trim().max(40).optional(),
  reason: decisionReasonSchema,
});
export const leaveTypeUpdateSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  yearlyDays: leaveDaysValue.nullable().optional(),
  paid: z.boolean().optional(),
  color: z.string().trim().max(40).optional(),
  reason: decisionReasonSchema,
});

export const entitlementRequestSchema = z.object({
  empId: empIdSchema,
  leaveTypeId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  days: leaveDaysValue,
  reason: decisionReasonSchema,
});
export const entitlementQuerySchema = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional(), empId: empIdSchema.optional() });

const ipv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(\/(3[0-2]|[12]?\d))?$/;
export const officeNetworkRequestSchema = z.object({
  officeCode: z.string().trim().min(2).max(40),
  cidr: z.string().trim().regex(ipv4, 'An IPv4 address (203.0.113.7) or range (203.0.113.0/24)'),
  label: z.string().trim().max(80).optional(),
  reason: decisionReasonSchema,
});

// --------------------------------------------------------------------------- responses

export type AttendanceDayStatus = 'on_time' | 'late' | 'missed_checkout' | 'absent' | 'leave' | 'holiday' | 'weekend' | 'future';

export interface WorkScheduleView {
  id: string;
  effectiveFrom: string;
  /** 'HH:MM' Pakistan time. */
  start: string;
  end: string;
  graceMinutes: number;
  /** start + grace, 'HH:MM': a check-in at this minute is still on time. */
  graceEnd: string;
  /** The shift runs past midnight: it ends on the morning after the day it starts (7 PM to 2 AM). The day it starts is the day it belongs to. */
  endsNextDay: boolean;
  workingWeekdays: number[];
  officeOnlyCheckIn: boolean;
  /** Regular working minutes per day (default 420 = 7 hours). Time above it is additional (information only). */
  regularMinutesPerDay: number;
  note: string | null;
}

export interface WorkScheduleResponse {
  /** The schedule in force today (null only if none was ever set). */
  current: WorkScheduleView | null;
  /** Schedules that start after today. */
  upcoming: WorkScheduleView[];
  /** Every schedule, newest first (history is never rewritten). */
  history: WorkScheduleView[];
}

export interface AttendanceRecordTimes {
  checkIn: string | null;
  checkOut: string | null;
}

/** How a work session started: the check-in button, an approved correction that added it, or copied from an old one-row day. */
export type AttendanceSessionOrigin = 'live' | 'correction' | 'backfill';
/** Why a session ended: the person checked out, 30 minutes without activity, the old 2:00 AM close (history only), a correction. */
export type AttendanceSessionCloseReason = 'manual' | 'idle' | 'end_of_hours' | 'correction';

/** One check-in to check-out of a work day (docs/PLAN-ATTENDANCE-SESSIONS.md). Times are effective (corrected where approved). */
export interface AttendanceSessionView {
  id: string;
  checkIn: string | null;
  checkOut: string | null;
  /** The original server times, present only when a correction changed them. */
  original: AttendanceRecordTimes | null;
  origin: AttendanceSessionOrigin;
  closeReason: AttendanceSessionCloseReason | null;
  /** Still running (no check-out yet). */
  open: boolean;
  /** An old day that was never closed: counts 0 minutes until corrected. */
  unclosed: boolean;
  /** For an automatic check-out: the last activity the check-out time was taken from. */
  lastActivityAt: string | null;
  /** Whole minutes of a closed session (null while open or unclosed). */
  minutes: number | null;
}

/** A day's hours (closed sessions only). regular = min(worked, threshold), additional = worked - regular. Information only. */
export interface DayHoursView {
  workedMinutes: number;
  regularMinutes: number;
  additionalMinutes: number;
  /** The regular-minutes threshold fixed for this day at its first check-in (420 = 7 hours). */
  thresholdMinutes: number;
}

export interface TodayResponse {
  empId: string;
  /** The WORK day: for a shift that runs past midnight, a check-in at 1 AM still belongs to the day the shift started (yesterday). */
  date: string;
  serverTime: string;
  workingDay: boolean;
  holiday: string | null;
  /** Approved leave today (type name), if any. */
  leave: string | null;
  schedule: WorkScheduleView | null;
  /** Effective times (corrected where a correction was approved). */
  checkIn: string | null;
  checkOut: string | null;
  lateMinutes: number;
  missedCheckout: boolean;
  status: AttendanceDayStatus;
  /** Today's sessions, oldest first. `checkIn` above is the first effective check-in, `checkOut` the last check-out. */
  sessions: AttendanceSessionView[];
  /** A session is open now. */
  openSession: boolean;
  /** Stored hours of the closed sessions. */
  hours: DayHoursView;
  /** worked minutes INCLUDING the running session up to serverTime: for the card only, never stored. */
  liveWorkedMinutes: number;
  /** Sessions closed by the 30-minute inactivity rule (never counted as missed check-outs). */
  autoCheckouts: number;
  canCheckIn: boolean;
  canCheckOut: boolean;
  /** False when office-only check-in is on and this connection is not one of the person's office networks. */
  checkInAllowedHere: boolean;
  /**
   * Where this moment falls against the OFFICIAL hours (information only since attendance sessions: check-in is allowed at any time;
   * the official hours decide lateness and absence).
   */
  checkInWindow: CheckInWindow;
  /** The next day and 'HH:MM' at which the official hours start; null inside them, or when none is in the next 31 days. */
  nextCheckIn: { date: string; start: string } | null;
}

/**
 * 'open': a working day, from the start of working hours up to (not including) the end. A shift that runs past midnight stays open
 * until its end the next morning (7 PM to 2 AM: open from 7 PM, and until 2 AM the morning after). 'before_hours' and 'after_hours':
 * a working day outside those hours. 'day_off': a weekend or a public holiday. With no work schedule set it is 'open'.
 */
export type CheckInWindow = 'open' | 'before_hours' | 'after_hours' | 'day_off';

export interface AttendanceDayView {
  empId: string;
  date: string;
  status: AttendanceDayStatus;
  /** Effective times (an approved correction replaces the original here). */
  checkIn: string | null;
  checkOut: string | null;
  /** The original server times, present only when a correction changed them. The original is always kept. */
  original: AttendanceRecordTimes | null;
  lateMinutes: number;
  missedCheckout: boolean;
  /** First login that Pakistan day (from the login sessions, Module 2). */
  firstLogin: string | null;
  /** The latest correction for this day, if any. */
  correctionId: string | null;
  correctionStatus: 'pending' | 'approved' | 'rejected' | 'cancelled' | null;
  /** Holiday name, leave type, "Half day", "Not employed"... */
  note: string | null;
  /** The day's sessions, oldest first (empty when none). */
  sessions: AttendanceSessionView[];
  /** Stored hours (closed sessions); null when the person has no session that day. */
  hours: DayHoursView | null;
  /** Sessions closed by the 30-minute inactivity rule. */
  autoCheckouts: number;
}

export interface AttendanceMonthResponse {
  empId: string;
  month: string;
  locked: boolean;
  days: AttendanceDayView[];
  totals: {
    workingDays: number;
    present: number;
    late: number;
    leave: number;
    absent: number;
    missedCheckouts: number;
    /** Sessions closed by the 30-minute inactivity rule, counted apart from missed check-outs. */
    autoCheckouts: number;
    workedMinutes: number;
    regularMinutes: number;
    additionalMinutes: number;
  };
}

export type TeamTodayState = 'in' | 'late' | 'not_in' | 'leave' | 'checked_out' | 'off';

export interface TeamTodayRowView {
  empId: string;
  name: string;
  state: TeamTodayState;
  checkIn: string | null;
  checkOut: string | null;
  firstLogin: string | null;
  lateMinutes: number;
  leaveTypeName: string | null;
  /** Worked minutes of the closed sessions so far that day. */
  workedMinutes: number;
}

export interface TeamTodayResponse {
  date: string;
  workingDay: boolean;
  rows: TeamTodayRowView[];
}

export interface TeamMonthRowView {
  empId: string;
  name: string;
  present: number;
  late: number;
  /** Approved leave on working days (half days 0.5). */
  leave: number;
  absent: number;
  missedCheckouts: number;
  autoCheckouts: number;
  workedMinutes: number;
  regularMinutes: number;
  additionalMinutes: number;
  /** Working days of the month so far (up to today) within the person's employment. */
  workingDays: number;
  /** Average check-in 'HH:MM' Pakistan time. */
  avgCheckIn: string | null;
  /** Average minutes from check-in to first login (positive = login after check-in). */
  avgLoginGapMin: number | null;
  /**
   * Hours behind the month's regular hours (attendance-hours.ts): the current month up to today, the same figure the person sees on
   * My attendance; a past month against the whole month. Null when no work schedule is set.
   */
  behindMinutes: number | null;
}

export interface TeamMonthResponse {
  month: string;
  /** Working days in the whole month. */
  monthWorkingDays: number;
  rows: TeamMonthRowView[];
}

export interface CorrectionView {
  id: string;
  empId: string;
  name: string;
  date: string;
  original: AttendanceRecordTimes;
  requested: AttendanceRecordTimes;
  /** The session this request fixes (null for a one-row day before sessions, or when it adds a session). */
  sessionId: string | null;
  /** The request adds a missing session. */
  addSession: boolean;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** For a pending correction: who must decide now (Module 1 routing). */
  approverEmpId: string | null;
  /** True when the caller is that approver. */
  canDecide: boolean;
}

export interface LeaveTypeView {
  id: string;
  key: string;
  name: string;
  /** Null = no yearly limit. */
  yearlyDays: number | null;
  paid: boolean;
  color: string | null;
  archived: boolean;
}

export interface LeaveBalanceItem {
  leaveTypeId: string;
  key: string;
  name: string;
  paid: boolean;
  color: string | null;
  /** The entitlement for the year (null = no limit). */
  total: number | null;
  /** True when the entitlement comes from a personal override. */
  overridden: boolean;
  used: number;
  pending: number;
  /** total - used - pending (null = no limit). */
  remaining: number | null;
}

export interface LeaveBalancesResponse {
  empId: string;
  year: number;
  balances: LeaveBalanceItem[];
}

export type LeaveStatusValue = 'pending_manager' | 'pending_director' | 'approved' | 'rejected' | 'cancelled';
export type LeaveStepState = 'done' | 'waiting' | 'pending' | 'skipped' | 'rejected';

export interface LeaveChainStep {
  step: number;
  /** "Manager", "Director", or "Cancelled". */
  label: string;
  /** The person who decided (done/rejected) or who must decide now / next (waiting/pending). */
  approverEmpId: string | null;
  approverName: string | null;
  state: LeaveStepState;
  /** 'manager' | 'stand_in' | 'self' (cancellation). */
  via: string | null;
  at: string | null;
  note: string | null;
}

export interface LeaveRequestView {
  id: string;
  number: string;
  empId: string;
  name: string;
  leaveTypeId: string;
  leaveTypeName: string;
  paid: boolean;
  from: string;
  to: string;
  days: number;
  halfDay: boolean;
  reason: string;
  status: LeaveStatusValue;
  createdAt: string;
  chain: LeaveChainStep[];
  /** True when the caller must decide the current step. */
  canDecide: boolean;
  /** True when the caller (the requester) may cancel it now. */
  canCancel: boolean;
}

export interface LeavePreviewResponse {
  days: number;
  /** Remaining before this request (null = no limit). */
  remaining: number | null;
  /** Remaining after this request (null = no limit). */
  remainingAfter: number | null;
  firstApproverEmpId: string | null;
  needsDirector: boolean;
  /** Who would decide, step by step, if the request were sent now (Module 1 routing: stand-ins and leavers included). */
  chain: LeaveChainStep[];
}

export interface LeaveCalendarEntryView {
  requestId: string;
  number: string;
  empId: string;
  name: string;
  leaveTypeId: string;
  leaveTypeName: string;
  from: string;
  to: string;
  days: number;
  halfDay: boolean;
  status: LeaveStatusValue;
}

export interface AttendanceHolidayView {
  id: string;
  date: string;
  name: string;
  archived: boolean;
}

export interface EntitlementView {
  id: string;
  empId: string;
  leaveTypeId: string;
  year: number;
  days: number;
  reason: string;
}

export interface OfficeNetworkView {
  id: string;
  officeCode: string;
  officeName: string;
  cidr: string;
  label: string | null;
  archived: boolean;
}
