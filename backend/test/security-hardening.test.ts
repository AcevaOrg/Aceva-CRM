import { Controller, Get, Header } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../src/access/access.types';
import { Public } from '../src/access/decorators';
import { API_CSP, DOCS_CSP } from '../src/app.setup';
import { AuthService, MAX_FAILED_PASSWORDS, MAX_UNFINISHED_SESSIONS, MAX_WRONG_CODES } from '../src/auth/auth.service';
import { LoginThrottleService } from '../src/auth/login-throttle.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { createEmployee } from './helpers/people';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Security hardening of the sign-in and the API: authenticator code guessing (per person, race-safe), the password change
 * on an unfinished login, account locks and the reset link, confirm-again on the administrator routes under /auth, and
 * the HTTP security headers.
 */

/** A route that sends its own headers, like the invoice and payslip HTML documents. */
@Controller('test-own-headers')
class OwnHeadersController {
  @Get()
  @Public()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
  @Header('Cache-Control', 'private, max-age=60')
  page() {
    return '<p>A document</p>';
  }
}

const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const SALES2 = 'ACV-0012';
const WRONG_CODE = '000000';

let t: TestApp;
let prisma: PrismaClient;
let auth: AuthService;

beforeAll(async () => {
  t = await createTestApp({ extraControllers: [OwnHeadersController] });
  prisma = createTestPrisma();
  await t.ensureFixtures();
  auth = t.app.get(AuthService);
});
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

const server = () => t.app.getHttpServer();
const cookieOf = (res: request.Response): string => {
  const header = (res.headers['set-cookie'] as unknown as string[] | undefined)?.find((c) => c.startsWith('aceva_session='));
  if (!header) throw new Error('no session cookie in the response');
  return header.split(';')[0];
};
type Headers = { Cookie: string; 'X-CSRF-Token': string };
const verify = (headers: Headers, code: string) => request(server()).post('/api/v1/auth/2fa/verify').set(headers).send({ code });
const me = (headers: Headers) => request(server()).get('/api/v1/auth/me').set(headers);
const codeFailures = (employeeId: string) => prisma.loginAttempt.count({ where: { employeeId, failureReason: 'two_factor_failed' } });

let people = 0;
/** A new person who must use two-step login (Finance duty), with the authenticator already set up through the helper. */
async function codePerson(name: string): Promise<{ id: string; empId: string; password: string }> {
  const person = await createEmployee(prisma, { name: `${name} ${++people}` });
  const duty = await prisma.duty.findUniqueOrThrow({ where: { key: 'finance' }, select: { id: true } });
  await prisma.employeeDuty.create({ data: { employeeId: person.id, dutyId: duty.id, reason: 'Test fixture' } });
  const password = 'Code-Person-Pass-1';
  await auth.provisionCredential(person.id, null, password);
  await prisma.credential.update({ where: { employeeId: person.id }, data: { mustChangePassword: false } });
  await t.signIn(person.empId, { password }); // sets up the authenticator; the helper keeps its secret
  return { ...person, password };
}

/** A password-only login that stops at "enter your code". */
async function halfLogin(empId: string, password: string): Promise<Headers> {
  const res = await t.rawLogin({ empId, password }).expect(200);
  expect(res.body.status).toBe('2fa_required');
  return { Cookie: cookieOf(res), 'X-CSRF-Token': res.body.csrfToken as string };
}

/** A person with a password login (no two-step login), optionally with an official email. */
async function passwordPerson(name: string, options: { officialEmail?: string | null; reportsToEmpId?: string } = {}) {
  const person = await createEmployee(prisma, { name: `${name} ${++people}`, officialEmail: options.officialEmail ?? null, reportsToEmpId: options.reportsToEmpId });
  const password = 'Password-Person-1';
  await auth.provisionCredential(person.id, null, password);
  await prisma.credential.update({ where: { employeeId: person.id }, data: { mustChangePassword: false } });
  return { ...person, password };
}

const lockByWrongPasswords = async (empId: string) => {
  for (let i = 0; i < MAX_FAILED_PASSWORDS; i++) await t.rawLogin({ empId, password: `Wrong-guess-${i}-xxxx` }).expect(200);
};

async function actorOf(empId: string): Promise<Actor> {
  const e = await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true, empId: true, fullName: true, level: { select: { number: true } }, role: { select: { key: true } } } });
  return { id: e.id, empId: e.empId, fullName: e.fullName, levelNumber: e.level.number, roleKey: e.role.key };
}

