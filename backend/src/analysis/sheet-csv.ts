/**
 * The CSV export of the spreadsheet (Module 11, design 4.8, 5.1 endpoint 2; RECONCILIATION A.4, A.5, B8). Pure: no Nest, no Prisma,
 * no database. The service reads the rows exactly as the screen does, asks `ExportRecorder.begin` for the watermark line, calls
 * `buildSheetCsv` and then `ExportRecorder.record` (step-up, level check, audit and the row count for the large-export alert are the
 * recorder's business, not this file's).
 *
 * The file
 *   line 1   the watermark, one quoted cell (passed in: this file never builds it). Class CONFIDENTIAL for the sheet.
 *   [line 2  only for a USD display: the rate and its day, and that the last two columns are converted line by line]
 *   next     the header `date, entry, status, source, account_code, account, description, client_or_vendor, project, employee,
 *            currency, rate, debit, credit, base_debit, base_credit` (plus `display_debit_usd, display_credit_usd` for USD)
 *   then     one row per ledger line, CRLF after every row.
 *
 * Amounts: `debit` and `credit` are in the currency of the entry (the `currency` column says which); `base_debit` and `base_credit`
 * are PKR, the currency of the books. The file is in PKR unless the caller passes a USD display, which ADDS two converted columns and
 * states the rate (it never replaces the PKR columns and is never part of the file name).
 *
 * Text cells go through `csvText`: a cell that starts with = + - @ (or a full-width look-alike, or a tab or carriage return, even after
 * spaces) gets a leading apostrophe, so a description such as `=HYPERLINK("http://...")` can never run in a spreadsheet. Number cells go
 * through `csvNumber`: `-12500.00` stays a number. A cell is cut at 32,000 characters (a spreadsheet cell holds 32,767) and loses its
 * control characters. No byte-order mark is added here: the caller sends `CSV_BOM` in front, and only for the new exports, never for
 * `GET /ledger/export`.
 */
import { exportFileName, type ExportClass } from '../common/export/watermark';
import { toCsv, type CsvCell } from '../common/text-safety';
import { toDisplayAmount, type DisplayCurrency } from '../statements/rules/statement-usd';
import { sheetBadRequest } from './rules/sheet-rule-error';
import { SHEET_MAX_ROWS, groupedInt } from './rules/sheet-rows-rules';

/** The byte-order mark of the new CSV files (Excel then reads them as UTF-8). Added by the caller, in front of the CSV text. */
export const CSV_BOM = '\uFEFF';

/** The class of the sheet export: CONFIDENTIAL (statements and the audit log are HIGHLY CONFIDENTIAL). */
export const SHEET_EXPORT_CLASS: ExportClass = 'confidential';

/** A cell never holds more than this many characters. */
export const CSV_MAX_CELL_CHARS = 32_000;

/** The header of the file. */
export const SHEET_CSV_COLUMNS = [
  'date',
  'entry',
  'status',
  'source',
  'account_code',
  'account',
  'description',
  'client_or_vendor',
  'project',
  'employee',
  'currency',
  'rate',
  'debit',
  'credit',
  'base_debit',
  'base_credit',
] as const;

/** The two extra columns of a USD display, after the PKR columns. */
export const SHEET_CSV_USD_COLUMNS = ['display_debit_usd', 'display_credit_usd'] as const;

/** One ledger line as the file needs it. Amounts are decimal strings; the text fields may be null. */
export interface SheetCsvRow {
  /** The entry date, 'YYYY-MM-DD'. */
  date: string;
  entryNumber: string;
  /** The status the screen shows: draft, pending_approval, posted, rejected or reversed. */
  status: string;
  source: string;
  accountCode: string;
  accountName: string;
  /** The line description, else the entry's. */
  description: string | null;
  /** The client or vendor on the line. */
  partyName: string | null;
  /** The code of the project (not its name). */
  projectCode: string | null;
  /** The Emp-ID tagged on the line. */
  empId: string | null;
  currency: string;
  /** PKR per 1 unit of the entry currency, six decimals. */
  exchangeRate: string;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
}

