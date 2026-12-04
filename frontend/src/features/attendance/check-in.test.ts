import { describe, expect, it } from "vitest";
import { joinClock, splitClock } from "@/components/ui/time-value";
import { formatClock, formatHour, formatTime, formatTimeWithSeconds, toClockValue } from "@/lib/dates";
import { canCheckInNow, checkInMessage, checkInPhase, checkInWindow, DEFAULT_HOURS, nextCheckInLabel, weekdaysLabel } from "./logic";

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

describe("check-in is offered only inside working hours", () => {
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
    expect([phaseAt(at(8)), phaseAt(at(9)), phaseAt(at(10)), phaseAt(at(19))].map(canCheckInNow)).toEqual([false, true, true, false]);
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

  it("explains in plain words when check-in opens again", () => {
    expect(nextCheckInLabel({ date: "2026-12-01", start: "09:00" }, "2026-12-01").replace(/ /g, " ")).toBe("today at 9:00 AM");
    expect(nextCheckInLabel({ date: "2026-12-02", start: "09:00" }, "2026-12-01").replace(/ /g, " ")).toBe("tomorrow at 9:00 AM");
    expect(nextCheckInLabel({ date: "2026-12-07", start: "09:00" }, "2026-12-05").replace(/ /g, " ")).toBe("Monday 7 December at 9:00 AM");
    const closed = checkInMessage("after_hours", { minute: at(21), hours: DEFAULT_HOURS, today: "2026-12-01", next: { date: "2026-12-02", start: "09:00" } });
    expect(closed.title).toBe("Check-in is closed for today");
    expect(plain(closed.detail)).toBe("Working hours ended at 6:00 PM. Check-in opens again tomorrow at 9:00 AM.");
    const early = checkInMessage("before_hours", { minute: at(7, 30), hours: DEFAULT_HOURS, today: "2026-12-01", next: { date: "2026-12-01", start: "09:00" } });
    expect(plain(early.title)).toBe("Check-in opens at 9:00 AM");
    expect(early.detail).toContain("1 h 30 min to go");
  });

  it("names the working days", () => {
    expect(weekdaysLabel([1, 2, 3, 4, 5])).toBe("Monday to Friday");
    expect(weekdaysLabel([6, 1, 3])).toBe("Mon, Wed, Sat");
  });
});
