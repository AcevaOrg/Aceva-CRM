import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, TEST_PASSWORD, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/** TWO_FACTOR=off, through the real application: a correct password signs in directly. */

const DIRECTOR = 'ACV-0003'; // Level 2: two-step login is mandatory when codes are on

let t: TestApp;
let prisma: PrismaClient;

beforeAll(async () => {
  t = await createTestApp({ twoFactor: 'off' });
  prisma = createTestPrisma();
  await t.ensureFixtures();
});
afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

const login = (password: string) => t.rawLogin({ empId: DIRECTOR, password });
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  (res.headers['set-cookie'] as string[]).find((c) => c.startsWith('aceva_session='))!.split(';')[0];

describe('sign-in with authenticator codes switched off', () => {
  it('signs the Director in with the password alone, and protected pages open', async () => {
    const res = await login(TEST_PASSWORD).expect(200);
    expect(res.body.status).toBe('ok');
    const cookie = cookieOf(res);
    const me = await t.anonymous().get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body).toMatchObject({ empId: DIRECTOR, stage: 'ok', twoFactorRequired: false, twoFactorEnabled: false });
    await t.anonymous().get('/api/v1/employees').set('Cookie', cookie).expect(200);
  });

  it('asks for no code from someone who set an authenticator up earlier, and keeps that set-up', async () => {
    const { id } = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { id: true } });
    // The stored secret is never read while codes are off.
    await prisma.totpSecret.create({ data: { employeeId: id, secretEncrypted: 'not-read-while-off', keyId: 'v1', confirmedAt: new Date() } });
    const res = await login(TEST_PASSWORD).expect(200);
    expect(res.body.status).toBe('ok');
    expect(await prisma.totpSecret.count({ where: { employeeId: id } })).toBe(1);
  });

  it('still refuses a wrong password, with no session', async () => {
    const res = await login('not-the-password!').expect(200);
    expect(res.body).toEqual({ status: 'invalid' });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('confirms again with the password alone, and not with a wrong one', async () => {
    const person = await t.signIn(DIRECTOR);
    await person.post('/api/v1/auth/step-up').send({ password: 'not-the-password!' }).expect(400);
    await person.post('/api/v1/auth/step-up').send({ password: TEST_PASSWORD }).expect(200);
  });

  it('reports two-step login as off and refuses a new set-up', async () => {
    const person = await t.signIn(DIRECTOR);
    const status = await person.get('/api/v1/auth/2fa').expect(200);
    expect(status.body).toEqual({ required: false, enabled: false, available: false });
    const setup = await person.post('/api/v1/auth/2fa/setup').expect(409);
    expect(setup.body.code).toBe('two_factor_off');
  });

  it('the settings screen says two-step login is switched off here, not that it is required', async () => {
    const person = await t.signIn(DIRECTOR);
    const view = await person.get('/api/v1/settings/security').expect(200);
    expect(view.body.values.twoFactor).toMatch(/^SWITCHED OFF on this server \(TWO_FACTOR=off\)/);
    expect(view.body.values.twoFactor).not.toMatch(/Required for/);
  });

  it('still locks the account after five wrong passwords', async () => {
    let last = '';
    for (let i = 0; i < 5; i++) last = (await login('not-the-password!').expect(200)).body.status;
    expect(last).toBe('locked');
    expect((await login(TEST_PASSWORD).expect(200)).body.status).toBe('locked');
  });
});
