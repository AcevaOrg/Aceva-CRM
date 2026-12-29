import { describe, expect, it } from "vitest";
import { matchNav, navForViewer } from "./nav";

describe("the Payroll entry as each person sees it", () => {
  it("is called My payslips without payroll access, and stays Payroll with it", () => {
    const payroll = matchNav("/payroll");
    expect(navForViewer(payroll, () => false)?.label).toBe("My payslips");
    expect(navForViewer(payroll, () => false)).toBe(navForViewer(payroll, () => false));
    expect(navForViewer(payroll, () => true)?.label).toBe("Payroll");
    expect(navForViewer(matchNav("/tasks"), () => false)?.label).toBe("Tasks");
  });
});
