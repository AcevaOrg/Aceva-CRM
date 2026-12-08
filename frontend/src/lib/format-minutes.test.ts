import { describe, expect, it } from "vitest";
import { checkInMessage } from "@/features/attendance/logic";
import { formatMinutes } from "./format";

// A length of time of 60 minutes or more is shown in hours, everywhere a duration is read (late by, login gap, meetings).
describe("formatMinutes", () => {
  it("keeps minutes under an hour", () => {
    expect([0, 1, 45, 59].map(formatMinutes)).toEqual(["0 min", "1 min", "45 min", "59 min"]);
  });

  it("turns 60 minutes or more into hours", () => {
    expect([60, 61, 75, 120, 135, 1440].map(formatMinutes)).toEqual(["1 h", "1 h 1 min", "1 h 15 min", "2 h", "2 h 15 min", "24 h"]);
  });

  it("rounds to the minute without ever showing 60 min, and keeps the sign of a negative gap", () => {
    expect([59.6, 119.6, 44.4].map(formatMinutes)).toEqual(["1 h", "2 h", "44 min"]);
    expect([-5, -75, -0.2].map(formatMinutes)).toEqual(["-5 min", "-1 h 15 min", "0 min"]);
  });
});

describe("attendance messages show late time in hours", () => {
  const base = { minute: 0, hours: null, today: "2026-12-08", next: null, checkIn: "2026-12-08T05:15:00.000Z", checkOut: "2026-12-08T13:00:00.000Z" };

  it("while checked in", () => {
    expect(checkInMessage("working", { ...base, lateMinutes: 75 }).detail).toContain(", 1 h 15 min late.");
  });

  it("when the day is complete", () => {
    expect(checkInMessage("done", { ...base, lateMinutes: 60 }).detail).toContain("Marked late by 1 h.");
    expect(checkInMessage("done", { ...base, lateMinutes: 20 }).detail).toContain("Marked late by 20 min.");
  });
});
