import { TextEncoder } from 'node:util';
import { describe, expect, it } from 'vitest';
import { MAX_STATEMENT_ROWS } from '../../finance/statement-csv';
import {
  EXCEL_MESSAGE,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_CELLS,
  IMPORT_MAX_LINES_PER_ENTRY,
  IMPORT_MAX_ROWS,
  IMPORT_TEMPLATE_COLUMNS,
  IMPORT_TEMPLATE_CSV,
  OTHER_LINE_MESSAGE,
  cleanCellText,
  decodeImportFile,
  entryFingerprint,
  existingLookupKeys,
  importDraftOf,
  importFileErrorStatus,
  importNote,
  parseImportAmount,
  parseImportDate,
  parseSheetImport,
  parseSubmitFlag,
  planCommit,
  previewHeader,
  readCsvRecords,
  rowsText,
  saveButtonLabel,
  utf8Length,
  type ImportContext,
  type ImportErrorCode,
  type ImportParseResult,
} from './sheet-import-rules';

/* ------------------------------------------------------------------ the world of Example B (design 4.9): today 20 Nov 2026 */

const HEADER = 'ref,date,account,description,debit,credit,project';

const CONTEXT: ImportContext = {
  accounts: [
    { id: 'acc-1100', code: '1100', name: 'Bank', currency: 'PKR' },
    { id: 'acc-1110', code: '1110', name: 'Bank USD', currency: 'USD' },
    { id: 'acc-2100', code: '2100', name: 'Payables', currency: 'PKR' },
    { id: 'acc-5000', code: '5000', name: 'Expenses', currency: 'PKR', isHeader: true },
    { id: 'acc-5200', code: '5200', name: 'Office', currency: 'PKR' },
    { id: 'acc-5300', code: '5300', name: 'Software', currency: 'PKR' },
    { id: 'acc-5400', code: '5400', name: 'Old travel', currency: 'PKR', archived: true },
  ],
  projects: [
    { id: 'prj-harbor', code: 'HARBOR', name: 'Harbor launch' },
    { id: 'prj-acme', code: 'ACME-WEB', name: 'Acme website' },
    { id: 'prj-old', code: 'OLD', name: 'Old project', archived: true },
  ],
  closedMonths: ['2026-10'],
  closingMonths: ['2026-09'],
  existing: [],
};

const withExisting = (existing: ImportContext['existing']): ImportContext => ({ ...CONTEXT, existing });

const csv = (...lines: string[]) => [HEADER, ...lines].join('\n');

const EXAMPLE_B = csv(
  'A1,2026-11-18,5300,Internet top-up,15000,,',
  'A1,2026-11-18,1100,Internet top-up,,15000,',
  'A2,2026-11-18,5200,Ads for the Harbor launch,42000,,HARBOR',
  'A2,2026-11-18,2100,Ads for the Harbor launch,,40000,HARBOR',
  'A3,2026-11-19,5999,Team dinner,8000,,',
  'A3,2026-11-19,1100,Team dinner,,8000,',
  'A4,2026-10-15,5200,Stationery,3500,,',
  'A4,2026-10-15,1100,Stationery,,3500,',
  'A5,2026-11-19,5200,Printer paper,"1,250.00",,',
  'A5,2026-11-19,1100,Printer paper,,1250.00,',
  'A6,2026-11-18,5300,Internet top-up,15000,,',
  'A6,2026-11-18,1100,Internet top-up,,15000,',
);

const codesOf = (result: ImportParseResult, row: number) => result.rows.find((r) => r.row === row)?.errors.map((e) => e.code) ?? [];
const messagesOf = (result: ImportParseResult, row: number) => result.rows.find((r) => r.row === row)?.errors.map((e) => e.message) ?? [];
const entry = (result: ImportParseResult, ref: string) => result.entries.find((e) => e.ref === ref)!;

/** One balanced two-line entry on a given ref, easy to vary. */
const pair = (ref: string, over: { date?: string; debitAccount?: string; creditAccount?: string; amount?: string; description?: string; project?: string } = {}) => {
  const { date = '2026-11-18', debitAccount = '5300', creditAccount = '1100', amount = '100.00', description = 'Test', project = '' } = over;
  return [`${ref},${date},${debitAccount},${description},${amount},,${project}`, `${ref},${date},${creditAccount},${description},,${amount},${project}`];
};

/* ------------------------------------------------------------------ Example B end to end */

