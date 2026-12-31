import { describe, expect, it } from 'vitest';
import { exportFileName } from '../common/export/watermark';
import { activityNoteFor, activityTarget, assertBegin, assertRecord, auditDetails, EXPORT_LEVEL_MAX, exportLevelAllowed, fileHeaders, HTML_CSP, type ExportBegin, type ExportRecord } from './export-rules';

const begin = (over: Partial<ExportBegin> = {}): ExportBegin => ({ action: 'finance.export', permissionChecked: true, target: { type: 'ledger', id: '2026-09-01..2026-09-30' }, cls: 'confidential', stepUp: true, ...over });
const record = (over: Partial<ExportRecord> = {}): ExportRecord => ({ action: 'finance.export', target: { type: 'ledger', id: '2026-09-01..2026-09-30' }, format: 'csv', rows: 12, ...over });

describe('exportLevelAllowed: levels 1 to 3 only (the recorder applies it to every export)', () => {
  it('allows 1, 2 and 3; refuses 4 and above, zero, fractions, NaN, a missing level and a text', () => {
    expect(EXPORT_LEVEL_MAX).toBe(3);
    expect([1, 2, 3].map(exportLevelAllowed)).toEqual([true, true, true]);
    expect([4, 5, 10, 0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY].map(exportLevelAllowed)).toEqual(Array(8).fill(false));
    expect(exportLevelAllowed(undefined as unknown as number)).toBe(false);
    expect(exportLevelAllowed('2' as unknown as number)).toBe(false);
  });
});

