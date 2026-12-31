import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OutboxEvent } from '@aceva/contracts';
import type { PrismaClient } from '../src/generated/prisma/client';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { addDays, companyDay, companyDayRange } from '../src/common/pakistan-time';
import { ConnectionsService } from '../src/integrations/connections.service';
import { MailConnector } from '../src/integrations/connectors/mail-connector';
import { TOOL_FETCH } from '../src/integrations/connectors/tool-http';
import { IntegrationAlertsService } from '../src/integrations/integration-alerts.service';
import { SyncService } from '../src/integrations/sync.service';
import { SalesMetricsService } from '../src/sales/sales-metrics.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { CryptoService } from '../src/auth/crypto.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { FakeMailServer, FakeTools } from './helpers/sales-tools';

/**
 * Module 16: sales tool integrations (plan section 21), against the real database, with saved sample answers in place of
 * Apollo and MillionVerifier and a pretend mail server. The checks the plan asks for (section 24): each email is counted
 * once; wrong-key and tool-down alerts; no email text is stored. Plus access, keys, user links and their history, the
 * 1/5/15-minute retries, the 90-day rule, flags, leavers and the database rules. The tests run in order.
 */
const API = '/api/v1';
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const HIRA = 'ACV-0009';
const FINANCE = 'ACV-0010';
const KAMRAN = 'ACV-0012';
const MAILBOX = 'hira@aceva-mail.test';
const SECRET_TEXT = 'TOP-SECRET-MESSAGE-TEXT';

const tools = new FakeTools();
const mail = new FakeMailServer();
let t: TestApp;
let prisma: PrismaClient;
let today = '';
let dayStart = 0;
let span = 0;
const ids: Record<string, string> = {};
const lead: Record<string, string> = {};
let dealA = '';

const as = (who: string) => t.as(who);
/** A moment today (Pakistan time), as a fraction of the part of the day that has passed. */
const at = (fraction: number) => new Date(dayStart + Math.floor(span * fraction));
const flush = () => t.app.get(ActivityRecorder).flush();
const metrics = (empId: string) => t.app.get(SalesMetricsService).dailyValues(ids[empId], today);
const notificationsOf = (empId: string, type: string) => prisma.notification.findMany({ where: { recipientId: ids[empId], type }, orderBy: { createdAt: 'asc' } });
const openAlerts = (kind: string) => prisma.integrationAlert.findMany({ where: { kind, resolvedAt: null }, orderBy: { subject: 'asc' } });
const stage = async () => (await prisma.salesDeal.findUniqueOrThrow({ where: { id: dealA } })).stage;
const syncNow = async (tool: string) => (await as(CTO).post(`${API}/integrations/${tool}/sync-now`).expect(200)).body;

const apolloEmail = (id: string, user: string, to: string, fraction: number, over: Record<string, unknown> = {}) => ({
  id,
  user_id: user,
  to_email: to,
  from_email: user === 'u-hira' ? MAILBOX : 'kamran@aceva-mail.test',
  completed_at: at(fraction).toISOString(),
  status: 'completed',
  subject: SECRET_TEXT,
  body_html: `<p>${SECRET_TEXT}</p>`,
  body_text: SECRET_TEXT,
  ...over,
});

