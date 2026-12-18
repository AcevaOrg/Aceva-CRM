import { describe, expect, it } from "vitest";
import { hoursLabel } from "./logic";

/** The payroll run screen's attendance hours (information only, docs/PLAN-ATTENDANCE-SESSIONS.md 7.11). */
describe("hoursLabel", () => {
  it("shows minutes as hours and two-digit minutes", () => {
    expect(hoursLabel(420)).toBe("7h 00m");
    expect(hoursLabel(0)).toBe("0h 00m");
    expect(hoursLabel(125)).toBe("2h 05m");
    expect(hoursLabel(9150)).toBe("152h 30m");
  });

  it("says Not recorded for lines calculated before hours existed, never 0", () => {
    expect(hoursLabel(null)).toBe("Not recorded");
    expect(hoursLabel(undefined)).toBe("Not recorded");
  });
});
