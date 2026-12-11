/**
 * What the CSV import needs around the file itself (Module 11, task B3c). Pure: no Nest, no Prisma, no database.
 *
 *   sniffNonCsv         the content of an upload, not its name or its declared type: a file that is a picture, a PDF, an archive, a
 *                       web page or mostly control bytes is not a CSV, whatever the browser called it
 *   safeImportFileName  the name kept in the history note, the audit row and the answer: no folder, no control or direction
 *                       characters, no markup characters, at most 80 characters
 *   uploadProblem       an upload that broke the multipart limits (too big, two files, a wrong field) as the house error
 *   duplicateOfExistingError  the one sentence of "same as an entry already in the books", also used at save time, under the lock
 *   importErrorOfRefusal      a refusal of the ledger while one entry was being saved, as an import error the preview also uses
 *   importAuditDetails  the details of the audit row `finance.sheet.imported`: numbers and counts, never the cells of the file
 *
 * No character with a code above 126 is written in this file: characters are tested by their code number.
 */
import { TextDecoder } from 'node:util';
import { dayLabel, groupedAmount, monthLabel } from '../../statements/rules/statement-labels';
import { EXCEL_MESSAGE, IMPORT_MAX_BYTES, cleanCellText, type ImportError, type ImportErrorCode } from './sheet-import-rules';

/* ------------------------------------------------------------------ the content of an upload */

export const NOT_CSV_MESSAGE = 'This is not a CSV text file. Save the data as CSV (UTF-8) first';

/** How many bytes at the start of a file are looked at for control bytes. */
const SAMPLE_BYTES = 8192;

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean => signature.every((b, i) => bytes[i] === b);

/** The first bytes of the formats people pick by mistake. A zip container (xlsx, docx) and an old Excel file are in `decodeImportFile` too. */
const BINARY_SIGNATURES: ReadonlyArray<{ name: string; bytes: readonly number[] }> = [
  { name: 'zip', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { name: 'zip', bytes: [0x50, 0x4b, 0x05, 0x06] },
  { name: 'zip', bytes: [0x50, 0x4b, 0x07, 0x08] },
  { name: 'old office', bytes: [0xd0, 0xcf, 0x11, 0xe0] },
  { name: 'pdf', bytes: [0x25, 0x50, 0x44, 0x46] },
  { name: 'png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { name: 'jpeg', bytes: [0xff, 0xd8, 0xff] },
  { name: 'gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { name: 'gzip', bytes: [0x1f, 0x8b] },
  { name: '7z', bytes: [0x37, 0x7a, 0xbc, 0xaf] },
  { name: 'rar', bytes: [0x52, 0x61, 0x72, 0x21] },
  { name: 'executable', bytes: [0x4d, 0x5a, 0x90, 0x00] },
];

/** True when the text at the start of the file (after a byte-order mark and blanks) begins like a web page or an XML file. */
function looksLikeMarkup(bytes: Uint8Array): boolean {
  let i = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
  if (bytes[i] !== 0x3c) return false; // '<'
  const head = Buffer.from(bytes.subarray(i, i + 16)).toString('latin1').toLowerCase();
  return head.startsWith('<?xml') || head.startsWith('<html') || head.startsWith('<!doctype') || head.startsWith('<worksheet') || head.startsWith('<workbook');
}

/**
 * Whether the bytes of an upload cannot be a CSV text file: a known binary signature, a web page or an XML file, or a first few
 * kilobytes where at least 8 bytes and more than 2 in 100 are control bytes (a CSV has tabs and line breaks, nothing else below a
 * space). Returns the file error to answer, or null when the bytes may be text (the real checks - UTF-8, columns, rows - follow). A
 * file is judged by what is in it, never by its name or by the type the browser declared. A file that starts with a UTF-16 byte-order
 * mark is left to `decodeImportFile`, which tells the person to save it as UTF-8 (the right advice for Excel's "Unicode text").
 */
export function sniffNonCsv(bytes: Uint8Array): ImportError | null {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return null;
  for (const signature of BINARY_SIGNATURES) {
    if (startsWith(bytes, signature.bytes)) return { code: 'excel_not_supported', message: signature.name === 'zip' || signature.name === 'old office' ? EXCEL_MESSAGE : NOT_CSV_MESSAGE };
  }
  if (looksLikeMarkup(bytes)) return { code: 'excel_not_supported', message: NOT_CSV_MESSAGE };
  const sample = Math.min(bytes.length, SAMPLE_BYTES);
  let control = 0;
  for (let i = 0; i < sample; i++) {
    const b = bytes[i];
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) control++;
  }
  if (control >= 8 && control * 50 > sample) return { code: 'excel_not_supported', message: NOT_CSV_MESSAGE };
  return null;
}

/* ------------------------------------------------------------------ the file name */

export const IMPORT_FILE_NAME_MAX = 80;
export const IMPORT_FILE_NAME_FALLBACK = 'import.csv';

/** Marks that are removed from a name: zero-width and direction marks (200B to 200F), the word joiner block (2060 to 2064) and the byte-order mark. */
function isInvisible(code: number): boolean {
  return (code >= 0x200b && code <= 0x200f) || (code >= 0x2060 && code <= 0x2064) || code === 0xfeff;
}

/**
 * Browsers send the name as UTF-8 but some servers read the bytes as Latin-1 (every accented letter becomes two odd characters). When
 * the text reads as valid UTF-8 after the reverse step it is that; otherwise it is kept as it is.
 */
export function repairUploadName(raw: string): string {
  let highOnly = true;
  let anyHigh = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c > 0xff) {
      highOnly = false;
      break;
    }
    if (c > 0x7f) anyHigh = true;
  }
  if (!highOnly || !anyHigh) return raw;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(raw, 'latin1'));
  } catch {
    return raw;
  }
}

