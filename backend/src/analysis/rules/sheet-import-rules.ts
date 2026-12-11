/**
 * CSV import of ledger entries (Module 11, design 4.6 and the worked Example B; RECONCILIATION A.2 to A.6). Pure: no Nest, no Prisma, no
 * database, no clock. The service reads the file, the chart, the projects, the closed months and the entries already in the books, hands
 * them in as an `ImportContext`, and gets back every row and entry with its problems.
 *
 * The file
 *   - CSV text, UTF-8 (a byte-order mark is fine), commas between cells, quotes for text with a comma, a quote or a line break ("" is a
 *     quote), CRLF, LF or CR between rows. Row numbers are spreadsheet row numbers: the header is row 1, a blank row still counts.
 *   - The first row names the columns `ref, date, account, description, debit, credit` and optionally `project` (any order, any case).
 *     Any other column is refused (a typo in `project` must not silently drop every project).
 *   - `date` is YYYY-MM-DD and a real day. `account` and `project` are CODES, not ids. `debit` and `credit` are decimals with at most
 *     two places; a thousands comma is accepted only when the cell is written in quotes ("1,250.00"); exactly one of the two is more
 *     than zero. Everything is PKR at rate 1. Lines with the same `ref` form one entry, wherever they stand in the file.
 *   - Excel files are refused ("Save it as CSV (UTF-8) first"), 5,000 data rows and 2 MB at most.
 *
 * Checks (codes in `ImportErrorCode`): row problems are listed on their row; entry problems (unbalanced, too few lines, mixed header,
 * duplicate) on EVERY row of the entry; an entry with any error is excluded as a whole and its clean rows say "Another line of this entry
 * has an error". Only entries without a single error are `ready`; the service saves exactly those, as drafts (nothing is posted).
 *
 * Duplicates are found by CONTENT, never by file hash: the same date, the same PKR total and the same lines (account, side, amount) as an
 * earlier ready entry of the file or as an existing entry that is not rejected. Descriptions, projects and the order of lines are ignored.
 *
 * Text safety: a cell is kept as the text it is. A description that begins with = + - or @ is stored as plain text (it is never
 * evaluated here, and the CSV export neutralises it again). Control characters become a space and the invisible bidirectional override
 * characters are removed. A number cell that is not a plain decimal ("=1+1", "1e3") is an error, never a value.
 */
import { TextDecoder } from 'node:util';
import { Decimal, dec, money, ZERO, type DecimalInput } from '../../common/money';
import { monthLabel, dayLabel, groupedAmount } from '../../statements/rules/statement-labels';

/* ------------------------------------------------------------------ constants */

/** Data rows per file (the header is not counted). */
export const IMPORT_MAX_ROWS = 5000;
/** Bytes per file: 2 MB. */
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
/** Cells one row keeps in memory; a row with more is still counted exactly (`CsvRecord.cells`) and refused as `wrong_column_count`. */
export const IMPORT_MAX_CELLS = 20_000;
/** Lines per entry (the entry contract allows 200). */
export const IMPORT_MAX_LINES_PER_ENTRY = 200;
export const IMPORT_REF_MAX_LENGTH = 40;
export const IMPORT_TEXT_MAX_LENGTH = 300;
/** Largest amount of one line and of one entry total: 12 whole digits, two decimals (the money contract and the ledger columns). */
export const IMPORT_MAX_AMOUNT = new Decimal('999999999999.99');
/** Years a ledger day may have; a day outside is not a plausible typo and is refused as `bad_date`. */
export const IMPORT_MIN_YEAR = 2000;
export const IMPORT_MAX_YEAR = 2100;

export const IMPORT_REQUIRED_COLUMNS = ['ref', 'date', 'account', 'description', 'debit', 'credit'] as const;
export const IMPORT_OPTIONAL_COLUMNS = ['project'] as const;
/** The template columns, in the order the downloadable template uses. */
export const IMPORT_TEMPLATE_COLUMNS = [...IMPORT_REQUIRED_COLUMNS, ...IMPORT_OPTIONAL_COLUMNS] as const;
type ColumnName = (typeof IMPORT_TEMPLATE_COLUMNS)[number];

/** The template file (header and one two-line entry). Row 2 and 3 are an example to replace. */
export const IMPORT_TEMPLATE_CSV = ['ref,date,account,description,debit,credit,project', 'A1,2026-11-18,5300,Internet top-up,15000.00,,', 'A1,2026-11-18,1100,Internet top-up,,15000.00,', ''].join('\r\n');

export const EXCEL_MESSAGE = 'This looks like an Excel file. Save it as CSV (UTF-8) first';
export const NOT_UTF8_MESSAGE = 'This file is not saved as UTF-8 text. Save it as CSV (UTF-8) first';
export const OTHER_LINE_MESSAGE = 'Another line of this entry has an error';

/* ------------------------------------------------------------------ result types */

export type ImportFileErrorCode =
  | 'no_file'
  | 'empty'
  | 'missing_columns'
  | 'duplicate_column'
  | 'unknown_column'
  | 'excel_not_supported'
  | 'not_utf8'
  | 'bad_quotes'
  | 'file_too_large'
  | 'too_many_rows';

