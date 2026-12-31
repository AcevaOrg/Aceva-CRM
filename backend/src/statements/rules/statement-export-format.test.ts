import { describe, expect, it } from 'vitest';
import type { FinancialStatementView } from '@aceva/contracts';
import { watermarkLine } from '../../common/export/watermark';
import { csvText } from '../../common/text-safety';
import { arAgingTable, generalLedgerTable, profitTable, trialBalanceTable } from './report-tables';
import { CSV_BOM, STATEMENT_EXPORT_TITLES, exportRowCount, statementToCsv, statementToCsvRows, statementToHtml } from './statement-export-format';
import { mergeCompare } from './statement-compare';
import { PKR_DISPLAY, USD_ROUNDING_NOTE, convertView, usdDisplay } from './statement-usd';
import { buildTrialBalance } from './trial-balance';
import { GOLDEN_ACCOUNTS, GOLDEN_JUL_AUG, GOLDEN_USD, GOLDEN_WINDOWS } from './golden-fixtures';
import { goldenFigures } from './statement-test-helpers.testkit';
import { checkToView, goldenStatementView, makeView } from './statement-view.testkit';
import { statementChecks } from './statement-checks';
import { referenceCashFlow, referenceEquity } from './statement-reference.testkit';

const WM = watermarkLine('ACV-0003', new Date('2027-01-12T09:05:00.000Z'), 'highly_confidential');
const NL = '\r\n';

const usdRate = usdDisplay(GOLDEN_USD.rate, GOLDEN_USD.rateDate);
const csvLines = (csv: string) => csv.split(NL);

/** A small statement with no USD anywhere: the PKR default must say nothing about dollars. */
const cleanView: FinancialStatementView = makeView({
  type: 'balance-sheet',
  from: '2026-07-01',
  to: '2026-08-31',
  sections: [
    {
      title: 'Assets',
      lines: [
        { key: 'acc:1', accountId: UUID_OF(1), code: '1100', label: 'Cash at bank', depth: 0, amount: '1595000.00' },
        { key: 'acc:2', accountId: UUID_OF(2), code: '1590', label: 'Accumulated depreciation', depth: 1, amount: '-7500.00' },
        { key: 'total:assets', label: 'Total assets', depth: 0, amount: '1587500.00', isTotal: true },
      ],
    },
  ],
  checks: [{ label: 'Assets must equal liabilities plus equity', left: { label: 'Total assets', amount: '1587500.00' }, right: { label: 'Liabilities + equity', amount: '1587500.00' }, pass: true }],
});

function UUID_OF(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const goldenBalanceSheet = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);

describe('CSV of a statement (design 4.17)', () => {
  const csv = statementToCsv(goldenBalanceSheet, WM);

  it('is exactly the rows of the design for the golden balance sheet at 31 Aug 2026', () => {
    expect(csvLines(csv)).toEqual([
      `"${WM}"`,
      'Balance sheet,As at 2026-08-31,PKR',
      'Line,Code,Amount',
      'Assets,,',
      'Bank: PKR current account (development),1100,1595000.00',
      'Bank: USD account (development),1110,281000.00',
      'Accounts receivable,1200,150000.00',
      'Computers and equipment,1500,450000.00',
      'Accumulated depreciation,1590,-7500.00',
      'Total assets,,2468500.00',
      'Liabilities,,',
      'Income tax payable,2300,10000.00',
      'Loans,2500,500000.00',
      'Total liabilities,,510000.00',
      'Equity,,',
      'Share capital,3100,1200000.00',
      'Retained earnings (incl. prior-year profit),3300,400000.00',
      'Dividends,3400,-50000.00',
      'Profit for the current year,,408500.00',
      'Total equity,,1958500.00',
      'Total liabilities and equity,,2468500.00',
      '',
      'Check,Left,Right,Result',
      'Assets must equal liabilities plus equity,2468500.00,2468500.00,Pass',
      '',
      'Status,Draft (live figures)',
      '',
    ]);
  });

  it('the first line is the watermark passed in, one quoted cell; the second is the title, the range and the currency', () => {
    const [first, second] = csvLines(csv);
    expect(first).toBe(csvText(WM));
    expect(first).toBe('"HIGHLY CONFIDENTIAL, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)"');
    expect(second).toBe('Balance sheet,As at 2026-08-31,PKR');
  });

  it('every row ends with CRLF and the text has no byte-order mark (the caller prepends CSV_BOM)', () => {
    expect(csv.endsWith(NL)).toBe(true);
    expect(csv.replace(/\r\n/g, '')).not.toContain('\n');
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
    expect(CSV_BOM).toBe('﻿');
    expect(csvLines(CSV_BOM + csv)[0].replace(CSV_BOM, '')).toBe(csvText(WM));
  });

  it('amounts stay real numbers: a negative amount is not turned into text', () => {
    expect(csv).toContain(',-7500.00');
    expect(csv).toContain(',-50000.00');
    expect(csv).not.toContain("'-7500.00");
    expect(csv).not.toContain("'-50000.00");
  });

  it('a range statement says "from to to" and the finance-year statements are not "as at"', () => {
    const income = goldenStatementView('income', GOLDEN_WINDOWS.julAug);
    expect(csvLines(statementToCsv(income, WM))[1]).toBe('Income statement,2026-07-01 to 2026-08-31,PKR');
  });

  it('rows are the title row, the header row, a heading per section, every line, then the checks and the status', () => {
    const rows = statementToCsvRows(goldenBalanceSheet, false);
    expect(rows[0]).toEqual(['Balance sheet', 'As at 2026-08-31', 'PKR']);
    expect(rows[1]).toEqual(['Line', 'Code', 'Amount']);
    expect(rows[2]).toEqual(['Assets', '', '']);
  });

  it('counts the lines and the table rows, not the headers (what the large-export alert counts)', () => {
    expect(exportRowCount(goldenBalanceSheet)).toBe(15);
    expect(exportRowCount(cleanView)).toBe(3);
    expect(exportRowCount({ sections: [], table: { columns: [], rows: [{ id: '1', cells: {} }, { id: '2', cells: {} }] } })).toBe(2);
    expect(exportRowCount({ sections: [] })).toBe(0);
  });
});

