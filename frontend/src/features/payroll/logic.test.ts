import { describe, expect, it } from "vitest";
import {
  checkLineForm, checkPayForm, deductionsOf, fromPaisa, homeStage, isMonthKey, lineFormFrom, lineHours, monthActions, monthChoices, netOf, parseOptionalAmount,
  parseSalary, payslipFileName, peopleLabel, reportFileName, salaryProblem, shiftMonth, toPaisa,
} from "./logic";
import type { PayrollMonthDetailView } from "./types";

describe("money in whole paisa", () => {
  it("round-trips amounts without float error", () => {
    expect(toPaisa("1250.50")).toBe(125050);
    expect(toPaisa("0.10") + toPaisa("0.20")).toBe(30);
    expect(fromPaisa(125050)).toBe("1250.50");
    expect(fromPaisa(5)).toBe("0.05");
    expect(fromPaisa(0)).toBe("0.00");
    expect(fromPaisa(-125050)).toBe("-1250.50");
    expect(fromPaisa(-5)).toBe("-0.05");
  });

  it("reads thousands separators", () => {
    expect(toPaisa("85,000")).toBe(8_500_000);
  });
});

describe("net salary = fixed - advance - tax - other", () => {
  it("is the fixed salary when nothing is deducted", () => {
    expect(netOf("85000.00", "0.00", "0.00", "0.00")).toBe("85000.00");
  });

  it("takes every deduction off", () => {
    expect(netOf("85000.00", "10000.00", "2500.50", "499.50")).toBe("72000.00");
    expect(deductionsOf("10000.00", "2500.50", "499.50")).toBe("13000.00");
  });

  it("goes negative when the deductions are more than the salary", () => {
    expect(netOf("50000.00", "40000.00", "9000.00", "1000.01")).toBe("-0.01");
  });
});

describe("an optional amount", () => {
  it("is zero when left empty", () => {
    expect(parseOptionalAmount("")).toEqual({ ok: true, value: "0.00" });
    expect(parseOptionalAmount("   ")).toEqual({ ok: true, value: "0.00" });
  });

  it("is written with two decimals", () => {
    expect(parseOptionalAmount("1500")).toEqual({ ok: true, value: "1500.00" });
    expect(parseOptionalAmount("1,500.5")).toEqual({ ok: true, value: "1500.50" });
  });

  it("refuses text, negatives and more than two decimals", () => {
    for (const bad of ["abc", "-5", "1.234", "1e5", "12.", ".5"]) expect(parseOptionalAmount(bad).ok, bad).toBe(false);
  });
});

describe("the edit form of one month's line", () => {
  const empty = { advance: "", tax: "", other: "", note: "" };

  it("accepts an empty form: every deduction is optional", () => {
    const r = checkLineForm("85000.00", empty);
    expect(r.errors).toEqual({});
    expect(r.net).toBe("85000.00");
    expect(r.request).toEqual({ advance: "0.00", tax: "0.00", other: "0.00", note: null });
  });

  it("builds the request with amounts as decimal strings and a trimmed note", () => {
    const r = checkLineForm("85000.00", { advance: "10000", tax: "2,500.5", other: "", note: "  advance taken on the 5th " });
    expect(r.request).toEqual({ advance: "10000.00", tax: "2500.50", other: "0.00", note: "advance taken on the 5th" });
    expect(r.net).toBe("72499.50");
  });

  it("names the field that is wrong and sends nothing", () => {
    const r = checkLineForm("85000.00", { ...empty, tax: "lots" });
    expect(r.errors.tax).toMatch(/amount/i);
    expect(r.request).toBeNull();
  });

  it("refuses deductions above the fixed salary", () => {
    const r = checkLineForm("50000.00", { ...empty, advance: "45000", tax: "6000" });
    expect(r.errors.total).toMatch(/more than the fixed salary/);
    expect(r.net).toBe("-1000.00");
    expect(r.request).toBeNull();
  });

  it("allows deductions that equal the fixed salary (net zero)", () => {
    expect(checkLineForm("50000.00", { ...empty, advance: "50000" }).request).not.toBeNull();
  });

  it("refuses a note over 200 characters", () => {
    expect(checkLineForm("1000.00", { ...empty, note: "x".repeat(201) }).errors.note).toBeDefined();
  });

  it("starts from the saved line, with zero shown as an empty box", () => {
    expect(lineFormFrom({ advance: "0.00", tax: "2500.00", other: "0.00", note: null })).toEqual({ advance: "", tax: "2500.00", other: "", note: "" });
  });
});

