import { describe, expect, it } from "vitest";
import type { SizeRuleView } from "@aceva/contracts";
import { emptySlabRows, financeYearRange, financeYearStartDay, planSizeUpdates, sizeTableProblem, slabProblem, slabRequest, slabRows, type SizeUpdate } from "./settings-forms";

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

describe("tax slabs", () => {
  const rows = [
    { to: 600_000, fixed: 0, ratePercent: 0 },
    { to: 1_200_000, fixed: 0, ratePercent: 2.5 },
    { to: null, fixed: 15_000, ratePercent: 12.5 },
  ];

  it("builds the request: each slab starts where the one before ends, and percents become fractions", () => {
    expect(slabRequest(rows, " Tax year 2026-27 ", "2026-07-01")).toEqual({
      label: "Tax year 2026-27",
      effectiveFrom: "2026-07-01",
      slabs: [
        { from: "0.00", to: "600000.00", fixed: "0.00", rate: "0.0000" },
        { from: "600000.00", to: "1200000.00", fixed: "0.00", rate: "0.0250" },
        { from: "1200000.00", to: null, fixed: "15000.00", rate: "0.1250" },
      ],
    });
    expect(slabProblem(rows, "Tax year 2026-27", "2026-07-01")).toBeNull();
  });

  it("says what is missing in plain words", () => {
    expect(slabProblem(emptySlabRows(), "", "2026-07-01")).toMatch(/name/);
    expect(slabProblem(rows, "Tax year", "")).toBe("Choose the date the slabs apply from.");
    expect(slabProblem([{ ...rows[0], to: 0 }, rows[2]], "Tax year", "2026-07-01")).toBe("Slab 1: A slab ends above where it starts.");
    expect(slabProblem([{ ...rows[0], ratePercent: 120 }, rows[2]], "Tax year", "2026-07-01")).toBe("Slab 1: the rate is from 0% to 100%.");
  });

  it("reads saved slabs back into the editor", () => {
    expect(slabRows([{ from: "0.00", to: "600000.00", fixed: "0.00", rate: "0.0250" }, { from: "600000.00", to: null, fixed: "15000.00", rate: "0.1250" }])).toEqual([
      { to: 600_000, fixed: 0, ratePercent: 2.5 },
      { to: null, fixed: 15_000, ratePercent: 12.5 },
    ]);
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
