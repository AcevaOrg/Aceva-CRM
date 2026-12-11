/**
 * Module 11 service functions: spreadsheet rows, saved views, import, insights graphs.
 * Everything is read from the ledger; nothing here changes a posted number (plan §15).
 *
 * Demo mode (this file) works on the in-browser store. Live mode (NEXT_PUBLIC_LIVE_MODULES contains m11, together with m1, m2 and m9)
 * uses `live-api.ts` against the real endpoints named in each JSDoc there. Both implement `AnalysisApi` (types.ts).
 */
import { flatten, inBooks, lineBase, m2, monthKeyOf, num } from "@/features/ledger/logic";
import { accountsTable, bookLines, entriesTable, isLocked, partiesTable, projectsList, saveEntry } from "@/features/ledger/store";
import type { JournalEntry } from "@/features/ledger/types";
import { dayEnd, dayStart, projectProfit } from "@/features/statements/logic";
import { buildContext, rateAt } from "@/features/statements/api";
import { isLive } from "@/lib/api/http";
import { ApiError, mock, notFound } from "@/lib/api/mock";
import type { Permission } from "@/lib/auth/permissions";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { employeeName } from "@/lib/directory";
import { uid } from "@/lib/utils";
import { table } from "@/mocks/db";
import type { Currency } from "@/types";
import { liveAnalysisApi } from "./live-api";
import { liveFinanceKpis, liveRevenueExpense } from "./live-finance";
import { INSIGHT_AGING_BUCKETS, agingBucketOf, kpiDelta, monthLabelShort, parseImport } from "./logic";
import { sumMoney } from "./money-math";
import type {
  AnalysisApi, DrillData, DrillKind, DrillLine, EditMode, FinanceKpis, ImportCommit, ImportPreview, InsightsData, LedgerRow, MonthlySeries,
  RowStatus, SavedView, SheetData, SheetQuery, SheetTotals,
} from "./types";