describe("the pay form", () => {
  const form = { paidOn: "2026-11-30", method: "bank_transfer" as const, reference: "" };

  it("builds the request, leaving out an empty reference", () => {
    expect(checkPayForm(form, "2026-12-01").request).toEqual({ paidOn: "2026-11-30", method: "bank_transfer" });
    expect(checkPayForm({ ...form, reference: " TXN 884213 " }, "2026-12-01").request).toEqual({ paidOn: "2026-11-30", method: "bank_transfer", reference: "TXN 884213" });
  });

  it("accepts today and refuses a day that has not come", () => {
    expect(checkPayForm({ ...form, paidOn: "2026-12-01" }, "2026-12-01").request).not.toBeNull();
    expect(checkPayForm({ ...form, paidOn: "2026-12-02" }, "2026-12-01").errors.paidOn).toBeDefined();
  });

  it("needs a day", () => {
    expect(checkPayForm({ ...form, paidOn: "" }, "2026-12-01").errors.paidOn).toBeDefined();
  });

  it("keeps the reference short", () => {
    expect(checkPayForm({ ...form, reference: "x".repeat(81) }, "2026-12-01").errors.reference).toBeDefined();
  });
});

describe("the fixed salary", () => {
  it("must be more than zero, with at most two decimals", () => {
    expect(parseSalary("85000")).toBe(85000);
    expect(parseSalary("85,000.50")).toBe(85000.5);
    for (const bad of ["", "0", "0.00", "-1", "abc", "1.234"]) expect(parseSalary(bad), bad).toBeNull();
    expect(salaryProblem("")).toMatch(/Enter/);
    expect(salaryProblem("0")).toMatch(/above zero/);
    expect(salaryProblem("85000")).toBeNull();
  });
});

describe("months", () => {
  it("shifts across the year", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-06", 0)).toBe("2026-06");
    expect(shiftMonth("2026-11", -11)).toBe("2025-12");
  });

  it("checks the key", () => {
    expect(isMonthKey("2026-11")).toBe(true);
    for (const bad of ["2026-13", "2026-00", "2026-1", "November", ""]) expect(isMonthKey(bad), bad).toBe(false);
  });

  it("offers the months with a payroll, this month and the one being looked at, newest first", () => {
    expect(monthChoices(["2026-09", "2026-10"], "2026-12", "2026-07")).toEqual(["2026-12", "2026-10", "2026-09", "2026-07"]);
    expect(monthChoices([], "2026-12", "2026-12")).toEqual(["2026-12"]);
  });

  it("says people in the singular and the plural", () => {
    expect(peopleLabel(1)).toBe("1 person");
    expect(peopleLabel(12)).toBe("12 people");
    expect(peopleLabel(0)).toBe("0 people");
  });
});

function month(status: PayrollMonthDetailView["status"], lines: number, paidCount = 0, unpaidCount = lines - paidCount): Pick<PayrollMonthDetailView, "status" | "lines" | "totals"> {
  return {
    status,
    lines: Array.from({ length: lines }, () => ({}) as PayrollMonthDetailView["lines"][number]),
    totals: { employees: lines, fixedSalary: "0.00", advance: "0.00", tax: "0.00", other: "0.00", deductions: "0.00", net: "0.00", paidCount, paidAmount: "0.00", unpaidCount, unpaidAmount: "0.00" },
  };
}
const FINANCE = { prepare: true, exportFiles: true };
const VIEWER = { prepare: false, exportFiles: false };

