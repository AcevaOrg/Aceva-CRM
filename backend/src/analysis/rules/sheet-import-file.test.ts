import { describe, expect, it } from 'vitest';
import {
  AUDIT_LIST_LIMIT,
  AUDIT_TEXT_MAX,
  BAD_UPLOAD,
  IMPORT_FILE_NAME_FALLBACK,
  IMPORT_FILE_NAME_MAX,
  NOT_CSV_MESSAGE,
  auditText,
  duplicateOfExistingError,
  importAuditDetails,
  importErrorOfRefusal,
  repairUploadName,
  safeImportFileName,
  sniffNonCsv,
  uploadProblem,
} from './sheet-import-file';
import { EXCEL_MESSAGE, parseSheetImport, type ImportContext } from './sheet-import-rules';

/* Characters that are hard to type are built from their code, so no editor or tool can turn them into something else. */
const ch = (...codes: number[]): string => String.fromCodePoint(...codes);
const bytesOf = (...values: number[]): Uint8Array => Uint8Array.from(values);
const ascii = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));

describe('sniffNonCsv: the content decides, not the name or the declared type', () => {
  it('a zip container (xlsx, docx) and an old Excel file get the Excel sentence', () => {
    expect(sniffNonCsv(bytesOf(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00))).toEqual({ code: 'excel_not_supported', message: EXCEL_MESSAGE });
    expect(sniffNonCsv(bytesOf(0x50, 0x4b, 0x05, 0x06))).toEqual({ code: 'excel_not_supported', message: EXCEL_MESSAGE });
    expect(sniffNonCsv(bytesOf(0x50, 0x4b, 0x07, 0x08))).toEqual({ code: 'excel_not_supported', message: EXCEL_MESSAGE });
    expect(sniffNonCsv(bytesOf(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1))).toEqual({ code: 'excel_not_supported', message: EXCEL_MESSAGE });
  });

  it.each([
    ['a PDF', ascii('%PDF-1.7\n%')],
    ['a PNG', bytesOf(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)],
    ['a JPEG', bytesOf(0xff, 0xd8, 0xff, 0xe0)],
    ['a GIF', ascii('GIF89a')],
    ['a gzip file', bytesOf(0x1f, 0x8b, 0x08)],
    ['a 7z archive', bytesOf(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)],
    ['a RAR archive', ascii('Rar!')],
    ['a program', bytesOf(0x4d, 0x5a, 0x90, 0x00, 0x03)],
    ['an XML file', ascii('<?xml version="1.0"?><Workbook/>')],
    ['an XML file after a byte-order mark and a blank line', Uint8Array.from([0xef, 0xbb, 0xbf, 0x0a, ...ascii('<?XML version="1.0"?>')])],
    ['a web page', ascii('  <!DOCTYPE html><html>')],
    ['a web page without a type line', ascii('<html><body><table>')],
  ])('%s is "not a CSV text file"', (_name, bytes) => {
    expect(sniffNonCsv(bytes)).toEqual({ code: 'excel_not_supported', message: NOT_CSV_MESSAGE });
    expect(NOT_CSV_MESSAGE).toContain('CSV (UTF-8)');
  });

  it('a first block that is mostly control bytes is not text', () => {
    const noise = new Uint8Array(400).map((_, i) => (i % 3 === 0 ? 0x01 : 0x41));
    expect(sniffNonCsv(noise)?.code).toBe('excel_not_supported');
  });

  it('a UTF-16 file (byte-order mark first) is left to the decoder, which says "save it as UTF-8"', () => {
    expect(sniffNonCsv(bytesOf(0xff, 0xfe, 0x72, 0x00, 0x65, 0x00, 0x66, 0x00))).toBeNull();
    expect(sniffNonCsv(bytesOf(0xfe, 0xff, 0x00, 0x72))).toBeNull();
  });

  it('a few control bytes in a tiny file are not enough to call it binary (fewer than 8)', () => {
    expect(sniffNonCsv(bytesOf(0x41, 0x07, 0x07, 0x41))).toBeNull();
    expect(sniffNonCsv(bytesOf(...Array.from({ length: 8 }, () => 0x01), 0x41, 0x41))?.code).toBe('excel_not_supported');
  });

  it('a CSV is text: a header, tabs, CRLF, a byte-order mark, Urdu text', () => {
    expect(sniffNonCsv(ascii('ref,date,account,description,debit,credit\r\nA1,2026-11-18,5300,x\ty,15000,\r\n'))).toBeNull();
    expect(sniffNonCsv(Uint8Array.from([0xef, 0xbb, 0xbf, ...ascii('ref,date\n')]))).toBeNull();
    expect(sniffNonCsv(ascii(`ref,description\nA1,${ch(0x0627, 0x0631, 0x062f, 0x0648)}\n`))).toBeNull();
  });

  it('a few stray control bytes in a long file are the import rules business (they become spaces), not a binary file', () => {
    const text = `ref,description\n${'A1,plain text row\n'.repeat(200)}`;
    const bytes = Uint8Array.from([...ascii(text)]);
    bytes[40] = 0x07;
    bytes[90] = 0x1b;
    expect(sniffNonCsv(bytes)).toBeNull();
  });

  it('an empty input and one that starts with other letters are not judged here', () => {
    expect(sniffNonCsv(new Uint8Array(0))).toBeNull();
    expect(sniffNonCsv(ascii('PK,this,is,a,header\n'))).toBeNull();
    expect(sniffNonCsv(ascii('<note>no</note>'))).toBeNull();
  });
});

