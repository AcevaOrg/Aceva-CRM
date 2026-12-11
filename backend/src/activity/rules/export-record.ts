/**
 * `POST /activity/export` lets a screen say "I exported N rows of X" (Module 4). It is for the lists a screen builds from data it
 * already holds (staff list, task list, activity search). It must NOT be used for finance, statement, spreadsheet, payroll or
 * audit data: those files are built by the server (`ExportRecorder`), which asks the person to confirm again, adds the watermark
 * and writes the audit row. A browser could otherwise "record" such an export with no confirmation at all, or hide a real
 * export behind a harmless label (RECONCILIATION C2). Pure, no Nest and no database.
 */
import { ACTIVITY_MODULES } from '@aceva/contracts';
import { exportDataKind } from './activity-classify';

export type RefusedExportFamily = 'finance' | 'statements' | 'sheet' | 'ledger' | 'payroll' | 'audit';

/** The module labels of finance data (the same list the large-export alert uses), looked up in any letter case, and "Audit". */
const FAMILY_BY_MODULE = new Map<string, RefusedExportFamily>([
  ...ACTIVITY_MODULES.filter((label) => exportDataKind(label) === 'finance').map((label): [string, RefusedExportFamily] => [label.toLowerCase(), 'finance']),
  ['statements', 'statements'],
  ['spreadsheet', 'sheet'],
  ['ledger', 'ledger'],
  ['payroll', 'payroll'],
  ['audit', 'audit'],
]);

/**
 * Words that give finance data away in the free-text `dataset` (or `module`) a browser sends, so a finance export cannot slip through
 * under a harmless module label such as "Tasks". Whole words only ("Timesheet" is fine, "Bank sheet" is not).
 */
const FAMILY_WORDS: Array<[RegExp, RefusedExportFamily]> = [
  [/\b(balance sheet|statements?|profit|cash ?flow|income and expenses?)\b/i, 'statements'],
  [/\b(spreadsheet|ledger lines|ledger rows)\b/i, 'sheet'],
  [/\b(ledger|journal|trial balance|chart of accounts|receivables?|payables?|invoices?|bills?|bank|banking|finance|financial)\b/i, 'ledger'],
  [/\b(payroll|payslips?|salary|salaries|wages?)\b/i, 'payroll'],
  [/\b(audit|audit log)\b/i, 'audit'],
];

/**
 * The family of finance, statement, sheet, ledger, payroll or audit data an export record names, or null for anything else (tasks,
 * people lists, activity search, ...). Decided by the `module` label first, then by the words of `module` and `dataset`.
 */
export function refusedExportFamily(module: string | undefined | null, dataset: string | undefined | null): RefusedExportFamily | null {
  const label = (module ?? '').trim().toLowerCase();
  const byLabel = FAMILY_BY_MODULE.get(label);
  if (byLabel) return byLabel;
  for (const text of [module ?? '', dataset ?? '']) {
    for (const [pattern, family] of FAMILY_WORDS) if (pattern.test(text)) return family;
  }
  return null;
}