describe("what the person may do with a month", () => {
  it("a month that is not opened can be opened by Finance only", () => {
    expect(monthActions(month("none", 0), FINANCE).open).toBe(true);
    expect(monthActions(month("none", 0), VIEWER).open).toBe(false);
    const a = monthActions(month("none", 0), FINANCE);
    expect([a.refresh, a.lock, a.payAll, a.reopen, a.editLines, a.payLines, a.report, a.payslips]).toEqual([false, false, false, false, false, false, false, false]);
  });

  it("an open month can be refreshed, edited, locked and reported, not paid", () => {
    const a = monthActions(month("open", 5), FINANCE);
    expect(a).toMatchObject({ open: false, refresh: true, lock: true, editLines: true, payLines: false, payAll: false, reopen: false, report: true, payslips: false });
  });

  it("an open month with nobody in it cannot be locked", () => {
    expect(monthActions(month("open", 0), FINANCE).lock).toBe(false);
  });

  it("a locked month can be paid and opened again while nothing is paid", () => {
    const a = monthActions(month("locked", 5), FINANCE);
    expect(a).toMatchObject({ payAll: true, payLines: true, reopen: true, reopenBlocked: null, editLines: false, lock: false, payslips: true, report: true });
  });

  it("opening again is switched off, with the reason, once any salary is paid", () => {
    const a = monthActions(month("locked", 5, 2), FINANCE);
    expect(a.reopen).toBe(true);
    expect(a.reopenBlocked).toMatch(/paid/);
    expect(a.payAll).toBe(true);
  });

  it("a fully paid month offers nothing more to pay", () => {
    const a = monthActions(month("paid", 5, 5), FINANCE);
    expect(a.payAll).toBe(false);
    expect(a.payLines).toBe(true); // a salary can still be marked unpaid
    expect(a.reopenBlocked).not.toBeNull();
  });

  it("people who only view get no buttons, and downloads follow the export permission", () => {
    const a = monthActions(month("locked", 5), VIEWER);
    expect([a.open, a.refresh, a.lock, a.payAll, a.reopen, a.editLines, a.payLines, a.report, a.payslips]).toEqual([false, false, false, false, false, false, false, false, false]);
    expect(monthActions(month("locked", 5), { prepare: false, exportFiles: true })).toMatchObject({ report: true, payslips: true });
  });
});

describe("attendance hours on a line (information only)", () => {
  it("shows regular hours, and additional hours and automatic check-outs only when there are some", () => {
    expect(lineHours({ regularMinutes: 9150, additionalMinutes: 240, autoCheckouts: 2 })).toEqual({ main: "152h 30m regular", detail: "+4h 00m additional · 2 automatic check-outs", sortValue: 9390 });
    expect(lineHours({ regularMinutes: 420, additionalMinutes: 0, autoCheckouts: 1 }).detail).toBe("1 automatic check-out");
    expect(lineHours({ regularMinutes: 0, additionalMinutes: 0, autoCheckouts: 0 })).toEqual({ main: "0h 00m regular", detail: null, sortValue: 0 });
  });
  it("says Not recorded for lines made before attendance sessions, never 0", () => {
    expect(lineHours({ regularMinutes: null, additionalMinutes: null, autoCheckouts: null })).toEqual({ main: "Not recorded", detail: null, sortValue: -1 });
  });
});

describe("file names", () => {
  it("names the report and the payslip", () => {
    expect(reportFileName("2026-11", "pdf")).toBe("payroll-report-2026-11.pdf");
    expect(reportFileName("2026-11", "csv")).toBe("payroll-report-2026-11.csv");
    expect(payslipFileName("ACV-0007", "2026-11")).toBe("payslip-ACV-0007-2026-11.pdf");
  });
});

describe("the Home card", () => {
  it("shows an open month until it is approved (locked), then paid", () => {
    expect(homeStage({ stage: "draft", paid: false })).toBe("open");
    expect(homeStage({ stage: "prepared", paid: false })).toBe("open");
    expect(homeStage({ stage: "approved", paid: false })).toBe("locked");
    expect(homeStage({ stage: "approved", paid: true })).toBe("paid");
  });
});