/**
 * The name of an uploaded file as it may be kept and shown: the part after the last folder separator, control characters and
 * direction or zero-width marks removed, the characters that mean markup or a wildcard (< > : * ? " |) replaced with an underscore,
 * runs of dots squeezed, at most 80 characters (never cut inside a character). A name with nothing left is "import.csv".
 */
export function safeImportFileName(raw: unknown): string {
  if (typeof raw !== 'string') return IMPORT_FILE_NAME_FALLBACK;
  const lastPart = repairUploadName(raw).split(/[\\/]/).pop() ?? '';
  const withoutInvisible = Array.from(lastPart)
    .filter((ch) => !isInvisible(ch.codePointAt(0) as number))
    .join('');
  const name = cleanCellText(withoutInvisible)
    .replace(/[<>:*?"|]/g, '_')
    .replace(/\.{2,}/g, '.')
    .trim();
  if (name === '') return IMPORT_FILE_NAME_FALLBACK;
  const characters = Array.from(name);
  return characters.length > IMPORT_FILE_NAME_MAX ? characters.slice(0, IMPORT_FILE_NAME_MAX).join('').trim() || IMPORT_FILE_NAME_FALLBACK : name;
}

/* ------------------------------------------------------------------ an upload that broke the limits */

/** The code of an upload problem that is not a problem of the file's content (the contract's import codes do not name it). */
export const BAD_UPLOAD = 'bad_upload';

export interface UploadProblem {
  status: 400 | 413;
  code: ImportErrorCode | typeof BAD_UPLOAD;
  message: string;
  /** Present for the problems that are also file errors (the same list a broken file carries). */
  errors?: ImportError[];
}

const MB = IMPORT_MAX_BYTES / (1024 * 1024);

/**
 * The answer for an error the multipart reader raised, from the status it was given and its message. Too big is 413 `file_too_large`; a
 * second file, a file in a field that is not `file`, too many fields, a value that is too long, a body that ends too soon: 400
 * `bad_upload` with a plain sentence (the reader's own words are never sent back, they can carry the sender's text). Anything else
 * that went wrong while reading the upload is a 400 `bad_upload` too: the body of a request is the sender's input, not a server fault.
 */
export function uploadProblem(status: number | null, message: string): UploadProblem {
  const text = message.toLowerCase();
  if (status === 413 || text.includes('file too large')) {
    const error: ImportError = { code: 'file_too_large', message: `The file is larger than ${MB} MB` };
    return { status: 413, code: 'file_too_large', message: error.message, errors: [error] };
  }
  const bad = (sentence: string): UploadProblem => ({ status: 400, code: BAD_UPLOAD, message: sentence });
  if (text.includes('too many files')) return bad('Send one CSV file at a time');
  if (text.includes('unexpected file field') || text.includes('unexpected field')) return bad('Send the file in the field named "file"');
  if (text.includes('too many parts') || text.includes('too many fields')) return bad('The upload has more parts than the import takes: one file and the "submit" box');
  if (text.includes('field value too long') || text.includes('field name too long')) return bad('A field of the upload is too long');
  return bad('The upload could not be read. Choose the CSV file again');
}

/* ------------------------------------------------------------------ the errors of one entry that is being saved */

/**
 * "Same as JE-2026-0042 (posted 3 Nov 2026, 15,000.00)": the words of the preview for an entry that is already in the books. The
 * same sentence is used at save time, where the check is made again under the lock; a unit test keeps the two in step.
 */
export function duplicateOfExistingError(existing: { number: string; status: string; date: string }, total: string): ImportError {
  const state = existing.status === 'posted' ? 'posted' : existing.status === 'pending_approval' ? 'waiting for approval' : existing.status;
  return { code: 'duplicate_of_existing', message: `Same as ${existing.number} (${state} ${dayLabel(existing.date)}, ${groupedAmount(total)})` };
}

/** The codes of the ledger's own refusals that are also import codes (same words for the same problem in the preview and at save time). */
const SAVE_TIME_CODES = ['period_closed', 'period_closing', 'unknown_account', 'account_archived', 'header_account', 'currency_mismatch', 'unknown_project', 'unbalanced_entry'] as const;
type SaveTimeCode = (typeof SAVE_TIME_CODES)[number];
const isSaveTimeCode = (code: string | undefined): code is SaveTimeCode => code !== undefined && (SAVE_TIME_CODES as readonly string[]).includes(code);

/**
 * The import error for a refusal the ledger gave while one entry was being saved (a month closed or an account archived after the
 * file was read). A code the preview also uses keeps its code (a closed month in the preview's words); any other refusal becomes
 * `other_line_error` with the ledger's own plain sentence, so the entry is listed as skipped instead of stopping the whole commit.
 */
export function importErrorOfRefusal(code: string | undefined, message: string, entryDate: string): ImportError {
  if (code === 'period_closed') return { code, message: `${monthLabel(entryDate.slice(0, 7))} is closed. Ask the Director to reopen it` };
  if (code === 'period_closing') return { code, message: `${monthLabel(entryDate.slice(0, 7))} is waiting for its close approval. New entries wait until the close is approved or rejected` };
  if (isSaveTimeCode(code)) return { code, message: message.slice(0, 300) };
  return { code: 'other_line_error', message: message.slice(0, 300) };
}

/* ------------------------------------------------------------------ the audit row */

/** At most this many entry numbers and references are named in the audit row; the counts are always exact. */
export const AUDIT_LIST_LIMIT = { created: 1000, skipped: 200 } as const;

export interface ImportAuditInput {
  fileName: string;
  sha256: string;
  rows: number;
  entries: number;
  created: readonly string[];
  skipped: readonly string[];
  submit: boolean;
  /** True when the commit stopped on an unexpected error after saving some entries. */
  incomplete?: boolean;
}

/** The longest file name or entry reference the audit row keeps. */
export const AUDIT_TEXT_MAX = 80;

/**
 * A name or a reference as the audit row keeps it: control, line-break, direction and zero-width characters removed (the same cleaning
 * as the cells of the file), at most 80 characters (never cut inside a character). Text from a file is the sender's own: it must not be
 * able to carry a line break or a hidden mark into the audit log or into a CSV made from it.
 */
export function auditText(raw: string): string {
  const clean = cleanCellText(raw);
  const characters = Array.from(clean);
  return characters.length > AUDIT_TEXT_MAX ? characters.slice(0, AUDIT_TEXT_MAX).join('').trim() : clean;
}

/**
 * The details of the audit row `finance.sheet.imported`: the file name (cleaned), its SHA-256, the row and entry counts, the numbers of
 * the drafts that were made, the references of the entries that were skipped (cleaned and cut like the file name) and whether they were
 * submitted. Never a description, an amount, an account or a project of the file.
 */
export function importAuditDetails(input: ImportAuditInput): Record<string, string | number | boolean | string[]> {
  return {
    fileName: auditText(input.fileName),
    sha256: input.sha256,
    rows: input.rows,
    entries: input.entries,
    created: input.created.slice(0, AUDIT_LIST_LIMIT.created) as string[],
    createdCount: input.created.length,
    skipped: input.skipped.slice(0, AUDIT_LIST_LIMIT.skipped).map(auditText),
    skippedCount: input.skipped.length,
    submit: input.submit,
    ...(input.incomplete ? { incomplete: true } : {}),
  };
}
