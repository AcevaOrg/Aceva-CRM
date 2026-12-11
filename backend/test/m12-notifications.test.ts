import { createHash } from 'node:crypto';
import { ESSENTIAL_NOTIFICATION_TYPES, isEssentialNotificationType, notificationUnreadCountViewSchema, notificationViewSchema, type NotificationType } from '@aceva/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { PrismaClient } from '../src/generated/prisma/client';
import { NotificationDeliveryService } from '../src/notifications/notification-delivery.service';
import { NotificationPrefsService } from '../src/notifications/notification-prefs.service';
import { NotificationService, type NewNotification } from '../src/notifications/notification.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { mailEveryKind } from './helpers/notifications';
import { createEmployee } from './helpers/people';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12 on the Module 14 notification core: the bell and the email choices (design 5.3, merge plan 3).
 *  - OWN DATA ONLY: a person can never read, count or mark another person's notices (hostile ids included);
 *  - a notice is marked read once; mark all;
 *  - the email choices: PATCH replaces them, the essential types cannot be switched off (400 essential_notification, and the database
 *    CHECK), and the hook the older task and performance mailers ask follows the same choices (the summary holds back managers only);
 *  - polling the bell does not keep a session alive (RECONCILIATION A.9);
 *  - the writer modules use (`NotificationService.create`, as the off-site backup does), once only, never to a person who left;
 *  - anonymous callers get 401 and hostile input never gives a 500.
 * Nothing here delivers outbox events (that is m12-mail-routing.test.ts): bell rows are written straight into the table.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const SALES1 = 'ACV-0009';
const FINANCE = 'ACV-0010';
const DEV4 = 'ACV-0011';
const SALES2 = 'ACV-0012';
const DEV5 = 'ACV-0013';
const SALES3 = 'ACV-0014';
const API = '/api/v1';
const MINUTE = 60_000;

let t: TestApp;
let prisma: PrismaClient;
let notifications: NotificationService;
const ids: Record<string, string> = {};

beforeAll(async () => {
  prisma = createTestPrisma();
  t = await createTestApp();
  mailEveryKind(t);
  await t.signInAll();
  notifications = t.app.get(NotificationService);
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) ids[e.empId] = e.id;
}, 180000);

afterEach(() => t.clock.reset());
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

let counter = 0;
const BASE = Date.parse('2026-11-01T08:00:00.000Z');
/** A bell row written straight into the table (the readers are tested in m12-mail-routing.test.ts). */
async function seedRow(empId: string, over: Partial<{ type: NotificationType; title: string; body: string | null; link: string | null; createdAt: Date; readAt: Date | null }> = {}) {
  counter++;
  const type = over.type ?? 'task_assigned';
  return prisma.notification.create({
    data: {
      recipientId: ids[empId],
      type,
      essential: isEssentialNotificationType(type),
      title: over.title ?? `Notice ${counter}`,
      body: over.body === undefined ? 'Something happened.' : over.body,
      link: over.link === undefined ? '/tasks' : over.link,
      dedupeKey: `test:${counter}:${empId}`,
      createdAt: over.createdAt ?? new Date(BASE + counter * MINUTE),
      readAt: over.readAt ?? null,
    },
  });
}
const readAtOf = async (id: string) => (await prisma.notification.findUniqueOrThrow({ where: { id } })).readAt;
const listOf = async (empId: string, query = '') => z.array(notificationViewSchema).parse((await t.as(empId).get(`${API}/notifications${query}`).expect(200)).body);
const unreadOf = async (empId: string) => notificationUnreadCountViewSchema.parse((await t.as(empId).get(`${API}/notifications/unread-count`).expect(200)).body).count;
const prefsOf = async (empId: string) => (await t.as(empId).get(`${API}/notifications/prefs`).expect(200)).body as { email: Record<string, boolean>; dailySummary: boolean };
const rowsOfPrefs = (empId: string) => prisma.notificationPreference.count({ where: { employeeId: ids[empId] } });
const save = (empId: string, email: Record<string, boolean>, dailySummary: boolean) => t.as(empId).patch(`${API}/notifications/prefs`).send({ email, dailySummary });

