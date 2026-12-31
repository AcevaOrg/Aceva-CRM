/**
 * The export files of a statement or report (Module 10, design 4.17, rule R20): CSV text and the printable HTML page. Pure: no
 * Nest, no Prisma, no database. The service builds the view exactly as the read does (in the display currency the person chose),
 * asks `ExportRecorder.begin` for the watermark line, calls one of these functions and then `ExportRecorder.record`.
 *
 * CSV (`statementToCsv`; rows from `statementToCsvRows`)
 *   line 1   the watermark, one quoted cell (passed in; this file never builds it)
 *   line 2   title, "As at 2026-08-31" or "2026-07-01 to 2026-08-31", the currency; then, for USD only, "converted at 281.000000 PKR
 *            per USD (rate of 2026-08-31)"; then, with a compare column, "Previous period: ..."
 *   line 3   `Line,Code,Amount[,Previous period,Change %]` (a report: its own column labels)
 *   then     one row per section title and per statement line (heading rows have an empty amount), or one row per table row;
 *            a blank row and `Check,Left,Right,Result` (Pass or Fail); a blank row and `Status`, `Notice`, `Warning` rows.
 *   Numbers stay real numbers: an amount is written as it is ("-7500.00"), never prefixed; `Change %` is the plain number from the
 *   contracts' `changePercent` without the plus sign and the percent sign ("76.3", "-101.1", empty when there is no percentage).
 *   Text cells are formula-safe (`csvText`). Rows end with CRLF. No byte-order mark is added here: prepend `CSV_BOM` when the file is
 *   sent (the new exports carry one, never `GET /ledger/export`).
 *
 * HTML (`statementToHtml`): one complete page, no script, no external file, a Content-Security-Policy meta as well as the header the
 * controller sends. The watermark is in the page header and in a fixed footer that shows on every printed page (`@media print`).
 * Every value that is not a fixed word goes through `escapeHtml`.
 *
 * Currency: the view says which. A PKR view (the default) contains no USD wording at all. A USD view states the rate and its date,
 * and that totals are converted from the exact PKR total.
 */
import { COMPANY_NAME, letterheadHtml } from '../../common/letterhead';
import { changePercent, type FinancialStatementTableView, type FinancialStatementView, type FinancialStatementViewType } from '@aceva/contracts';
import { pkDate } from '../../common/pakistan-time';
import { escapeHtml, toCsv, type CsvCell } from '../../common/text-safety';
import { lineChange } from './statement-compare';
import { dayLabel, groupedAmount } from './statement-labels';
import { USD_ROUNDING_NOTE } from './statement-usd';

/** What an export reads from an answer. `generatedAt` is not needed. */
export type ExportView = Pick<FinancialStatementView, 'type' | 'from' | 'to' | 'currency' | 'rate' | 'rateDate' | 'sections' | 'checks' | 'warnings' | 'status'> &
  Partial<Pick<FinancialStatementView, 'compare' | 'table' | 'snapshotAt' | 'snapshotVersion' | 'superseded' | 'finalBy' | 'finalAt' | 'notice' | 'integrity'>> & {
    /** Set for an edited copy: its name, and who changed it last. The file then never claims to be the books. */
    edited?: { title: string; byEmpId: string | null; at: string };
  };

/** The byte-order mark of the new CSV files (Excel then reads them as UTF-8). Added by the caller, in front of the CSV text. */
export const CSV_BOM = '﻿';

/** The title of each type, as the screens show it. */
export const STATEMENT_EXPORT_TITLES: Readonly<Record<FinancialStatementViewType, string>> = {
  'balance-sheet': 'Balance sheet',
  income: 'Income statement',
  'cash-flow': 'Cash flow statement',
  equity: 'Statement of changes in equity',
  comprehensive: 'Statement of comprehensive income',
  'trial-balance': 'Trial balance',
  'general-ledger': 'General ledger',
  'ar-aging': 'Unpaid invoices by age',
  'ap-due': 'Bills to pay',
  'profit-by-project': 'Profit by project or client',
  'tax-payable': 'Tax payable summary',
};

/** The types that describe one date (the position as at `to`) rather than a range. */
const AS_AT_TYPES: readonly FinancialStatementViewType[] = ['balance-sheet', 'trial-balance', 'ar-aging', 'ap-due'];

