import { describe, expect, it } from 'vitest';
import { watermarkLine } from '../../common/export/watermark';
import { csvText } from '../../common/text-safety';
import {
  AUDIT_CSV_BOM,
  AUDIT_CSV_COLUMNS,
  AUDIT_EXPORT_MAX_ROWS,
  auditExportFileName,
  auditExportRowCount,
  auditExportRows,
  auditExportTooLarge,
  auditToCsv,
  changesCell,
} from './audit-export-format';
import { presentAuditRow, type PresentedAuditRow, type RawAuditRow } from './audit-present';
import { NO_RIGHTS } from './audit-redact';

const AT = new Date('2027-01-12T09:05:00.000Z'); // 14:05 in Pakistan
const WATERMARK = watermarkLine('ACV-0003', AT, 'highly_confidential');

const raw = (over: Partial<RawAuditRow> = {}): RawAuditRow => ({
  id: 'a1',
  occurredAt: new Date('2026-11-20T09:05:07.123Z'),
  actorEmpId: 'ACV-0003',
  action: 'org.level.changed',
  targetType: 'employee',
  targetId: 'ACV-0013',
  outcome: 'success',
  reason: 'Promoted after the review',
  details: { before: { level: 5 }, after: { level: 3 } },
  ip: '39.45.12.7',
  requestId: 'req-1',
  seq: 7,
  hash: 'a'.repeat(64),
  prevHash: 'b'.repeat(64),
  ...over,
});

const row = (over: Partial<RawAuditRow> = {}): PresentedAuditRow => presentAuditRow(raw(over), NO_RIGHTS);

/** Splits a CSV text into lines (CRLF). Cells in these tests never hold a line break unless a test says so. */
const lines = (csv: string): string[] => csv.split('\r\n').slice(0, -1);

describe('auditToCsv', () => {
  it('writes the watermark first, then the header, then one line per row, each ending with CRLF', () => {
    const csv = auditToCsv(WATERMARK, [row(), row({ id: 'a2', seq: 8, action: 'finance.entry.approved', targetType: 'journal_entry', targetId: 'JE-1', reason: null, details: null })]);
    expect(csv.endsWith('\r\n')).toBe(true);
    const out = lines(csv);
    expect(out).toHaveLength(4);
    expect(out[0]).toBe(`"${WATERMARK}"`);
    expect(out[0]).toContain('HIGHLY CONFIDENTIAL, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)');
    expect(out[1]).toBe('seq,at,emp_id,module,action,raw_action,outcome,record_type,record_id,summary,reason,changes,hash,prev_hash');
    expect(out[2]).toBe(
      `7,2026-11-20T09:05:07.123Z,ACV-0003,Access,permission_change,org.level.changed,success,employee,ACV-0013,Changed the level of ACV-0013 (Level: 5 → 3),Promoted after the review,Level: 5 → 3,${'a'.repeat(64)},${'b'.repeat(64)}`,
    );
    expect(out[3]).toBe(
      `8,2026-11-20T09:05:07.123Z,ACV-0003,Ledger,approve,finance.entry.approved,success,journal_entry,JE-1,Approved journal entry JE-1,,,${'a'.repeat(64)},${'b'.repeat(64)}`,
    );
  });

  it('has the fourteen columns of the design, in order', () => {
    expect(AUDIT_CSV_COLUMNS).toHaveLength(14);
    expect([...AUDIT_CSV_COLUMNS].slice(0, 3)).toEqual(['seq', 'at', 'emp_id']);
    expect(auditExportRows([]).length).toBe(1); // the header row only
  });

  it('writes a row that is not chained yet with empty seq and hash cells', () => {
    const out = lines(auditToCsv(WATERMARK, [row({ seq: null, hash: null, prevHash: null })]));
    expect(out[2].startsWith(',2026-11-20T09:05:07.123Z,')).toBe(true);
    expect(out[2].endsWith(',,')).toBe(true);
  });

  it('writes only the watermark and the header when there are no rows', () => {
    expect(lines(auditToCsv(WATERMARK, []))).toHaveLength(2);
  });

  it('adds no byte-order mark itself and offers the constant for the caller', () => {
    const csv = auditToCsv(WATERMARK, []);
    expect(csv.charCodeAt(0)).toBe('"'.charCodeAt(0));
    expect(AUDIT_CSV_BOM).toBe('﻿');
    expect(AUDIT_CSV_BOM).toHaveLength(1);
  });

  it('refuses a watermark that is missing, not HIGHLY CONFIDENTIAL, or more than one line', () => {
    const plain = watermarkLine('ACV-0003', AT);
    expect(() => auditToCsv('', [])).toThrow(/HIGHLY CONFIDENTIAL/);
    expect(() => auditToCsv(plain, [])).toThrow(/HIGHLY CONFIDENTIAL/);
    expect(() => auditToCsv('Confidential, exported by ACV-0003', [])).toThrow();
    expect(() => auditToCsv(`${WATERMARK}\r\n=cmd|' /C calc'!A0`, [])).toThrow();
    expect(() => auditToCsv(`${WATERMARK}\nsecond line`, [])).toThrow();
  });
});