function guard(p: Permission) {
  const v = getViewer();
  if (!v.can(p)) notFound("Page");
  return v;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The calendar day of a stored time (the demo's dates are local times). */
const dayOf = (iso: string | number) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const FY: SavedView["filters"]["range"] = { preset: "this_finance_year" };

/** The five built-in views, with the same ids and names as the server's (`BUILT_IN_VIEWS`). */
const builtIn = (key: string, name: string, v: Pick<SavedView, "filters" | "sort" | "totals">): SavedView => ({
  id: `builtin:${key}`,
  name,
  ...v,
  shared: false,
  mine: false,
  createdBy: "system",
  builtIn: true,
});

const viewsTable = () =>
  table<SavedView>("analysis.views.v2", () => [
    builtIn("all-in-books", "All lines in the books", { filters: { status: "in_books", range: FY, group: "all", currency: "all" }, sort: [{ colId: "date", sort: "desc" }], totals: { baseDebit: "sum", baseCredit: "sum" } }),
    builtIn("month-expenses-by-project", "This month's expenses by project", {
      filters: { status: "in_books", range: { preset: "this_month" }, group: "expense", currency: "all" },
      sort: [{ colId: "project", sort: "asc" }],
      totals: { baseDebit: "sum" },
    }),
    builtIn("waiting-approval", "Waiting for approval", { filters: { status: "pending_approval", range: FY, group: "all", currency: "all" }, sort: [{ colId: "date", sort: "desc" }], totals: { baseDebit: "sum", baseCredit: "sum" } }),
    builtIn("usd-lines", "USD lines", { filters: { status: "in_books", range: FY, group: "all", currency: "USD" }, sort: [{ colId: "date", sort: "desc" }], totals: { debit: "sum", credit: "sum" } }),
    builtIn("revenue-by-client", "Revenue by client", { filters: { status: "in_books", range: FY, group: "income", currency: "all" }, sort: [{ colId: "client", sort: "asc" }], totals: { baseCredit: "sum" } }),
  ]);

/** What an edit gesture on a row does: the same table as the server's `rowEditMode`. */
function editModeOf(e: JournalEntry, viewer: Viewer, byOriginal: Map<string, JournalEntry>): { mode: EditMode; reason: string | null } {
  const me = viewer.employee.empId;
  const canPrepare = viewer.can("finance.entry_create");
  const lockedMode = (reason: string) => ({ mode: "locked" as const, reason });
  if (e.rejected) return lockedMode("Rejected. Make a new entry");
  if (e.status === "draft") {
    if (e.source !== "manual") return lockedMode(e.source === "reversal" ? "A reversal cannot be edited here" : `Made by the system (${e.source})`);
    if (e.createdBy !== me) return lockedMode(`Only ${e.createdBy} can edit this draft`);
    if (!canPrepare) return lockedMode("Only the finance person who prepares entries can edit a draft");
    if (isLocked(e.date)) return lockedMode(`${monthKeyOf(e.date)} is closed. Ask the Director to reopen it`);
    return { mode: "draft", reason: null };
  }
  if (e.status === "pending_approval") return lockedMode("Waiting for approval. The approver can reject it so it can be fixed");
  if (e.status === "reversed") return lockedMode(`Reversed by ${[...byOriginal.values()].find((x) => x.reversalOf === e.id)?.number ?? "its reversal"}`);
  if (e.source !== "manual") return lockedMode(e.source === "reversal" ? "A reversal cannot be corrected. Make a new entry" : `Made from a ${e.source.replace("_", " ")} entry. Correct it there`);
  const live = byOriginal.get(e.id);
  if (live) return lockedMode(`Already being corrected by ${live.number}`);
  if (!canPrepare) return lockedMode("Posted: read-only. The finance person makes corrections");
  return { mode: "correction", reason: null };
}

function rowsAll(viewer: Viewer): LedgerRow[] {
  const accounts = new Map(accountsTable().map((a) => [a.id, a]));
  const parties = new Map(partiesTable().map((p) => [p.id, p.name]));
  const projects = new Map(projectsList().map((p) => [p.id, p.name]));
  // The live reversal of an entry, by the entry it reverses (a rejected reversal does not count).
  const reversals = new Map<string, JournalEntry>();
  for (const e of entriesTable()) if (e.reversalOf && !e.rejected) reversals.set(e.reversalOf, e);
  const out: LedgerRow[] = [];
  for (const e of entriesTable()) {
    const mode = editModeOf(e, viewer, reversals);
    const status: RowStatus = e.rejected ? "rejected" : e.status;
    e.lines.forEach((l, i) => {
      const a = accounts.get(l.accountId);
      const b = lineBase(l, e);
      const amounts = { debit: m2(num(l.debit)), credit: m2(num(l.credit)), baseDebit: m2(b.dr), baseCredit: m2(b.cr) };
      out.push({
        id: l.id,
        entryId: e.id,
        lineId: l.id,
        lineNo: i + 1,
        date: e.date,
        month: monthKeyOf(e.date),
        entryNumber: e.number,
        accountId: l.accountId,
        accountCode: a?.code ?? "",
        account: a ? `${a.code} · ${a.name}` : l.accountId,
        group: a?.group ?? "asset",
        description: l.description || e.description,
        client: l.partyId ? (parties.get(l.partyId) ?? "") : "",
        project: e.projectId ? (projects.get(e.projectId) ?? e.projectId) : "",
        employee: l.empId ? employeeName(l.empId) : "",
        debit: num(amounts.debit),
        credit: num(amounts.credit),
        baseDebit: num(amounts.baseDebit),
        baseCredit: num(amounts.baseCredit),
        amounts,
        currency: e.currency,
        exchangeRate: num(e.exchangeRate).toFixed(6),
        status,
        source: e.source,
        editMode: mode.mode,
        lockedReason: mode.reason,
        correctsNumber: null,
        reversedByNumber: e.status === "reversed" ? (reversals.get(e.id)?.number ?? null) : null,
      });
    });
  }
  return out.sort((x, y) => y.date.localeCompare(x.date) || y.entryNumber.localeCompare(x.entryNumber) || x.lineNo - y.lineNo);
}

function statusMatches(r: LedgerRow, status: SheetQuery["status"]) {
  switch (status) {
    case "all":
      return true;
    case "in_books":
      return r.status === "posted" || r.status === "reversed";
    default:
      return r.status === status;
  }
}

function totalsOf(rows: LedgerRow[]): SheetTotals {
  const byCurrency: SheetTotals["byCurrency"] = [];
  for (const currency of ["PKR", "USD"] as const) {
    const part = rows.filter((r) => r.currency === currency);
    if (part.length) byCurrency.push({ currency, debit: sumMoney(part.map((r) => r.amounts.debit)), credit: sumMoney(part.map((r) => r.amounts.credit)) });
  }
  return { lines: rows.length, debit: sumMoney(rows.map((r) => r.amounts.baseDebit)), credit: sumMoney(rows.map((r) => r.amounts.baseCredit)), byCurrency };
}

/* ---------------- Insights ---------------- */

function plSplit(lines: ReturnType<typeof bookLines>, from: number, to: number) {
  const accounts = new Map(accountsTable().map((a) => [a.id, a]));
  let revenue = 0;
  let expenses = 0;
  let other = 0;
  for (const l of lines) {
    if (l.time < from || l.time > to) continue;
    const a = accounts.get(l.accountId);
    if (!a) continue;
    if (a.group === "income") {
      if (a.kind === "revenue") revenue += l.cr - l.dr;
      else other += l.cr - l.dr;
    } else if (a.group === "expense") expenses += l.dr - l.cr;
  }
  return { revenue, expenses, profit: revenue + other - expenses };
}

function cashAt(lines: ReturnType<typeof bookLines>, t: number) {
  const cash = new Set(accountsTable().filter((a) => a.kind === "cash").map((a) => a.id));
  return lines.filter((l) => cash.has(l.accountId) && l.time <= t).reduce((s, l) => s + l.dr - l.cr, 0);
}

const DAY = 86_400_000;

/** Unpaid invoices aged by days since the ISSUE date (M9's rule), as at `asOf` (ms). */
function agingByIssue(asOf: number) {
  return buildContext()
    .receivables.filter((r) => new Date(r.date).getTime() <= asOf && r.status !== "paid")
    .map((r) => {
      const outstanding = Number(r.total.amount) - Number(r.paid.amount);
      const pkr = r.total.currency === "USD" ? outstanding * rateAt(asOf) : outstanding;
      const ageDays = Math.floor((asOf - new Date(r.date).getTime()) / DAY);
      return { doc: r, pkr, ageDays, overdue: new Date(r.dueDate).getTime() < asOf, bucket: agingBucketOf(ageDays) };
    });
}

export function computeKpis(currency: Currency = "PKR"): FinanceKpis {
  const lines = bookLines();
  const now = new Date();
  const div = currency === "USD" ? rateAt(now.getTime()) : 1;
  const mStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const lastStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  const lastSameDay = new Date(now.getFullYear(), now.getMonth() - 1, Math.min(now.getDate(), new Date(now.getFullYear(), now.getMonth(), 0).getDate()), 23, 59, 59).getTime();
  const cur = plSplit(lines, mStart, now.getTime());
  const prev = plSplit(lines, lastStart, lastSameDay);
  const cashNow = cashAt(lines, now.getTime());
  const cashPrev = cashAt(lines, mStart - 1);
  const open = agingByIssue(now.getTime());
  const unpaid = open.reduce((s, d) => s + d.pkr, 0);
  const money = (n: number) => ({ amount: m2(n / div), currency });
  return {
    asOf: dayOf(now.getTime()),
    currency,
    cash: money(cashNow),
    cashDelta: kpiDelta(cashNow, cashPrev),
    revenue: money(cur.revenue),
    revenueDelta: kpiDelta(cur.revenue, prev.revenue),
    expenses: money(cur.expenses),
    expensesDelta: kpiDelta(cur.expenses, prev.expenses),
    profit: money(cur.profit),
    profitDelta: kpiDelta(cur.profit, prev.profit),
    unpaidInvoices: money(unpaid),
    unpaidCount: open.length,
    overdueCount: open.filter((d) => d.overdue).length,
  };
}

export function computeSeries(from: number, to: number, currency: Currency = "PKR"): MonthlySeries {
  const lines = bookLines();
  const div = currency === "USD" ? rateAt(to) : 1;
  const s: MonthlySeries = { currency, months: [], labels: [], revenue: [], expenses: [], profit: [], cash: [] };
  const start = new Date(from);
  for (let d = new Date(start.getFullYear(), start.getMonth(), 1); d.getTime() <= to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const mFrom = d.getTime();
    const mTo = Math.min(new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999).getTime(), to);
    const pl = plSplit(lines, mFrom, mTo);
    const key = monthKeyOf(d);
    s.months.push(key);
    s.labels.push(monthLabelShort(key));
    s.revenue.push(Math.round(pl.revenue / div));
    s.expenses.push(Math.round(pl.expenses / div));
    s.profit.push(Math.round(pl.profit / div));
    s.cash.push(Math.round(cashAt(lines, mTo) / div));
  }
  return s;
}

/** Profit by client: the party of each revenue or expense line (a line with no client is "untagged"). */
function clientProfit(from: number, to: number) {
  const accounts = new Map(accountsTable().map((a) => [a.id, a]));
  const rows = new Map<string, { revenue: number; costs: number }>();
  for (const l of bookLines()) {
    if (l.time < from || l.time > to) continue;
    const a = accounts.get(l.accountId);
    if (!a || (a.group !== "income" && a.group !== "expense")) continue;
    const key = l.partyId ?? "_none";
    const r = rows.get(key) ?? { revenue: 0, costs: 0 };
    if (a.group === "income") r.revenue += l.cr - l.dr;
    else r.costs += l.dr - l.cr;
    rows.set(key, r);
  }
  const parties = new Map(partiesTable().map((p) => [p.id, p.name]));
  return [...rows].map(([id, r]) => ({ id, name: id === "_none" ? "No client" : (parties.get(id) ?? id), revenue: r.revenue, costs: r.costs, profit: r.revenue - r.costs }));
}

export const mockAnalysisApi: AnalysisApi = {
  /** GET /ledger/rows (the demo filters the same way: status, period, account group, entry currency) */
  rows: (q) =>
    mock<SheetData>(
      () => {
        const viewer = guard("sheet.view");
        const rows = rowsAll(viewer).filter(
          (r) =>
            statusMatches(r, q.status) &&
            dayOf(r.date) >= q.from &&
            dayOf(r.date) <= q.to &&
            (q.group === "all" || r.group === q.group) &&
            (q.currency === "all" || r.currency === q.currency),
        );
        return { rows, total: rows.length, totals: totalsOf(rows), includesUnposted: rows.some((r) => r.status !== "posted" && r.status !== "reversed") };
      },
      { delay: 250 },
    ),

  /** GET /sheet/views */
  views: () =>
    mock(() => {
      const me = guard("sheet.view").employee.empId;
      return viewsTable()
        .filter((v) => v.builtIn || v.createdBy === me || v.shared)
        .map((v) => ({ ...v, mine: !v.builtIn && v.createdBy === me }));
    }, { delay: 80 }),

  /** POST /sheet/views */
  saveView: (view) =>
    mock(() => {
      const me = guard("sheet.view").employee.empId;
      const taken = viewsTable().some((v) => v.name.toLowerCase() === view.name.trim().toLowerCase() && (v.builtIn || v.createdBy === me));
      if (taken) throw new ApiError("view_name_taken", `You already have a view named "${view.name.trim()}"`, 409);
      const v: SavedView = { ...view, name: view.name.trim(), id: uid("view"), createdBy: me, mine: true };
      viewsTable().push(v);
      return v;
    }),

  /** PATCH /sheet/views/:id (the owner only) */
  updateView: (id, patch) =>
    mock(() => {
      const me = guard("sheet.view").employee.empId;
      const v = viewsTable().find((x) => x.id === id);
      if (!v) notFound("View");
      if (v.builtIn) throw new ApiError("built_in", "A built-in view cannot be changed. Save a copy with your own name", 409);
      if (v.createdBy !== me) throw new ApiError("not_owner", "Only the person who saved this view can change it. Save a copy instead", 403);
      if (patch.name !== undefined) v.name = patch.name.trim();
      if (patch.shared !== undefined) v.shared = patch.shared;
      if (patch.definition) Object.assign(v, patch.definition);
      return { ...v, mine: true };
    }),

  /** DELETE /sheet/views/:id (the owner only) */
  deleteView: (id) =>
    mock(() => {
      const me = guard("sheet.view").employee.empId;
      const list = viewsTable();
      const i = list.findIndex((v) => v.id === id && v.createdBy === me && !v.builtIn);
      if (i >= 0) list.splice(i, 1);
    }),

  /** POST /sheet/import (preview, nothing saved). The demo reads the file in the browser; the server reads it itself. */
  importPreview: async (file) => {
    const text = await file.text();
    return mock<ImportPreview>(() => {
      guard("sheet.import");
      const rows = parseImport(text, accountsTable(), isLocked);
      const refs = [...new Set(rows.map((r) => r.ref))];
      const entries = refs.map((ref) => {
        const part = rows.filter((r) => r.ref === ref);
        return { ref, rows: part.map((r) => r.row), total: part.every((r) => !r.errors.length) ? sumMoney(part.map((r) => r.debit || "0.00")) : "", ready: part.every((r) => r.ready) };
      });
      return {
        fileName: file.name,
        rowCount: rows.length,
        entryCount: entries.length,
        goodEntryCount: entries.filter((e) => e.ready).length,
        goodRowCount: rows.filter((r) => r.ready).length,
        errorRowCount: rows.filter((r) => !r.ready).length,
        rows,
        entries,
      };
    }, { delay: 300 });
  },

  /** POST /sheet/import/commit → good entries saved as drafts for approval (and submitted with `submit`) */
  importCommit: async (file, submit) => {
    const text = await file.text();
    return mock<ImportCommit>(() => {
      const me = guard("sheet.import").employee.empId;
      const rows = parseImport(text, accountsTable(), isLocked).filter((r) => r.ready);
      if (!rows.length) throw new ApiError("nothing_to_save", "There are no good rows to save.", 409);
      const accounts = accountsTable();
      const created: ImportCommit["created"] = [];
      const skipped: ImportCommit["skipped"] = [];
      for (const ref of new Set(rows.map((r) => r.ref))) {
        const g = rows.filter((r) => r.ref === ref);
        try {
          const e = saveEntry(
            {
              date: new Date(g[0].date).toISOString(),
              description: g[0].description || `Imported entry ${ref}`,
              currency: "PKR",
              exchangeRate: "1",
              projectId: g.find((r) => r.project)?.project,
              lines: g.map((r) => ({ accountId: accounts.find((a) => a.code === r.accountCode)!.id, description: r.description, debit: r.debit || "0.00", credit: r.credit || "0.00" })),
              submit,
            },
            me,
          );
          created.push({ ref, id: e.id, number: e.number });
        } catch (err) {
          skipped.push({ ref, errors: [err instanceof Error ? err.message : "Couldn't save this entry."] });
        }
      }
      if (!created.length) throw new ApiError("nothing_to_save", skipped[0]?.errors[0] ?? "Nothing was saved.", 409);
      return { created, skipped, submitted: submit };
    });
  },

  /** PATCH /journal-entries/:id/lines/:lineId (drafts only). The value is in the entry currency. */
  updateDraftLine: (entryId, lineId, field, value) =>
    mock(() => {
      guard("finance.entry_create");
      const e = entriesTable().find((x) => x.id === entryId);
      if (!e) notFound("Entry");
      if (e.status !== "draft") throw new ApiError("invalid_transition", "Only drafts can be edited here.", 409);
      const l = e.lines.find((x) => x.id === lineId);
      if (!l) notFound("Line");
      if (field === "description") l.description = value;
      else if (num(l[field === "debit" ? "credit" : "debit"]) > 0) throw new ApiError("wrong_side", `This line has a ${field === "debit" ? "credit" : "debit"}. Edit that one.`, 400);
      else {
        l[field] = value;
        delete l.baseDebit;
        delete l.baseCredit;
      }
      e.history.push({ at: new Date().toISOString(), by: getViewer().employee.empId, action: "edited", note: `Changed ${field} in the spreadsheet` });
      return {
        entryId: e.id,
        lines: e.lines.map((x, i) => {
          const b = lineBase(x, e);
          return { lineId: x.id, lineNo: i + 1, description: x.description || e.description, amounts: { debit: m2(num(x.debit)), credit: m2(num(x.credit)), baseDebit: m2(b.dr), baseCredit: m2(b.cr) } };
        }),
      };
    }),

  /** The graphs: GET /insights/revenue-expense, /cash, /expense-breakdown, /ar-aging, /profit-by-project and /kpis (the demo reads them in one go). */
  insights: (p) =>
    mock<InsightsData>(() => {
      guard("insights.view");
      const from = dayStart(p.from);
      const to = dayEnd(p.to);
      const div = p.currency === "USD" ? rateAt(to) : 1;
      const lines = bookLines();
      const accounts = accountsTable();
      const exp = new Map<string, number>();
      for (const l of lines) {
        if (l.time < from || l.time > to) continue;
        const a = accounts.find((x) => x.id === l.accountId);
        if (a?.group === "expense") exp.set(a.id, (exp.get(a.id) ?? 0) + l.dr - l.cr);
      }
      const sorted = [...exp].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
      const top = sorted.slice(0, 6).map(([id, v]) => ({ key: id, name: accounts.find((a) => a.id === id)!.name, value: Math.round(v / div) }));
      const rest = sorted.slice(6).reduce((s, [, v]) => s + v, 0);
      if (rest > 0) top.push({ key: "other", name: "Everything else", value: Math.round(rest / div) });
      const asOf = Math.min(to, Date.now());
      const open = agingByIssue(asOf);
      const grouped = (p.by === "client" ? clientProfit(from, to) : projectProfit({ lines, accounts, projects: projectsList() }, from, to)).sort((a, b) => b.profit - a.profit);
      const shape = (r: { revenue: number; costs: number; profit: number }) => ({ revenue: Math.round(r.revenue / div), costs: Math.round(r.costs / div), profit: Math.round(r.profit / div) });
      const none = grouped.find((r) => r.id === "_none");
      return {
        kpis: computeKpis(p.currency),
        series: computeSeries(from, to, p.currency),
        expenseBreakdown: top,
        aging: INSIGHT_AGING_BUCKETS.map((b) => {
          const docs = open.filter((d) => d.bucket === b.key);
          return { key: b.key, label: b.label, value: Math.round(docs.reduce((s, d) => s + d.pkr, 0) / div), count: docs.length };
        }),
        agingAsOf: dayOf(asOf),
        projects: grouped.filter((r) => r.id !== "_none").map((r) => ({ key: r.id, name: r.name, ...shape(r) })),
        by: p.by,
        untagged: none ? shape(none) : null,
        rate: p.currency === "USD" ? rateAt(to).toFixed(6) : "1.000000",
        rateDate: p.currency === "USD" ? dayOf(to) : null,
      };
    }, { delay: 300 }),

  /** GET /insights/drill?kind&key&from&to&currency (the entries behind a bar or slice; amounts in PKR) */
  drill: (kind: DrillKind, key, p) =>
    mock<DrillData>(() => {
      guard("insights.view");
      const rate = p.currency === "USD" ? rateAt(dayEnd(p.to)) : 1;
      const accounts = new Map(accountsTable().map((a) => [a.id, a]));
      const from = dayStart(p.from);
      const to = dayEnd(p.to);
      let items: DrillLine[];
      if (kind === "aging-bucket") {
        const parties = partiesTable();
        items = agingByIssue(Math.min(to, Date.now()))
          .filter((d) => d.bucket === key)
          .map((d) => ({
            key: d.doc.id,
            entryId: d.doc.entryId,
            number: d.doc.number,
            date: d.doc.date,
            label: parties.find((x) => x.id === d.doc.clientId)?.name ?? "",
            description: `${d.ageDays} days old, due ${dayOf(d.doc.dueDate)}`,
            amount: m2(d.pkr),
          }));
      } else {
        const lines = flatten(entriesTable().filter(inBooks)).filter((l) => {
          const a = accounts.get(l.accountId);
          if (!a) return false;
          const inMonth = monthKeyOf(l.date) === key;
          const inRange = l.time >= from && l.time <= to;
          switch (kind) {
            case "revenue-month":
              return inMonth && a.group === "income" && a.kind === "revenue";
            case "expense-month":
              return inMonth && a.group === "expense";
            case "profit-month":
              return inMonth && (a.group === "income" || a.group === "expense");
            case "cash-month":
              return inMonth && a.kind === "cash";
            case "expense-account":
              return inRange && (key === "other" ? a.group === "expense" : l.accountId === key);
            case "project":
              return inRange && (key === "none" ? !l.projectId : l.projectId === key) && (a.group === "income" || a.group === "expense");
            case "client":
              return inRange && (key === "none" ? !l.partyId : l.partyId === key) && (a.group === "income" || a.group === "expense");
          }
          return false;
        });
        items = lines
          .sort((x, y) => y.time - x.time)
          .map((l) => {
            const a = accounts.get(l.accountId)!;
            const natural = a.group === "income" || a.group === "liability" || a.group === "equity" ? l.cr - l.dr : l.dr - l.cr;
            const profitEffect = (kind === "project" || kind === "client") && a.group === "expense" ? -natural : natural;
            return { key: l.key, entryId: l.entryId, number: l.entryNumber, date: l.date, label: `${a.code} · ${a.name}`, description: l.description, amount: m2(profitEffect) };
          });
      }
      const pkr = sumMoney(items.map((i) => i.amount));
      return {
        lines: items,
        count: items.length,
        truncated: false,
        total: { pkr, display: p.currency === "USD" ? m2(Number(pkr) / rate) : pkr },
        currency: p.currency,
        rate: rate.toFixed(6),
        rateDate: p.currency === "USD" ? dayOf(to) : null,
      };
    }),

  /** GET /insights/kpis (Home dashboard) */
  /** Live ledger (m9): from the server's trial balance and receivables aging (PKR); the demo books otherwise. */
  kpis: (currency: Currency = "PKR") => (isLive("m9") ? liveFinanceKpis() : mock(() => (guard("insights.view"), computeKpis(currency)), { delay: 150 })),

  /** GET /insights/revenue-expense (Home dashboard): last 6 months */
  revenueExpense: () =>
    isLive("m9") ? liveRevenueExpense() : mock(() => {
      guard("insights.view");
      const now = new Date();
      return computeSeries(new Date(now.getFullYear(), now.getMonth() - 5, 1).getTime(), now.getTime(), "PKR");
    }, { delay: 150 }),

  /** GET /ledger/rows/export: the SERVER builds the file, so the demo has none (nothing is faked; the screen keeps its local CSV). */
  exportFile: () =>
    mock((): never => {
      throw new ApiError("not_available", "The spreadsheet file is built by the server. Switch the spreadsheet module live (m11) to export.", 400);
    }),

  /** GET /settings/finance (`financeYearStartMonth`); the demo keeps July */
  financeYearStartMonth: () => mock(() => 7, { delay: 0 }),
};

/** The demo (in-browser data) or the real API (NEXT_PUBLIC_LIVE_MODULES contains m11). */
export const analysisApi: AnalysisApi = isLive("m11") ? liveAnalysisApi : mockAnalysisApi;
