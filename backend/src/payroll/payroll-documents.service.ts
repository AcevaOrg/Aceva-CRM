import { Injectable } from '@nestjs/common';
import type { PayrollLineView, PayrollMonthDetailView, PayrollReportFormat } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { BRAND_LOGO } from '../common/brand-logo';
import { Clock } from '../common/clock';
import { COMPANY_NAME } from '../common/letterhead';
import { A4_HEIGHT, A4_WIDTH, fitText, PdfDocument, type PdfColor, type PdfPage } from '../common/pdf-lite';
import { pkDate } from '../common/pakistan-time';
import { toCsv } from '../common/text-safety';
import { notFound } from './payroll-common';
import { PayrollMonthsService } from './payroll-months.service';

export { COMPANY_NAME };

const BLUE: PdfColor = [0.114, 0.306, 0.847];
const BLUE_SOFT: PdfColor = [0.906, 0.933, 0.992];
const INK: PdfColor = [0.12, 0.16, 0.23];
const MUTED: PdfColor = [0.42, 0.46, 0.53];
const WHITE: PdfColor = [1, 1, 1];
const MARGIN = 36;
const RIGHT = A4_WIDTH - MARGIN;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-11" -> "November 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-');
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** "120000.00" -> "120,000.00". */
export function groupedAmount(value: string): string {
  const [whole, cents = '00'] = value.split('.');
  const negative = whole.startsWith('-');
  const digits = (negative ? whole.slice(1) : whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${digits}.${cents}`;
}

/** "2026-12-05" -> "5 Dec 2026". */
function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
}

/**
 * Attendance minutes as hours and minutes ("152h 30m"), the format of the attendance screens. Null = the line was made before
 * attendance sessions existed: "Not recorded", never 0.
 */
export function hoursLabel(minutes: number | null): string {
  if (minutes === null) return 'Not recorded';
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** One line for the payslip: the month's attendance hours, information only. */
export function attendanceHoursText(line: Pick<PayrollLineView, 'regularMinutes' | 'additionalMinutes' | 'autoCheckouts'>): string {
  if (line.regularMinutes === null && line.additionalMinutes === null) return 'Not recorded';
  const auto = line.autoCheckouts ? ` · ${line.autoCheckouts} automatic check-out${line.autoCheckouts === 1 ? '' : 's'}` : '';
  return `Regular ${hoursLabel(line.regularMinutes)} · Additional ${hoursLabel(line.additionalMinutes)}${auto}`;
}

const METHOD_LABELS: Record<string, string> = { bank_transfer: 'Bank transfer', cash: 'Cash', cheque: 'Cheque', other: 'Other' };
export const methodLabel = (m: string): string => METHOD_LABELS[m] ?? m;

export interface PayrollFile {
  fileName: string;
  contentType: string;
  body: Buffer | string;
}

/** PDF payslips and the monthly payroll report (PDF or CSV). Documents are made on demand from the stored figures. */
@Injectable()
export class PayrollDocumentsService {
  constructor(
    private readonly months: PayrollMonthsService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** The payslip of one employee, for Finance. */
  async payslip(actor: Actor, month: string, lineId: string, client: RequestInfo): Promise<PayrollFile> {
    const data = await this.months.payslipData(month, { lineId });
    await this.audit.record({ actorId: actor.id, action: 'payroll.payslip.downloaded', targetType: 'payroll_run', targetId: data.number, details: { month, empId: data.line.empId }, ...client });
    return this.payslipFile(data.line, data.number, month, data.lockedAt === null);
  }

  /** The signed-in person's own payslip. A month that is not locked is "not found" for them. */
  async myPayslip(actor: Actor, month: string, client: RequestInfo): Promise<PayrollFile> {
    const data = await this.months.payslipData(month, { employeeId: actor.id });
    await this.audit.record({ actorId: actor.id, action: 'payroll.payslip.downloaded', targetType: 'payroll_run', targetId: data.number, details: { month, own: true }, ...client });
    return this.payslipFile(data.line, data.number, month);
  }

  /** The month's report: summary and one row per employee. Any month that has a payroll, open or locked. */
  async report(actor: Actor, month: string, format: PayrollReportFormat, client: RequestInfo): Promise<PayrollFile> {
    const detail = await this.months.detailOf(month);
    if (detail.status === 'none') notFound(`Payroll for ${month}`);
    await this.audit.record({ actorId: actor.id, action: 'payroll.report.exported', targetType: 'payroll_run', targetId: detail.number, details: { month, format, lines: detail.lines.length }, ...client });
    return format === 'csv' ? this.reportCsv(detail) : this.reportPdf(detail);
  }

  // ============================================================================================================ payslip

  payslipFile(line: PayrollLineView, number: string, month: string, draft = false): PayrollFile {
    const doc = new PdfDocument(`Payslip ${line.empId} ${month}`);
    const page = doc.addPage();
    header(page, draft ? 'Salary Payslip (DRAFT)' : 'Salary Payslip', monthLabel(month));

    // Employee block.
    let y = 128;
    const left: Array<[string, string]> = [
      ['Employee ID', line.empId],
      ['Name', line.name],
      ['Designation', line.designation],
      ['Department', line.department],
    ];
    const right: Array<[string, string]> = [
      ['Pay period', monthLabel(month)],
      ['Payroll no.', number],
      ['Status', draft ? 'Draft, not locked' : line.payment ? 'Paid' : 'Payable'],
      ['Paid on', line.payment ? `${dayLabel(line.payment.paidOn)} (${methodLabel(line.payment.method)})` : '-'],
    ];
    left.forEach(([k, v], i) => {
      page.text(MARGIN, y + i * 20, k, { size: 9, color: MUTED });
      page.text(MARGIN + 82, y + i * 20, fitText(v, 170, 10, true), { size: 10, bold: true, color: INK });
    });
    right.forEach(([k, v], i) => {
      page.text(318, y + i * 20, k, { size: 9, color: MUTED });
      page.text(318 + 70, y + i * 20, fitText(v, RIGHT - 388, 10, true), { size: 10, bold: true, color: INK });
    });
    y += 4 * 20 + 14;

    // Amounts table.
    page.rect(MARGIN, y, RIGHT - MARGIN, 24, { fill: BLUE });
    page.text(MARGIN + 10, y + 16, 'Description', { size: 10, bold: true, color: WHITE });
    page.text(RIGHT - 10, y + 16, 'Amount (PKR)', { size: 10, bold: true, color: WHITE, align: 'right' });
    y += 24;
    const row = (label: string, amount: string, options: { bold?: boolean; indent?: boolean } = {}) => {
      page.text(MARGIN + 10 + (options.indent ? 14 : 0), y + 17, label, { size: 10, bold: options.bold, color: INK });
      page.text(RIGHT - 10, y + 17, groupedAmount(amount), { size: 10, bold: options.bold, color: INK, align: 'right' });
      page.line(MARGIN, y + 26, RIGHT, y + 26, { color: [0.9, 0.92, 0.95] });
      y += 26;
    };
    row('Fixed monthly salary', line.fixedSalary, { bold: true });
    const deductions: Array<[string, string]> = [
      ['Advance salary', line.advance],
      ['Income tax', line.tax],
      ['Other deductions', line.other],
    ];
    const shown = deductions.filter(([, v]) => Number(v) > 0);
    if (shown.length) {
      page.text(MARGIN + 10, y + 17, 'Deductions', { size: 9, bold: true, color: MUTED });
      y += 22;
      for (const [label, value] of shown) row(label, `-${value}`, { indent: true });
      row('Total deductions', `-${line.deductions}`, { bold: true });
    }
    y += 10;
    page.rect(MARGIN, y, RIGHT - MARGIN, 38, { fill: BLUE_SOFT });
    page.text(MARGIN + 10, y + 24, 'Net salary payable', { size: 12, bold: true, color: BLUE });
    page.text(RIGHT - 10, y + 25, `PKR ${groupedAmount(line.net)}`, { size: 14, bold: true, color: BLUE, align: 'right' });
    y += 38 + 18;
    // Attendance hours: information only, nothing above is paid or deducted for them.
    page.text(MARGIN, y, 'Hours worked', { size: 9, color: MUTED });
    page.text(MARGIN + 82, y, fitText(attendanceHoursText(line), RIGHT - MARGIN - 82, 10), { size: 10, color: INK });
    page.text(MARGIN + 82, y + 13, 'For information only: hours are not paid or deducted.', { size: 8, color: MUTED });
    y += 30;
    if (line.note) {
      page.text(MARGIN, y, 'Note', { size: 9, color: MUTED });
      page.text(MARGIN + 82, y, fitText(line.note, RIGHT - MARGIN - 82, 10), { size: 10, color: INK });
    }

    // Footer.
    page.line(MARGIN, A4_HEIGHT - 60, RIGHT, A4_HEIGHT - 60, { color: [0.85, 0.87, 0.9] });
    page.text(MARGIN, A4_HEIGHT - 44, draft ? 'Draft: the month is not locked, so these amounts can still change.' : 'This payslip was generated by the system and needs no signature.', { size: 8, color: MUTED });
    page.text(RIGHT, A4_HEIGHT - 44, `Generated ${dayLabel(pkDate(this.clock.now()))}`, { size: 8, color: MUTED, align: 'right' });
    return { fileName: `payslip-${line.empId}-${month}${draft ? '-draft' : ''}.pdf`, contentType: 'application/pdf', body: doc.toBuffer() };
  }

  // ============================================================================================================ report

  private reportCsv(detail: PayrollMonthDetailView): PayrollFile {
    const t = detail.totals;
    const rows: Array<Array<string | { number: string }>> = [
      [COMPANY_NAME],
      [`Payroll report ${monthLabel(detail.month)}`, detail.status === 'open' ? 'Open (not locked)' : 'Locked'],
      [],
      ['Employees', { number: String(t.employees) }],
      ['Fixed salaries', { number: t.fixedSalary }],
      ['Advance salary', { number: t.advance }],
      ['Income tax', { number: t.tax }],
      ['Other deductions', { number: t.other }],
      ['Total deductions', { number: t.deductions }],
      ['Net salaries payable', { number: t.net }],
      ['Paid', { number: t.paidAmount }],
      ['Still to pay', { number: t.unpaidAmount }],
      [],
      ['Emp ID', 'Name', 'Designation', 'Department', 'Fixed salary', 'Advance salary', 'Income tax', 'Other deductions', 'Total deductions', 'Net salary', 'Status', 'Paid on', 'Method', 'Reference', 'Regular hours', 'Additional hours', 'Automatic check-outs'],
      ...detail.lines.map((l) => [
        l.empId,
        l.name,
        l.designation,
        l.department,
        { number: l.fixedSalary },
        { number: l.advance },
        { number: l.tax },
        { number: l.other },
        { number: l.deductions },
        { number: l.net },
        l.payment ? 'Paid' : detail.status === 'open' ? 'Not locked' : 'Unpaid',
        l.payment?.paidOn ?? '',
        l.payment ? methodLabel(l.payment.method) : '',
        l.payment?.reference ?? '',
        // Attendance hours, information only (empty on lines made before attendance sessions existed).
        // Decimal hours as number cells, so a spreadsheet can add them up.
        l.regularMinutes === null ? '' : { number: (l.regularMinutes / 60).toFixed(2) },
        l.additionalMinutes === null ? '' : { number: (l.additionalMinutes / 60).toFixed(2) },
        l.autoCheckouts === null ? '' : { number: String(l.autoCheckouts) },
      ]),
    ];
    return { fileName: `payroll-${detail.month}.csv`, contentType: 'text/csv; charset=utf-8', body: `\uFEFF${toCsv(rows)}` };
  }

  private reportPdf(detail: PayrollMonthDetailView): PayrollFile {
    const doc = new PdfDocument(`Payroll report ${detail.month}`);
    const t = detail.totals;
    const columns = [
      { label: 'Emp ID', x: MARGIN + 4, align: 'left' as const },
      { label: 'Name', x: MARGIN + 56, align: 'left' as const },
      { label: 'Fixed', x: 262, align: 'right' as const },
      { label: 'Advance', x: 322, align: 'right' as const },
      { label: 'Tax', x: 378, align: 'right' as const },
      { label: 'Other', x: 434, align: 'right' as const },
      { label: 'Net', x: 502, align: 'right' as const },
      { label: '', x: RIGHT - 4, align: 'right' as const },
    ];
    const tableHead = (page: PdfPage, y: number) => {
      page.rect(MARGIN, y, RIGHT - MARGIN, 20, { fill: BLUE });
      columns.slice(0, 7).forEach((c) => page.text(c.x, y + 14, c.label, { size: 8, bold: true, color: WHITE, align: c.align }));
      page.text(RIGHT - 4, y + 14, 'Status', { size: 8, bold: true, color: WHITE, align: 'right' });
      return y + 20;
    };

    let page = doc.addPage();
    header(page, 'Monthly Payroll Report', monthLabel(detail.month));
    let y = 118;
    // Summary tiles: employees, fixed, deductions, net, paid, still to pay.
    const tiles: Array<[string, string]> = [
      ['Employees', String(t.employees)],
      ['Fixed salaries', groupedAmount(t.fixedSalary)],
      ['Deductions', groupedAmount(t.deductions)],
      ['Net payable', groupedAmount(t.net)],
      ['Paid', groupedAmount(t.paidAmount)],
      ['Still to pay', groupedAmount(t.unpaidAmount)],
    ];
    const tileW = (RIGHT - MARGIN - 10 * 2) / 3;
    tiles.forEach(([k, v], i) => {
      const x = MARGIN + (i % 3) * (tileW + 10);
      const ty = y + Math.floor(i / 3) * 54;
      page.rect(x, ty, tileW, 46, { fill: BLUE_SOFT });
      page.text(x + 10, ty + 16, k, { size: 8, color: MUTED });
      page.text(x + 10, ty + 36, fitText(v, tileW - 20, 13, true), { size: 13, bold: true, color: BLUE });
    });
    y += 2 * 54 + 8;
    page.text(MARGIN, y + 8, `Status: ${detail.status === 'open' ? 'Open (not locked yet)' : detail.status === 'paid' ? 'Locked, every salary paid' : 'Locked'}   |   Amounts in PKR`, { size: 8, color: MUTED });
    y += 22;
    y = tableHead(page, y);

    const lineHeight = 18;
    const bottom = A4_HEIGHT - 70;
    for (const l of detail.lines) {
      if (y + lineHeight > bottom) {
        footer(page, doc.pageCount, this.clock);
        page = doc.addPage();
        y = tableHead(page, 60);
      }
      page.text(columns[0].x, y + 12, l.empId, { size: 8, color: INK });
      page.text(columns[1].x, y + 12, fitText(l.name, 150, 8), { size: 8, color: INK });
      [l.fixedSalary, l.advance, l.tax, l.other, l.net].forEach((v, i) => page.text(columns[2 + i].x, y + 12, groupedAmount(v), { size: 8, color: INK, bold: i === 4, align: 'right' }));
      page.text(RIGHT - 4, y + 12, l.payment ? 'Paid' : detail.status === 'open' ? 'Open' : 'Unpaid', { size: 8, color: l.payment ? BLUE : MUTED, align: 'right' });
      page.line(MARGIN, y + lineHeight, RIGHT, y + lineHeight, { color: [0.92, 0.94, 0.96] });
      y += lineHeight;
    }
    if (y + 28 > bottom) {
      footer(page, doc.pageCount, this.clock);
      page = doc.addPage();
      y = 60;
    }
    page.rect(MARGIN, y + 4, RIGHT - MARGIN, 22, { fill: BLUE_SOFT });
    page.text(columns[0].x, y + 19, 'Total', { size: 9, bold: true, color: BLUE });
    [t.fixedSalary, t.advance, t.tax, t.other, t.net].forEach((v, i) => page.text(columns[2 + i].x, y + 19, groupedAmount(v), { size: 8, bold: true, color: BLUE, align: 'right' }));
    footer(page, doc.pageCount, this.clock);
    return { fileName: `payroll-${detail.month}.pdf`, contentType: 'application/pdf', body: doc.toBuffer() };
  }
}

/** The head of every document: the logo at the left side on white, the company and the title at the right. */
function header(page: PdfPage, title: string, subtitle: string): void {
  page.image(MARGIN, 18, 100, BRAND_LOGO);
  page.text(RIGHT, 36, COMPANY_NAME, { size: 14, bold: true, color: INK, align: 'right' });
  page.text(RIGHT, 56, title, { size: 11, color: MUTED, align: 'right' });
  page.text(RIGHT, 76, subtitle, { size: 13, bold: true, color: BLUE, align: 'right' });
  page.line(MARGIN, 96, RIGHT, 96, { width: 1.5, color: BLUE });
}

function footer(page: PdfPage, pageNumber: number, clock: Clock): void {
  page.line(MARGIN, A4_HEIGHT - 52, RIGHT, A4_HEIGHT - 52, { color: [0.85, 0.87, 0.9] });
  page.text(MARGIN, A4_HEIGHT - 36, `${COMPANY_NAME}. Confidential payroll data.`, { size: 8, color: MUTED });
  page.text(RIGHT, A4_HEIGHT - 36, `Generated ${dayLabel(pkDate(clock.now()))}  |  Page ${pageNumber}`, { size: 8, color: MUTED, align: 'right' });
}
