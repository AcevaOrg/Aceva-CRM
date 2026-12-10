import { describe, expect, it } from 'vitest';
import { financialStatementExportAuditDetailsSchema } from '@aceva/contracts';
import { watermarkLine } from '../../common/export/watermark';
import { GOLDEN_USD, GOLDEN_WINDOWS } from './golden-fixtures';
import { CSV_BOM } from './statement-export-format';
import {
  EXPORT_LEVEL_MAX,
  STATEMENT_EXPORT_ACTION,
  STATEMENT_EXPORT_CLASS,
  STATEMENT_EXPORT_STEP_UP_ACTION,
  exportLevelAllowed,
  exportTargetId,
  statementExportBody,
  statementExportFacts,
  statementExportFileName,
} from './statement-export-rules';
import { convertView, usdDisplay } from './statement-usd';
import { goldenStatementView } from './statement-view.testkit';

const WM = watermarkLine('ACV-0003', new Date('2027-01-12T09:05:00.000Z'), STATEMENT_EXPORT_CLASS);
const view = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);

describe('who may export: levels 1 to 3 only (plan section 16)', () => {
  it('the limit is level 3', () => {
    expect(EXPORT_LEVEL_MAX).toBe(3);
  });

  it('levels 1, 2 and 3 are allowed', () => {
    expect([1, 2, 3].map(exportLevelAllowed)).toEqual([true, true, true]);
  });

  it('levels 4 and 5 are refused (Finance, Sales, a developer)', () => {
    expect([4, 5, 6, 10].map(exportLevelAllowed)).toEqual([false, false, false, false]);
  });

  it('anything that is not a level from 1 to 3 is refused, so a missing or odd value never opens the door', () => {
    for (const odd of [0, -1, 2.5, 3.0001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined as unknown as number, null as unknown as number, '2' as unknown as number]) {
      expect(exportLevelAllowed(odd), String(odd)).toBe(false);
    }
  });
});

describe('what the export is called', () => {
  it('the person confirms again for statements.export, the audit row is statements.exported, the class is highly confidential (RECONCILIATION A.5)', () => {
    expect(STATEMENT_EXPORT_STEP_UP_ACTION).toBe('statements.export');
    expect(STATEMENT_EXPORT_ACTION).toBe('statements.exported');
    expect(STATEMENT_EXPORT_CLASS).toBe('highly_confidential');
  });

  it('the target of the audit row and of the confirm-again is <type>:<from>..<to>', () => {
    expect(exportTargetId('balance-sheet', '2026-07-01', '2026-08-31')).toBe('balance-sheet:2026-07-01..2026-08-31');
    expect(exportTargetId('general-ledger', '2026-07-01', '2026-07-31')).toBe('general-ledger:2026-07-01..2026-07-31');
  });
});

describe('the file name (design 5.2): only a-z, 0-9 and hyphens, ending in the class word', () => {
  it('a statement in PKR', () => {
    expect(statementExportFileName('statement', 'balance-sheet', '2026-07-01', '2026-08-31', 'PKR', 'csv')).toBe('statements-balance-sheet-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.csv');
    expect(statementExportFileName('statement', 'cash-flow', '2026-07-01', '2026-08-31', 'PKR', 'html')).toBe('statements-cash-flow-2026-07-01-2026-08-31-HIGHLY-CONFIDENTIAL.html');
  });

  it('a report has its own word', () => {
    expect(statementExportFileName('report', 'trial-balance', '2026-09-01', '2026-10-31', 'PKR', 'csv')).toBe('reports-trial-balance-2026-09-01-2026-10-31-HIGHLY-CONFIDENTIAL.csv');
  });

  it('a USD file says so, so it is never mistaken for the PKR one', () => {
    expect(statementExportFileName('statement', 'income', '2026-07-01', '2026-08-31', 'USD', 'csv')).toBe('statements-income-2026-07-01-2026-08-31-usd-HIGHLY-CONFIDENTIAL.csv');
  });

  it('nothing but letters, digits, hyphens and the extension dot can reach the name, whatever is passed in', () => {
    const hostile = statementExportFileName('statement', '../../etc/pass wd"\r\n;<x>', '2026-07-01', '2026-08-31', 'PKR', 'csv');
    expect(hostile).toMatch(/^[A-Za-z0-9-]+\.csv$/);
    expect(hostile).not.toMatch(/[\s/\\"';<>]/);
    expect(hostile.endsWith('-HIGHLY-CONFIDENTIAL.csv')).toBe(true);
  });
});

describe('the file text', () => {
  it('CSV: the byte-order mark, then the watermark as the first line (one quoted cell), then the statement', () => {
    const csv = statementExportBody('csv', view, WM);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    const lines = csv.slice(CSV_BOM.length).split('\r\n');
    expect(lines[0]).toBe(`"${WM}"`);
    expect(lines[1]).toBe('Balance sheet,As at 2026-08-31,PKR');
    expect(lines[2]).toBe('Line,Code,Amount');
  });

  it('HTML: a complete page with the watermark in the header and in the print footer, no byte-order mark', () => {
    const html = statementExportBody('html', view, WM);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`<header class="watermark">${WM}</header>`);
    expect(html).toContain(`<footer class="print-footer">${WM}</footer>`);
    expect(html).not.toContain('<script');
    expect(html.charCodeAt(0)).not.toBe(0xfeff);
  });

  it('a PKR file says nothing about a conversion; a USD file states the rate and its day', () => {
    const pkr = statementExportBody('csv', view, WM);
    expect(pkr).not.toMatch(/converted at|per USD|rate of/i); // (an account may be named "Bank: USD account": that is data, not a conversion)
    const usd = convertView(view, usdDisplay(GOLDEN_USD.rate, GOLDEN_USD.rateDate));
    const csv = statementExportBody('csv', usd, WM);
    expect(csv).toContain(`converted at ${GOLDEN_USD.rate} PKR per USD (rate of ${GOLDEN_USD.rateDate})`);
    expect(statementExportBody('html', usd, WM)).toContain(`Converted at ${GOLDEN_USD.rate} PKR per USD (rate of`);
  });
});

describe('what the audit row keeps next to the format and the rows', () => {
  it('the display currency and the status, and nothing else', () => {
    const facts = statementExportFacts(view);
    expect(facts).toEqual({ currency: 'PKR', status: 'draft' });
    expect(statementExportFacts({ currency: 'USD', status: 'final' })).toEqual({ currency: 'USD', status: 'final' });
  });

  it('together with the format and the rows it is exactly the details the contract allows', () => {
    const details = { format: 'csv', rows: 17, ...statementExportFacts(view) };
    expect(financialStatementExportAuditDetailsSchema.parse(details)).toEqual(details);
  });
});