describe('the headers of an exported file', () => {
  it('a CSV file is a download: text/csv in UTF-8, an attachment, never cached, never sniffed', () => {
    expect(fileHeaders('csv', 'ledger-2026-09-01-2026-09-30.csv')).toEqual({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="ledger-2026-09-01-2026-09-30.csv"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  it('a printable page is shown, not downloaded: HTML in UTF-8, no script or network allowed, never cached, never sniffed', () => {
    const headers = fileHeaders('html', 'statements-balance-sheet-2026-07-01-2026-11-30-CONFIDENTIAL.html');
    expect(headers).toEqual({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    expect(headers['Content-Security-Policy']).toBe(HTML_CSP);
    expect(headers['Content-Disposition']).toBeUndefined();
  });

  it('accepts the file names the watermark helper builds, and refuses anything that could break the header', () => {
    for (const ext of ['csv', 'html'] as const) {
      expect(() => fileHeaders(ext, exportFileName('statements', ['balance-sheet', '2026-07-01', '2026-11-30'], 'highly_confidential', ext))).not.toThrow();
    }
    for (const bad of ['', 'a b.csv', 'a"b.csv', 'a/b.csv', '../x.csv', 'x.csv\r\nSet-Cookie: a=b', 'ledger;rm.csv', '.hidden.csv', 'ä.csv']) {
      expect(() => fileHeaders('csv', bad), JSON.stringify(bad)).toThrow(/file name/);
    }
  });

  it('refuses a format that is not csv or html (no xlsx until the owner decides)', () => {
    expect(() => fileHeaders('xlsx' as never, 'a.xlsx')).toThrow(/csv or html/);
    expect(() => fileHeaders('pdf' as never, 'a.pdf')).toThrow(/csv or html/);
  });
});

describe('what a controller must say before it builds a file (begin)', () => {
  it('accepts a normal request, for both classes', () => {
    expect(() => assertBegin(begin())).not.toThrow();
    expect(() => assertBegin(begin({ cls: 'highly_confidential', action: 'audit.exported', target: { type: 'audit' } }))).not.toThrow();
    expect(() => assertBegin(begin({ action: 'payroll.bank_sheet.exported' }))).not.toThrow();
  });

  it('refuses a missing or odd action, class or target', () => {
    expect(() => assertBegin(begin({ action: '' }))).toThrow(/audit action/);
    expect(() => assertBegin(begin({ action: 'Export' }))).toThrow(/audit action/);
    expect(() => assertBegin(begin({ action: 'finance export' }))).toThrow(/audit action/);
    expect(() => assertBegin(begin({ cls: 'secret' as never }))).toThrow(/confidential/);
    expect(() => assertBegin(begin({ target: { type: '' } }))).toThrow(/target type/);
    expect(() => assertBegin(begin({ target: { type: 'Ledger lines' } }))).toThrow(/target type/);
    expect(() => assertBegin(begin({ target: { type: 'ledger', id: 'x\ny' } }))).toThrow(/target id/);
    expect(() => assertBegin(begin({ target: { type: 'ledger', id: '' } }))).toThrow(/target id/);
  });

  it('the call site must say the permission was checked and that confirm-again is wanted', () => {
    expect(() => assertBegin(begin({ permissionChecked: false as never }))).toThrow(/permission/);
    expect(() => assertBegin(begin({ stepUp: false as never }))).toThrow(/confirm again/);
    expect(() => assertBegin({ ...begin(), permissionChecked: undefined as never })).toThrow(/permission/);
  });
});

describe('what a controller must say after it built the file (record)', () => {
  it('accepts a normal record, with zero rows and with small extra facts', () => {
    expect(() => assertRecord(record())).not.toThrow();
    expect(() => assertRecord(record({ rows: 0 }))).not.toThrow();
    expect(() => assertRecord(record({ format: 'html', extra: { statement: 'balance-sheet', from: '2026-07-01', comparison: false, pages: 3, note: null } }))).not.toThrow();
  });

  it('the row count is a whole number, zero or more', () => {
    for (const rows of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5' as never]) expect(() => assertRecord(record({ rows })), String(rows)).toThrow(/row count/);
  });

  it('format and action are checked', () => {
    expect(() => assertRecord(record({ format: 'xlsx' as never }))).toThrow(/csv or html/);
    expect(() => assertRecord(record({ action: 'nope' }))).toThrow(/audit action/);
  });

  it('the extra facts can never hold the data, replace the format or the row count, or be unbounded', () => {
    expect(() => assertRecord(record({ extra: { format: 'html' } }))).toThrow(/written by the recorder/);
    expect(() => assertRecord(record({ extra: { rows: 1 } }))).toThrow(/written by the recorder/);
    expect(() => assertRecord(record({ extra: { data: 'x'.repeat(201) } }))).toThrow(/short text/);
    expect(() => assertRecord(record({ extra: { data: { a: 1 } as never } }))).toThrow(/short text/);
    expect(() => assertRecord(record({ extra: { lines: [1, 2] as never } }))).toThrow(/short text/);
    expect(() => assertRecord(record({ extra: { n: Number.NaN } }))).toThrow(/short text/);
    expect(() => assertRecord(record({ extra: { 'bad key': 'x' } }))).toThrow(/usable name/);
    const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${i}`, i]));
    expect(() => assertRecord(record({ extra: many }))).toThrow(/at most 12/);
  });
});

describe('what is written down about an export: the format and the row count, never the data', () => {
  it('the audit details are the format, the rows and the small facts, in that order', () => {
    expect(auditDetails(record())).toEqual({ format: 'csv', rows: 12 });
    expect(auditDetails(record({ rows: 0, format: 'html', extra: { statement: 'balance-sheet', final: true } }))).toEqual({ format: 'html', rows: 0, statement: 'balance-sheet', final: true });
  });

  it('the activity note carries the row count the large-export alert reads, and words without amounts', () => {
    expect(activityNoteFor(record({ rows: 1240 }))).toEqual({ target: 'ledger 2026-09-01..2026-09-30', description: 'Exported 1,240 rows of ledger (CSV)', details: { rows: 1240, format: 'csv' } });
    expect(activityNoteFor(record({ rows: 1 })).description).toBe('Exported 1 row of ledger (CSV)');
    expect(activityNoteFor(record({ rows: 0, format: 'html', target: { type: 'statement' } }))).toEqual({ target: 'statement', description: 'Exported 0 rows of statement (HTML)', details: { rows: 0, format: 'html' } });
  });

  it('the timeline target is short', () => {
    expect(activityTarget({ type: 'ledger', id: 'a'.repeat(200) }).length).toBe(120);
    expect(activityTarget({ type: 'audit' })).toBe('audit');
  });
});