beforeAll(async () => {
  t = await createTestApp({ overrides: [{ provide: TOOL_FETCH, useValue: tools.fetch }, { provide: MailConnector, useValue: mail }] });
  await t.signInAll();
  prisma = createTestPrisma();
  today = companyDay(t.clock.now()); // the server's day: until 2:00 AM, still the evening's date
  dayStart = companyDayRange(today).start.getTime(); // the company day starts at 2:00 AM
  span = Math.max(60_000, t.clock.now().getTime() - dayStart);
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) ids[e.empId] = e.id;
  const add = async (who: string, key: string, name: string, email: string) => {
    lead[key] = (await as(who).post(`${API}/sales/leads`).send({ source: 'linkedin', fullName: name, email, company: { name: `${name} Co`, website: `${key}-m16.test` } }).expect(201)).body.id;
  };
  await add(HIRA, 'a', 'Ayesha Khan', 'ayesha@a-m16.test');
  await add(HIRA, 'b', 'Omar Farooq', 'omar@b-m16.test');
  await add(HIRA, 'c', 'Sana Iqbal', 'sana@c-m16.test');
  await add(KAMRAN, 'k', 'Lena Park', 'lena@k-m16.test');
  dealA = (
    await as(HIRA)
      .post(`${API}/sales/deals`)
      .send({ leadId: lead.a, service: 'website', value: '1000.00', currency: 'PKR', expectedClose: addDays(today, 30), nextStep: 'Send the first email', nextStepDate: today })
      .expect(201)
  ).body.id;
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('M16 access', () => {
  it('only the CTO, the Director and the CEO / Owner see the connections; only the CTO and the Director change them', async () => {
    for (const who of [HIRA, KAMRAN, FINANCE, DEV]) {
      await as(who).get(`${API}/integrations`).expect(403);
      await as(who).get(`${API}/integrations/mailboxes`).expect(403);
      await as(who).post(`${API}/integrations/apollo/test`).expect(403);
    }
    for (const who of [OWNER, DIRECTOR, CTO]) await as(who).get(`${API}/integrations`).expect(200);
    await as(OWNER).post(`${API}/integrations/apollo/key`).send({ apiKey: tools.apollo.key }).expect(403);
    await as(OWNER).patch(`${API}/integrations/apollo`).send({ syncEveryMin: 30 }).expect(403);
    await as(OWNER).post(`${API}/integrations/apollo/sync-now`).expect(403);
    await as(CTO).get(`${API}/integrations/salesforce`).expect(404);
    await as(HIRA).get(`${API}/sales/tool-status`).expect(200);
    await as(FINANCE).get(`${API}/sales/tool-status`).expect(403);
    await t.anonymous().get(`${API}/integrations`).expect(401);
  });

  it('starts with nothing connected and no tool measuring email checks', async () => {
    const overview = (await as(CTO).get(`${API}/integrations`).expect(200)).body;
    expect(overview.connections.map((c: { tool: string; status: string }) => [c.tool, c.status])).toEqual([
      ['apollo', 'not_connected'],
      ['millionverifier', 'not_connected'],
      ['mailboxes', 'not_connected'],
      ['hubspot', 'not_connected'],
    ]);
    expect((await metrics(HIRA)).emailsChecked).toBeNull();
  });
});

describe('M16 connecting a tool', () => {
  it('saving a key needs "confirm again"; the key is encrypted at once and never comes back', async () => {
    const refused = await as(CTO).post(`${API}/integrations/apollo/key`).send({ apiKey: tools.apollo.key }).expect(403);
    expect(refused.body.code).toBe('step_up_required');
    await t.stepUp(CTO);
    await as(CTO).post(`${API}/integrations/apollo/key`).send({ apiKey: 'has a space in it' }).expect(400);
    const saved = (await as(CTO).post(`${API}/integrations/apollo/key`).send({ apiKey: tools.apollo.key }).expect(200)).body;
    expect(saved).toMatchObject({ status: 'off', keyLast4: '1234' });
    const detail = (await as(CTO).get(`${API}/integrations/apollo`).expect(200)).body;
    expect(JSON.stringify([saved, detail])).not.toContain(tools.apollo.key);
    const row = await prisma.integrationConnection.findUniqueOrThrow({ where: { tool: 'apollo' } });
    expect(row.secretEnc).toMatch(/^[^:]+:[^:]+:[^:]+:[^:]+$/);
    expect(row.secretEnc).not.toContain(tools.apollo.key);
    const audit = await prisma.auditLog.findMany({ where: { action: { startsWith: 'integrations.' } } });
    expect(audit.map((a) => a.action)).toContain('integrations.key.saved');
    expect(JSON.stringify(audit)).not.toContain(tools.apollo.key);
    // a changed key is a security matter: the Director is told, not the person who did it
    expect(await notificationsOf(DIRECTOR, 'security_alert')).toHaveLength(1);
    expect(await notificationsOf(CTO, 'security_alert')).toHaveLength(0);
  });

  it('is turned on only after a successful test; a wrong key fails the test in safe words', async () => {
    expect((await as(CTO).patch(`${API}/integrations/apollo`).send({ status: 'on' }).expect(409)).body.code).toBe('test_first');
    const real = tools.apollo.key;
    tools.apollo.key = 'a-different-key-0000';
    const bad = (await as(CTO).post(`${API}/integrations/apollo/test`).expect(200)).body;
    expect(bad).toEqual({ ok: false, canRead: [], error: 'Apollo did not accept the key' });
    tools.apollo.key = real;
    tools.apollo.users = [
      { id: 'u-hira', name: 'Hira (Apollo)', email: 'hira@aceva.test' },
      { id: 'u-kam', name: 'Kamran (Apollo)', email: 'kamran@aceva.test' },
    ];
    expect((await as(CTO).post(`${API}/integrations/apollo/test`).expect(200)).body).toMatchObject({ ok: true, error: null });
    // the tool's users can be linked before the connection is turned on
    const users = (await as(CTO).get(`${API}/integrations/apollo/users`).expect(200)).body;
    expect(users.map((u: { externalUserId: string; linkedTo: unknown }) => [u.externalUserId, u.linkedTo])).toEqual([['u-hira', null], ['u-kam', null]]);
    expect((await as(CTO).patch(`${API}/integrations/apollo`).send({ status: 'on', syncEveryMin: 15 }).expect(200)).body).toMatchObject({ status: 'working', syncEveryMin: 15, connectedBy: { empId: CTO } });
  });
});

describe('M16 Apollo sync and user links', () => {
  it('items of unlinked users wait and count for nobody; the CTO is told about each new user', async () => {
    tools.apollo.delivered = [
      apolloEmail('m1', 'u-hira', 'Ayesha@A-M16.test', 0.5),
      apolloEmail('m2', 'u-hira', 'omar@b-m16.test', 0.6, { replied: true }),
      apolloEmail('m3', 'u-kam', 'nobody@elsewhere-m16.test', 0.6),
      // sent before the day the connection was turned on: never read
      apolloEmail('old', 'u-hira', 'ayesha@a-m16.test', 0.5, { completed_at: new Date(dayStart - 86_400_000).toISOString() }),
    ];
    tools.apollo.calls = [{ id: 'c1', user_id: 'u-hira', start_time: at(0.55).toISOString(), note: SECRET_TEXT }];
    tools.apollo.contacts = [{ id: 'k1', owner_id: 'u-hira', name: 'New Person', email: 'new@fresh-m16.test', title: 'Founder', organization_name: 'Fresh M16', created_at: at(0.7).toISOString() }];
    const run = await syncNow('apollo');
    expect(run).toMatchObject({ result: 'ok', items: 5, unmatched: 5, duplicates: 0, attempt: 1, trigger: 'manual' });

    const overview = (await as(CTO).get(`${API}/integrations`).expect(200)).body;
    expect(overview).toMatchObject({ unmatchedUsers: 2, unmatchedItems: 5 });
    expect(overview.connections[0]).toMatchObject({ status: 'working', itemsToday: 5, callsUsed: 10, callsLimit: 600 });
    expect(await openAlerts('unlinked_user')).toHaveLength(2);
    expect(await notificationsOf(CTO, 'sales_tool_problem')).toHaveLength(2);
    const unmatched = (await as(CTO).get(`${API}/integrations/unmatched`).expect(200)).body;
    expect(unmatched).toHaveLength(5);
    expect(JSON.stringify(unmatched)).not.toContain('a-m16.test');
    expect(await prisma.salesActivity.count({ where: { source: 'apollo' } })).toBe(0);
    expect((await metrics(HIRA)).emailsSent).toBe(0);
  });

  it('no message text, subject or note is stored anywhere, not even in the raw answers', async () => {
    const raw = await prisma.integrationRawResponse.findMany();
    expect(raw.length).toBeGreaterThan(0);
    expect(JSON.stringify(raw)).not.toContain(SECRET_TEXT);
    const everything = await prisma.$queryRaw<Array<{ found: number }>>`
      SELECT (SELECT count(*) FROM integration_items i WHERE to_jsonb(i)::text LIKE ${`%${SECRET_TEXT}%`})
           + (SELECT count(*) FROM sales_activities a WHERE to_jsonb(a)::text LIKE ${`%${SECRET_TEXT}%`}) AS found`;
    expect(Number(everything[0].found)).toBe(0);
  });

  it('tool users link only to people in Sales, one Apollo seat each; the waiting work then counts and reaches the leads', async () => {
    const link = (user: string, empId: string | null) => as(CTO).put(`${API}/integrations/apollo/users/${user}`).send({ empId });
    expect((await link('u-hira', DEV).expect(400)).body.code).toBe('not_sales');
    await as(CTO).put(`${API}/integrations/apollo/users/u-nobody`).send({ empId: HIRA }).expect(404);
    expect((await link('u-hira', HIRA).expect(200)).body).toMatchObject({ linkedTo: { empId: HIRA }, waitingItems: 0 });
    expect((await link('u-kam', HIRA).expect(409)).body.code).toBe('already_linked');
    await link('u-kam', KAMRAN).expect(200);
    expect(await openAlerts('unlinked_user')).toHaveLength(0);

    const timeline = (await as(HIRA).get(`${API}/sales/leads/${lead.a}/activities`).expect(200)).body;
    expect(timeline).toMatchObject([{ kind: 'email_sent', source: 'apollo', summary: 'Email sent (Apollo)', actor: { empId: HIRA } }]);
    expect(await stage()).toBe('contacted'); // "the first email goes out through Apollo"
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 2 });
    // m3 went to someone who is not a lead: counted for Kamran, on no timeline
    expect(await metrics(KAMRAN)).toMatchObject({ emailsSent: 1 });
    // the reply moved no deal on lead b (it has none) and alerted its owner
    const replies = await notificationsOf(HIRA, 'sales_reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ title: 'Reply from Omar Farooq', link: `/sales/leads/${lead.b}` });
    await flush();
    const tracked = await prisma.activityEvent.findMany({ where: { employeeId: ids[HIRA], source: 'apollo' } });
    expect(tracked.map((e) => e.action).sort()).toEqual(['call', 'email_sent', 'email_sent', 'reply']);
  });

  it('running the sync again counts nothing twice, and a linked person\'s new Apollo contact becomes their lead once', async () => {
    const before = await prisma.integrationItem.count({ where: { kind: { not: 'new_contact' } } });
    expect(await syncNow('apollo')).toMatchObject({ result: 'ok', items: 0 });
    expect(await syncNow('apollo')).toMatchObject({ result: 'ok', items: 0 });
    expect(await prisma.integrationItem.count({ where: { kind: { not: 'new_contact' } } })).toBe(before);
    const imported = await prisma.salesLead.findMany({ where: { emailNormalized: 'new@fresh-m16.test' } });
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({ ownerId: ids[HIRA], source: 'apollo', createdBy: ids[HIRA] });
    // and the audit log says the sync did it, on whose behalf
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'integrations.lead.imported' } });
    expect(entry).toMatchObject({ actorId: null, targetId: imported[0].id, details: { source: 'apollo', onBehalfOf: HIRA } });
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 2 });
  });

  it('a reply moves the deal to Replied, and an unsubscribe goes on the do-not-contact list', async () => {
    tools.apollo.delivered.push(apolloEmail('m4', 'u-hira', 'ayesha@a-m16.test', 0.75, { replied: true }));
    tools.apollo.unsubscribed = [apolloEmail('m1', 'u-hira', 'ayesha@a-m16.test', 0.5)];
    expect(await syncNow('apollo')).toMatchObject({ result: 'ok', items: 2 });
    expect(await stage()).toBe('replied');
    expect((await prisma.salesLead.findUniqueOrThrow({ where: { id: lead.a } })).dncAt).not.toBeNull();
    const entries = await prisma.salesDncEntry.findMany({ where: { source: 'apollo' } });
    expect(entries).toMatchObject([{ createdBy: null, maskedEmail: 'a***@a-m16.test' }]);
    expect((await as(HIRA).post(`${API}/sales/leads/${lead.a}/activities`).send({ kind: 'email_sent', summary: 'Following up' }).expect(409)).body.code).toBe('do_not_contact');
    expect(await syncNow('apollo')).toMatchObject({ items: 0 });
    expect(await prisma.salesDncEntry.count({ where: { source: 'apollo' } })).toBe(1);
  });
});

