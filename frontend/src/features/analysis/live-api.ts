/**
 * Module 11 against the REAL API (NEXT_PUBLIC_LIVE_MODULES contains m11, together with m1, m2 and m9: the row ids, the entry links and
 * the approvals inbox are Module 9's). Same function names and result shapes as the demo in api.ts, so the screens keep working.
 * The server decides everything (which rows a person may see, whether a row is editable, every total, the aggregation behind the
 * graphs, who may export); these functions only translate between the API and the shapes the screens use.
 *
 * Money stays a decimal STRING from the server, in PKR (the ledger base). The only floats made here are the numbers a chart or a grid
 * column needs to draw, sort or filter (`drawn`); every total is added up exactly from the strings (money-math.ts).
 */
import type {
  EntryView, FinanceSettingsView, InsightArAgingView, InsightCashView, InsightDrillView, InsightExpenseBreakdownView, InsightKpisView, InsightProfitByView,
  InsightRevenueExpenseView, SheetImportCommitView, SheetImportPreviewView, SheetRowView, SheetRowsPage, SheetSavedView,
} from "@aceva/contracts";
import { watermarkFromCsv } from "@/features/statements/export-name";
import { http } from "@/lib/api/http";
import { todayInPakistan } from "@/lib/finance-year";
import type { Currency } from "@/types";
import { sheetFileName } from "./export-name";
import { drawn, firstOfMonthsAgo, monthLabelShort } from "./logic";
import { SHEET_COLUMN_IDS, type AnalysisApi, type FinanceKpis, type InsightsParams, type LedgerRow, type MonthlySeries, type SavedView, type SavedViewDefinition, type SheetQuery } from "./types";

/** The server serves at most this many rows per page (SHEET_MAX_PAGE_SIZE); the screen asks for full pages until it has them all. */
const PAGE_SIZE = 2000;

type Query = Record<string, string | number | undefined>;

/** The query string of the rows and of their export: the toolbar filters, as the server's `rowFilterShape` names them. */
function rowFilters(q: SheetQuery): Query {
  const list = (v: string[] | undefined) => (v && v.length ? v.join(",") : undefined);
  return {
    from: q.from,
    to: q.to,
    status: q.status,
    group: q.group === "all" ? undefined : q.group,
    currency: q.currency === "all" ? undefined : q.currency,
    account: list(q.extra?.account),
    client: list(q.extra?.client),
    project: list(q.extra?.project),
    emp: list(q.extra?.emp),
    q: q.extra?.q,
  };
}

function mapRow(r: SheetRowView): LedgerRow {
  const amounts = { debit: r.debit, credit: r.credit, baseDebit: r.baseDebit, baseCredit: r.baseCredit };
  return {
    id: r.id,
    entryId: r.entryId,
    lineId: r.id,
    lineNo: r.lineNo,
    date: r.date,
    month: r.date.slice(0, 7),
    entryNumber: r.entryNumber,
    accountId: r.accountId,
    accountCode: r.accountCode,
    account: `${r.accountCode} · ${r.accountName}`,
    group: r.group,
    description: r.description,
    client: r.partyName ?? "",
    project: r.projectCode ? `${r.projectCode} · ${r.projectName ?? ""}`.trim() : "",
    employee: r.employeeName ?? r.empId ?? "",
    // Numbers for the grid's own filter and sort only; every total is added up from `amounts`.
    debit: drawn(amounts.debit),
    credit: drawn(amounts.credit),
    baseDebit: drawn(amounts.baseDebit),
    baseCredit: drawn(amounts.baseCredit),
    amounts,
    currency: r.currency,
    exchangeRate: r.exchangeRate,
    status: r.status,
    source: r.source,
    editMode: r.editMode,
    lockedReason: r.lockedReason,
    correctsNumber: r.correctsNumber,
    reversedByNumber: r.reversedByNumber,
  };
}

/** A saved view from the server to the screen's shape. */
function mapView(v: SheetSavedView): SavedView {
  const d = v.definition;
  const f = d.filters;
  const extra = { account: f.account, client: f.client, project: f.project, emp: f.emp, q: f.q };
  const hasExtra = Object.values(extra).some((x) => (Array.isArray(x) ? x.length > 0 : !!x));
  return {
    id: v.id,
    name: v.name,
    shared: v.shared,
    mine: v.mine,
    createdBy: v.ownerEmpId ?? "system",
    builtIn: v.builtIn,
    filters: { status: f.status, range: f.range, group: f.group ?? "all", currency: f.currency ?? "all", ...(hasExtra ? { extra } : {}) },
    filterModel: d.filterModel ?? null,
    sort: d.sort,
    columns: d.columns,
    columnOrder: d.columnOrder,
    totals: d.totals,
  };
}

