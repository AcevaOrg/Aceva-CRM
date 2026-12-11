import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../src/access/access.types';
import { ApprovalsService } from '../src/approvals/approvals.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { StandInsService } from '../src/stand-ins/stand-ins.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

// AC3: stand-ins and approval routing use the company day (2:00 AM to 2:00 AM Pakistan time), never the UTC date.
// Uses the fake clock and calls the services directly so a session expiring at 2 AM cannot interfere.

const DIRECTOR = 'ACV-0003'; // Level 2, may approve
const CTO = 'ACV-0004'; // Level 3, the manager who goes away
const DEV4 = 'ACV-0011'; // reports to the CTO

let t: TestApp;
let prisma: PrismaClient;
let standIns: StandInsService;
let approvals: ApprovalsService;
let cto: Actor;

const at = (iso: string) => t.clock.set(new Date(iso));
const client = { ip: null, userAgent: null };
const create = (endsOn: string) =>
  standIns.create(cto, { standInEmpId: DIRECTOR, startsOn: '2026-12-08', endsOn, reason: 'Company day test' }, client);

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  standIns = t.app.get(StandInsService);
  approvals = t.app.get(ApprovalsService);
  const e = await prisma.employee.findUniqueOrThrow({ where: { empId: CTO }, select: { id: true, fullName: true, level: { select: { number: true } } } });
  cto = { id: e.id, empId: CTO, fullName: e.fullName, levelNumber: e.level.number, roleKey: 'cto' };
});
afterEach(async () => {
  await prisma.standIn.deleteMany({ where: { managerId: cto.id } });
  t.clock.reset();
});
afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('AC3: creating a stand-in uses the company day', () => {
  it('accepts an end date of the 10th at 01:00 PKT on the 11th (still company day the 10th)', async () => {
    at('2026-12-11T01:00:00+05:00');
    await expect(create('2026-12-10')).resolves.toMatchObject({ endsOn: '2026-12-10', manager: CTO });
  });

  it('refuses it at exactly 02:00 PKT on the 11th', async () => {
    at('2026-12-11T02:00:00+05:00');
    await expect(create('2026-12-10')).rejects.toThrow('The away period has already ended');
  });

  it('refuses it at 03:00 PKT on the 11th (the old UTC-date code accepted it until 5 AM)', async () => {
    at('2026-12-11T03:00:00+05:00');
    await expect(create('2026-12-10')).rejects.toThrow('The away period has already ended');
  });

  it('accepts an end date equal to the current company day, and refuses the day before 01:59', async () => {
    at('2026-12-11T03:00:00+05:00');
    await expect(create('2026-12-11')).resolves.toMatchObject({ endsOn: '2026-12-11' });
  });

  it('1:59 PKT is still the 10th: ending on the 9th is refused, the 10th accepted', async () => {
    at('2026-12-11T01:59:00+05:00');
    await expect(create('2026-12-09')).rejects.toThrow('The away period has already ended');
    await expect(create('2026-12-10')).resolves.toMatchObject({ endsOn: '2026-12-10' });
  });
});

describe('AC3: approval routing uses the company day', () => {
  it('a period ending on the 10th still routes to the stand-in at 01:00 PKT on the 11th, not at 02:30', async () => {
    at('2026-12-10T12:00:00+05:00');
    await create('2026-12-10');

    at('2026-12-11T01:00:00+05:00');
    expect(await approvals.route(DEV4)).toMatchObject({ approver: DIRECTOR, seat: CTO, via: 'stand_in' });

    at('2026-12-11T02:30:00+05:00');
    expect(await approvals.route(DEV4)).toMatchObject({ approver: CTO, via: 'manager' });
  });

  it('an explicit date still wins over the clock', async () => {
    at('2026-12-10T12:00:00+05:00');
    await create('2026-12-10');
    at('2026-12-11T02:30:00+05:00');
    expect((await approvals.route(DEV4, '2026-12-10')).approver).toBe(DIRECTOR);
  });

  it('a period starting on the 11th does not cover 01:00 PKT on the 11th (still the 10th)', async () => {
    at('2026-12-10T12:00:00+05:00');
    await standIns.create(cto, { standInEmpId: DIRECTOR, startsOn: '2026-12-11', endsOn: '2026-12-12' }, client);
    at('2026-12-11T01:00:00+05:00');
    expect((await approvals.route(DEV4)).approver).toBe(CTO);
    at('2026-12-11T02:00:00+05:00');
    expect((await approvals.route(DEV4)).approver).toBe(DIRECTOR);
  });
});