describe('every cell is neutralised', () => {
  const dangerous = ['=HYPERLINK("http://evil","x")', '+1+1', '-5 days', '@SUM(A1)', '\t=1', '\r=1', '  =1+1', '\u0001=1', '＝cmd', '＋1', '－1', '＠x', '−1', ' =1'];

  it.each(dangerous)('a reason, summary-making id and employee id of %j never starts a formula', (value) => {
    const csv = auditToCsv(WATERMARK, [row({ reason: value, targetId: value, actorEmpId: value, action: value, targetType: value, requestId: value })]);
    // parse the data line back into cells with a small CSV reader and check no cell starts with a formula character
    const cells = parseCsvLine(csv.split('\r\n').slice(2).join('\r\n').replace(/\r\n$/, ''));
    for (const cell of cells) expect(startsAFormula(cell), JSON.stringify(cell)).toBe(false);
  });

  it('neutralises the change text too (an old or new value that is a formula)', () => {
    const csv = auditToCsv(WATERMARK, [row({ details: { before: { note: '=1+1' }, after: { note: '@x' } } })]);
    const cells = parseCsvLine(csv.split('\r\n')[2]);
    const changes = cells[AUDIT_CSV_COLUMNS.indexOf('changes')];
    expect(changes).toBe('Note: =1+1 → @x'); // starts with a letter: the formula is inside a sentence, not at the start of the cell
    for (const cell of cells) expect(startsAFormula(cell)).toBe(false);
  });

  it('writes seq as a plain number, never prefixed', () => {
    const out = lines(auditToCsv(WATERMARK, [row({ seq: 123456 })]));
    expect(out[2].startsWith('123456,')).toBe(true);
  });

  it('quotes a cell with a comma, a quote or a line break and keeps it in one cell', () => {
    const csv = auditToCsv(WATERMARK, [row({ reason: 'He said, "ok"\nsecond line' })]);
    const cells = parseCsvLine(csv.split('\r\n').slice(2).join('\r\n').replace(/\r\n$/, ''));
    expect(cells).toHaveLength(14);
    expect(cells[10]).toBe('He said, "ok"\nsecond line');
  });

  it('cuts an enormous cell', () => {
    const csv = auditToCsv(WATERMARK, [row({ reason: 'x'.repeat(5000) })]);
    const cells = parseCsvLine(csv.split('\r\n')[2]);
    expect(cells[10].length).toBe(2000);
    expect(cells[10].endsWith('…')).toBe(true);
  });
});