describe('the bell is for the signed-in person only', () => {
  it('every route answers 401 to an anonymous caller', async () => {
    const anon = t.anonymous();
    await anon.get(`${API}/notifications`).expect(401);
    await anon.get(`${API}/notifications/unread-count`).expect(401);
    await anon.get(`${API}/notifications/prefs`).expect(401);
    await anon.post(`${API}/notifications/read`).send({}).expect(401);
    await anon.patch(`${API}/notifications/prefs`).send({ email: {}, dailySummary: true }).expect(401);
  });

  it('the older design\'s extra routes do not exist: /preferences, /read-all and /:id/read', async () => {
    const row = await seedRow(DEV5);
    await t.as(DEV5).get(`${API}/notifications/preferences`).expect(404);
    await t.as(DEV5).put(`${API}/notifications/preferences`).send({ email: {}, dailySummary: false }).expect(404);
    await t.as(DEV5).post(`${API}/notifications/read-all`).send({}).expect(404);
    await t.as(DEV5).post(`${API}/notifications/${row.id}/read`).send({}).expect(404);
    expect(await readAtOf(row.id)).toBeNull();
    expect(await rowsOfPrefs(DEV5)).toBe(0);
    await t.as(DEV5).post(`${API}/notifications/read`).send({}).expect(200); // left clean for the next tests
  });

  it('lists and counts only my own notices; the contract shape holds', async () => {
    const a1 = await seedRow(DEV1, { title: 'Dev one first' });
    const a2 = await seedRow(DEV1, { title: 'Dev one second', type: 'approval_waiting', link: '/approvals' });
    const b1 = await seedRow(DEV2, { title: 'Dev two only' });
    const parsed = await listOf(DEV1);
    expect(parsed.map((i) => i.title)).toEqual(['Dev one second', 'Dev one first']); // newest first
    expect(parsed[0]).toMatchObject({ type: 'approval_waiting', essential: true, read: false, link: '/approvals', empId: DEV1 });
    expect(parsed[1]).toMatchObject({ type: 'task_assigned', essential: false, empId: DEV1 });
    const mine = (await t.as(DEV1).get(`${API}/notifications`).expect(200)).body;
    expect(JSON.stringify(mine)).not.toContain(b1.id);
    expect(JSON.stringify(mine)).not.toContain('Dev two only');
    expect(JSON.stringify(mine)).not.toContain(ids[DEV1]); // no internal id of a person
    expect(JSON.stringify(mine)).not.toContain('recipient');

    expect(await unreadOf(DEV1)).toBe(2);
    expect(await unreadOf(DEV2)).toBe(1);
    expect(a1.id).not.toBe(a2.id);
  });

  it('IDOR: another person\'s notice id changes nothing and is not counted, the same answer as an id that does not exist', async () => {
    const a1 = await seedRow(DEV3, { title: 'Owned by dev three' });
    const b1 = await seedRow(DEV4, { title: 'Owned by dev four' });
    const missing = '11111111-1111-4111-8111-111111111111';
    expect((await t.as(DEV4).post(`${API}/notifications/read`).send({ ids: [a1.id] }).expect(200)).body).toEqual({ updated: 0 });
    expect((await t.as(DEV4).post(`${API}/notifications/read`).send({ ids: [missing] }).expect(200)).body).toEqual({ updated: 0 });
    expect(await readAtOf(a1.id)).toBeNull();
    // foreign ids mixed with mine
    expect((await t.as(DEV4).post(`${API}/notifications/read`).send({ ids: [a1.id, missing, b1.id] }).expect(200)).body).toEqual({ updated: 1 });
    expect(await readAtOf(a1.id)).toBeNull();
    expect(await readAtOf(b1.id)).not.toBeNull();
    // mark all only touches mine
    await seedRow(DEV3, { title: 'Second for dev three' });
    await t.as(DEV4).post(`${API}/notifications/read`).send({}).expect(200);
    expect(await prisma.notification.count({ where: { recipientId: ids[DEV3], readAt: null } })).toBe(2);
    // the count and the list of the owner are untouched
    expect(await unreadOf(DEV3)).toBe(2);
    // the foreign id is not in my list either (no existence leak through the list)
    expect(JSON.stringify(await listOf(DEV4))).not.toContain(a1.id);
  });

  it('marks one notice read ONCE: the first time is kept, a second call changes nothing', async () => {
    const row = await seedRow(SALES1, { title: 'Read me once' });
    const first = await t.as(SALES1).post(`${API}/notifications/read`).send({ ids: [row.id] }).expect(200);
    expect(first.body).toEqual({ updated: 1 });
    const stamp = await readAtOf(row.id);
    expect(stamp).not.toBeNull();
    t.clock.advance(5 * MINUTE);
    expect((await t.as(SALES1).post(`${API}/notifications/read`).send({ ids: [row.id] }).expect(200)).body).toEqual({ updated: 0 });
    expect((await t.as(SALES1).post(`${API}/notifications/read`).send({}).expect(200)).body).toEqual({ updated: 0 });
    expect((await readAtOf(row.id))!.getTime()).toBe(stamp!.getTime());
    // the list says it is read, and the bell count dropped
    expect((await listOf(SALES1)).find((i) => i.title === 'Read me once')).toMatchObject({ read: true });
    expect(await unreadOf(SALES1)).toBe(0);
    // the database itself refuses a second change, and a change to anything but read_at (Module 12's guard)
    await expect(prisma.notification.update({ where: { id: row.id }, data: { readAt: new Date() } })).rejects.toThrow(/notification_read_once/);
    const fresh = await seedRow(SALES1, { title: 'Cannot be rewritten' });
    await expect(prisma.notification.update({ where: { id: fresh.id }, data: { title: 'Rewritten' } })).rejects.toThrow(/notification_only_read_at/);
    await expect(prisma.notification.delete({ where: { id: fresh.id } })).rejects.toThrow(/notification_no_delete/);
  });

  it('mark all: every unread notice of mine, nothing of anybody else', async () => {
    for (let i = 0; i < 3; i++) await seedRow(SALES2);
    await seedRow(SALES2, { readAt: new Date('2026-11-01T09:00:00.000Z') }); // already read: not counted
    await seedRow(SALES3); // somebody else's
    expect(await unreadOf(SALES2)).toBe(3);
    expect((await listOf(SALES2, '?unread=true'))).toHaveLength(3);
    expect((await listOf(SALES2, '?unread=false'))).toHaveLength(4);
    expect((await t.as(SALES2).post(`${API}/notifications/read`).send({}).expect(200)).body).toEqual({ updated: 3 });
    expect(await unreadOf(SALES2)).toBe(0);
    expect((await listOf(SALES2, '?unread=true'))).toHaveLength(0);
    expect((await t.as(SALES2).post(`${API}/notifications/read`).send({}).expect(200)).body).toEqual({ updated: 0 });
    expect(await unreadOf(SALES3)).toBe(1);
    // Module 14's route wants a JSON body ("{}" = mark all, which is what the website sends): without one nothing is marked
    await seedRow(SALES2);
    await t.as(SALES2).post(`${API}/notifications/read`).expect(400);
    expect(await unreadOf(SALES2)).toBe(1);
    expect((await t.as(SALES2).post(`${API}/notifications/read`).send({}).expect(200)).body).toEqual({ updated: 1 });
  });

  it('a person with nothing gets an empty list and a zero count', async () => {
    const lonely = await createEmployee(prisma, { name: 'Lonely Tester', officialEmail: 'lonely.tester@acevatech.com' });
    expect(lonely.empId).toMatch(/^ACV-/);
    // (no login for the fixture person: the service answers the same for a person with no rows)
    const actor = { id: lonely.id, empId: lonely.empId, fullName: 'Lonely Tester', levelNumber: 5, roleKey: 'employee' };
    expect(await notifications.list(actor, false)).toEqual([]);
    expect(await notifications.unreadCount(actor)).toBe(0);
  });
});