describe('M16 outreach mailboxes', () => {
  let boxId = '';
  const add = (who: string, body: Record<string, unknown>) => as(who).post(`${API}/integrations/mailboxes`).send(body);

  it('adding one needs "confirm again"; the password never comes back; a mail server must be a public name', async () => {
    const body = { address: 'Hira@Aceva-Mail.test', imapHost: 'imap.hostinger.com', password: mail.password, ownerEmpId: HIRA };
    expect((await add(DIRECTOR, body).expect(403)).body.code).toBe('step_up_required');
    for (const imapHost of ['localhost', '127.0.0.1', '10.0.0.5', 'mail', 'db.internal', 'imap.example.com:25']) await add(CTO, { ...body, imapHost }).expect(400);
    const created = (await add(CTO, body).expect(201)).body;
    boxId = created.id;
    expect(created).toMatchObject({ address: MAILBOX, domain: 'aceva-mail.test', owner: { empId: HIRA } });
    expect(JSON.stringify(created)).not.toContain(mail.password);
    expect((await prisma.integrationMailbox.findUniqueOrThrow({ where: { id: boxId } })).secretEnc).not.toContain(mail.password);
    expect((await add(CTO, body).expect(409)).body.code).toBe('mailbox_exists');
  });

  it('is turned on after a successful test, and an email both tools saw counts once', async () => {
    expect((await as(CTO).patch(`${API}/integrations/mailboxes`).send({ status: 'on' }).expect(409)).body.code).toBe('test_first');
    expect((await as(CTO).post(`${API}/integrations/mailboxes/${boxId}/test`).expect(200)).body).toMatchObject({ ok: true });
    await as(CTO).patch(`${API}/integrations/mailboxes`).send({ status: 'on' }).expect(200);

    const message = (uid: number, from: string, to: string, subject: string, fraction: number) => ({ uid, from, to, subject, date: at(fraction), messageId: `<${uid}-${to}>`, body: SECRET_TEXT });
    mail.sent = [
      // m2 again, as the mailbox saw it a few seconds later
      { ...message(1, MAILBOX, 'omar@b-m16.test', 'Our offer', 0.6), date: new Date(at(0.6).getTime() + 20_000) },
      // sent outside Apollo
      message(2, MAILBOX, 'sana@c-m16.test', 'Hello Sana', 0.65),
    ];
    mail.inbox = [
      message(11, 'MAILER-DAEMON@mx.test', MAILBOX, 'Undelivered Mail Returned to Sender', 0.66),
      message(12, 'news@letters.test', MAILBOX, 'This week in business', 0.67),
      message(13, 'Sana <sana@c-m16.test>', MAILBOX, 'A question about pricing', 0.68),
    ];
    const run = await syncNow('mailboxes');
    expect(run).toMatchObject({ result: 'ok', items: 4, duplicates: 1, unmatched: 0 });
    // m1, m2, m4 (Apollo) and the one sent outside Apollo; the mailbox's copy of m2 is not counted again
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 4 });
    const sana = (await as(HIRA).get(`${API}/sales/leads/${lead.c}/activities`).expect(200)).body;
    expect(sana.map((a: { kind: string; source: string }) => [a.kind, a.source])).toEqual([
      ['reply', 'mailbox'],
      ['email_sent', 'mailbox'],
    ]);
    expect(await syncNow('mailboxes')).toMatchObject({ items: 0 });
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 4 });
  });

  it('a hand-logged email the tools already counted is not counted twice; another one is', async () => {
    await as(HIRA).post(`${API}/sales/leads/${lead.c}/activities`).send({ kind: 'email_sent', summary: 'The same email, typed in' }).expect(201);
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 4 });
    const importedId = (await prisma.salesLead.findFirstOrThrow({ where: { emailNormalized: 'new@fresh-m16.test' } })).id;
    await as(HIRA).post(`${API}/sales/leads/${importedId}/activities`).send({ kind: 'email_sent', summary: 'Sent from my phone' }).expect(201);
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 5 });
  });

  it('only reads headers, and shows the bounce rate with an alert to the sales manager over 3%', async () => {
    for (const command of mail.commands.filter((c) => c.includes('FETCH'))) expect(command).toContain('BODY.PEEK[HEADER.FIELDS (FROM TO DATE SUBJECT MESSAGE-ID)]');
    expect(mail.commands.some((c) => /STORE|DELETE|EXPUNGE|APPEND|SELECT /.test(c))).toBe(false);
    const view = (await as(CTO).get(`${API}/integrations/mailboxes`).expect(200)).body;
    expect(view.mailboxes).toMatchObject([{ address: MAILBOX, sentToday: 4, bouncesToday: 1, bounceRateTodayPct: 25, overLimit: true }]);
    expect(view.domains).toMatchObject([{ domain: 'aceva-mail.test', overLimit: true }]);
    expect((await openAlerts('bounce_rate')).map((a) => a.subject)).toContain(MAILBOX);
    expect((await notificationsOf(DIRECTOR, 'sales_tool_problem')).some((n) => n.title.includes(MAILBOX))).toBe(true);
    await as(CTO).patch(`${API}/integrations/mailboxes/${boxId}`).send({ paused: true }).expect(200);
    await t.app.get(IntegrationAlertsService).evaluate();
    expect((await openAlerts('bounce_rate')).map((a) => a.subject)).not.toContain(MAILBOX);
    await as(CTO).patch(`${API}/integrations/mailboxes/${boxId}`).send({ paused: false }).expect(200);
  });

  it('a mailbox that cannot be read fails the run without losing anything', async () => {
    mail.down = true;
    const run = await syncNow('mailboxes');
    expect(run).toMatchObject({ result: 'retrying', attempt: 1 });
    expect(run.error).toContain('1 of 1 mailbox(es) could not be read');
    mail.down = false;
    expect(await syncNow('mailboxes')).toMatchObject({ result: 'ok', items: 0 });
  });
});

