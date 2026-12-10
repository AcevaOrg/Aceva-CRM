/**
 * Module 11 · Spreadsheet and analysis graphs (plan §15)
 * Owner: Developer B (cycle 4), reviewed by Developer C. Spec §9.11.
 * This file is the API contract for the module: the mock (`api.ts`) and the real API (`live-api.ts`) both implement `AnalysisApi`.
 *
 * Money: every amount the server sends is a decimal STRING in PKR (the ledger base) unless the person switched a graph to the optional
 * USD display, and then the answer carries the rate and its day. Strings are only turned into numbers where a chart or a grid column
 * needs one (drawing, sorting, filtering); every total is added up exactly from the strings (`money-math.ts`).
 */
import type { ExportedFile } from "@/components/shared/dialogs";
import type { AccountGroup, EntrySource, EntryStatus } from "@/features/ledger/types";
import type { Currency, Money } from "@/types";
import type { AggFn } from "./money-math";

/** The five statuses of the server: a rejected entry stays visible (and is never editable). */
export type RowStatus = EntryStatus | "rejected";

/** What an edit gesture on a row does: change the draft in place, make correcting drafts, or nothing (and `lockedReason` says why). */
export type EditMode = "draft" | "correction" | "locked";

/** The three things a cell edit can change. A line has a debit OR a credit, so one amount column at a time. */
export type EditField = "description" | "debit" | "credit";

/** The exact text of the four amounts of a row. `debit` and `credit` are in the entry currency, `baseDebit` and `baseCredit` in PKR. */
export interface RowAmounts {
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
}

/** One ledger line as a spreadsheet row. */
export interface LedgerRow {
  /** The grid row id: the journal line id (live), `entryId:lineId` (demo). It changes when a draft is edited (the server re-creates the lines). */
  id: string;
  entryId: string;
  lineId: string;
  lineNo: number;
  date: string;
  month: string;
  entryNumber: string;
  accountId: string;
  accountCode: string;
  account: string;
  group: AccountGroup;
  description: string;
  client: string;
  project: string;
  employee: string;
  /** The same four amounts as numbers: for the grid's number filter and sort only. Never add these up; use `amounts`. */
  debit: number;
  credit: number;
  baseDebit: number;
  baseCredit: number;
  amounts: RowAmounts;
  currency: Currency;
  /** PKR for one unit of the entry currency, six decimals ("1.000000" for PKR). */
  exchangeRate: string;
  status: RowStatus;
  source: EntrySource;
  editMode: EditMode;
  /** The sentence for a locked row ("Reversed by JE-2026-0071", "Made from INV-2026-0012. Correct it there"). */
  lockedReason: string | null;
  /** A corrected copy: the number of the original it replaces. */
  correctsNumber: string | null;
  /** A reversed original: the number of its reversal. */
  reversedByNumber: string | null;
}

/** The status filter of the toolbar. `in_books` (default) = posted, reversed originals included. */
export type SheetStatusFilter = "in_books" | "all" | "draft" | "pending_approval" | "posted" | "rejected" | "reversed";

/** The relative periods a saved view can hold (the server's `SHEET_RANGE_PRESETS`; the names are stored for good, never rename one). */
export type RangePreset = "this_month" | "last_month" | "this_quarter" | "this_finance_year" | "last_12_months";

/** A period: one of the relative presets, or two fixed days. */
export type SheetRange = { preset: RangePreset } | { from: string; to: string };

/** Filters a saved view can hold that the toolbar does not show (ids and Emp-IDs); they are kept and sent when a view brings them. */
export interface SheetExtraFilters {
  account?: string[];
  client?: string[];
  project?: string[];
  emp?: string[];
  q?: string;
}

export interface SheetFilters {
  status: SheetStatusFilter;
  range: SheetRange;
  group: AccountGroup | "all";
  currency: Currency | "all";
  extra?: SheetExtraFilters;
}

