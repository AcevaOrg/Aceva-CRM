import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapProduction, BootstrapRefused, CHART_NOTE, databaseHost, databaseLogin, parseBootstrapArgs, type BootstrapOptions, type BootstrapResult } from '../prisma/bootstrap-production';
import { DEV_CHART } from '../prisma/seed-cycle3';
import { DEPARTMENTS, DUTIES, LEVELS, PERMISSIONS, ROLES } from '../prisma/seed-data';
import type { RequestInfo } from '../src/access/decorators';
import { MasterDataService } from '../src/finance/master-data.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { utcPoolConfig } from '../src/prisma/connection';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { assertConnectedTo, assertDisposableTestDatabase } from './helpers/db-guard';
import { testDatabaseUrl } from './helpers/env';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Setting up a production database:
 *  - the bootstrap on an empty, migrated database: reference data and exactly the first Owner and the first Director, who
 *    sign in with a temporary password that has to be changed; it refuses a wrong confirmation and a second run;
 *  - the first save of the finance settings (no row exists yet);
 *  - giving the system account roles to ledger accounts, and moving them without splitting what the books hold.
 */
const API = '/api/v1';
const OWNER_PASSWORD = 'Owner-Chosen-Passw0rd-1';
const DIRECTOR_PASSWORD = 'Director-Chosen-Passw0rd-1';

let t: TestApp | undefined;
let prisma: PrismaClient;
let database = '';

