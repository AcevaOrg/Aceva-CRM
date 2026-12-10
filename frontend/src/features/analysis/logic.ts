/**
 * Pure rules for Module 11: exact money text, the periods of the toolbar, the cell edit input, and the demo's CSV import check.
 * No React and no requests in this file.
 */
import { balanceCheck, m2 } from "@/features/ledger/logic";
import type { Account } from "@/features/ledger/types";
import { changePercent } from "@/features/statements/change-percent";
import { formatMonthShort } from "@/lib/dates";
import { datePresets } from "@/lib/finance-year";
import type { Currency } from "@/types";
import { fromPaisa, toPaisa } from "./money-math";
import type { DraftEditResult, ImportRow, LedgerRow, RangePreset, SheetData, SheetFilters, SheetQuery, SheetRange } from "./types";

export type { AggFn } from "./money-math";

/* ---------------- Money as text (never through a float) ---------------- */

/** "-1250000.5" gives "−1,250,000.50": the whole part grouped by thousands, always two decimals, the minus sign the app uses. */
export function groupMoney(text: string): string {
  const paisa = toPaisa(text);
  const negative = paisa < BigInt(0);
  const abs = negative ? -paisa : paisa;
  const whole = (abs / BigInt(100)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "−" : ""}${whole}.${String(abs % BigInt(100)).padStart(2, "0")}`;
}

/** "PKR 1,250,000.00" (the sign comes first, as `formatMoney` writes it). An empty text is an empty cell. */
export function formatMoneyText(text: string, currency: Currency = "PKR"): string {
  if (text === "") return "";
  const grouped = groupMoney(text);
  return grouped.startsWith("−") ? `−${currency} ${grouped.slice(1)}` : `${currency} ${grouped}`;
}

/** The number of a decimal text, for DRAWING a chart or filtering a grid column only. Never add up what this returns. */
export const drawn = (text: string) => Number(text);

/**
 * What a person typed into an amount cell as an amount text with two decimals, or null when it is not one: "1,250.5" gives "1250.50".
 * Commas and spaces are dropped, nothing else is guessed (no minus sign, no zero, no third decimal, no exponent).
 */
export function normaliseAmountInput(raw: unknown): string | null {
  const t = String(raw ?? "").replace(/[,\s]/g, "");
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t)) return null;
  const [whole, fraction = ""] = t.split(".");
  const out = `${whole.replace(/^0+(?=\d)/, "")}.${fraction.padEnd(2, "0")}`;
  return out === "0.00" ? null : out;
}

/* ---------------- Periods ---------------- */

export const RANGE_PRESETS: { key: RangePreset; label: string }[] = [
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "this_quarter", label: "This quarter" },
  { key: "this_finance_year", label: "This finance year" },
  { key: "last_12_months", label: "Last 12 months" },
];

/** The property of `datePresets()` each preset is read from (the server's `SHEET_RANGE_PRESET_HELPER_KEYS`). */
const PRESET_KEY = {
  this_month: "thisMonth",
  last_month: "lastMonth",
  this_quarter: "thisQuarter",
  this_finance_year: "financeYearToDate",
  last_12_months: "last12Months",
} as const satisfies Record<RangePreset, string>;

/** A period as two days. `today` is Pakistan's day and `startMonth` the first month of the finance year (1 to 12). */
export function resolveRange(range: SheetRange, today: string, startMonth: number): { from: string; to: string } {
  if ("preset" in range) return datePresets(today, startMonth)[PRESET_KEY[range.preset]];
  return { from: range.from, to: range.to };
}

/** What the server is asked for: the toolbar filters with the period resolved. */
export function queryOf(filters: SheetFilters, today: string, startMonth: number): SheetQuery {
  const { from, to } = resolveRange(filters.range, today, startMonth);
  return { status: filters.status, from, to, group: filters.group, currency: filters.currency, ...(filters.extra ? { extra: filters.extra } : {}) };
}

/** The first day of the month `monthsAgo` months before the month of `today` ("2026-11-24", 5 gives "2026-06-01"). */
export function firstOfMonthsAgo(today: string, monthsAgo: number): string {
  const [year, month] = today.split("-").map(Number);
  const index = year * 12 + (month - 1) - monthsAgo;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

/** The periods of the Insights screen (the default is the first). They follow the finance year and Pakistan's day. */
export function insightRanges(today: string, startMonth: number): { key: string; label: string; from: string; to: string }[] {
  const presets = datePresets(today, startMonth);
  return [
    { key: "6m", label: "Last 6 months", from: firstOfMonthsAgo(today, 5), to: today },
    { key: "fy", label: "This finance year", ...presets.financeYearToDate },
    { key: "3m", label: "Last 3 months", from: firstOfMonthsAgo(today, 2), to: today },
    { key: "1m", label: "This month", ...presets.thisMonth },
  ];
}

/** "Jun" for "2026-06". */
export function monthLabelShort(key: string): string {
  const [year, month] = key.split("-").map(Number);
  return formatMonthShort(new Date(Date.UTC(year, month - 1, 15, 12)));
}

/** The default toolbar: the books of this finance year. */
export const DEFAULT_FILTERS: SheetFilters = { status: "in_books", range: { preset: "this_finance_year" }, group: "all", currency: "all" };

/** The id of the built-in view the screen opens on (the same id the server uses). */
export const DEFAULT_VIEW_ID = "builtin:all-in-books";

/* ---------------- Unpaid invoices by age ---------------- */

/** M9's four buckets, by days since the ISSUE date (RECONCILIATION A.17; the server's `AGING_BUCKET_KEYS` and labels). The demo uses the same. */
export const INSIGHT_AGING_BUCKETS = [
  { key: "0-30", label: "0 to 30 days" },
  { key: "31-60", label: "31 to 60 days" },
  { key: "61-90", label: "61 to 90 days" },
  { key: "90+", label: "Over 90 days" },
] as const;

/** The bucket key of an age in whole days since the issue date. */
export function agingBucketOf(ageDays: number): string {
  return ageDays <= 30 ? "0-30" : ageDays <= 60 ? "31-60" : ageDays <= 90 ? "61-90" : "90+";
}

/* ---------------- Cell edits ---------------- */

/** The grid after a draft cell edit: the lines of that entry take the NEW ids and amounts the server answered with (matched by line number). */
export function applyDraftEdit(data: SheetData, edit: DraftEditResult): SheetData {
  const byNumber = new Map(edit.lines.map((l) => [l.lineNo, l]));
  let touched = false;
  const rows = data.rows.map((r): LedgerRow => {
    if (r.entryId !== edit.entryId) return r;
    const l = byNumber.get(r.lineNo);
    if (!l) return r;
    touched = true;
    return {
      ...r,
      id: l.lineId,
      lineId: l.lineId,
      description: l.description,
      amounts: l.amounts,
      debit: Number(l.amounts.debit),
      credit: Number(l.amounts.credit),
      baseDebit: Number(l.amounts.baseDebit),
      baseCredit: Number(l.amounts.baseCredit),
    };
  });
  return touched ? { ...data, rows } : data;
}

/** The sum of one PKR column of the rows, exact. */
export function sumColumn(rows: readonly LedgerRow[], column: "baseDebit" | "baseCredit"): string {
  let total = BigInt(0);
  for (const r of rows) total += toPaisa(r.amounts[column]);
  return fromPaisa(total);
}

/* ---------------- Demo mode: the import check and the KPI change ---------------- */

export const IMPORT_COLUMNS = ["ref", "date", "account", "description", "debit", "credit", "project"] as const;

export const SAMPLE_IMPORT = [
  "ref,date,account,description,debit,credit,project",
  "A1,{d1},5300,Internet top-up,15000,,",
  "A1,{d1},1120,Internet top-up,,15000,",
  "A2,{d2},5600,Facebook ads for Harbor launch,42000,,prj-harbor",
  "A2,{d2},2100,Facebook ads for Harbor launch,,40000,prj-harbor",
  "A3,{d2},5999,Team dinner,8000,,",
  "A3,{d2},1140,Team dinner,,8000,",
  "A4,{d3},5660,Stationery,3500,,",
  "A4,{d3},1140,Stationery,,3500,",
].join("\n");

/** The template of the real import (live mode): the columns the server wants and one two-line entry to replace. */
export function importTemplateCsv(day: string): string {
  return ["ref,date,account,description,debit,credit,project", `A1,${day},5300,Internet top-up,15000.00,,`, `A1,${day},1100,Internet top-up,,15000.00,`, ""].join("\r\n");
}

/** Split one CSV line, honouring quotes. */
function splitCsv(line: string) {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (c === "," && !q) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/**
 * The demo's import check (plan §15): unknown account, debits ≠ credits per entry, closed month. The real server checks much more
 * (duplicates, archived accounts, text safety, a closed month, the 5,000-row limit) and the screen shows what the server answers.
 * Good entries are saved as drafts for approval.
 */
export function parseImport(text: string, accounts: Account[], isClosed: (iso: string) => boolean): ImportRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const header = splitCsv(lines[0]).map((h) => h.toLowerCase());
  const idx = (k: string) => header.indexOf(k);
  const rows: ImportRow[] = lines.slice(1).map((line, i) => {
    const c = splitCsv(line);
    const get = (k: string) => (idx(k) >= 0 ? (c[idx(k)] ?? "") : "");
    const code = get("account");
    const acc = accounts.find((a) => a.code === code);
    const date = get("date");
    const debit = Number(get("debit") || 0);
    const credit = Number(get("credit") || 0);
    const errors: string[] = [];
    if (!acc) errors.push(`Unknown account ${code || "(blank)"}`);
    else if (acc.isHeader) errors.push(`${code} is a header account`);
    const d = new Date(date);
    if (!date || Number.isNaN(d.getTime())) errors.push("Date isn't valid (use YYYY-MM-DD)");
    else if (isClosed(d.toISOString())) errors.push("That month is closed");
    if (Number.isNaN(debit) || Number.isNaN(credit)) errors.push("Amounts must be numbers");
    else if ((debit > 0) === (credit > 0)) errors.push("Give a debit or a credit");
    return {
      row: i + 2,
      ref: get("ref") || `row-${i + 2}`,
      date,
      accountCode: code,
      accountName: acc?.name,
      description: get("description"),
      debit: debit > 0 ? m2(debit) : "",
      credit: credit > 0 ? m2(credit) : "",
      project: get("project") || undefined,
      errors,
      ready: false,
    };
  });
  // Entry-level check: debits must equal credits per reference.
  const refs = new Set(rows.map((r) => r.ref));
  for (const ref of refs) {
    const group = rows.filter((r) => r.ref === ref);
    const check = balanceCheck(group.map((r) => ({ debit: r.debit || "0", credit: r.credit || "0", accountId: r.accountCode })));
    if (!check.balanced) group.forEach((r) => r.errors.push(`Entry ${ref}: debits ${check.debit.toLocaleString("en-PK")} ≠ credits ${check.credit.toLocaleString("en-PK")}`));
  }
  const bad = new Set(rows.filter((r) => r.errors.length).map((r) => r.ref));
  for (const r of rows) {
    // An entry with any error is left out as a whole: its clean rows say so (the server's words).
    if (bad.has(r.ref) && !r.errors.length) r.errors.push("Another line of this entry has an error");
    r.ready = !bad.has(r.ref);
  }
  return rows;
}

/** The demo's KPI change: whole percent with one decimal as a number, or null below the KPI base of PKR 0.50 (the server's rule). */
export function kpiDelta(now: number, before: number): number | null {
  const p = changePercent(m2(now), m2(before), "0.50");
  return p === null ? null : Number(p);
}
