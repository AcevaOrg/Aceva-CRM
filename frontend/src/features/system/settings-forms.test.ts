import { describe, expect, it } from "vitest";
import type { SizeRuleView } from "@aceva/contracts";
import { financeYearRange, financeYearStartDay, planSizeUpdates, sizeTableProblem, type SizeUpdate } from "./settings-forms";

const TABLE: SizeRuleView[] = [
  { size: "XS", meaning: "Very small", hours: 2, hoursLabel: "Up to 2 h", points: 1, days: 0 },
  { size: "S", meaning: "Small", hours: 4, hoursLabel: "2 to 4 h", points: 2, days: 1 },
  { size: "M", meaning: "Medium", hours: 16, hoursLabel: "1 to 2 days", points: 3, days: 3 },
  { size: "L", meaning: "Large", hours: 40, hoursLabel: "3 to 5 days", points: 5, days: 7 },
  { size: "XL", meaning: "Very large", hours: 48, hoursLabel: "More than 1 week", points: 0, days: null },
];
const edit = (changes: Partial<Record<SizeRuleView["size"], Partial<SizeRuleView>>>) => TABLE.map((r) => ({ ...r, ...changes[r.size] }));

/** Does what the server does: saves one size at a time and refuses a table that is out of order after any step. */
function replay(steps: SizeUpdate[]): SizeRuleView[] {
  let table = TABLE;
  for (const step of steps) {
    table = table.map((r) => (r.size === step.size ? { ...r, ...step.patch } : r));
    expect(sizeTableProblem(table), `after ${step.size} ${JSON.stringify(step.patch)}`).toBeNull();
  }
  return table;
}

describe("task sizes", () => {
  it("accepts the table as it is and asks for nothing", () => {
    expect(sizeTableProblem(TABLE)).toBeNull();
    expect(planSizeUpdates(TABLE, TABLE)).toEqual([]);
  });

  it("refuses a bigger size with less than a smaller one", () => {
    expect(sizeTableProblem(edit({ M: { hours: 3 } }))).toBe("M cannot have fewer hours than S.");
    expect(sizeTableProblem(edit({ L: { points: 2 } }))).toBe("L cannot be worth fewer points than M.");
    expect(sizeTableProblem(edit({ S: { days: 4 } }))).toBe("M cannot have fewer working days than S.");
  });

  it("sends one request for each changed size, with only what changed", () => {
    expect(planSizeUpdates(TABLE, edit({ S: { points: 3 }, XL: { hours: 60 } }))).toEqual([
      { size: "S", patch: { points: 3 } },
      { size: "XL", patch: { hours: 60 } },
    ]);
  });

  it("saves the bigger size first when both go up", () => {
    const next = edit({ M: { hours: 50 }, L: { hours: 80 } });
    const steps = planSizeUpdates(TABLE, next);
    expect(steps.map((s) => s.size)).toEqual(["L", "M"]);
    expect(replay(steps)).toEqual(next);
  });

  it("still gets there when numbers move in opposite directions", () => {
    const next = edit({ S: { hours: 20, points: 1 }, M: { hours: 30, points: 1 }, L: { points: 1 } });
    expect(sizeTableProblem(next)).toBeNull();
    expect(replay(planSizeUpdates(TABLE, next))).toEqual(next);
  });
});

describe("finance year", () => {
  it("finds the year today falls in", () => {
    expect(financeYearStartDay(7, "2026-12-10")).toBe("2026-07-01");
    expect(financeYearStartDay(7, "2027-03-01")).toBe("2026-07-01");
    expect(financeYearRange(7, "2026-12-10")).toBe("1 July 2026 to 30 June 2027");
    expect(financeYearRange(1, "2026-12-10")).toBe("1 January 2026 to 31 December 2026");
  });
});