describe('what never reaches the file', () => {
  it('has no secret, account number, IBAN, CNIC or salary, and no raw JSON dump', () => {
    const csv = auditToCsv(WATERMARK, [
      row({
        action: 'employee.pay.updated',
        targetType: 'employee',
        details: { before: { salary: 100000, apiKey: 'KEY-AAA', accountNumber: '0123456789012' }, after: { salary: 120000, apiKey: 'KEY-BBB', cnic: '35202-1234567-1', level: 5, extra: { password: 'p@ss' } } },
        reason: 'Raise; paid to PK36SCBL0000001123456702, CNIC 35202-1234567-1',
      }),
    ]);
    for (const secret of ['KEY-AAA', 'KEY-BBB', '0123456789012', '100000', '120000', 'PK36SCBL', '35202-1234567-1', 'p@ss']) expect(csv, secret).not.toContain(secret);
    expect(csv).not.toContain('{"');
    expect(csv).not.toContain('[{');
    expect(csv).toContain('Raise; paid to [hidden], CNIC [hidden]');
  });

  it('writes a nested value as short text, not a JSON dump of a whole object', () => {
    const cell = changesCell([{ field: 'Weights', from: '', to: '{"a":1}' }]);
    expect(cell).toBe('Weights: empty → {"a":1}'); // the screen already limits nested values; the export never dumps `details` itself
    expect(changesCell([{ field: 'Phone', from: '', to: 'changed' }])).toBe('Phone');
  });

  it('keeps a change value on one line and cuts a very long one', () => {
    expect(changesCell([{ field: 'Note', from: 'a\nb\tc', to: 'x'.repeat(500) }])).toBe(`Note: a b c → ${'x'.repeat(299)}…`);
  });
});

describe('limits and names', () => {
  it('allows 20,000 rows and refuses 20,001', () => {
    expect(AUDIT_EXPORT_MAX_ROWS).toBe(20_000);
    expect(auditExportTooLarge(20_000)).toBe(false);
    expect(auditExportTooLarge(20_001)).toBe(true);
    expect(auditExportTooLarge(0)).toBe(false);
  });

  it('counts the audit rows (not the watermark or header lines)', () => {
    expect(auditExportRowCount([1, 2, 3])).toBe(3);
    expect(auditExportRowCount([])).toBe(0);
  });

  it('names the file with the class word and a safe name', () => {
    expect(auditExportFileName('2026-10-01', '2026-10-31')).toBe('audit-2026-10-01-2026-10-31-HIGHLY-CONFIDENTIAL.csv');
    expect(auditExportFileName(null, undefined)).toBe('audit-all-all-HIGHLY-CONFIDENTIAL.csv');
    expect(auditExportFileName('../x"; rm', '2026-10-31')).toBe('audit-x-rm-2026-10-31-HIGHLY-CONFIDENTIAL.csv');
  });
});

/* ------------------------------------------------------------------ test helpers */

/** True when a spreadsheet could read the value as a formula (same idea as the helper, written separately for the test). */
function startsAFormula(cell: string): boolean {
  if (cell.length === 0) return false;
  if (cell.startsWith('\t') || cell.startsWith('\r')) return true;
  for (const ch of cell) {
    if ('=+-@＝＋－＠−'.includes(ch)) return true;
    if (ch.charCodeAt(0) > 0x20 && !/\s/.test(ch) && ch.charCodeAt(0) < 0x7f) return false;
    if (ch.charCodeAt(0) > 0x9f && !/\s/.test(ch)) return false;
  }
  return false;
}

/** A small CSV reader for one record (handles quotes, doubled quotes and line breaks inside quotes). */
function parseCsvLine(text: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else cell += ch;
  }
  cells.push(cell);
  return cells;
}

describe('the test helper itself', () => {
  it('reads quotes, commas and line breaks', () => {
    expect(parseCsvLine('a,"b,c","d ""q""\ne",')).toEqual(['a', 'b,c', 'd "q"\ne', '']);
    expect(csvText('=1')).toBe("'=1");
    expect(startsAFormula("'=1")).toBe(false);
    expect(startsAFormula('=1')).toBe(true);
    expect(startsAFormula('  =1')).toBe(true);
    expect(startsAFormula('Note: =1')).toBe(false);
  });
});
