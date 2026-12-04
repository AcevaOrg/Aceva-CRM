import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLOCK_AFTER_FAILURES, LoginThrottleService } from '../src/auth/login-throttle.service';
import { createTestApp, TEST_PASSWORD, type TestApp } from './helpers/app';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * The sign-in and forgot-password contract that the Postman collection docs/postman/aceva-auth-security.postman_collection.json
 * relies on (and docs/API.md documents): paths under /api/v1, an Emp-ID (not an email), a refused sign-in and a blocked
 * address reported as HTTP 200 with a status in the body, validation errors as 400, no session for any refusal.
 */
const SALES1 = 'ACV-0009';
const UNKNOWN = 'ACV-9999';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
}, 180000);
afterAll(async () => {
  await t.close();
  await resetTestDatabase();
}, 120000);

const server = () => t.app.getHttpServer();
const post = (path: string, body: unknown, ip = t.freshIp()) => request(server()).post(`/api/v1${path}`).set('X-Forwarded-For', ip).send(body as object);
const noCookie = (res: request.Response) => expect(res.headers['set-cookie']).toBeUndefined();

describe('the paths the old script guessed do not exist, the real ones do', () => {
  it('has no /api/auth/login or /api/auth/forgot-password (404), and answers on the real paths', async () => {
    expect((await request(server()).post('/api/auth/login').send({ empId: UNKNOWN, password: 'x' })).status).toBe(404);
    expect((await request(server()).post('/api/v1/auth/forgot-password').send({ empId: UNKNOWN })).status).toBe(404);
    expect((await post('/auth/login', { empId: UNKNOWN, password: 'Wrong-Password-123' })).status).toBe(200);
    expect((await post('/auth/password/forgot', { empId: UNKNOWN })).status).toBe(200);
  });
});

describe('sign in: a refusal is the same for everybody and gives no session', () => {
  it('an Emp-ID that is not an Emp-ID (injection-style text) is a 400 and never reaches the database', async () => {
    for (const empId of ["ACV-0001' OR '1'='1", "ACV-0001'; DROP TABLE employees; --", '1 OR 1=1', '" OR ""="', 'admin']) {
      const res = await post('/auth/login', { empId, password: 'x' });
      expect(res.status, empId).toBe(400);
      noCookie(res);
    }
  });

  it('injection-style text in the password is just a wrong password: 200, status "invalid", no session, no CSRF token', async () => {
    const res = await post('/auth/login', { empId: UNKNOWN, password: "' OR 1=1 --" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('invalid');
    expect(res.body.csrfToken).toBeUndefined();
    noCookie(res);
  });

  it('a wrong password is "invalid" in the body with HTTP 200 (never 401), whoever the Emp-ID belongs to', async () => {
    const unknownA = await post('/auth/login', { empId: UNKNOWN, password: 'Wrong-Password-123' });
    const unknownB = await post('/auth/login', { empId: 'ACV-9998', password: 'Wrong-Password-123' });
    const known = await post('/auth/login', { empId: SALES1, password: 'Wrong-Password-123' });
    for (const res of [unknownA, unknownB, known]) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'invalid' });
      noCookie(res);
    }
    // the text says nothing about what was wrong
    expect(JSON.stringify(unknownA.body).toLowerCase()).not.toMatch(/not found|does not exist|no such|unknown|wrong password|incorrect/);
  });

  it('the right password still works afterwards (the refusals above did not lock anything by mistake)', async () => {
    const res = await post('/auth/login', { empId: SALES1, password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

describe('forgot password: validation, and one answer for everybody', () => {
  it('answers 200 {sent: true} for a well-formed Emp-ID that does not exist, and the same for one that does', async () => {
    const unknown = await post('/auth/password/forgot', { empId: UNKNOWN });
    const known = await post('/auth/password/forgot', { empId: SALES1 });
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual({ sent: true });
    expect(known.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
  });

  it('refuses a wrong shape with 400: not an Emp-ID, an email, missing, empty, null, a number, a list', async () => {
    const bodies: unknown[] = [{ empId: 'not-an-emp-id' }, { empId: 'someone@example.com' }, {}, { empId: '' }, { empId: null }, { empId: 12345 }, { empId: ['ACV-0001'] }, { email: 'someone@example.com' }];
    for (const body of bodies) {
      const res = await post('/auth/password/forgot', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.sent).not.toBe(true);
    }
  });

  it('a very long value is refused or answered normally, never a server error', async () => {
    const huge = await post('/auth/password/forgot', { empId: 'ACV-' + 'a'.repeat(200_000) });
    expect([400, 413]).toContain(huge.status);
    const longDigits = await post('/auth/password/forgot', { empId: 'ACV-' + '9'.repeat(5000) });
    expect(longDigits.status).toBeLessThan(500);
    const longPassword = await post('/auth/login', { empId: UNKNOWN, password: 'x'.repeat(5000) });
    expect(longPassword.status).toBeLessThan(500);
  });

  it('has no GET route (404): nothing is sent or changed by opening the address', async () => {
    const res = await request(server()).get('/api/v1/auth/password/forgot').set('X-Forwarded-For', t.freshIp());
    expect([404, 405]).toContain(res.status);
    expect(res.body.sent).not.toBe(true);
  });
});

describe('rate limiting: a blocked address is told so in the body, with how long to wait', () => {
  it('after 15 failures from one address even the right password is turned away: 200, status "rate_limited", retryAfterSec, no session', async () => {
    const ip = t.freshIp();
    const throttle = t.app.get(LoginThrottleService);
    for (let i = 0; i < BLOCK_AFTER_FAILURES; i++) await throttle.record({ empIdAttempted: UNKNOWN, employeeId: null, ip, userAgent: null, success: false, failureReason: 'invalid_credentials' });
    for (const password of ['Wrong-Password-123', TEST_PASSWORD]) {
      const res = await post('/auth/login', { empId: SALES1, password }, ip);
      expect(res.status).toBe(200); // by design the sign-in answers in the body (docs/API.md), never 429
      expect(res.body.status).toBe('rate_limited');
      expect(res.body.retryAfterSec).toBeGreaterThan(0);
      expect(res.body.csrfToken).toBeUndefined();
      noCookie(res);
    }
    // another address is not affected
    expect((await post('/auth/login', { empId: SALES1, password: TEST_PASSWORD })).body.status).toBe('ok');
  });
});
