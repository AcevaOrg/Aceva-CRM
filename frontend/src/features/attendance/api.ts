/**
 * Module 7 service functions. Mock today; each JSDoc names the real endpoint (spec §7.3).
 * Today's own check-in comes from the session store (the topbar pill and the check-in card share it).
 */
import { endOfMonth, startOfMonth } from "date-fns";
import { hoursBehind, hoursPeriod, monthRangeOf, weekRangeOf, type HoursBehindInput, type MyHoursResponse } from "@aceva/contracts";
import { ApiError, mock, notFound } from "@/lib/api/mock";
import { isLive } from "@/lib/api/http";
import { descendantsOf, isInScope } from "@/lib/auth/scope";
import { mockSessionsOf, useSession } from "@/lib/auth/session";
import { getViewer } from "@/lib/auth/viewer";
import { employeesTable } from "@/lib/directory";
import { companyToday, isoDay, isWorkingDay } from "@/lib/dates";
import { uid } from "@/lib/utils";
import { nextNumber, table } from "@/mocks/db";
import { HOLIDAYS, HOLIDAY_DATES } from "@/mocks/seed/calendar";
import {
  LEAVE_TYPES, seedAttendance, seedBaseUsed, seedCorrections, seedLeaveRequests, TODAY_PLAN,
} from "@/mocks/seed/attendance";
import { tasksTable } from "@/features/tasks/api";
import { isOpen } from "@/features/tasks/logic";
import { liveAttendanceApi } from "./live-api";
import {
  averageClock, buildLeaveChain, correctionApprover, dayHoursOf, DEFAULT_REGULAR_MINUTES, DEFAULT_SCHEDULE, hoursTotals, isPendingLeave, lateMinutes, leaveDays, liveWorkedMinutes,
  minutesBetween, sessionViewsOf,
} from "./logic";
import type {
  AttendanceCorrection, AttendanceDay, LeaveBalanceView, LeaveCalendarEntry, LeaveRequest, LeaveType, NewCorrectionInput,
  NewLeaveInput, TeamMonthRow, TeamTodayRow,
} from "./types";

export const attendanceTable = () => table<AttendanceDay>("attendance.days", seedAttendance);
export const correctionsTable = () => table<AttendanceCorrection>("attendance.corrections", seedCorrections);
const leaveTypesTable = () => table<LeaveType>("attendance.leave_types", () => structuredClone(LEAVE_TYPES));
const baseUsedTable = () => table<{ empId: string; leaveTypeId: string; used: number }>("attendance.base_used", seedBaseUsed);
export const leaveRequestsTable = () => table<LeaveRequest>("attendance.leave_requests", seedLeaveRequests);

const holidayName = (iso: string) => HOLIDAYS.find((h) => h.date === iso)?.name;

function approvedLeaveOn(empId: string, iso: string) {
  return leaveRequestsTable().find((r) => r.empId === empId && r.status === "approved" && r.from <= iso && r.to >= iso);
}

function hm(day: Date, clock: string) {
  const [h, m] = clock.split(":").map(Number);
  const d = new Date(day);
  d.setHours(h, m, 0, 0);
  return d;
}

/** Today's record: the viewer's comes from the session; others from the seed plan. Hours count the closed sessions only. */
function todayRecord(empId: string): AttendanceDay {
  const now = new Date();
  const date = isoDay(now);
  const session = useSession.getState();
  if (empId === session.empId) {
    const c = session.checks[empId];
    if (c && c.date === date && c.in) {
      // Lateness comes from the day's first check-in only.
      const lm = lateMinutes(c.in);
      const sessions = sessionViewsOf(mockSessionsOf(c), `today-${empId}`);
      const open = sessions.some((s) => s.open);
      return {
        empId,
        date,
        checkIn: c.in,
        checkOut: open ? undefined : c.out,
        status: lm > 0 ? "late" : "on_time",
        lateMinutes: lm || undefined,
        firstLogin: session.signedInAt ?? undefined,
        sessions,
        hours: dayHoursOf(sessions),
        autoCheckouts: 0,
      };
    }
    return { empId, date, status: "future", firstLogin: session.signedInAt ?? undefined, sessions: [] };
  }
  const plan = TODAY_PLAN[empId];
  if (plan?.inAt) {
    const inAt = hm(now, plan.inAt);
    if (inAt <= now) {
      const lm = lateMinutes(inAt);
      const login = new Date(inAt.getTime() + (plan.loginGap ?? 2) * 60_000);
      const sessions = sessionViewsOf([{ in: inAt.toISOString() }], `today-${empId}`);
      return {
        empId,
        date,
        checkIn: inAt.toISOString(),
        status: lm > 0 ? "late" : "on_time",
        lateMinutes: lm || undefined,
        firstLogin: login <= now ? login.toISOString() : undefined,
        sessions,
        hours: dayHoursOf(sessions),
        autoCheckouts: 0,
      };
    }
  }
  return { empId, date, status: "future", sessions: [] };
}