describe('hostile input never gives a 500', () => {
  for (const query of ['?unread=maybe', '?unread=true&unread=false', '?unread=%27%20OR%201%3D1%20--', '?unread=']) {
    it(`GET /notifications${query} is a clean 400`, async () => {
      const res = await t.as(DEV5).get(`${API}/notifications${query}`);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
    });
  }

  // The route knows only "unread". Anything else in the query is ignored (200 with the person's own list) or refused, never a 500,
  // and nothing the caller sent reaches the database. (The server reads the query in the plain way: "unread[x]=1" is a key of its own.)
  for (const query of ['?limit=abc', '?limit=-5', '?limit=1e9', '?before=garbage', '?group=admins', '?type=%27%20OR%201%3D1%20--', '?limit[]=1', '?type[]=task_assigned', '?unread[x]=1', '?__proto__[x]=1', '?constructor[prototype][x]=1']) {
    it(`GET /notifications${query} is ignored safely (200 with my own list, or 400)`, async () => {
      const mine = (await listOf(DEV5)).map((n) => n.id);
      const res = await t.as(DEV5).get(`${API}/notifications${query}`);
      expect([200, 400], JSON.stringify(res.body)).toContain(res.status);
      if (res.status === 200) expect((res.body as Array<{ id: string }>).map((n) => n.id)).toEqual(mine);
    });
  }

  it('mark-read bodies and ids that are not what they should be are a 400, never a 500', async () => {
    const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const bodies: unknown[] = [{ ids: [] }, { ids: 'abc' }, { ids: ['not-a-uuid'] }, { ids: [1, 2] }, { ids: [null] }, { ids: many }, { ids: [{ $ne: null }] }, { all: true }, { ids: ['00000000-0000-4000-8000-000000000001'], extra: 1 }];
    for (const body of bodies) {
      const res = await t.as(DEV5).post(`${API}/notifications/read`).send(body as object);
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    for (const raw of ['null', '"abc"', '[1]', '{"ids":']) {
      const res = await t.as(DEV5).post(`${API}/notifications/read`).set('Content-Type', 'application/json').send(raw);
      expect(res.status, raw).toBe(400);
    }
    // 200 ids is the limit and works, with duplicates counted once
    const ok = Array.from({ length: 200 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect((await t.as(DEV5).post(`${API}/notifications/read`).send({ ids: [...ok, ok[0]].slice(0, 200) }).expect(200)).body).toEqual({ updated: 0 });
  });

  it('a changing request without the session\'s CSRF token is refused, and a foreign Origin too', async () => {
    const me = await t.signIn(DEV5);
    await t.anonymous().post(`${API}/notifications/read`).set('Cookie', me.cookie).send({}).expect(403); // cookie without the CSRF token
    await me.post(`${API}/notifications/read`).set('Origin', 'https://evil.example').send({}).expect(403);
  });
});

describe('the email choices (Module 14\'s: PATCH replaces them)', () => {
  it('without a saved choice every email is on and the daily summary switch reads on, for everybody; reading creates no row', async () => {
    for (const person of [OWNER, DIRECTOR, CTO, DEV1, SALES1, FINANCE]) expect(await prefsOf(person), person).toEqual({ email: {}, dailySummary: true });
    expect(await prisma.notificationPreference.count()).toBe(0);
  });

  it('what is sent replaces what was saved (both fields are needed); each person has their own row; the change is audited', async () => {
    expect((await save(DEV1, { task_assigned: false }, false).expect(200)).body).toEqual({ email: { task_assigned: false }, dailySummary: false });
    // the next save names only another switch: the first one is on again
    expect((await save(DEV1, { message_mention: false }, false).expect(200)).body).toEqual({ email: { message_mention: false }, dailySummary: false });
    expect((await save(DEV1, { task_assigned: true, message_mention: false }, true).expect(200)).body).toEqual({ email: { message_mention: false }, dailySummary: true });
    expect(await prefsOf(DEV1)).toEqual({ email: { message_mention: false }, dailySummary: true });
    await t.as(DEV1).patch(`${API}/notifications/prefs`).send({ dailySummary: false }).expect(400);
    await t.as(DEV1).patch(`${API}/notifications/prefs`).send({ email: {} }).expect(400);
    expect(await prefsOf(DEV1)).toEqual({ email: { message_mention: false }, dailySummary: true }); // a refused request wrote nothing
    // somebody else is not affected, and reading creates no row
    expect(await prefsOf(DEV2)).toEqual({ email: {}, dailySummary: true });
    expect(await rowsOfPrefs(DEV2)).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'notifications.prefs.changed', targetId: DEV1 } })).toBe(3);
  });

  it('the essential types cannot be switched off: 400 essential_notification, nothing is written, and the database is the second lock', async () => {
    for (const type of ESSENTIAL_NOTIFICATION_TYPES) {
      const res = await save(DEV3, { [type]: false }, true);
      expect(res.status, type).toBe(400);
      expect(res.body.code, type).toBe('essential_notification');
      expect(res.body.types).toEqual([type]);
      expect(res.body.essentialTypes).toEqual([...ESSENTIAL_NOTIFICATION_TYPES]);
    }
    // mixed with a legal change: the whole request is refused
    const mixed = await save(DEV3, { task_assigned: false, security_alert: false }, false);
    expect([mixed.status, mixed.body.code]).toEqual([400, 'essential_notification']);
    expect(await rowsOfPrefs(DEV3)).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'notifications.prefs.changed', targetId: DEV3 } })).toBe(0);
    // switching an essential type ON is allowed and harmless: only the switched-off types are stored
    expect((await save(DEV3, { approval_waiting: true }, true).expect(200)).body).toEqual({ email: {}, dailySummary: true });
    // the database refuses a stored switch-off even without the service
    await expect(prisma.$executeRaw`UPDATE notification_preferences SET email_off = ARRAY['security_alert']::text[] WHERE employee_id = ${ids[DEV3]}::uuid`).rejects.toThrow(/notification_preferences_essential_always_emailed/);
    expect(await prefsOf(DEV3)).toEqual({ email: {}, dailySummary: true });
  });

  it('bad preference bodies are a 400, never a 500, and nothing is written', async () => {
    const bodies: unknown[] = [{}, [], { email: null, dailySummary: true }, { email: [], dailySummary: true }, { email: {} }, { email: { made_up: true }, dailySummary: true }, { email: { task_assigned: 'yes' }, dailySummary: true }, { email: { task_assigned: 1 }, dailySummary: true }, { email: {}, dailySummary: 'true' }, { email: {}, dailySummary: null }, { other: 1 }, { email: { task_assigned: true }, dailySummary: true, extra: 1 }];
    for (const body of bodies) {
      const res = await t.as(SALES3).patch(`${API}/notifications/prefs`).send(body as object);
      expect(res.status, `PATCH ${JSON.stringify(body)}`).toBe(400);
    }
    expect(await rowsOfPrefs(SALES3)).toBe(0);
    // a prototype key sent as raw JSON is dropped by the schema: no 500, and nothing about it is stored
    const proto = await t.as(SALES3).patch(`${API}/notifications/prefs`).set('Content-Type', 'application/json').send('{"email":{"__proto__":{"x":1}},"dailySummary":true}');
    expect([200, 400]).toContain(proto.status);
    expect(await prefsOf(SALES3)).toEqual({ email: {}, dailySummary: true });
  });

  it('the mail hook of the older mailers: essential types always go now; the others follow the switches, and the summary of managers', async () => {
    const prefs = t.app.get(NotificationPrefsService);
    // DEV4 has nothing saved: every type goes now, although the summary switch reads on (DEV4 is not a manager)
    expect(await prefs.sendsNow(DEV4, 'task_assigned')).toBe(true);
    expect(await prefs.sendsNow(DEV4, 'task_overdue')).toBe(true);
    expect(await prefs.sendsNow(DEV4, 'approval_waiting')).toBe(true);
    await save(DEV4, { task_assigned: false }, true).expect(200);
    expect(await prefs.sendsNow(DEV4, 'task_assigned')).toBe(false);
    expect(await prefs.sendsNow(DEV4, 'task_overdue')).toBe(true); // the summary never holds back a non-manager
    for (const type of ESSENTIAL_NOTIFICATION_TYPES) expect(await prefs.sendsNow(DEV4, type), type).toBe(true);
    // a manager without a row reads the summary: everything not essential waits, the essential ones still go now
    for (const manager of [OWNER, DIRECTOR, CTO]) {
      expect(await prefs.sendsNow(manager, 'leave_answered'), manager).toBe(false);
      expect(await prefs.sendsNow(manager, 'task_overdue'), manager).toBe(false);
      for (const type of ESSENTIAL_NOTIFICATION_TYPES) expect(await prefs.sendsNow(manager, type), `${manager} ${type}`).toBe(true);
    }
    // a manager who turns the summary off gets single mails again, except the types switched off
    await save(CTO, { payslip_available: false }, false).expect(200);
    expect(await prefs.sendsNow(CTO, 'task_overdue')).toBe(true);
    expect(await prefs.sendsNow(CTO, 'payslip_available')).toBe(false);
    await save(CTO, {}, true).expect(200);
    expect(await prefs.sendsNow(CTO, 'task_overdue')).toBe(false);
    // unknown people are not asked about
    expect(await prefs.sendsNow('ACV-9999', 'task_overdue')).toBe(true);
  });

  it('a manager through an active duty is a summary reader too, and stops being one when the duty ends', async () => {
    const prefs = t.app.get(NotificationPrefsService);
    const person = await createEmployee(prisma, { name: 'Duty Manager', officialEmail: 'duty.manager@acevatech.com' });
    const permission = await prisma.permission.findUniqueOrThrow({ where: { key: 'approval.approve' } });
    const duty = await prisma.duty.create({ data: { key: 'test_approver', name: 'Test approver', dutyPermissions: { create: { permissionId: permission.id } } } });
    expect(await prefs.summaryReaderIds([person.id])).toEqual(new Set());
    expect(await prefs.sendsNow(person.empId, 'task_overdue')).toBe(true);
    const given = await prisma.employeeDuty.create({ data: { employeeId: person.id, dutyId: duty.id, reason: 'Test' } });
    expect(await prefs.summaryReaderIds([person.id, ids[DEV2], ids[OWNER]])).toEqual(new Set([person.id, ids[OWNER]]));
    expect(await prefs.sendsNow(person.empId, 'task_overdue')).toBe(false);
    await prisma.notificationPreference.create({ data: { employeeId: person.id, dailySummary: false } });
    expect(await prefs.summaryReaderIds([person.id])).toEqual(new Set());
    await prisma.notificationPreference.update({ where: { employeeId: person.id }, data: { dailySummary: true } });
    await prisma.employeeDuty.update({ where: { id: given.id }, data: { endedAt: new Date() } });
    expect(await prefs.summaryReaderIds([person.id])).toEqual(new Set());
  });
});

