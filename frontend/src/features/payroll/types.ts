/**
 * Fixed salary payroll. The shapes of everything the server sends and takes come from the shared contract
 * (packages/contracts/src/payroll.ts); only the types the screens use on their own live here.
 * All money is a decimal string ("85000.00"), never a float.
 */
export type {
  MyPayslipView,
  PayPayrollRequest,
  PayrollLineView,
  PayrollMonthDetailView,
  PayrollMonthListItemView,
  PayrollMonthStatus,
  PayrollPayMethod,
  PayrollPaymentView,
  PayrollReportFormat,
  PayrollSalaryRowView,
  PayrollTotalsView,
  UpdatePayrollLineRequest,
} from "@aceva/contracts";

/** The three tabs of /payroll (kept in the address as ?tab=). */
export type PayrollTab = "month" | "salaries" | "reports";

/** What the person typed into the "edit this month's line" form. Every part is text, as typed. */
export interface LineForm {
  advance: string;
  tax: string;
  other: string;
  note: string;
}

/** What the person typed into the "mark as paid" form. */
export interface PayForm {
  paidOn: string;
  method: "bank_transfer" | "cash" | "cheque" | "other";
  reference: string;
}