describe('Example B of the design (4.9): twelve rows, six entries', () => {
  const result = parseSheetImport(EXAMPLE_B, CONTEXT);

  it('reads the file: no file error, twelve rows with spreadsheet row numbers 2 to 13', () => {
    expect(result.fileErrors).toEqual([]);
    expect(result.rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(result.entries.map((e) => e.ref)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
  });

  it('A1 (rows 2 and 3) is ready', () => {
    expect(codesOf(result, 2)).toEqual([]);
    expect(codesOf(result, 3)).toEqual([]);
    expect(result.rows[0]).toMatchObject({ ref: 'A1', date: '2026-11-18', accountCode: '5300', accountName: 'Software', debit: '15000.00', credit: '', ready: true });
    expect(entry(result, 'A1')).toMatchObject({ rows: [2, 3], ready: true, total: '15000.00', date: '2026-11-18', description: 'Internet top-up' });
  });

  it('A2 (rows 4 and 5): unbalanced_entry on both rows, in the words of the design', () => {
    const message = 'Entry A2: debits 42,000.00 do not equal credits 40,000.00';
    expect(codesOf(result, 4)).toEqual(['unbalanced_entry']);
    expect(codesOf(result, 5)).toEqual(['unbalanced_entry']);
    expect(messagesOf(result, 4)).toEqual([message]);
    expect(messagesOf(result, 5)).toEqual([message]);
    expect(entry(result, 'A2')).toMatchObject({ ready: false, total: '42000.00', projectCode: 'HARBOR' });
    expect(entry(result, 'A2').lines).toEqual([]);
  });

  it('A3 (rows 6 and 7): unknown account on row 6, "Another line of this entry has an error" on row 7', () => {
    expect(codesOf(result, 6)).toEqual(['unknown_account']);
    expect(messagesOf(result, 6)).toEqual(['Unknown account 5999']);
    expect(codesOf(result, 7)).toEqual(['other_line_error']);
    expect(messagesOf(result, 7)).toEqual([OTHER_LINE_MESSAGE]);
    expect(OTHER_LINE_MESSAGE).toBe('Another line of this entry has an error');
  });

  it('A4 (rows 8 and 9): period_closed on both rows', () => {
    const message = 'October 2026 is closed. Ask the Director to reopen it';
    expect(codesOf(result, 8)).toEqual(['period_closed']);
    expect(codesOf(result, 9)).toEqual(['period_closed']);
    expect(messagesOf(result, 8)).toEqual([message]);
    expect(messagesOf(result, 9)).toEqual([message]);
  });

  it('A5 (rows 10 and 11) is ready: the quoted 1,250.00 is accepted', () => {
    expect(codesOf(result, 10)).toEqual([]);
    expect(codesOf(result, 11)).toEqual([]);
    expect(result.rows.find((r) => r.row === 10)).toMatchObject({ debit: '1250.00', ready: true });
    expect(entry(result, 'A5')).toMatchObject({ ready: true, total: '1250.00' });
  });

  it('A6 (rows 12 and 13): duplicate_in_file of A1, "rows 2 to 3"', () => {
    const message = 'Same as entry A1 in this file (rows 2 to 3)';
    expect(codesOf(result, 12)).toEqual(['duplicate_in_file']);
    expect(codesOf(result, 13)).toEqual(['duplicate_in_file']);
    expect(messagesOf(result, 12)).toEqual([message]);
  });

  it('the preview header and the save button say what the design says', () => {
    expect(result.summary).toEqual({ rowCount: 12, entryCount: 6, goodEntryCount: 2, goodRowCount: 4, errorRowCount: 8 });
    expect(previewHeader(result.summary)).toBe('12 rows, 4 good rows in 2 entries, 8 rows need fixing');
    expect(saveButtonLabel(result.summary)).toBe('Save 4 good rows as drafts');
  });

  it('commit saves A1 and A5 as two drafts and skips the other four, each with its reasons', () => {
    const plan = planCommit(result);
    expect(plan.creatable.map((e) => e.ref)).toEqual(['A1', 'A5']);
    expect(plan.skipped.map((s) => s.ref)).toEqual(['A2', 'A3', 'A4', 'A6']);
    expect(plan.skipped.find((s) => s.ref === 'A3')!.errors.map((e) => e.code)).toEqual(['unknown_account']);
    expect(plan.skipped.find((s) => s.ref === 'A4')!.errors.map((e) => e.code)).toEqual(['period_closed']);
    expect(plan.skipped.find((s) => s.ref === 'A6')!.errors.map((e) => e.code)).toEqual(['duplicate_in_file']);

    const drafts = plan.creatable.map((e) => importDraftOf(e, { batchId: 'b-1', fileName: 'november.csv' }));
    expect(drafts.map((d) => d.purpose)).toEqual(['sheet:A1', 'sheet:A5']);
    expect(drafts[0]).toEqual({
      source: 'manual',
      sourceRef: 'import:b-1',
      purpose: 'sheet:A1',
      currency: 'PKR',
      date: '2026-11-18',
      description: 'Internet top-up',
      projectId: null,
      note: 'Imported from november.csv (batch b-1)',
      lines: [
        { accountId: 'acc-5300', description: 'Internet top-up', debit: '15000.00', credit: '0.00' },
        { accountId: 'acc-1100', description: 'Internet top-up', debit: '0.00', credit: '15000.00' },
      ],
    });
    expect(drafts[1].lines[0]).toMatchObject({ debit: '1250.00', credit: '0.00' });
  });

  it('a project is resolved by code to its id', () => {
    const r = parseSheetImport(csv(...pair('P', { project: 'HARBOR' })), CONTEXT);
    expect(r.entries[0]).toMatchObject({ ready: true, projectCode: 'HARBOR', projectId: 'prj-harbor' });
    expect(importDraftOf(r.entries[0], { batchId: 'b', fileName: 'x.csv' }).projectId).toBe('prj-harbor');
  });

  it('refuses to make a draft of an entry that is not ready', () => {
    expect(() => importDraftOf(entry(result, 'A2'), { batchId: 'b', fileName: 'x.csv' })).toThrow(RangeError);
  });
});

/* ------------------------------------------------------------------ the file */

describe('the file: bytes, text and limits', () => {
  it('no file, an empty file and a file with only the header', () => {
    expect(parseSheetImport(null, CONTEXT).fileErrors.map((e) => e.code)).toEqual(['no_file']);
    expect(parseSheetImport(undefined, CONTEXT).fileErrors.map((e) => e.code)).toEqual(['no_file']);
    expect(parseSheetImport('', CONTEXT).fileErrors.map((e) => e.code)).toEqual(['empty']);
    expect(parseSheetImport('\n\r\n  \n', CONTEXT).fileErrors.map((e) => e.code)).toEqual(['empty']);
    expect(parseSheetImport(HEADER, CONTEXT).fileErrors.map((e) => e.code)).toEqual(['empty']);
    expect(parseSheetImport(`${HEADER}\n\n,,,,,,\n`, CONTEXT).fileErrors.map((e) => e.code)).toEqual(['empty']);
    expect(importFileErrorStatus('no_file')).toBe(400);
  });

  it('a file with a byte-order mark, CRLF, LF or CR line ends reads the same', () => {
    const body = csv(...pair('A'));
    const lf = parseSheetImport(body, CONTEXT);
    expect(lf.summary.goodEntryCount).toBe(1);
    expect(parseSheetImport(`\uFEFF${body}`, CONTEXT)).toEqual(lf);
    expect(parseSheetImport(body.replace(/\n/g, '\r\n'), CONTEXT)).toEqual(lf);
    expect(parseSheetImport(body.replace(/\n/g, '\r'), CONTEXT)).toEqual(lf);
    expect(parseSheetImport(`${body}\n`, CONTEXT)).toEqual(lf);
  });

  it('refuses an Excel file in the words of the design: the zip signature, or a NUL byte', () => {
    for (const text of ['PK\u0003\u0004\u0014\u0000\u0006\u0000', 'PK\u0003\u0004rest of a zip', '\uFEFFPK\u0003\u0004', `${HEADER}\n${pair('A')[0]}\u0000`, 'ref,date\u0000,x']) {
      const r = parseSheetImport(text, CONTEXT);
      expect(r.fileErrors).toEqual([{ code: 'excel_not_supported', message: 'This looks like an Excel file. Save it as CSV (UTF-8) first' }]);
      expect(r.rows).toEqual([]);
    }
    expect(EXCEL_MESSAGE).toBe('This looks like an Excel file. Save it as CSV (UTF-8) first');
    // "PK" followed by something else is only text
    expect(parseSheetImport(`PK,date,account,description,debit,credit\n`, CONTEXT).fileErrors.map((e) => e.code)).not.toContain('excel_not_supported');
  });

  it('more than 2 MB is file_too_large (413); exactly 2 MB is read', () => {
    expect(IMPORT_MAX_BYTES).toBe(2 * 1024 * 1024);
    const filler = (bytes: number) => {
      const head = `${HEADER}\nA,2026-11-18,5300,`;
      const tail = ',100,,\nA,2026-11-18,1100,x,,100,';
      return `${head}${'x'.repeat(bytes - head.length - tail.length)}${tail}`;
    };
    const exact = filler(IMPORT_MAX_BYTES);
    expect(utf8Length(exact)).toBe(IMPORT_MAX_BYTES);
    expect(parseSheetImport(exact, CONTEXT).fileErrors).toEqual([]);
    const tooBig = filler(IMPORT_MAX_BYTES + 1);
    const r = parseSheetImport(tooBig, CONTEXT);
    expect(r.fileErrors.map((e) => e.code)).toEqual(['file_too_large']);
    expect(importFileErrorStatus('file_too_large')).toBe(413);
  });

  it('counts bytes, not characters', () => {
    expect(utf8Length('abc')).toBe(3);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('€')).toBe(3);
    expect(utf8Length('😀')).toBe(4);
    expect(utf8Length('کرایہ')).toBe(10);
    expect(utf8Length('\ud83d')).toBe(3); // a lone surrogate is written as 3 bytes (U+FFFD)
  });

  it('5,000 data rows are read; 5,001 are refused with the number', () => {
    expect(IMPORT_MAX_ROWS).toBe(5000);
    expect(IMPORT_MAX_ROWS).toBe(MAX_STATEMENT_ROWS); // the same limit as the bank statement CSV of Module 9
    const lines = (n: number) => Array.from({ length: n / 2 }, (_, i) => pair(`R${i}`, { amount: `${i + 1}.00` })).flat();
    const ok = parseSheetImport(csv(...lines(5000)), CONTEXT);
    expect(ok.fileErrors).toEqual([]);
    expect(ok.summary).toMatchObject({ rowCount: 5000, entryCount: 2500, goodEntryCount: 2500, goodRowCount: 5000, errorRowCount: 0 });
    const over = parseSheetImport(csv(...lines(5000), 'X,2026-11-18,5300,one more,1,,'), CONTEXT);
    expect(over.fileErrors).toEqual([{ code: 'too_many_rows', message: 'At most 5,000 rows per file; this file has 5,001' }]);
    expect(over.rows).toEqual([]);
  });

  it('blank rows are not data rows but they keep the row numbers of the spreadsheet', () => {
    const r = parseSheetImport([HEADER, '', ',,,,,,', pair('A')[0], '', pair('A')[1]].join('\n'), CONTEXT);
    expect(r.rows.map((x) => x.row)).toEqual([4, 6]);
    expect(entry(r, 'A').rows).toEqual([4, 6]);
    expect(r.summary.rowCount).toBe(2);
  });

  it('quotes: a comma, a doubled quote and a line break inside quotes are text; a multi-line cell is one row', () => {
    const r = parseSheetImport(
      [HEADER, 'A,2026-11-18,5300,"Ads, banners and ""flyers""",100,,', 'A,2026-11-18,1100,"first line', 'second line",,100,', 'B,2026-11-18,5300,Next,5,,', 'B,2026-11-18,1100,Next,,5,'].join('\n'),
      CONTEXT,
    );
    expect(r.fileErrors).toEqual([]);
    expect(r.rows.map((x) => x.row)).toEqual([2, 3, 4, 5]);
    expect(r.rows[0].description).toBe('Ads, banners and "flyers"');
    expect(r.rows[1].description).toBe('first line second line');
    expect(entry(r, 'A').ready).toBe(true);
    expect(entry(r, 'B').rows).toEqual([4, 5]);
  });

  it('a quote that is never closed refuses the file instead of swallowing the rest', () => {
    const r = parseSheetImport([HEADER, 'A,2026-11-18,5300,"never closed,100,,', 'A,2026-11-18,1100,x,,100,'].join('\n'), CONTEXT);
    expect(r.fileErrors).toHaveLength(1);
    expect(r.fileErrors[0].code).toBe('bad_quotes');
    expect(r.fileErrors[0].message).toContain('row 2');
  });

  it('a quote in the middle of a cell is an ordinary character', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,5" pipe,100,,', 'A,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(r.rows[0].description).toBe('5" pipe');
    expect(r.entries[0].ready).toBe(true);
  });

  it('readCsvRecords keeps the quoted flag and the row numbers', () => {
    const { records, openQuoteRow } = readCsvRecords('a,"b"\r\n\r\nc,d\n');
    expect(openQuoteRow).toBeNull();
    expect(records.map((r) => r.row)).toEqual([1, 3]);
    expect(records[0].fields).toEqual([
      { text: 'a', quoted: false },
      { text: 'b', quoted: true },
    ]);
  });
});

