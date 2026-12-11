/**
 * Text safety for files and mails (shared design 4.1). Pure, no Nest and no database.
 *
 *  - escapeHtml: text going into an HTML mail or a printable page.
 *  - csvText / csvNumber / csvRow / toCsv: cells going into a CSV file. A text cell is quoted when needed and can never be run
 *    as a spreadsheet formula (CSV injection); a number cell such as "-1250.00" stays a number.
 *
 * Every earlier copy of these helpers (payroll, payslips, tasks mail, finance export and documents, auth, activity alerts)
 * is a strict subset of this behaviour: a formula character that follows leading spaces, control characters, invisible
 * format characters or Unicode spaces is neutralised as well, and so are its full-width look-alikes.
 */

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** & < > " '  ->  &amp; &lt; &gt; &quot; &#39;. A missing value gives an empty string. */
export function escapeHtml(value: string | null | undefined): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/**
 * What a spreadsheet may skip before a formula: any white space (no-break space, byte-order mark, ...), a control character (C0,
 * DEL, C1), an invisible format character (zero-width space, direction marks, ...) or a Unicode space or line separator.
 */
const SKIPPED_BEFORE_FORMULA = /[\s\p{Cc}\p{Cf}\p{Z}]/u;

/**
 * The characters that start a formula: = + - @, their full-width look-alikes (U+FF1D U+FF0B U+FF0D U+FF20, which a spreadsheet may read
 * as the ASCII ones after normalising the text) and the Unicode minus sign (U+2212). All are treated like their ASCII twins.
 */
const FORMULA_STARTS = new Set(['=', '+', '-', '@', '\uFF1D', '\uFF0B', '\uFF0D', '\uFF20', '\u2212']);

/**
 * True when a spreadsheet could read the cell as a formula: it starts with = + - @ (or a look-alike above), also after leading
 * spaces, control characters, invisible format characters or Unicode spaces (spreadsheets skip some of those), or it starts with
 * a tab or a carriage return. This is the one formula guard of every CSV file.
 */
export function startsLikeFormula(text: string): boolean {
  const first = text.charCodeAt(0);
  if (first === 0x09 || first === 0x0d) return true;
  for (const char of text) {
    if (FORMULA_STARTS.has(char)) return true;
    if (!SKIPPED_BEFORE_FORMULA.test(char)) return false;
  }
  return false;
}

/** A TEXT cell: formula-safe (a leading apostrophe), then quoted when it holds a comma, a quote or a line break. Missing gives empty. */
export function csvText(value: string | null | undefined): string {
  let v = String(value ?? '');
  if (startsLikeFormula(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** A signed decimal with at most two decimals. */
const PLAIN_NUMBER = /^-?\d+(\.\d{1,2})?$/;

/**
 * A NUMBER cell: "-1250.00", "1250.00" and "0.00" are written as they are (a negative amount stays a number, not a formula).
 * Anything else is not a number and falls back to csvText, so "-abc" or "=1" are neutralised.
 */
export function csvNumber(value: string | null | undefined): string {
  const v = String(value ?? '');
  return PLAIN_NUMBER.test(v) ? v : csvText(v);
}

/** One cell of a row: a plain string (text), or tagged as text or as a number. */
export type CsvCell = string | null | undefined | { text: string | null | undefined } | { number: string | null | undefined };

/** One row, cells separated by commas, no line ending. A plain string cell is a text cell. */
export function csvRow(cells: readonly CsvCell[]): string {
  return cells
    .map((cell) => {
      if (cell === null || cell === undefined || typeof cell === 'string') return csvText(cell);
      return 'number' in cell ? csvNumber(cell.number) : csvText(cell.text);
    })
    .join(',');
}

/**
 * Rows to a file body: CRLF after every row (so the last row ends with CRLF too). No rows gives an empty string.
 * No byte-order mark is added here; the new exports that want one add it in front.
 */
export function toCsv(rows: ReadonlyArray<readonly CsvCell[]>): string {
  return rows.map((row) => `${csvRow(row)}\r\n`).join('');
}

/** The old name, kept for existing imports. */
export const csvCell = csvText;