describe('CSV compare columns', () => {
  const previous = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.previousOfJulAug);
  const compared: FinancialStatementView = { ...goldenBalanceSheet, compare: { from: '2026-05-01', to: '2026-06-30' }, sections: mergeCompare(goldenBalanceSheet.sections, previous.sections) };
  const lines = csvLines(statementToCsv(compared, WM));

  it('adds the previous period to the title row and the two columns to the header', () => {
    expect(lines[1]).toBe('Balance sheet,As at 2026-08-31,PKR,Previous period: As at 2026-06-30');
    expect(lines[2]).toBe('Line,Code,Amount,Previous period,Change %');
    expect(lines[3]).toBe('Assets,,,,');
  });

  it('writes the previous amount and the change as plain numbers: 76.3 for total assets, empty against zero', () => {
    expect(lines).toContain('Total assets,,2468500.00,1400000.00,76.3');
    expect(lines).toContain('Bank: PKR current account (development),1100,1595000.00,1100000.00,45.0');
    expect(lines).toContain('Loans,2500,500000.00,0.00,');
    expect(lines).toContain('Accumulated depreciation,1590,-7500.00,0.00,');
    expect(lines).toContain('Profit for the current year,,408500.00,100000.00,308.5');
  });

  it('net profit August against July is -101.1 with the ASCII minus, and stays a number', () => {
    const aug = goldenStatementView('income', GOLDEN_WINDOWS.august);
    const jul = goldenStatementView('income', GOLDEN_WINDOWS.july);
    const view: FinancialStatementView = { ...aug, compare: { from: '2026-07-01', to: '2026-07-31' }, sections: mergeCompare(aug.sections, jul.sections) };
    const rows = csvLines(statementToCsv(view, WM));
    expect(rows).toContain('Net profit for the period,,-4500.00,413000.00,-101.1');
    expect(rows[1]).toBe('Income statement,2026-08-01 to 2026-08-31,PKR,Previous period: 2026-07-01 to 2026-07-31');
    const line = rows.find((l) => l.startsWith('Net profit for the period')) as string;
    expect(line).not.toContain("'");
    expect(line).not.toContain('−');
    expect(line.endsWith(',-101.1')).toBe(true);
  });

  it('the compare columns appear only when asked for, and by default only when the view has a compare period', () => {
    expect(csvLines(statementToCsv(compared, WM, false))[2]).toBe('Line,Code,Amount');
    expect(csvLines(statementToCsv(compared, WM))[2]).toBe('Line,Code,Amount,Previous period,Change %');
    expect(csvLines(statementToCsv(goldenBalanceSheet, WM))[2]).toBe('Line,Code,Amount');
    // asked for on a view that has no previous amounts: empty cells, no failure
    expect(csvLines(statementToCsv(goldenBalanceSheet, WM, true))[4]).toBe('Bank: PKR current account (development),1100,1595000.00,,');
  });
});