/** The test database with every migration applied and NO seed data. The same guard as every other test reset. */
async function emptyMigratedDatabase(): Promise<string> {
  const url = testDatabaseUrl();
  const name = assertDisposableTestDatabase(url);
  const client = new Client(utcPoolConfig(url));
  await client.connect();
  try {
    await assertConnectedTo(client, name);
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
  execSync('npx prisma migrate deploy', { cwd: resolve(__dirname, '..'), stdio: 'pipe', env: { ...process.env, DATABASE_URL: url, SHADOW_DATABASE_URL: '' } });
  return name;
}

const options = (over: Partial<BootstrapOptions> = {}): BootstrapOptions => ({
  confirmDatabase: database,
  owner: { name: 'First Owner', email: 'first.owner@acevatech.com', office: 'Head Office', officeCity: 'Dadu' },
  director: { name: 'First Director', email: 'first.director@acevatech.com', office: 'Head Office', officeCity: 'Dadu' },
  ...over,
});

const counts = async () => ({
  employees: await prisma.employee.count(),
  credentials: await prisma.credential.count(),
  levels: await prisma.level.count(),
  roles: await prisma.role.count(),
  departments: await prisma.department.count(),
  offices: await prisma.office.count(),
  accounts: await prisma.ledgerAccount.count(),
  audit: await prisma.auditLog.count(),
});

beforeAll(async () => {
  database = await emptyMigratedDatabase();
  prisma = createTestPrisma();
}, 180000);

afterAll(async () => {
  t?.clock.reset();
  await t?.close();
  await prisma.$disconnect();
  await resetTestDatabase(); // the next test file expects the seeded database
}, 180000);

describe('the bootstrap arguments', () => {
  it('uses one office for both people unless the Director has another', () => {
    const shared = parseBootstrapArgs(['--office', 'Head Office', '--office-city', 'Dadu']);
    expect(shared.director).toMatchObject({ office: 'Head Office', officeCity: 'Dadu' });
    expect(shared.confirmDatabase).toBeUndefined();
    expect(shared.withChartOfAccounts).toBe(false);
    const other = parseBootstrapArgs(['--office', 'Head Office', '--office-city', 'Dadu', '--director-office', 'Second Office', '--with-chart-of-accounts']);
    expect(other.director.office).toBe('Second Office');
    expect(other.director.officeCity).toBeUndefined();
    expect(other.withChartOfAccounts).toBe(true);
    expect(() => parseBootstrapArgs(['--password', 'x'])).toThrow();
  });

  it('shows the host and the login of a connection, never the password', () => {
    const url = 'postgresql://some_login.project:secret-word@db.example.test:5432/postgres?sslmode=require';
    expect(databaseHost(url)).toBe('db.example.test:5432');
    expect(databaseLogin(url)).toBe('some_login.project');
  });
});

/** The successful run of the first block: the second block signs in with its temporary passwords. */
let created: BootstrapResult;

describe('the production bootstrap on an empty migrated database', () => {
  it('writes nothing for a wrong database name, a bad email or one email for both', async () => {
    const before = await counts();
    expect(before).toMatchObject({ employees: 0, roles: 0, levels: 0 });
    await expect(bootstrapProduction(prisma, options({ confirmDatabase: 'some_other_database' }))).rejects.toThrow(BootstrapRefused);
    await expect(bootstrapProduction(prisma, options({ owner: { name: 'First Owner', email: 'owner@example.test', office: 'Head Office' } }))).rejects.toThrow(/acevatech\.com/);
    await expect(bootstrapProduction(prisma, options({ director: { name: 'First Director', email: 'first.owner@acevatech.com', office: 'Head Office' } }))).rejects.toThrow(/different/);
    expect(await counts()).toEqual(before);
  });

  it('creates exactly the first Owner and the first Director, with temporary passwords that must be changed', async () => {
    created = await bootstrapProduction(prisma, options());
    expect(created.database).toBe(database);
    expect(created.chartAccounts).toBe(0);
    // A new database: the Emp-ID sequence has not been used.
    expect(created.logins.map((l) => [l.role, l.empId])).toEqual([['owner', 'ACV-0001'], ['director', 'ACV-0002']]);
    expect(new Set(created.logins.map((l) => l.temporaryPassword)).size).toBe(2);

    const people = await prisma.employee.findMany({ orderBy: { empId: 'asc' }, include: { level: true, role: true, reportsTo: true, department: true, office: true, credential: true, duties: { include: { duty: true } } } });
    expect(people.map((p) => [p.empId, p.officialEmail, p.level.number, p.role.key, p.reportsTo?.empId ?? null, p.department.code, p.office.code])).toEqual([
      ['ACV-0001', 'first.owner@acevatech.com', 1, 'owner', null, 'dep-mgmt', 'off-head-office'],
      ['ACV-0002', 'first.director@acevatech.com', 2, 'director', 'ACV-0001', 'dep-mgmt', 'off-head-office'],
    ]);
    expect(people[1].duties.map((d) => d.duty.key).sort()).toEqual(['hr', 'sales_manager']);
    for (const [i, p] of people.entries()) {
      expect(p.credential?.mustChangePassword).toBe(true);
      expect(p.credential?.passwordHash.startsWith('$argon2id$')).toBe(true);
      expect(p.credential?.passwordHash).not.toContain(created.logins[i].temporaryPassword);
    }
    expect(await prisma.passwordHistory.count()).toBe(2);
    expect(await prisma.employmentHistory.count({ where: { eventType: 'joined' } })).toBe(2);
    const closure = await prisma.reportingClosure.findMany({ include: { ancestor: true, descendant: true } });
    expect(closure.map((c) => `${c.ancestor.empId}>${c.descendant.empId}:${c.depth}`).sort()).toEqual(['ACV-0001>ACV-0001:0', 'ACV-0001>ACV-0002:1', 'ACV-0002>ACV-0002:0']);
  });

  it('loads the access catalogue and the departments, and nothing that is a demo or a company decision', async () => {
    expect(await prisma.level.count()).toBe(LEVELS.length);
    const permissions = new Set((await prisma.permission.findMany()).map((p) => p.key));
    expect(PERMISSIONS.filter((p) => !permissions.has(p.key))).toEqual([]);
    expect(await prisma.role.count()).toBe(ROLES.length);
    for (const role of ROLES) {
      const rows = await prisma.rolePermission.findMany({ where: { role: { key: role.key } }, select: { permission: { select: { key: true } } } });
      expect(rows.map((r) => r.permission.key).sort(), role.key).toEqual([...new Set(role.permissions)].sort());
    }
    for (const duty of DUTIES) {
      const rows = await prisma.dutyPermission.findMany({ where: { duty: { key: duty.key } }, select: { permission: { select: { key: true } } } });
      expect(rows.map((r) => r.permission.key).sort(), duty.key).toEqual([...new Set(duty.permissions)].sort());
    }
    expect((await prisma.department.findMany()).map((d) => d.code).sort()).toEqual(DEPARTMENTS.map((d) => d.code).sort());
    expect(await prisma.department.count({ where: { headEmployeeId: { not: null } } })).toBe(0);
    expect(await prisma.office.findMany({ select: { code: true, name: true, city: true } })).toEqual([{ code: 'off-head-office', name: 'Head Office', city: 'Dadu' }]);
    expect(await prisma.ledgerAccount.count()).toBe(0);
    expect(await prisma.financeSetting.count()).toBe(0);
    expect(await prisma.leaveType.count()).toBe(0);
    expect(await prisma.workSchedule.count()).toBe(0);
    expect(await prisma.holiday.count()).toBe(0);
    expect(await prisma.project.count()).toBe(0);
    expect(await prisma.taxSlabSet.count()).toBe(0);
    // Inserted by the migrations, needed by tasks.
    expect(await prisma.taskSizeSetting.count()).toBeGreaterThan(0);
  });

  it('writes the audit entries, without any password', async () => {
    expect(await prisma.auditLog.count({ where: { action: 'employee.created', actorId: null } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: 'duty.assigned', targetId: 'ACV-0002' } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: 'system.bootstrap.completed', targetId: database } })).toBe(1);
    const log = JSON.stringify(await prisma.auditLog.findMany());
    for (const login of created.logins) expect(log).not.toContain(login.temporaryPassword);
    expect(log).not.toContain('$argon2id$');
  });

  it('refuses to run again once an employee exists, and changes nothing', async () => {
    const before = await counts();
    await expect(bootstrapProduction(prisma, options())).rejects.toThrow(/already has 2 employee/);
    expect(await counts()).toEqual(before);
  });
});

