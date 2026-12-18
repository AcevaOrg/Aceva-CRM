import { describe, expect, it } from "vitest";
import { joinClock, splitClock } from "@/components/ui/time-value";
import { formatClock, formatHour, formatTime, formatTimeWithSeconds, toClockValue } from "@/lib/dates";
import { canCheckInNow, checkInMessage, checkInPhase, checkInWindow, DEFAULT_HOURS, endLabel, hoursLabel, hoursOf, minuteLabel, nextCheckInLabel, onTimeUntilLabel, runsPastMidnight, weekdaysLabel } from "./logic";

/** The formatters join the time and AM / PM with a space that does not break; compare with a plain one. */
const plain = (s: string) => s.replace(/ /g, " ");
/** An instant for a Pakistan clock time (UTC+5). */
const pk = (clock: string) => `2026-12-01T${clock}+05:00`;

describe("times are read on a 12-hour clock", () => {
  it("never shows 13 to 23, and writes noon and midnight as 12", () => {
    expect(plain(formatTime(pk("09:02:00")))).toBe("9:02 AM");
    expect(plain(formatTime(pk("20:00:00")))).toBe("8:00 PM");
    expect(plain(formatTime(pk("21:07:00")))).toBe("9:07 PM");
    expect(plain(formatTime(pk("12:05:00")))).toBe("12:05 PM");
    expect(plain(formatTime(pk("00:05:00")))).toBe("12:05 AM");
    expect(plain(formatTimeWithSeconds(pk("18:30:09")))).toBe("6:30:09 PM");
  });
  it("writes schedule texts and hour axes the same way", () => {
    expect(["00:00", "09:15", "12:00", "18:00", "23:59"].map((c) => plain(formatClock(c)))).toEqual(["12:00 AM", "9:15 AM", "12:00 PM", "6:00 PM", "11:59 PM"]);
    expect([8, 12, 16, 20].map((h) => plain(formatHour(h)))).toEqual(["8 AM", "12 PM", "4 PM", "8 PM"]);
  });
  it("keeps 24-hour HH:MM for input values and the API", () => {
    expect(toClockValue(pk("18:12:00"))).toBe("18:12");
    expect(toClockValue(pk("00:05:00"))).toBe("00:05");
  });
  it("turns every minute of the day into hour, minute and AM or PM and back", () => {
    for (let m = 0; m < 24 * 60; m++) {
      const clock = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const t = splitClock(clock)!;
      expect(t.hour).toBeGreaterThanOrEqual(1);
      expect(t.hour).toBeLessThanOrEqual(12);
      expect(joinClock(t.hour, t.minute, t.period)).toBe(clock);
    }
    expect(splitClock("")).toBeNull();
  });
});

// Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md Q1): check-in is possible at any time; the official hours only name the phase.
describe("the official hours name the check-in phase, and never block a check-in", () => {
  const at = (h: number, m = 0) => h * 60 + m;
  const phaseAt = (minute: number, dayOff = false) =>
    checkInPhase({ window: checkInWindow(minute, DEFAULT_HOURS, dayOff), minute, hours: DEFAULT_HOURS, checkedIn: false, checkedOut: false, allowedHere: true, serverAllows: true });

  it("follows the day from before the start to after the end", () => {
    expect(phaseAt(at(8, 59))).toBe("before_hours");
    expect(phaseAt(at(9, 0))).toBe("on_time");
    expect(phaseAt(at(9, 15) + 0.9)).toBe("on_time"); // the whole grace-end minute
    expect(phaseAt(at(9, 16))).toBe("late");
    expect(phaseAt(at(17, 59) + 0.9)).toBe("late");
    expect(phaseAt(at(18, 0))).toBe("after_hours");
    expect(phaseAt(at(21, 0))).toBe("after_hours");
    expect(phaseAt(at(11, 0), true)).toBe("day_off");
    expect([phaseAt(at(8)), phaseAt(at(9)), phaseAt(at(10)), phaseAt(at(19))].map(canCheckInNow)).toEqual([true, true, true, true]);
  });

  it("still lets a checked-in person check out after hours, and respects the server and the office network", () => {
    const base = { window: "after_hours" as const, minute: at(19), hours: DEFAULT_HOURS, checkedIn: true, checkedOut: false, allowedHere: true, serverAllows: false };
    expect(checkInPhase(base)).toBe("working");
    expect(checkInPhase({ ...base, checkedOut: true })).toBe("done");
    expect(checkInPhase({ ...base, window: "open", checkedIn: false, allowedHere: false })).toBe("office_only");
    expect(checkInPhase({ ...base, window: "open", checkedIn: false })).toBe("unavailable");
  });

  it("is not limited while no work schedule has been set", () => {
    expect(checkInWindow(at(23), null, true)).toBe("open");
  });

  it("explains in plain words when the official hours start again", () => {
    expect(nextCheckInLabel({ date: "2026-12-01", start: "09:00" }, "2026-12-01").replace(/ /g, " ")).toBe("today at 9:00 AM");
    expect(nextCheckInLabel({ date: "2026-12-02", start: "09:00" }, "2026-12-01").replace(/ /g, " ")).toBe("tomorrow at 9:00 AM");
    expect(nextCheckInLabel({ date: "2026-12-07", start: "09:00" }, "2026-12-05").replace(/ /g, " ")).toBe("Monday 7 December at 9:00 AM");
    const closed = checkInMessage("after_hours", { minute: at(21), hours: DEFAULT_HOURS, today: "2026-12-01", next: { date: "2026-12-02", start: "09:00" } });
    expect(closed.title).toBe("Official hours are over");
    expect(plain(closed.detail)).toBe("Official hours ended at 6:00 PM. You can still check in; a first check-in now is marked late. The next official hours start tomorrow at 9:00 AM.");
    const early = checkInMessage("before_hours", { minute: at(7, 30), hours: DEFAULT_HOURS, today: "2026-12-01", next: { date: "2026-12-01", start: "09:00" } });
    expect(plain(early.title)).toBe("You can check in now");
    expect(early.detail).toContain("1 h 30 min to go");
  });

  it("names the working days", () => {
    expect(weekdaysLabel([1, 2, 3, 4, 5])).toBe("Monday to Friday");
    expect(weekdaysLabel([6, 1, 3])).toBe("Mon, Wed, Sat");
  });
});