export type ImportRowErrorCode =
  | 'missing_ref'
  | 'bad_date'
  | 'missing_account'
  | 'unknown_account'
  | 'header_account'
  | 'account_archived'
  | 'currency_mismatch'
  | 'bad_amount'
  | 'both_sides'
  | 'no_side'
  | 'unknown_project'
  | 'text_too_long'
  | 'period_closed'
  | 'period_closing'
  | 'wrong_column_count';

export type ImportEntryErrorCode =
  | 'unbalanced_entry'
  | 'too_few_lines'
  | 'too_many_lines'
  | 'mixed_header'
  | 'missing_description'
  | 'total_too_large'
  | 'duplicate_in_file'
  | 'duplicate_of_existing'
  | 'other_line_error';

export type ImportErrorCode = ImportFileErrorCode | ImportRowErrorCode | ImportEntryErrorCode;

export interface ImportError {
  code: ImportErrorCode;
  message: string;
}

/** The HTTP status of a file problem (the rest answer 400). */
export function importFileErrorStatus(code: ImportErrorCode): 400 | 413 {
  return code === 'file_too_large' ? 413 : 400;
}

export interface ImportRowResult {
  /** The spreadsheet row number (the header is row 1). */
  row: number;
  ref: string;
  date: string;
  accountCode: string;
  /** The name of the account when the code is known, else null. */
  accountName: string | null;
  description: string;
  /** Two-decimal text when the cell holds an amount above zero, '' when it holds nothing, the typed text when it is not a number. */
  debit: string;
  credit: string;
  /** The project code as typed. */
  project: string;
  errors: ImportError[];
  ready: boolean;
}

export interface ImportEntryLine {
  row: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  /** The line's own description, or null when the cell was blank. */
  description: string | null;
  /** Two-decimal text; '0.00' for the side that is not used. */
  debit: string;
  credit: string;
}

export interface ImportEntryResult {
  ref: string;
  /** The spreadsheet rows of the entry, in file order. */
  rows: number[];
  date: string | null;
  projectCode: string | null;
  projectId: string | null;
  /** The entry description: the first non-blank description of its lines. */
  description: string;
  /** The debit total in PKR when every amount of the entry could be read, else ''. */
  total: string;
  /** No error on any row and none on the entry itself. */
  ready: boolean;
  /** The entry-level errors (also copied onto every row of the entry). */
  errors: ImportError[];
  /** The lines to save: filled for a ready entry only. */
  lines: ImportEntryLine[];
}

export interface ImportSummary {
  rowCount: number;
  entryCount: number;
  goodEntryCount: number;
  goodRowCount: number;
  errorRowCount: number;
}

export interface ImportParseResult {
  rows: ImportRowResult[];
  entries: ImportEntryResult[];
  fileErrors: ImportError[];
  summary: ImportSummary;
}

/* ------------------------------------------------------------------ context */

export interface ImportAccount {
  id: string;
  code: string;
  name: string;
  currency: 'PKR' | 'USD';
  archived?: boolean;
  /** A heading account that groups others; it takes no postings. */
  isHeader?: boolean;
}

export interface ImportProject {
  id: string;
  code: string;
  name: string;
  archived?: boolean;
}

/** An entry already in the books (the service sends those with the same date and total, not rejected). Amounts are PKR base amounts. */
export interface ImportExistingEntry {
  number: string;
  date: string;
  status: string;
  lines: ReadonlyArray<{ accountCode: string; debit: DecimalInput; credit: DecimalInput }>;
}

export interface ImportContext {
  accounts: readonly ImportAccount[];
  projects: readonly ImportProject[];
  /** Months ('YYYY-MM') that are closed or waiting for their close approval. */
  closedMonths: readonly string[];
  closingMonths: readonly string[];
  existing: readonly ImportExistingEntry[];
}

/* ------------------------------------------------------------------ cell text */

/**
 * Control characters (C0, DEL, C1, line and paragraph separators) become a space. Bidirectional override and isolate characters, the
 * direction marks (U+200E, U+200F, U+061C), the zero-width space (U+200B), the byte-order mark inside a text (U+FEFF) and the
 * invisible word joiners (U+2060 to U+2064) are removed: the typed-in routes refuse the same marks (they hide what a text really
 * says). The zero-width joiner and non-joiner (U+200D, U+200C) stay, because Urdu and Persian spelling needs them.
 */
