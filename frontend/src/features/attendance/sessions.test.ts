import { describe, expect, it } from "vitest";
import { instantOnWorkDay } from "@aceva/contracts";
import {
  canCheckInNow, checkInMessage, checkInPhase, correctionBoundaryFor, dayHoursOf, dayTypeLabel, DEFAULT_HOURS, hoursMinutes, hoursOf, hoursTotals, liveWorkedMinutes,
  officialHoursLine, placedMinute, sessionEndText, sessionRangeLabel, sessionViewsOf, splitHours, workDayBoundary, type CheckInPhase,
} from "./logic";
import type { AttendanceSession } from "./types";

/** The formatters join the time and AM / PM with a space that does not break; compare with a plain one. */
const plain = (s: string | null) => (s ?? "").replace(/\u00a0/g, " ");
/** An instant for a Pakistan clock time (UTC+5) on 1 December, or the morning after with `next`. */
const pk = (clock: string, next = false) => `2026-12-0${next ? 2 : 1}T${clock}+05:00`;
const night = hoursOf({ start: "19:00", end: "02:00", endsNextDay: true, graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5] });

const session = (patch: Partial<AttendanceSession>): AttendanceSession => ({
  id: "s1",
  checkIn: null,
  checkOut: null,
  original: null,
  origin: "live",
  closeReason: null,
  open: false,
  unclosed: false,
  lastActivityAt: null,
  minutes: null,
  ...patch,
});

describe("hours are shown as hours and two-digit minutes", () => {
  it("writes 7h 05m, 0h 00m and long days", () => {
    expect(hoursMinutes(425)).toBe("7h 05m");
    expect(hoursMinutes(0)).toBe("0h 00m");
    expect(hoursMinutes(60)).toBe("1h 00m");
    expect(hoursMinutes(599)).toBe("9h 59m");
    expect(hoursMinutes(-5)).toBe("0h 00m");
    expect(hoursMinutes(420.9)).toBe("7h 00m");
  });
});

describe("the first 7 hours are regular, the rest additional (AC3.1)", () => {
  it("splits 5, 7, 8 and 9 hours as the server does", () => {
    expect([300, 420, 480, 540].map((w) => splitHours(w))).toEqual([
      { regular: 300, additional: 0 },
      { regular: 420, additional: 0 },
      { regular: 420, additional: 60 },
      { regular: 420, additional: 120 },
    ]);
  });
  it("uses the day's own threshold, and regular + additional is always the total", () => {
    expect(splitHours(500, 480)).toEqual({ regular: 480, additional: 20 });
    for (const w of [0, 1, 419, 420, 421, 1439]) {
      const { regular, additional } = splitHours(w);
      expect(regular + additional).toBe(w);
    }
  });
});

describe("a day's hours come from its closed sessions", () => {
  it("adds two 4-hour sessions and leaves the gap out (AC3.2)", () => {
    const h = dayHoursOf([
      { checkIn: pk("15:00:00"), checkOut: pk("19:00:00"), unclosed: false },
      { checkIn: pk("20:00:00"), checkOut: pk("00:00:00", true), unclosed: false },
    ]);
    expect(h).toEqual({ workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60, thresholdMinutes: 420 });
  });

  it("adds the milliseconds first and rounds down once: 7 h 0 m 59 s is 420 (AC3.4)", () => {
    expect(dayHoursOf([{ checkIn: pk("19:00:00"), checkOut: pk("02:00:59", true), unclosed: false }]).workedMinutes).toBe(420);
    // Two sessions of 30.5 minutes are 61 minutes, not 30 + 30.
    expect(
      dayHoursOf([
        { checkIn: pk("19:00:00"), checkOut: pk("19:30:30"), unclosed: false },
        { checkIn: pk("20:00:00"), checkOut: pk("20:30:30"), unclosed: false },
      ]).workedMinutes,
    ).toBe(61);
  });

  it("does not store the running session or an old unclosed day (AC3.3, U1)", () => {
    const h = dayHoursOf([
      { checkIn: pk("19:00:00"), checkOut: pk("21:00:00"), unclosed: false },
      { checkIn: pk("22:00:00"), checkOut: null, unclosed: false },
      { checkIn: pk("10:00:00"), checkOut: null, unclosed: true },
    ]);
    expect(h.workedMinutes).toBe(120);
  });

  it("shows the running session live on the card only", () => {
    const sessions = [
      { checkIn: pk("19:00:00"), checkOut: pk("21:00:00"), unclosed: false, open: false },
      { checkIn: pk("22:00:00"), checkOut: null, unclosed: false, open: true },
    ];
    expect(liveWorkedMinutes(sessions, Date.parse(pk("23:30:30")))).toBe(210);
    expect(dayHoursOf(sessions).workedMinutes).toBe(120);
  });

  it("month totals are the sum of the stored days, automatic check-outs counted apart (AC3.8)", () => {
    const t = hoursTotals([
      { hours: { workedMinutes: 480, regularMinutes: 420, additionalMinutes: 60, thresholdMinutes: 420 }, autoCheckouts: 1 },
      { hours: { workedMinutes: 300, regularMinutes: 300, additionalMinutes: 0, thresholdMinutes: 420 }, autoCheckouts: 0 },
      { hours: undefined, autoCheckouts: undefined },
    ]);
    expect(t).toEqual({ workedMinutes: 780, regularMinutes: 720, additionalMinutes: 60, autoCheckouts: 1 });
  });

  it("builds demo sessions in the server's shape", () => {
    const [a, b] = sessionViewsOf([{ in: pk("19:00:00"), out: pk("20:30:00") }, { in: pk("21:00:00") }]);
    expect(a).toMatchObject({ open: false, closeReason: "manual", minutes: 90 });
    expect(b).toMatchObject({ open: true, closeReason: null, minutes: null, checkOut: null });
  });
});