/** One day for one person, combining weekends, holidays, approved leave and check-ins. */
function dayFor(empId: string, date: Date): AttendanceDay {
  const iso = isoDay(date);
  const today = isoDay(new Date());
  const emp = employeesTable().find((e) => e.empId === empId);
  if (iso > today || (emp && iso < isoDay(emp.joiningDate))) return { empId, date: iso, status: "future", sessions: [] };
  const leave = approvedLeaveOn(empId, iso);
  const holiday = holidayName(iso);
  const weekend = date.getDay() === 0 || date.getDay() === 6;
  if (iso === today) {
    const rec = todayRecord(empId);
    // Check-in works on any day; on a weekend or holiday the day keeps its type (the hours are shown beside it), never late.
    if (rec.checkIn && (holiday || weekend)) return { ...rec, status: holiday ? "holiday" : "weekend", lateMinutes: undefined, note: holiday };
    if (rec.checkIn) return rec;
    if (leave && !weekend && !holiday) return { empId, date: iso, status: "leave", sessions: [], note: leaveTypesTable().find((t) => t.id === leave.leaveTypeId)?.name };
    if (holiday) return { ...rec, status: "holiday", note: holiday };
    if (weekend) return { ...rec, status: "weekend" };
    return rec;
  }
  // Days with no session carry an empty list, like the server (so the day sheet offers "add a session").
  if (holiday) return { empId, date: iso, status: "holiday", note: holiday, sessions: [] };
  if (weekend) return { empId, date: iso, status: "weekend", sessions: [] };
  if (leave) return { empId, date: iso, status: "leave", sessions: [], note: leaveTypesTable().find((t) => t.id === leave.leaveTypeId)?.name };
  const rec = attendanceTable().find((d) => d.empId === empId && d.date === iso);
  return rec ?? { empId, date: iso, status: "absent", sessions: [] };
}

function monthDays(month: string) {
  const [y, m] = month.split("-").map(Number);
  const start = startOfMonth(new Date(y, m - 1, 1));
  const end = endOfMonth(start);
  const out: Date[] = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) out.push(new Date(d));
  return out;
}

/**
 * Attendance metric input for Performance (plan §10 "A"): days present on time ÷ working days so far.
 * Synchronous, mock-mode only; live mode reads it from GET /performance/live.
 */
export function attendanceRate(empId: string, month: string) {
  const days = monthDays(month).map((d) => dayFor(empId, d));
  const counted = days.filter((d) => ["on_time", "late", "missed_checkout", "absent"].includes(d.status));
  const onTime = counted.filter((d) => d.status === "on_time" || d.status === "missed_checkout").length;
  return { onTime, counted: counted.length, rate: counted.length ? (onTime / counted.length) * 100 : null };
}

const localDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/**
 * Demo mode: the input of the shared hours-behind calculation (contracts attendance-hours.ts) for one person from `from` to today
 * (or to `to` when that is earlier, as for a past month): the demo schedule, holidays and approved leave, and each day's stored
 * hours with today's running session added.
 */
