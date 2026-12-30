/**
 * Fixed salary payroll, against the real server only (packages/contracts/src/payroll.ts). There is no in-browser demo data: without
 * the server the screens say they are not connected (see PayrollGate), so no sample salary is ever shown as a real one.
 * The server decides everything (who may see, prepare and export, the totals, the net salary, the files); these functions only
 * send the requests. The salary itself is edited through the People endpoint (PATCH /employees/:empId/pay), see hooks.ts.
 */
import { http, isLive } from "@/lib/api/http";
import { payslipFileName, reportFileName } from "./logic";
import type {
  MyPayslipView, PayPayrollRequest, PayrollLineView, PayrollMonthDetailView, PayrollMonthListItemView, PayrollReportFormat, PayrollSalaryRowView,
  UpdatePayrollLineRequest,
} from "./types";

/** Whether payroll is connected to the server (Module 8). */
export const PAYROLL_LIVE = isLive("m8");

/** Saves a file under a name. The browser cannot read the name from the response, so the caller gives it. */
export function saveFile(blob: Blob, fileName: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  document.body.appendChild(a); // some browsers only honour the click when the link is in the page
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

const base = (month: string) => `/payroll/months/${month}`;

export const payrollApi = {
  /** GET /payroll/months: every month that has a payroll, newest first */
  months: () => http.get<PayrollMonthListItemView[]>("/payroll/months"),

  /** GET /payroll/months/:month: the month and its lines. Status "none" has no lines; missingEmployees says how many people opening it would include. */
  month: (month: string) => http.get<PayrollMonthDetailView>(base(month)),

  /** POST /payroll/months { month }: opens the month with one line per employee who has a fixed salary (409 month_exists) */
  openMonth: (month: string) => http.post<PayrollMonthDetailView>("/payroll/months", { month }),

  /** POST /payroll/months/:month/refresh: adds the employees who are missing from an OPEN month */
  refresh: (month: string) => http.post<PayrollMonthDetailView>(`${base(month)}/refresh`),

  /** PATCH /payroll/months/:month/lines/:lineId: advance, tax, other and a note (open month; 409 negative_net) */
  updateLine: (month: string, lineId: string, input: UpdatePayrollLineRequest) => http.patch<PayrollLineView>(`${base(month)}/lines/${lineId}`, input),

  /** DELETE /payroll/months/:month/lines/:lineId: takes one person out of the open month */
  removeLine: (month: string, lineId: string) => http.delete<{ removed: true }>(`${base(month)}/lines/${lineId}`),

  /** POST /payroll/months/:month/lock */
  lock: (month: string) => http.post<PayrollMonthDetailView>(`${base(month)}/lock`),

  /** POST /payroll/months/:month/reopen { reason }: refused (409) once any salary is marked paid */
  reopen: (month: string, reason: string) => http.post<PayrollMonthDetailView>(`${base(month)}/reopen`, { reason }),

  /** POST /payroll/months/:month/lines/:lineId/pay: marks one salary paid (locked month) */
  pay: (month: string, lineId: string, input: PayPayrollRequest) => http.post<PayrollLineView>(`${base(month)}/lines/${lineId}/pay`, input),

  /** POST /payroll/months/:month/lines/:lineId/unpay { reason }: takes a payment record back */
  unpay: (month: string, lineId: string, reason: string) => http.post<PayrollLineView>(`${base(month)}/lines/${lineId}/unpay`, { reason }),

  /** POST /payroll/months/:month/pay-all: marks every unpaid salary of the month paid */
  payAll: (month: string, input: PayPayrollRequest) => http.post<PayrollMonthDetailView>(`${base(month)}/pay-all`, input),

  /** PUT /payroll/salaries/:empId: the Finance duty sets one fixed salary (never their own; after "confirm again") */
  setSalary: (empId: string, salary: string, reason: string) => http.put<{ empId: string; fixedSalary: string }>(`/payroll/salaries/${empId}`, { salary, reason }),

  /** GET /payroll/salaries: every employee with the fixed salary, or null when none is set */
  salaries: () => http.get<PayrollSalaryRowView[]>("/payroll/salaries"),

  /** GET /payroll/me: the signed-in person's own payslips of locked months */
  mine: () => http.get<MyPayslipView[]>("/payroll/me"),

  /** GET /payroll/months/:month/report?format=pdf|csv: the month report, saved as a file */
  downloadReport: async (month: string, format: PayrollReportFormat) => {
    saveFile(await http.blob(`${base(month)}/report`, { format }), reportFileName(month, format));
  },

  /** GET /payroll/months/:month/lines/:lineId/payslip: one employee's payslip (PDF) */
  downloadPayslip: async (month: string, lineId: string, empId: string, draft = false) => {
    const name = payslipFileName(empId, month);
    saveFile(await http.blob(`${base(month)}/lines/${lineId}/payslip`), draft ? name.replace(/\.pdf$/, "-draft.pdf") : name);
  },

  /** GET /payroll/me/:month/payslip: the signed-in person's own payslip (PDF) */
  downloadMyPayslip: async (month: string, empId: string) => {
    saveFile(await http.blob(`/payroll/me/${month}/payslip`), payslipFileName(empId, month));
  },
};