describe('CSV of a statement in USD', () => {
  const usd = convertView(goldenBalanceSheet, usdRate);
  const csv = statementToCsv(usd, WM);
  const lines = csvLines(csv);

  it('states the currency, the rate and the day of the rate on the title row', () => {
    expect(lines[1]).toBe('Balance sheet,As at 2026-08-31,USD,converted at 281.000000 PKR per USD (rate of 2026-08-31)');
  });

  it('carries the converted figures and the note about cents', () => {
    expect(lines).toContain('Total assets,,8784.70');
    expect(lines).toContain('Total liabilities,,1814.95');
    expect(lines).toContain('Total equity,,6969.75');
    expect(lines).toContain('Assets must equal liabilities plus equity,8784.70,8784.70,Pass');
    expect(lines.some((l) => l.startsWith('Note,"') && l.includes('few cents'))).toBe(true);
    expect(USD_ROUNDING_NOTE).toContain('few cents');
  });
});

describe('an export in PKR (the default) has no USD wording', () => {
  it('the CSV says PKR and never mentions a rate, a conversion or a dollar', () => {
    const csv = statementToCsv(cleanView, WM);
    expect(csv).toContain('PKR');
    expect(csv).not.toMatch(/usd|dollar|converted|per USD|rate/i);
    expect(csv).not.toContain('$');
  });

  it('the printable page says PKR and never mentions a rate, a conversion or a dollar', () => {
    const html = statementToHtml(cleanView, WM);
    expect(html).toContain('all amounts in PKR');
    expect(html).toContain('Amount (PKR)');
    // The logo's own bytes are left out of the search: they are a picture, not words.
    expect(html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/, '')).not.toMatch(/usd|dollar|converted|rate\b/i);
    expect(html).not.toContain('$');
  });

  it('with the PKR display passed through the converter nothing changes', () => {
    const same = convertView(cleanView, PKR_DISPLAY);
    expect(statementToCsv(same, WM)).toBe(statementToCsv(cleanView, WM));
    expect(statementToHtml(same, WM)).toBe(statementToHtml(cleanView, WM));
  });

  it('the golden statement in PKR adds no conversion wording of its own (its USD bank account is data, not conversion)', () => {
    const csv = statementToCsv(goldenBalanceSheet, WM);
    const html = statementToHtml(goldenBalanceSheet, WM);
    for (const text of [csv, html]) expect(text).not.toMatch(/converted|per USD|rounding|rate of/i);
  });
});

describe('hostile text in a CSV', () => {
  const hostile: FinancialStatementView = makeView({
    type: 'trial-balance',
    from: '2026-07-01',
    to: '2026-08-31',
    sections: [
      {
        title: '=SUM(A1:A9)',
        lines: [
          { key: '1', code: '=1+1', label: "=cmd|' /C calc'!A0", depth: 0, amount: '1.00' },
          { key: '2', code: '@x', label: '<script>alert(1)</script>', depth: 0, amount: '2.00' },
          { key: '3', label: '+1+1', depth: 0, amount: '3.00' },
          { key: '4', label: '-2+3', depth: 0, amount: '-4.00' },
          { key: '5', label: '"quoted", with comma', depth: 0, amount: '5.00' },
          { key: '6', label: 'Line1\nLine2', depth: 0, amount: '6.00' },
          { key: '7', label: '\t=tab', depth: 0, amount: '=1+1' },
          { key: '8', label: '  =spaces', depth: 0, amount: '-abc' },
        ],
      },
    ],
    checks: [{ label: '=check', left: { label: 'l', amount: '1.00' }, right: { label: 'r', amount: '1.00' }, pass: false }],
    warnings: [{ code: 'unmapped_account', message: '=HYPERLINK("http://example.test","click")' }],
    notice: '+notice',
  });
  const csv = statementToCsv(hostile, WM);

  it('can never be run as a formula: a text cell that starts with = + - @ tab or CR gets a leading apostrophe', () => {
    const lines = csv.split(NL);
    expect(lines).toContain("'=SUM(A1:A9),,");
    expect(lines).toContain("'=cmd|' /C calc'!A0,'=1+1,1.00");
    expect(lines).toContain("<script>alert(1)</script>,'@x,2.00");
    expect(lines).toContain("'+1+1,,3.00");
    expect(lines).toContain("'-2+3,,-4.00");
    expect(lines).toContain('"""quoted"", with comma",,5.00');
    expect(csv).toContain('"Line1\nLine2",,6.00');
    expect(csv).toContain("'\t=tab");
    expect(csv).toContain("'  =spaces");
  });

  it('a hostile amount is written as text with the apostrophe, never as a number or a formula', () => {
    expect(csv).toContain("'=1+1" + NL);
    expect(csv).toContain("'-abc" + NL);
  });

  it('check labels, status rows, notices and warnings are escaped the same way', () => {
    const lines = csv.split(NL);
    expect(lines).toContain("'=check,1.00,1.00,Fail");
    expect(lines).toContain("Notice,'+notice");
    expect(lines).toContain('Warning,"\'=HYPERLINK(""http://example.test"",""click"")"');
  });

  it('no cell of the whole file starts with a formula character (other than a plain number)', () => {
    for (const row of csv.split(NL)) {
      // split on commas outside quotes
      const cells = row.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, '')) ?? [];
      for (const cell of cells) {
        const text = cell.startsWith('"') ? cell.slice(1) : cell;
        if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && !/^-\d+(\.\d{1,2})?$/.test(text))) throw new Error(`Formula-like cell: ${cell}`);
      }
    }
  });
});