/** The toolbar filters with the period resolved to two days: what `GET /ledger/rows` and its export are asked for. */
export interface SheetQuery {
  status: SheetStatusFilter;
  from: string;
  to: string;
  group: AccountGroup | "all";
  currency: Currency | "all";
  extra?: SheetExtraFilters;
}

/** Totals of the WHOLE window (every page), exact, PKR; `byCurrency` are the entry-currency sums. */
export interface SheetTotals {
  lines: number;
  debit: string;
  credit: string;
  byCurrency: { currency: Currency; debit: string; credit: string }[];
}

export interface SheetData {
  rows: LedgerRow[];
  /** Rows in the window. */
  total: number;
  totals: SheetTotals;
  /** The window holds lines that are not posted yet (draft, waiting for approval, rejected). */
  includesUnposted: boolean;
}

/** The column ids of the grid; a saved view names columns by these ids and no others. */
export const SHEET_COLUMN_IDS = ["lock", "date", "entryNumber", "account", "description", "client", "project", "employee", "debit", "credit", "baseDebit", "baseCredit", "currency", "status"] as const;
export type SheetColumnId = (typeof SHEET_COLUMN_IDS)[number];

export interface SavedColumnState {
  width?: number;
  pinned?: "left" | "right";
  hidden?: boolean;
}

/** What a view stores besides its name; the same for a new view and for a loaded one. */
export interface SavedViewDefinition {
  filters: SheetFilters;
  /** AG Grid column filter model. */
  filterModel?: Record<string, unknown> | null;
  sort?: { colId: string; sort: "asc" | "desc" }[];
  columns?: Partial<Record<SheetColumnId, SavedColumnState>>;
  columnOrder?: SheetColumnId[];
  /** The "formula" under a column: `{ baseDebit: "sum" }`. */
  totals?: Partial<Record<SheetColumnId, AggFn>>;
}

export interface SavedView extends SavedViewDefinition {
  id: string;
  name: string;
  /** Visible to everyone who holds `sheet.view`. */
  shared: boolean;
  /** I saved it, so I may rename, share or delete it. */
  mine: boolean;
  /** The Emp-ID of the person who saved it, or "system" for a built-in view. */
  createdBy: string;
  builtIn?: boolean;
}

export interface SavedViewInput extends SavedViewDefinition {
  name: string;
  shared: boolean;
}

/** `PATCH /sheet/views/:id`: at least one of the three. `definition` replaces what the view holds. */
export interface SavedViewPatch {
  name?: string;
  shared?: boolean;
  definition?: SavedViewDefinition;
}

/** One row of the import preview. Amounts are the text of the file, normalised to two decimals; `project` is a project CODE. */
export interface ImportRow {
  row: number;
  ref: string;
  date: string;
  accountCode: string;
  accountName?: string;
  description: string;
  debit: string;
  credit: string;
  project?: string;
  errors: string[];
  ready: boolean;
}

export interface ImportEntry {
  ref: string;
  rows: number[];
  /** The sum of the debits in PKR, or "" when an amount of the entry could not be read. */
  total: string;
  ready: boolean;
}

export interface ImportPreview {
  fileName: string;
  rowCount: number;
  entryCount: number;
  goodEntryCount: number;
  goodRowCount: number;
  errorRowCount: number;
  rows: ImportRow[];
  entries: ImportEntry[];
}

export interface ImportCommit {
  created: { ref: string; id: string; number: string }[];
  skipped: { ref: string; errors: string[] }[];
  /** The saved drafts were also submitted for approval. */
  submitted: boolean;
}

/** The answer of a draft cell edit: the lines of the entry as the server holds them now (the ids are NEW after every edit). */
export interface DraftEditResult {
  entryId: string;
  lines: { lineId: string; lineNo: number; description: string; amounts: RowAmounts }[];
}

