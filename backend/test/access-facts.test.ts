import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAccessFacts, loadActorFacts, loadAuthFacts } from '../src/access/access-facts';
import type { Actor } from '../src/access/access.types';
import { PermissionService, type EffectiveAccess } from '../src/access/permission.service';
import { AuthStateService, type AuthState } from '../src/auth/auth-state.service';
import { twoFactorOn } from '../src/config/env';
import type { PrismaClient } from '../src/generated/prisma/client';
import type { PrismaService } from '../src/prisma/prisma.service';
import { baseEnv } from './helpers/base-env';
import { createEmployee, createFixtureStaff } from './helpers/people';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Speed work (December 2026): the three lookups every request makes about the person (login state, who they are, what they
 * may do) now each read the database with ONE statement (src/access/access-facts.ts) instead of Prisma's nested selects,
 * which took 3, 2 and 5 round trips one after the other. This file keeps the old nested queries (copied below, unchanged)
 * and requires the new code to give exactly the same answer for every person, in the unusual states too.
 */

let prisma: PrismaClient;

/** The old AuthStateService.get, as it was. */
async function legacyAuthState(env: ReturnType<typeof baseEnv>, employeeId: string): Promise<AuthState | null> {
  const e = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: {
      status: true,
      level: { select: { number: true } },
      credential: { select: { mustChangePassword: true, loginDisabledAt: true, lockedAt: true, mustEnrollTwoFactor: true } },
      totpSecret: { select: { confirmedAt: true } },
      duties: { where: { endedAt: null }, select: { duty: { select: { key: true, requiresTwoFactor: true } } } },
    },
  });
  if (!e) return null;
  const dutyNeeds2fa = e.duties.some((d) => d.duty.requiresTwoFactor);
  const codesOn = twoFactorOn(env);
  const enabled = codesOn && !!e.totpSecret?.confirmedAt;
  return {
    canLogIn: !!e.credential && !e.credential.loginDisabledAt && e.status !== 'left',
    locked: !!e.credential?.lockedAt,
    mustChangePassword: e.credential?.mustChangePassword ?? false,
    twoFactorRequired: codesOn && (e.level.number <= 3 || dutyNeeds2fa || !!e.credential?.mustEnrollTwoFactor),
    twoFactorEnabled: enabled,
    hasFinanceDuty: e.duties.some((d) => d.duty.key === 'finance'),
  };
}

/** The old PermissionService.getEffectiveAccess, as it was. */
async function legacyAccess(env: ReturnType<typeof baseEnv>, employeeId: string): Promise<EffectiveAccess> {
  const employee = await prisma.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: {
      level: { select: { number: true } },
      role: { select: { rolePermissions: { select: { permission: { select: { key: true } } } } } },
      duties: {
        where: { endedAt: null },
        select: { duty: { select: { key: true, requiresTwoFactor: true, dutyPermissions: { select: { permission: { select: { key: true } } } } } } },
      },
    },
  });
  const permissions = new Set<string>(employee.role.rolePermissions.map((rp) => rp.permission.key));
  const duties: string[] = [];
  let dutyNeeds2fa = false;
  for (const { duty } of employee.duties) {
    duties.push(duty.key);
    dutyNeeds2fa ||= duty.requiresTwoFactor;
    duty.dutyPermissions.forEach((dp) => permissions.add(dp.permission.key));
  }
  return { permissions, duties: duties.sort(), twoFactorRequired: twoFactorOn(env) && (employee.level.number <= 3 || dutyNeeds2fa) };
}

/** The old AccessGuard.loadActor, as it was. */
async function legacyActor(empId: string): Promise<(Actor & { status: string }) | null> {
  const employee = await prisma.employee.findUnique({
    where: { empId },
    select: { id: true, empId: true, fullName: true, status: true, level: { select: { number: true } }, role: { select: { key: true } } },
  });
  if (!employee) return null;
  return { id: employee.id, empId: employee.empId, fullName: employee.fullName, status: employee.status, levelNumber: employee.level.number, roleKey: employee.role.key };
}

