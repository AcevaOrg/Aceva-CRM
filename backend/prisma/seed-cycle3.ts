import type { Prisma } from '../src/generated/prisma/client';
import type { StatementRole } from '../src/statements/rules/statement-roles';

type Tx = Prisma.TransactionClient;

/**
 * DEVELOPMENT DEFAULTS for Modules 7, 8 and 9 (development and test databases only; seedDatabase refuses production).
 * None of these are company policy. They make the system usable before management and the accountant give the real
 * values (docs/M7-M9-DECISIONS.md lists each one):
 *   - working hours 09:00 to 18:00, Monday to Friday, 15 minutes grace (the plan's own example grace period);
 *   - leave types casual 10, sick 8, annual 14 days, unpaid without limit (the frontend demo values);
 *   - approval limits: the plan's EXAMPLE table (Director up to PKR 50,000, CEO up to PKR 500,000, Owner above);
 *   - finance year from July (Pakistan's normal tax year, plan section 14), confirm-again above PKR 50,000;
 *   - a DEVELOPMENT chart of accounts in the plan's five groups, to be replaced by the accountant's chart. Each account carries its
 *     Module 10 statement role (design 3.2); the accountant reviews every role before go-live.
 * Tax slabs are NOT seeded: the accountant enters them (plan section 12).
 * Safe to run again: existing rows are left as they are (a role is only filled in where it is still empty).
 */
export const DEV_CHART: Array<{
  code: string;
  name: string;
  group: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  currency?: 'PKR' | 'USD';
  isBank?: boolean;
  requiresOwnerApproval?: boolean;
  systemRole?: string;
  /** What the account IS in the financial statements. A test proves it equals `defaultStatementRole` for every row. */
  statementRole: StatementRole;
}> = [
  { code: '1100', name: 'Bank: PKR current account (development)', group: 'asset', isBank: true, statementRole: 'cash' },
  { code: '1110', name: 'Bank: USD account (development)', group: 'asset', isBank: true, currency: 'USD', statementRole: 'cash' },
  { code: '1200', name: 'Accounts receivable', group: 'asset', systemRole: 'accounts_receivable', statementRole: 'receivable' },
  { code: '1300', name: 'Employee advances', group: 'asset', systemRole: 'employee_advances', statementRole: 'prepayment' },
  { code: '2100', name: 'Accounts payable', group: 'liability', systemRole: 'accounts_payable', statementRole: 'payable' },
  { code: '2200', name: 'Salary payable', group: 'liability', systemRole: 'salary_payable', statementRole: 'salary_payable' },
  { code: '2300', name: 'Income tax payable', group: 'liability', systemRole: 'tax_payable', statementRole: 'tax_payable' },
  { code: '2400', name: 'Other payroll deductions (accountant to confirm)', group: 'liability', systemRole: 'payroll_deductions', statementRole: 'accrued' },
  { code: '2500', name: 'Loans', group: 'liability', requiresOwnerApproval: true, statementRole: 'loan' },
  { code: '3100', name: 'Share capital', group: 'equity', requiresOwnerApproval: true, statementRole: 'share_capital' },
  { code: '3200', name: 'Owner capital', group: 'equity', requiresOwnerApproval: true, statementRole: 'share_capital' },
  { code: '3300', name: 'Retained earnings', group: 'equity', statementRole: 'retained_earnings' },
  { code: '4100', name: 'Service income', group: 'income', statementRole: 'revenue' },
  { code: '4900', name: 'Exchange gain or loss', group: 'income', systemRole: 'fx_gain_loss', statementRole: 'fx' },
  { code: '5100', name: 'Salary expense', group: 'expense', systemRole: 'salary_expense', statementRole: 'expense' },
  { code: '5200', name: 'Office expenses', group: 'expense', statementRole: 'expense' },
  { code: '5300', name: 'Software and subscriptions', group: 'expense', statementRole: 'expense' },
];

export async function seedCycle3Defaults(tx: Tx): Promise<void> {
  const note = 'Development default: management sets the real values (docs/M7-M9-DECISIONS.md)';

  if ((await tx.workSchedule.count()) === 0) {
    await tx.workSchedule.create({
      data: { effectiveFrom: new Date('2026-01-01'), startMinute: 9 * 60, endMinute: 18 * 60, graceMinutes: 15, workingWeekdays: [1, 2, 3, 4, 5], officeOnlyCheckIn: false, note },
    });
  }

  const leaveTypes = [
    { key: 'casual', name: 'Casual', yearlyDays: '10', paid: true, color: 'var(--chart-1)' },
    { key: 'sick', name: 'Sick', yearlyDays: '8', paid: true, color: 'var(--chart-3)' },
    { key: 'annual', name: 'Annual', yearlyDays: '14', paid: true, color: 'var(--chart-2)' },
    { key: 'unpaid', name: 'Unpaid', yearlyDays: null, paid: false, color: 'var(--chart-5)' },
  ];
  for (const t of leaveTypes) {
    await tx.leaveType.upsert({ where: { key: t.key }, update: {}, create: t });
  }

  // Decision D26: the Director approves every entry of any amount (no approval tiers). Above 50,000 the approver confirms again;
  // above 500,000 and for capital and loan entries the Owner is told (view only).
  await tx.financeSetting.upsert({ where: { id: 1 }, update: {}, create: { id: 1, stepUpAbove: '50000', ownerNotifyAbove: '500000', financeYearStartMonth: 7 } });

  for (const a of DEV_CHART) {
    await tx.ledgerAccount.upsert({
      where: { code: a.code },
      update: {},
      create: {
        code: a.code,
        name: a.name,
        group: a.group,
        currency: a.currency ?? 'PKR',
        isBank: a.isBank ?? false,
        requiresOwnerApproval: a.requiresOwnerApproval ?? false,
        systemRole: a.systemRole ?? null,
        statementRole: a.statementRole,
      },
    });
    // An account that already exists keeps the role someone set; only an empty role is filled (the migration of Module 10 does the
    // same for a database that already had the chart). An empty account with posted lines is left alone: its mapping may be locked
    // by a closed month, and the accountant decides there.
    await tx.ledgerAccount.updateMany({
      where: { code: a.code, statementRole: null, lines: { none: { entry: { status: 'posted' } } } },
      data: { statementRole: a.statementRole },
    });
  }
}