function demoHoursInput(empId: string, from: string, to?: string): HoursBehindInput {
  const today = companyToday();
  const last = to && to < today ? to : today;
  const emp = employeesTable().find((e) => e.empId === empId);
  const leave: Record<string, number> = {};
  const workedMinutes: Record<string, number> = {};
  for (let d = localDate(from); isoDay(d) <= last; d.setDate(d.getDate() + 1)) {
    const iso = isoDay(d);
    const lv = approvedLeaveOn(empId, iso);
    if (lv) leave[iso] = lv.halfDay ? 0.5 : 1;
    const day = dayFor(empId, new Date(d));
    workedMinutes[iso] = iso === today ? liveWorkedMinutes(day.sessions ?? [], Date.now()) : (day.hours?.workedMinutes ?? 0);
  }
  return {
    today,
    schedules: [{ effectiveFrom: "2000-01-01", workingWeekdays: DEFAULT_SCHEDULE.workingDays.map((w) => w || 7), regularMinutesPerDay: DEFAULT_SCHEDULE.regularMinutesPerDay ?? DEFAULT_REGULAR_MINUTES }],
    holidays: HOLIDAY_DATES,
    leave,
    joiningDate: emp ? isoDay(emp.joiningDate) : "2000-01-01",
    lastWorkingDay: emp?.lastWorkingDay ? isoDay(emp.lastWorkingDay) : null,
    workedMinutes,
  };
}

function assertScope(empId: string) {
  const me = getViewer().employee.empId;
  if (!isInScope(me, empId)) throw new ApiError("forbidden", "You can only see your own attendance and your team's.", 403);
}

/**
 * The people a viewer sees on team boards and the leave calendar.
 * CEO / Founder / Owner: everyone (view only). Director: everyone below (CTO, Sales, Finance, Development).
 * CTO: Development. Sales, Finance and Development manage no one: their peers in the same department with the
 * same manager (so Sales never see Finance or the CTO, and Development never see Sales).
 */
function teamOf(me: string) {
  const below = descendantsOf(me);
  if (below.length) return below;
  const self = employeesTable().find((e) => e.empId === me);
  return employeesTable()
    .filter((e) => e.reportsTo && e.reportsTo === self?.reportsTo && e.departmentId === self?.departmentId && e.role === self?.role && e.status !== "left")
    .map((e) => e.empId);
}

/** Apply a leave decision (shared by the Leave screen and the Approvals inbox). */
export function applyLeaveDecision(req: LeaveRequest, approve: boolean, me: string, note?: string) {
  const now = new Date().toISOString();
  const idx = req.chain.findIndex((s) => s.state === "waiting");
  if (idx < 0) return;
  if (!approve) {
    req.chain[idx] = { ...req.chain[idx], empId: me, state: "rejected", at: now, note };
    req.chain = req.chain.map((s, i) => (i > idx ? { ...s, state: "skipped" } : s));
    req.status = "rejected";
    return;
  }
  req.chain[idx] = { ...req.chain[idx], empId: me, state: "done", at: now, note };
  if (idx + 1 < req.chain.length) {
    req.chain[idx + 1] = { ...req.chain[idx + 1], state: "waiting" };
    req.status = "pending_director";
  } else req.status = "approved";
}

/** The person who must act on a pending leave request now (null when none). */
export function currentLeaveApprover(req: LeaveRequest) {
  if (!isPendingLeave(req.status)) return null;
  return req.chain.find((s) => s.state === "waiting")?.empId ?? null;
}

