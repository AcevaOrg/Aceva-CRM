/**
 * The pure rules of the statement and report EXPORT (Module 10, design 4.17, 5.2 and 7; RECONCILIATION A.4, A.5, B8). No Nest, no
 * Prisma, no database. The export service decides nothing by itself that can be decided here:
 *
 *   - who may export: only levels 1 to 3 (plan section 16), enforced by `ExportRecorder.begin` for every export. The permission
 *     `statements.export` is held by the Owner (level 1) and the Director (level 2) only, so this is a second lock for the day a duty
 *     or role carries the key to someone at level 4 or below;
 *   - what the file is called: lower case letters, digits and hyphens, then the class word (HIGHLY-CONFIDENTIAL), then the extension;
 *   - what the file is: the CSV (with the byte-order mark the new exports carry) or the printable page, built from the same view the
 *     read returns;
 *   - what is written down about it: the audit target and the two small facts the audit row keeps next to the format and the rows
 *     (the display currency and the status of the figures). Never an amount, never a line.
 *
 * Statements and reports are exported as HIGHLY CONFIDENTIAL (RECONCILIATION A.5, B26), in PKR unless USD was asked for explicitly.
 */
import type { Currency, FinancialStatementExportFormat, FinancialStatementStatus } from '@aceva/contracts';
import { exportFileName, type ExportClass } from '../../common/export/watermark';
import { CSV_BOM, statementToCsv, statementToHtml, type ExportView } from './statement-export-format';

/** The class of every statement and report export: highly confidential. */
export const STATEMENT_EXPORT_CLASS: ExportClass = 'highly_confidential';

/** The action the person confirms again for (design 5.2, "step-up, action `statements.export`"): a refused attempt is audited with it. */
export const STATEMENT_EXPORT_STEP_UP_ACTION = 'statements.export';

/** The audit action of a finished export. */
export const STATEMENT_EXPORT_ACTION = 'statements.exported';

/** The level rule (levels 1 to 3 only) lives with the one export recorder, which applies it to every export; it is named here for the statement tests. */
export { EXPORT_LEVEL_MAX, exportLevelAllowed } from '../../exports/export-rules';

/** A statement (balance sheet and so on) or a report (trial balance and so on). Also the audit target type. */
export type StatementExportKind = 'statement' | 'report';

/** `balance-sheet:2026-07-01..2026-08-31`: what the audit row and the activity timeline call the export. */
export function exportTargetId(type: string, from: string, to: string): string {
  return `${type}:${from}..${to}`;
}

/**
 * `statements-balance-sheet-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.csv`. A USD file says so (`...-usd-HIGHLY-CONFIDENTIAL.csv`) so it is
 * never mistaken for the PKR one. Only constants and dates go in: nothing a person typed ever reaches the name.
 */
export function statementExportFileName(kind: StatementExportKind, type: string, from: string, to: string, currency: Currency, format: FinancialStatementExportFormat): string {
  return exportFileName(kind === 'statement' ? 'statements' : 'reports', [type, from, to, ...(currency === 'USD' ? ['usd'] : [])], STATEMENT_EXPORT_CLASS, format);
}

/**
 * The file text. CSV: the byte-order mark, then the watermark as the first line (one quoted cell) and the statement; HTML: the watermark
 * in the header and in the fixed print footer. `includeCompare` follows the view (a compare period is in the file when the view has one).
 */
export function statementExportBody(format: FinancialStatementExportFormat, view: ExportView, watermark: string): string {
  return format === 'csv' ? `${CSV_BOM}${statementToCsv(view, watermark)}` : statementToHtml(view, watermark);
}

/** The two small facts of the audit row besides the format and the row count: the display currency and the status of the figures. */
export function statementExportFacts(view: { currency: Currency; status: FinancialStatementStatus }): { currency: Currency; status: FinancialStatementStatus } {
  return { currency: view.currency, status: view.status };
}