describe('CSV of a report', () => {
  it('trial balance: the table columns, empty cells for the unused side, the total row and its check', () => {
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug);
    const set = statementChecks(GOLDEN_ACCOUNTS, figures, GOLDEN_WINDOWS.julAug, { cash: referenceCashFlow(GOLDEN_ACCOUNTS, figures).end, equity: referenceEquity(GOLDEN_ACCOUNTS, figures).end });
    const view = makeView({ type: 'trial-balance', from: '2026-07-01', to: '2026-08-31', table: trialBalanceTable(buildTrialBalance(GOLDEN_ACCOUNTS, figures)), checks: [checkToView(set['trial-balance'])] });
    const lines = csvLines(statementToCsv(view, WM));
    expect(lines.slice(0, 5)).toEqual([
      `"${WM}"`,
      'Trial balance,As at 2026-08-31,PKR',
      'Code,Account,Debit,Credit',
      '1100,Bank: PKR current account (development),1595000.00,',
      '1110,Bank: USD account (development),281000.00,',
    ]);
    expect(lines).toContain('1590,Accumulated depreciation,,7500.00');
    expect(lines).toContain(',Total,2798500.00,2798500.00');
    expect(lines).toContain('Total debits must equal total credits,2798500.00,2798500.00,Pass');
    expect(GOLDEN_JUL_AUG.trialBalance.totalDebit).toBe('2798500.00');
    expect(exportRowCount(view)).toBe(17);
  });

  it('unpaid invoices by age: counts and money are numbers, the title row says "As at"', () => {
    const table = arAgingTable([
      { partyId: 'a', partyName: 'Client A', ageDays: 11, openBase: '100000.00' },
      { partyId: 'a', partyName: 'Client A', ageDays: 52, openBase: '50000.00' },
    ]);
    const lines = csvLines(statementToCsv(makeView({ type: 'ar-aging', from: '2026-08-01', to: '2026-08-31', table }), WM));
    expect(lines[1]).toBe('Unpaid invoices by age,As at 2026-08-31,PKR');
    expect(lines[2]).toBe('Client,Invoices,0-30 days,31-60 days,61-90 days,Over 90 days,Total');
    expect(lines[3]).toBe('Client A,2,100000.00,50000.00,0.00,0.00,150000.00');
    expect(lines[4]).toBe('Total,2,100000.00,50000.00,0.00,0.00,150000.00');
  });

  it('profit by project: a margin below zero stays a number; a hostile client name is neutralised', () => {
    const table = profitTable([{ id: null, label: '=2+2', income: '3000.00', expense: '212500.00', profit: '-209500.00' }], 'client');
    const lines = csvLines(statementToCsv(makeView({ type: 'profit-by-project', from: '2026-07-01', to: '2026-08-31', table }), WM));
    expect(lines[1]).toBe('Profit by project or client,2026-07-01 to 2026-08-31,PKR');
    expect(lines[2]).toBe('Client,Revenue,Costs,Profit,Margin');
    expect(lines[3]).toBe("'=2+2,3000.00,212500.00,-209500.00,-6983.3");
  });

  it('general ledger: opening and closing rows, empty debit and credit cells, the range as "from to to"', () => {
    const table = generalLedgerTable({
      from: '2026-07-01',
      to: '2026-07-31',
      opening: '100.00',
      lines: [{ date: '2026-07-02', entryId: UUID_OF(1), entryNumber: 'JE-2026-0001', description: 'Rent, July', debit: '0.00', credit: '40.00', balance: '60.00' }],
      closing: '60.00',
    });
    const lines = csvLines(statementToCsv(makeView({ type: 'general-ledger', from: '2026-07-01', to: '2026-07-31', table }), WM));
    expect(lines.slice(1, 6)).toEqual([
      'General ledger,2026-07-01 to 2026-07-31,PKR',
      'Date,Entry,Description,Debit,Credit,Balance',
      '2026-07-01,,Opening balance,,,100.00',
      '2026-07-02,JE-2026-0001,"Rent, July",,40.00,60.00',
      '2026-07-31,,Closing balance,,,60.00',
    ]);
  });

  it('a report has no compare columns even when asked for', () => {
    const table = arAgingTable([]);
    const view = makeView({ type: 'ar-aging', from: '2026-08-01', to: '2026-08-31', table, compare: { from: '2026-07-01', to: '2026-07-31' } });
    expect(csvLines(statementToCsv(view, WM, true))[2]).toBe('Client,Invoices,0-30 days,31-60 days,61-90 days,Over 90 days,Total');
  });

  it('every type has a title', () => {
    expect(Object.keys(STATEMENT_EXPORT_TITLES)).toHaveLength(11);
    expect(STATEMENT_EXPORT_TITLES['tax-payable']).toBe('Tax payable summary');
  });
});