const COLUMN_IDS: readonly string[] = SHEET_COLUMN_IDS;

/** The screen's view to the server's strict definition: only keys it knows, widths inside 40 to 800, nothing empty. */
function toDefinition(d: SavedViewDefinition) {
  const f = d.filters;
  const filters: Record<string, unknown> = { status: f.status, range: f.range };
  if (f.group !== "all") filters.group = f.group;
  if (f.currency !== "all") filters.currency = f.currency;
  for (const key of ["account", "client", "project", "emp"] as const) if (f.extra?.[key]?.length) filters[key] = f.extra[key];
  if (f.extra?.q) filters.q = f.extra.q;

  const definition: Record<string, unknown> = { version: 1, filters };
  if (d.filterModel && Object.keys(d.filterModel).length) definition.filterModel = JSON.parse(JSON.stringify(d.filterModel));
  const sort = (d.sort ?? []).filter((s) => COLUMN_IDS.includes(s.colId)).slice(0, 3);
  if (sort.length) definition.sort = sort;
  const columns: Record<string, Record<string, unknown>> = {};
  for (const [id, state] of Object.entries(d.columns ?? {})) {
    if (!COLUMN_IDS.includes(id) || !state) continue;
    const c: Record<string, unknown> = {};
    if (typeof state.width === "number" && Number.isFinite(state.width)) c.width = Math.min(800, Math.max(40, Math.round(state.width)));
    if (state.pinned === "left" || state.pinned === "right") c.pinned = state.pinned;
    if (state.hidden) c.hidden = true;
    columns[id] = c;
  }
  if (Object.keys(columns).length) definition.columns = columns;
  const order = (d.columnOrder ?? []).filter((id, i, all) => COLUMN_IDS.includes(id) && all.indexOf(id) === i);
  if (order.length) definition.columnOrder = order;
  const totals = Object.fromEntries(Object.entries(d.totals ?? {}).filter(([id, fn]) => COLUMN_IDS.includes(id) && !!fn));
  if (Object.keys(totals).length) definition.totals = totals;
  return definition;
}

const moneyOf = (amount: string, currency: Currency) => ({ amount, currency });

function mapKpis(k: InsightKpisView): FinanceKpis {
  const currency = k.currency;
  return {
    asOf: k.asOf,
    currency,
    cash: moneyOf(k.cash, currency),
    cashDelta: k.cashDelta,
    revenue: moneyOf(k.revenue, currency),
    revenueDelta: k.revenueDelta,
    expenses: moneyOf(k.expenses, currency),
    expensesDelta: k.expensesDelta,
    profit: moneyOf(k.profit, currency),
    profitDelta: k.profitDelta,
    unpaidInvoices: moneyOf(k.unpaidInvoices, currency),
    unpaidCount: k.unpaidCount,
    overdueCount: k.overdueCount,
  };
}

/** The month series for a chart: the strings become numbers here and only here (drawing). `cash` is empty unless the cash answer is given. */
function mapSeries(re: InsightRevenueExpenseView, cash?: InsightCashView): MonthlySeries {
  return {
    currency: re.currency,
    months: re.months,
    labels: re.months.map(monthLabelShort),
    revenue: re.revenue.map(drawn),
    expenses: re.expenses.map(drawn),
    profit: re.profit.map(drawn),
    cash: cash ? cash.cash.map(drawn) : [],
  };
}

/** One multipart body with the file (and optional text fields): the server reads the file itself and never trusts rows from the browser. */
function fileForm(file: File, fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  // The text fields go first, so the server sees them before it starts reading the file.
  form.append("file", file, file.name);
  return form;
}

const messages = (errors: { message: string }[]) => errors.map((e) => e.message);

