/**
 * Pure rules of the fixed salary payroll (no React, so they are unit tested). Mirrored on the server, which decides everything:
 *
 *   Net salary = Fixed salary - Advance salary - Income tax - Other deductions
 *
 * Only the fixed salary is required; advance, tax and other are optional and count as zero when left empty. There is no
 * overtime, bonus, commission or allowance. Money is a decimal string; sums are done in whole paisa so no float error creeps in.
 */
import type { PayrollStageValue } from "@aceva/contracts";
import { hoursMinutes } from "@/features/attendance/logic";
import { formatMoney } from "@/lib/format";
import type { LineForm, PayForm, PayrollLineView, PayPayrollRequest, PayrollMonthDetailView, PayrollMonthStatus, PayrollPayMethod, PayrollReportFormat, UpdatePayrollLineRequest } from "./types";

/* ------------------------------------------------------------------------------------------------------------------ money */

/** "1250.50" -> 125050. Whole paisa, exact for any amount the server accepts (12 digits and 2 decimals). */
export const toPaisa = (amount: string): number => Math.round(Number(amount.replace(/,/g, "")) * 100);

/** 125050 -> "1250.50"; negative amounts keep their sign. */
export function fromPaisa(paisa: number): string {
  const abs = Math.abs(Math.round(paisa)).toString().padStart(3, "0");
  return `${paisa < 0 ? "-" : ""}${abs.slice(0, -2)}.${abs.slice(-2)}`;
}

/** An amount as typed, without thousands separators or spaces. */
export const cleanAmount = (text: string) => text.replace(/[,\s]/g, "");

const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;
const AMOUNT_HELP = "Enter an amount like 1500 or 1500.50";

export type AmountResult = { ok: true; value: string } | { ok: false; message: string };

/** An optional amount: empty means none ("0.00"). Anything else must be a plain amount with at most two decimals. */
export function parseOptionalAmount(text: string): AmountResult {
  const clean = cleanAmount(text);
  if (!clean) return { ok: true, value: "0.00" };
  if (!AMOUNT.test(clean)) return { ok: false, message: AMOUNT_HELP };
  return { ok: true, value: fromPaisa(toPaisa(clean)) };
}

/** advance + tax + other */
export const deductionsOf = (advance: string, tax: string, other: string): string => fromPaisa(toPaisa(advance) + toPaisa(tax) + toPaisa(other));

/** fixed salary - advance - tax - other. Negative when the deductions are more than the salary (the server refuses that). */
export const netOf = (fixed: string, advance: string, tax: string, other: string): string => fromPaisa(toPaisa(fixed) - toPaisa(advance) - toPaisa(tax) - toPaisa(other));

export const isZero = (amount: string) => toPaisa(amount) === 0;

/* ----------------------------------------------------------------------------------------------------- the line form (open month) */

export interface LineFormResult {
  errors: Partial<Record<keyof LineForm | "total", string>>;
  /** What the net salary will be, from the parts that are valid so far (a part that is not valid counts as zero). */
  net: string;
  /** Null while anything is wrong. */
  request: UpdatePayrollLineRequest | null;
}

export const NOTE_MAX = 200;

/** Checks the edit form of one employee's month, and builds the request the server takes. */
export function checkLineForm(fixedSalary: string, form: LineForm): LineFormResult {
  const errors: LineFormResult["errors"] = {};
  const parts = {} as Record<"advance" | "tax" | "other", string>;
  for (const key of ["advance", "tax", "other"] as const) {
    const r = parseOptionalAmount(form[key]);
    if (r.ok) parts[key] = r.value;
    else {
      errors[key] = r.message;
      parts[key] = "0.00";
    }
  }
  const note = form.note.trim();
  if (note.length > NOTE_MAX) errors.note = `The note can have up to ${NOTE_MAX} characters`;
  const net = netOf(fixedSalary, parts.advance, parts.tax, parts.other);
  if (toPaisa(net) < 0) errors.total = `The deductions (${formatMoney(Number(deductionsOf(parts.advance, parts.tax, parts.other)))}) are more than the fixed salary (${formatMoney(Number(fixedSalary))}). The net salary cannot be below zero.`;
  const request: UpdatePayrollLineRequest | null = Object.keys(errors).length ? null : { advance: parts.advance, tax: parts.tax, other: parts.other, note: note || null };
  return { errors, net, request };
}

