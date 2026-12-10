import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/** The Accounts screen: the Director creates the accounts, the CEO / Founder / Owner sees them. */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const SALES1 = 'ACV-0009';
const FINANCE = 'ACV-0010';

let t: TestApp;
let prisma: PrismaClient;

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
});
afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

let counter = 0;
const newHire = () => {
  counter++;
  return {
    name: `Fresh Account ${counter}`,
    designation: 'Software Developer',
    departmentId: 'dep-eng',
    officeId: 'off-khi',
    officialEmail: `fresh.account${counter}@acevatech.com`,
    level: 5,
    reportsToEmpId: CTO,
    joiningDate: '2026-11-01',
    type: 'full_time',
  };
};
/** The one-time token in the welcome email's "set your password" link. */
const linkTokenFrom = (mail: string) => decodeURIComponent(mail.match(/reset-password\?token=([\w%.-]+)&welcome=1/)![1]);
type Account = { empId: string; status: string; mustChangePassword: boolean; twoFactor: string; lastSignInAt: string | null; lockedAt: string | null; createdBy: string | null; employment: string; level: number };
const accountsOf = async (who: string): Promise<Account[]> => (await t.as(who).get('/api/v1/login-accounts').expect(200)).body;

describe('who sees the accounts', () => {
  it('the CEO / Founder / Owner and the Director see every account', async () => {
    for (const who of [OWNER, DIRECTOR]) {
      const accounts = await accountsOf(who);
      const ids = accounts.map((a) => a.empId);
      expect(ids).toEqual(expect.arrayContaining([OWNER, DIRECTOR, CTO, DEV1, SALES1, FINANCE]));
      expect(ids).toEqual([...ids].sort()); // in Emp-ID order
      // signInAll signed everyone in once, so every demo account is in use
      expect(accounts.find((a) => a.empId === DEV1)).toMatchObject({ status: 'active', employment: 'active', level: 5, lockedAt: null });
      expect(accounts.find((a) => a.empId === DEV1)!.lastSignInAt).not.toBeNull();
    }
  });

  it('the HR duty (which already sees personal details) sees them; the CTO, developers, sales and finance do not', async () => {
    await t.as(t.fixtures.HR).get('/api/v1/login-accounts').expect(200);
    for (const who of [CTO, DEV1, SALES1, FINANCE]) await t.as(who).get('/api/v1/login-accounts').expect(403);
    await t.anonymous().get('/api/v1/login-accounts').expect(401);
  });

  it('only the Director creates accounts: the CEO / Founder / Owner sees them but creates none', async () => {
    await t.as(OWNER).post('/api/v1/employees').send(newHire()).expect(403);
    await t.as(DIRECTOR).post('/api/v1/employees').send(newHire()).expect(201);
  });
});

describe('the finance chart of accounts keeps its own route', () => {
  it('GET /accounts is still the M9 chart of accounts (a finance route), not the login accounts', async () => {
    // Regression: the login accounts once used the same path and shadowed the finance route.
    const chart = await t.as(FINANCE).get('/api/v1/accounts').expect(200);
    expect(Array.isArray(chart.body)).toBe(true);
    expect(chart.body.length).toBeGreaterThan(0);
    expect(chart.body[0]).toHaveProperty('code');
    expect(chart.body[0]).toHaveProperty('group');
    expect(chart.body[0]).not.toHaveProperty('mustChangePassword');
    // people who may not see finance still get the finance answer (404), never a login-accounts answer
    await t.as(DEV1).get('/api/v1/accounts').expect(404);
    await t.as(CTO).get('/api/v1/accounts').expect(404);
  });
});

