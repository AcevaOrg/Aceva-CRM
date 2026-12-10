import { describe, expect, it } from 'vitest';
import { refusedExportFamily } from './export-record';

describe('POST /activity/export refuses finance, statement, sheet, ledger, payroll and audit data', () => {
  it('refuses by the module label, in any letter case', () => {
    expect(refusedExportFamily('Ledger', 'General ledger')).toBe('ledger');
    expect(refusedExportFamily('ledger', undefined)).toBe('ledger');
    expect(refusedExportFamily('  LEDGER ', undefined)).toBe('ledger');
    expect(refusedExportFamily('Statements', undefined)).toBe('statements');
    expect(refusedExportFamily('Spreadsheet', undefined)).toBe('sheet');
    expect(refusedExportFamily('Payroll', 'Payroll run')).toBe('payroll');
    expect(refusedExportFamily('Audit', undefined)).toBe('audit');
    for (const label of ['Finance', 'Banking', 'Bills and expenses', 'Month close', 'Insights', 'Billing', 'Subscriptions']) {
      expect(refusedExportFamily(label, undefined), label).toBe('finance');
    }
  });

  it('refuses finance words in the dataset or the module even under a harmless module label', () => {
    expect(refusedExportFamily('Tasks', 'General ledger')).toBe('ledger');
    expect(refusedExportFamily(undefined, 'Trial balance July')).toBe('ledger');
    expect(refusedExportFamily('Tasks', 'Balance sheet')).toBe('statements');
    expect(refusedExportFamily('Tasks', 'Profit and loss')).toBe('statements');
    expect(refusedExportFamily('Tasks', 'Cash flow')).toBe('statements');
    expect(refusedExportFamily('Tasks', 'Spreadsheet rows')).toBe('sheet');
    expect(refusedExportFamily('People', 'Salary bands')).toBe('payroll');
    expect(refusedExportFamily('People', 'Payslips 2026-10')).toBe('payroll');
    expect(refusedExportFamily('Tasks', 'Audit log')).toBe('audit');
    expect(refusedExportFamily('Tasks', 'Bank transfer sheet')).toBe('ledger');
    expect(refusedExportFamily('Finance reports', undefined)).toBe('ledger'); // a made-up label that names finance
  });

  it('keeps the existing behaviour for every other export (tasks, people lists, the activity search)', () => {
    expect(refusedExportFamily(undefined, undefined)).toBeNull();
    expect(refusedExportFamily('Activity', undefined)).toBeNull();
    expect(refusedExportFamily('People', 'Staff list')).toBeNull();
    expect(refusedExportFamily('Tasks', 'Task list')).toBeNull();
    expect(refusedExportFamily('Performance', 'Scorecards October')).toBeNull();
    expect(refusedExportFamily('Attendance', 'Timesheet October')).toBeNull(); // "Timesheet" is not the word "sheet" family
    expect(refusedExportFamily('Leave', 'Leave balances')).toBeNull();
    expect(refusedExportFamily(null, null)).toBeNull();
  });
});