describe('writing a notice from another module (NotificationService.create, as the off-site backup does)', () => {
  const write = (recipientId: string, over: Partial<NewNotification> = {}) =>
    t.app.get(PrismaService).$transaction((tx) =>
      notifications.create(tx, { recipientId, type: 'security_alert', title: 'The off-site backup copy failed', body: 'Check the backup status.', link: '/settings?section=backups', dedupeKey: 'backup.offsite_failed:test-1', ...over }),
    );

  it('writes one notice, once, with its email queued; a person who left gets nothing', async () => {
    expect(await write(ids[DEV2])).toBe(true);
    expect(await write(ids[DEV2])).toBe(false);
    const row = await prisma.notification.findFirstOrThrow({ where: { recipientId: ids[DEV2], dedupeKey: 'backup.offsite_failed:test-1' }, include: { deliveries: true } });
    expect(row).toMatchObject({ type: 'security_alert', essential: true, title: 'The off-site backup copy failed', link: '/settings?section=backups', sourceEventId: null, readAt: null });
    expect(row.deliveries.map((d) => [d.status, d.note])).toEqual([['pending', null]]);

    expect(await write('00000000-0000-4000-8000-00000000dead', { dedupeKey: 'direct:nobody' })).toBe(false);
    const gone = await createEmployee(prisma, { name: 'Gone Tester', officialEmail: 'gone.tester@acevatech.com' });
    await prisma.employee.update({ where: { id: gone.id }, data: { status: 'left', lastWorkingDay: new Date('2026-11-01') } });
    expect(await write(gone.id, { dedupeKey: 'direct:gone' })).toBe(false);
    expect(await prisma.notification.count({ where: { dedupeKey: { in: ['direct:nobody', 'direct:gone'] } } })).toBe(0);
  });

  it('the database refuses a link that leaves the app, and nothing is written', async () => {
    for (const link of ['https://evil.example/x', '//evil.example', 'javascript:alert(1)', 'relative/path']) {
      await expect(write(ids[DEV2], { link, dedupeKey: `direct:bad:${counter++}` }), link).rejects.toThrow(/notifications_link_is_app_path|check constraint/i);
    }
    expect(await prisma.notification.count({ where: { dedupeKey: { startsWith: 'direct:bad' } } })).toBe(0);
  });

  it('its email goes once, and an essential one goes whatever the person switched off and with the summary on', async () => {
    await save(DEV2, { announcement: false }, true).expect(200);
    await t.app.get(NotificationDeliveryService).drain(); // whatever was waiting
    t.mailer.clear();
    expect(await write(ids[DEV2], { dedupeKey: 'backup.offsite_failed:test-2' })).toBe(true);
    expect(await write(ids[DEV2], { dedupeKey: 'backup.offsite_failed:test-2' })).toBe(false);
    await t.app.get(NotificationDeliveryService).drain();
    await t.app.get(NotificationDeliveryService).drain();
    const mails = t.mailer.sent.filter((m) => m.to === 'mariam@acevatech.com');
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe('[Aceva] The off-site backup copy failed');
    expect(mails[0].text).toContain('/settings?section=backups');
    expect(mails[0].html).toBeUndefined(); // the core mails plain text
    const row = await prisma.notification.findFirstOrThrow({ where: { recipientId: ids[DEV2], dedupeKey: 'backup.offsite_failed:test-2' }, include: { deliveries: true } });
    expect(row.deliveries).toHaveLength(1);
    expect(row.deliveries[0]).toMatchObject({ status: 'sent', attempts: 1 });
    // a notice of a type the person switched off is kept in the bell and not mailed
    await write(ids[DEV2], { type: 'announcement', dedupeKey: 'direct:announcement', title: 'An announcement' });
    const quiet = await prisma.notification.findFirstOrThrow({ where: { recipientId: ids[DEV2], dedupeKey: 'direct:announcement' }, include: { deliveries: true } });
    expect(quiet.deliveries.map((d) => [d.status, d.note])).toEqual([['skipped', 'turned_off']]);
  });
});