describe('a fresh account', () => {
  it('shows as new, who created it, and that the person has not chosen a password yet', async () => {
    const body = newHire();
    const created = await t.as(DIRECTOR).post('/api/v1/employees').send(body).expect(201);
    expect(created.body.status).toBe('created');
    const empId: string = created.body.empId;

    const account = (await accountsOf(OWNER)).find((a) => a.empId === empId)!;
    expect(account).toMatchObject({ status: 'new', mustChangePassword: true, twoFactor: 'off', lastSignInAt: null, lockedAt: null, createdBy: DIRECTOR, employment: 'active', level: 5 });
    // the Director sees the same
    expect((await accountsOf(DIRECTOR)).find((a) => a.empId === empId)).toMatchObject({ status: 'new', createdBy: DIRECTOR });
  });

  it('becomes active after the first sign-in', async () => {
    const body = newHire();
    const empId: string = (await t.as(DIRECTOR).post('/api/v1/employees').send(body).expect(201)).body.empId;
    const token = linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text);
    await t.anonymous().post('/api/v1/auth/password/reset').send({ token, newPassword: 'My-Own-Password-2026' }).expect(200);
    expect((await accountsOf(OWNER)).find((a) => a.empId === empId)).toMatchObject({ status: 'new', mustChangePassword: false }); // not signed in yet
    expect((await t.rawLogin({ empId, password: 'My-Own-Password-2026' }).expect(200)).body.status).toBe('ok');
    expect((await accountsOf(OWNER)).find((a) => a.empId === empId)).toMatchObject({ status: 'active', mustChangePassword: false });
  });

  it('never shows a password, a hash or the link in the welcome email', async () => {
    const body = newHire();
    await t.as(DIRECTOR).post('/api/v1/employees').send(body).expect(201);
    const token = linkTokenFrom(t.mailer.lastTo(body.officialEmail)!.text);
    const res = await t.as(OWNER).get('/api/v1/login-accounts').expect(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(token);
    expect(text).not.toMatch(/argon2|passwordHash|password_hash/i);
    for (const account of res.body) expect(Object.keys(account).sort()).toEqual(
      ['createdAt', 'createdBy', 'departmentId', 'designation', 'empId', 'employment', 'lastSignInAt', 'level', 'lockedAt', 'mustChangePassword', 'name', 'officialEmail', 'roleKey', 'status', 'twoFactor'],
    );
  });
});

describe('locked and closed accounts', () => {
  it('a locked account shows as locked with the time; a closed login as disabled', async () => {
    const lockedAt = new Date('2026-11-20T08:00:00Z');
    await prisma.credential.update({ where: { employeeId: (await prisma.employee.findUniqueOrThrow({ where: { empId: SALES1 }, select: { id: true } })).id }, data: { lockedAt } });
    const locked = (await accountsOf(OWNER)).find((a) => a.empId === SALES1)!;
    expect(locked).toMatchObject({ status: 'locked', lockedAt: lockedAt.toISOString() });
    await prisma.credential.update({ where: { employeeId: (await prisma.employee.findUniqueOrThrow({ where: { empId: SALES1 }, select: { id: true } })).id }, data: { lockedAt: null } });

    const body = newHire();
    const empId: string = (await t.as(DIRECTOR).post('/api/v1/employees').send(body).expect(201)).body.empId;
    const id = (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })).id;
    await prisma.credential.update({ where: { employeeId: id }, data: { lockedAt, loginDisabledAt: lockedAt } });
    expect((await accountsOf(DIRECTOR)).find((a) => a.empId === empId)).toMatchObject({ status: 'disabled' }); // a closed login beats a lock
    expect((await accountsOf(DIRECTOR)).find((a) => a.empId === SALES1)).toMatchObject({ status: 'active', lockedAt: null });
  });

  it('a reset authenticator is shown, and a person who left is still listed', async () => {
    const id = (await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE }, select: { id: true } })).id;
    await prisma.credential.update({ where: { employeeId: id }, data: { mustEnrollTwoFactor: true } });
    expect((await accountsOf(OWNER)).find((a) => a.empId === FINANCE)).toMatchObject({ twoFactor: 'reset_required' });
    await prisma.credential.update({ where: { employeeId: id }, data: { mustEnrollTwoFactor: false } });

    const body = newHire();
    const empId: string = (await t.as(DIRECTOR).post('/api/v1/employees').send(body).expect(201)).body.empId;
    await prisma.employee.update({ where: { empId }, data: { status: 'left', lastWorkingDay: new Date('2026-11-19T00:00:00Z') } });
    expect((await accountsOf(OWNER)).find((a) => a.empId === empId)).toMatchObject({ employment: 'left' });
  });
});
