/**
 * The CSV file of an audit export (Module 12, design 5.1; RECONCILIATION A.4 and A.5). Pure: no Nest, no Prisma, no database. The
 * service gets the watermark line from `ExportRecorder.begin` (step-up, `audit.export` permission, class HIGHLY CONFIDENTIAL), builds the
 * rows with `presentAuditRow` (which redacts first), calls `auditToCsv` and then `ExportRecorder.record` with the row count.
 *
 *   line 1   the watermark, one quoted cell, passed in (this file never builds it, and refuses one that is not HIGHLY CONFIDENTIAL)
 *   line 2   `seq,at,emp_id,module,action,raw_action,outcome,record_type,record_id,summary,reason,changes,hash,prev_hash`
 *   then     one row per audit row, newest chain position first as given. `at` is ISO UTC. `action` is the category (create, edit, ...),
 *            `raw_action` the stored name. `changes` is "Level: 5 → 3; Reports to: ACV-0004 → ACV-0003" (never a JSON dump). `hash` and
 *            `prev_hash` are the chain values, empty for a row that is not chained yet.
 *
 * EVERY cell is neutralised: `seq` is a real number (`csvNumber`), every other cell is text (`csvText`), so a reason such as `=HYPERLINK(...)`,
 * `+1`, `-5 days`, `@x`, a full-width `＝` or a formula hidden behind spaces or control characters is written with a leading apostrophe.
 * A cell is cut at 2,000 characters. Rows end with CRLF. The file is at most 20,000 rows (`auditExportTooLarge`); the byte-order mark
 * `AUDIT_CSV_BOM` is added by the caller in front of the text (the new exports carry one, never `GET /ledger/export`).
 */
import { exportFileName } from '../../common/export/watermark';
import { toCsv, type CsvCell } from '../../common/text-safety';
import type { PresentedAuditRow } from './audit-present';

/** The most rows one export may hold. More is a 400 `too_many_rows` ("narrow the dates"). */
export const AUDIT_EXPORT_MAX_ROWS = 20_000;

/** The byte-order mark of the new CSV files (Excel then reads them as UTF-8). Added by the caller, in front of the CSV text. */
export const AUDIT_CSV_BOM = String.fromCharCode(0xfeff);

export const AUDIT_CSV_COLUMNS = ['seq', 'at', 'emp_id', 'module', 'action', 'raw_action', 'outcome', 'record_type', 'record_id', 'summary', 'reason', 'changes', 'hash', 'prev_hash'] as const;

const MAX_CELL = 2000;
const MAX_CHANGE_VALUE = 300;

/** True when the number of rows is over the limit. */
export function auditExportTooLarge(rows: number): boolean {
  return rows > AUDIT_EXPORT_MAX_ROWS;
}

function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A value of a change on one line: control characters become spaces, an emptied value reads "empty". */
function changeValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cap(clean === '' ? 'empty' : clean, MAX_CHANGE_VALUE);
}

/** "Level: 5 → 3; Reports to: ACV-0004 → ACV-0003". A list of changed field names (no values were kept) is just the names. */
export function changesCell(changes: PresentedAuditRow['changes']): string {
  return changes.map((c) => (c.to === 'changed' && c.from === '' ? c.field : `${c.field}: ${changeValue(c.from)} → ${changeValue(c.to)}`)).join('; ');
}

/** The rows below the watermark line: the header row, then one row per audit row. */
export function auditExportRows(rows: readonly PresentedAuditRow[]): CsvCell[][] {
  const text = (value: string | null | undefined): CsvCell => ({ text: cap(value ?? '', MAX_CELL) });
  const out: CsvCell[][] = [[...AUDIT_CSV_COLUMNS]];
  for (const r of rows) {
    out.push([
      r.seq === null ? '' : { number: String(r.seq) },
      text(r.at),
      text(r.empId),
      text(r.module),
      text(r.action),
      text(r.rawAction),
      text(r.outcome),
      text(r.recordType),
      text(r.recordId),
      text(r.summary),
      text(r.reason),
      text(changesCell(r.changes)),
      text(r.hash),
      text(r.prevHash),
    ]);
  }
  return out;
}

/** The number of audit rows in the file (what the large-export alert counts): not the watermark or header line. */
export function auditExportRowCount(rows: readonly unknown[]): number {
  return rows.length;
}

/**
 * The whole CSV text, without byte-order mark. The watermark must be one line of the HIGHLY CONFIDENTIAL class
 * (`watermarkLine(empId, at, 'highly_confidential')`): the audit log is the most sensitive record after salaries.
 */
export function auditToCsv(watermark: string, rows: readonly PresentedAuditRow[]): string {
  if (!/^HIGHLY CONFIDENTIAL, exported by \S+ on .+\(Pakistan time\)$/.test(watermark)) {
    throw new Error('An audit export must start with the HIGHLY CONFIDENTIAL watermark line');
  }
  return toCsv([[{ text: watermark }], ...auditExportRows(rows)]);
}

/** `audit-2026-10-01-2026-10-31-HIGHLY-CONFIDENTIAL.csv`; an open end is written as `all`. Pass validated days only. */
export function auditExportFileName(from: string | null | undefined, to: string | null | undefined): string {
  return exportFileName('audit', [from ?? 'all', to ?? 'all'], 'highly_confidential', 'csv');
}