describe('M16 forged, foreign and stray mail', () => {
  const stray = (uid: number, from: string, to: string, subject: string, date: Date) => ({ uid, from, to, subject, date, messageId: `<stray-${uid}>` });

  it('mail dated in the future is ignored (it would count later and keep a lead from being archived)', async () => {
    const before = (await prisma.salesLead.findUniqueOrThrow({ where: { id: lead.b } })).lastActivityAt;
    mail.inbox.push(stray(20, 'omar@b-m16.test', MAILBOX, 'Re: later', new Date(Date.now() + 3_650 * 86_400_000)));
    expect(await syncNow('mailboxes')).toMatchObject({ result: 'ok', items: 0 });
    expect((await prisma.salesLead.findUniqueOrThrow({ where: { id: lead.b } })).lastActivityAt).toEqual(before);
  });

  it('mail from the mailbox to somebody who is not a lead is recorded but does not count toward the target', async () => {
    mail.sent.push(stray(30, MAILBOX, 'friend@gmail-m16.test', 'Hello friend', at(0.8)));
    expect(await syncNow('mailboxes')).toMatchObject({ items: 1 });
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 5 });
  });

  it('work on a lead somebody else owns is counted but never touches that lead', async () => {
    const dealK = (
      await as(KAMRAN)
        .post(`${API}/sales/deals`)
        .send({ leadId: lead.k, service: 'website', value: '500.00', currency: 'PKR', expectedClose: addDays(today, 30), nextStep: 'Write to them', nextStepDate: today })
        .expect(201)
    ).body.id;
    tools.apollo.delivered.push(apolloEmail('m9', 'u-hira', 'lena@k-m16.test', 0.8, { replied: true }));
    expect(await syncNow('apollo')).toMatchObject({ result: 'ok', items: 2 });
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 6 }); // Apollo is the company's account: it counts
    expect(await prisma.salesActivity.count({ where: { leadId: lead.k, source: 'apollo' } })).toBe(0);
    expect((await prisma.salesDeal.findUniqueOrThrow({ where: { id: dealK } })).stage).toBe('new');
    expect(await notificationsOf(KAMRAN, 'sales_reply')).toHaveLength(0);
    const items = await prisma.integrationItem.findMany({ where: { externalId: { startsWith: 'msg:m9:' } } });
    expect(items.map((i) => [i.employeeId, i.leadId])).toEqual([[ids[HIRA], null], [ids[HIRA], null]]);
    await flush();
    expect(await prisma.activityEvent.count({ where: { employeeId: ids[HIRA], target: 'Lena Park', source: 'apollo' } })).toBe(0);
    // the same from their own mailbox: a colleague's lead is still a lead, so the email counts and the lead is untouched
    mail.sent.push(stray(31, MAILBOX, 'lena@k-m16.test', 'Hello Lena', at(0.9)));
    expect(await syncNow('mailboxes')).toMatchObject({ items: 1 });
    expect(await metrics(HIRA)).toMatchObject({ emailsSent: 7 });
    expect(await prisma.salesActivity.count({ where: { leadId: lead.k, source: 'mailbox' } })).toBe(0);
  });
});

