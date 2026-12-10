import { ConflictException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCycle3Defaults } from '../prisma/seed-cycle3';
import { dbRuleError } from '../src/common/db-rules';
import type { PrismaClient } from '../src/generated/prisma/client';
import { roleAllowedForGroup, STATEMENT_ROLES } from '../src/statements/rules/statement-roles';
import { createTestApp, type TestApp } from './helpers/app';
import { API, closeMonth, CODES, DIRECTOR, FINANCE, OWNER, pair, postEntry, postPayrollEntry } from './helpers/finance-fixtures';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 10, task A1: the statement role of a ledger account. The development chart carries its roles; POST /accounts and
 * PATCH /accounts/:id validate the role against the group (400 role_group_mismatch), a bank account is cash, the database checks say the
 * same, and the mapping is locked (409 mapping_locked) once the account has posted lines in a closed month, in the API and in the
 * database. Entries are dated July to September 2026 so nothing depends on the day the test runs.
 */
const DEV1 = 'ACV-0006';

let t: TestApp;
let prisma: PrismaClient;
const fin = () => t.as(FINANCE);

/** Runs SQL in a transaction that is always rolled back; returns the database's error message, or null when it was accepted. */
async function sqlError(sql: string): Promise<string | null> {
  try {
    await inRolledBackTransaction(prisma, async (tx) => {
      await tx.$executeRawUnsafe(sql);
    });
    return null;
  } catch (error) {
    return String((error as Error).message);
  }
}

const roleOf = async (code: string) => (await prisma.ledgerAccount.findUniqueOrThrow({ where: { code } })).statementRole;
const idOf = async (code: string) => (await prisma.ledgerAccount.findUniqueOrThrow({ where: { code } })).id;
const updatedRows = (code: string) => prisma.auditLog.findMany({ where: { action: 'finance.account.updated', targetId: code }, orderBy: { occurredAt: 'asc' } });

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ---------------------------------------------------------------------------------------------------------- the development chart

describe('the development chart carries its roles (the seed, on a database the migration built from scratch)', () => {
  /** The table of design 3.2, typed out here (not read from the seed). */
  const EXPECTED: Record<string, string> = {
    '1100': 'cash',
    '1110': 'cash',
    '1200': 'receivable',
    '1300': 'prepayment',
    '2100': 'payable',
    '2200': 'salary_payable',
    '2300': 'tax_payable',
    '2400': 'accrued',
    '2500': 'loan',
    '3100': 'share_capital',
    '3200': 'share_capital',
    '3300': 'retained_earnings',
    '4100': 'revenue',
    '4900': 'fx',
    '5100': 'expense',
    '5200': 'expense',
    '5300': 'expense',
  };

  it('every one of the 17 accounts has the role of the design table, in the database', async () => {
    const rows = await prisma.ledgerAccount.findMany({ orderBy: { code: 'asc' } });
    expect(rows.map((r) => r.code)).toEqual(Object.keys(EXPECTED));
    for (const r of rows) expect(r.statementRole, r.code).toBe(EXPECTED[r.code]);
  });

  it('GET /accounts shows the role of each account', async () => {
    const list = (await fin().get(`${API}/accounts`).expect(200)).body as Array<{ code: string; statementRole: string | null }>;
    expect(Object.fromEntries(list.map((a) => [a.code, a.statementRole]))).toEqual(EXPECTED);
  });

  it('no development account has the OCI flag, and every bank account is cash', async () => {
    expect(await prisma.ledgerAccount.count({ where: { isOci: true } })).toBe(0);
    for (const bank of await prisma.ledgerAccount.findMany({ where: { isBank: true } })) expect(bank.statementRole, bank.code).toBe('cash');
  });

  it('running the seed again keeps a role someone set and fills only an empty one', async () => {
    await inRolledBackTransaction(prisma, async (tx) => {
      await tx.ledgerAccount.update({ where: { code: '5200' }, data: { statementRole: 'depreciation' } }); // someone chose another role
      await tx.ledgerAccount.update({ where: { code: '1300' }, data: { statementRole: null } }); // an empty role
      await seedCycle3Defaults(tx);
      const roles = Object.fromEntries((await tx.ledgerAccount.findMany()).map((a) => [a.code, a.statementRole]));
      expect(roles['5200']).toBe('depreciation');
      expect(roles['1300']).toBe('prepayment');
      expect(Object.keys(roles)).toHaveLength(17); // no account was added twice
    });
  });
});