describe('after the bootstrap: first sign-in, finance settings and account roles', () => {
  let owner: SignedIn;
  let director: SignedIn;
  let directorId = '';
  const accounts: Record<string, string> = {};

  const app = () => t!;
  /** "Confirm again" with the chosen password and a code not used before. */
  const stepUp = async (who: SignedIn, password: string) => {
    app().clock.advance(30_000);
    await who.post(`${API}/auth/step-up`).send({ password, code: app().codeFor(who.empId) }).expect(200);
  };
  const assign = (who: SignedIn, role: string, account: string) =>
    who.put(`${API}/settings/finance/account-roles/${role}`).send({ accountId: accounts[account], reason: 'Chart of accounts set-up' });
  const holderOf = async (role: string) => (await prisma.ledgerAccount.findUnique({ where: { systemRole: role }, select: { code: true } }))?.code ?? null;

  /** The temporary password: sign in, be held at the password change, choose a new one, set up two-step login. */
  const firstSignIn = async (empId: string, temporary: string, chosen: string): Promise<SignedIn> => {
    const server = app().app.getHttpServer();
    const login = await app().rawLogin({ empId, password: temporary }).expect(200);
    expect(login.body.status).toBe('password_change_required');
    const headers = { Cookie: (login.headers['set-cookie'] as unknown as string[])[0].split(';')[0], 'X-CSRF-Token': login.body.csrfToken as string };
    expect((await request(server).get(`${API}/org/tree`).set(headers).expect(403)).body.code).toBe('auth_incomplete');
    // Levels 1 and 2 must use two-step login.
    expect((await request(server).post(`${API}/auth/password/change`).set(headers).send({ newPassword: chosen }).expect(200)).body.stage).toBe('2fa_setup_required');
    expect((await app().rawLogin({ empId, password: temporary }).expect(200)).body.status).toBe('invalid');
    return app().signIn(empId, { password: chosen });
  };

  beforeAll(async () => {
    t = await createTestApp();
  }, 180000);

  it('the Director and the Owner sign in with the temporary password and must change it', async () => {
    const [ownerLogin, directorLogin] = created.logins;
    directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: directorLogin.empId }, select: { id: true } })).id;
    director = await firstSignIn(directorLogin.empId, directorLogin.temporaryPassword, DIRECTOR_PASSWORD);
    owner = await firstSignIn(ownerLogin.empId, ownerLogin.temporaryPassword, OWNER_PASSWORD);
    expect((await prisma.credential.findUniqueOrThrow({ where: { employeeId: directorId } })).mustChangePassword).toBe(false);
    expect((await director.get(`${API}/auth/me`).expect(200)).body).toMatchObject({ empId: directorLogin.empId, level: 2, roleKey: 'director', stage: 'ok' });
  }, 60000);

  it('the first save of the finance settings works: Director only, "confirm again", audit "before" empty', async () => {
    await director.get(`${API}/settings/finance`).expect(404);
    const first = { stepUpAbove: '50000', ownerNotifyAbove: '500000', financeYearStartMonth: 7, reason: 'First finance set-up' };
    expect((await director.put(`${API}/settings/finance`).send(first).expect(403)).body.code).toBe('step_up_required');
    expect(await prisma.financeSetting.count()).toBe(0);
    await stepUp(owner, OWNER_PASSWORD);
    await owner.put(`${API}/settings/finance`).send(first).expect(404); // the Owner only views
    await stepUp(director, DIRECTOR_PASSWORD);
    const saved = (await director.put(`${API}/settings/finance`).send(first).expect(200)).body;
    expect(saved).toEqual({ stepUpAbove: '50000.00', ownerNotifyAbove: '500000.00', financeYearStartMonth: 7 });
    const created = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.settings.changed', reason: first.reason } });
    expect(created.details).toMatchObject({ before: null, after: saved });

    await director.put(`${API}/settings/finance`).send({ ...first, stepUpAbove: '70000', reason: 'Second finance change' }).expect(200);
    const changed = await prisma.auditLog.findFirstOrThrow({ where: { action: 'finance.settings.changed', reason: 'Second finance change' } });
    expect(changed.details).toMatchObject({ before: { stepUpAbove: '50000.00' }, after: { stepUpAbove: '70000.00' } });
    expect(await prisma.financeSetting.count()).toBe(1);
  });

  it('assigning a role needs the Director and "confirm again"; every role is listed', async () => {
    const make = async (code: string, group: 'asset' | 'liability' | 'income' | 'expense', extra: { isBank?: boolean; currency?: 'PKR' | 'USD'; parent?: string; archivedAt?: Date } = {}) => {
      const a = await prisma.ledgerAccount.create({
        // a bank account is cash in the statements (Module 10 database rule; the account service gives it the same role)
        data: { code, name: `Account ${code}`, group, isBank: extra.isBank ?? false, statementRole: extra.isBank ? 'cash' : null, currency: extra.currency ?? 'PKR', parentId: extra.parent ? accounts[extra.parent] : null, archivedAt: extra.archivedAt ?? null },
      });
      accounts[code] = a.id;
    };
    await make('1100', 'asset', { isBank: true });
    await make('1200', 'asset');
    await make('1201', 'asset');
    await make('1210', 'asset', { currency: 'USD' });
    await make('1250', 'asset');
    await make('1251', 'asset', { parent: '1250' });
    await make('1290', 'asset', { archivedAt: new Date() });
    await make('2100', 'liability');
    await make('4900', 'income');
    await make('5100', 'expense');
    await make('5101', 'expense');

    const empty = (await director.get(`${API}/settings/finance/account-roles`).expect(200)).body as Array<{ role: string; account: unknown }>;
    expect(empty).toHaveLength(8);
    expect(empty.every((r) => r.account === null)).toBe(true);

    app().clock.advance(6 * 60_000); // past the last "confirm again"
    expect((await assign(director, 'accounts_receivable', '1200').expect(403)).body.code).toBe('step_up_required');
    await stepUp(owner, OWNER_PASSWORD);
    await assign(owner, 'accounts_receivable', '1200').expect(404);
    expect(await holderOf('accounts_receivable')).toBeNull();
  });

  it('refuses an account of the wrong group or shape, an unknown role and a missing reason', async () => {
    await stepUp(director, DIRECTOR_PASSWORD);
    for (const code of ['2100', '1100', '1210', '1250', '1290']) {
      expect([(await assign(director, 'accounts_receivable', code).expect(400)).body.code, code]).toEqual(['invalid_account_for_role', code]);
    }
    await assign(director, 'petty_cash', '1200').expect(400);
    await director.put(`${API}/settings/finance/account-roles/accounts_receivable`).send({ accountId: accounts['1200'] }).expect(400);
    await director.put(`${API}/settings/finance/account-roles/accounts_receivable`).send({ accountId: '00000000-0000-4000-8000-000000000000', reason: 'No such account' }).expect(404);
    expect(await prisma.ledgerAccount.count({ where: { systemRole: { not: null } } })).toBe(0);
  });

  it('one account per role and one role per account; an unused role account can be changed; each change is audited', async () => {
    await stepUp(director, DIRECTOR_PASSWORD);
    const after = (await assign(director, 'accounts_receivable', '1200').expect(200)).body as Array<{ role: string; account: { code: string } | null }>;
    expect(after.find((r) => r.role === 'accounts_receivable')?.account?.code).toBe('1200');
    expect((await assign(director, 'accounts_receivable', '1200').expect(409)).body.code).toBe('role_unchanged');
    expect((await assign(director, 'employee_advances', '1200').expect(409)).body.code).toBe('account_has_role');
    await assign(director, 'accounts_receivable', '1201').expect(200);
    expect(await holderOf('accounts_receivable')).toBe('1201');
    expect((await prisma.ledgerAccount.findUniqueOrThrow({ where: { code: '1200' } })).systemRole).toBeNull();
    const rows = await prisma.auditLog.findMany({ where: { action: 'finance.account_role.assigned' }, orderBy: { occurredAt: 'asc' } });
    expect(rows.map((r) => r.details)).toMatchObject([
      { role: 'accounts_receivable', before: { account: null }, after: { account: '1200' } },
      { role: 'accounts_receivable', before: { account: '1200' }, after: { account: '1201' } },
    ]);
    expect(rows.every((r) => r.actorId === directorId && r.reason === 'Chart of accounts set-up')).toBe(true);
    await assign(director, 'accounts_payable', '2100').expect(200);
    await assign(director, 'fx_gain_loss', '4900').expect(200);
    await assign(director, 'salary_expense', '5100').expect(200);
  });

  it('never splits the books: a balance account that was used keeps its role; an expense account only waits for open entries', async () => {
    const entry = await prisma.journalEntry.create({
      data: {
        entryDate: new Date('2026-10-01'),
        description: 'Role test entry',
        totalBase: '1000',
        makerId: directorId,
        lines: {
          create: [
            { lineNo: 1, accountId: accounts['5100'], debit: '1000', baseDebit: '1000' },
            { lineNo: 2, accountId: accounts['1201'], credit: '1000', baseCredit: '1000' },
          ],
        },
      },
    });
    await stepUp(director, DIRECTOR_PASSWORD);
    expect((await assign(director, 'accounts_receivable', '1200').expect(409)).body.code).toBe('role_account_in_use');
    expect((await assign(director, 'salary_expense', '5101').expect(409)).body.code).toBe('account_in_use');

    // The database only posts an entry that was submitted first, and the approver can never be its maker.
    const approver = await prisma.employee.findUniqueOrThrow({ where: { empId: owner.empId }, select: { id: true } });
    await prisma.journalEntry.update({ where: { id: entry.id }, data: { status: 'pending_approval', submittedAt: new Date() } });
    await prisma.journalEntry.update({ where: { id: entry.id }, data: { status: 'posted', approvedBy: approver.id, postedAt: new Date() } });
    expect((await assign(director, 'accounts_receivable', '1200').expect(409)).body.code).toBe('role_account_in_use');
    await assign(director, 'salary_expense', '5101').expect(200);
    expect(await holderOf('accounts_receivable')).toBe('1201');
    expect(await holderOf('salary_expense')).toBe('5101');
    // The posted line stays where it was posted.
    expect(await prisma.journalLine.count({ where: { entryId: entry.id, accountId: accounts['5100'] } })).toBe(1);
  });

  it('an account that automatic postings use cannot become a group header', async () => {
    const actor = { id: directorId, empId: director.empId, fullName: 'First Director', levelNumber: 2, roleKey: 'director' };
    const client: RequestInfo = { ip: null, userAgent: null };
    await expect(
      app().app.get(MasterDataService).createAccount(actor, { code: '5102', name: 'Sub-account (test)', group: 'expense', currency: 'PKR', parentId: accounts['5101'] }, client),
    ).rejects.toMatchObject({ response: { code: 'system_account' } });
  });
});