describe('M16 MillionVerifier', () => {
  const verify = (who: string, leadIds?: string[]) => as(who).post(`${API}/sales/leads/verify`).send(leadIds ? { leadIds } : {});

  it('is refused until connected', async () => {
    expect((await verify(HIRA, [lead.b]).expect(409)).body.code).toBe('tool_not_connected');
    await t.stepUp(DIRECTOR);
    await as(DIRECTOR).post(`${API}/integrations/millionverifier/key`).send({ apiKey: tools.millionVerifier.key }).expect(200);
    expect((await as(DIRECTOR).post(`${API}/integrations/millionverifier/test`).expect(200)).body.canRead[0]).toBe('5000 credits on the account');
    await as(DIRECTOR).patch(`${API}/integrations/millionverifier`).send({ status: 'on' }).expect(200);
    expect((await metrics(HIRA)).emailsChecked).toBe(0); // measured from today
  });

  it('checks only the caller\'s leads, saves each result with who asked, and spends one credit each', async () => {
    tools.millionVerifier.results.set('sana@c-m16.test', 'invalid');
    const preview = (await as(HIRA).post(`${API}/sales/leads/verify/preview`).send({ leadIds: [lead.b, lead.c, lead.k] }).expect(200)).body;
    expect(preview).toMatchObject({ connected: true, toCheck: 2, creditsNeeded: 2, notAllowed: 1, skippedRecent: 0, creditsLeft: 5000 });
    const result = (await verify(HIRA, [lead.b, lead.c, lead.k]).expect(200)).body;
    expect(result).toMatchObject({ checked: 2, creditsUsed: 2, creditsLeft: 4998, notAllowed: 1, failed: 0, stopped: null, results: { valid: 1, invalid: 1, catch_all: 0, unknown: 0 } });
    expect((await prisma.salesLead.findUniqueOrThrow({ where: { id: lead.c } })).emailCheck).toBe('invalid');
    expect((await prisma.salesLead.findUniqueOrThrow({ where: { id: lead.k } })).emailCheck).toBe('unchecked');
    const checks = await prisma.integrationEmailCheck.findMany();
    expect(checks).toHaveLength(2);
    expect(checks.every((c) => c.requestedById === ids[HIRA] && /^[0-9a-f]{64}$/.test(c.emailHash))).toBe(true);
    expect((await metrics(HIRA)).emailsChecked).toBe(2);
    expect(await prisma.salesActivity.count({ where: { source: 'millionverifier', kind: 'email_check' } })).toBe(2);
    // only the address itself went out
    const sentOut = tools.requests.filter((r) => r.url.hostname === 'api.millionverifier.com' && r.url.searchParams.has('email'));
    expect(sentOut.map((r) => [...r.url.searchParams.keys()].sort())).toEqual([['api', 'email', 'timeout'], ['api', 'email', 'timeout']]);
  });

  it('does not check an address again within 90 days', async () => {
    const credits = tools.millionVerifier.credits;
    expect((await verify(HIRA, [lead.b, lead.c]).expect(200)).body).toMatchObject({ checked: 0, skippedRecent: 2, creditsUsed: 0 });
    expect(tools.millionVerifier.credits).toBe(credits);
    expect((await metrics(HIRA)).emailsChecked).toBe(2);
  });

  it('never pays for an address another server is checking right now', async () => {
    const email = 'held@d-m16.test';
    const id = (await as(HIRA).post(`${API}/sales/leads`).send({ source: 'linkedin', fullName: 'Held Lead', email }).expect(201)).body.id;
    const emailHash = t.app.get(CryptoService).keyedHash('email-check', email);
    await prisma.integrationCheckClaim.create({ data: { emailHash, claimedUntil: new Date(Date.now() + 60_000) } });
    const credits = tools.millionVerifier.credits;
    expect((await verify(HIRA, [id]).expect(200)).body).toMatchObject({ checked: 0, failed: 1, creditsUsed: 0 });
    expect(tools.millionVerifier.credits).toBe(credits);
    await prisma.integrationCheckClaim.deleteMany({ where: { emailHash } });
    // every address this run claimed was let go again
    expect(await prisma.integrationCheckClaim.count()).toBe(0);
  });

  it('stops when the credits run out, and alerts the sales manager and the Director below the level', async () => {
    tools.millionVerifier.credits = 0;
    expect((await verify(KAMRAN, [lead.k]).expect(200)).body).toMatchObject({ checked: 0, failed: 1, stopped: 'no_credits', creditsLeft: 0 });
    expect((await prisma.salesLead.findUniqueOrThrow({ where: { id: lead.k } })).emailCheck).toBe('unchecked');
    expect(await openAlerts('low_credits')).toHaveLength(1);
    tools.millionVerifier.credits = 9000;
    await syncNow('millionverifier');
    expect(await openAlerts('low_credits')).toHaveLength(0);
  });
});