describe('authenticator codes: counted per person, checked one at a time, refused before checking at the limit', () => {
  it('parallel guesses from several half-finished logins never get past five, every unfinished login ends, a finished one stays', async () => {
    const p = await codePerson('Guess Target');
    const a = await halfLogin(p.empId, p.password);
    const b = await halfLogin(p.empId, p.password);
    const finished = await t.signIn(p.empId, { password: p.password });

    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => verify(i % 2 ? a : b, WRONG_CODE)));
    // 400 wrong, 429 another check was running, 403 the limit, 401 the login had already been ended by the limit
    for (const r of burst) expect([400, 401, 403, 429], JSON.stringify(r.body)).toContain(r.status);
    // keep guessing one at a time until the server stops answering
    for (let i = 0; i < 2 * MAX_WRONG_CODES; i++) {
      const r = await verify(a, WRONG_CODE);
      if (r.status !== 400 && r.status !== 429) break;
    }
    expect(await codeFailures(p.id)).toBe(MAX_WRONG_CODES); // never more checks than the limit
    await me(a).expect(401);
    await me(b).expect(401);
    const ended = await prisma.session.findMany({ where: { employeeId: p.id, revokedReason: 'too_many_wrong_codes' } });
    expect(ended.length).toBeGreaterThanOrEqual(2);
    await finished.get('/api/v1/auth/me').expect(200); // a login that already gave its code is not affected
  });

  it('a new login waits until the 15 minutes have passed, without saying whether the password was right', async () => {
    const p = await codePerson('Blocked Login');
    const half = await halfLogin(p.empId, p.password);
    for (let i = 0; i < MAX_WRONG_CODES - 1; i++) await verify(half, WRONG_CODE).expect(400);
    expect((await verify(half, WRONG_CODE).expect(403)).body.code).toBe('too_many_wrong_codes');

    const right = await t.rawLogin({ empId: p.empId, password: p.password }).expect(200);
    const wrong = await t.rawLogin({ empId: p.empId, password: 'Not-the-password-1' }).expect(200);
    expect(right.body.status).toBe('rate_limited');
    expect(right.body.retryAfterSec).toBeGreaterThan(0);
    expect(right.headers['set-cookie']).toBeUndefined(); // no new half-finished login
    expect(wrong.body.status).toBe('rate_limited'); // the same answer for a wrong password
    expect((await prisma.credential.findUniqueOrThrow({ where: { employeeId: p.id } })).failedAttempts).toBe(0); // not even counted
    expect(await codeFailures(p.id)).toBe(MAX_WRONG_CODES); // and the waiting does not extend itself

    t.clock.advance(16 * 60_000);
    expect((await t.rawLogin({ empId: p.empId, password: p.password }).expect(200)).body.status).toBe('2fa_required');
  });

  it('at the limit even the right code is not looked at (step-up), and it is not used up', async () => {
    const p = await codePerson('Right Code Refused');
    const session = await t.signIn(p.empId, { password: p.password });
    const throttle = t.app.get(LoginThrottleService);
    const ip = t.freshIp();
    for (let i = 0; i < MAX_WRONG_CODES; i++) await throttle.record({ empIdAttempted: p.empId, employeeId: p.id, ip, userAgent: null, success: false, failureReason: 'two_factor_failed' });
    t.clock.advance(30_000); // a fresh code step, so the code below would be valid
    const before = await prisma.totpSecret.findUniqueOrThrow({ where: { employeeId: p.id } });

    const res = await session.post('/api/v1/auth/step-up').send({ password: p.password, code: t.codeFor(p.empId) });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('too_many_wrong_codes');
    expect((await prisma.totpSecret.findUniqueOrThrow({ where: { employeeId: p.id } })).lastUsedStep).toEqual(before.lastUsedStep);
    expect(await codeFailures(p.id)).toBe(MAX_WRONG_CODES);
    await session.get('/api/v1/auth/me').expect(401);
  });

  it(`keeps at most ${MAX_UNFINISHED_SESSIONS} half-finished logins per person: older ones end`, async () => {
    const p = await codePerson('Many Tabs');
    const logins: Headers[] = [];
    for (let i = 0; i < MAX_UNFINISHED_SESSIONS + 2; i++) logins.push(await halfLogin(p.empId, p.password));
    for (const old of logins.slice(0, 2)) await me(old).expect(401);
    for (const recent of logins.slice(2)) await me(recent).expect(200);
    expect(await prisma.session.count({ where: { employeeId: p.id, revokedAt: null, twoFactorVerifiedAt: null } })).toBe(MAX_UNFINISHED_SESSIONS);
  });
});

