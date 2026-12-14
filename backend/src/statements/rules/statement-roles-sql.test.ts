import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FINANCIAL_STATEMENT_ROLES } from '@aceva/contracts';
import { DEV_CHART } from '../../../prisma/seed-cycle3';
import type { AccountGroup } from '../../finance/figures/account-classes';
import { defaultStatementRole, roleAllowedForGroup, rolesForGroup, STATEMENT_ROLES } from './statement-roles';

/**
 * One source of truth for the statement roles: `statement-roles.ts`. This test reads the other places that carry the same list or the
 * same rules as TEXT (the migration, the Prisma schema, the contracts, the seed) and proves they agree with it, with no database.
 * The backfill SQL itself is run against real rows by `test/m10-migration.test.ts`.
 */
const PRISMA_DIR = resolve(__dirname, '../../../prisma');
const MIGRATIONS_DIR = join(PRISMA_DIR, 'migrations');
const MIGRATION = '20261218100000_m10_statements';
const sql = readFileSync(join(MIGRATIONS_DIR, MIGRATION, 'migration.sql'), 'utf8');
const schema = readFileSync(join(PRISMA_DIR, 'schema.prisma'), 'utf8');

const GROUPS: AccountGroup[] = ['asset', 'liability', 'equity', 'income', 'expense'];
const quoted = (list: string): string[] => [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);

describe('the 24 roles are the same everywhere', () => {
  it('the migration enum lists the roles of statement-roles.ts, in the same order', () => {
    const match = /CREATE TYPE "account_statement_role" AS ENUM \(([^)]*)\);/.exec(sql);
    expect(match, 'the enum statement').not.toBeNull();
    expect(quoted(match![1]!)).toEqual([...STATEMENT_ROLES]);
  });

  it('the Prisma enum lists the same roles in the same order and maps to the same type', () => {
    const match = /enum AccountStatementRole \{([^}]*)\}/.exec(schema);
    expect(match, 'the Prisma enum').not.toBeNull();
    const names = match![1]!
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, '').trim())
      .filter((line) => line !== '' && !line.startsWith('@@'));
    expect(names).toEqual([...STATEMENT_ROLES]);
    expect(match![1]).toContain('@@map("account_statement_role")');
  });

  it('the contracts list the same roles in the same order', () => {
    expect([...FINANCIAL_STATEMENT_ROLES]).toEqual([...STATEMENT_ROLES]);
  });

  it('LedgerAccount has the nullable column and the two new models sit between the M10 markers', () => {
    expect(schema).toMatch(/statementRole\s+AccountStatementRole\?\s+@map\("statement_role"\)/);
    const block = /\/\/ ===== M10 models BEGIN =====([\s\S]*?)\/\/ ===== M10 models END =====/.exec(schema);
    expect(block, 'the M10 block').not.toBeNull();
    expect(block![1]).toContain('model StatementSnapshot {');
    expect(block![1]).toContain('model StatementFinal {');
    expect(block![1]).toContain('@@map("statement_snapshots")');
    expect(block![1]).toContain('@@map("statement_finals")');
  });
});

describe('the database check "role fits the group" is the table of roleAllowedForGroup', () => {
  const found = new Map<string, string[]>();
  for (const m of sql.matchAll(/"account_group" = '(\w+)' AND "statement_role" IN \(([^)]*)\)/g)) found.set(m[1]!, quoted(m[2]!));

  it('has one line for each of the five groups, and no other', () => {
    expect([...found.keys()].sort()).toEqual([...GROUPS].sort());
  });

  for (const group of GROUPS) {
    it(`${group}: the same roles, in the same order`, () => {
      expect(found.get(group)).toEqual([...rolesForGroup(group)]);
    });
  }

  it('every role is allowed in at least one group, and fx in two', () => {
    for (const role of STATEMENT_ROLES) expect(GROUPS.some((g) => found.get(g)!.includes(role)), role).toBe(true);
    expect(GROUPS.filter((g) => found.get(g)!.includes('fx'))).toEqual(['income', 'expense']);
  });

  it('is added as the named constraint, with the empty role allowed', () => {
    expect(sql).toMatch(/ADD CONSTRAINT "ledger_accounts_role_group" CHECK \(\s*"statement_role" IS NULL/);
  });

  it('the bank check forces cash and the OCI check allows equity only', () => {
    expect(sql).toContain(`ADD CONSTRAINT "ledger_accounts_bank_is_cash" CHECK (NOT "is_bank" OR COALESCE("statement_role" = 'cash', false))`);
    expect(sql).toContain(`ADD CONSTRAINT "ledger_accounts_oci_is_equity" CHECK (NOT "is_oci" OR "account_group" = 'equity')`);
  });
});