describe('M16 "this count is wrong"', () => {
  it('each salesperson sees their own synced work and flags a count; the sales manager decides it', async () => {
    const mine = (await as(HIRA).get(`${API}/sales/tool-activity`).expect(200)).body;
    expect(mine).toMatchObject({ person: { empId: HIRA }, day: today, counts: { call: 1, email_check: 2, bounce: 1 } });
    expect(JSON.stringify(mine)).not.toContain(SECRET_TEXT);
    await as(KAMRAN).get(`${API}/sales/tool-activity?empId=${HIRA}`).expect(403);
    await as(DIRECTOR).get(`${API}/sales/tool-activity?empId=${HIRA}`).expect(200);

    const call = mine.items.find((i: { kind: string }) => i.kind === 'call');
    await as(KAMRAN).post(`${API}/sales/tool-activity/${call.id}/flag`).send({ reason: 'Not my item' }).expect(404);
    const flag = (await as(HIRA).post(`${API}/sales/tool-activity/${call.id}/flag`).send({ reason: 'That was a test call' }).expect(201)).body;
    expect(flag).toMatchObject({ resolution: null, canResolve: false });
    expect((await as(HIRA).post(`${API}/sales/tool-activity/${call.id}/flag`).send({ reason: 'Again please' }).expect(409)).body.code).toBe('already_flagged');
    await as(HIRA).post(`${API}/sales/tool-activity/flags/${flag.id}/resolve`).send({ resolution: 'excluded', note: 'My own decision' }).expect(403);
    await as(KAMRAN).post(`${API}/sales/tool-activity/flags/${flag.id}/resolve`).send({ resolution: 'excluded', note: 'Not a manager' }).expect(403);
    expect((await as(KAMRAN).get(`${API}/sales/tool-activity/flags`).expect(200)).body).toEqual([]);

    const waiting = (await as(DIRECTOR).get(`${API}/sales/tool-activity/flags`).expect(200)).body;
    expect(waiting).toMatchObject([{ id: flag.id, person: { empId: HIRA }, canResolve: true }]);
    const decided = (await as(DIRECTOR).post(`${API}/sales/tool-activity/flags/${flag.id}/resolve`).send({ resolution: 'excluded', note: 'Agreed, a test call' }).expect(200)).body;
    expect(decided).toMatchObject({ resolution: 'excluded', resolvedBy: { empId: DIRECTOR }, canResolve: false });
    const after = (await as(HIRA).get(`${API}/sales/tool-activity`).expect(200)).body;
    expect(after.counts.call).toBe(0);
    expect(after.items.find((i: { id: string }) => i.id === call.id)).toMatchObject({ excluded: true, flag: { status: 'resolved', resolution: 'excluded' } });
    await as(DIRECTOR).post(`${API}/sales/tool-activity/flags/${flag.id}/resolve`).send({ resolution: 'kept', note: 'Changed my mind' }).expect(409);
  });
});