/* ------------------------------------------------------------------ the header */

describe('the first row (columns)', () => {
  const run = (header: string, ...rows: string[]) => parseSheetImport([header, ...rows].join('\n'), CONTEXT);

  it('names the missing columns', () => {
    const r = run('ref,date,account,description,debit', 'A,2026-11-18,5300,x,1');
    expect(r.fileErrors).toHaveLength(1);
    expect(r.fileErrors[0].code).toBe('missing_columns');
    expect(r.fileErrors[0].message).toBe('The first row must name the columns: ref, date, account, description, debit, credit (and optionally project). Missing: credit.');
    expect(run('date,account', 'x').fileErrors[0].message).toContain('Missing: ref, description, debit, credit.');
  });

  it('columns may come in any order and any case, with spaces around the names', () => {
    const r = run(' Credit ,DEBIT,Description,ACCOUNT,date,REF', ',100,Test,5300,2026-11-18,A', '100,,Test,1100,2026-11-18,A');
    expect(r.fileErrors).toEqual([]);
    expect(entry(r, 'A')).toMatchObject({ ready: true, total: '100.00' });
  });

  it('the project column is optional', () => {
    const r = run('ref,date,account,description,debit,credit', 'A,2026-11-18,5300,x,100,', 'A,2026-11-18,1100,x,,100');
    expect(r.fileErrors).toEqual([]);
    expect(r.summary.goodEntryCount).toBe(1);
  });

  it('a semicolon or tab separated file gets a plain message, not a pile of errors', () => {
    for (const sep of [';', '\t']) {
      const r = run(['ref', 'date', 'account', 'description', 'debit', 'credit'].join(sep), ['A', '2026-11-18', '5300', 'x', '1', ''].join(sep));
      expect(r.fileErrors.map((e) => e.code)).toEqual(['missing_columns']);
      expect(r.fileErrors[0].message).toContain('separated by commas');
    }
  });

  it('refuses a column that is not in the template, so a typo cannot drop the projects silently', () => {
    const r = run('ref,date,account,description,debit,credit,projct', 'A,2026-11-18,5300,x,1,,HARBOR');
    expect(r.fileErrors.map((e) => e.code)).toEqual(['unknown_column']);
    expect(r.fileErrors[0].message).toContain('"projct"');
  });

  it('a currency column is refused with the reason: imports are PKR only', () => {
    const r = run('ref,date,account,description,debit,credit,currency', 'A,2026-11-18,5300,x,1,,USD');
    expect(r.fileErrors.map((e) => e.code)).toEqual(['unknown_column']);
    expect(r.fileErrors[0].message).toBe('Imports are PKR only, so the file has no currency column. Remove the "currency" column');
  });

  it('a column named twice is refused', () => {
    const r = run('ref,date,account,description,debit,credit,debit', 'A,2026-11-18,5300,x,1,,');
    expect(r.fileErrors.map((e) => e.code)).toEqual(['duplicate_column']);
  });

  it('a trailing column with no name is ignored while it is empty and refused when it holds data', () => {
    const empty = run('ref,date,account,description,debit,credit,project,', ...pair('A').map((l) => `${l},`));
    expect(empty.fileErrors).toEqual([]);
    expect(empty.summary.goodEntryCount).toBe(1);
    const data = run('ref,date,account,description,debit,credit,project,', 'A,2026-11-18,5300,x,1,,,note');
    expect(data.fileErrors.map((e) => e.code)).toEqual(['unknown_column']);
    expect(data.fileErrors[0].message).toContain('Row 2');
  });

  it('the template columns and the template file are valid', () => {
    expect(IMPORT_TEMPLATE_COLUMNS).toEqual(['ref', 'date', 'account', 'description', 'debit', 'credit', 'project']);
    const r = parseSheetImport(IMPORT_TEMPLATE_CSV, CONTEXT);
    expect(r.fileErrors).toEqual([]);
    expect(r.summary).toMatchObject({ rowCount: 2, goodEntryCount: 1, errorRowCount: 0 });
    expect(IMPORT_TEMPLATE_CSV.startsWith('ref,date,account,description,debit,credit,project\r\n')).toBe(true);
  });
});

/* ------------------------------------------------------------------ one row */

