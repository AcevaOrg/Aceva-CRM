import { describe, expect, it } from "vitest";
import { checkInMessage, type WorkHours } from "./logic";

// The check-in card's sentences give a length of time of 60 minutes or more in hours (minutesLabel), never "75 min".
describe("check-in messages show long waits and late time in hours", () => {
  const base = { hours: null, today: "2026-12-08", next: null, checkIn: "2026-12-08T05:15:00.000Z", checkOut: "2026-12-08T13:00:00.000Z" };

  it("while checked in, and when the day is complete", () => {
    expect(checkInMessage("working", { ...base, minute: 0, lateMinutes: 75 }).detail).toContain(", 1 h 15 min late.");
    expect(checkInMessage("done", { ...base, minute: 0, lateMinutes: 60 }).detail).toContain("Marked late by 1 h.");
    expect(checkInMessage("done", { ...base, minute: 0, lateMinutes: 20 }).detail).toContain("Marked late by 20 min.");
  });

  it("before working hours and inside the grace period", () => {
    const hours: WorkHours = { start: 9 * 60, end: 18 * 60, graceMinutes: 90, weekdays: [1, 2, 3, 4, 5] };
    expect(checkInMessage("before_hours", { ...base, hours, minute: 7 * 60 }).detail).toContain("2 h to go.");
    expect(checkInMessage("on_time", { ...base, hours, minute: 9 * 60 }).detail).toContain("(1 h 31 min left)");
  });
});
