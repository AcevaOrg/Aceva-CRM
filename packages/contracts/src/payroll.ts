import { z } from 'zod';
import { daySchema, decisionReasonSchema, moneySchema, monthSchema, positiveMoneySchema } from './shared';

/**
 * Fixed salary payroll: request schemas (validated by the server with createZodDto) and response types, shared with the website.
 *
 * The rule is one line: net salary = fixed salary - advance salary - income tax - other deductions. Only the fixed salary is
 * required; the three deductions are optional (zero when left out). There is no overtime, bonus, commission or allowance.
 *
 * Money is always a decimal string ("1250.00"), never a float. People are Emp-IDs, never internal UUIDs.
 * A payroll month is OPEN (lines can be edited), LOCKED (lines are frozen, salaries can be marked paid) or PAID (locked, and
 * every salary in it is marked paid). A month with no payroll yet is NONE.
 */

export const payrollMonthQuerySchema = z.object({ month: monthSchema });

/** The five stages of the old approval chain. Kept because the home dashboard widget reads it: open = draft, locked = approved. */
export const payrollStageSchema = z.enum(['draft', 'calculated', 'prepared', 'reviewed', 'approved']);
export type PayrollStageValue = z.infer<typeof payrollStageSchema>;

// ---------------------------------------------------------------------------------------------------------------- requests

/** Opens a month: one line per employee who has a fixed salary and worked at some point in it. */
export const createPayrollMonthSchema = z.object({ month: monthSchema });
export type CreatePayrollMonthRequest = z.infer<typeof createPayrollMonthSchema>;

/** The optional parts of one employee's month. Leave a field out to keep it; send "0" to clear it. */
export const updatePayrollLineSchema = z
  .object({
    advance: moneySchema.optional(),
    tax: moneySchema.optional(),
    other: moneySchema.optional(),
    /** A short note on the line ("advance taken on the 5th"); null clears it. */
    note: z.string().trim().max(200).nullable().optional(),
  })
  .refine((v) => v.advance !== undefined || v.tax !== undefined || v.other !== undefined || v.note !== undefined, {
    message: 'Send at least one of advance, tax, other or note',
  });
export type UpdatePayrollLineRequest = z.infer<typeof updatePayrollLineSchema>;

/** Opening a locked month again needs a reason (kept in the audit log). Refused once any salary is marked paid. */
/**
 * One employee's fixed monthly salary, set from Payroll by the Finance duty. Only the salary: bank details and allowances are
 * refused here, they stay with the Director on the person's Pay tab.
 */
export const setFixedSalarySchema = z
  .object({
    salary: positiveMoneySchema.refine((v) => Number(v) <= 9_999_999_999, 'That amount is too large'),
    reason: decisionReasonSchema,
  })
  .strict();
export type SetFixedSalaryRequest = z.infer<typeof setFixedSalarySchema>;

export const reopenPayrollMonthSchema = z.object({ reason: decisionReasonSchema });
export type ReopenPayrollMonthRequest = z.infer<typeof reopenPayrollMonthSchema>;

export const payrollPayMethodSchema = z.enum(['bank_transfer', 'cash', 'cheque', 'other']);
export type PayrollPayMethod = z.infer<typeof payrollPayMethodSchema>;

/** Marks one salary paid (or, for pay-all, every salary of the month that is not paid yet). */
export const payPayrollSchema = z.object({
  paidOn: daySchema,
  method: payrollPayMethodSchema,
  reference: z.string().trim().max(80).optional(),
});
export type PayPayrollRequest = z.infer<typeof payPayrollSchema>;

/** Takes a payment record back (marked paid by mistake). */
export const unpayPayrollLineSchema = z.object({ reason: decisionReasonSchema });
export type UnpayPayrollLineRequest = z.infer<typeof unpayPayrollLineSchema>;

export const payrollReportFormatSchema = z.enum(['pdf', 'csv']);
export type PayrollReportFormat = z.infer<typeof payrollReportFormatSchema>;
export const payrollReportQuerySchema = z.object({ format: payrollReportFormatSchema.default('pdf') });

// --------------------------------------------------------------------------------------------------------------- responses

export type PayrollMonthStatus = 'none' | 'open' | 'locked' | 'paid';

export interface PayrollPersonRef {
  empId: string;
  name: string;
}

/** The figures of a month. Every amount is a decimal string. */
export interface PayrollTotalsView {
  employees: number;
  fixedSalary: string;
  advance: string;
  tax: string;
  other: string;
  /** advance + tax + other */
  deductions: string;
  /** fixedSalary - deductions: what is payable to the employees */
  net: string;
  paidCount: number;
  paidAmount: string;
  unpaidCount: number;
  unpaidAmount: string;
}

export interface PayrollMonthView {
  month: string;
  /** PR-2026-11; null while the month has no payroll yet (status none). */
  number: string | null;
  status: PayrollMonthStatus;
  lockedAt: string | null;
  lockedBy: PayrollPersonRef | null;
  /** The reason given the last time the month was opened again. */
  reopenedNote: string | null;
  createdAt: string | null;
  totals: PayrollTotalsView;
  /**
   * Open month: employees who have a fixed salary and worked in the month but are not in it yet (hired after it was opened).
   * Status none: how many people opening it would include.
   */
  missingEmployees: number;
}

export interface PayrollPaymentView {
  paidOn: string;
  method: PayrollPayMethod;
  reference: string | null;
  recordedBy: PayrollPersonRef;
  recordedAt: string;
}

export interface PayrollLineView {
  id: string;
  empId: string;
  name: string;
  designation: string;
  department: string;
  fixedSalary: string;
  advance: string;
  tax: string;
  other: string;
  /** advance + tax + other */
  deductions: string;
  net: string;
  note: string | null;
  /**
   * Attendance hours of the month, INFORMATION ONLY (docs/PLAN-ATTENDANCE-SESSIONS.md): nothing is paid or deducted for them.
   * Copied from attendance when the month is opened, refreshed or locked: on a locked month they are the figures as at the lock
   * (a session still running then counts 0; a later attendance correction does not change them). Null on lines made before
   * attendance sessions existed ("not recorded", never 0).
   */
  regularMinutes: number | null;
  additionalMinutes: number | null;
  /** Sessions closed by the 30-minute inactivity rule in the month (information only). Null on older lines. */
  autoCheckouts: number | null;
  /** Null until the salary is marked paid. */
  payment: PayrollPaymentView | null;
}

export interface PayrollMonthDetailView extends PayrollMonthView {
  lines: PayrollLineView[];
}

/** One row of the month list (the reports tab). */
export interface PayrollMonthListItemView {
  month: string;
  number: string;
  status: Exclude<PayrollMonthStatus, 'none'>;
  totals: PayrollTotalsView;
}

/** One employee's fixed salary, for the salary details tab. A null salary means none is set yet (they are left out of payroll). */
export interface PayrollSalaryRowView {
  empId: string;
  name: string;
  designation: string;
  department: string;
  /** active, probation, suspended ... as in People. */
  employeeStatus: string;
  fixedSalary: string | null;
}

/** An employee's own payslip in the list (locked months only). */
export interface MyPayslipView {
  lineId: string;
  month: string;
  net: string;
  status: 'locked' | 'paid';
  paidOn: string | null;
}