const isoDay = (instant: string): string => pkDate(new Date(instant));
const humanDay = (instant: string): string => dayLabel(pkDate(new Date(instant)));

function rangeText(type: FinancialStatementViewType, from: string, to: string, day: (d: string) => string): string {
  return AS_AT_TYPES.includes(type) ? `As at ${day(to)}` : `${day(from)} to ${day(to)}`;
}

/** The wording that says a view is converted ("converted at 281.000000 PKR per USD (rate of 2026-08-31)"); null for PKR. */
function conversionText(view: ExportView, day: (d: string) => string, capital: boolean): string | null {
  if (view.currency === 'PKR') return null;
  const text = `converted at ${view.rate} PKR per USD${view.rateDate === null ? '' : ` (rate of ${day(view.rateDate)})`}`;
  return capital ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text;
}

/** "Draft (live figures)", "Snapshot of 2026-12-01 (version 1)", "Final (marked by ACV-0003 on 2027-01-05)". */
function statusText(view: ExportView, day: (instant: string) => string): string {
  if (view.edited !== undefined) return `Edited copy, not the books (changed${view.edited.byEmpId === null ? '' : ` by ${view.edited.byEmpId}`} on ${day(view.edited.at)})`;
  if (view.status === 'draft') return 'Draft (live figures)';
  if (view.status === 'snapshot') {
    const parts = [view.snapshotVersion === undefined ? null : `version ${view.snapshotVersion}`, view.superseded ? 'superseded' : null].filter((p): p is string => p !== null);
    return `Snapshot${view.snapshotAt === undefined ? '' : ` of ${day(view.snapshotAt)}`}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`;
  }
  const who = view.finalBy === undefined ? null : `marked by ${view.finalBy}`;
  const when = view.finalAt === undefined ? null : `on ${day(view.finalAt)}`;
  const parts = [who, when].filter((p): p is string => p !== null);
  return `Final${parts.length > 0 ? ` (${parts.join(' ')})` : ''}`;
}

/** The number of lines or table rows in the file (not the title, header or check rows): what the large-export alert counts. */
export function exportRowCount(view: Pick<ExportView, 'sections' | 'table'>): number {
  if (view.table !== undefined) return view.table.rows.length;
  return view.sections.reduce((n, s) => n + s.lines.length, 0);
}

/* ------------------------------------------------------------------ CSV */

/** The change cell of a CSV row: the plain number ("76.3", "-101.1") or empty. */
function csvChange(amount: string, previous: string | undefined): string {
  if (amount === '' || previous === undefined || previous === '') return '';
  const percent = changePercent(amount, previous);
  return percent === null ? '' : percent.replace(/^\+/, '');
}

function csvTableCell(value: string | number | null | undefined, kind: FinancialStatementTableView['columns'][number]['kind']): CsvCell {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return { number: String(value) };
  return kind === 'money' || kind === 'number' || kind === 'percent' ? { number: value } : { text: value };
}

/**
 * The rows after the watermark line: title row, header row, the body, the checks and the status rows. `includeCompare` adds the
 * `Previous period` and `Change %` columns to a statement (a report has no compare column and ignores it).
 */
export function statementToCsvRows(view: ExportView, includeCompare: boolean): CsvCell[][] {
  const compare = includeCompare && view.table === undefined && view.sections.length > 0;
  const rows: CsvCell[][] = [];

  const title: CsvCell[] = [STATEMENT_EXPORT_TITLES[view.type], rangeText(view.type, view.from, view.to, (d) => d), view.currency];
  const converted = conversionText(view, (d) => d, false);
  if (converted !== null) title.push(converted);
  if (view.edited !== undefined) title.push(`Edited copy: ${view.edited.title}`);
  if (compare && view.compare !== undefined) title.push(`Previous period: ${rangeText(view.type, view.compare.from, view.compare.to, (d) => d)}`);
  rows.push(title);

  if (view.table !== undefined) {
    const table = view.table;
    rows.push(table.columns.map((c) => c.label));
    for (const row of table.rows) rows.push(table.columns.map((c) => csvTableCell(row.cells[c.key], c.kind)));
  } else {
    rows.push(['Line', 'Code', 'Amount', ...(compare ? ['Previous period', 'Change %'] : [])]);
    for (const section of view.sections) {
      rows.push([section.title, '', '', ...(compare ? ['', ''] : [])]);
      for (const line of section.lines) {
        rows.push([
          line.label,
          line.code ?? '',
          { number: line.amount },
          ...(compare ? [{ number: line.compareAmount ?? '' }, { number: csvChange(line.amount, line.compareAmount) }] : []),
        ]);
      }
    }
  }

  if (view.checks.length > 0) {
    rows.push([]);
    rows.push(['Check', 'Left', 'Right', 'Result']);
    for (const c of view.checks) rows.push([c.label, { number: c.left.amount }, { number: c.right.amount }, c.pass ? 'Pass' : 'Fail']);
  }

  rows.push([]);
  rows.push(['Status', statusText(view, isoDay)]);
  if (view.notice) rows.push(['Notice', view.notice]);
  for (const w of view.warnings) rows.push(['Warning', w.message]);
  if (view.currency === 'USD') rows.push(['Note', USD_ROUNDING_NOTE]);
  return rows;
}