export function applyCorrectionDecision(c: AttendanceCorrection, approve: boolean, me: string, note?: string) {
  c.status = approve ? "approved" : "rejected";
  c.decidedBy = me;
  c.decidedAt = new Date().toISOString();
  c.decisionNote = note;
  if (!approve) return;
  const list = attendanceTable();
  let rec = list.find((d) => d.empId === c.empId && d.date === c.date);
  if (!rec) {
    rec = { empId: c.empId, date: c.date, status: "absent", sessions: [] };
    list.push(rec);
  }
  rec.correctionId = c.id;
  // Per session (the same rules as the server): fix the named session (its original times are kept), or add the missing one.
  const sessions = [...(rec.sessions ?? [])];
  const target = c.sessionId ? sessions.findIndex((s) => s.id === c.sessionId) : sessions.length === 1 ? 0 : -1;
  if (c.addSession || target < 0) {
    const [added] = sessionViewsOf([{ in: c.requested.checkIn ?? c.requested.checkOut!, out: c.requested.checkOut, closeReason: "correction", origin: "correction" }], `cor-${c.id}`);
    // An old one-row request with only a check-in: a past session with no end counts nothing until corrected again.
    sessions.push(c.requested.checkIn && c.requested.checkOut ? added : { ...added, open: false, unclosed: true });
  } else {
    const s = sessions[target];
    const checkIn = c.requested.checkIn ?? s.checkIn;
    const checkOut = c.requested.checkOut ?? s.checkOut;
    sessions[target] = {
      ...s,
      checkIn,
      checkOut,
      original: s.original ?? { checkIn: s.checkIn, checkOut: s.checkOut },
      open: false,
      closeReason: c.requested.checkOut ? "correction" : s.closeReason,
      minutes: checkIn && checkOut ? Math.floor((Date.parse(checkOut) - Date.parse(checkIn)) / 60_000) : null,
    };
  }
  sessions.sort((a, b) => (a.checkIn ?? "").localeCompare(b.checkIn ?? ""));
  rec.sessions = sessions;
  rec.hours = dayHoursOf(sessions);
  rec.autoCheckouts = sessions.filter((s) => s.closeReason === "idle").length;
  rec.checkIn = sessions[0]?.checkIn ?? undefined;
  rec.checkOut = sessions[sessions.length - 1]?.checkOut ?? undefined;
  // Lateness is recomputed from the first check-in (an added earlier session can make the day on time).
  const lm = rec.checkIn ? lateMinutes(rec.checkIn) : 0;
  rec.lateMinutes = lm || undefined;
  rec.status = !rec.checkIn ? "absent" : lm > 0 ? "late" : "on_time";
}

function balancesFor(empId: string): LeaveBalanceView[] {
  const year = new Date().getFullYear();
  const reqs = leaveRequestsTable().filter((r) => r.empId === empId && new Date(r.from).getFullYear() === year);
  return leaveTypesTable().map((lt) => {
    const base = baseUsedTable().find((b) => b.empId === empId && b.leaveTypeId === lt.id)?.used ?? 0;
    const mine = reqs.filter((r) => r.leaveTypeId === lt.id);
    const used = base + mine.filter((r) => r.status === "approved").reduce((n, r) => n + r.days, 0);
    const pending = mine.filter((r) => isPendingLeave(r.status)).reduce((n, r) => n + r.days, 0);
    return { leaveTypeId: lt.id, total: lt.yearlyDays, used, pending, leaveType: lt, remaining: lt.yearlyDays ? lt.yearlyDays - used - pending : null };
  });
}

function clashesFor(empId: string, from: string, to: string) {
  return tasksTable()
    .filter((t) => t.assignee === empId && !t.personal && isOpen(t.status))
    .filter((t) => {
      const d = isoDay(t.deadline);
      return d >= from && d <= to;
    })
    .map((t) => ({ taskId: t.id, number: t.number, title: t.title, deadline: t.deadline }));
}