export function cleanCellText(raw: string): string {
  let out = '';
  let inControlRun = false;
  for (const ch of raw) {
    const c = ch.codePointAt(0) as number;
    const control = c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029;
    const bidiOverride = (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
    const invisible = c === 0x200b || c === 0x200e || c === 0x200f || c === 0x061c || c === 0xfeff || (c >= 0x2060 && c <= 0x2064);
    if (bidiOverride || invisible) continue;
    if (control) {
      if (!inControlRun) out += ' ';
      inControlRun = true;
    } else {
      out += ch;
      inControlRun = false;
    }
  }
  return out.trim();
}

const shown = (text: string, max = 40): string => (text.length > max ? `${text.slice(0, max)}...` : text);
const cut = (text: string, max = IMPORT_TEXT_MAX_LENGTH): string => (text.length > max ? text.slice(0, max) : text);
/** How much of a typed cell the preview echoes back (a hostile cell can be megabytes long; the full text is never sent back). */
const ECHO_LENGTH = 60;

/* ------------------------------------------------------------------ amounts and dates */

const PLAIN_AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;
const GROUPED_AMOUNT = /^\d{1,3}(,\d{3}){1,3}(\.\d{1,2})?$/;

export type AmountRead = { ok: true; value: Decimal } | { ok: false; reason: 'bad' | 'negative' };

/**
 * One amount cell. Empty is zero ("not this side"). A plain decimal or a properly grouped one ("1,250.00") with at most two decimals and
 * twelve whole digits is accepted; a minus sign is `negative`; anything else (a formula, "1e3", "PKR 5", "1,25.00", ".5") is `bad`.
 */
export function parseImportAmount(raw: string): AmountRead {
  const text = raw.trim();
  if (text === '') return { ok: true, value: ZERO };
  if (PLAIN_AMOUNT.test(text) || GROUPED_AMOUNT.test(text)) return { ok: true, value: new Decimal(text.replace(/,/g, '')) };
  if (text.startsWith('-')) {
    const rest = text.slice(1).trim();
    if ((PLAIN_AMOUNT.test(rest) || GROUPED_AMOUNT.test(rest)) && new Decimal(rest.replace(/,/g, '')).gt(0)) return { ok: false, reason: 'negative' };
  }
  return { ok: false, reason: 'bad' };
}

/** A real calendar day YYYY-MM-DD with a plausible year, or null. */
export function parseImportDate(raw: string): string | null {
  const text = raw.trim();
  const m = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(text);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < IMPORT_MIN_YEAR || year > IMPORT_MAX_YEAR) return null;
  const d = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text ? text : null;
}

/* ------------------------------------------------------------------ the file: bytes and text */

/** UTF-8 byte length of a string without allocating a buffer. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** True for the signature of a zip container (xlsx, xlsm, docx ...: "PK" and a record marker). */
function looksZipped(text: string): boolean {
  if (text.charCodeAt(0) !== 0x50 || text.charCodeAt(1) !== 0x4b) return false;
  const kind = text.charCodeAt(2);
  const marker = text.charCodeAt(3);
  return (kind === 3 || kind === 5 || kind === 7) && (marker === 4 || marker === 6 || marker === 8);
}

/**
 * Whether the text can be a CSV at all: not an Excel (zip) file and no NUL byte. The byte limit is checked by `parseSheetImport` as well.
 * Returns the file error, or null.
 */
function textProblem(text: string): ImportError | null {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (looksZipped(body) || body.includes('\u0000')) return { code: 'excel_not_supported', message: EXCEL_MESSAGE };
  return null;
}

const fileError = (code: ImportFileErrorCode, message: string): ImportError => ({ code, message });

/**
 * The bytes of an uploaded file to text. Refuses, in this order: more than 2 MB (`file_too_large`), nothing at all (`empty`), a UTF-16
 * file (`not_utf8`), an Excel file (zip or old binary signature, or a NUL byte: `excel_not_supported`), bytes that are not valid UTF-8
 * (`not_utf8`, for example a file saved in Windows code page 1252). A leading byte-order mark is removed.
 */
export function decodeImportFile(bytes: Uint8Array): { ok: true; text: string } | { ok: false; fileErrors: ImportError[] } {
  if (bytes.length > IMPORT_MAX_BYTES) return { ok: false, fileErrors: [fileError('file_too_large', `The file is larger than ${IMPORT_MAX_BYTES / (1024 * 1024)} MB`)] };
  if (bytes.length === 0) return { ok: false, fileErrors: [fileError('empty', 'The file is empty')] };
  const [a, b, c, d] = bytes;
  if ((a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff)) return { ok: false, fileErrors: [fileError('not_utf8', NOT_UTF8_MESSAGE)] };
  const zipped = a === 0x50 && b === 0x4b && (c === 0x03 || c === 0x05 || c === 0x07) && (d === 0x04 || d === 0x06 || d === 0x08);
  const oldExcel = a === 0xd0 && b === 0xcf && c === 0x11 && d === 0xe0;
  if (zipped || oldExcel || bytes.includes(0)) return { ok: false, fileErrors: [fileError('excel_not_supported', EXCEL_MESSAGE)] };
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, fileErrors: [fileError('not_utf8', NOT_UTF8_MESSAGE)] };
  }
}

/* ------------------------------------------------------------------ CSV reading */

export interface CsvField {
  text: string;
  quoted: boolean;
}

