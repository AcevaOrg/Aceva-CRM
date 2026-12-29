import { describe, expect, it } from 'vitest';
import type { PayrollLineView, PayrollMonthDetailView } from '@aceva/contracts';
import type { AuditService } from '../access/audit.service';
import { Clock } from '../common/clock';
import { attendanceHoursText, groupedAmount, hoursLabel, methodLabel, monthLabel, PayrollDocumentsService } from './payroll-documents.service';
import type { PayrollMonthsService } from './payroll-months.service';

const clock = { now: () => new Date('2026-12-05T10:00:00.000Z') } as Clock;
const service = new PayrollDocumentsService({} as PayrollMonthsService, {} as AuditService, clock);

const line = (over: Partial<PayrollLineView> = {}): PayrollLineView => ({
  id: '11111111-1111-4111-8111-111111111111',
  empId: 'ACV-0006',
  name: 'Ayesha Khan',
  designation: 'Software Engineer',
  department: 'Development',
  fixedSalary: '120000.00',
  advance: '20000.00',
  tax: '4500.00',
  other: '0.00',
  deductions: '24500.00',
  net: '95500.00',
  note: null,
  regularMinutes: 9150,
  additionalMinutes: 240,
  autoCheckouts: 2,
  payment: null,
  ...over,
});

const month = (lines: PayrollLineView[], status: PayrollMonthDetailView['status'] = 'locked'): PayrollMonthDetailView => ({
  month: '2026-11',
  number: 'PR-2026-11',
  status,
  lockedAt: '2026-12-01T09:00:00.000Z',
  lockedBy: { empId: 'ACV-0010', name: 'Finance Person' },
  reopenedNote: null,
  createdAt: '2026-12-01T08:00:00.000Z',
  totals: { employees: lines.length, fixedSalary: '120000.00', advance: '20000.00', tax: '4500.00', other: '0.00', deductions: '24500.00', net: '95500.00', paidCount: 0, paidAmount: '0.00', unpaidCount: lines.length, unpaidAmount: '95500.00' },
  missingEmployees: 0,
  lines,
});

const text = (body: Buffer | string): string => (typeof body === 'string' ? body : body.toString('latin1'));

describe('the small formatters', () => {
  it('writes a month in words and an amount with thousands separators', () => {
    expect(monthLabel('2026-11')).toBe('November 2026');
    expect(monthLabel('2027-01')).toBe('January 2027');
    expect(groupedAmount('120000.00')).toBe('120,000.00');
    expect(groupedAmount('999.50')).toBe('999.50');
    expect(groupedAmount('-1234567.89')).toBe('-1,234,567.89');
    expect(methodLabel('bank_transfer')).toBe('Bank transfer');
  });
});

describe('attendance hours (information only)', () => {
  it('writes minutes as hours and minutes, and says Not recorded for lines made before attendance sessions', () => {
    expect(hoursLabel(9150)).toBe('152h 30m');
    expect(hoursLabel(0)).toBe('0h 00m');
    expect(hoursLabel(null)).toBe('Not recorded');
    expect(attendanceHoursText(line())).toBe('Regular 152h 30m · Additional 4h 00m · 2 automatic check-outs');
    expect(attendanceHoursText(line({ autoCheckouts: 1 }))).toContain('1 automatic check-out');
    expect(attendanceHoursText(line({ autoCheckouts: 0 }))).toBe('Regular 152h 30m · Additional 4h 00m');
    expect(attendanceHoursText(line({ regularMinutes: null, additionalMinutes: null, autoCheckouts: null }))).toBe('Not recorded');
  });

  it('puts the hours on the payslip as information, with every amount unchanged', () => {
    const t = text(service.payslipFile(line(), 'PR-2026-11', '2026-11').body);
    expect(t).toContain('Hours worked');
    expect(t).toContain('Regular 152h 30m');
    expect(t).toContain('For information only: hours are not paid or deducted.');
    expect(t).toContain('2 automatic check-outs'); // the whole hours text fits on the line
    expect(t).not.toMatch(/overtime/i);
    // The same line without hours gives the same amounts on the payslip.
    const without = text(service.payslipFile(line({ regularMinutes: null, additionalMinutes: null, autoCheckouts: null }), 'PR-2026-11', '2026-11').body);
    expect(without).toContain('Not recorded');
    for (const amount of ['120,000.00', '20,000.00', '4,500.00', '95,500.00']) {
      expect(t).toContain(amount);
      expect(without).toContain(amount);
    }
  });
});