describe('the status rows of a CSV', () => {
  it('a snapshot, a superseded snapshot and a final say so', () => {
    const snap = makeView({ type: 'balance-sheet', from: '2026-11-01', to: '2026-11-30', status: 'snapshot', snapshotAt: '2026-12-01T09:00:05.000Z', snapshotVersion: 1 });
    expect(csvLines(statementToCsv(snap, WM))).toContain('Status,Snapshot of 2026-12-01 (version 1)');
    // the text holds a comma, so the cell is quoted
    expect(csvLines(statementToCsv({ ...snap, superseded: true }, WM))).toContain('Status,"Snapshot of 2026-12-01 (version 1, superseded)"');
    const final = makeView({ type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', status: 'final', finalBy: 'ACV-0003', finalAt: '2027-01-05T08:00:00.000Z' });
    expect(csvLines(statementToCsv(final, WM))).toContain('Status,Final (marked by ACV-0003 on 2027-01-05)');
  });

  it('shows the notice and each warning', () => {
    const view = makeView({
      type: 'balance-sheet',
      from: '2026-07-01',
      to: '2026-08-31',
      notice: 'The closed-month snapshot is still being prepared',
      warnings: [{ code: 'unmapped_account', message: '2500 Loans has movements but no statement role' }],
    });
    const lines = csvLines(statementToCsv(view, WM));
    expect(lines).toContain('Notice,The closed-month snapshot is still being prepared');
    expect(lines).toContain('Warning,2500 Loans has movements but no statement role');
  });

  it('a failing check says Fail', () => {
    const view = makeView({ type: 'balance-sheet', from: '2026-07-01', to: '2026-08-31', checks: [{ label: 'C', left: { label: 'l', amount: '1.00' }, right: { label: 'r', amount: '2.00' }, pass: false }] });
    expect(csvLines(statementToCsv(view, WM))).toContain('C,1.00,2.00,Fail');
  });
});

/* ------------------------------------------------------------------------------------------------------------------ HTML */

const TAGS_ALLOWED = new Set(['html', 'head', 'meta', 'title', 'style', 'body', 'header', 'main', 'h1', 'h2', 'p', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'section', 'span', 'ul', 'li', 'footer', 'div', 'img', 'strong']);
const tagsIn = (html: string) => [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1].toLowerCase());
const ATTRIBUTES_ALLOWED = new Set(['lang', 'charset', 'name', 'content', 'http-equiv', 'class', 'style', 'src', 'alt', 'width']);
/** The attribute names of every real tag (quoted values are blanked first, so a "=" inside a value is not an attribute). */
const attributesIn = (html: string) =>
  [...html.matchAll(/<[a-zA-Z][^>]*>/g)].flatMap((m) => [...m[0].replace(/"[^"]*"/g, '""').matchAll(/\s([a-zA-Z-]+)=/g)].map((a) => a[1].toLowerCase()));
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

describe('printable HTML', () => {
  const html = statementToHtml(goldenBalanceSheet, WM);

  it('is a complete page: doctype, language, charset, a title, a body', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('<title>Balance sheet - As at 31 Aug 2026</title>');
    expect(html).toContain('<body>');
    expect(html.trimEnd().endsWith('</html>')).toBe(true);
  });

  it('has the watermark in the page header and again in the footer that prints on every page', () => {
    expect(html).toContain(`<header class="watermark">${WM}</header>`);
    expect(html).toContain(`<footer class="print-footer">${WM}</footer>`);
    expect(occurrences(html, WM)).toBe(2);
    expect(html.indexOf('<header class="watermark">')).toBeLessThan(html.indexOf('<h1>'));
    expect(html.indexOf('<footer class="print-footer">')).toBeGreaterThan(html.indexOf('</main>'));
  });

  it('shows the footer only when printing: hidden on screen, fixed to the bottom of every printed page', () => {
    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    expect(css).toContain('.print-footer{display:none}');
    const print = css.slice(css.indexOf('@media print'));
    expect(print).toContain('.print-footer{display:block;position:fixed');
    expect(print).toContain('bottom:0');
  });

  it('has no script, no event handler, no external file and a locked-down Content-Security-Policy', () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/<[^>]*\son[a-z]+\s*=/i);
    // The one picture is the logo, carried inside the page: nothing is fetched.
    expect(html).not.toMatch(/\b(href|action)\s*=/i);
    expect(html.match(/\bsrc\s*=\s*"[^"]{0,22}/gi)).toEqual(['src="data:image/png;base64,']);
    expect(html).not.toMatch(/url\(|@import|https?:/i);
    expect(html).toContain('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">');
  });

  it('uses only tags from a fixed list', () => {
    for (const tag of tagsIn(html)) expect(TAGS_ALLOWED.has(tag), tag).toBe(true);
  });

  it('prints amounts grouped, a negative amount in parentheses, and a heading row with no amount', () => {
    expect(html).toContain('<td class="num">2,468,500.00</td>');
    expect(html).toContain('<td class="num">(7,500.00)</td>');
    expect(html).toContain('<td class="num">(50,000.00)</td>');
    expect(html).toContain('<tr class="total"><td class="d0">Total assets</td><td></td><td class="num">2,468,500.00</td></tr>');
  });

  it('shows the note of a line, the check with both sides, and the status', () => {
    expect(html).toContain('<span class="note">USD 1,000.00</span>');
    expect(html).toContain('Assets must equal liabilities plus equity');
    expect(html).toContain('Total assets: <span class="num">2,468,500.00</span>');
    expect(html).toContain('<td class="pass">Pass</td>');
    expect(html).toContain('<p class="status">Status: Draft (live figures)</p>');
  });

  it('says what it is: title, "as at", and the currency in the heading and the amount column', () => {
    expect(html).toContain('<h1>Balance sheet</h1>');
    expect(html).toContain('<p class="meta">As at 31 Aug 2026 - all amounts in PKR</p>');
    expect(html).toContain('Amount (PKR)');
  });

  it('a failing check says Fail and a warning is listed', () => {
    const failing = makeView({
      type: 'balance-sheet',
      from: '2026-07-01',
      to: '2026-08-31',
      checks: [{ label: 'C', left: { label: 'l', amount: '1.00' }, right: { label: 'r', amount: '2.00' }, pass: false }],
      warnings: [{ code: 'unmapped_account', message: '2500 Loans has movements but no statement role' }],
      notice: 'A notice',
    });
    const page = statementToHtml(failing, WM);
    expect(page).toContain('<td class="fail">Fail</td>');
    expect(page).toContain('<li>2500 Loans has movements but no statement role</li>');
    expect(page).toContain('<p class="notice">A notice</p>');
  });

  it('the status line of a snapshot and of a final, with Pakistan dates, and the content hash when there is one', () => {
    const snap = makeView({
      type: 'balance-sheet',
      from: '2026-11-01',
      to: '2026-11-30',
      status: 'snapshot',
      snapshotAt: '2026-12-01T09:00:05.000Z',
      snapshotVersion: 2,
      integrity: { sha256: 'a'.repeat(64), verified: true, liveMatches: true },
    });
    const page = statementToHtml(snap, WM);
    expect(page).toContain('Status: Snapshot of 1 Dec 2026 (version 2)');
    expect(page).toContain(`Content hash (SHA-256): ${'a'.repeat(64)}`);
    const final = makeView({ type: 'balance-sheet', from: '2026-09-01', to: '2026-10-31', status: 'final', finalBy: 'ACV-0003', finalAt: '2027-01-05T20:00:00.000Z' });
    // 20:00 UTC is 01:00 the next day in Pakistan
    expect(statementToHtml(final, WM)).toContain('Status: Final (marked by ACV-0003 on 6 Jan 2027)');
  });

  it('indent depth is a class from a fixed list, whatever number the content carries', () => {
    const view = makeView({
      type: 'balance-sheet',
      from: '2026-07-01',
      to: '2026-08-31',
      sections: [{ title: 'S', lines: [2, 99, -3, Number.NaN, 1.7].map((depth, i) => ({ key: `k${i}`, label: `L${i}`, depth, amount: '1.00' })) }],
    });
    const page = statementToHtml(view, WM);
    expect(page).toContain('<td class="d2">L0</td>');
    expect(page).toContain('<td class="d4">L1</td>');
    expect(page).toContain('<td class="d0">L2</td>');
    expect(page).toContain('<td class="d0">L3</td>');
    expect(page).toContain('<td class="d1">L4</td>');
  });
});