/**
 * The CSV text: the watermark line first (one quoted cell), then `statementToCsvRows`. Rows end with CRLF. No byte-order mark (see
 * `CSV_BOM`). `includeCompare` defaults to "the view carries a compare period".
 */
export function statementToCsv(view: ExportView, watermark: string, includeCompare: boolean = view.compare !== undefined): string {
  return toCsv([[watermark], ...statementToCsvRows(view, includeCompare)]);
}

/* ------------------------------------------------------------------ HTML */

const STYLE = `
body{font:14px/1.45 Arial,Helvetica,sans-serif;color:#111;background:#fff;margin:24px}
.watermark{font-weight:700;border:2px solid #111;padding:6px 10px;margin:0 0 18px}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:15px;margin:18px 0 6px}
.meta,.note,.status,.notice{color:#333;margin:2px 0}
table{border-collapse:collapse;width:100%;margin:6px 0}
th,td{padding:4px 8px;border-bottom:1px solid #ccc;text-align:left;vertical-align:top}
th{background:#f2f2f2;font-weight:700}
.num{text-align:right;white-space:nowrap}
tr.heading td{font-weight:700;background:#fafafa}
tr.subtotal td{font-weight:700;border-top:1px solid #111}
tr.total td{font-weight:700;border-top:2px solid #111}
tr.tone-danger td{color:#8a1c1c}
tr.tone-warning td{color:#7a5200}
tr.tone-muted td{color:#555}
td.d1{padding-left:24px}
td.d2{padding-left:40px}
td.d3{padding-left:56px}
td.d4{padding-left:72px}
.pass{font-weight:700}
.fail{font-weight:700;color:#8a1c1c}
.print-footer{display:none}
@media print{
@page{margin:16mm 12mm 20mm}
body{margin:0}
.print-footer{display:block;position:fixed;left:0;right:0;bottom:0;border-top:1px solid #111;padding:4px 0;font-size:11px;font-weight:700;text-align:center;background:#fff}
tr{page-break-inside:avoid}
}
`;

/** A money text for the page: grouped, two decimals, a negative amount in parentheses. Anything else is returned as it came. */
function printAmount(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const grouped = groupedAmount(value);
  return grouped.startsWith('-') ? `(${grouped.slice(1)})` : grouped;
}

const depthClass = (depth: number): string => `d${Number.isFinite(depth) ? Math.min(4, Math.max(0, Math.trunc(depth))) : 0}`;

function htmlTableCell(value: string | number | null | undefined, kind: FinancialStatementTableView['columns'][number]['kind']): string {
  if (value === null || value === undefined) return '';
  if (kind === 'money') return printAmount(String(value));
  if (kind === 'percent') return `${value}%`;
  return String(value);
}

const TONES: readonly string[] = ['danger', 'warning', 'muted'];

