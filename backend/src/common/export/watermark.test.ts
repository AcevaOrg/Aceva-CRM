import { describe, expect, it } from 'vitest';
import { exportFileName, watermarkLine, type ExportClass } from './watermark';

describe('watermarkLine', () => {
  it('shows Pakistan time (UTC+5): 09:05 UTC is 14:05', () => {
    expect(watermarkLine('ACV-0003', new Date('2027-01-12T09:05:00Z'))).toBe('Confidential, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)');
  });

  it('the highly confidential class changes only the first words', () => {
    expect(watermarkLine('ACV-0003', new Date('2027-01-12T09:05:00Z'), 'highly_confidential')).toBe(
      'HIGHLY CONFIDENTIAL, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)',
    );
  });

  it('defaults to confidential', () => {
    const at = new Date('2027-01-12T09:05:00Z');
    expect(watermarkLine('ACV-0010', at)).toBe(watermarkLine('ACV-0010', at, 'confidential'));
  });

  it('moves to the next Pakistan day after 19:00 UTC (year, month and day roll over)', () => {
    expect(watermarkLine('ACV-0001', new Date('2026-12-31T19:00:00Z'))).toBe('Confidential, exported by ACV-0001 on 1 Jan 2027 00:00 (Pakistan time)');
    expect(watermarkLine('ACV-0001', new Date('2026-12-31T18:59:59Z'))).toBe('Confidential, exported by ACV-0001 on 31 Dec 2026 23:59 (Pakistan time)');
    expect(watermarkLine('ACV-0001', new Date('2026-01-31T20:30:00Z'))).toBe('Confidential, exported by ACV-0001 on 1 Feb 2026 01:30 (Pakistan time)');
  });

  it('pads the hour and minute to two digits and leaves the day unpadded', () => {
    expect(watermarkLine('ACV-0004', new Date('2026-03-04T00:07:00Z'))).toBe('Confidential, exported by ACV-0004 on 4 Mar 2026 05:07 (Pakistan time)');
  });

  it('uses the three-letter English month for all twelve months', () => {
    const expected = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    expected.forEach((name, i) => {
      const at = new Date(Date.UTC(2026, i, 15, 6, 0, 0));
      expect(watermarkLine('ACV-0003', at)).toContain(` on 15 ${name} 2026 11:00 `);
    });
  });

  it('handles a leap day and has no daylight saving in summer or winter', () => {
    expect(watermarkLine('ACV-0003', new Date('2028-02-29T12:00:00Z'))).toContain(' on 29 Feb 2028 17:00 ');
    expect(watermarkLine('ACV-0003', new Date('2026-07-01T12:00:00Z'))).toContain(' on 1 Jul 2026 17:00 ');
    expect(watermarkLine('ACV-0003', new Date('2026-01-01T12:00:00Z'))).toContain(' on 1 Jan 2026 17:00 ');
  });

  it('matches the shape the watermark tests of the exports look for', () => {
    const line = watermarkLine('ACV-0003', new Date('2026-11-20T09:05:00Z'));
    expect(line).toMatch(/^Confidential, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2} \(Pakistan time\)$/);
    const high = watermarkLine('ACV-0003', new Date('2026-11-20T09:05:00Z'), 'highly_confidential');
    expect(high).toMatch(/^HIGHLY CONFIDENTIAL, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2} \(Pakistan time\)$/);
  });
});

describe('exportFileName', () => {
  it('builds the example of the design', () => {
    expect(exportFileName('statements', ['balance-sheet', '2026-07-01', '2026-11-30'], 'confidential', 'csv')).toBe(
      'statements-balance-sheet-2026-07-01-2026-11-30-CONFIDENTIAL.csv',
    );
  });

  it('puts HIGHLY-CONFIDENTIAL in the name for the highly confidential class and takes the html extension', () => {
    expect(exportFileName('audit', ['2026-11-01', '2026-11-30'], 'highly_confidential', 'html')).toBe('audit-2026-11-01-2026-11-30-HIGHLY-CONFIDENTIAL.html');
  });

  it('works with no parts', () => {
    expect(exportFileName('sheet', [], 'confidential', 'csv')).toBe('sheet-CONFIDENTIAL.csv');
  });

  it('lower-cases the words and turns anything outside a-z and 0-9 into one hyphen', () => {
    expect(exportFileName('Statements', ['Balance Sheet', 'P&L / "Q1"'], 'confidential', 'csv')).toBe('statements-balance-sheet-p-l-q1-CONFIDENTIAL.csv');
  });

  it('never lets a space, a slash, a backslash, a quote, a dot, unicode or a line break through (only the class word keeps capitals)', () => {
    const hostile = ['../../etc/passwd', 'a b', 'a\\b', 'a"b', "a'b", 'a.b', 'café 東京', 'x\r\ny', '  ', '---', ''];
    for (const cls of ['confidential', 'highly_confidential'] as ExportClass[]) {
      for (const ext of ['csv', 'html'] as const) {
        const name = exportFileName('Kind X', hostile, cls, ext);
        expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*-(HIGHLY-)?CONFIDENTIAL\.(csv|html)$/);
        expect(name).not.toMatch(/\.\./);
      }
    }
    expect(exportFileName('Kind X', hostile, 'confidential', 'csv')).toBe('kind-x-etc-passwd-a-b-a-b-a-b-a-b-a-b-caf-x-y-CONFIDENTIAL.csv');
  });

  it('falls back to "export" when nothing usable is left', () => {
    expect(exportFileName('', ['  ', '///'], 'confidential', 'csv')).toBe('export-CONFIDENTIAL.csv');
  });
});