describe('polling the bell does not keep a session alive (RECONCILIATION A.9)', () => {
  const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
  const rowOf = (cookie: string) => prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(cookie.split('=')[1]) } });
  // These tests move the clock up to an hour forward. They start at 9:00 AM Pakistan time (tomorrow), so that hour never
  // runs into the 2:00 AM sign-out, whenever the tests are run.
  beforeEach(() => {
    const nine = new Date(t.clock.now());
    nine.setUTCHours(28, 0, 0, 0);
    t.clock.set(nine);
  });

  it('a session last used 31 minutes ago whose only requests are bell polls is ended (idle timeout)', async () => {
    const me = await t.signIn(SALES3);
    t.clock.advance(29 * MINUTE);
    await me.get(`${API}/notifications/unread-count`).expect(200);
    await me.get(`${API}/notifications?limit=5`).expect(200);
    t.clock.advance(2 * MINUTE); // 31 minutes after the login: the two polls did not count as activity
    await me.get(`${API}/notifications/unread-count`).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
    await me.get(`${API}/notifications`).expect(401);
  });

  it('control: a normal request in between does keep the session alive', async () => {
    const me = await t.signIn(SALES3);
    t.clock.advance(29 * MINUTE);
    await me.get(`${API}/notifications/prefs`).expect(200); // not a poll: counts as activity
    t.clock.advance(29 * MINUTE);
    await me.get(`${API}/notifications/unread-count`).expect(200); // 29 minutes since the last real request
    t.clock.advance(2 * MINUTE); // 31 minutes since it, and the poll before did not extend it
    await me.get(`${API}/notifications/unread-count`).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
  });
});
