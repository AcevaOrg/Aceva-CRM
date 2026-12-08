import { describe, expect, it } from "vitest";
import { CHECK_META, cantGoInSequence, matchesCheckFilter } from "./logic";
import type { EmailCheck } from "./types";

const ALL: EmailCheck[] = ["valid", "invalid", "disposable", "catch_all", "unknown", "unchecked"];

describe("emails that cannot go in a sequence", () => {
  it("counts invalid and disposable, and nothing else", () => {
    expect(ALL.filter(cantGoInSequence)).toEqual(["invalid", "disposable"]);
  });

  it("does not count catch-all or unknown (risky, not bad), valid, or not checked yet", () => {
    for (const check of ["valid", "catch_all", "unknown", "unchecked"] as const) expect(cantGoInSequence(check)).toBe(false);
  });

  it("covers every email check there is", () => {
    expect(Object.keys(CHECK_META).sort()).toEqual([...ALL].sort());
  });

  it("keeps disposable a result of its own", () => {
    expect(CHECK_META.disposable.label).toBe("Disposable");
    expect(CHECK_META.invalid.label).toBe("Invalid");
  });
});

describe("the Leads screen's email-check filter", () => {
  it("shows every lead when no filter is chosen", () => {
    expect(ALL.every((c) => matchesCheckFilter(c, ""))).toBe(true);
  });

  it("the 'Invalid emails' card shows exactly the leads it counts", () => {
    expect(ALL.filter((c) => matchesCheckFilter(c, "cant_send"))).toEqual(ALL.filter(cantGoInSequence));
  });

  it("one result shows only that result", () => {
    for (const filter of ALL) expect(ALL.filter((c) => matchesCheckFilter(c, filter))).toEqual([filter]);
  });

  it("counts a mixed list the way the card does", () => {
    const leads: EmailCheck[] = ["valid", "invalid", "disposable", "disposable", "catch_all", "unknown", "unchecked", "invalid", "valid"];
    expect(leads.filter(cantGoInSequence)).toHaveLength(4);
    expect(leads.filter((c) => matchesCheckFilter(c, "invalid"))).toHaveLength(2);
    expect(leads.filter((c) => matchesCheckFilter(c, "disposable"))).toHaveLength(2);
  });
});
