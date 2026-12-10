import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utcPoolConfig } from '../src/prisma/connection';
import { defaultStatementRole, type StatementRole } from '../src/statements/rules/statement-roles';
import { testDatabaseUrl } from './helpers/env';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 10, task A1: the migration `20261218100000_m10_statements` is safe on a database that ALREADY holds the chart of accounts
 * (such as the development database): it must never fail on valid existing data, it fills in the roles by the rules of
 * `defaultStatementRole`, and it keeps a role someone set.
 *
 * How the "existing database" is made, on aceva_test only, inside one transaction that is always rolled back:
 *   1. the database as it is now (every migration applied, the development chart seeded with its roles);
 *   2. the effects of THIS migration are taken away again (tables, column, checks, triggers, enum, index), which gives exactly the state
 *      the database had after the migration before it (the permissions migration of Module 10 to 12 changes no table);
 *   3. "legacy" data is added the way an old database could hold it: accounts with no role, the OCI flag on non-equity accounts (it was
 *      never checked), a bank account, a flagged loan, and posted lines in a CLOSED month (so the mapping lock would refuse the backfill
 *      if it existed yet);
 *   4. the real migration file is applied;
 *   5. the result is checked, then the transaction is rolled back and the database is reset.
 */
const MIGRATION_SQL = readFileSync(resolve(__dirname, '../prisma/migrations/20261218100000_m10_statements/migration.sql'), 'utf8');
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The statements between the "-- BEGIN name" and "-- END name" marker lines of the migration. */
function block(name: string): string {
  const match = new RegExp(`-- BEGIN ${name}\\n([\\s\\S]*?)-- END ${name}`).exec(MIGRATION_SQL);
  if (!match) throw new Error(`The migration has no block ${name}`);
  return match[1]!;
}

let client: Client;

/** Runs SQL and always rolls it back (a savepoint); returns the error message, or null when it was accepted. */
async function attempt(sql: string): Promise<string | null> {
  await client.query('SAVEPOINT attempt');
  try {
    await client.query(sql);
    return null;
  } catch (error) {
    return String((error as Error).message);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT attempt');
    await client.query('RELEASE SAVEPOINT attempt');
  }
}

interface AccountRow {
  code: string;
  account_group: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  is_bank: boolean;
  is_oci: boolean;
  requires_owner_approval: boolean;
  system_role: string | null;
  statement_role: StatementRole | null;
}
const accounts = async () => (await client.query<AccountRow>('SELECT code, account_group, is_bank, is_oci, requires_owner_approval, system_role, statement_role FROM ledger_accounts ORDER BY code')).rows;
/** The same rows before the migration, when the column does not exist yet. */
const legacyAccounts = async () => (await client.query<Omit<AccountRow, 'statement_role'>>('SELECT code, account_group, is_bank, is_oci, requires_owner_approval, system_role FROM ledger_accounts ORDER BY code')).rows;
const rolesByCode = async () => Object.fromEntries((await accounts()).map((a) => [a.code, a.statement_role]));
const auditRows = async (action: string) => (await client.query<{ actor_id: string | null; details: { count: number; codes: string[] }; reason: string }>(`SELECT actor_id, details, reason FROM audit_log WHERE action = $1 AND target_id = 'm10_statements'`, [action])).rows;