describe('row checks', () => {
  const only = (line: string) => parseSheetImport(csv(line, ...pair('Z', { amount: '1.00' })), CONTEXT);
  // the row under test stands alone in its entry, so the entry-level problems are left out of what these tests look at
  const ENTRY_LEVEL = new Set<string>(['too_few_lines', 'too_many_lines', 'mixed_header', 'missing_description', 'unbalanced_entry', 'total_too_large', 'duplicate_in_file', 'duplicate_of_existing', 'other_line_error']);
  const rowErrors = (r: ImportParseResult) => (r.rows.find((x) => x.row === 2)?.errors ?? []).filter((e) => !ENTRY_LEVEL.has(e.code));
  const rowCodes = (r: ImportParseResult) => rowErrors(r).map((e) => e.code);
  const rowMessages = (r: ImportParseResult) => rowErrors(r).map((e) => e.message);

  it('the entry reference is needed and at most 40 characters', () => {
    const r = only(',2026-11-18,5300,x,1,,');
    expect(rowCodes(r)).toEqual(['missing_ref']);
    expect(rowMessages(r)).toEqual(['Give every line an entry reference (ref)']);
    expect(r.entries.map((e) => e.ref)).toEqual(['Z']); // a row without a ref is in no entry
    expect(rowCodes(only(`${'R'.repeat(41)},2026-11-18,5300,x,1,,`))).toContain('text_too_long');
    expect(rowCodes(only(`${'R'.repeat(40)},2026-11-18,5300,x,1,,`))).not.toContain('text_too_long');
  });

  it('the date must be a real day like 2026-11-05', () => {
    const bad = ['', '18/11/2026', '11/18/2026', '2026-11-18T00:00:00', '2026-2-3', '2026-02-30', '2026-13-01', '2026-00-10', '20261118', 'tomorrow', '=A1', '2026-11-18 extra', '1999-12-31', '2101-01-01', '0000-01-01'];
    for (const d of bad) {
      const r = only(`A,${d},5300,x,1,,`);
      expect(rowCodes(r), d).toContain('bad_date');
      expect(rowMessages(r)[0]).toBe(`The date "${d}" is not a day like 2026-11-05`);
    }
    expect(rowCodes(only('A, 2026-11-18 ,5300,x,1,,'))).toEqual([]); // spaces around are trimmed
    expect(rowCodes(only('A,2028-02-29,5300,x,1,,'))).toEqual([]); // a leap day
    expect(rowCodes(only('A,2027-02-29,5300,x,1,,'))).toEqual(['bad_date']);
    expect(parseImportDate('2000-01-01')).toBe('2000-01-01');
    expect(parseImportDate('2100-12-31')).toBe('2100-12-31');
  });

  it('a long cell in an error message is cut', () => {
    const r = only(`A,${'9'.repeat(100)},5300,x,1,,`);
    expect(rowMessages(r)[0].length).toBeLessThan(100);
    expect(rowMessages(r)[0]).toContain('...');
  });

  it('the account is needed, known, not a header, not archived and a PKR account', () => {
    expect(rowCodes(only('A,2026-11-18,,x,1,,'))).toEqual(['missing_account']);
    const unknown = only('A,2026-11-18,5999,x,1,,');
    expect(rowCodes(unknown)).toEqual(['unknown_account']);
    expect(rowMessages(unknown)).toEqual(['Unknown account 5999']);
    expect(rowMessages(only('A,2026-11-18,5000,x,1,,'))).toEqual(['Account 5000 groups other accounts and takes no postings']);
    expect(rowCodes(only('A,2026-11-18,5000,x,1,,'))).toEqual(['header_account']);
    expect(rowMessages(only('A,2026-11-18,5400,x,1,,'))).toEqual(['Account 5400 is archived']);
    expect(rowCodes(only('A,2026-11-18,5400,x,1,,'))).toEqual(['account_archived']);
    const usd = only('A,2026-11-18,1110,x,1,,');
    expect(rowCodes(usd)).toEqual(['currency_mismatch']);
    expect(rowMessages(usd)[0]).toContain('PKR only');
  });

  it('an account is found by its code, with the account name shown even when the row is refused', () => {
    const r = only('A,2026-11-18,5400,x,1,,');
    expect(r.rows[0].accountName).toBe('Old travel');
    expect(only('A,2026-11-18,5999,x,1,,').rows[0].accountName).toBeNull();
    expect(only('A,2026-11-18, 5300 ,x,1,,').rows[0].accountName).toBe('Software');
  });

  it('exactly one of debit and credit is more than zero', () => {
    const both = only('A,2026-11-18,5300,x,1,1,');
    expect(rowCodes(both)).toEqual(['both_sides']);
    expect(rowMessages(both)).toEqual(['Give a debit or a credit (one of them, more than zero)']);
    const none = only('A,2026-11-18,5300,x,,,');
    expect(rowCodes(none)).toEqual(['no_side']);
    expect(rowMessages(none)).toEqual(['Give a debit or a credit (one of them, more than zero)']);
    expect(rowCodes(only('A,2026-11-18,5300,x,0,0,'))).toEqual(['no_side']);
    expect(rowCodes(only('A,2026-11-18,5300,x,0,50.00,'))).toEqual([]); // zero on one side means "not this side"
    expect(rowCodes(only('A,2026-11-18,5300,x,0.00,0.01,'))).toEqual([]);
  });

  it('an amount is a decimal with at most two places', () => {
    const good: Array<[string, string]> = [
      ['15000', '15000.00'],
      ['15000.5', '15000.50'],
      ['0.01', '0.01'],
      ['007', '7.00'],
      ['999999999999.99', '999999999999.99'],
      ['"1,250.00"', '1250.00'],
      ['"12,345,678.9"', '12345678.90'],
      ['"999,999,999,999.99"', '999999999999.99'],
    ];
    for (const [typed, shownAs] of good) {
      const r = only(`A,2026-11-18,5300,x,${typed},,`);
      expect(rowCodes(r), typed).toEqual([]);
      expect(r.rows[0].debit).toBe(shownAs);
    }
    const bad = ['abc', '1.234', '.5', '5.', '1e3', '1E3', '=1+1', '+5', '--5', 'PKR 5', '5 000', '"1,25.00"', '"1,2500"', '"1,000,000,000,000"', '1000000000000', '١٢٣', '0x10', 'NaN', 'Infinity'];
    for (const typed of bad) {
      const r = only(`A,2026-11-18,5300,x,${typed},,`);
      expect(rowCodes(r), typed).toContain('bad_amount');
    }
    expect(rowMessages(only('A,2026-11-18,5300,x,abc,,'))).toEqual(['The debit "abc" is not a number with at most 2 decimals']);
    expect(rowMessages(only('A,2026-11-18,5300,x,,1.234,'))).toEqual(['The credit "1.234" is not a number with at most 2 decimals']);
  });

  it('a negative amount says to use the other column', () => {
    const r = only('A,2026-11-18,5300,x,-500,,');
    expect(rowCodes(r)).toEqual(['bad_amount']);
    expect(rowMessages(r)).toEqual(['The debit "-500" must be more than zero. Use the other column for the other side']);
    expect(parseImportAmount('-500')).toEqual({ ok: false, reason: 'negative' });
    expect(parseImportAmount('-0')).toEqual({ ok: false, reason: 'bad' });
    expect(parseImportAmount('')).toMatchObject({ ok: true });
  });

  it('a project is found by its code (capitalisation does not matter) and must exist and be active', () => {
    expect(rowCodes(only('A,2026-11-18,5300,x,1,,harbor'))).toEqual([]);
    expect(rowCodes(only('A,2026-11-18,5300,x,1,,acme-web'))).toEqual([]);
    const unknown = only('A,2026-11-18,5300,x,1,,NOPE');
    expect(rowCodes(unknown)).toEqual(['unknown_project']);
    expect(rowMessages(unknown)).toEqual(['Project NOPE does not exist or is archived']);
    expect(rowCodes(only('A,2026-11-18,5300,x,1,,OLD'))).toEqual(['unknown_project']);
    expect(rowCodes(only('A,2026-11-18,5300,x,1,,prj-harbor'))).toEqual(['unknown_project']); // the id is not the code
  });

  it('a description of more than 300 characters is refused; 300 is fine', () => {
    expect(rowCodes(only(`A,2026-11-18,5300,${'d'.repeat(301)},1,,`))).toEqual(['text_too_long']);
    expect(rowMessages(only(`A,2026-11-18,5300,${'d'.repeat(301)},1,,`))).toEqual(['The description is longer than 300 characters']);
    expect(rowCodes(only(`A,2026-11-18,5300,${'d'.repeat(300)},1,,`))).toEqual([]);
  });

  it('one row can carry several problems at once', () => {
    const r = only('A,2026-11-31,5999,x,abc,,NOPE');
    expect(rowCodes(r)).toEqual(['bad_date', 'unknown_account', 'bad_amount', 'unknown_project']);
  });

  it('a closed month and a month waiting for its close approval are refused', () => {
    const closed = only('A,2026-10-31,5300,x,1,,');
    expect(rowCodes(closed)).toEqual(['period_closed']);
    const closing = only('A,2026-09-01,5300,x,1,,');
    expect(rowCodes(closing)).toEqual(['period_closing']);
    expect(rowMessages(closing)[0]).toBe('September 2026 is waiting for its close approval. New entries wait until the close is approved or rejected');
    expect(rowCodes(only('A,2026-11-01,5300,x,1,,'))).toEqual([]);
  });

  it('a row with more cells than the header (an unquoted comma in text) is one clear error, not a pile of shifted ones', () => {
    const r = only('A,2026-11-18,5300,Ads, banners,100,,');
    expect(rowCodes(r)).toEqual(['wrong_column_count']);
    expect(rowMessages(r)[0]).toContain('inside quotes');
    // even an empty extra cell is refused: it is the sign of a shifted row
    expect(rowCodes(only('A,2026-11-18,5300,x,1,,,'))).toEqual(['wrong_column_count']);
    expect(rowMessages(only('A,2026-11-18,5300,x,1,,,'))[0]).toBe('This row has 8 cells but the first row has 7. Write text that contains a comma inside quotes');
  });

  it('a row with fewer cells than the header is read with the missing cells empty', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,x,100', 'A,2026-11-18,1100,x,,100'), CONTEXT);
    expect(r.entries[0].ready).toBe(true);
  });
});

/* ------------------------------------------------------------------ one entry */

