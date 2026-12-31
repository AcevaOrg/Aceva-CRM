/**
 * Module 10 · Financial statements and reports (plan §14)
 * Owner: Developer A (cycle 4), reviewed by Developer B and the CTO. Spec §9.10.
 * This file is the API contract for the module.
 */
import type { FinancialStatementCopyCreateRequest, FinancialStatementCopySummaryView, FinancialStatementCopyUpdateRequest, FinancialStatementCopyView, FinancialStatementType } from "@aceva/contracts";
import type { ExportedFile } from "@/components/shared/dialogs";
import type { Account } from "@/features/ledger/types";
import type { Currency } from "@/types";

export type StatementType =
  | "balance-sheet"
  | "income"
  | "cash-flow"
  | "equity"
  | "comprehensive"
  | "trial-balance"
  | "general-ledger"
  | "ar-aging"
  | "ap-due"
  | "profit-by-project"
  | "tax-payable";

export interface StatementLine {
  key: string;
  accountId?: string;
  code?: string;
  label: string;
  depth: number;
  amount: string;
  compareAmount?: string;
  isTotal?: boolean;
  isSubtotal?: boolean;
  note?: string;
}

export interface StatementSection {
  title: string;
  lines: StatementLine[];
}

export interface StatementCheck {
  label: string;
  left: { label: string; amount: string };
  right: { label: string; amount: string };
  pass: boolean;
}

export interface ReportColumn {
  key: string;
  label: string;
  align?: "left" | "right";
  kind?: "money" | "text" | "date" | "mono" | "number" | "percent";
}

export interface ReportRow {
  id: string;
  cells: Record<string, string | number | null>;
  accountId?: string;
  href?: string;
  tone?: "danger" | "warning" | "muted";
  isTotal?: boolean;
}

export interface ReportTable {
  columns: ReportColumn[];
  rows: ReportRow[];
}

export type StatementStatus = "draft" | "final" | "snapshot";

/** A warning that does not block by itself. `unmapped_account` names an account with no statement role (link to the chart of accounts). */
export interface StatementWarning {
  code: "unmapped_account" | "usd_not_revalued";
  message: string;
  accountId?: string;
}

export interface Statement {
  type: StatementType;
  title: string;
  description: string;
  from: string;
  to: string;
  currency: Currency;
  /** PKR per USD used for display when currency is USD ("1.00" or "1.000000" for PKR). */
  rate: string;
  /** The day of the saved rate the USD figures use (live mode); null for PKR or when the mock gives none. */
  rateDate: string | null;
  compare?: { from: string; to: string };
  sections: StatementSection[];
  table?: ReportTable;
  checks: StatementCheck[];
  /** Things the person should know about; they do not block by themselves (live mode; the mock has none). */
  warnings: StatementWarning[];
  status: StatementStatus;
  snapshotAt?: string;
  /** Which saved version of a closed month this is (1 = first close, 2 = after a reopen and a second close ...). */
  snapshotVersion?: number;
  /** A snapshot or final that a later reopen replaced; shown only when asked for. */
  superseded?: boolean;
  /** Emp-ID of the Director who marked it final. */
  finalBy?: string;
  finalAt?: string;
  /** A sentence the server wants shown under the status line ("the closed-month snapshot is still being prepared" ...). */
  notice?: string;
  /** The stored content's SHA-256 and whether it still verifies (snapshot or final only). */
  integrity?: { sha256: string; verified: boolean; liveMatches: boolean | null };
  generatedAt: string;
  /** For the general ledger: which account is shown. */
  accountId?: string;
  /** Set when this is an edited copy shown on the statement paper: it is not the books. */
  edited?: { title: string; byEmpId: string | null; at: string };
}

/** An edited copy of one of the five statements (changed by hand, kept, deleted). The books are never touched. */
export type StatementCopy = FinancialStatementCopyView;
export type StatementCopySummary = FinancialStatementCopySummaryView;
export type NewStatementCopy = FinancialStatementCopyCreateRequest;
export type StatementCopyChange = FinancialStatementCopyUpdateRequest;

export interface StatementParams {
  type: StatementType;
  /** YYYY-MM-DD (Pakistan day) */
  from: string;
  to: string;
  /** PKR unless the person switched the display to USD (never stored, never in a file name except `-usd-`). */
  currency: Currency;
  compare: boolean;
  /** The general ledger needs an account (a real UUID in live mode). */
  accountId?: string;
  /** A saved version of a whole closed month (live mode). Missing = the current one, or live figures. */
  version?: number;
  /** The profit report: by project (default) or by client. */
  by?: "project" | "client";
}