const DEV_ROLES: Record<string, string> = {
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

beforeAll(async () => {
  client = new Client(utcPoolConfig(testDatabaseUrl()));
  await client.connect();
  await client.query('BEGIN');

  // 2. the state before this migration
  expect((await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ledger_accounts' AND column_name = 'statement_role'`)).rowCount).toBe(1);
  await client.query(`
    DROP TABLE "statement_finals", "statement_snapshots";
    DROP FUNCTION "check_statement_snapshot"();
    DROP FUNCTION "check_statement_final"();
    ALTER TABLE "ledger_accounts" DROP COLUMN "statement_role" CASCADE;
    ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_oci_is_equity";
    DROP FUNCTION "protect_account_mapping"();
    DROP TYPE "account_statement_role";
    DROP INDEX "journal_entries_posted_date";
  `);
  expect((await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ledger_accounts' AND column_name = 'statement_role'`)).rowCount).toBe(0);
  expect((await client.query(`SELECT to_regclass('statement_snapshots') AS a, to_regclass('statement_finals') AS b, to_regclass('journal_entries_posted_date') AS c`)).rows[0]).toEqual({ a: null, b: null, c: null });

  // 3. legacy data
  await client.query(`
    UPDATE ledger_accounts SET is_oci = true WHERE code IN ('5300', '2500');
    INSERT INTO ledger_accounts (code, name, account_group, requires_owner_approval, is_oci) VALUES ('3500', 'Revaluation reserve (legacy)', 'equity', true, true);
    INSERT INTO ledger_accounts (code, name, account_group) VALUES ('3400', 'Reserves (legacy)', 'equity');
    INSERT INTO ledger_accounts (code, name, account_group) VALUES ('1500', 'Equipment (legacy)', 'asset');
    INSERT INTO ledger_accounts (code, name, account_group) VALUES ('2600', 'Accrued costs (legacy)', 'liability');
    INSERT INTO ledger_accounts (code, name, account_group) VALUES ('4200', 'Interest income (legacy)', 'income');
    INSERT INTO ledger_accounts (code, name, account_group) VALUES ('5400', 'Rent (legacy)', 'expense');
    INSERT INTO ledger_accounts (code, name, account_group, is_bank) VALUES ('1120', 'Bank: Meezan (legacy)', 'asset', true);
    INSERT INTO ledger_accounts (code, name, account_group, requires_owner_approval, parent_id) VALUES ('2510', 'HBL term loan (legacy)', 'liability', true, (SELECT id FROM ledger_accounts WHERE code = '2500'));

    -- March 2026: one posted entry on 1200 and 5300, then the month is closed.
    INSERT INTO finance_periods (month, status) VALUES ('2026-03', 'open');
    INSERT INTO journal_entries (id, entry_date, description, total_base, maker_id)
      VALUES ('00000000-0000-4000-8000-000000000001', '2026-03-10', 'Legacy entry', 5000, (SELECT id FROM employees WHERE emp_id = 'ACV-0010'));
    INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit, base_debit, base_credit) VALUES
      ('00000000-0000-4000-8000-000000000001', 1, (SELECT id FROM ledger_accounts WHERE code = '5300'), 5000, 0, 5000, 0),
      ('00000000-0000-4000-8000-000000000001', 2, (SELECT id FROM ledger_accounts WHERE code = '1200'), 0, 5000, 0, 5000);
    UPDATE journal_entries SET status = 'pending_approval', submitted_at = now(), required_level = 2 WHERE id = '00000000-0000-4000-8000-000000000001';
    UPDATE journal_entries SET status = 'posted', posted_at = now(), approved_by = (SELECT id FROM employees WHERE emp_id = 'ACV-0003') WHERE id = '00000000-0000-4000-8000-000000000001';
    UPDATE finance_periods SET status = 'closed' WHERE month = '2026-03';
    INSERT INTO finance_period_events (month, action, actor_id) VALUES ('2026-03', 'close_approved', (SELECT id FROM employees WHERE emp_id = 'ACV-0003'));
  `);
  // The legacy data above stands for rows that were committed long ago: run the deferred checks they queued now (they pass), then go
  // back to the default, so the migration runs as it does on a real database, where its OWN updates queue deferred checks.
  await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  await client.query('SET CONSTRAINTS ALL DEFERRED');
  expect((await legacyAccounts()).length).toBe(17 + 8);
}, 120000);

afterAll(async () => {
  try {
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
  await resetTestDatabase();
}, 120000);

describe('applying the migration to a database that already holds the chart of accounts', () => {
  it('applies without an error, although the old data would break the new checks if it were left as it is', async () => {
    // The legacy data really is invalid for the new rules: OCI on an expense and a liability account.
    const before = await legacyAccounts();
    expect(before.filter((a) => a.is_oci && a.account_group !== 'equity').map((a) => a.code)).toEqual(['2500', '5300']);
    await client.query(MIGRATION_SQL); // the real file, as Prisma applies it
    expect((await accounts()).length).toBe(17 + 8);
  });

  it('gave the 17 development accounts the roles of the design table', async () => {
    const roles = await rolesByCode();
    for (const [code, role] of Object.entries(DEV_ROLES)) expect(roles[code], code).toBe(role);
  });

  it('gave the legacy accounts the roles of the default rules, and left the unclear ones empty for the accountant', async () => {
    const roles = await rolesByCode();
    expect(roles).toMatchObject({ '1120': 'cash', '2510': 'loan', '3400': 'retained_earnings', '3500': 'other_equity', '4200': 'revenue', '5400': 'expense' });
    expect(roles['1500']).toBeNull(); // an asset with no role and no system role: the accountant decides
    expect(roles['2600']).toBeNull(); // a liability not flagged "report to the Owner": the accountant decides
  });

  it('every account now carries exactly what defaultStatementRole says (the SQL and the TypeScript rules agree on every row)', async () => {
    for (const a of await accounts()) {
      const expected = defaultStatementRole({ code: a.code, group: a.account_group, isBank: a.is_bank, isOci: a.is_oci, systemRole: a.system_role, requiresOwnerApproval: a.requires_owner_approval });
      expect(a.statement_role, a.code).toBe(expected);
    }
  });

  it('cleared the OCI flag on the non-equity accounts, kept it on the equity account, and said so once in the audit log', async () => {
    const flagged = (await accounts()).filter((a) => a.is_oci).map((a) => a.code);
    expect(flagged).toEqual(['3500']);
    const rows = await auditRows('finance.account.oci_cleared');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_id).toBeNull();
    expect(rows[0]!.details).toEqual({ count: 2, codes: ['2500', '5300'] });
    expect(JSON.stringify(rows[0])).not.toMatch(UUID); // codes only, never an internal id
  });

  it('wrote one audit row for the backfill, with the codes and the count and no internal ids', async () => {
    const rows = await auditRows('finance.account.roles_backfilled');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_id).toBeNull();
    const filled = (await accounts()).filter((a) => a.statement_role !== null).map((a) => a.code);
    expect(rows[0]!.details.count).toBe(filled.length);
    expect(rows[0]!.details.count).toBe(17 + 6); // the development chart and the six legacy accounts the rules can place
    expect(rows[0]!.details.codes).toEqual(filled);
    expect(JSON.stringify(rows[0])).not.toMatch(UUID);
  });

  it('did not touch the posted lines of the closed month, or any other money', async () => {
    const lines = await client.query<{ base_debit: string; base_credit: string }>(`SELECT base_debit, base_credit FROM journal_lines WHERE entry_id = '00000000-0000-4000-8000-000000000001' ORDER BY line_no`);
    expect(lines.rows).toEqual([
      { base_debit: '5000.00', base_credit: '0.00' },
      { base_debit: '0.00', base_credit: '5000.00' },
    ]);
  });

  it('created the two tables and the partial index', async () => {
    const row = (await client.query(`SELECT to_regclass('statement_snapshots') AS a, to_regclass('statement_finals') AS b, to_regclass('journal_entries_posted_date') AS c`)).rows[0] as Record<string, string>;
    expect(row).toEqual({ a: 'statement_snapshots', b: 'statement_finals', c: 'journal_entries_posted_date' });
  });
});

describe('after the migration, on the same populated database', () => {
  it('the new checks are in force', async () => {
    expect(await attempt(`UPDATE ledger_accounts SET statement_role = 'cash' WHERE code = '2100'`)).toMatch(/ledger_accounts_role_group/);
    expect(await attempt(`UPDATE ledger_accounts SET statement_role = 'receivable' WHERE code = '1120'`)).toMatch(/ledger_accounts_bank_is_cash/);
    expect(await attempt(`UPDATE ledger_accounts SET is_oci = true WHERE code = '5400'`)).toMatch(/ledger_accounts_oci_is_equity/);
  });

  it('the mapping lock is in force: an account with posted lines in the closed month is refused, one without lines is not', async () => {
    expect(await attempt(`UPDATE ledger_accounts SET statement_role = 'other_asset' WHERE code = '1200'`)).toMatch(/\(mapping_locked\)/); // 1200 has the legacy lines
    expect(await attempt(`UPDATE ledger_accounts SET statement_role = 'depreciation' WHERE code = '5300'`)).toMatch(/\(mapping_locked\)/);
    expect(await attempt(`UPDATE ledger_accounts SET is_oci = true WHERE code = '3500'`)).toBeNull(); // already true: no change, no lock
    expect(await attempt(`UPDATE ledger_accounts SET statement_role = 'fixed_asset' WHERE code = '1500'`)).toBeNull();
    expect(await attempt(`UPDATE ledger_accounts SET statement_role = 'depreciation' WHERE code = '5400'`)).toBeNull();
  });

  it('the new tables refuse an update, and a snapshot of an open month', async () => {
    const sha = 'a'.repeat(64);
    const content = `'{"sections": [], "checks": []}'::jsonb`;
    const insert = (month: string, from: string, to: string) =>
      `INSERT INTO statement_snapshots (month, version, statement_type, from_date, to_date, finance_year_start_month, content, content_sha256, source) VALUES ('${month}', 1, 'income', '${from}', '${to}', 7, ${content}, '${sha}', 'close')`;
    expect(await attempt(`${insert('2026-03', '2026-03-01', '2026-03-31')}; UPDATE statement_snapshots SET source = 'backfill'`)).toMatch(/insert-only/);
    expect(await attempt(`INSERT INTO finance_periods (month, status) VALUES ('2026-04', 'open'); ${insert('2026-04', '2026-04-01', '2026-04-30')}`)).toMatch(/\(period_not_closed\)/);
    expect(await attempt(insert('2026-03', '2026-03-01', '2026-03-31'))).toBeNull(); // March really is closed
  });

  it('running the backfill again changes nothing and writes no second audit row', async () => {
    const before = await rolesByCode();
    await client.query(block('role_backfill'));
    await client.query(block('oci_clear'));
    expect(await rolesByCode()).toEqual(before);
    expect(await auditRows('finance.account.roles_backfilled')).toHaveLength(1);
    expect(await auditRows('finance.account.oci_cleared')).toHaveLength(1);
  });

  it('a role that someone set is kept when the backfill runs again (only empty roles are filled)', async () => {
    await client.query(`UPDATE ledger_accounts SET statement_role = 'depreciation' WHERE code = '5400'`); // the default rule would say expense
    await client.query(`UPDATE ledger_accounts SET statement_role = 'other_liability' WHERE code = '2600'`); // was empty
    await client.query(block('role_backfill'));
    const roles = await rolesByCode();
    expect(roles['5400']).toBe('depreciation');
    expect(roles['2600']).toBe('other_liability');
    expect(roles['4200']).toBe('revenue');
    expect(await auditRows('finance.account.roles_backfilled')).toHaveLength(1);
  });
});

describe('the backfill SQL equals defaultStatementRole for every combination of group, flags and system role', () => {
  it('360 synthetic accounts (5 groups x bank x owner flag x OCI x 9 system roles) and the real chart all get the TypeScript answer', async () => {
    await client.query('SAVEPOINT brute');
    try {
      // The new checks, the lock and the unique system role would only get in the way of building every combination: set them aside
      // for this savepoint (the OCI flag is cleared by the first block, exactly as in the migration, before the roles are filled).
      await client.query(`
        DROP TRIGGER "ledger_accounts_role_locked" ON "ledger_accounts";
        ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_bank_is_cash";
        ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_oci_is_equity";
        DROP INDEX "ledger_accounts_system_role_key";
        UPDATE ledger_accounts SET statement_role = NULL;
      `);
      const groups = ['asset', 'liability', 'equity', 'income', 'expense'];
      const systemRoles = [null, 'accounts_receivable', 'accounts_payable', 'salary_payable', 'tax_payable', 'payroll_deductions', 'employee_advances', 'salary_expense', 'fx_gain_loss'];
      let n = 0;
      const values: string[] = [];
      for (const group of groups) {
        for (const bank of [false, true]) {
          for (const owner of [false, true]) {
            for (const oci of [false, true]) {
              for (const systemRole of systemRoles) {
                values.push(`('${8000 + n++}', 'Combination', '${group}', ${bank}, ${owner}, ${oci}, ${systemRole ? `'${systemRole}'` : 'NULL'})`);
              }
            }
          }
        }
      }
      expect(values).toHaveLength(360);
      await client.query(`INSERT INTO ledger_accounts (code, name, account_group, is_bank, requires_owner_approval, is_oci, system_role) VALUES ${values.join(', ')}`);

      await client.query(block('oci_clear'));
      await client.query(block('role_backfill'));

      const rows = await accounts();
      expect(rows.length).toBe(17 + 8 + 360);
      const seen = new Set<string | null>();
      for (const a of rows) {
        const expected = defaultStatementRole({ code: a.code, group: a.account_group, isBank: a.is_bank, isOci: a.is_oci, systemRole: a.system_role, requiresOwnerApproval: a.requires_owner_approval });
        expect(a.statement_role, `${a.code} ${a.account_group} bank=${a.is_bank} owner=${a.requires_owner_approval} oci=${a.is_oci} system=${a.system_role}`).toBe(expected);
        seen.add(a.statement_role);
      }
      // Every role the rules can produce shows up at least once among the combinations (and null does too).
      expect([...seen].sort()).toEqual(
        ['accrued', 'cash', 'expense', 'fx', 'loan', 'other_equity', 'payable', 'prepayment', 'receivable', 'retained_earnings', 'revenue', 'salary_payable', 'share_capital', 'tax_payable', null].sort(),
      );
      // After the first block no account outside equity carries the OCI flag any more.
      expect(rows.filter((a) => a.is_oci && a.account_group !== 'equity')).toEqual([]);
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT brute');
      await client.query('RELEASE SAVEPOINT brute');
    }
    expect((await accounts()).length).toBe(17 + 8); // the savepoint left nothing behind
  }, 120000);
});