/** The edit form's starting values: an amount of zero shows as an empty box, which is how "none" is written. */
export function lineFormFrom(line: { advance: string; tax: string; other: string; note: string | null }): LineForm {
  const show = (amount: string) => (isZero(amount) ? "" : amount);
  return { advance: show(line.advance), tax: show(line.tax), other: show(line.other), note: line.note ?? "" };
}

/* ------------------------------------------------------------------------------------------------------------- the pay form */

export const PAY_METHODS: { value: PayrollPayMethod; label: string }[] = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "cash", label: "Cash" },
  { value: "cheque", label: "Cheque" },
  { value: "other", label: "Other" },
];

export const payMethodLabel = (method: PayrollPayMethod) => PAY_METHODS.find((m) => m.value === method)?.label ?? method;

export const REFERENCE_MAX = 80;

export interface PayFormResult {
  errors: Partial<Record<"paidOn" | "reference", string>>;
  request: PayPayrollRequest | null;
}

/** Checks the "mark as paid" form. `today` is the Pakistan calendar day: a salary cannot be paid on a day that has not come. */
export function checkPayForm(form: PayForm, today: string): PayFormResult {
  const errors: PayFormResult["errors"] = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.paidOn)) errors.paidOn = "Choose the day the salary was paid";
  else if (form.paidOn > today) errors.paidOn = "This day has not come yet. Choose today or an earlier day";
  const reference = form.reference.trim();
  if (reference.length > REFERENCE_MAX) errors.reference = `The reference can have up to ${REFERENCE_MAX} characters`;
  const request: PayPayrollRequest | null = Object.keys(errors).length ? null : { paidOn: form.paidOn, method: form.method, ...(reference ? { reference } : {}) };
  return { errors, request };
}

/* ------------------------------------------------------------------------------------------------------- the fixed salary form */

const SALARY_MAX = 9_999_999_999;

/** The fixed salary typed in the salary dialog: more than zero, at most two decimals. Null when it is not a usable amount. */
export function parseSalary(text: string): number | null {
  const clean = cleanAmount(text);
  if (!AMOUNT.test(clean)) return null;
  const value = Number(clean);
  return value > 0 && value <= SALARY_MAX ? value : null;
}

export function salaryProblem(text: string): string | null {
  if (!cleanAmount(text)) return "Enter the fixed monthly salary";
  return parseSalary(text) === null ? "Enter an amount above zero, like 85000" : null;
}

/* ------------------------------------------------------------------------------------------------------------------- months */

export const EARLIEST_MONTH = "2020-01";