export interface CsvRecord {
  /** The spreadsheet row number of the record (blank rows count). */
  row: number;
  fields: CsvField[];
  /**
   * The exact number of cells of the row, set only when it has more than `fields` holds (a row keeps at most `IMPORT_MAX_CELLS`
   * cells in memory). Absent otherwise: then the number of cells is `fields.length`.
   */
  cells?: number;
}

/**
 * Reads CSV text into records with their row numbers. Blank rows (every cell empty) are not returned but still count. `openQuoteRow` is
 * the row where a quote was opened and never closed (the rest of the file would be swallowed by it), else null.
 *
 * Memory is bounded whatever the file holds: only the first `keep` non-blank records are built, and a row keeps at most
 * `IMPORT_MAX_CELLS` cells. The rest of the text is still scanned (so the quotes are checked and `total`, the exact number of
 * non-blank records of the whole file, is right) but nothing is built for it. A 2 MB file of one-letter lines allocates 5,001 records,
 * not a million.
 */
export function readCsvRecords(text: string, keep: number = Number.POSITIVE_INFINITY): { records: CsvRecord[]; total: number; openQuoteRow: number | null } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: CsvRecord[] = [];
  let fields: CsvField[] = [];
  let cells = 0;
  let field = '';
  /** The cell has text already, so a quote can no longer open it. */
  let started = false;
  let quoted = false;
  let inQuotes = false;
  /** Some cell of the row has text that is not blank (a row without it is a blank row). */
  let hasContent = false;
  let total = 0;
  let row = 1;
  /** The text of this cell is kept: the row is one of the first `keep` and has room for another cell. */
  let building = keep > 0;

  const add = (ch: string) => {
    started = true;
    if (!hasContent && ch.trim() !== '') hasContent = true;
    if (building) field += ch;
  };
  const endField = () => {
    cells++;
    if (building) fields.push({ text: field, quoted });
    field = '';
    started = false;
    quoted = false;
    building = records.length < keep && cells < IMPORT_MAX_CELLS;
  };
  const endRecord = () => {
    endField();
    if (hasContent) {
      total++;
      if (records.length < keep) records.push(cells > fields.length ? { row, fields, cells } : { row, fields });
    }
    fields = [];
    cells = 0;
    hasContent = false;
    row++;
    building = records.length < keep;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          add('"');
          i++;
        } else inQuotes = false;
      } else add(ch);
    } else if (ch === '"' && !started && !quoted) {
      inQuotes = true;
      quoted = true;
    } else if (ch === ',') endField();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRecord();
    } else add(ch);
  }
  if (inQuotes) {
    // the record that opened the quote starts at the row counter; report that row
    return { records, total, openQuoteRow: row };
  }
  if (started || quoted || cells > 0) endRecord();
  return { records, total, openQuoteRow: null };
}