// ---------------------------------------------------------------------------------------------------------- POST /accounts

describe('POST /accounts: the role is validated against the group', () => {
  it('refuses a role that does not fit the group (400 role_group_mismatch), for every wrong pairing', async () => {
    const groups = [
      ['asset', '1900'],
      ['liability', '2900'],
      ['equity', '3900'],
      ['income', '4800'],
      ['expense', '5900'],
    ] as const;
    let refused = 0;
    for (const [group, code] of groups) {
      for (const role of STATEMENT_ROLES) {
        if (roleAllowedForGroup(role, group)) continue;
        const r = await fin().post(`${API}/accounts`).send({ code, name: `Wrong role ${role}`, group, currency: 'PKR', statementRole: role });
        expect(r.status, `${group} + ${role}`).toBe(400);
        expect(r.body.code, `${group} + ${role}`).toBe('role_group_mismatch');
        refused++;
      }
    }
    expect(refused).toBe(5 * 24 - 25); // 24 roles in 5 groups = 120 pairings, 25 of them allowed (the 24 roles, and fx twice)
    expect(await prisma.ledgerAccount.count({ where: { name: { startsWith: 'Wrong role' } } })).toBe(0);
  });

  it('an unknown role is a plain validation error (400), not stored', async () => {
    const r = await fin().post(`${API}/accounts`).send({ code: '1901', name: 'Not a role', group: 'asset', currency: 'PKR', statementRole: 'oci' });
    expect(r.status).toBe(400);
    expect(await prisma.ledgerAccount.count({ where: { code: '1901' } })).toBe(0);
  });

  it('accepts a role that fits: the response, the database row and the audit row carry it', async () => {
    const r = await fin().post(`${API}/accounts`).send({ code: '1500', name: 'Computers and equipment (test)', group: 'asset', currency: 'PKR', statementRole: 'fixed_asset' }).expect(201);
    expect(r.body).toMatchObject({ code: '1500', group: 'asset', statementRole: 'fixed_asset', isBank: false, isOci: false });
    expect(await roleOf('1500')).toBe('fixed_asset');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.account.created', targetId: '1500' } });
    expect(audit.details).toMatchObject({ group: 'asset', statementRole: 'fixed_asset' });
  });

  it('gives no guess to an asset, liability or equity account, and revenue and expense to income and expense', async () => {
    const make = async (code: string, group: string, extra: Record<string, unknown> = {}) =>
      (await fin().post(`${API}/accounts`).send({ code, name: `Default role ${code}`, group, currency: 'PKR', ...extra }).expect(201)).body.statementRole;
    expect(await make('1510', 'asset')).toBeNull();
    expect(await make('2600', 'liability')).toBeNull();
    expect(await make('3400', 'equity')).toBeNull();
    expect(await make('4200', 'income')).toBe('revenue');
    expect(await make('5400', 'expense')).toBe('expense');
    expect(await roleOf('1510')).toBeNull();
    expect(await roleOf('4200')).toBe('revenue');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.account.created', targetId: '1510' } });
    expect((audit.details as { statementRole: unknown }).statementRole).toBeNull();
  });

  it('an explicit null keeps an income account unmapped (no default is forced on a caller who says "empty")', async () => {
    const r = await fin().post(`${API}/accounts`).send({ code: '4300', name: 'Unmapped income (test)', group: 'income', currency: 'PKR', statementRole: null }).expect(201);
    expect(r.body.statementRole).toBeNull();
    expect(await roleOf('4300')).toBeNull();
  });

  it('every role of every group can be created, and the role roundtrips through GET /accounts', async () => {
    const codes = { asset: 1700, liability: 2700, equity: 3700, income: 4700, expense: 5700 } as const;
    const next = { ...codes };
    for (const role of STATEMENT_ROLES) {
      for (const group of ['asset', 'liability', 'equity', 'income', 'expense'] as const) {
        if (!roleAllowedForGroup(role, group)) continue;
        if (role === 'cash' && group === 'asset') continue; // created as a petty cash account below
        const code = String(next[group]++);
        await fin().post(`${API}/accounts`).send({ code, name: `All roles ${role}`, group, currency: 'PKR', statementRole: role }).expect(201);
        expect(await roleOf(code), `${group} + ${role}`).toBe(role);
      }
    }
    const list = (await fin().get(`${API}/accounts`).expect(200)).body as Array<{ name: string; statementRole: string }>;
    expect(list.filter((a) => a.name.startsWith('All roles ')).length).toBe(24);
  });

  it('role cash on an ordinary asset is allowed (petty cash carries no bank number)', async () => {
    const r = await fin().post(`${API}/accounts`).send({ code: '1190', name: 'Petty cash (test)', group: 'asset', currency: 'PKR', statementRole: 'cash' }).expect(201);
    expect(r.body).toMatchObject({ statementRole: 'cash', isBank: false });
  });

  it('other comprehensive income is for equity accounts only (400 oci_equity_only); an equity account may carry it', async () => {
    for (const [code, group] of [['1920', 'asset'], ['2920', 'liability'], ['4920', 'income'], ['5920', 'expense']] as const) {
      const r = await fin().post(`${API}/accounts`).send({ code, name: 'Not equity', group, currency: 'PKR', isOci: true });
      expect(r.status, group).toBe(400);
      expect(r.body.code, group).toBe('oci_equity_only');
    }
    const equity = await fin().post(`${API}/accounts`).send({ code: '3500', name: 'Revaluation reserve (test)', group: 'equity', currency: 'PKR', isOci: true, statementRole: 'other_equity' }).expect(201);
    expect(equity.body).toMatchObject({ isOci: true, statementRole: 'other_equity' });
  });

  it('only people who may create accounts can set a role (the Director, the Owner and a developer get 404)', async () => {
    for (const who of [DIRECTOR, OWNER, DEV1]) {
      await t.as(who).post(`${API}/accounts`).send({ code: '1930', name: 'Nobody', group: 'asset', currency: 'PKR', statementRole: 'cash' }).expect(404);
    }
    expect(await prisma.ledgerAccount.count({ where: { code: '1930' } })).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------- bank accounts

describe('a bank account is cash', () => {
  it('POST /bank-accounts creates it with the role cash (the role is not asked for) and says so in the audit row', async () => {
    const r = await fin().post(`${API}/bank-accounts`).send({ code: '1120', name: 'Bank: Meezan current (test)', currency: 'PKR', bankName: 'Meezan', accountNumber: 'PK36MEZN0000123456789' }).expect(201);
    expect(r.body.code).toBe('1120');
    expect(await roleOf('1120')).toBe('cash');
    const view = ((await fin().get(`${API}/accounts`).expect(200)).body as Array<{ code: string; isBank: boolean; statementRole: string }>).find((a) => a.code === '1120');
    expect(view).toMatchObject({ isBank: true, statementRole: 'cash' });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.bank_account.created', targetId: '1120' } });
    expect(audit.details).toMatchObject({ statementRole: 'cash' });
  });

  it('the role of a bank account cannot be changed to anything else, nor emptied (400 bank_role_must_be_cash)', async () => {
    const id = await idOf('1100');
    for (const statementRole of ['receivable', 'fixed_asset', null]) {
      const r = await fin().patch(`${API}/accounts/${id}`).send({ statementRole, reason: 'Accountant review of the chart' });
      expect(r.status, String(statementRole)).toBe(400);
      expect(r.body.code, String(statementRole)).toBe('bank_role_must_be_cash');
    }
    expect(await roleOf('1100')).toBe('cash');
    // The same role again is not a change: it is accepted and writes no role entry in the audit details.
    await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'cash', name: 'Bank: PKR current account (development)', reason: 'Nothing changes' }).expect(200);
  });
});

// ---------------------------------------------------------------------------------------------------------- PATCH /accounts/:id

describe('PATCH /accounts/:id: Finance changes a role with a reason; it is logged', () => {
  it('changes a role that fits, and logs the old and the new role with the reason', async () => {
    const id = await idOf('1510');
    const r = await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'prepayment', reason: 'Accountant review of the chart' }).expect(200);
    expect(r.body.statementRole).toBe('prepayment');
    expect(await roleOf('1510')).toBe('prepayment');
    const rows = await updatedRows('1510');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toBe('Accountant review of the chart');
    expect(rows[0]!.details).toEqual({ statementRole: { from: null, to: 'prepayment' } });
  });

  it('refuses a role that does not fit the group (400 role_group_mismatch) and changes nothing', async () => {
    const id = await idOf('1510');
    const r = await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'loan', reason: 'Accountant review of the chart' });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('role_group_mismatch');
    expect(await roleOf('1510')).toBe('prepayment');
    expect(await updatedRows('1510')).toHaveLength(1);
  });

  it('can empty a role again (null = not mapped yet), and an unchanged role writes no role entry', async () => {
    const id = await idOf('1510');
    await fin().patch(`${API}/accounts/${id}`).send({ statementRole: null, reason: 'Back to unmapped for review' }).expect(200);
    expect(await roleOf('1510')).toBeNull();
    await fin().patch(`${API}/accounts/${id}`).send({ statementRole: null, name: 'Renamed advance account (test)', reason: 'Rename only' }).expect(200);
    const rows = await updatedRows('1510');
    expect(rows.at(-1)!.details).toEqual({ name: { from: 'Default role 1510', to: 'Renamed advance account (test)' } });
  });

  it('a reason is still required, and only Finance may do it', async () => {
    const id = await idOf('1510');
    await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'prepayment' }).expect(400);
    for (const who of [DIRECTOR, OWNER, DEV1]) {
      await t.as(who).patch(`${API}/accounts/${id}`).send({ statementRole: 'prepayment', reason: 'Not my job at all' }).expect(404);
    }
    expect(await roleOf('1510')).toBeNull();
  });

  it('the OCI flag moves only on equity accounts (400 oci_equity_only), and can be switched off again', async () => {
    const asset = await idOf('1510');
    expect((await fin().patch(`${API}/accounts/${asset}`).send({ isOci: true, reason: 'Accountant review of the chart' }).expect(400)).body.code).toBe('oci_equity_only');
    const equity = await idOf('3500');
    const off = await fin().patch(`${API}/accounts/${equity}`).send({ isOci: false, reason: 'Not part of OCI after all' }).expect(200);
    expect(off.body.isOci).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------- the database checks

describe('the database refuses what the API refuses (checks on ledger_accounts)', () => {
  it('a role that does not fit the group is refused by ledger_accounts_role_group, on update and on insert', async () => {
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = 'loan' WHERE code = '1200'`)).toMatch(/ledger_accounts_role_group/);
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = 'cash' WHERE code = '2100'`)).toMatch(/ledger_accounts_role_group/);
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = 'revenue' WHERE code = '5200'`)).toMatch(/ledger_accounts_role_group/);
    expect(await sqlError(`INSERT INTO ledger_accounts (code, name, account_group, statement_role) VALUES ('2999', 'Bad', 'liability', 'fixed_asset')`)).toMatch(/ledger_accounts_role_group/);
  });

  it('every fitting role is accepted by the database, every non-fitting one refused (all 5 x 24 pairings)', async () => {
    const groups = ['asset', 'liability', 'equity', 'income', 'expense'] as const;
    let n = 0;
    for (const group of groups) {
      for (const role of STATEMENT_ROLES) {
        n++;
        const sql = `INSERT INTO ledger_accounts (code, name, account_group, statement_role) VALUES ('${6000 + n}', 'Pairing', '${group}', '${role}')`;
        const message = await sqlError(sql);
        if (roleAllowedForGroup(role, group)) expect(message, `${group} + ${role}`).toBeNull();
        else expect(message, `${group} + ${role}`).toMatch(/ledger_accounts_role_group/);
      }
    }
    expect(n).toBe(120);
  });

  it('an empty role is allowed in every group', async () => {
    for (const group of ['asset', 'liability', 'equity', 'income', 'expense']) {
      expect(await sqlError(`INSERT INTO ledger_accounts (code, name, account_group) VALUES ('6900', 'Unmapped', '${group}')`), group).toBeNull();
    }
  });

  it('a bank account must be cash: another role, or none, is refused (ledger_accounts_bank_is_cash)', async () => {
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = 'receivable' WHERE code = '1100'`)).toMatch(/ledger_accounts_bank_is_cash/);
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = NULL WHERE code = '1100'`)).toMatch(/ledger_accounts_bank_is_cash/);
    expect(await sqlError(`INSERT INTO ledger_accounts (code, name, account_group, is_bank) VALUES ('1199', 'Bank without a role', 'asset', true)`)).toMatch(/ledger_accounts_bank_is_cash/);
    expect(await sqlError(`INSERT INTO ledger_accounts (code, name, account_group, is_bank, statement_role) VALUES ('1199', 'Bank, cash', 'asset', true, 'cash')`)).toBeNull();
  });

  it('is_oci on a non-equity account is refused (ledger_accounts_oci_is_equity); on an equity account it is accepted', async () => {
    expect(await sqlError(`UPDATE ledger_accounts SET is_oci = true WHERE code = '5300'`)).toMatch(/ledger_accounts_oci_is_equity/);
    expect(await sqlError(`UPDATE ledger_accounts SET is_oci = true WHERE code = '2500'`)).toMatch(/ledger_accounts_oci_is_equity/);
    expect(await sqlError(`INSERT INTO ledger_accounts (code, name, account_group, is_oci) VALUES ('4999', 'OCI income', 'income', true)`)).toMatch(/ledger_accounts_oci_is_equity/);
    expect(await sqlError(`UPDATE ledger_accounts SET is_oci = true WHERE code = '3300'`)).toBeNull();
  });

  it('the refusals leave the stored data as it was', async () => {
    expect(await roleOf('1200')).toBe('receivable');
    expect(await prisma.ledgerAccount.count({ where: { code: { in: ['2999', '1199', '4999', '6900'] } } })).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------- the mapping lock

describe('the mapping is locked once the account has posted lines in a closed month', () => {
  beforeAll(async () => {
    // August: office rent on 5400 and capital on 3400 (accounts made above), then the month is closed by Finance and the Director.
    await fin().patch(`${API}/accounts/${await idOf('3400')}`).send({ statementRole: 'share_capital', reason: 'Accountant review of the chart' }).expect(200);
    await postEntry(t, { date: '2026-08-05', memo: 'August rent', lines: pair('4000.00', '5400', CODES.bankPkr) });
    await postEntry(t, { date: '2026-08-06', memo: 'Capital paid in', lines: [{ account: CODES.bankPkr, debit: '20000.00' }, { account: '3400', credit: '20000.00' }] });
    // September stays open: a line there must not lock anything.
    await postEntry(t, { date: '2026-09-04', memo: 'September rent', lines: pair('4100.00', '5300', CODES.bankPkr) });
    await closeMonth(t, '2026-08');
  }, 120000);

  it('the API refuses a role change with 409 mapping_locked, before the database trigger would, and logs nothing', async () => {
    const id = await idOf('5400');
    const before = (await updatedRows('5400')).length;
    const r = await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'depreciation', reason: 'Accountant review of the chart' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('mapping_locked');
    expect(r.body.message).toContain('5400');
    expect(r.body.message).toContain('Reopen that month first'); // the service's own answer, not the trigger's (the trigger stays the backstop)
    expect(await roleOf('5400')).toBe('expense');
    expect((await updatedRows('5400')).length).toBe(before);
  });

  it('the API also refuses to move the OCI flag of such an account (409 mapping_locked)', async () => {
    const id = await idOf('3400');
    const r = await fin().patch(`${API}/accounts/${id}`).send({ isOci: true, reason: 'Accountant review of the chart' }).expect(409);
    expect(r.body.code).toBe('mapping_locked');
    expect(r.body.message).toContain('Reopen that month first');
  });

  it('a name change is still fine on a locked account (only the mapping is locked)', async () => {
    const id = await idOf('5400');
    await fin().patch(`${API}/accounts/${id}`).send({ name: 'Office rent (test)', reason: 'Clearer name for the accountant' }).expect(200);
    expect(await roleOf('5400')).toBe('expense');
  });

  it('the database refuses it too, with the marker the API maps to 409 mapping_locked (direct SQL)', async () => {
    const roleMessage = await sqlError(`UPDATE ledger_accounts SET statement_role = 'depreciation' WHERE code = '5400'`);
    expect(roleMessage).toMatch(/\(mapping_locked\)/);
    const mapped = dbRuleError(new Error(roleMessage!));
    expect(mapped).toBeInstanceOf(ConflictException);
    expect((mapped!.getResponse() as { code: string }).code).toBe('mapping_locked');
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = NULL WHERE code = '5400'`)).toMatch(/\(mapping_locked\)/);
    expect(await sqlError(`UPDATE ledger_accounts SET is_oci = true WHERE code = '3400'`)).toMatch(/\(mapping_locked\)/);
    expect(await sqlError(`UPDATE ledger_accounts SET is_bank = false WHERE code = '1100'`)).toMatch(/\(mapping_locked\)/);
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = 'other_asset' WHERE code = '1100'`)).toMatch(/\(mapping_locked\)|ledger_accounts_bank_is_cash/);
    expect(await roleOf('5400')).toBe('expense');
  });

  it('an update that does not change the mapping is not refused (same role, same flags, other columns)', async () => {
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = 'expense' WHERE code = '5400'`)).toBeNull();
    expect(await sqlError(`UPDATE ledger_accounts SET name = 'Rent, renamed' WHERE code = '5400'`)).toBeNull();
    expect(await sqlError(`UPDATE ledger_accounts SET is_oci = false, is_bank = false WHERE code = '5400'`)).toBeNull();
  });

  it('an account with no posted lines at all can change (5200 has none), and so can one with lines only in an open month (5300)', async () => {
    const free = await idOf('5200');
    expect((await fin().patch(`${API}/accounts/${free}`).send({ statementRole: 'depreciation', reason: 'Accountant review of the chart' }).expect(200)).body.statementRole).toBe('depreciation');
    const september = await idOf('5300');
    expect((await fin().patch(`${API}/accounts/${september}`).send({ statementRole: 'finance_cost', reason: 'Accountant review of the chart' }).expect(200)).body.statementRole).toBe('finance_cost');
    expect(await roleOf('5300')).toBe('finance_cost');
  });

  it('a month that is only closing (asked for, not approved) does not lock yet; the lock follows the approved close', async () => {
    await postPayrollEntry(t, '2026-09');
    await fin().post(`${API}/periods/2026-09/close`).expect(200);
    expect((await prisma.financePeriod.findUniqueOrThrow({ where: { month: '2026-09' } })).status).toBe('closing');
    const id = await idOf('5300');
    await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'expense', reason: 'Back to an operating cost' }).expect(200);
    expect(await sqlError(`UPDATE ledger_accounts SET statement_role = 'depreciation' WHERE code = '5300'`)).toBeNull();
    await t.as(DIRECTOR).post(`${API}/periods/2026-09/reject-close`).send({ reason: 'Check the September figures' }).expect(200);
  });

  it('reopening the month unlocks the mapping again, and closing it locks it again', async () => {
    await t.stepUp(DIRECTOR);
    await t.as(DIRECTOR).post(`${API}/periods/2026-08/reopen`).send({ reason: 'Accountant needs to correct a role' }).expect(200);
    const id = await idOf('5400');
    expect((await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'depreciation', reason: 'Rent is a lease charge' }).expect(200)).body.statementRole).toBe('depreciation');
    const rows = await updatedRows('5400');
    expect(rows.at(-1)!.details).toEqual({ statementRole: { from: 'expense', to: 'depreciation' } });
    expect(rows.at(-1)!.reason).toBe('Rent is a lease charge');
    await closeMonth(t, '2026-08');
    expect((await fin().patch(`${API}/accounts/${id}`).send({ statementRole: 'expense', reason: 'Changed my mind again' }).expect(409)).body.code).toBe('mapping_locked');
    expect(await roleOf('5400')).toBe('depreciation');
  });

  it('running the seed again never fails on a locked account: an emptied role with posted lines is left alone, one without lines is filled', async () => {
    await inRolledBackTransaction(prisma, async (tx) => {
      // 5100 (salary expense) has the payroll entry of the closed month. The lock trigger is switched off ONLY to empty its role here.
      await tx.$executeRawUnsafe('ALTER TABLE ledger_accounts DISABLE TRIGGER ledger_accounts_role_locked');
      await tx.$executeRawUnsafe(`UPDATE ledger_accounts SET statement_role = NULL WHERE code IN ('5100', '1300')`);
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE'); // PostgreSQL will not ALTER a table that still has queued deferred checks
      await tx.$executeRawUnsafe('ALTER TABLE ledger_accounts ENABLE TRIGGER ledger_accounts_role_locked');
      await seedCycle3Defaults(tx); // with the trigger back on: filling 5100 would be refused (mapping_locked), so the seed must not try
      const roles = Object.fromEntries((await tx.ledgerAccount.findMany()).map((a) => [a.code, a.statementRole]));
      expect(roles['5100']).toBeNull();
      expect(roles['1300']).toBe('prepayment');
    });
  });
});
