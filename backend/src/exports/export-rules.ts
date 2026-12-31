/**
 * The pure rules behind the one ExportRecorder (shared design 5.1 and 5.2): the headers of a downloaded file, the argument
 * checks, and the words of the audit row and of the activity note. No Nest, no database. A file is only ever built by the
 * server; this file decides how it is sent and what is written down about it (never the data itself).
 */
import type { ExportClass } from '../common/export/watermark';

export type ExportFormat = 'csv' | 'html';
export type ExportExtra = Record<string, string | number | boolean | null>;

/** What the export is about: a kind of record (`ledger`, `statement`) and, where it helps, which one (a date range, a type). */
export interface ExportTarget {
  type: string;
  id?: string;
}

/**
 * What a controller says before it builds a file. `permissionChecked` and `stepUp` are written as the literal `true` on purpose:
 * the call site states that the permission was already checked (`@RequirePermission`) and that the confirm-again is wanted, so
 * a controller cannot reach `begin` by accident.
 */
export interface ExportBegin {
  /** The audit action of the export, for example `finance.export` or `statements.exported`. Also named in a refused confirm-again. */
  action: string;
  permissionChecked: true;
  target: ExportTarget;
  cls: ExportClass;
  stepUp: true;
}

/** What a controller says after it built the file. */
export interface ExportRecord {
  action: string;
  target: ExportTarget;
  format: ExportFormat;
  /** How many data rows (lines) the file holds: the M4 "large export" alert reads this number. */
  rows: number;
  /** A few small facts (a range, a statement type). Never data, never amounts. */
  extra?: ExportExtra;
}

/** The highest level (a number: 1 is the Owner) that may export finance, statement, spreadsheet or audit data. */
export const EXPORT_LEVEL_MAX = 3;

/**
 * Levels 1 to 3 only (plan section 16, RECONCILIATION A.4). `ExportRecorder.begin` applies it to every export, so no module can
 * forget it. Anything that is not a whole number from 1 to 3 (a missing level, 0, 4, NaN) is refused.
 */
export function exportLevelAllowed(levelNumber: number): boolean {
  return Number.isInteger(levelNumber) && levelNumber >= 1 && levelNumber <= EXPORT_LEVEL_MAX;
}

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/;
const TARGET_TYPE = /^[a-z][a-z0-9_-]{0,39}$/;
const TARGET_ID = /^[A-Za-z0-9._:/ ()-]{1,120}$/;
const EXTRA_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
/** Only characters that are safe in a header value and on any disk. */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
const EXTRA_MAX_KEYS = 12;
const EXTRA_MAX_TEXT = 200;
const CLASSES: readonly ExportClass[] = ['confidential', 'highly_confidential'];
const FORMATS: readonly ExportFormat[] = ['csv', 'html'];

/** The security headers of a printable page: no script, no network, only inline styles and pictures carried in the page. */
export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

function assertTarget(target: ExportTarget): void {
  if (!target || typeof target.type !== 'string' || !TARGET_TYPE.test(target.type)) throw new Error('An export needs a target type like "ledger" (lower case letters, digits, hyphen)');
  if (target.id !== undefined && (typeof target.id !== 'string' || !TARGET_ID.test(target.id))) throw new Error('The export target id may hold letters, digits and . _ : / - ( ) only');
}

/** The checks `begin` makes before it asks for the confirm-again. A mistake here is the developer's, so it throws a plain Error. */
export function assertBegin(req: ExportBegin): void {
  if (!req || typeof req.action !== 'string' || !ACTION.test(req.action)) throw new Error('An export needs an audit action like "finance.export"');
  if (req.permissionChecked !== true) throw new Error('Check the permission (@RequirePermission) before an export and say so with permissionChecked: true');
  if (req.stepUp !== true) throw new Error('Every export asks the person to confirm again: pass stepUp: true');
  if (!CLASSES.includes(req.cls)) throw new Error('An export is "confidential" or "highly_confidential"');
  assertTarget(req.target);
}

/** The checks `record` makes. `extra` is for small facts only: it can never carry the data of the file, and cannot replace `format` or `rows`. */
export function assertRecord(rec: ExportRecord): void {
  if (!rec || typeof rec.action !== 'string' || !ACTION.test(rec.action)) throw new Error('An export record needs an audit action like "finance.export"');
  assertTarget(rec.target);
  if (!FORMATS.includes(rec.format)) throw new Error('An export is csv or html');
  if (!Number.isInteger(rec.rows) || rec.rows < 0) throw new Error('The row count of an export is a whole number, zero or more');
  const extra = rec.extra ?? {};
  const keys = Object.keys(extra);
  if (keys.length > EXTRA_MAX_KEYS) throw new Error(`An export record keeps at most ${EXTRA_MAX_KEYS} extra facts`);
  for (const key of keys) {
    if (!EXTRA_KEY.test(key)) throw new Error(`"${key}" is not a usable name for an extra fact`);
    if (key === 'format' || key === 'rows') throw new Error(`"${key}" is written by the recorder itself`);
    const value = extra[key];
    const ok = value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= EXTRA_MAX_TEXT);
    if (!ok) throw new Error(`The extra fact "${key}" must be a short text, a number, a yes/no or null (never the data of the file)`);
  }
}

/** The `details` of the audit row: the format, the row count and the small facts. Never the data. */
export function auditDetails(rec: ExportRecord): Record<string, string | number | boolean | null> {
  return { format: rec.format, rows: rec.rows, ...(rec.extra ?? {}) };
}

/** The target as people read it on the activity timeline: `ledger 2026-09-01..2026-09-30`. */
export function activityTarget(target: ExportTarget): string {
  return (target.id ? `${target.type} ${target.id}` : target.type).slice(0, 120);
}

/**
 * The note for the M4 action recorder. The recorder already writes one activity row for a `GET .../export`; this note gives it the
 * words and the row count (details.rows), which is what the "large export of finance data" alert reads. No amounts, no data.
 */
export function activityNoteFor(rec: ExportRecord): { target: string; description: string; details: { rows: number; format: ExportFormat } } {
  const rows = `${rec.rows.toLocaleString('en-US')} ${rec.rows === 1 ? 'row' : 'rows'}`;
  return { target: activityTarget(rec.target), description: `Exported ${rows} of ${rec.target.type} (${rec.format.toUpperCase()})`, details: { rows: rec.rows, format: rec.format } };
}

/**
 * The response headers of an exported file (shared design 5.1).
 *  - csv:  a download. `Content-Type: text/csv; charset=utf-8` and an attachment with the file name.
 *  - html: a printable page the person opens and saves as PDF with the browser. It is shown, not downloaded, so there is no
 *          attachment header; a Content-Security-Policy forbids every script and every network request.
 * Both: never cached, never sniffed. The file name is checked (letters, digits, dot, hyphen, underscore): use `exportFileName`.
 */
export function fileHeaders(format: ExportFormat, fileName: string): Record<string, string> {
  if (!FORMATS.includes(format)) throw new Error('An export is csv or html');
  if (typeof fileName !== 'string' || !FILE_NAME.test(fileName)) throw new Error('An export file name uses letters, digits, dot, hyphen and underscore only (use exportFileName)');
  const common = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  if (format === 'csv') return { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${fileName}"`, ...common };
  return { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': HTML_CSP, ...common };
}
