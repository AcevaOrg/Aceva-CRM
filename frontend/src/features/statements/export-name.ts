/**
 * The name of a downloaded statement or report file, and the watermark line read back out of the file the server sent.
 *
 * The browser cannot read `Content-Disposition` from the API (a cross-origin answer hides every header the server does not list in
 * `exposedHeaders`, and the API lists none), so the name is computed here. THE RULE MUST MATCH THE SERVER, line by line:
 *   - `backend/src/common/export/watermark.ts`            `exportFileName` (the slug and the class word)
 *   - `backend/src/statements/rules/statement-export-rules.ts`   `statementExportFileName` (what goes into the name)
 * If either changes, change this file in the same task. Statements and reports are always HIGHLY CONFIDENTIAL, so the class word is
 * fixed here.
 *
 * Comparison table (every row is a vector of the backend tests or of the A3c database test):
 *
 *   kind        type              from        to          currency  ext    server name
 *   statement   balance-sheet     2026-07-01  2026-08-31  PKR       csv    statements-balance-sheet-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.csv
 *   statement   income            2026-07-01  2026-08-31  PKR       html   statements-income-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.html
 *   statement   cash-flow         2026-07-01  2026-11-30  USD       csv    statements-cash-flow-2026-07-01-2026-11-30-usd-HIGHLY-CONFIDENTIAL.csv
 *   report      trial-balance     2026-07-01  2026-08-31  PKR       csv    reports-trial-balance-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.csv
 *   report      profit-by-project 2026-07-01  2026-08-31  PKR       html   reports-profit-by-project-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.html
 *   (backend `exportFileName('audit', ['2026-11-01', '2026-11-30'], 'highly_confidential', 'html')` = audit-2026-11-01-2026-11-30-HIGHLY-CONFIDENTIAL.html)
 *   (backend `exportFileName('Statements', ['Balance Sheet', 'P&L / "Q1"'], 'confidential', 'csv')` = statements-balance-sheet-p-l-q1-CONFIDENTIAL.csv)
 *
 * No imports on purpose: this file can be loaded outside Next for a check.
 */

/** Lower case; every run of characters outside a-z and 0-9 becomes one hyphen; no hyphen at either end (the server's `slug`). */
function slug(part: string): string {
  return part
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The class word at the end of a name: statements and reports are always highly confidential (RECONCILIATION A.5, B26). */
const CLASS_WORD = "HIGHLY-CONFIDENTIAL";

/**
 * The server's `exportFileName(kind, parts, 'highly_confidential', ext)`. `word` is the class word of the other classes (Module 11's
 * spreadsheet export is `CONFIDENTIAL`, the server's `FILE_SUFFIX.confidential`); the default is the statements' one.
 */
export function exportFileName(kind: string, parts: readonly string[], ext: "csv" | "html", word: "HIGHLY-CONFIDENTIAL" | "CONFIDENTIAL" = CLASS_WORD): string {
  const stem = [kind, ...parts].map(slug).filter((s) => s.length > 0).join("-") || "export";
  return `${stem}-${word}.${ext}`;
}

/**
 * The server's `statementExportFileName`: `statements-...` for the five statements, `reports-...` for the six reports; the type, the
 * two days, and `usd` for a USD file so it is never mistaken for the PKR one.
 */
export function statementFileName(opts: { isStatement: boolean; type: string; from: string; to: string; currency: "PKR" | "USD"; ext: "csv" | "html" }): string {
  return exportFileName(opts.isStatement ? "statements" : "reports", [opts.type, opts.from, opts.to, ...(opts.currency === "USD" ? ["usd"] : [])], opts.ext);
}

/** The name of an edited copy's file (the server's `StatementExportService.exportCopy`): the same, marked `edited-copy`. */
export function editedCopyFileName(opts: { type: string; from: string; to: string; ext: "csv" | "html" }): string {
  return exportFileName("statements", [opts.type, opts.from, opts.to, "edited-copy"], opts.ext);
}

const BOM = String.fromCharCode(0xfeff);

/**
 * The watermark line of a CSV file: its first line, without the byte-order mark and without the quotes of the one quoted cell
 * (`"HIGHLY CONFIDENTIAL, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)"`). Empty text when the file has no first line.
 */
export function watermarkFromCsv(text: string): string {
  const first = (text.startsWith(BOM) ? text.slice(1) : text).split(/\r?\n/, 1)[0] ?? "";
  const quoted = first.length >= 2 && first.startsWith('"') && first.endsWith('"');
  return (quoted ? first.slice(1, -1).replace(/""/g, '"') : first).trim();
}