export interface FinanceKpis {
  asOf: string;
  currency: Currency;
  cash: Money;
  /** % change vs the end of last month (null = nothing to compare). */
  cashDelta: number | null;
  revenue: Money;
  /** % change vs the same days last month (null = nothing to compare). */
  revenueDelta: number | null;
  expenses: Money;
  expensesDelta: number | null;
  profit: Money;
  profitDelta: number | null;
  unpaidInvoices: Money;
  unpaidCount: number;
  overdueCount: number;
}

export interface MonthlySeries {
  currency: Currency;
  /** YYYY-MM */
  months: string[];
  /** "Jun", "Jul" … */
  labels: string[];
  revenue: number[];
  expenses: number[];
  profit: number[];
  /** Cash and bank at each month end (or at the end of the range for the last month). Empty on the Home dashboard. */
  cash: number[];
}

/** The profit graph shows projects or clients. */
export type ProfitBy = "project" | "client";

export interface InsightsParams {
  from: string;
  to: string;
  currency: Currency;
  by: ProfitBy;
}

export interface InsightsData {
  kpis: FinanceKpis;
  series: MonthlySeries;
  expenseBreakdown: { key: string; name: string; value: number }[];
  /** M9's four buckets by days since the ISSUE date. */
  aging: { key: string; label: string; value: number; count: number }[];
  /** The day the unpaid invoices are aged at. */
  agingAsOf: string;
  projects: { key: string; name: string; revenue: number; costs: number; profit: number }[];
  by: ProfitBy;
  /** Lines with no project (or client): not a bar, shown under the graph. */
  untagged: { revenue: number; costs: number; profit: number } | null;
  /** PKR for 1 USD ("1.000000" for PKR) and the day it was saved (null for PKR). */
  rate: string;
  rateDate: string | null;
}

export type DrillKind = "revenue-month" | "expense-month" | "profit-month" | "cash-month" | "expense-account" | "aging-bucket" | "project" | "client";

/** One line (or invoice) behind a bar or a slice. `amount` is exact PKR text, so the lines add up to the PKR total. */
export interface DrillLine {
  key: string;
  entryId?: string;
  number: string;
  date: string;
  label: string;
  description: string;
  amount: string;
}

export interface DrillData {
  lines: DrillLine[];
  /** How many lines are behind the figure (more than `lines.length` when the list was cut). */
  count: number;
  truncated: boolean;
  /** The exact total of everything behind the figure, in PKR and as shown. `display` equals `pkr` in PKR. */
  total: { pkr: string; display: string };
  currency: Currency;
  rate: string;
  rateDate: string | null;
}

/** The service functions of the module. The mock (`api.ts`) and the real API (`live-api.ts`) both implement exactly this. */
export interface AnalysisApi {
  /** The rows of the window (live: `GET /ledger/rows` in pages of 2,000). */
  rows: (q: SheetQuery) => Promise<SheetData>;
  views: () => Promise<SavedView[]>;
  saveView: (v: SavedViewInput) => Promise<SavedView>;
  updateView: (id: string, patch: SavedViewPatch) => Promise<SavedView>;
  deleteView: (id: string) => Promise<void>;
  /** The preview saves nothing. The file itself is sent (live), never rows read in the browser. */
  importPreview: (file: File) => Promise<ImportPreview>;
  /** The server reads and checks the same file again; only the good entries are saved, as drafts. */
  importCommit: (file: File, submit: boolean) => Promise<ImportCommit>;
  updateDraftLine: (entryId: string, lineId: string, field: EditField, value: string) => Promise<DraftEditResult>;
  insights: (p: InsightsParams) => Promise<InsightsData>;
  drill: (kind: DrillKind, key: string, p: InsightsParams) => Promise<DrillData>;
  kpis: (currency?: Currency) => Promise<FinanceKpis>;
  revenueExpense: () => Promise<MonthlySeries>;
  /** The CSV the SERVER built for the toolbar filters, with the watermark line the server wrote into it. Live only; the demo refuses. */
  exportFile: (q: SheetQuery) => Promise<ExportedFile>;
  /** The first month of the finance year (1 to 12; the demo keeps July). Drives the period presets. */
  financeYearStartMonth: () => Promise<number>;
}
