import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ActivityAlertsService } from '../src/activity/activity-alerts.service';
import { seedDevPasswords } from '../prisma/seed-dev-passwords';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, TEST_PASSWORD, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/** Settings > Alert rules: who may see and change them, and that the server follows what was saved. */
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const URL = '/api/v1/settings/modules/alert_rules';

let t: TestApp;
let prisma: PrismaClient;

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await seedDevPasswords(prisma, TEST_PASSWORD);
  await t.signInAll();
});
afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('alert rules saved from the Settings screen', () => {
  it('shows the standard rules until someone saves; people without settings access see nothing', async () => {
    const res = await t.as(DIRECTOR).get(URL).expect(200);
    expect(res.body).toMatchObject({ version: 0, value: { newDevice: true, largeExportRows: 500, outsideFrom: '20:00' } });
    await t.as(CTO).get(URL).expect(200);
    await t.as(DEV).get(URL).expect(404);
  });

  it('only the Director saves them, and only after typing the password again', async () => {
    const { value } = (await t.as(DIRECTOR).get(URL).expect(200)).body;
    const body = { value: { ...value, largeExportRows: 42, newCity: false }, version: 0, reason: 'Tighter download alerts' };
    await t.as(CTO).put(URL).send(body).expect(403);
    expect((await t.as(DIRECTOR).put(URL).send(body).expect(403)).body.code).toBe('step_up_required');
    await t.stepUp(DIRECTOR);
    expect((await t.as(DIRECTOR).put(URL).send(body).expect(200)).body).toMatchObject({ version: 1, updatedByEmpId: DIRECTOR });
  });

  it('the alert rules in force are the saved ones', async () => {
    expect(await t.app.get(ActivityAlertsService).rules()).toMatchObject({ largeExportRows: 42, newCity: false, newDevice: true });
  });

  it('refuses a value that is not a rule', async () => {
    const { value, version } = (await t.as(DIRECTOR).get(URL).expect(200)).body;
    await t.stepUp(DIRECTOR);
    await t.as(DIRECTOR).put(URL).send({ value: { ...value, financeAttempts: 0 }, version, reason: 'Zero is not allowed' }).expect(400);
    await t.as(DIRECTOR).put(URL).send({ value: { ...value, somethingElse: true }, version, reason: 'Unknown field' }).expect(400);
  });
});