describe("check-in at any time, many sessions a day (Q1)", () => {
  const base = { minute: 0, hours: DEFAULT_HOURS, allowedHere: true, serverAllows: true };

  it("never blocks a check-in because of the clock or the day", () => {
    const free: CheckInPhase[] = ["before_hours", "on_time", "late", "after_hours", "day_off", "done"];
    expect(free.map(canCheckInNow)).toEqual([true, true, true, true, true, true]);
    expect((["working", "office_only", "unavailable"] as CheckInPhase[]).map(canCheckInNow)).toEqual([false, false, false]);
  });

  it("after a check-out the person can check in again", () => {
    expect(checkInPhase({ ...base, window: "after_hours", checkedIn: true, checkedOut: true })).toBe("done");
    expect(canCheckInNow("done")).toBe(true);
    const done = checkInMessage("done", { minute: 0, hours: night, today: "2026-12-01", next: null, checkIn: pk("19:05:00"), checkOut: pk("23:00:00") });
    expect(done.detail).toContain("You can check in again at any time.");
  });

  it("the office network and the server still decide, before the official hours", () => {
    expect(checkInPhase({ ...base, window: "before_hours", checkedIn: false, checkedOut: false, allowedHere: false })).toBe("office_only");
    expect(checkInPhase({ ...base, window: "day_off", checkedIn: false, checkedOut: false, serverAllows: false })).toBe("unavailable");
  });

  it("never mentions a 2:00 AM close while checked in", () => {
    const m = checkInMessage("working", { minute: 25 * 60, hours: night, today: "2026-12-01", next: null, checkIn: pk("19:10:00"), since: pk("00:40:00", true) });
    expect(plain(m.detail)).toContain("Since 12:40 AM, on time.");
    expect(m.detail).not.toContain("2:00 AM");
  });
});

describe("the official hours give one information line", () => {
  const line = (s: Partial<Parameters<typeof officialHoursLine>[1]>) =>
    plain(officialHoursLine(night, { window: "open", minute: 0, dayOff: false, checkedIn: false, ...s }));

  it("says early, on time or late before the first check-in", () => {
    expect(line({ window: "before_hours", minute: 15 * 60 })).toBe("Official hours 7:00 PM – 2:00 AM · you are early");
    expect(line({ minute: 19 * 60 + 15 })).toBe("Official hours 7:00 PM – 2:00 AM · you are on time");
    expect(line({ minute: 21 * 60 })).toBe("Official hours 7:00 PM – 2:00 AM · you are late");
    expect(line({ window: "after_hours", minute: 27 * 60 })).toBe("Official hours 7:00 PM – 2:00 AM · you are late");
  });

  it("after the first check-in, says how it was marked; on a day off, why nobody is late", () => {
    expect(line({ checkedIn: true, lateMinutes: 105 })).toBe("Official hours 7:00 PM – 2:00 AM · marked late by 1 h 45 min");
    expect(line({ checkedIn: true })).toBe("Official hours 7:00 PM – 2:00 AM · you were on time");
    expect(line({ dayOff: true, holiday: "Quaid Day" })).toBe("Official hours 7:00 PM – 2:00 AM · Quaid Day, a public holiday");
    expect(line({ dayOff: true })).toBe("Official hours 7:00 PM – 2:00 AM · not a working day today");
    expect(officialHoursLine(null, { window: "open", minute: 0, dayOff: false, checkedIn: false })).toBeNull();
  });
});