export const isMonthKey = (text: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(text);

/** "2026-12" shifted by +1 is "2027-01"; by -1 is "2026-11". */
export function shiftMonth(key: string, by: number): string {
  const [year, month] = key.split("-").map(Number);
  const index = year * 12 + (month - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The months to offer in the picker: every month that has a payroll, this month and the one being looked at, newest first. */
export function monthChoices(listed: string[], current: string, selected: string): string[] {
  return [...new Set([...listed, current, selected])].filter(isMonthKey).sort().reverse();
}

export const monthYear = (key: string) => key.slice(0, 4);

/* ------------------------------------------------------------------------------------------------------------------ status */

export type StatusTone = "neutral" | "primary" | "success" | "warning";

export const MONTH_STATUS: Record<PayrollMonthStatus, { label: string; tone: StatusTone; meaning: string }> = {
  none: { label: "Not opened", tone: "neutral", meaning: "No payroll has been opened for this month yet." },
  open: { label: "Open", tone: "primary", meaning: "Amounts can still be changed. Lock the month when they are final." },
  locked: { label: "Locked", tone: "warning", meaning: "Amounts are final. Mark each salary as paid when it is paid." },
  paid: { label: "Paid", tone: "success", meaning: "Every salary of this month is marked as paid." },
};

export const peopleLabel = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** What the person may do with a month, from its state and what they may do in Payroll. */
export interface MonthActions {
  /** Open the month (status none). */
  open: boolean;
  /** Add employees who were hired after the month was opened (shown for an open month). */
  refresh: boolean;
  /** Freeze the amounts. Not offered for a month with nobody in it. */
  lock: boolean;
  /** Mark every unpaid salary as paid in one go. */
  payAll: boolean;
  /** The "Open again" button is shown. */
  reopen: boolean;
  /** Why "Open again" is switched off (any salary marked paid); null when it works. */
  reopenBlocked: string | null;
  /** Edit and remove lines (open month only). */
  editLines: boolean;
  /** Mark paid / unpaid one by one (locked month). */
  payLines: boolean;
  /** Download the month report (PDF, CSV). */
  report: boolean;
  /** Download payslips. */
  payslips: boolean;
}

export function monthActions(month: Pick<PayrollMonthDetailView, "status" | "lines" | "totals">, can: { prepare: boolean; exportFiles: boolean }): MonthActions {
  const { status } = month;
  const frozen = status === "locked" || status === "paid";
  const anyPaid = month.totals.paidCount > 0;
  return {
    open: status === "none" && can.prepare,
    refresh: status === "open" && can.prepare,
    lock: status === "open" && can.prepare && month.lines.length > 0,
    payAll: frozen && can.prepare && month.totals.unpaidCount > 0,
    reopen: frozen && can.prepare,
    reopenBlocked: frozen && anyPaid ? "Some salaries are marked as paid. Mark them as unpaid first to open the month again." : null,
    editLines: status === "open" && can.prepare,
    payLines: frozen && can.prepare,
    report: status !== "none" && can.exportFiles,
    payslips: status !== "none" && can.exportFiles,
  };
}

/* ------------------------------------------------------------------------------------------------------- attendance hours */

/**
 * The month's attendance hours on a payroll line, INFORMATION ONLY: nothing is paid or deducted for them. Null on lines made
 * before attendance sessions existed, shown as "Not recorded" (never as 0).
 */
export function lineHours(line: Pick<PayrollLineView, "regularMinutes" | "additionalMinutes" | "autoCheckouts">): { main: string; detail: string | null; sortValue: number } {
  if (line.regularMinutes === null && line.additionalMinutes === null) return { main: "Not recorded", detail: null, sortValue: -1 };
  const regular = line.regularMinutes ?? 0;
  const additional = line.additionalMinutes ?? 0;
  const parts = [
    additional > 0 ? `+${hoursMinutes(additional)} additional` : null,
    line.autoCheckouts ? `${line.autoCheckouts} automatic check-out${line.autoCheckouts === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return { main: `${hoursMinutes(regular)} regular`, detail: parts.length ? parts.join(" · ") : null, sortValue: regular + additional };
}

/* ---------------------------------------------------------------------------------------------------------------- downloads */

export const reportFileName = (month: string, format: PayrollReportFormat) => `payroll-report-${month}.${format}`;
export const payslipFileName = (empId: string, month: string) => `payslip-${empId}-${month}.pdf`;

/* ------------------------------------------------------------------------------------------------------ Home dashboard card */

export type HomeStage = "open" | "locked" | "paid";

/** The steps shown on the Home card. */
export const HOME_STEPS: { key: HomeStage; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "locked", label: "Locked" },
  { key: "paid", label: "Paid" },
];

/**
 * The server keeps the five old stage names on the Home card's data: open = draft, locked = approved. Anything before
 * "approved" is still an open month; an approved (locked) month is paid when the server says every salary is paid.
 */
export function homeStage(run: { stage: PayrollStageValue; paid: boolean }): HomeStage {
  if (run.paid) return "paid";
  return run.stage === "approved" ? "locked" : "open";
}

export const homeStageIndex = (stage: HomeStage) => HOME_STEPS.findIndex((s) => s.key === stage);
export const homeStageLabel = (stage: HomeStage) => HOME_STEPS[homeStageIndex(stage)].label;
