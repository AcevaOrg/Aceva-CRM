/**
 * Module 10 against the REAL API (NEXT_PUBLIC_LIVE_MODULES contains m10, together with m1, m2 and m9: the account ids and the
 * general-ledger links are real UUIDs). Same function names and result shapes as the mock in api.ts, so the screens keep working.
 * The server decides everything (figures, checks, the status draft / snapshot / final, who may mark final, who may export); these
 * functions only translate between the API and the shapes the screens use. Money stays a decimal string from the server, in PKR
 * unless the person switched the display to USD (then the server converts at one saved rate and says which).
 */
import type { FinancialStatementView, FinanceSettingsView, FinancialStatementSnapshotListView } from "@aceva/contracts";
import { liveLedgerApi } from "@/features/ledger/live-api";
import { http } from "@/lib/api/http";
import { statementFileName, watermarkFromCsv } from "./export-name";
import { STATEMENT_META, type Statement, type StatementParams, type StatementsApi } from "./types";

/** The path of a statement (`/statements/:type`) or of a report (`/reports/:type`). */
const basePath = (p: StatementParams) => `/${STATEMENT_META[p.type].isStatement ? "statements" : "reports"}/${p.type}`;

/**
 * The query string shared by the read and the export: the range, the display currency (PKR by default), compare (statements only: a
 * report has no compare column), the saved version (statements only), the account (general ledger) and the grouping (profit report).
 */
function query(p: StatementParams) {
  const statement = STATEMENT_META[p.type].isStatement;
  return {
    from: p.from,
    to: p.to,
    currency: p.currency,
    compare: statement && p.compare ? "true" : undefined,
    version: statement ? p.version : undefined,
    accountId: p.type === "general-ledger" ? p.accountId : undefined,
    by: p.type === "profit-by-project" ? p.by : undefined,
  };
}

/** The server's view plus what the screen adds: the title and description, and the link of each general-ledger row to its entry. */
function mapView(v: FinancialStatementView): Statement {
  const meta = STATEMENT_META[v.type];
  return {
    type: v.type,
    title: meta.title,
    description: meta.description,
    from: v.from,
    to: v.to,
    currency: v.currency,
    rate: v.rate,
    rateDate: v.rateDate,
    compare: v.compare,
    sections: v.sections,
    table: v.table && {
      columns: v.table.columns,
      rows: v.table.rows.map((r) => ({
        id: r.id,
        cells: r.cells,
        accountId: r.accountId,
        href: r.entryId ? `/finance/ledger/${r.entryId}` : undefined,
        tone: r.tone,
        isTotal: r.isTotal,
      })),
    },
    checks: v.checks,
    warnings: v.warnings,
    status: v.status,
    snapshotAt: v.snapshotAt,
    snapshotVersion: v.snapshotVersion,
    superseded: v.superseded,
    finalBy: v.finalBy,
    finalAt: v.finalAt,
    notice: v.notice,
    integrity: v.integrity,
    generatedAt: v.generatedAt,
    accountId: v.accountId,
  };
}

/**
 * The watermark line the server wrote into a printable page: the text of its `<header class="watermark">`. DOMParser builds an inert
 * document (no script runs, nothing loads). Empty text when the page has none; the screen then shows no line rather than inventing one.
 */
function watermarkFromPage(html: string): string {
  try {
    return new DOMParser().parseFromString(html, "text/html").querySelector("header.watermark")?.textContent?.trim() ?? "";
  } catch {
    return "";
  }
}

export const liveStatementsApi: StatementsApi = {
  /** GET /statements/:type?from&to&currency&compare&version (the five statements) or GET /reports/:type?...&accountId&by (the six reports) */
  get: async (p) => mapView(await http.get<FinancialStatementView>(basePath(p), query(p))),

  /** POST /statements/:type/mark-final { from, to } (the Director only; 409 period_not_closed, checks_failed, already_snapshot, already_final) */
  markFinal: async (p) => {
    await http.post<FinancialStatementView>(`/statements/${p.type}/mark-final`, { from: p.from, to: p.to });
  },

  /** GET /accounts (Module 9, through its live adapter): posting accounts only, real UUIDs */
  accounts: async () => (await liveLedgerApi.accounts()).filter((a) => !a.isHeader),

  /**
   * GET /statements/:type/export or GET /reports/:type/export, `format=csv` or (for "pdf") `format=html`: the SERVER builds the file after it
   * has checked the permission, the level and the confirm-again, and writes the watermark line into it. CSV is saved; the printable page
   * is opened and the person uses the browser's print, "Save as PDF". There is no Excel file. The browser cannot read the file name from
   * the response (no `exposedHeaders`), so it is computed here by the server's rule (export-name.ts). The watermark line shown to the person
   * is read back out of the file the server sent, never built here.
   */
  exportFile: async (p, format) => {
    const ext = format === "pdf" ? "html" : "csv";
    const blob = await http.blob(`${basePath(p)}/export`, { ...query(p), format: ext });
    const fileName = statementFileName({ isStatement: STATEMENT_META[p.type].isStatement, type: p.type, from: p.from, to: p.to, currency: p.currency, ext });
    // Blob.text() drops a leading byte-order mark; watermarkFromCsv drops one too if it is still there.
    const watermark = ext === "csv" ? watermarkFromCsv(await blob.slice(0, 2048).text()) : watermarkFromPage(await blob.text());
    return { blob, fileName, watermark };
  },

  /** GET /statements/snapshots/:month */
  snapshots: async (month) => {
    const v = await http.get<FinancialStatementSnapshotListView>(`/statements/snapshots/${month}`);
    return { month: v.month, versions: v.versions };
  },

  /** GET /settings/finance (`financeYearStartMonth`; readable with finance.view, which everyone who sees the statements holds) */
  financeYearStartMonth: async () => (await http.get<FinanceSettingsView>("/settings/finance")).financeYearStartMonth,
};