describe('printable HTML compare columns', () => {
  const previous = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.previousOfJulAug);
  const compared: FinancialStatementView = { ...goldenBalanceSheet, compare: { from: '2026-05-01', to: '2026-06-30' }, sections: mergeCompare(goldenBalanceSheet.sections, previous.sections) };
  const html = statementToHtml(compared, WM);

  it('adds the previous period and the change with its sign and percent sign; a dash when there is none', () => {
    expect(html).toContain('<p class="meta">Previous period: As at 30 Jun 2026</p>');
    expect(html).toContain('<th class="num">Previous period</th><th class="num">Change</th>');
    expect(html).toContain('<td class="num">2,468,500.00</td><td class="num">1,400,000.00</td><td class="num">+76.3%</td>');
    expect(html).toContain('<td class="num">500,000.00</td><td class="num">0.00</td><td class="num">&mdash;</td>');
  });

  it('shows a negative change with the ASCII minus sign', () => {
    const aug = goldenStatementView('income', GOLDEN_WINDOWS.august);
    const jul = goldenStatementView('income', GOLDEN_WINDOWS.july);
    const page = statementToHtml({ ...aug, compare: { from: '2026-07-01', to: '2026-07-31' }, sections: mergeCompare(aug.sections, jul.sections) }, WM);
    expect(page).toContain('<td class="num">(4,500.00)</td><td class="num">413,000.00</td><td class="num">-101.1%</td>');
  });

  it('without compare there are no compare columns', () => {
    expect(statementToHtml(compared, WM, false)).not.toContain('Previous period');
  });
});