describe('the PDF payslip', () => {
  it('is stamped as a draft when the month is not locked yet', () => {
    const file = service.payslipFile(line(), 'PR-2026-11', '2026-11', true);
    expect(file.fileName).toBe('payslip-ACV-0006-2026-11-draft.pdf');
    expect(text(file.body)).toContain('DRAFT');
  });

  it('is a real PDF with the company, the person, the amounts and the deductions that exist', () => {
    const file = service.payslipFile(line(), 'PR-2026-11', '2026-11');
    expect(file.contentType).toBe('application/pdf');
    expect(file.fileName).toBe('payslip-ACV-0006-2026-11.pdf');
    const body = file.body as Buffer;
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(body.subarray(-6).toString()).toContain('%%EOF');
    const t = text(body);
    for (const part of ['ACEVA Technology \\(Private\\) Limited', 'Ayesha Khan', 'ACV-0006', 'November 2026', '120,000.00', 'Advance salary', 'Income tax', '95,500.00', 'Net salary payable']) {
      expect(t, part).toContain(part);
    }
    expect(t).not.toContain('Other deductions'); // zero, so it is left out
    expect(t).toContain('Payable');
  });

  it('shows when and how a paid salary was paid', () => {
    const paid = line({ payment: { paidOn: '2026-12-03', method: 'bank_transfer', reference: 'TRX-1', recordedBy: { empId: 'ACV-0010', name: 'Finance Person' }, recordedAt: '2026-12-03T10:00:00.000Z' } });
    const t = text(service.payslipFile(paid, 'PR-2026-11', '2026-11').body);
    expect(t).toContain('Paid');
    expect(t).toContain('3 Dec 2026');
    expect(t).toContain('Bank transfer');
  });

  it('leaves out the whole deductions block when nothing is deducted', () => {
    const t = text(service.payslipFile(line({ advance: '0.00', tax: '0.00', other: '0.00', deductions: '0.00', net: '120000.00' }), 'PR-2026-11', '2026-11').body);
    expect(t).not.toContain('Total deductions');
    expect(t).toContain('120,000.00');
  });
});

describe('the monthly report', () => {
  const recorded: Array<{ action: string; details?: unknown }> = [];
  const lines = Array.from({ length: 60 }, (_, i) => line({ empId: `ACV-${String(i + 1).padStart(4, '0')}`, name: `Employee ${i + 1}` }));
  const reports = new PayrollDocumentsService(
    { detailOf: async () => month(lines) } as unknown as PayrollMonthsService,
    { record: async (e: { action: string; details?: unknown }) => void recorded.push(e) } as unknown as AuditService,
    clock,
  );
  const actor = { id: 'u' } as never;

  it('is a CSV with the summary on top and one row per employee, safe to open in a spreadsheet', async () => {
    const file = await reports.report(actor, '2026-11', 'csv', {} as never);
    expect(file.contentType).toBe('text/csv; charset=utf-8');
    expect(file.fileName).toBe('payroll-2026-11.csv');
    const csv = file.body as string;
    expect(csv.startsWith('\uFEFFACEVA Technology (Private) Limited') || csv.startsWith('\uFEFF"ACEVA')).toBe(true);
    expect(csv).toContain('Net salaries payable,95500.00');
    expect(csv.split('\r\n').filter((r) => r.startsWith('ACV-'))).toHaveLength(60);
    // Attendance hours, information only, as the last three columns (the money columns keep their places).
    expect(csv).toContain('Reference,Regular hours,Additional hours,Automatic check-outs');
    expect(csv.split('\r\n').find((r) => r.startsWith('ACV-0001'))).toMatch(/,152\.50,4\.00,2$/); // decimal hours, numbers
    expect(recorded.at(-1)).toMatchObject({ action: 'payroll.report.exported' });
  });

  it('is a PDF that continues on a second page for a long list and ends with a total', async () => {
    const file = await reports.report(actor, '2026-11', 'pdf', {} as never);
    expect(file.contentType).toBe('application/pdf');
    const t = text(file.body);
    expect((t.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(t).toContain('Monthly Payroll Report');
    expect(t).toContain('Employee 60');
    expect(t).toContain('(Total)');
  });

  it('keeps a formula in a name from running in a spreadsheet', async () => {
    const evil = new PayrollDocumentsService(
      { detailOf: async () => month([line({ name: '=HYPERLINK("http://x")' })]) } as unknown as PayrollMonthsService,
      { record: async () => undefined } as unknown as AuditService,
      clock,
    );
    const csv = (await evil.report(actor, '2026-11', 'csv', {} as never)).body as string;
    expect(csv).toContain("'=HYPERLINK");
  });
});