describe('safeImportFileName', () => {
  it('keeps a plain name', () => {
    expect(safeImportFileName('november-journal.csv')).toBe('november-journal.csv');
    expect(safeImportFileName('Journal 2026 (final).csv')).toBe('Journal 2026 (final).csv');
  });

  it('drops any folder part, with either separator', () => {
    expect(safeImportFileName('C:\\Users\\me\\Desktop\\books.csv')).toBe('books.csv');
    expect(safeImportFileName('/etc/passwd')).toBe('passwd');
    expect(safeImportFileName('..\\..\\..\\windows\\win.ini')).toBe('win.ini');
    expect(safeImportFileName('a/b\\c/d.csv')).toBe('d.csv');
    expect(safeImportFileName('folder/')).toBe(IMPORT_FILE_NAME_FALLBACK);
  });

  it('removes control characters, line breaks, direction marks and zero-width marks', () => {
    const rlo = ch(0x202e);
    const name = `evil${rlo}vsc.exe${ch(0x200b)}${ch(0x200f)}${ch(0xfeff)}${ch(0x0007)}\r\nX.csv`;
    const out = safeImportFileName(name);
    for (const code of [0x202e, 0x200b, 0x200f, 0xfeff, 0x0007, 0x000d, 0x000a]) expect(out.includes(ch(code))).toBe(false);
    expect(out.endsWith('X.csv')).toBe(true);
  });

  it('replaces markup and wildcard characters and squeezes runs of dots', () => {
    expect(safeImportFileName('<script>alert(1)</script>.csv')).toBe('script_.csv'); // "/" ends the folder part first
    expect(safeImportFileName('<b>bold<i>.csv')).toBe('_b_bold_i_.csv');
    expect(safeImportFileName('a*b?c"d|e:f.csv')).toBe('a_b_c_d_e_f.csv');
    expect(safeImportFileName('a....b.csv')).toBe('a.b.csv');
    expect(safeImportFileName('..')).toBe('.');
  });

  it('is at most 80 characters and never cuts inside a character', () => {
    const long = `${'x'.repeat(200)}.csv`;
    expect(Array.from(safeImportFileName(long)).length).toBe(IMPORT_FILE_NAME_MAX);
    const emoji = ch(0x1f600).repeat(100);
    const out = safeImportFileName(emoji);
    expect(Array.from(out).length).toBe(IMPORT_FILE_NAME_MAX);
    expect(out.includes(ch(0xfffd))).toBe(false);
  });

  it('falls back to import.csv when nothing is left, or when the value is not text', () => {
    expect(safeImportFileName('')).toBe(IMPORT_FILE_NAME_FALLBACK);
    expect(safeImportFileName('   ')).toBe(IMPORT_FILE_NAME_FALLBACK);
    expect(safeImportFileName(`${ch(0x202e)}${ch(0x200b)}`)).toBe(IMPORT_FILE_NAME_FALLBACK);
    expect(safeImportFileName(undefined)).toBe(IMPORT_FILE_NAME_FALLBACK);
    expect(safeImportFileName(42)).toBe(IMPORT_FILE_NAME_FALLBACK);
    expect(safeImportFileName(null)).toBe(IMPORT_FILE_NAME_FALLBACK);
  });

  it('a name that is only a formula is kept as text (it is never run: the CSV export neutralises it)', () => {
    expect(safeImportFileName('=HYPERLINK("x").csv')).toBe('=HYPERLINK(_x_).csv');
  });

  it('repairs a UTF-8 name that arrived read as Latin-1, and leaves everything else alone', () => {
    const accented = ch(0x00e9, 0x00e9);
    const mojibake = Buffer.from(accented, 'utf8').toString('latin1');
    expect(mojibake).not.toBe(accented);
    expect(repairUploadName(mojibake)).toBe(accented);
    expect(repairUploadName(accented)).toBe(accented); // 0xE9 0xE9 is not valid UTF-8 once reversed: kept as it is
    expect(repairUploadName('plain.csv')).toBe('plain.csv');
    expect(repairUploadName(ch(0x0627, 0x0631))).toBe(ch(0x0627, 0x0631));
  });
});