describe('entry checks', () => {
  it('an entry needs two lines at least', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,x,100,,'), CONTEXT);
    expect(codesOf(r, 2)).toEqual(['too_few_lines']);
    expect(messagesOf(r, 2)).toEqual(['Entry A has 1 line. An entry needs at least two lines']);
    expect(entry(r, 'A').ready).toBe(false);
  });

  it('an entry has at most 200 lines', () => {
    expect(IMPORT_MAX_LINES_PER_ENTRY).toBe(200);
    const mk = (n: number) => [...Array.from({ length: n - 1 }, () => 'A,2026-11-18,5300,x,1,,'), `A,2026-11-18,1100,x,,${n - 1},`];
    expect(parseSheetImport(csv(...mk(200)), CONTEXT).entries[0].ready).toBe(true);
    const r = parseSheetImport(csv(...mk(201)), CONTEXT);
    expect(r.entries[0].errors.map((e) => e.code)).toEqual(['too_many_lines']);
    expect(codesOf(r, 2)).toEqual(['too_many_lines']);
  });

  it('lines of one entry may stand far apart in the file', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,x,100,,', ...pair('B', { amount: '7.00' }), 'A,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(entry(r, 'A')).toMatchObject({ rows: [2, 5], ready: true, total: '100.00' });
    expect(entry(r, 'B')).toMatchObject({ rows: [3, 4], ready: true });
  });

  it('a reference is matched exactly, so "a1" and "A1" are two entries', () => {
    const r = parseSheetImport(csv('A1,2026-11-18,5300,x,100,,', 'a1,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(r.entries.map((e) => e.ref)).toEqual(['A1', 'a1']);
    expect(r.entries.every((e) => e.errors.some((x) => x.code === 'too_few_lines'))).toBe(true);
  });

  it('lines of one entry must agree on the date and on the project', () => {
    const dates = parseSheetImport(csv('A,2026-11-18,5300,x,100,,', 'A,2026-11-19,1100,x,,100,'), CONTEXT);
    expect(codesOf(dates, 2)).toEqual(['mixed_header']);
    expect(messagesOf(dates, 2)[0]).toBe('The lines of entry A have different dates (rows 2 to 3). One entry has one date');
    const projects = parseSheetImport(csv('A,2026-11-18,5300,x,100,,HARBOR', 'A,2026-11-18,1100,x,,100,ACME-WEB'), CONTEXT);
    expect(codesOf(projects, 3)).toEqual(['mixed_header']);
    expect(messagesOf(projects, 3)[0]).toContain('different projects');
    const oneBlank = parseSheetImport(csv('A,2026-11-18,5300,x,100,,HARBOR', 'A,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(codesOf(oneBlank, 3)).toEqual(['mixed_header']);
    // the same project written in a different capitalisation is the same project
    const same = parseSheetImport(csv('A,2026-11-18,5300,x,100,,HARBOR', 'A,2026-11-18,1100,x,,100,harbor'), CONTEXT);
    expect(same.entries[0].ready).toBe(true);
  });

  it('an entry needs a description on at least one line; the others may be blank', () => {
    const none = parseSheetImport(csv('A,2026-11-18,5300,,100,,', 'A,2026-11-18,1100,,,100,'), CONTEXT);
    expect(codesOf(none, 2)).toEqual(['missing_description']);
    const one = parseSheetImport(csv('A,2026-11-18,5300,,100,,', 'A,2026-11-18,1100,Bank charge,,100,'), CONTEXT);
    expect(one.entries[0]).toMatchObject({ ready: true, description: 'Bank charge' });
    expect(one.entries[0].lines.map((l) => l.description)).toEqual([null, 'Bank charge']);
  });

  it('debits must equal credits, to the paisa, and the totals are written with thousands separators', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,x,"1,000,000.10",,', 'A,2026-11-18,1100,x,,1000000.09,'), CONTEXT);
    expect(messagesOf(r, 2)).toEqual(['Entry A: debits 1,000,000.10 do not equal credits 1,000,000.09']);
    const split = parseSheetImport(csv('A,2026-11-18,5300,x,100.10,,', 'A,2026-11-18,5200,x,0.20,,', 'A,2026-11-18,1100,x,,100.30,'), CONTEXT);
    expect(split.entries[0]).toMatchObject({ ready: true, total: '100.30' });
  });

  it('an entry whose total does not fit the ledger column is refused', () => {
    const big = '999999999999.99';
    const r = parseSheetImport(csv(`A,2026-11-18,5300,x,${big},,`, `A,2026-11-18,5200,x,${big},,`, `A,2026-11-18,1100,x,,${big},`, `A,2026-11-18,2100,x,,${big},`), CONTEXT);
    expect(r.entries[0].errors.map((e) => e.code)).toEqual(['total_too_large']);
  });

  it('balance is not judged while an amount of the entry cannot be read', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,x,abc,,', 'A,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(codesOf(r, 2)).toEqual(['bad_amount']);
    expect(codesOf(r, 3)).toEqual(['other_line_error']);
    expect(entry(r, 'A').total).toBe('');
  });

  it('a clean row of a bad entry says so, and an entry-level error is on every row', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,x,100,,', 'A,2026-11-18,5999,x,,100,', 'A,2026-11-18,1100,x,,0.01,'), CONTEXT);
    expect(codesOf(r, 2)).toEqual(['unbalanced_entry']);
    expect(codesOf(r, 3)).toEqual(['unknown_account', 'unbalanced_entry']);
    expect(codesOf(r, 4)).toEqual(['unbalanced_entry']);
  });

  it('only entries without any error are ready, and the numbers add up', () => {
    const r = parseSheetImport(EXAMPLE_B, CONTEXT);
    const s = r.summary;
    expect(s.goodRowCount + s.errorRowCount).toBe(s.rowCount);
    expect(r.entries.filter((e) => e.ready).flatMap((e) => e.rows).length).toBe(s.goodRowCount);
    expect(r.rows.filter((x) => x.ready).length).toBe(s.goodRowCount);
  });
});

/* ------------------------------------------------------------------ duplicates */

describe('duplicates are found by content, not by file hash', () => {
  const bank = (extra = '') => [`A,2026-11-18,5300,Internet top-up,15000,,${extra}`, 'A,2026-11-18,1100,Internet top-up,,15000,'];

  it('entryFingerprint ignores descriptions, projects and the order of lines, but not date, amount, side or account', () => {
    const base = { date: '2026-11-18', lines: [{ accountCode: '5300', debit: '15000', credit: '0' }, { accountCode: '1100', debit: '0', credit: '15000.00' }] };
    const fp = entryFingerprint(base);
    expect(entryFingerprint({ ...base, lines: [...base.lines].reverse() })).toBe(fp);
    expect(entryFingerprint({ ...base, lines: base.lines.map((l) => ({ ...l, description: 'other words' })) } as never)).toBe(fp);
    expect(entryFingerprint({ ...base, date: '2026-11-19' })).not.toBe(fp);
    expect(entryFingerprint({ ...base, lines: [{ accountCode: '5200', debit: '15000', credit: '0' }, base.lines[1]] })).not.toBe(fp);
    expect(entryFingerprint({ ...base, lines: [{ accountCode: '5300', debit: '15000.01', credit: '0' }, { accountCode: '1100', debit: '0', credit: '15000.01' }] })).not.toBe(fp);
    // the same two accounts on the opposite sides are another event
    expect(entryFingerprint({ ...base, lines: [{ accountCode: '5300', debit: '0', credit: '15000' }, { accountCode: '1100', debit: '15000', credit: '0' }] })).not.toBe(fp);
    // two lines of 100 are not one line of 200
    expect(entryFingerprint({ date: 'd', lines: [{ accountCode: '1', debit: '100', credit: '0' }, { accountCode: '1', debit: '100', credit: '0' }, { accountCode: '2', debit: '0', credit: '200' }] })).not.toBe(
      entryFingerprint({ date: 'd', lines: [{ accountCode: '1', debit: '200', credit: '0' }, { accountCode: '2', debit: '0', credit: '200' }] }),
    );
  });

  it('a second entry of the file with the same content is refused even with other words, another order and another project', () => {
    const r = parseSheetImport(
      csv(...bank(), 'B,2026-11-18,1100,Other words,,15000,HARBOR', 'B,2026-11-18,5300,Other words,15000,,HARBOR'),
      CONTEXT,
    );
    expect(entry(r, 'A').ready).toBe(true);
    expect(entry(r, 'B').errors).toEqual([{ code: 'duplicate_in_file', message: 'Same as entry A in this file (rows 2 to 3)' }]);
    expect(codesOf(r, 4)).toEqual(['duplicate_in_file']);
  });

  it('names far-apart rows of the first entry', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,x,15000,,', 'Q,2026-11-20,5200,y,1,,', 'Q,2026-11-20,1100,y,,1,', 'A,2026-11-18,1100,x,,15000,', ...pair('B', { amount: '15000' })), CONTEXT);
    expect(entry(r, 'A').rows).toEqual([2, 5]);
    expect(entry(r, 'B').errors.map((e) => e.message)).toEqual(['Same as entry A in this file (rows 2 and 5)']);
  });

  it('a different date, amount, account or side is not a duplicate', () => {
    const r = parseSheetImport(
      csv(...bank(), ...pair('B', { date: '2026-11-19', amount: '15000' }), ...pair('C', { amount: '15000.01' }), ...pair('D', { debitAccount: '5200', amount: '15000' }), 'E,2026-11-18,1100,x,15000,,', 'E,2026-11-18,5300,x,,15000,'),
      CONTEXT,
    );
    expect(r.entries.map((e) => e.ready)).toEqual([true, true, true, true, true]);
  });

  it('an entry with an error is never the "first" one, so it cannot make a good entry a duplicate', () => {
    const r = parseSheetImport(csv('A,2026-10-15,5300,x,15000,,', 'A,2026-10-15,1100,x,,15000,', 'B,2026-10-15,5300,x,15000,,', 'B,2026-10-15,1100,x,,15000,'), CONTEXT);
    // both are in the closed month; neither is called a duplicate of the other
    expect(r.entries.every((e) => e.errors.length === 0)).toBe(true);
    expect(r.rows.every((x) => x.errors.every((e) => e.code === 'period_closed'))).toBe(true);
  });

  const existing = (over: Partial<ImportContext['existing'][number]> = {}) => ({
    number: 'JE-2026-0042',
    date: '2026-11-18',
    status: 'posted',
    lines: [
      { accountCode: '5300', debit: '15000.00', credit: '0.00' },
      { accountCode: '1100', debit: '0.00', credit: '15000.00' },
    ],
    ...over,
  });

  it('refuses an entry that is already in the books and says which, when and how much', () => {
    const r = parseSheetImport(csv(...bank()), withExisting([existing()]));
    expect(r.entries[0].errors).toEqual([{ code: 'duplicate_of_existing', message: 'Same as JE-2026-0042 (posted 18 Nov 2026, 15,000.00)' }]);
    expect(codesOf(r, 2)).toEqual(['duplicate_of_existing']);
    expect(codesOf(r, 3)).toEqual(['duplicate_of_existing']);
  });

  it('describes a draft and an entry waiting for approval', () => {
    expect(parseSheetImport(csv(...bank()), withExisting([existing({ status: 'draft' })])).entries[0].errors[0].message).toBe('Same as JE-2026-0042 (draft 18 Nov 2026, 15,000.00)');
    expect(parseSheetImport(csv(...bank()), withExisting([existing({ status: 'pending_approval' })])).entries[0].errors[0].message).toBe('Same as JE-2026-0042 (waiting for approval 18 Nov 2026, 15,000.00)');
  });

  it('a rejected entry in the books is not a duplicate; another date or amount is not either', () => {
    expect(parseSheetImport(csv(...bank()), withExisting([existing({ status: 'rejected' })])).entries[0].ready).toBe(true);
    expect(parseSheetImport(csv(...bank()), withExisting([existing({ date: '2026-11-17' })])).entries[0].ready).toBe(true);
    expect(parseSheetImport(csv(...bank()), withExisting([existing({ lines: [{ accountCode: '5300', debit: '15000.01', credit: '0' }, { accountCode: '1100', debit: '0', credit: '15000.01' }] })])).entries[0].ready).toBe(true);
  });

  it('with several matches in the books the lowest entry number is named', () => {
    const r = parseSheetImport(csv(...bank()), withExisting([existing({ number: 'JE-2026-0100' }), existing({ number: 'JE-2026-0042' }), existing({ number: 'JE-2026-0070' })]));
    expect(r.entries[0].errors[0].message).toContain('JE-2026-0042');
  });
});