describe('printable HTML in USD', () => {
  const html = statementToHtml(convertView(goldenBalanceSheet, usdRate), WM);

  it('states the rate and its day, names the currency, and carries the converted totals and the rounding note', () => {
    expect(html).toContain('<p class="meta">Converted at 281.000000 PKR per USD (rate of 31 Aug 2026)</p>');
    expect(html).toContain('all amounts in USD');
    expect(html).toContain('Amount (USD)');
    expect(html).toContain('<td class="num">8,784.70</td>');
    expect(html).toContain('<td class="num">1,814.95</td>');
    expect(html).toContain('<td class="num">6,969.75</td>');
    expect(html).toContain(`<p class="note">${USD_ROUNDING_NOTE}</p>`);
  });
});

describe('printable HTML of a report', () => {
  const table = arAgingTable([
    { partyId: 'a', partyName: 'Client A', ageDays: 11, openBase: '100000.00' },
    { partyId: 'b', partyName: 'Client B', ageDays: 95, openBase: '5.00' },
  ]);
  const html = statementToHtml(makeView({ type: 'ar-aging', from: '2026-08-01', to: '2026-08-31', table }), WM);

  it('has the table with right-aligned money columns, grouped amounts, tones and a total row', () => {
    expect(html).toContain('<th>Client</th><th class="num">Invoices</th><th class="num">0-30 days</th>');
    expect(html).toContain('<td>Client A</td><td class="num">1</td><td class="num">100,000.00</td>');
    expect(html).toContain('<tr class="tone-danger">');
    expect(html).toContain('<tr class="total">');
    expect(html).toContain('<h1>Unpaid invoices by age</h1>');
    expect(html).toContain('As at 31 Aug 2026');
  });

  it('shows a percent as a percent and an empty cell as nothing', () => {
    const profit = profitTable([{ id: 'p', label: 'P1', income: '400000.00', expense: '60000.00', profit: '340000.00' }]);
    const page = statementToHtml(makeView({ type: 'profit-by-project', from: '2026-07-01', to: '2026-08-31', table: profit }), WM);
    expect(page).toContain('<td class="num">85%</td>');
    const ledger = generalLedgerTable({ from: '2026-07-01', to: '2026-07-31', opening: '0.00', lines: [], closing: '0.00' });
    expect(statementToHtml(makeView({ type: 'general-ledger', from: '2026-07-01', to: '2026-07-31', table: ledger }), WM)).toContain('<td>Opening balance</td><td class="num"></td><td class="num"></td><td class="num">0.00</td>');
  });
});