describe("working hours that run past midnight (7:00 PM to 2:00 AM)", () => {
  const night = hoursOf({ start: "19:00", end: "02:00", endsNextDay: true, graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5] });

  it("reads the server's schedule as 1140 to 1560 minutes after the midnight the shift starts on", () => {
    expect([night.start, night.end]).toEqual([1140, 1560]);
    expect(runsPastMidnight(night)).toBe(true);
    expect(runsPastMidnight(DEFAULT_HOURS)).toBe(false);
    // An API that does not send the flag yet: an end that is not after the start is the next morning.
    expect(hoursOf({ start: "19:00", end: "02:00", graceMinutes: 15, workingWeekdays: [1] }).end).toBe(1560);
    expect(hoursOf({ start: "09:00", end: "18:00", graceMinutes: 15, workingWeekdays: [1] }).end).toBe(1080);
  });

  it("writes the hours in words, with the end on a 12-hour clock", () => {
    expect(plain(minuteLabel(1560))).toBe("2:00 AM");
    expect(plain(endLabel(night))).toBe("2:00 AM");
    expect(plain(hoursLabel(night))).toBe("7:00 PM to 2:00 AM the next morning");
    expect(plain(hoursLabel(DEFAULT_HOURS))).toBe("9:00 AM to 6:00 PM");
    expect(plain(onTimeUntilLabel(night))).toBe("7:15 PM");
  });

  it("is open from the start, also after midnight, up to the end", () => {
    expect(checkInWindow(18 * 60 + 59, night, false)).toBe("before_hours");
    expect(checkInWindow(19 * 60, night, false)).toBe("open");
    expect(checkInWindow(24 * 60 + 60, night, false)).toBe("open"); // 1:00 AM on the morning after
    expect(checkInWindow(26 * 60 - 1, night, false)).toBe("open");
    expect(checkInWindow(26 * 60, night, false)).toBe("after_hours");
  });

  it("is late counted from the evening, also after midnight", () => {
    const base = { window: "open" as const, hours: night, checkedIn: false, checkedOut: false, allowedHere: true, serverAllows: true };
    expect(checkInPhase({ ...base, minute: 19 * 60 + 15 })).toBe("on_time");
    expect(checkInPhase({ ...base, minute: 19 * 60 + 16 })).toBe("late");
    expect(checkInPhase({ ...base, minute: 24 * 60 + 60 })).toBe("late");
  });

  it("the card's words use the next morning's clock time", () => {
    const m = checkInMessage("late", { minute: 25 * 60, hours: night, today: "2026-12-01", next: null });
    expect(plain(m.detail)).toBe("It will be marked late: on time ended at 7:15 PM. Official hours end at 2:00 AM.");
    const working = checkInMessage("working", { minute: 25 * 60, hours: night, today: "2026-12-01", next: null, checkIn: pk("19:10:00") });
    expect(plain(working.detail)).toContain("checked out automatically, at your last activity");
  });
});