describe('M16 when a tool does not answer', () => {
  it('tries again after 1, 5 and 15 minutes, alerts the CTO, says since when, and fills in once it works again', async () => {
    const sync = t.app.get(SyncService);
    const apollo = () => prisma.integrationConnection.findUniqueOrThrow({ where: { tool: 'apollo' } });
    const lastRun = () => prisma.integrationSyncRun.findFirstOrThrow({ where: { tool: 'apollo' }, orderBy: { startedAt: 'desc' } });
    const goodSync = (await apollo()).lastSuccessAt!;
    tools.apollo.down = true;
    expect(await syncNow('apollo')).toMatchObject({ result: 'retrying', attempt: 1, error: 'Apollo is not working right now' });
    for (const [minutes, result, attempt] of [[1, 'retrying', 2], [5, 'retrying', 3], [15, 'failed', 4]] as const) {
      t.clock.advance(minutes * 60_000 - 5_000);
      await sync.runDue();
      expect((await lastRun()).attempt).toBe(attempt - 1); // not yet due
      t.clock.advance(10_000);
      await sync.runDue();
      expect(await lastRun()).toMatchObject({ result, attempt, trigger: 'retry' });
    }
    expect(await openAlerts('sync_failed')).toHaveLength(1);
    expect((await notificationsOf(CTO, 'sales_tool_problem')).some((n) => n.title.startsWith('Apollo could not be synced'))).toBe(true);
    expect((await apollo()).lastSuccessAt).toEqual(goodSync);
    expect(await openAlerts('failing')).toHaveLength(0);
    t.clock.advance(45 * 60_000);
    await t.app.get(IntegrationAlertsService).evaluate();
    expect(await openAlerts('failing')).toMatchObject([{ tool: 'apollo' }]);

    tools.apollo.down = false;
    tools.apollo.delivered.push(apolloEmail('m5', 'u-hira', 'omar@b-m16.test', 0.9));
    t.clock.advance(16 * 60_000);
    await sync.runDue();
    expect(await lastRun()).toMatchObject({ result: 'ok', items: 1 });
    expect(await apollo()).toMatchObject({ attempt: 0, failingSince: null, lastError: null });
    expect(await openAlerts('sync_failed')).toHaveLength(0);
    expect(await openAlerts('failing')).toHaveLength(0);
    t.clock.reset();
  });

  it('deletes raw answers and the other side\'s addresses after 30 days', async () => {
    const sync = t.app.get(SyncService);
    t.clock.advance(31 * 86_400_000);
    const done = await sync.housekeeping();
    expect(done.raw).toBeGreaterThan(0);
    expect(done.addresses).toBeGreaterThan(0);
    expect(await prisma.integrationRawResponse.count()).toBe(0);
    expect(await prisma.integrationItem.count({ where: { contactEmail: { not: null } } })).toBe(0);
    t.clock.reset();
  });
});