beforeAll(async () => {
  prisma = createTestPrisma();
  await createFixtureStaff(prisma); // an HR officer: a person with a duty and a level 4 role
  const finance = await prisma.duty.findUniqueOrThrow({ where: { key: 'finance' }, select: { id: true } });
  const hr = await prisma.duty.findUniqueOrThrow({ where: { key: 'hr' }, select: { id: true } });
  const person = async (name: string, roleKey = 'employee') => prisma.employee.findUniqueOrThrow({ where: { empId: (await createEmployee(prisma, { name, roleKey })).empId }, select: { id: true } });
  const credential = (employeeId: string, data: Record<string, unknown> = {}) =>
    prisma.credential.create({ data: { employeeId, passwordHash: 'x', mustChangePassword: false, ...data } as never });

  // A person with no login at all (createEmployee gives none).
  await person('Parity No Login');
  // A person whose duty ENDED (its permissions must not count) and one with a running duty that needs two-step login.
  const ended = await person('Parity Ended Duty');
  await credential(ended.id);
  await prisma.employeeDuty.create({ data: { employeeId: ended.id, dutyId: hr.id, reason: 'parity', endedAt: new Date('2026-03-01') } });
  const busy = await person('Parity Finance Duty');
  await credential(busy.id, { mustChangePassword: true });
  await prisma.employeeDuty.create({ data: { employeeId: busy.id, dutyId: finance.id, reason: 'parity' } });
  await prisma.employeeDuty.create({ data: { employeeId: busy.id, dutyId: hr.id, reason: 'parity' } });
  // Locked, login disabled, must enrol two-step login.
  const locked = await person('Parity Locked');
  await credential(locked.id, { lockedAt: new Date() });
  const disabled = await person('Parity Disabled');
  await credential(disabled.id, { loginDisabledAt: new Date() });
  const enrol = await person('Parity Must Enrol');
  await credential(enrol.id, { mustEnrollTwoFactor: true });
  // Authenticator set up and confirmed, and one set up but not confirmed.
  const confirmed = await person('Parity Authenticator');
  await credential(confirmed.id);
  await prisma.totpSecret.create({ data: { employeeId: confirmed.id, secretEncrypted: 'x', confirmedAt: new Date() } });
  const pending = await person('Parity Authenticator Pending');
  await credential(pending.id);
  await prisma.totpSecret.create({ data: { employeeId: pending.id, secretEncrypted: 'x' } });
  // Someone who has left.
  const left = await person('Parity Left');
  await credential(left.id);
  await prisma.employee.update({ where: { id: left.id }, data: { status: 'left', lastWorkingDay: new Date('2026-04-01') } });
}, 120000);

afterAll(async () => {
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('the one-statement lookups give the same answers as the old nested queries', () => {
  for (const twoFactor of ['on', 'off'] as const) {
    it(`for every person, with two-step login ${twoFactor}`, async () => {
      const env = baseEnv({ TWO_FACTOR: twoFactor });
      const permissions = new PermissionService(prisma as unknown as PrismaService, env);
      const state = new AuthStateService(prisma as unknown as PrismaService, env);
      const people = await prisma.employee.findMany({ select: { id: true, empId: true }, orderBy: { empId: 'asc' } });
      expect(people.length).toBeGreaterThanOrEqual(21);
      for (const { id, empId } of people) {
        expect(await state.get(id), `login state of ${empId}`).toEqual(await legacyAuthState(env, id));
        expect(await permissions.getEffectiveAccess(id), `permissions of ${empId}`).toEqual(await legacyAccess(env, id));
        const now = await loadActorFacts(prisma as unknown as PrismaService, empId);
        const before = await legacyActor(empId);
        expect(now, `actor ${empId}`).toEqual(before && { id: before.id, empId: before.empId, fullName: before.fullName, status: before.status, levelNumber: before.levelNumber, roleKey: before.roleKey });
      }
    });
  }

  it('covers the unusual states it was written for', async () => {
    const env = baseEnv({ TWO_FACTOR: 'on' });
    const state = new AuthStateService(prisma as unknown as PrismaService, env);
    const byName = async (name: string) => (await prisma.employee.findFirstOrThrow({ where: { fullName: name }, select: { id: true } })).id;
    expect(await state.get(await byName('Parity No Login'))).toMatchObject({ canLogIn: false });
    expect(await state.get(await byName('Parity Left'))).toMatchObject({ canLogIn: false });
    expect(await state.get(await byName('Parity Disabled'))).toMatchObject({ canLogIn: false });
    expect(await state.get(await byName('Parity Locked'))).toMatchObject({ canLogIn: true, locked: true });
    expect(await state.get(await byName('Parity Must Enrol'))).toMatchObject({ twoFactorRequired: true });
    expect(await state.get(await byName('Parity Authenticator'))).toMatchObject({ twoFactorEnabled: true });
    expect(await state.get(await byName('Parity Authenticator Pending'))).toMatchObject({ twoFactorEnabled: false });
    expect(await state.get(await byName('Parity Finance Duty'))).toMatchObject({ hasFinanceDuty: true, twoFactorRequired: true, mustChangePassword: true });
    // An ended duty gives nothing.
    const permissions = new PermissionService(prisma as unknown as PrismaService, env);
    const ended = await permissions.getEffectiveAccess(await byName('Parity Ended Duty'));
    expect(ended.duties).toEqual([]);
    expect((await permissions.getEffectiveAccess(await byName('Parity Finance Duty'))).duties).toEqual(['finance', 'hr']);
  });

  it('answers null for nobody, and the same error as before for the permissions of nobody', async () => {
    const nobody = '00000000-0000-4000-8000-000000000000';
    const db = prisma as unknown as PrismaService;
    expect(await loadAuthFacts(db, nobody)).toBeNull();
    expect(await loadAccessFacts(db, nobody)).toBeNull();
    expect(await loadActorFacts(db, 'ACV-9999')).toBeNull();
    const permissions = new PermissionService(db, baseEnv());
    await expect(permissions.getEffectiveAccess(nobody)).rejects.toThrow(/No .*found/i);
    await expect(legacyAccess(baseEnv(), nobody)).rejects.toThrow(/No .*found/i);
  });
});