describe("each session says how it ended (S3)", () => {
  it("an automatic check-out names the last activity, never 'missed check-out'", () => {
    const s = session({ checkIn: pk("10:00:00"), checkOut: pk("14:00:00"), closeReason: "idle", lastActivityAt: pk("14:00:00") });
    expect(plain(sessionEndText(s))).toBe("Checked out automatically at 2:00 PM (no activity for 30 minutes)");
    expect(sessionEndText(s)).not.toMatch(/missed/i);
  });

  it("an old unclosed day asks for a correction; an open one is running", () => {
    expect(sessionEndText(session({ checkIn: pk("10:00:00"), unclosed: true }))).toBe("Unclosed (old day) – ask for a correction");
    const running = session({ checkIn: pk("19:10:00"), open: true });
    expect(sessionEndText(running)).toBe("Running");
    expect(plain(sessionRangeLabel(running))).toBe("7:10 PM – running");
    expect(sessionEndText(session({ checkIn: pk("19:10:00"), checkOut: pk("01:00:00", true), closeReason: "end_of_hours" }))).toContain("missed check-out");
    expect(sessionEndText(session({ checkIn: pk("19:10:00"), checkOut: pk("23:00:00"), closeReason: "manual" }))).toBe("Checked out");
  });
});

describe("correction times are placed on the noon work day (AC6.5)", () => {
  it("12:00 to 23:59 is the same day, 00:00 to 11:59 the morning after", () => {
    expect(["15:00", "23:30", "03:00", "11:59", "12:00"].map((c) => placedMinute(c))).toEqual([900, 1410, 1620, 2159, 720]);
    // So a 1:30 AM check-out comes after a 7:10 PM check-in.
    expect(placedMinute("19:10") < placedMinute("01:30")).toBe(true);
  });

  it("agrees with the contract's instantOnWorkDay", () => {
    for (const clock of ["15:00", "23:30", "03:00", "11:59", "12:00"]) {
      const minutes = (instantOnWorkDay("2026-12-01", clock).getTime() - Date.parse("2026-12-01T00:00:00+05:00")) / 60_000;
      expect(minutes).toBe(placedMinute(clock));
    }
  });

  it("the day changes at noon, or at an old schedule's earlier start", () => {
    expect(workDayBoundary(night)).toBe(720);
    expect(workDayBoundary(DEFAULT_HOURS)).toBe(540); // an old 9 AM schedule
    expect(workDayBoundary(null)).toBe(720);
    expect(placedMinute("09:10", 540)).toBe(550);
    expect(placedMinute("08:50", 540)).toBe(530 + 1440);
  });
});

describe("the day type is shown beside the hours (Q3)", () => {
  it("names weekends, holidays and leave, and nothing for a working day", () => {
    expect(dayTypeLabel({ status: "weekend" })).toBe("Weekend");
    expect(dayTypeLabel({ status: "holiday", note: "Quaid Day" })).toBe("Holiday: Quaid Day");
    expect(dayTypeLabel({ status: "leave", note: "Sick" })).toBe("Leave: Sick");
    expect(dayTypeLabel({ status: "late" })).toBeNull();
  });
});

describe("the checked-out message follows what the server allows (review W3)", () => {
  const base = { minute: 23 * 60, hours: night, today: "2026-12-01", next: null, checkIn: pk("19:05:00"), checkOut: pk("22:00:00") };

  it("promises another check-in only when one is allowed", () => {
    expect(checkInMessage("done", { ...base, blocked: null }).detail).toContain("You can check in again at any time.");
    expect(checkInMessage("done", base).detail).toContain("You can check in again at any time.");
  });

  it("says why when the server refuses another check-in", () => {
    const office = checkInMessage("done", { ...base, blocked: "office_only" }).detail;
    expect(office).not.toContain("check in again at any time");
    expect(office).toContain("connect to the office network");
    const locked = checkInMessage("done", { ...base, blocked: "unavailable" }).detail;
    expect(locked).not.toContain("check in again at any time");
    expect(locked).toContain("isn't possible now");
  });
});

describe("correctionBoundaryFor: a correction uses today's schedule only for days it covers (review W4)", () => {
  const evening = { effectiveFrom: "2026-12-10", start: "19:00" };

  it("places times with the noon rule on or after the schedule's first day, when it starts at or after noon", () => {
    expect(correctionBoundaryFor("2026-12-10", evening)).toBe(720);
    expect(correctionBoundaryFor("2026-12-15", evening)).toBe(720);
    expect(correctionBoundaryFor("2026-12-15", { effectiveFrom: "2026-12-10", start: "12:00" })).toBe(720);
  });

  it("leaves older days to the server (their own schedule may differ)", () => {
    expect(correctionBoundaryFor("2026-12-09", evening)).toBeNull();
  });

  it("leaves a schedule that starts before noon to the server", () => {
    expect(correctionBoundaryFor("2026-12-15", { effectiveFrom: "2026-12-10", start: "09:00" })).toBeNull();
  });

  it("leaves it to the server when the schedule is not loaded", () => {
    expect(correctionBoundaryFor("2026-12-15", null)).toBeNull();
    expect(correctionBoundaryFor("2026-12-15", undefined)).toBeNull();
  });
});