describe('M16 history and database rules', () => {
  it('when a salesperson leaves, their links close and their history stays', async () => {
    const counted = await prisma.integrationItem.count({ where: { employeeId: ids[KAMRAN] } });
    await prisma.employee.update({ where: { id: ids[KAMRAN] }, data: { status: 'left' } });
    const event = { id: crypto.randomUUID(), type: 'employee.offboarded', version: 1, actor: 'system', occurredAt: new Date().toISOString(), payload: { empId: KAMRAN, lastWorkingDay: today, managerEmpId: DIRECTOR } } as OutboxEvent;
    await t.app.get(PrismaService).$transaction((tx) => t.app.get(ConnectionsService).onOffboarded(event, tx));
    const links = await prisma.integrationUserLink.findMany({ where: { employeeId: ids[KAMRAN] } });
    expect(links).toMatchObject([{ externalUserId: 'u-kam', closeReason: 'employee_left' }]);
    expect(await prisma.integrationItem.count({ where: { employeeId: ids[KAMRAN] } })).toBe(counted);
    expect((await openAlerts('unlinked_user')).map((a) => a.subject)).toEqual(['u-kam']);
  });

  it('turning off and removing need "confirm again" and tell the Director or the CTO', async () => {
    t.clock.advance(6 * 60_000); // the earlier "confirm again" has run out
    expect((await as(CTO).patch(`${API}/integrations/apollo`).send({ status: 'off' }).expect(403)).body.code).toBe('step_up_required');
    await as(CTO).delete(`${API}/integrations/apollo`).expect(403);
    await as(CTO).patch(`${API}/integrations/apollo`).send({ status: 'paused' }).expect(200);
    expect((await as(CTO).post(`${API}/integrations/apollo/sync-now`).expect(409)).body.code).toBe('paused');
    await t.stepUp(CTO);
    expect((await as(CTO).patch(`${API}/integrations/apollo`).send({ status: 'off' }).expect(200)).body.status).toBe('off');
    expect((await as(CTO).delete(`${API}/integrations/apollo`).expect(200)).body).toMatchObject({ status: 'not_connected', keyLast4: null });
    expect((await notificationsOf(DIRECTOR, 'security_alert')).some((n) => n.title.includes('turned off'))).toBe(true);
    await flush();
    const security = await prisma.activityEvent.findMany({ where: { module: 'Integrations', action: 'security' } });
    expect(security.length).toBeGreaterThanOrEqual(3);
    t.clock.reset();
  });

  it('the database keeps the records: no rewriting, no deleting, no deciding your own flag, no clear-text key', async () => {
    const item = await prisma.integrationItem.findFirstOrThrow({ where: { employeeId: { not: null } } });
    await expect(prisma.integrationItem.delete({ where: { id: item.id } })).rejects.toThrow(/integration_item_record/);
    await expect(prisma.integrationItem.update({ where: { id: item.id }, data: { externalId: 'changed' } })).rejects.toThrow(/integration_item_record/);
    await expect(prisma.integrationItem.update({ where: { id: item.id }, data: { employeeId: ids[CTO] } })).rejects.toThrow(/integration_item_record/);
    await expect(
      prisma.integrationItem.create({ data: { tool: item.tool, externalId: item.externalId, kind: item.kind, occurredAt: item.occurredAt } }),
    ).rejects.toThrow();
    const closed = await prisma.integrationUserLink.findFirstOrThrow({ where: { closedAt: { not: null } } });
    await expect(prisma.integrationUserLink.update({ where: { id: closed.id }, data: { closeReason: 'unlinked' } })).rejects.toThrow(/integration_link_history/);
    await expect(prisma.integrationUserLink.delete({ where: { id: closed.id } })).rejects.toThrow(/integration_link_history/);
    const own = await prisma.integrationCountFlag.create({ data: { itemId: item.id, flaggedById: ids[HIRA], reason: 'A reason', flaggedAt: new Date() } });
    await expect(prisma.integrationCountFlag.update({ where: { id: own.id }, data: { resolution: 'kept', resolvedById: ids[HIRA], resolvedAt: new Date(), note: 'Mine' } })).rejects.toThrow();
    await expect(prisma.integrationConnection.update({ where: { tool: 'millionverifier' }, data: { secretEnc: 'plain-key-in-clear' } })).rejects.toThrow();
    await expect(prisma.integrationConnection.update({ where: { tool: 'apollo' }, data: { enabled: true } })).rejects.toThrow();
  });
});