/* ------------------------------------------------------------------ small text helpers */

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "row 2", "rows 2 to 3", "rows 2, 5 and 9". */
export function rowsText(rows: readonly number[]): string {
  const list = [...rows].sort((x, y) => x - y);
  if (list.length === 1) return `row ${list[0]}`;
  const contiguous = list.every((r, i) => i === 0 || r === list[i - 1] + 1);
  if (contiguous) return `rows ${list[0]} to ${list[list.length - 1]}`;
  if (list.length === 2) return `rows ${list[0]} and ${list[1]}`;
  return `rows ${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/* ------------------------------------------------------------------ fingerprint (duplicates) */

export interface FingerprintLine {
  accountCode: string;
  debit: DecimalInput;
  credit: DecimalInput;
}

/**
 * The canonical text of an entry for duplicate detection: its date, its PKR total (the debit total) and its lines as (account, side,
 * amount), sorted. Descriptions, projects and the order of the lines do not matter. Two entries with the same fingerprint are the same
 * business event written twice.
 */
export function entryFingerprint(entry: { date: string; lines: readonly FingerprintLine[] }): string {
  const lines = entry.lines.map((l) => {
    const debit = dec(l.debit);
    const credit = dec(l.credit);
    return [l.accountCode, debit.gt(0) ? 'D' : 'C', money(debit.gt(0) ? debit : credit)] as const;
  });
  const total = entry.lines.reduce((t, l) => t.plus(dec(l.debit)), ZERO);
  const sorted = lines.map((l) => JSON.stringify(l)).sort();
  return JSON.stringify([entry.date, money(total), sorted]);
}

/* ------------------------------------------------------------------ the parser */

interface Lookup<T> {
  exact: Map<string, T>;
  folded: Map<string, T | null>;
}

/** Code lookup: the exact code first; otherwise a different capitalisation, but only when exactly one item has that spelling. */
function lookupOf<T extends { code: string }>(items: readonly T[]): Lookup<T> {
  const exact = new Map<string, T>();
  const folded = new Map<string, T | null>();
  for (const item of items) {
    if (!exact.has(item.code)) exact.set(item.code, item);
    const key = item.code.toUpperCase();
    folded.set(key, folded.has(key) ? null : item);
  }
  return { exact, folded };
}

const find = <T>(lookup: Lookup<T>, code: string): T | null => lookup.exact.get(code) ?? lookup.folded.get(code.toUpperCase()) ?? null;

interface RowWork {
  row: number;
  ref: string;
  dateText: string;
  date: string | null;
  accountText: string;
  account: ImportAccount | null;
  description: string;
  debitText: string;
  creditText: string;
  debit: Decimal | null;
  credit: Decimal | null;
  /** Both amount cells read, exactly one above zero. */
  amountsOk: boolean;
  projectText: string;
  project: ImportProject | null;
  errors: ImportError[];
}

const emptyResult = (fileErrors: ImportError[]): ImportParseResult => ({ rows: [], entries: [], fileErrors, summary: { rowCount: 0, entryCount: 0, goodEntryCount: 0, goodRowCount: 0, errorRowCount: 0 } });

/**
 * Parses and checks an import file. `text` is the decoded file (`decodeImportFile`), or null when no file came. Never throws for bad
 * content: every problem is in the result (`fileErrors` when the file cannot be read at all, otherwise per row and per entry).
 */
export function parseSheetImport(text: string | null | undefined, context: ImportContext): ImportParseResult {
  if (text === null || text === undefined) return emptyResult([fileError('no_file', 'Choose a CSV file to import')]);
  const problem = textProblem(text);
  if (problem) return emptyResult([problem]);
  if (utf8Length(text) > IMPORT_MAX_BYTES) return emptyResult([fileError('file_too_large', `The file is larger than ${IMPORT_MAX_BYTES / (1024 * 1024)} MB`)]);

  // Only the header and the first IMPORT_MAX_ROWS data rows are built; the rest of a longer file is counted, never kept in memory.
  const { records, total, openQuoteRow } = readCsvRecords(text, IMPORT_MAX_ROWS + 1);
  if (openQuoteRow !== null) return emptyResult([fileError('bad_quotes', `A quote opened near row ${openQuoteRow} is never closed. Check the quotes in the file`)]);
  if (total === 0) return emptyResult([fileError('empty', 'The file is empty')]);

  // ---- header
  const headerRecord = records[0];
  if (headerRecord.cells !== undefined) {
    return emptyResult([fileError('unknown_column', `The first row has ${groupedAmount(headerRecord.cells).replace('.00', '')} cells. A file has at most ${IMPORT_TEMPLATE_COLUMNS.length} columns: ${IMPORT_TEMPLATE_COLUMNS.join(', ')}`)]);
  }
  const header = headerRecord.fields.map((f) => cleanCellText(f.text).toLowerCase());
  const known = new Set<string>(IMPORT_TEMPLATE_COLUMNS);
  const index = new Map<ColumnName, number>();
  const headerProblems: ImportError[] = [];
  if (headerRecord.fields.length === 1 && /[;\t]/.test(headerRecord.fields[0].text)) {
    return emptyResult([
      fileError('missing_columns', `The columns of the first row must be separated by commas, but this file seems to use semicolons or tabs. Save it as CSV (UTF-8) with commas. The columns are: ${IMPORT_REQUIRED_COLUMNS.join(', ')} (and optionally project).`),
    ]);
  }
  header.forEach((name, i) => {
    if (name === '') return;
    if (known.has(name)) {
      if (index.has(name as ColumnName)) headerProblems.push(fileError('duplicate_column', `The column "${name}" appears twice in the first row`));
      else index.set(name as ColumnName, i);
    } else if (name === 'currency') {
      headerProblems.push(fileError('unknown_column', 'Imports are PKR only, so the file has no currency column. Remove the "currency" column'));
    } else {
      headerProblems.push(fileError('unknown_column', `The column "${shown(name)}" is not part of the template (${IMPORT_TEMPLATE_COLUMNS.join(', ')}). Remove it or rename it`));
    }
  });
  const missing = IMPORT_REQUIRED_COLUMNS.filter((c) => !index.has(c));
  if (missing.length) {
    headerProblems.unshift(fileError('missing_columns', `The first row must name the columns: ${IMPORT_REQUIRED_COLUMNS.join(', ')} (and optionally project). Missing: ${missing.join(', ')}.`));
  }
  if (headerProblems.length) return emptyResult(headerProblems);

  const dataRows = total - 1;
  if (dataRows === 0) return emptyResult([fileError('empty', 'The file has no rows below the first row')]);
  if (dataRows > IMPORT_MAX_ROWS) return emptyResult([fileError('too_many_rows', `At most ${groupedAmount(IMPORT_MAX_ROWS).replace('.00', '')} rows per file; this file has ${groupedAmount(dataRows).replace('.00', '')}`)]);
  const data = records.slice(1);

  // a column with no name may hold nothing
  for (let i = 0; i < header.length; i++) {
    if (header[i] !== '') continue;
    const row = data.find((r) => (r.fields[i]?.text ?? '').trim() !== '');
    if (row) return emptyResult([fileError('unknown_column', `Row ${row.row} has text in a column that has no name in the first row. Name the column or remove it`)]);
  }

  const accounts = lookupOf(context.accounts);
  const projects = lookupOf(context.projects);
  const closed = new Set(context.closedMonths);
  const closing = new Set(context.closingMonths);
  const cell = (record: CsvRecord, name: ColumnName): string => {
    const i = index.get(name);
    return i === undefined ? '' : record.fields[i]?.text ?? '';
  };

  // ---- rows
  const works: RowWork[] = data.map((record): RowWork => {
    const errors: ImportError[] = [];
    const add = (code: ImportRowErrorCode, message: string) => errors.push({ code, message });
    const ref = cleanCellText(cell(record, 'ref'));
    const dateText = cleanCellText(cell(record, 'date'));
    const accountText = cleanCellText(cell(record, 'account'));
    const description = cleanCellText(cell(record, 'description'));
    const debitText = cell(record, 'debit').trim();
    const creditText = cell(record, 'credit').trim();
    const projectText = cleanCellText(cell(record, 'project'));
    const work: RowWork = { row: record.row, ref, dateText, date: null, accountText, account: null, description, debitText, creditText, debit: null, credit: null, amountsOk: false, projectText, project: null, errors };

    // more cells than the first row has: a comma inside text that was not quoted shifted everything after it
    const cellCount = record.cells ?? record.fields.length;
    if (cellCount > header.length) {
      add('wrong_column_count', `This row has ${cellCount} cells but the first row has ${header.length}. Write text that contains a comma inside quotes`);
      return work;
    }

    if (ref === '') add('missing_ref', 'Give every line an entry reference (ref)');
    else if (ref.length > IMPORT_REF_MAX_LENGTH) add('text_too_long', `The entry reference is longer than ${IMPORT_REF_MAX_LENGTH} characters`);

    work.date = parseImportDate(dateText);
    if (work.date === null) add('bad_date', `The date "${shown(dateText)}" is not a day like 2026-11-05`);
    else {
      const month = work.date.slice(0, 7);
      if (closed.has(month)) add('period_closed', `${monthLabel(month)} is closed. Ask the Director to reopen it`);
      else if (closing.has(month)) add('period_closing', `${monthLabel(month)} is waiting for its close approval. New entries wait until the close is approved or rejected`);
    }

    if (accountText === '') add('missing_account', 'Give an account code (for example 5300)');
    else {
      const account = find(accounts, accountText);
      if (!account) add('unknown_account', `Unknown account ${shown(accountText)}`);
      else if (account.isHeader) add('header_account', `Account ${account.code} groups other accounts and takes no postings`);
      else if (account.archived) add('account_archived', `Account ${account.code} is archived`);
      else if (account.currency !== 'PKR') add('currency_mismatch', `Account ${account.code} is a USD account. Imports are PKR only: enter this entry in the entry form`);
      else work.account = account;
    }

    const debit = parseImportAmount(debitText);
    const credit = parseImportAmount(creditText);
    const amountProblem = (side: 'debit' | 'credit', raw: string, read: AmountRead): boolean => {
      if (read.ok) return false;
      add('bad_amount', read.reason === 'negative' ? `The ${side} "${shown(raw)}" must be more than zero. Use the other column for the other side` : `The ${side} "${shown(raw)}" is not a number with at most 2 decimals`);
      return true;
    };
    const debitBad = amountProblem('debit', debitText, debit);
    const creditBad = amountProblem('credit', creditText, credit);
    if (debit.ok) work.debit = debit.value;
    if (credit.ok) work.credit = credit.value;
    if (!debitBad && !creditBad) {
      const hasDebit = work.debit!.gt(0);
      const hasCredit = work.credit!.gt(0);
      if (hasDebit && hasCredit) add('both_sides', 'Give a debit or a credit (one of them, more than zero)');
      else if (!hasDebit && !hasCredit) add('no_side', 'Give a debit or a credit (one of them, more than zero)');
      else work.amountsOk = true;
    }

    if (projectText !== '') {
      const project = find(projects, projectText);
      if (!project || project.archived) add('unknown_project', `Project ${shown(projectText)} does not exist or is archived`);
      else work.project = project;
    }

    if (description.length > IMPORT_TEXT_MAX_LENGTH) add('text_too_long', `The description is longer than ${IMPORT_TEXT_MAX_LENGTH} characters`);
    return work;
  });

  // ---- entries
  const groups = new Map<string, RowWork[]>();
  for (const w of works) {
    if (w.ref === '') continue;
    const list = groups.get(w.ref);
    if (list) list.push(w);
    else groups.set(w.ref, [w]);
  }

  const existingByFingerprint = new Map<string, ImportExistingEntry>();
  for (const e of [...context.existing].sort((x, y) => x.number.localeCompare(y.number, 'en', { numeric: true }))) {
    if (e.status === 'rejected') continue;
    const fp = entryFingerprint(e);
    if (!existingByFingerprint.has(fp)) existingByFingerprint.set(fp, e);
  }
  const seenInFile = new Map<string, { ref: string; rows: number[] }>();

  const entries: ImportEntryResult[] = [];
  for (const [ref, group] of groups) {
    const rows = group.map((w) => w.row);
    const errors: ImportError[] = [];
    const add = (code: ImportEntryErrorCode, message: string) => errors.push({ code, message });

    if (group.length < 2) add('too_few_lines', `Entry ${shown(ref)} has ${group.length} line. An entry needs at least two lines`);
    if (group.length > IMPORT_MAX_LINES_PER_ENTRY) add('too_many_lines', `Entry ${shown(ref)} has ${group.length} lines. An entry can have at most ${IMPORT_MAX_LINES_PER_ENTRY}`);

    const dates = new Set(group.map((w) => w.date).filter((d): d is string => d !== null));
    if (dates.size > 1) add('mixed_header', `The lines of entry ${shown(ref)} have different dates (${rowsText(rows)}). One entry has one date`);
    else {
      const projectKeys = new Set(group.map((w) => (w.project ? w.project.id : w.projectText.toUpperCase())));
      if (projectKeys.size > 1) add('mixed_header', `The lines of entry ${shown(ref)} have different projects (${rowsText(rows)}). One entry has one project`);
    }

    const description = group.map((w) => w.description).find((d) => d !== '') ?? '';
    if (description === '') add('missing_description', `Give entry ${shown(ref)} a description (on any of its lines)`);

    let total = '';
    if (group.every((w) => w.amountsOk)) {
      const debits = group.reduce((t, w) => t.plus(w.debit!), ZERO);
      const credits = group.reduce((t, w) => t.plus(w.credit!), ZERO);
      total = money(debits);
      if (group.length >= 2 && !debits.eq(credits)) add('unbalanced_entry', `Entry ${shown(ref)}: debits ${groupedAmount(debits)} do not equal credits ${groupedAmount(credits)}`);
      else if (debits.gt(IMPORT_MAX_AMOUNT)) add('total_too_large', `Entry ${shown(ref)} totals more than ${groupedAmount(IMPORT_MAX_AMOUNT)}`);
    }

    const rowErrors = group.some((w) => w.errors.length > 0);
    if (!rowErrors && errors.length === 0) {
      const fingerprint = entryFingerprint({ date: group[0].date!, lines: group.map((w) => ({ accountCode: w.account!.code, debit: w.debit!, credit: w.credit! })) });
      const existing = existingByFingerprint.get(fingerprint);
      const earlier = seenInFile.get(fingerprint);
      if (existing) {
        add('duplicate_of_existing', `Same as ${existing.number} (${existing.status === 'posted' ? 'posted' : existing.status === 'pending_approval' ? 'waiting for approval' : existing.status} ${dayLabel(existing.date)}, ${groupedAmount(total)})`);
      } else if (earlier) {
        add('duplicate_in_file', `Same as entry ${shown(earlier.ref)} in this file (${rowsText(earlier.rows)})`);
      } else seenInFile.set(fingerprint, { ref, rows });
    }

    // the entry's errors stand on every row of it
    for (const w of group) for (const e of errors) w.errors.push({ ...e });
    const ready = !rowErrors && errors.length === 0;
    const first = group[0];
    entries.push({
      ref: cut(ref, ECHO_LENGTH),
      rows,
      date: group.every((w) => w.date !== null && w.date === first.date) ? first.date : null,
      projectCode: first.project ? first.project.code : null,
      projectId: first.project ? first.project.id : null,
      description: cut(description),
      total,
      ready,
      errors,
      lines: ready
        ? group.map((w) => ({
            row: w.row,
            accountId: w.account!.id,
            accountCode: w.account!.code,
            accountName: w.account!.name,
            description: w.description === '' ? null : w.description,
            debit: money(w.debit!),
            credit: money(w.credit!),
          }))
        : [],
    });
  }

  // an entry with any error is excluded as a whole: its clean rows say so
  const notReady = new Set(entries.filter((e) => !e.ready).map((e) => e.ref));
  for (const [ref, group] of groups) {
    if (!notReady.has(ref)) continue;
    for (const w of group) if (w.errors.length === 0) w.errors.push({ code: 'other_line_error', message: OTHER_LINE_MESSAGE });
  }

  const rows: ImportRowResult[] = works.map((w) => ({
    row: w.row,
    ref: cut(w.ref, ECHO_LENGTH),
    date: cut(w.dateText, ECHO_LENGTH),
    accountCode: cut(w.accountText, ECHO_LENGTH),
    accountName: find(accounts, w.accountText)?.name ?? null,
    description: cut(w.description),
    debit: displayAmount(w.debitText, w.debit),
    credit: displayAmount(w.creditText, w.credit),
    project: cut(w.projectText, ECHO_LENGTH),
    errors: w.errors,
    ready: w.errors.length === 0,
  }));

  const goodEntries = entries.filter((e) => e.ready);
  const goodRowCount = goodEntries.reduce((n, e) => n + e.rows.length, 0);
  const errorRowCount = rows.filter((r) => !r.ready).length;
  return {
    rows,
    entries,
    fileErrors: [],
    summary: { rowCount: rows.length, entryCount: entries.length, goodEntryCount: goodEntries.length, goodRowCount, errorRowCount },
  };
}

/** What the preview shows in an amount column: the two-decimal figure, '' for an empty or zero cell, the typed text when it is not a number. */
function displayAmount(typed: string, value: Decimal | null): string {
  if (value === null) return cut(cleanCellText(typed), ECHO_LENGTH);
  return value.gt(0) ? money(value) : '';
}

/* ------------------------------------------------------------------ the preview header and the commit */

/**
 * The (date, total) pairs to look up in the books before the final check for duplicates: one per entry that is ready when the file is
 * read with no existing entries, without repeats. The service finds the entries with that date and total that are not rejected
 * (a tiny set), hands them in as `existing` and reads the file again.
 */
export function existingLookupKeys(result: ImportParseResult): Array<{ date: string; total: string }> {
  const seen = new Set<string>();
  const keys: Array<{ date: string; total: string }> = [];
  for (const e of result.entries) {
    if (!e.ready || e.date === null) continue;
    const id = `${e.date}|${e.total}`;
    if (seen.has(id)) continue;
    seen.add(id);
    keys.push({ date: e.date, total: e.total });
  }
  return keys;
}

/** "12 rows, 4 good rows in 2 entries, 8 rows need fixing" (Example B). */
export function previewHeader(summary: ImportSummary): string {
  const parts = [plural(summary.rowCount, 'row')];
  parts.push(summary.goodRowCount > 0 ? `${plural(summary.goodRowCount, 'good row')} in ${plural(summary.goodEntryCount, 'entry', 'entries')}` : 'no good rows');
  if (summary.errorRowCount > 0) parts.push(`${plural(summary.errorRowCount, 'row')} ${summary.errorRowCount === 1 ? 'needs' : 'need'} fixing`);
  return parts.join(', ');
}

/** The label of the save button ("Save 4 good rows as drafts"), or null when there is nothing good to save. */
export function saveButtonLabel(summary: ImportSummary): string | null {
  if (summary.goodRowCount === 0) return null;
  return summary.goodRowCount === 1 ? 'Save 1 good row as a draft' : `Save ${summary.goodRowCount} good rows as drafts`;
}

/** The "also submit for approval" box of a multipart form: only "true" turns it on; "false", "" and nothing are off. Null = not understood. */
export function parseSubmitFlag(value: unknown): boolean | null {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (text === '' || text === 'false') return false;
  return text === 'true' ? true : null;
}

export interface ImportSkipped {
  ref: string;
  errors: ImportError[];
}

/**
 * What a commit does with a (re-)parsed file: the ready entries are saved, every other entry comes back as skipped with its distinct
 * problems. The commit parses the file again and ignores what the browser saw, so an entry that turned bad since the preview (a month
 * closed meanwhile, a duplicate saved by someone else) lands here.
 */
export function planCommit(result: ImportParseResult): { creatable: ImportEntryResult[]; skipped: ImportSkipped[] } {
  const creatable = result.entries.filter((e) => e.ready);
  const byRow = new Map(result.rows.map((r) => [r.row, r] as const));
  const skipped = result.entries
    .filter((e) => !e.ready)
    .map((e): ImportSkipped => {
      const errors: ImportError[] = [];
      for (const rowNumber of e.rows) {
        for (const err of byRow.get(rowNumber)?.errors ?? []) {
          if (err.code !== 'other_line_error' && !errors.some((x) => x.code === err.code && x.message === err.message)) errors.push(err);
        }
      }
      return { ref: e.ref, errors };
    });
  return { creatable, skipped };
}

/** The history note of an imported draft: "Imported from <file name> (batch <id>)". The name loses any folder part and control characters. */
export function importNote(fileName: string, batchId: string): string {
  const base = cleanCellText(fileName.split(/[\\/]/).pop() ?? '');
  return `Imported from ${base === '' ? 'a file' : cut(base, 120)} (batch ${batchId})`;
}

export interface ImportDraft {
  source: 'manual';
  /** `import:<batchId>`, with `purpose`, makes every (batch, entry) unique in the ledger. */
  sourceRef: string;
  /** `sheet:<ref>` */
  purpose: string;
  currency: 'PKR';
  date: string;
  description: string;
  projectId: string | null;
  note: string;
  lines: Array<{ accountId: string; description: string | null; debit: string; credit: string }>;
}

/** The draft to save for a ready entry. Throws when the entry is not ready (a bug in the caller: only ready entries are saved). */
export function importDraftOf(entry: ImportEntryResult, batch: { batchId: string; fileName: string }): ImportDraft {
  if (!entry.ready || entry.date === null) throw new RangeError(`Entry ${entry.ref} is not ready and cannot be saved`);
  return {
    source: 'manual',
    sourceRef: `import:${batch.batchId}`,
    purpose: `sheet:${entry.ref}`,
    currency: 'PKR',
    date: entry.date,
    description: entry.description,
    projectId: entry.projectId,
    note: importNote(batch.fileName, batch.batchId),
    lines: entry.lines.map((l) => ({ accountId: l.accountId, description: l.description, debit: l.debit, credit: l.credit })),
  };
}