describe('the bootstrap with the chart of accounts', () => {
  beforeAll(async () => {
    await t?.close();
    t = undefined;
    await prisma.$disconnect();
    database = await emptyMigratedDatabase();
    prisma = createTestPrisma();
  }, 180000);

  it('adds the starting chart only when asked: marked for the accountant, every role once, no bank account', async () => {
    const result = await bootstrapProduction(prisma, options({ withChartOfAccounts: true }));
    const expected = DEV_CHART.filter((a) => !a.isBank);
    expect(result.chartAccounts).toBe(expected.length);
    const rows = await prisma.ledgerAccount.findMany();
    expect(rows).toHaveLength(expected.length);
    expect(rows.every((a) => a.name.endsWith(CHART_NOTE) && !a.isBank && !a.name.includes('development'))).toBe(true);
    expect(rows.map((a) => a.systemRole).filter(Boolean).sort()).toEqual(
      ['accounts_payable', 'accounts_receivable', 'employee_advances', 'fx_gain_loss', 'payroll_deductions', 'salary_expense', 'salary_payable', 'tax_payable'],
    );
    expect(rows.filter((a) => a.group === 'equity').every((a) => a.requiresOwnerApproval)).toBe(true);
    // Module 10: a chart loaded after the migrations carries its statement roles, so no account starts as "not mapped yet"
    expect(rows.map((a) => `${a.code} ${a.statementRole}`).sort()).toEqual(expected.map((a) => `${a.code} ${a.statementRole}`).sort());
    expect(await prisma.auditLog.count({ where: { action: 'finance.account.created' } })).toBe(expected.length);
    expect(await prisma.financeSetting.count()).toBe(0);
  });
});