export const mockAttendanceApi = {
  /** GET /settings/work-schedule */
  schedule: () => mock(() => DEFAULT_SCHEDULE, { delay: 60 }),

  /** GET /holidays?year */
  holidays: () => mock(() => HOLIDAYS, { delay: 60 }),

  /** GET /attendance?empId&month */
  month: (empId: string, month: string) =>
    mock(() => {
      assertScope(empId);
      return monthDays(month).map((d) => dayFor(empId, d));
    }),

  /** GET /attendance/me/hours: the viewer's hours behind this week and month, up to today */
  myHours: () =>
    mock<MyHoursResponse>(() => {
      const me = getViewer().employee.empId;
      const today = companyToday();
      const week = weekRangeOf(today);
      const month = monthRangeOf(today);
      return { ...hoursBehind(demoHoursInput(me, week.from < month.from ? week.from : month.from)), serverTime: new Date().toISOString() };
    }),

  /** GET /attendance/team?date=today */
  teamToday: () =>
    mock<TeamTodayRow[]>(() => {
      const me = getViewer().employee.empId;
      // The CEO / Founder / Owner sees everyone, the Director everyone below, the CTO Development.
      // Sales, Finance and Development only see their own day.
      const below = descendantsOf(me);
      const ids = below.length ? below : [me];
      const today = isoDay(new Date());
      const off = !isWorkingDay(new Date(), HOLIDAY_DATES);
      return ids.map((empId) => {
        const leave = approvedLeaveOn(empId, today);
        const rec = todayRecord(empId);
        if (rec.checkIn) {
          // "At work" from the open session; checked out when none is open.
          const open = rec.sessions?.some((s) => s.open) ?? !rec.checkOut;
          return {
            empId,
            state: !open ? "checked_out" : rec.status === "late" ? "late" : "in",
            checkIn: rec.checkIn,
            checkOut: open ? undefined : rec.checkOut,
            firstLogin: rec.firstLogin,
            lateMinutes: rec.lateMinutes,
            workedMinutes: rec.hours?.workedMinutes ?? 0,
          } satisfies TeamTodayRow;
        }
        if (leave && !off) return { empId, state: "leave", leaveTypeName: leaveTypesTable().find((t) => t.id === leave.leaveTypeId)?.name } satisfies TeamTodayRow;
        return { empId, state: off ? "off" : "not_in" } satisfies TeamTodayRow;
      });
    }),

  /** GET /attendance/team/summary?month */
  teamMonth: (month: string) =>
    mock<TeamMonthRow[]>(() => {
      const me = getViewer().employee.empId;
      return descendantsOf(me).map((empId) => {
        const days = monthDays(month).map((d) => dayFor(empId, d));
        const counted = days.filter((d) => !["future", "weekend", "holiday"].includes(d.status));
        const withIn = counted.filter((d) => d.checkIn);
        const gaps = withIn.map((d) => minutesBetween(d.checkIn, d.firstLogin)).filter((g): g is number => g !== null);
        // Hours count on every day (weekends and holidays included), as the sum of the stored day totals.
        const totals = hoursTotals(days);
        const monthEnd = monthRangeOf(`${month}-01`).to;
        return {
          empId,
          present: counted.filter((d) => ["on_time", "late", "missed_checkout"].includes(d.status)).length,
          late: counted.filter((d) => d.status === "late").length,
          leave: counted.filter((d) => d.status === "leave").length,
          absent: counted.filter((d) => d.status === "absent").length,
          missedCheckout: counted.filter((d) => d.status === "missed_checkout").length,
          autoCheckouts: totals.autoCheckouts,
          workedMinutes: totals.workedMinutes,
          regularMinutes: totals.regularMinutes,
          additionalMinutes: totals.additionalMinutes,
          workingDays: counted.length,
          avgLoginGapMin: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
          avgCheckIn: averageClock(withIn.map((d) => d.checkIn!)),
          behindMinutes: hoursPeriod(demoHoursInput(empId, `${month}-01`, monthEnd), `${month}-01`, monthEnd).behindMinutes,
        };
      });
    }),

  /** GET /attendance/corrections?scope=mine|team */
  corrections: (scope: "mine" | "team") =>
    mock(() => {
      const me = getViewer().employee.empId;
      const below = new Set(descendantsOf(me));
      return correctionsTable()
        .filter((c) => (scope === "mine" ? c.empId === me : below.has(c.empId)))
        .sort((a, b) => b.at.localeCompare(a.at));
    }),

  /** POST /attendance/corrections */
  requestCorrection: (input: NewCorrectionInput) =>
    mock(() => {
      const me = getViewer().employee.empId;
      if (input.date >= isoDay(new Date())) throw new ApiError("validation", "You can only correct past days.");
      if (!correctionApprover(me, employeesTable()))
        throw new ApiError("validation", "Corrections are approved by the Director (the Director's own by the person above). As CEO / Founder / Owner there is no one above you, so this record can't be corrected here.");
      if (correctionsTable().some((c) => c.empId === me && c.date === input.date && c.status === "pending"))
        throw new ApiError("validation", "There is already a pending correction for this day.");
      const rec = attendanceTable().find((d) => d.empId === me && d.date === input.date);
      const sessions = rec?.sessions ?? [];
      if (input.addSession && (!input.checkIn || !input.checkOut)) throw new ApiError("validation", "A missing session needs both the check-in and the check-out time.");
      if (!input.addSession && !input.sessionId && sessions.length > 1) throw new ApiError("validation", "This day has more than one session: choose the one to fix.");
      const session = input.addSession ? undefined : input.sessionId ? sessions.find((s) => s.id === input.sessionId) : sessions[0];
      if (input.sessionId && !session) throw new ApiError("validation", "That session was not found on this day.");
      const c: AttendanceCorrection = {
        id: uid("cor"),
        empId: me,
        date: input.date,
        original: session ? { checkIn: session.checkIn ?? undefined, checkOut: session.checkOut ?? undefined } : input.addSession ? {} : { checkIn: rec?.checkIn, checkOut: rec?.checkOut },
        requested: { checkIn: input.checkIn, checkOut: input.checkOut },
        sessionId: session?.id,
        addSession: input.addSession || undefined,
        reason: input.reason,
        status: "pending",
        at: new Date().toISOString(),
      };
      correctionsTable().unshift(c);
      return c;
    }),

  /** POST /attendance/corrections/:id/{approve|reject} */
  decideCorrection: (id: string, approve: boolean, note?: string) =>
    mock(() => {
      const viewer = getViewer();
      const me = viewer.employee.empId;
      const c = correctionsTable().find((x) => x.id === id);
      if (!c) notFound("Correction");
      if (!viewer.can("attendance.approve_correction")) throw new ApiError("forbidden", "View only. The Director approves attendance corrections.", 403);
      if (c.empId === me) throw new ApiError("forbidden", "You can't approve your own correction.", 403);
      if (c.status !== "pending") throw new ApiError("validation", "This correction was already decided.");
      if (correctionApprover(c.empId, employeesTable())?.empId !== me) throw new ApiError("forbidden", "Only the Director (for the Director's own, the person above) approves this correction.", 403);
      applyCorrectionDecision(c, approve, me, note);
    }),

  /** GET /leave/types */
  leaveTypes: () => mock(() => leaveTypesTable(), { delay: 60 }),

  /** GET /leave/balances?empId */
  balances: (empId?: string) =>
    mock(() => {
      const id = empId ?? getViewer().employee.empId;
      assertScope(id);
      return balancesFor(id);
    }),

  /** GET /leave/requests?scope=mine|team */
  leaveRequests: (scope: "mine" | "team") =>
    mock(() => {
      const me = getViewer().employee.empId;
      const below = new Set(descendantsOf(me));
      return leaveRequestsTable()
        .filter((r) => (scope === "mine" ? r.empId === me : r.empId !== me && (below.has(r.empId) || r.chain.some((s) => s.empId === me))))
        .sort((a, b) => b.at.localeCompare(a.at));
    }),

  /** Task deadlines that fall inside a planned leave (shown while requesting). */
  clashes: (from: string, to: string) => mock(() => clashesFor(getViewer().employee.empId, from, to), { delay: 80 }),

  /** POST /leave/requests */
  requestLeave: (input: NewLeaveInput) =>
    mock(() => {
      const me = getViewer().employee.empId;
      const type = leaveTypesTable().find((t) => t.id === input.leaveTypeId);
      if (!type) throw new ApiError("validation", "Choose a leave type.");
      const days = leaveDays(input.from, input.to, HOLIDAY_DATES, input.halfDay);
      if (days <= 0) throw new ApiError("validation", "The dates you picked have no working days.");
      if (input.from < isoDay(new Date())) throw new ApiError("validation", "Leave can't start in the past. Ask for an attendance correction instead.");
      const bal = balancesFor(me).find((b) => b.leaveTypeId === type.id)!;
      if (bal.remaining !== null && days > bal.remaining) throw new ApiError("validation", `You have ${bal.remaining} ${type.name.toLowerCase()} days left. Choose fewer days or unpaid leave.`);
      const overlap = leaveRequestsTable().find(
        (r) => r.empId === me && (r.status === "approved" || isPendingLeave(r.status)) && r.from <= input.to && r.to >= input.from,
      );
      if (overlap) throw new ApiError("validation", `These dates overlap request ${overlap.number}.`);
      const chain = buildLeaveChain(me, employeesTable()).map((s, i) => ({ ...s, state: i === 0 ? ("waiting" as const) : ("pending" as const) }));
      const req: LeaveRequest = {
        id: uid("lv"),
        number: `LV-${String(nextNumber("leave", 430)).padStart(4, "0")}`,
        empId: me,
        leaveTypeId: type.id,
        from: input.from,
        to: input.to,
        days,
        halfDay: input.halfDay && days === 0.5,
        reason: input.reason,
        // The CEO / Founder / Owner has no one above (empty chain), so their leave is recorded as approved.
        status: chain.length ? "pending_manager" : "approved",
        chain,
        at: new Date().toISOString(),
      };
      leaveRequestsTable().unshift(req);
      return req;
    }),

  /** POST /leave/requests/:id/cancel */
  cancelLeave: (id: string) =>
    mock(() => {
      const me = getViewer().employee.empId;
      const r = leaveRequestsTable().find((x) => x.id === id);
      if (!r || r.empId !== me) notFound("Leave request");
      if (r.status === "approved" && r.from <= isoDay(new Date())) {
        const self = employeesTable().find((e) => e.empId === me);
        throw new ApiError("validation", `Leave that has started can't be cancelled. Ask ${self?.role === "director" ? "the CEO / Founder / Owner" : "the Director (HR duty)"}.`);
      }
      r.status = "cancelled";
    }),

  /** POST /leave/requests/:id/{approve|reject} */
  decideLeave: (id: string, approve: boolean, note?: string) =>
    mock(() => {
      const viewer = getViewer();
      const me = viewer.employee.empId;
      const r = leaveRequestsTable().find((x) => x.id === id);
      if (!r) notFound("Leave request");
      if (!viewer.can("leave.approve")) throw new ApiError("forbidden", "View only. The Director approves leave.", 403);
      if (r.empId === me) throw new ApiError("forbidden", "You can't approve your own leave.", 403);
      if (currentLeaveApprover(r) !== me) throw new ApiError("forbidden", "This request is waiting for someone else.", 403);
      applyLeaveDecision(r, approve, me, note);
    }),

  /** GET /leave/calendar?month&scope */
  calendar: (month: string) =>
    mock<LeaveCalendarEntry[]>(() => {
      const me = getViewer().employee.empId;
      // Full detail (type, waiting requests, task clashes) for the viewer and everyone below them.
      const scope = new Set([me, ...descendantsOf(me)]);
      // Sales and Development also see who in their own team (and their manager) is away: approved leave only,
      // without the leave type or anyone else's tasks.
      const away = new Set(teamOf(me).filter((id) => !scope.has(id)));
      const self = employeesTable().find((e) => e.empId === me);
      if (self?.reportsTo && !descendantsOf(me).length) away.add(self.reportsTo);
      const first = `${month}-01`;
      const last = isoDay(endOfMonth(new Date(`${month}-01T12:00:00`)));
      return leaveRequestsTable()
        .filter((r) => r.from <= last && r.to >= first)
        .filter((r) => (scope.has(r.empId) && (r.status === "approved" || isPendingLeave(r.status))) || (away.has(r.empId) && r.status === "approved"))
        .map((r) =>
          scope.has(r.empId)
            ? { requestId: r.id, empId: r.empId, leaveTypeId: r.leaveTypeId, from: r.from, to: r.to, status: r.status, deadlineClashes: clashesFor(r.empId, r.from, r.to) }
            : { requestId: r.id, empId: r.empId, leaveTypeId: "", from: r.from, to: r.to, status: r.status, deadlineClashes: [] },
        );
    }),

  /** Days in a request, for live counting in forms. */
  countDays: (from: string, to: string, halfDay: boolean) => leaveDays(from, to, HOLIDAY_DATES, halfDay),
};

/** Module 7 is live when NEXT_PUBLIC_LIVE_MODULES contains m7 (or the whole app is live); otherwise the in-browser mock above. */
export const attendanceApi = (isLive("m7") ? liveAttendanceApi : mockAttendanceApi) as typeof mockAttendanceApi;