export interface SheetCsvOptions {
  /** The first line of the file, built by the export recorder. */
  watermark: string;
  /** Only when the person asked for USD: one saved rate. PKR (or missing) gives the PKR file. */
  display?: DisplayCurrency;
}

// eslint-disable-next-line no-control-regex
const STRIPPED_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** A text cell: control characters removed (a tab, a line feed and a carriage return stay), cut at `CSV_MAX_CELL_CHARS`. */
function text(value: string | null | undefined): CsvCell {
  let v = String(value ?? '').replace(STRIPPED_CONTROLS, '');
  if (v.length > CSV_MAX_CELL_CHARS) {
    v = v.slice(0, CSV_MAX_CELL_CHARS);
    // never end on half of a surrogate pair
    const last = v.charCodeAt(v.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) v = v.slice(0, -1);
  }
  return { text: v };
}

/** A number cell: a plain signed amount stays a number ("-12500.00"); anything else is neutralised like text. */
const amount = (value: string | null | undefined): CsvCell => ({ number: value });

/** The note line of a USD file: the rate, its day, and how the converted columns are made. */
export function usdNoteLine(display: DisplayCurrency): string {
  const day = display.rateDate === null ? '' : ` (rate of ${display.rateDate})`;
  return `Amounts are PKR. The last two columns are converted to USD at ${display.rate} PKR per USD${day}, line by line, so their sum can differ from the converted total by a few cents.`;
}

/**
 * The CSV text of a set of rows (no byte-order mark). An empty set gives the watermark line and the header only. More than 20,000 rows
 * is refused with 400 `too_many_rows` (the service counts first and answers before it reads that many; this is the second lock).
 */
export function buildSheetCsv(rows: readonly SheetCsvRow[], options: SheetCsvOptions): string {
  if (rows.length > SHEET_MAX_ROWS) {
    throw sheetBadRequest('too_many_rows', `This export has ${groupedInt(rows.length)} lines. Narrow the dates so it has at most ${groupedInt(SHEET_MAX_ROWS)}`, { total: rows.length });
  }
  const usd = options.display !== undefined && options.display.currency === 'USD' ? options.display : null;

  const lines: CsvCell[][] = [[text(options.watermark)]];
  if (usd !== null) lines.push([text(usdNoteLine(usd))]);
  lines.push([...SHEET_CSV_COLUMNS, ...(usd !== null ? SHEET_CSV_USD_COLUMNS : [])]);

  for (const r of rows) {
    lines.push([
      text(r.date),
      text(r.entryNumber),
      text(r.status),
      text(r.source),
      text(r.accountCode),
      text(r.accountName),
      text(r.description),
      text(r.partyName),
      text(r.projectCode),
      text(r.empId),
      text(r.currency),
      text(r.exchangeRate),
      amount(r.debit),
      amount(r.credit),
      amount(r.baseDebit),
      amount(r.baseCredit),
      ...(usd !== null ? [amount(toDisplayAmount(r.baseDebit, usd)), amount(toDisplayAmount(r.baseCredit, usd))] : []),
    ]);
  }
  return toCsv(lines);
}

/** The text a download carries: the byte-order mark, then the CSV. */
export function withBom(csv: string): string {
  return `${CSV_BOM}${csv}`;
}

/**
 * The file name: `ledger-sheet-2026-11-01-2026-11-30-CONFIDENTIAL.csv`. Only the two days of the request (or "start" and "end" when
 * one is open) and the class word; no currency, no name, nothing a person typed.
 */
export function sheetCsvFileName(from: string | null, to: string | null): string {
  return exportFileName('ledger-sheet', [from ?? 'start', to ?? 'end'], SHEET_EXPORT_CLASS, 'csv');
}