describe('hostile text in the printable HTML', () => {
  const hostileName = '<script>alert(1)</script>';
  const view = makeView({
    type: 'balance-sheet',
    from: '2026-07-01',
    to: '2026-08-31',
    sections: [
      {
        title: '"><b>section</b>',
        lines: [
          { key: '1', code: '<i>1100</i>', label: hostileName, depth: 0, amount: '1.00', note: '<img src=x onerror=alert(1)>' },
          { key: '2', label: '"><img src=x onerror=alert(1)>', depth: 0, amount: '2.00' },
          { key: '3', label: '&amp; <b>bold</b>', depth: 0, amount: '3.00' },
          { key: '4', label: "'single' =cmd|' /C calc'!A0", depth: 0, amount: '4.00' },
          { key: '5', label: 'x', depth: 0, amount: '<b>5</b>' },
        ],
      },
    ],
    checks: [{ label: '<u>check</u>', left: { label: '<l>', amount: '1.00' }, right: { label: '<r>', amount: '1.00' }, pass: true }],
    warnings: [{ code: 'unmapped_account', message: '<script>warn()</script>' }],
    notice: '<script>notice()</script>',
    finalBy: '<x>',
    status: 'final',
    finalAt: '2027-01-05T08:00:00.000Z',
    integrity: { sha256: '<hash>', verified: true, liveMatches: null },
  });
  const html = statementToHtml(view, '<script>wm()</script> & "x"');

  it('escapes every value: nothing the content carries becomes markup', () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&amp;amp; &lt;b&gt;bold&lt;/b&gt;');
    expect(html).toContain('&#39;single&#39; =cmd|&#39; /C calc&#39;!A0');
    expect(html).toContain('&quot;&gt;&lt;b&gt;section&lt;/b&gt;');
    expect(html).toContain('&lt;i&gt;1100&lt;/i&gt;');
    expect(html).toContain('&lt;u&gt;check&lt;/u&gt;');
    expect(html).toContain('&lt;l&gt;');
    expect(html).toContain('&lt;script&gt;warn()&lt;/script&gt;');
    expect(html).toContain('&lt;script&gt;notice()&lt;/script&gt;');
    expect(html).toContain('marked by &lt;x&gt;');
    expect(html).toContain('Content hash (SHA-256): &lt;hash&gt;');
    expect(html).toContain('&lt;b&gt;5&lt;/b&gt;');
  });

  it('escapes the watermark too', () => {
    expect(html).toContain('<header class="watermark">&lt;script&gt;wm()&lt;/script&gt; &amp; &quot;x&quot;</header>');
    expect(html).toContain('<footer class="print-footer">&lt;script&gt;wm()&lt;/script&gt; &amp; &quot;x&quot;</footer>');
  });

  it('adds no tag, no attribute and no handler of its own (text such as "src=x" stays inert text)', () => {
    for (const tag of tagsIn(html)) expect(TAGS_ALLOWED.has(tag), tag).toBe(true);
    expect(html).not.toMatch(/<[^>]*\son[a-z]+\s*=/i);
    for (const attribute of attributesIn(html)) expect(ATTRIBUTES_ALLOWED.has(attribute), attribute).toBe(true);
    expect(attributesIn(html).filter((a) => a === 'src')).toHaveLength(1);
    expect(occurrences(html, '<img ')).toBe(1);
  });

  it('escapes the cells and column labels of a report table', () => {
    const table = arAgingTable([{ partyId: 'a', partyName: '"><img src=x onerror=1>', ageDays: 1, openBase: '1.00' }]);
    const page = statementToHtml(makeView({ type: 'ar-aging', from: '2026-08-01', to: '2026-08-31', table }), WM);
    expect(page).toContain('<td>&quot;&gt;&lt;img src=x onerror=1&gt;</td>');
    for (const tag of tagsIn(page)) expect(TAGS_ALLOWED.has(tag), tag).toBe(true);
  });

  it('a tone that is not one of the three known tones adds no class', () => {
    const table = { columns: [{ key: 'a', label: 'A' }], rows: [{ id: 'r', tone: '" onmouseover="x' as never, cells: { a: 'v' } }] };
    const page = statementToHtml(makeView({ type: 'ar-aging', from: '2026-08-01', to: '2026-08-31', table }), WM);
    expect(page).toContain('<tr><td>v</td></tr>');
    expect(page).not.toContain('onmouseover');
  });
});