describe('changing the password on an unfinished login', () => {
  it('is refused while the authenticator code is still to come, so the password alone cannot take over the account', async () => {
    const p = await codePerson('Code Step Change');
    const half = await halfLogin(p.empId, p.password);
    const finished = await t.signIn(p.empId, { password: p.password });
    const res = await request(server()).post('/api/v1/auth/password/change').set(half).send({ currentPassword: p.password, newPassword: 'Attacker-Choice-99' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'auth_incomplete', stage: '2fa_required' });
    await finished.get('/api/v1/auth/me').expect(200); // the owner's sessions were not ended
    expect((await t.rawLogin({ empId: p.empId, password: p.password }).expect(200)).body.status).toBe('2fa_required'); // unchanged
  });

  it('counts wrong current passwords like wrong logins: five lock the account, then nothing is answered', async () => {
    const p = await passwordPerson('Current Password Guess');
    const s = await t.signIn(p.empId, { password: p.password });
    const change = (currentPassword: string) => s.post('/api/v1/auth/password/change').send({ currentPassword, newPassword: 'Next-Password-001' });
    for (let i = 0; i < MAX_FAILED_PASSWORDS; i++) expect((await change(`Wrong-current-${i}x`).expect(400)).body.code).toBe('wrong_current_password');
    const credential = await prisma.credential.findUniqueOrThrow({ where: { employeeId: p.id } });
    expect(credential.lockedAt).not.toBeNull();
    expect(credential.failedAttempts).toBe(MAX_FAILED_PASSWORDS);
    expect((await change(p.password).expect(403)).body.code).toBe('account_locked'); // even the right one
    expect((await t.rawLogin({ empId: p.empId, password: p.password }).expect(200)).body.status).toBe('locked');
    expect(await prisma.loginAttempt.count({ where: { employeeId: p.id, success: false, failureReason: { in: ['invalid_credentials', 'locked'] } } })).toBeGreaterThanOrEqual(MAX_FAILED_PASSWORDS);
    expect(await prisma.auditLog.count({ where: { action: 'auth.account.locked', targetId: p.empId } })).toBe(1);
  });
});

describe('account locks and the emailed reset link', () => {
  const forgot = (empId: string) => request(server()).post('/api/v1/auth/password/forgot').set('X-Forwarded-For', t.freshIp()).send({ empId });
  const reset = (token: string, newPassword: string) => request(server()).post('/api/v1/auth/password/reset').send({ token, newPassword });
  const tokenFor = (email: string): string => {
    const token = t.mailer.lastTo(email)?.text.match(/reset-password\?token=([\w%.-]+)/)?.[1];
    if (!token) throw new Error(`no reset link sent to ${email}`);
    return decodeURIComponent(token);
  };
  const statusOf = async (empId: string, password: string) => (await t.rawLogin({ empId, password }).expect(200)).body.status as string;

  it('a completed reset ends a lock caused by wrong passwords (nobody can keep someone out for good)', async () => {
    const email = 'locked.by.strangers@acevatech.com';
    const p = await passwordPerson('Locked By Strangers', { officialEmail: email });
    await lockByWrongPasswords(p.empId);
    expect(await statusOf(p.empId, p.password)).toBe('locked');
    await forgot(p.empId).expect(200);
    await reset(tokenFor(email), 'After-Reset-Pass-1').expect(200);
    expect(await statusOf(p.empId, 'After-Reset-Pass-1')).toBe('ok');
    expect(await prisma.credential.findUniqueOrThrow({ where: { employeeId: p.id } })).toMatchObject({ lockedAt: null, failedAttempts: 0 });
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.account.unlocked', targetId: p.empId } });
    expect(entry.actorId).toBeNull();
    expect(entry.details).toMatchObject({ by: 'password_reset' });
  });

  it('a reset does not undo a lock an administrator set, also one set over a lock from wrong passwords', async () => {
    const director = await actorOf(DIRECTOR);
    const client = { ip: '127.0.0.1', userAgent: 'test' };

    const deliberateEmail = 'deliberately.locked@acevatech.com';
    const deliberate = await passwordPerson('Deliberately Locked', { officialEmail: deliberateEmail });
    await auth.lockAccount(director, deliberate, 'Under investigation', client);
    await forgot(deliberate.empId).expect(200);
    await reset(tokenFor(deliberateEmail), 'After-Reset-Pass-2').expect(200);
    expect(await statusOf(deliberate.empId, 'After-Reset-Pass-2')).toBe('locked');

    const bothEmail = 'locked.twice@acevatech.com';
    const both = await passwordPerson('Locked Twice', { officialEmail: bothEmail });
    await lockByWrongPasswords(both.empId);
    await expect(auth.lockAccount(director, both, 'Locked on purpose after the alert', client)).resolves.toMatchObject({ ended: expect.any(Number) });
    await forgot(both.empId).expect(200);
    await reset(tokenFor(bothEmail), 'After-Reset-Pass-3').expect(200);
    expect(await statusOf(both.empId, 'After-Reset-Pass-3')).toBe('locked');
    const again = await auth.lockAccount(director, both, 'Again', client).then(() => 0, (e: { getStatus?: () => number }) => e.getStatus?.());
    expect(again).toBe(409); // already locked on purpose
  });

  it('a reset does not reopen a disabled login (someone who has left)', async () => {
    const email = 'leaving.locked@acevatech.com';
    const p = await passwordPerson('Leaving Locked', { officialEmail: email });
    await forgot(p.empId).expect(200); // the link was sent while they still worked here
    await lockByWrongPasswords(p.empId);
    await auth.disableLogin(p.id, null);
    await reset(tokenFor(email), 'After-Reset-Pass-4').expect(200);
    const credential = await prisma.credential.findUniqueOrThrow({ where: { employeeId: p.id } });
    expect(credential.lockedAt).not.toBeNull();
    expect(credential.loginDisabledAt).not.toBeNull();
    expect(await statusOf(p.empId, 'After-Reset-Pass-4')).toBe('invalid');
  });
});