describe('uploadProblem', () => {
  it('too big is 413 file_too_large with the same errors list a broken file carries', () => {
    const p = uploadProblem(413, 'File too large');
    expect(p).toEqual({ status: 413, code: 'file_too_large', message: 'The file is larger than 2 MB', errors: [{ code: 'file_too_large', message: 'The file is larger than 2 MB' }] });
    expect(uploadProblem(null, 'File too large').status).toBe(413);
  });

  it('a second file, a wrong field, too many parts, a long value: 400 bad_upload with a plain sentence', () => {
    expect(uploadProblem(400, 'Too many files')).toEqual({ status: 400, code: BAD_UPLOAD, message: 'Send one CSV file at a time' });
    expect(uploadProblem(400, 'Unexpected file field - other').message).toBe('Send the file in the field named "file"');
    expect(uploadProblem(400, 'Too many parts').message).toContain('one file');
    expect(uploadProblem(400, 'Too many fields').message).toContain('one file');
    expect(uploadProblem(400, 'Field value too long - submit').message).toBe('A field of the upload is too long');
  });

  it('anything else the reader raised is a 400 too, and the reader\'s own words (the sender\'s text) are not sent back', () => {
    const p = uploadProblem(400, 'Multipart: Unexpected end of form');
    expect(p).toEqual({ status: 400, code: BAD_UPLOAD, message: 'The upload could not be read. Choose the CSV file again' });
    expect(uploadProblem(null, 'Error: <script>alert(1)</script>').message).not.toContain('script');
  });
});

describe('duplicateOfExistingError: the words of the preview, kept in step', () => {
  const context: ImportContext = {
    accounts: [
      { id: 'a1', code: '5300', name: 'Software', currency: 'PKR' },
      { id: 'a2', code: '1100', name: 'Bank', currency: 'PKR' },
    ],
    projects: [],
    closedMonths: [],
    closingMonths: [],
    existing: [],
  };
  const file = 'ref,date,account,description,debit,credit\nA1,2026-11-18,5300,Internet,15000,\nA1,2026-11-18,1100,Internet,,15000\n';

  it.each(['posted', 'pending_approval', 'draft'])('says what the preview says for an existing %s entry', (status) => {
    const existing = { number: 'JE-2026-0042', date: '2026-11-18', status, lines: [{ accountCode: '5300', debit: '15000', credit: '0' }, { accountCode: '1100', debit: '0', credit: '15000' }] };
    const result = parseSheetImport(file, { ...context, existing: [existing] });
    const fromRules = result.rows[0].errors.find((e) => e.code === 'duplicate_of_existing');
    expect(fromRules).toBeDefined();
    expect(duplicateOfExistingError({ number: 'JE-2026-0042', status, date: '2026-11-18' }, '15000.00')).toEqual(fromRules);
  });

  it('reads as the design says: "Same as JE-2026-0042 (posted 3 Nov 2026, 15,000.00)"', () => {
    expect(duplicateOfExistingError({ number: 'JE-2026-0042', status: 'posted', date: '2026-11-03' }, '15000.00').message).toBe('Same as JE-2026-0042 (posted 3 Nov 2026, 15,000.00)');
  });
});