/* ------------------------------------------------------------------ hostile input */

describe('hostile text is kept as plain text and never executed', () => {
  const FORMULAS = ['=HYPERLINK("http://evil.example","click")', '+1+1', '-2+3', '@SUM(A1:A9)', '=cmd|\' /C calc\'!A0', '\t=1+1', ' =1+1'];

  it('a description that starts with = + - or @ is stored exactly as typed (trimmed), and the entry is still good', () => {
    for (const text of FORMULAS) {
      const quoted = `"${text.replace(/"/g, '""')}"`;
      const r = parseSheetImport(csv(`A,2026-11-18,5300,${quoted},100,,`, `A,2026-11-18,1100,ok,,100,`), CONTEXT);
      expect(r.fileErrors, text).toEqual([]);
      expect(r.entries[0].ready, text).toBe(true);
      expect(r.entries[0].description).toBe(cleanCellText(text));
      expect(r.entries[0].lines[0].description).toBe(cleanCellText(text));
    }
    const kept = parseSheetImport(csv('A,2026-11-18,5300,"=HYPERLINK(""http://evil.example"",""click"")",100,,', 'A,2026-11-18,1100,ok,,100,'), CONTEXT);
    expect(kept.rows[0].description).toBe('=HYPERLINK("http://evil.example","click")');
  });

  it('a reference, account or project that is a formula is plain text and simply does not match', () => {
    const r = parseSheetImport(csv('=cmd,2026-11-18,=1+1,x,100,,@evil', '=cmd,2026-11-18,1100,x,,100,@evil'), CONTEXT);
    expect(codesOf(r, 2)).toEqual(['unknown_account', 'unknown_project']);
    expect(r.entries[0].ref).toBe('=cmd');
    expect(messagesOf(r, 2)[0]).toBe('Unknown account =1+1');
  });

  it('an amount that is a formula or any non-number is an error, never a value', () => {
    for (const typed of ['=1+1', '+1', '@SUM(1)', '=2*50', '1e2', '0x64']) {
      const r = parseSheetImport(csv(`A,2026-11-18,5300,x,${typed},,`, 'A,2026-11-18,1100,x,,100,'), CONTEXT);
      expect(codesOf(r, 2), typed).toContain('bad_amount');
    }
  });

  it('object-prototype names are only names: they cannot break the grouping', () => {
    for (const ref of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const r = parseSheetImport(csv(...pair(ref)), CONTEXT);
      expect(r.entries.map((e) => e.ref)).toEqual([ref]);
      expect(r.entries[0].ready).toBe(true);
    }
    const r = parseSheetImport(csv('A,2026-11-18,__proto__,x,100,,constructor', 'A,2026-11-18,1100,x,,100,constructor'), CONTEXT);
    expect(codesOf(r, 2)).toEqual(['unknown_account', 'unknown_project']);
  });

  it('control characters become a space and bidirectional overrides are removed from every text cell', () => {
    expect(cleanCellText('a\u0001b\u007fc\u0085d\u2028e')).toBe('a b c d e');
    expect(cleanCellText('line1\r\nline2\tend')).toBe('line1 line2 end');
    expect(cleanCellText('safe\u202Etxt.exe\u2066x\u2069')).toBe('safetxt.exex');
    expect(cleanCellText('  padded \u00A0')).toBe('padded');
    expect(cleanCellText('کرایہ دفتر')).toBe('کرایہ دفتر'); // other scripts are kept
    expect(cleanCellText('a\u200Cb\u200Dc')).toBe('a\u200Cb\u200Dc'); // joiners are needed by Urdu and Persian
    const r = parseSheetImport(csv('A,2026-11-18,5300,rent\u202E\u0001fdp,100,,', 'A,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(r.entries[0].description).toBe('rent fdp');
  });

  it('emoji, Urdu text and very long cells do not break anything', () => {
    const r = parseSheetImport(csv('A,2026-11-18,5300,دفتر کا کرایہ 😀,100,,', 'A,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(r.entries[0]).toMatchObject({ ready: true, description: 'دفتر کا کرایہ 😀' });
    const huge = parseSheetImport(csv(`A,2026-11-18,5300,${'d'.repeat(100_000)},100,,`, 'A,2026-11-18,1100,x,,100,'), CONTEXT);
    expect(codesOf(huge, 2)).toEqual(['text_too_long']);
    expect(huge.rows[0].description.length).toBe(300);
  });

  it('SQL-looking text is only text', () => {
    const r = parseSheetImport(csv(`A,2026-11-18,5300,"x'); DROP TABLE journal_entries;--",100,,`, `A,2026-11-18,1100,ok,,100,`), CONTEXT);
    expect(r.entries[0].description).toBe("x'); DROP TABLE journal_entries;--");
  });

  it('a file of only separators and quotes is empty or refused, never a crash', () => {
    for (const text of [',,,,', '"""', '""', '\n\n\n', '"', ',"', '\r', '"\n"']) {
      expect(() => parseSheetImport(text, CONTEXT)).not.toThrow();
    }
    expect(parseSheetImport(',,,,', CONTEXT).fileErrors.map((e) => e.code)).toEqual(['empty']);
    expect(parseSheetImport('"', CONTEXT).fileErrors.map((e) => e.code)).toEqual(['bad_quotes']);
  });

  it('a very wide header and a very deep ref list stay fast and correct', () => {
    const wide = `${HEADER}${',x'.repeat(2000)}`;
    expect(parseSheetImport(wide, CONTEXT).fileErrors.some((e) => e.code === 'unknown_column')).toBe(true);
    const started = Date.now();
    const lines = Array.from({ length: 2500 }, (_, i) => pair(`R${i}`, { amount: `${(i % 997) + 1}.00` })).flat();
    const r = parseSheetImport(csv(...lines), CONTEXT);
    expect(r.summary.rowCount).toBe(5000);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

/* ------------------------------------------------------------------ bytes to text */

describe('decodeImportFile (an upload becomes text, or a file error)', () => {
  const enc = (s: string) => new TextEncoder().encode(s);

  it('reads UTF-8, with or without a byte-order mark, including Urdu text', () => {
    expect(decodeImportFile(enc('ref,date\n'))).toEqual({ ok: true, text: 'ref,date\n' });
    expect(decodeImportFile(Uint8Array.from([0xef, 0xbb, 0xbf, ...enc('ref')]))).toEqual({ ok: true, text: 'ref' });
    expect(decodeImportFile(enc('کرایہ'))).toEqual({ ok: true, text: 'کرایہ' });
  });

  it('refuses an empty upload and more than 2 MB', () => {
    expect(decodeImportFile(new Uint8Array(0))).toEqual({ ok: false, fileErrors: [{ code: 'empty', message: 'The file is empty' }] });
    const big = decodeImportFile(new Uint8Array(IMPORT_MAX_BYTES + 1).fill(0x61));
    expect(big).toMatchObject({ ok: false });
    expect(big.ok === false && big.fileErrors[0].code).toBe('file_too_large');
    expect(decodeImportFile(new Uint8Array(IMPORT_MAX_BYTES).fill(0x61)).ok).toBe(true);
  });

  it('refuses Excel files: the zip signature, the old binary signature, or any NUL byte', () => {
    const fail = (bytes: number[]) => decodeImportFile(Uint8Array.from(bytes));
    for (const bytes of [[0x50, 0x4b, 0x03, 0x04, 1, 2], [0x50, 0x4b, 0x05, 0x06], [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1], [0x61, 0x62, 0x00, 0x63]]) {
      const r = fail(bytes);
      expect(r.ok).toBe(false);
      expect(r.ok === false && r.fileErrors).toEqual([{ code: 'excel_not_supported', message: EXCEL_MESSAGE }]);
    }
  });

  it('refuses UTF-16 and a file saved in the Windows code page, and says to save as UTF-8', () => {
    const utf16 = decodeImportFile(Uint8Array.from([0xff, 0xfe, 0x72, 0x00, 0x65, 0x00]));
    expect(utf16.ok === false && utf16.fileErrors[0].code).toBe('not_utf8');
    expect(decodeImportFile(Uint8Array.from([0xfe, 0xff, 0x00, 0x72])).ok).toBe(false);
    const cp1252 = decodeImportFile(Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    expect(cp1252.ok === false && cp1252.fileErrors[0]).toEqual({ code: 'not_utf8', message: 'This file is not saved as UTF-8 text. Save it as CSV (UTF-8) first' });
    expect(decodeImportFile(Uint8Array.from([0xc0, 0xaf])).ok).toBe(false); // an overlong form is not UTF-8
  });

  it('what it returns can be parsed straight away', () => {
    const decoded = decodeImportFile(enc(`\uFEFF${EXAMPLE_B}`));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(parseSheetImport(decoded.text, CONTEXT).summary.goodEntryCount).toBe(2);
  });
});

/* ------------------------------------------------------------------ small helpers */

describe('small helpers', () => {
  it('rowsText', () => {
    expect(rowsText([2])).toBe('row 2');
    expect(rowsText([2, 3])).toBe('rows 2 to 3');
    expect(rowsText([4, 2, 3])).toBe('rows 2 to 4');
    expect(rowsText([2, 5])).toBe('rows 2 and 5');
    expect(rowsText([2, 5, 9])).toBe('rows 2, 5 and 9');
  });

  it('previewHeader and saveButtonLabel in every case', () => {
    expect(previewHeader({ rowCount: 12, entryCount: 4, goodEntryCount: 4, goodRowCount: 12, errorRowCount: 0 })).toBe('12 rows, 12 good rows in 4 entries');
    expect(previewHeader({ rowCount: 2, entryCount: 1, goodEntryCount: 0, goodRowCount: 0, errorRowCount: 2 })).toBe('2 rows, no good rows, 2 rows need fixing');
    expect(previewHeader({ rowCount: 3, entryCount: 2, goodEntryCount: 0, goodRowCount: 0, errorRowCount: 3 })).toBe('3 rows, no good rows, 3 rows need fixing');
    expect(previewHeader({ rowCount: 3, entryCount: 2, goodEntryCount: 1, goodRowCount: 2, errorRowCount: 1 })).toBe('3 rows, 2 good rows in 1 entry, 1 row needs fixing');
    expect(saveButtonLabel({ rowCount: 3, entryCount: 2, goodEntryCount: 0, goodRowCount: 0, errorRowCount: 3 })).toBeNull();
    expect(saveButtonLabel({ rowCount: 3, entryCount: 1, goodEntryCount: 1, goodRowCount: 1, errorRowCount: 2 })).toBe('Save 1 good row as a draft');
    expect(saveButtonLabel({ rowCount: 12, entryCount: 6, goodEntryCount: 2, goodRowCount: 4, errorRowCount: 8 })).toBe('Save 4 good rows as drafts');
  });

  it('the "also submit" box of a form: only "true" turns it on; garbage is not understood', () => {
    expect(parseSubmitFlag('true')).toBe(true);
    expect(parseSubmitFlag(' TRUE ')).toBe(true);
    expect(parseSubmitFlag('false')).toBe(false);
    expect(parseSubmitFlag('')).toBe(false);
    expect(parseSubmitFlag(undefined)).toBe(false);
    expect(parseSubmitFlag(null)).toBe(false);
    for (const odd of ['yes', '1', 'on', 'truee', 1, true, {}, ['true']]) expect(parseSubmitFlag(odd)).toBeNull();
  });

  it('the history note keeps the file name only, without folders or control characters', () => {
    expect(importNote('november.csv', 'b-1')).toBe('Imported from november.csv (batch b-1)');
    expect(importNote('C:\\Users\\x\\Desktop\\nov.csv', 'b-1')).toBe('Imported from nov.csv (batch b-1)');
    expect(importNote('../../etc/passwd', 'b-1')).toBe('Imported from passwd (batch b-1)');
    expect(importNote('a\nb\u0000.csv', 'b-1')).toBe('Imported from a b .csv (batch b-1)');
    expect(importNote('', 'b-1')).toBe('Imported from a file (batch b-1)');
    expect(importNote('x'.repeat(500), 'b-1').length).toBeLessThan(180);
  });

  it('parseImportDate keeps real days only', () => {
    expect(parseImportDate('2026-11-18')).toBe('2026-11-18');
    expect(parseImportDate(' 2026-11-18 ')).toBe('2026-11-18');
    expect(parseImportDate('2026-02-29')).toBeNull();
    expect(parseImportDate('2026-11-18x')).toBeNull();
    expect(parseImportDate('')).toBeNull();
  });

  it('the status of a file problem', () => {
    const codes: ImportErrorCode[] = ['no_file', 'empty', 'missing_columns', 'excel_not_supported', 'too_many_rows', 'bad_quotes', 'not_utf8'];
    for (const c of codes) expect(importFileErrorStatus(c)).toBe(400);
    expect(importFileErrorStatus('file_too_large')).toBe(413);
  });
});

/* ------------------------------------------------------------------ the two-pass duplicate check and echoed cells */

describe('what the service needs around the parser', () => {
  it('existingLookupKeys: one (date, total) pair per ready entry, without repeats', () => {
    const r = parseSheetImport(EXAMPLE_B, CONTEXT);
    expect(existingLookupKeys(r)).toEqual([
      { date: '2026-11-18', total: '15000.00' },
      { date: '2026-11-19', total: '1250.00' },
    ]);
    expect(existingLookupKeys(parseSheetImport(csv('A,2026-11-18,5300,x,1,,'), CONTEXT))).toEqual([]);
    const twice = parseSheetImport(csv(...pair('A', { amount: '10' }), ...pair('B', { amount: '10', debitAccount: '5200' })), CONTEXT);
    expect(existingLookupKeys(twice)).toEqual([{ date: '2026-11-18', total: '10.00' }]);
  });

  it('first read with nothing in the books, then again with what the lookup found: the second read marks the duplicate', () => {
    const file = csv('A,2026-11-18,5300,Internet top-up,15000,,', 'A,2026-11-18,1100,Internet top-up,,15000,');
    const first = parseSheetImport(file, CONTEXT);
    expect(first.entries[0].ready).toBe(true);
    expect(existingLookupKeys(first)).toEqual([{ date: '2026-11-18', total: '15000.00' }]);
    const found = [{ number: 'JE-2026-0042', date: '2026-11-18', status: 'posted', lines: [{ accountCode: '5300', debit: '15000.00', credit: '0' }, { accountCode: '1100', debit: '0', credit: '15000.00' }] }];
    const second = parseSheetImport(file, withExisting(found));
    expect(second.entries[0].ready).toBe(false);
    expect(planCommit(second)).toMatchObject({ creatable: [], skipped: [{ ref: 'A', errors: [{ code: 'duplicate_of_existing' }] }] });
  });

  it('a commit that reads the file again drops an entry whose month was closed since the preview', () => {
    const file = csv(...pair('A', { date: '2026-11-18' }), ...pair('B', { date: '2026-11-19', amount: '5' }));
    expect(planCommit(parseSheetImport(file, CONTEXT)).creatable.map((e) => e.ref)).toEqual(['A', 'B']);
    const later = planCommit(parseSheetImport(file, { ...CONTEXT, closedMonths: [...CONTEXT.closedMonths, '2026-11'] }));
    expect(later.creatable).toEqual([]);
    expect(later.skipped.map((x) => [x.ref, x.errors.map((e) => e.code)])).toEqual([
      ['A', ['period_closed']],
      ['B', ['period_closed']],
    ]);
  });

  it('a hostile cell is echoed back cut short, never in full', () => {
    const huge = 'Z'.repeat(50_000);
    const r = parseSheetImport(csv(`${huge},${huge},${huge},x,1,,${huge}`, `${huge},2026-11-18,1100,x,,1,`), CONTEXT);
    const row = r.rows[0];
    expect(row.ref.length).toBe(60);
    expect(row.date.length).toBe(60);
    expect(row.accountCode.length).toBe(60);
    expect(row.project.length).toBe(60);
    expect(r.entries[0].ref.length).toBe(60);
    expect(JSON.stringify(r).length).toBeLessThan(5000);
  });
});

/* ------------------------------------------------------------------ review fixes F3 and F6 */

const chars = (...codes: number[]): string => String.fromCodePoint(...codes);

describe('review fix F3: the reader stops building records at the cap and keeps the same answers', () => {
  const grouped = (n: number): string => n.toLocaleString('en-US');

  it('a 2 MB file of one-letter lines builds 5,001 records at most and still counts every line (the early stop, measured)', () => {
    const lines = IMPORT_MAX_BYTES / 2; // 1,048,576 lines of "a\n"
    const text = 'a\n'.repeat(lines);
    expect(text.length).toBe(IMPORT_MAX_BYTES);
    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const read = readCsvRecords(text, IMPORT_MAX_ROWS + 1);
    const ms = performance.now() - started;
    const heapMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
    console.info(`F3 early stop: ${grouped(lines)} lines read in ${ms.toFixed(0)} ms, ${read.records.length} records built, heap change about ${heapMb.toFixed(1)} MB`);
    expect(read.records).toHaveLength(IMPORT_MAX_ROWS + 1);
    expect(read.total).toBe(lines); // the rest is counted, not built
    expect(read.openQuoteRow).toBeNull();
    expect(read.records[IMPORT_MAX_ROWS].row).toBe(IMPORT_MAX_ROWS + 1);
  });

  it('the same file as an import: 400 too_many_rows with the true number of rows, in the same words as before', () => {
    const n = Math.floor((IMPORT_MAX_BYTES - HEADER.length - 1) / 2);
    const file = `${HEADER}\n${'a\n'.repeat(n)}`;
    expect(Buffer.byteLength(file)).toBeLessThanOrEqual(IMPORT_MAX_BYTES);
    const r = parseSheetImport(file, CONTEXT);
    expect(r.fileErrors).toEqual([{ code: 'too_many_rows', message: `At most 5,000 rows per file; this file has ${grouped(n)}` }]);
    expect(r.rows).toEqual([]);
    expect(planCommit(r).creatable).toEqual([]);
  });

  it('5,001 data rows still say "this file has 5,001" (blank rows are not counted); 5,000 rows with a blank row among them are fine', () => {
    const row = (i: number) => `R${i},2026-11-01,5300,x,1,,`;
    const over = Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => row(i)).flatMap((r, i) => (i % 1000 === 0 ? ['', r, ',,,,,,'] : [r]));
    expect(parseSheetImport(csv(...over), CONTEXT).fileErrors).toEqual([{ code: 'too_many_rows', message: 'At most 5,000 rows per file; this file has 5,001' }]);
    const exact = Array.from({ length: IMPORT_MAX_ROWS }, (_, i) => (i === 10 ? '' : row(i)));
    const ok = parseSheetImport(csv(...exact), CONTEXT);
    expect(ok.fileErrors).toEqual([]);
    expect(ok.summary.rowCount).toBe(IMPORT_MAX_ROWS - 1);
  });

  it('bounded reading gives the same first records, row numbers and total as unbounded reading, for any text', () => {
    const texts = [
      'a,b\r\n\r\nc,"d\n""e"""\n,,\nx,y\n',
      '﻿h1,h2\n"q ""1""",2\n   ,  \n"",\n3,"multi\nline"\nlast',
      'one\n\n\n\ntwo\r\rthree\n"four"five,"six"\n',
      'a,b,c\n1,2\n3,4,5,6\n',
      '',
      '\n\n',
    ];
    for (const text of texts) {
      const all = readCsvRecords(text);
      for (const keep of [0, 1, 2, 3, 100]) {
        const some = readCsvRecords(text, keep);
        expect(some.total, `${JSON.stringify(text)} keep ${keep}`).toBe(all.total);
        expect(some.openQuoteRow).toBe(all.openQuoteRow);
        expect(some.records).toEqual(all.records.slice(0, keep));
      }
      expect(all.total).toBe(all.records.length);
    }
  });

  it('an unclosed quote after the cap is still found (the file is scanned to its end), and it is reported first, as before', () => {
    const text = `${HEADER}\n${'a\n'.repeat(6000)}"never closed,1\n`;
    expect(readCsvRecords(text, IMPORT_MAX_ROWS + 1).openQuoteRow).toBe(6002);
    expect(parseSheetImport(text, CONTEXT).fileErrors).toEqual([{ code: 'bad_quotes', message: 'A quote opened near row 6002 is never closed. Check the quotes in the file' }]);
  });

  it('a row of two million commas: a blank row costs nothing; with one letter at the very end it keeps 20,000 cells and counts them all', () => {
    expect(readCsvRecords(','.repeat(2_000_000))).toMatchObject({ records: [], total: 0, openQuoteRow: null });
    const wide = readCsvRecords(`${','.repeat(1_999_999)}x`, 10);
    expect(wide.total).toBe(1);
    expect(wide.records).toHaveLength(1);
    expect(wide.records[0].fields).toHaveLength(IMPORT_MAX_CELLS);
    expect(wide.records[0].cells).toBe(2_000_000);
    // as an import: the row is refused in the same words as any row with too many cells, with the true count
    const r = parseSheetImport(`${HEADER}\nA,2026-11-18,5300,x,1,,\n${','.repeat(1_999_999)}x`, CONTEXT);
    expect(r.fileErrors).toEqual([]);
    expect(codesOf(r, 3)).toEqual(['wrong_column_count']);
    expect(messagesOf(r, 3)).toEqual(['This row has 2000000 cells but the first row has 7. Write text that contains a comma inside quotes']);
  });

  it('a first row with more than 20,000 cells is refused as a file error (it can only be wrong)', () => {
    const r = parseSheetImport(`${HEADER}${','.repeat(IMPORT_MAX_CELLS)}\nA,2026-11-18,5300,x,1,,`, CONTEXT);
    expect(r.fileErrors).toHaveLength(1);
    expect(r.fileErrors[0].code).toBe('unknown_column');
    expect(r.rows).toEqual([]);
  });

  it('a row of exactly as many cells as the first row is untouched by the cap', () => {
    const r = parseSheetImport(csv(...pair('A')), CONTEXT);
    expect(r.fileErrors).toEqual([]);
    expect(r.summary).toMatchObject({ rowCount: 2, goodEntryCount: 1 });
    expect(readCsvRecords('a,b,c').records[0].cells).toBeUndefined();
  });
});

describe('review fix F6: invisible and direction marks in a text cell are removed, as the typed-in routes refuse them', () => {
  it('removes the zero-width space, the direction marks, the Arabic letter mark, a byte-order mark inside the text and the word joiners', () => {
    for (const code of [0x200b, 0x200e, 0x200f, 0x061c, 0xfeff, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(cleanCellText(`pay${chars(code)}roll`), `U+${code.toString(16)}`).toBe('payroll');
    }
    expect(cleanCellText(`${chars(0x200b)}  ${chars(0x200f)}`)).toBe('');
  });

  it('keeps the joiner and non-joiner that Urdu and Persian spelling needs, and every other script', () => {
    expect(cleanCellText(`a${chars(0x200c)}b${chars(0x200d)}c`)).toBe(`a${chars(0x200c)}b${chars(0x200d)}c`);
    expect(cleanCellText('دفتر کا کرایہ')).toBe('دفتر کا کرایہ');
  });

  it('a zero-width mark can no longer hide a different reference or description in a file', () => {
    const hidden = (text: string) => text.replaceAll('@', chars(0x200b));
    const r = parseSheetImport(csv(hidden('A@1,2026-11-18,5300,rent@ and rates,100,,'), hidden('A1,2026-11-18,1100,x,,100,')), CONTEXT);
    expect(r.fileErrors).toEqual([]);
    expect(r.entries).toHaveLength(1); // "A<zero-width>1" and "A1" are the same reference
    expect(r.entries[0]).toMatchObject({ ref: 'A1', ready: true, description: 'rent and rates' });
  });
});