/** One saved version of a closed month's five statements (`GET /statements/snapshots/:month`). */
export interface StatementSnapshotVersion {
  version: number;
  createdAt: string;
  /** The Director who approved the close; null for a repair run with no known approver. */
  byEmpId: string | null;
  source: "close" | "backfill";
  /** The version a plain request for the month returns. */
  current: boolean;
  /** When a later reopen made it out of date; null for the current one. */
  supersededAt: string | null;
  /** The stored content still matches its stored SHA-256. */
  verified: boolean;
  types: StatementType[];
}

export interface StatementSnapshotList {
  month: string;
  versions: StatementSnapshotVersion[];
}

/** The two file formats the statements offer: CSV, and "pdf" = the printable page the browser saves as PDF (no Excel, decision D15). */
export type StatementFileFormat = "csv" | "pdf";

/**
 * The service functions of the module. The mock (`api.ts`) and the real API (`live-api.ts`) both implement exactly this, so the
 * screens never know which one they talk to. The JSDoc of each implementation names the endpoint.
 */
export interface StatementsApi {
  /** One statement or report (live: `GET /statements/:type` or `GET /reports/:type`). */
  get: (p: StatementParams) => Promise<Statement>;
  /** Mark a statement final (the Director only). Rejects with the server's own words when it is refused (409). */
  markFinal: (p: StatementParams) => Promise<void>;
  /** The accounts the general-ledger picker offers (posting accounts only). */
  accounts: () => Promise<Account[]>;
  /** The file the server built, with the watermark line the SERVER wrote into it. Live only; the mock refuses. */
  exportFile: (p: StatementParams, format: StatementFileFormat) => Promise<ExportedFile>;
  /** The edited copies of one statement, newest first. */
  copies: (type: FinancialStatementType) => Promise<StatementCopySummary[]>;
  copy: (id: string) => Promise<StatementCopy>;
  createCopy: (input: NewStatementCopy) => Promise<StatementCopy>;
  updateCopy: (id: string, change: StatementCopyChange) => Promise<StatementCopy>;
  deleteCopy: (id: string) => Promise<void>;
  /** Live only, like `exportFile`. */
  exportCopy: (copy: StatementCopy, format: StatementFileFormat) => Promise<ExportedFile>;
  /** The saved versions of a closed month. */
  snapshots: (month: string) => Promise<StatementSnapshotList>;
  /** The first month of the finance year (1 to 12; the mock keeps July). Drives the date presets. */
  financeYearStartMonth: () => Promise<number>;
}

export const STATEMENT_META: Record<StatementType, { title: string; short: string; description: string; isStatement: boolean }> = {
  "balance-sheet": { title: "Balance sheet", short: "Balance sheet", description: "Assets, liabilities and equity on one date", isStatement: true },
  income: { title: "Income statement", short: "Income statement", description: "Revenue minus expenses equals profit for the period", isStatement: true },
  "cash-flow": { title: "Cash flow statement", short: "Cash flow", description: "Cash in and out: operating, investing, financing (indirect method)", isStatement: true },
  equity: { title: "Statement of changes in equity", short: "Changes in equity", description: "Opening equity, comprehensive income, shares issued and dividends", isStatement: true },
  comprehensive: { title: "Statement of comprehensive income", short: "Comprehensive income", description: "Net profit plus other comprehensive income", isStatement: true },
  "trial-balance": { title: "Trial balance", short: "Trial balance", description: "Every account's debit or credit balance", isStatement: false },
  "general-ledger": { title: "General ledger", short: "General ledger", description: "Every posted line for one account with a running balance", isStatement: false },
  "ar-aging": { title: "Unpaid invoices by age", short: "Unpaid invoices by age", description: "What clients owe, by how late it is", isStatement: false },
  "ap-due": { title: "Bills to pay", short: "Bills to pay", description: "Unpaid vendor bills by due date", isStatement: false },
  "profit-by-project": { title: "Profit by project or client", short: "Profit by project", description: "Revenue, direct costs and margin per project", isStatement: false },
  "tax-payable": { title: "Tax payable summary", short: "Tax payable", description: "Tax withheld and collected, paid and still owed", isStatement: false },
};

export const STATEMENT_ORDER: StatementType[] = ["balance-sheet", "income", "cash-flow", "equity", "comprehensive"];
export const REPORT_ORDER: StatementType[] = ["trial-balance", "general-ledger", "ar-aging", "ap-due", "profit-by-project", "tax-payable"];