describe('importErrorOfRefusal: a refusal while one entry is being saved', () => {
  it('a closed month keeps its code and the preview\'s words, not the ledger\'s "2026-10"', () => {
    expect(importErrorOfRefusal('period_closed', '2026-10 is closed. Ask the Director to reopen it.', '2026-10-15')).toEqual({ code: 'period_closed', message: 'October 2026 is closed. Ask the Director to reopen it' });
    expect(importErrorOfRefusal('period_closing', 'x', '2026-09-02').message).toContain('September 2026 is waiting for its close approval');
  });

  it('codes the preview also has are kept with the ledger\'s sentence', () => {
    for (const code of ['unknown_account', 'account_archived', 'header_account', 'currency_mismatch', 'unknown_project', 'unbalanced_entry']) {
      expect(importErrorOfRefusal(code, 'a plain sentence', '2026-11-18')).toEqual({ code, message: 'a plain sentence' });
    }
  });

  it('any other refusal is other_line_error with the ledger\'s sentence; the sentence is capped', () => {
    expect(importErrorOfRefusal('no_eligible_approver', 'Nobody is senior enough', '2026-11-18')).toEqual({ code: 'other_line_error', message: 'Nobody is senior enough' });
    expect(importErrorOfRefusal(undefined, 'x'.repeat(1000), '2026-11-18').message.length).toBe(300);
  });
});

describe('importAuditDetails: numbers and counts, never the cells', () => {
  const base = { fileName: 'november.csv', sha256: 'a'.repeat(64), rows: 12, entries: 6, created: ['JE-2026-0073', 'JE-2026-0074'], skipped: ['A2', 'A3', 'A4', 'A6'], submit: false };

  it('has exactly the documented keys', () => {
    expect(importAuditDetails(base)).toEqual({
      fileName: 'november.csv',
      sha256: 'a'.repeat(64),
      rows: 12,
      entries: 6,
      created: ['JE-2026-0073', 'JE-2026-0074'],
      createdCount: 2,
      skipped: ['A2', 'A3', 'A4', 'A6'],
      skippedCount: 4,
      submit: false,
    });
  });

  it('caps the two lists and keeps the counts exact; an unfinished commit says so', () => {
    const created = Array.from({ length: 2500 }, (_, i) => `JE-2026-${String(i + 1).padStart(4, '0')}`);
    const skipped = Array.from({ length: 700 }, (_, i) => `R${i}`);
    const details = importAuditDetails({ ...base, created, skipped, submit: true, incomplete: true });
    expect((details.created as string[]).length).toBe(AUDIT_LIST_LIMIT.created);
    expect((details.skipped as string[]).length).toBe(AUDIT_LIST_LIMIT.skipped);
    expect(details.createdCount).toBe(2500);
    expect(details.skippedCount).toBe(700);
    expect(details.submit).toBe(true);
    expect(details.incomplete).toBe(true);
  });

  it('review fix F7: the file name and every skipped reference are kept in a cleaned form (no control or hidden characters, at most 80 characters)', () => {
    const dirty = `A${ch(0x0a)}B${ch(0x0d)}C${ch(0x09)}D${ch(0x202e)}E${ch(0x200b)}F${ch(0x200e)}G${ch(0xfeff)}H`;
    const details = importAuditDetails({ ...base, fileName: `${dirty}.csv`, skipped: [dirty, '=1+1', 'R'.repeat(500), ''] });
    const everyText = [details.fileName as string, ...(details.skipped as string[])];
    for (const text of everyText) {
      for (const c of text) expect(c.codePointAt(0)! > 0x1f && !(c.codePointAt(0)! >= 0x7f && c.codePointAt(0)! <= 0x9f) && ![0x200b, 0x200e, 0x200f, 0x202e, 0xfeff].includes(c.codePointAt(0)!), `${text} has U+${c.codePointAt(0)!.toString(16)}`).toBe(true);
      expect(Array.from(text).length).toBeLessThanOrEqual(AUDIT_TEXT_MAX);
    }
    expect(details.fileName).toBe('A B C DEFGH.csv');
    expect((details.skipped as string[])[0]).toBe('A B C DEFGH');
    expect((details.skipped as string[])[1]).toBe('=1+1'); // text as typed, only cleaned (an export neutralises the leading = itself)
    expect((details.skipped as string[])[2]).toBe('R'.repeat(AUDIT_TEXT_MAX));
    expect(details.skippedCount).toBe(4); // the counts stay exact
  });

  it('review fix F7: a long file name is cut to 80 characters, never inside a character, and a clean name is not touched', () => {
    const emoji = ch(0x1f600).repeat(120);
    expect(Array.from(importAuditDetails({ ...base, fileName: emoji }).fileName as string)).toHaveLength(AUDIT_TEXT_MAX);
    expect(importAuditDetails({ ...base, fileName: 'november 2026 (final).csv' }).fileName).toBe('november 2026 (final).csv');
    expect(auditText(`  ${ch(0x200b)}  `)).toBe('');
  });
});