export const liveAnalysisApi: AnalysisApi = {
  /**
   * GET /ledger/rows?from&to&status&group&currency&page&pageSize, in pages of 2,000 until every row of the window is here. The server
   * answers 400 too_many_rows (with `total`) above 20,000 rows: the screen says "Narrow the dates". `totals` are the exact sums of the
   * whole window in PKR, taken from the first page.
   */
  rows: async (q) => {
    const filters = rowFilters(q);
    const first = await http.get<SheetRowsPage>("/ledger/rows", { ...filters, page: 1, pageSize: PAGE_SIZE });
    const items = [...first.items];
    for (let page = 2; items.length < first.total && page <= Math.ceil(first.total / PAGE_SIZE); page++) {
      const next = await http.get<SheetRowsPage>("/ledger/rows", { ...filters, page, pageSize: PAGE_SIZE });
      if (!next.items.length) break;
      items.push(...next.items);
    }
    // A line that moved between two pages while the loop ran must not appear twice (the grid needs unique row ids).
    const unique = [...new Map(items.map((r) => [r.id, r])).values()];
    return {
      rows: unique.map(mapRow),
      total: first.total,
      totals: { lines: first.totals.lines, debit: first.totals.debit, credit: first.totals.credit, byCurrency: first.totals.byCurrency },
      includesUnposted: first.includesUnposted,
    };
  },

  /** GET /sheet/views (the built-in views first, then mine, then the ones others shared) */
  views: async () => (await http.get<SheetSavedView[]>("/sheet/views")).map(mapView),

  /** POST /sheet/views { name, shared, definition } (409 view_name_taken, 409 view_limit) */
  saveView: async (v) => mapView(await http.post<SheetSavedView>("/sheet/views", { name: v.name.trim(), shared: v.shared, definition: toDefinition(v) })),

  /** PATCH /sheet/views/:id { name?, shared?, definition? } (the owner only: 403 not_owner, 409 built_in) */
  updateView: async (id, patch) =>
    mapView(
      await http.patch<SheetSavedView>(`/sheet/views/${encodeURIComponent(id)}`, {
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.shared !== undefined ? { shared: patch.shared } : {}),
        ...(patch.definition ? { definition: toDefinition(patch.definition) } : {}),
      }),
    ),

  /** DELETE /sheet/views/:id (the owner only, 204) */
  deleteView: async (id) => {
    await http.delete(`/sheet/views/${encodeURIComponent(id)}`);
  },

  /** POST /sheet/import (multipart, field `file`): the preview saves nothing. A broken file answers 400 with `errors` (see `fileErrors`). */
  importPreview: async (file) => {
    const v = await http.upload<SheetImportPreviewView>("/sheet/import", fileForm(file));
    return {
      fileName: v.fileName,
      rowCount: v.rowCount,
      entryCount: v.entryCount,
      goodEntryCount: v.goodEntryCount,
      goodRowCount: v.goodRowCount,
      errorRowCount: v.errorRowCount,
      rows: v.rows.map((r) => ({
        row: r.row,
        ref: r.ref,
        date: r.date,
        accountCode: r.accountCode,
        accountName: r.accountName ?? undefined,
        description: r.description,
        debit: r.debit,
        credit: r.credit,
        project: r.project || undefined,
        errors: messages(r.errors),
        ready: r.ready,
      })),
      entries: v.entries,
    };
  },

  /** POST /sheet/import/commit (multipart: the SAME file again, and `submit`): the server reads and checks it again, then saves each good entry as a draft */
  importCommit: async (file, submit) => {
    const v = await http.upload<SheetImportCommitView>("/sheet/import/commit", fileForm(file, { submit: submit ? "true" : "false" }));
    return { created: v.created, skipped: v.skipped.map((s) => ({ ref: s.ref, errors: messages(s.errors) })), submitted: v.submitted };
  },

  /**
   * PATCH /journal-entries/:id/lines/:lineId { description | debit | credit } (a draft, the maker only). The value is in the entry
   * currency. Module 9's update re-creates the lines, so the answer carries the NEW line ids: the grid takes them from here.
   */
  updateDraftLine: async (entryId, lineId, field, value) => {
    const e = await http.patch<EntryView>(`/journal-entries/${entryId}/lines/${lineId}`, { [field]: value });
    return {
      entryId: e.id,
      lines: e.lines.map((l) => ({
        lineId: l.id,
        lineNo: l.lineNo,
        description: l.description || e.description,
        amounts: { debit: l.debit, credit: l.credit, baseDebit: l.baseDebit, baseCredit: l.baseCredit },
      })),
    };
  },

  /**
   * The graphs: GET /insights/revenue-expense, /cash, /expense-breakdown, /ar-aging, /profit-by-project and /kpis in parallel (the profit
   * graph is the profit array of the first). Nothing here repeats on a timer: these are finance screens with a 10-minute idle limit.
   */
  insights: async (p: InsightsParams) => {
    const range = { from: p.from, to: p.to, currency: p.currency };
    const [re, cash, ex, ag, pb, kpis] = await Promise.all([
      http.get<InsightRevenueExpenseView>("/insights/revenue-expense", range),
      http.get<InsightCashView>("/insights/cash", range),
      http.get<InsightExpenseBreakdownView>("/insights/expense-breakdown", { ...range, top: 6 }),
      http.get<InsightArAgingView>("/insights/ar-aging", range),
      http.get<InsightProfitByView>("/insights/profit-by-project", { ...range, by: p.by }),
      http.get<InsightKpisView>("/insights/kpis", { currency: p.currency }),
    ]);
    const untagged = pb.untagged;
    const hasUntagged = untagged.revenue !== "0.00" || untagged.costs !== "0.00";
    return {
      kpis: mapKpis(kpis),
      series: mapSeries(re, cash),
      expenseBreakdown: ex.slices.map((s) => ({ key: s.key, name: s.name, value: drawn(s.amount) })),
      aging: ag.buckets.map((b) => ({ key: b.key, label: b.label, value: drawn(b.amount), count: b.count })),
      agingAsOf: ag.asOf,
      projects: pb.rows.map((r) => ({ key: r.key, name: r.label, revenue: drawn(r.revenue), costs: drawn(r.costs), profit: drawn(r.profit) })),
      by: pb.by,
      untagged: hasUntagged ? { revenue: drawn(untagged.revenue), costs: drawn(untagged.costs), profit: drawn(untagged.profit) } : null,
      rate: re.rate,
      rateDate: re.rateDate,
    };
  },

  /**
   * GET /insights/drill?kind&key&from&to&currency: the ledger lines (or invoices) behind a bar or a slice. The lines carry PKR amounts, so
   * they add up to the PKR total exactly; `total.display` is that total at the rate when the screen shows USD.
   */
  drill: async (kind, key, p) => {
    const v = await http.get<InsightDrillView>("/insights/drill", { kind, key, from: p.from, to: p.to, currency: p.currency, top: 6 });
    const lines =
      v.kind === "aging-bucket"
        ? v.items.map((i) => ({
            key: i.invoiceId,
            entryId: i.entryId ?? undefined,
            number: i.number,
            date: i.issueDate,
            label: i.partyName,
            description: `${i.ageDays} days old, due ${i.dueDate}`,
            amount: i.open,
          }))
        : v.items.map((i) => ({
            key: i.lineId,
            entryId: i.entryId,
            number: i.entryNumber,
            date: i.date,
            label: `${i.accountCode} · ${i.accountName}${i.partyName ? ` · ${i.partyName}` : ""}`,
            description: i.description,
            amount: i.amount,
          }));
    return { lines, count: v.count, truncated: v.truncated, total: v.total, currency: v.currency, rate: v.rate, rateDate: v.rateDate };
  },

  /** GET /insights/kpis?currency (Home dashboard: this month so far and today) */
  kpis: async (currency = "PKR") => mapKpis(await http.get<InsightKpisView>("/insights/kpis", { currency })),

  /** GET /insights/revenue-expense?from=<first day 5 months ago>&to=<today>&currency=PKR (Home dashboard: the last 6 months) */
  revenueExpense: async () => {
    const today = todayInPakistan();
    return mapSeries(await http.get<InsightRevenueExpenseView>("/insights/revenue-expense", { from: firstOfMonthsAgo(today, 5), to: today, currency: "PKR" }));
  },

  /**
   * GET /ledger/rows/export?...the toolbar filters: the SERVER builds the CSV after it has checked the permissions (Owner and Director),
   * the level and the confirm-again, and writes the watermark line into it (class CONFIDENTIAL). Filters typed inside the grid are not
   * applied. PKR; the file is never in USD from this screen. The file name is computed by the server's rule (export-name.ts) because the
   * browser cannot read it; the watermark line shown to the person is read back out of the file the server sent, never built here.
   */
  exportFile: async (q) => {
    const blob = await http.blob("/ledger/rows/export", rowFilters(q));
    // Blob.text() drops a leading byte-order mark; watermarkFromCsv drops one too if it is still there.
    return { blob, fileName: sheetFileName(q.from, q.to), watermark: watermarkFromCsv(await blob.slice(0, 2048).text()) };
  },

  /** GET /settings/finance (`financeYearStartMonth`; readable with finance.view, which everyone who sees the spreadsheet holds) */
  financeYearStartMonth: async () => (await http.get<FinanceSettingsView>("/settings/finance")).financeYearStartMonth,
};