describe('administrator actions under /auth need a recent confirm-again', () => {
  it('unlock, force-logout and temporary password are refused without it (after the access check) and work with it', async () => {
    const target = await passwordPerson('Admin Target', { reportsToEmpId: DIRECTOR });
    await lockByWrongPasswords(target.empId);
    const director = await t.signIn(DIRECTOR);
    const url = (action: string) => `/api/v1/auth/employees/${target.empId}/${action}`;

    for (const action of ['unlock', 'force-logout', 'temporary-password']) {
      expect((await director.post(url(action)).send({ reason: 'Testing' }).expect(403)).body.code, action).toBe('step_up_required');
    }
    expect((await prisma.credential.findUniqueOrThrow({ where: { employeeId: target.id } })).lockedAt).not.toBeNull(); // nothing happened
    // someone outside their reach still just hears "no access"
    const cto = await t.signIn(CTO);
    expect((await cto.post(`/api/v1/auth/employees/${SALES2}/force-logout`).send({}).expect(403)).body.code).toBe('forbidden');

    await t.stepUp(director);
    await director.post(url('unlock')).send({ reason: 'Identity confirmed' }).expect(200);
    await director.post(url('force-logout')).send({ reason: 'Testing' }).expect(200);
    expect((await director.post(url('temporary-password')).send({ reason: 'No email' }).expect(200)).body.temporaryPassword).toEqual(expect.any(String));
  });
});

describe('HTTP security headers', () => {
  it('a JSON answer gets the strict policy, nosniff, no framing, no Referer and no caching', async () => {
    const res = await request(server()).get('/api/v1/health').expect(200);
    expect(res.headers['content-security-policy']).toBe(API_CSP);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['strict-transport-security']).toBeUndefined(); // production only
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('an authenticated answer (with the CSRF token) is not cached either', async () => {
    const p = await passwordPerson('Header Check');
    const s = await t.signIn(p.empId, { password: p.password });
    expect((await s.get('/api/v1/auth/me').expect(200)).headers['cache-control']).toBe('no-store');
  });

  it('a route that sends its own policy and caching (the HTML documents) keeps them', async () => {
    const res = await request(server()).get('/api/v1/test-own-headers').expect(200);
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(res.headers['cache-control']).toBe('private, max-age=60');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('the documentation (served outside production) gets a policy that lets its own scripts run', async () => {
    const page = await request(server()).get('/api/docs');
    expect(page.headers['content-security-policy']).toBe(DOCS_CSP);
    const json = await request(server()).get('/api/docs-json').expect(200);
    expect(json.headers['content-security-policy']).toBe(DOCS_CSP);
  });
});