export function statementToHtml(view: ExportView, watermark: string, includeCompare: boolean = view.compare !== undefined): string {
  const esc = escapeHtml;
  const compare = includeCompare && view.table === undefined && view.sections.length > 0;
  const title = STATEMENT_EXPORT_TITLES[view.type];
  const range = rangeText(view.type, view.from, view.to, dayLabel);
  const converted = conversionText(view, dayLabel, true);

  const body: string[] = [];
  body.push(`<h1>${esc(title)}</h1>`);
  if (view.edited !== undefined) body.push(`<p class="meta"><strong>Edited copy: ${esc(view.edited.title)}</strong></p>`);
  body.push(`<p class="meta">${esc(range)} - all amounts in ${esc(view.currency)}</p>`);
  if (compare && view.compare !== undefined) body.push(`<p class="meta">Previous period: ${esc(rangeText(view.type, view.compare.from, view.compare.to, dayLabel))}</p>`);
  if (converted !== null) body.push(`<p class="meta">${esc(converted)}</p>`);

  if (view.table !== undefined) {
    const table = view.table;
    const head = table.columns.map((c) => `<th${c.align === 'right' ? ' class="num"' : ''}>${esc(c.label)}</th>`).join('');
    const rows = table.rows
      .map((row) => {
        const classes = [row.isTotal ? 'total' : '', row.tone !== undefined && TONES.includes(row.tone) ? `tone-${row.tone}` : ''].filter(Boolean).join(' ');
        const cells = table.columns.map((c) => `<td${c.align === 'right' ? ' class="num"' : ''}>${esc(htmlTableCell(row.cells[c.key], c.kind))}</td>`).join('');
        return `<tr${classes ? ` class="${classes}"` : ''}>${cells}</tr>`;
      })
      .join('\n');
    body.push(`<table><thead><tr>${head}</tr></thead><tbody>\n${rows}\n</tbody></table>`);
  } else {
    for (const section of view.sections) {
      const head = `<th>Line</th><th>Code</th><th class="num">Amount (${esc(view.currency)})</th>${compare ? '<th class="num">Previous period</th><th class="num">Change</th>' : ''}`;
      const rows = section.lines
        .map((line) => {
          const kind = line.amount === '' ? 'heading' : line.isTotal ? 'total' : line.isSubtotal ? 'subtotal' : '';
          const note = line.note ? ` <span class="note">${esc(line.note)}</span>` : '';
          const change = compare ? lineChange({ amount: line.amount, compareAmount: line.compareAmount ?? '' }) : null;
          const compareCells = compare
            ? `<td class="num">${esc(printAmount(line.compareAmount ?? ''))}</td><td class="num">${change === null ? '&mdash;' : esc(change)}</td>`
            : '';
          return `<tr${kind ? ` class="${kind}"` : ''}><td class="${depthClass(line.depth)}">${esc(line.label)}${note}</td><td>${esc(line.code ?? '')}</td><td class="num">${esc(printAmount(line.amount))}</td>${compareCells}</tr>`;
        })
        .join('\n');
      body.push(`<section><h2>${esc(section.title)}</h2><table><thead><tr>${head}</tr></thead><tbody>\n${rows}\n</tbody></table></section>`);
    }
  }

  if (view.checks.length > 0) {
    const rows = view.checks
      .map(
        (c) =>
          `<tr><td>${esc(c.label)}</td><td>${esc(c.left.label)}: <span class="num">${esc(printAmount(c.left.amount))}</span></td><td>${esc(c.right.label)}: <span class="num">${esc(printAmount(c.right.amount))}</span></td><td class="${c.pass ? 'pass' : 'fail'}">${c.pass ? 'Pass' : 'Fail'}</td></tr>`,
      )
      .join('\n');
    body.push(`<section><h2>Checks</h2><table><thead><tr><th>Check</th><th>Left</th><th>Right</th><th>Result</th></tr></thead><tbody>\n${rows}\n</tbody></table></section>`);
  }

  body.push(`<p class="status">Status: ${esc(statusText(view, humanDay))}</p>`);
  if (view.notice) body.push(`<p class="notice">${esc(view.notice)}</p>`);
  if (view.warnings.length > 0) body.push(`<ul class="warnings">${view.warnings.map((w) => `<li>${esc(w.message)}</li>`).join('')}</ul>`);
  if (view.integrity !== undefined) body.push(`<p class="note">Content hash (SHA-256): ${esc(view.integrity.sha256)}</p>`);
  if (view.currency === 'USD') body.push(`<p class="note">${esc(USD_ROUNDING_NOTE)}</p>`);

  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">',
    `<title>${esc(`${title} - ${range}`)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    `<header class="watermark">${esc(watermark)}</header>`,
    letterheadHtml(`<strong>${esc(COMPANY_NAME)}</strong>`),
    '<main>',
    ...body,
    '</main>',
    `<footer class="print-footer">${esc(watermark)}</footer>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