describe('the backfill block follows the order of the migration and uses only valid roles', () => {
  const block = /-- BEGIN role_backfill([\s\S]*?)-- END role_backfill/.exec(sql);

  it('has a role_backfill block and an oci_clear block, both before the first CHECK is added', () => {
    expect(block, 'role_backfill block').not.toBeNull();
    expect(sql).toMatch(/-- BEGIN oci_clear[\s\S]*-- END oci_clear/);
    const firstCheck = sql.indexOf('ADD CONSTRAINT "ledger_accounts_role_group"');
    expect(sql.indexOf('-- END oci_clear')).toBeLessThan(firstCheck);
    expect(sql.indexOf('-- END role_backfill')).toBeLessThan(firstCheck);
    expect(sql.indexOf('CREATE TRIGGER "ledger_accounts_role_locked"')).toBeGreaterThan(sql.indexOf('-- END role_backfill'));
  });

  it('runs the queued deferred checks (SET CONSTRAINTS ALL IMMEDIATE) after the updates and before the first ALTER TABLE, or PostgreSQL refuses to alter a table with queued trigger events', () => {
    const immediate = sql.indexOf('\nSET CONSTRAINTS ALL IMMEDIATE;');
    expect(immediate).toBeGreaterThan(sql.indexOf('-- END role_backfill'));
    expect(immediate).toBeLessThan(sql.indexOf('ADD CONSTRAINT "ledger_accounts_role_group"'));
  });

  it('every role it can write is one of the 24, and fits the group of its branch', () => {
    const written = [...block![1]!.matchAll(/WHEN ([^\n]*?) THEN '([a-z_]+)'/g)];
    expect(written.length).toBeGreaterThan(10);
    for (const [, condition, role] of written) {
      expect((STATEMENT_ROLES as readonly string[]).includes(role!), role).toBe(true);
      const groups = /"account_group" = '(\w+)'/.exec(condition!)?.[1] ? [/"account_group" = '(\w+)'/.exec(condition!)![1]!] : quoted(/"account_group" IN \(([^)]*)\)/.exec(condition!)?.[1] ?? '');
      expect(groups.length, condition).toBeGreaterThan(0);
      for (const group of groups) expect(roleAllowedForGroup(role as (typeof STATEMENT_ROLES)[number], group as AccountGroup), `${role} in ${group}`).toBe(true);
    }
  });

  it('only fills accounts whose role is still empty', () => {
    expect(block![1]).toContain('WHERE "statement_role" IS NULL');
  });
});

describe('the seed gives the development chart the roles of defaultStatementRole', () => {
  it('has the 17 accounts of the design, each with a role', () => {
    expect(DEV_CHART).toHaveLength(17);
    for (const a of DEV_CHART) expect(a.statementRole, a.code).toBeTruthy();
  });

  for (const a of DEV_CHART) {
    it(`${a.code} ${a.name}: ${a.statementRole}`, () => {
      const fromRules = defaultStatementRole({ code: a.code, group: a.group, isBank: a.isBank ?? false, isOci: false, systemRole: a.systemRole ?? null, requiresOwnerApproval: a.requiresOwnerApproval ?? false });
      expect(a.statementRole).toBe(fromRules);
      expect(roleAllowedForGroup(a.statementRole, a.group)).toBe(true);
      if (a.isBank) expect(a.statementRole).toBe('cash'); // the database forces cash on a bank account
    });
  }
});

describe('the two new tables, the triggers and the partial index', () => {
  it('both tables are insert-only (row trigger and truncate trigger on prevent_modification)', () => {
    for (const table of ['statement_snapshots', 'statement_finals']) {
      expect(sql).toContain(`CREATE TRIGGER "${table}_insert_only" BEFORE UPDATE OR DELETE ON "${table}"`);
      expect(sql).toContain(`CREATE TRIGGER "${table}_no_truncate" BEFORE TRUNCATE ON "${table}"`);
    }
    expect(sql.match(/EXECUTE FUNCTION "prevent_modification"\(\)/g)).toHaveLength(4);
  });

  it('the insert triggers raise the markers the API maps (db-rules.ts)', () => {
    expect(sql).toContain('(period_not_closed)');
    expect(sql).toContain('(checks_failed)');
    expect(sql).toContain('(mapping_locked)');
  });

  it('the mapping lock watches the role, the OCI flag and the bank flag', () => {
    expect(sql).toMatch(/CREATE TRIGGER "ledger_accounts_role_locked" BEFORE UPDATE OF "statement_role", "is_oci", "is_bank" ON "ledger_accounts"/);
  });

  it('creates the partial index journal_entries_posted_date, and no other migration does', () => {
    expect(sql).toContain(`CREATE INDEX "journal_entries_posted_date" ON "journal_entries" ("entry_date") WHERE "status" = 'posted'`);
    const holders = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .filter((d) => /CREATE\s+(UNIQUE\s+)?INDEX\s+"?journal_entries_posted_date"?/i.test(readFileSync(join(MIGRATIONS_DIR, d.name, 'migration.sql'), 'utf8')))
      .map((d) => d.name);
    expect(holders).toEqual([MIGRATION]);
  });
});
