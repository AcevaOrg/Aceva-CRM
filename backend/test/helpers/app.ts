import { INestApplication, Type } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { generateSync } from 'otplib';
import request from 'supertest';
import { DEMO_EMPLOYEES } from '../../prisma/seed-data';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { Clock } from '../../src/common/clock';
import { Mailer } from '../../src/mail/mailer';
import { RedisService } from '../../src/redis/redis.service';
import { seedDevPasswords } from '../../prisma/seed-dev-passwords';
import { createFixtureStaff } from './people';
import { createTestPrisma } from './prisma';
import { testDatabaseUrl } from './env';
import { FakeClock, MemoryMailer } from './fakes';
import { switchOffBackgroundWork } from './quiet-env';

export { TEST_PASSWORD } from './reset-db';
import { TEST_PASSWORD } from './reset-db';

export interface Client {
  get: (url: string) => request.Test;
  post: (url: string) => request.Test;
  patch: (url: string) => request.Test;
  put: (url: string) => request.Test;
  delete: (url: string) => request.Test;
}

export interface TestApp {
  app: INestApplication;
  clock: FakeClock;
  mailer: MemoryMailer;
  /** The private folder where this test run keeps uploaded files. */
  storageRoot: string;
  /** A request made "as" a demo person with a real session. Call signInAll() first. */
  as: (empId: string | null) => Client;
  /** The test-only HR officer (not in the demo seed). Filled by signInAll() or ensureFixtures(). */
  fixtures: { HR: string };
  /** Creates the test-only HR officer (and a login for them) without signing anyone in. */
  ensureFixtures: () => Promise<void>;
  /** Creates the test-only HR officer, then logs every demo person and them in for real (password, and the authenticator code where 2FA is required). */
  signInAll: () => Promise<void>;
  /** A client with a real session: logs in with Emp-ID and password (and the authenticator code when needed). */
  signIn: (empId: string, options?: { password?: string; rememberMe?: boolean; ip?: string; userAgent?: string }) => Promise<SignedIn>;
  /** A raw login request from a chosen client address. */
  rawLogin: (body: Record<string, unknown>, options?: { ip?: string; userAgent?: string }) => request.Test;
  /** A fresh client address nobody has used yet. */
  freshIp: () => string;
  /** The current 6-digit code for a person whose authenticator was set up through signIn. */
  codeFor: (empId: string) => string;
  /**
   * "Confirm again": the real password and, where they use one, a fresh authenticator code. For a demo person signed in
   * by signInAll() (an Emp-ID), or for one session from signIn() (the client itself).
   */
  stepUp: (who: string | SignedIn) => Promise<void>;
  /** A raw request to the server, no identity at all. */
  anonymous: () => Client;
  close: () => Promise<void>;
}

export interface SignedIn extends Client {
  empId: string;
  cookie: string;
  csrfToken: string;
  /** The cookie header value only, for building custom requests. */
  headers: () => Record<string, string>;
}

function clientWith(app: INestApplication, apply: (r: request.Test, method: string) => request.Test): Client {
  const server = app.getHttpServer();
  return {
    get: (url) => apply(request(server).get(url), 'GET'),
    post: (url) => apply(request(server).post(url), 'POST'),
    patch: (url) => apply(request(server).patch(url), 'PATCH'),
    put: (url) => apply(request(server).put(url), 'PUT'),
    delete: (url) => apply(request(server).delete(url), 'DELETE'),
  };
}

/** Module 15.4: the do-not-contact key used by every automated test (32 bytes of 0x5a; test-only, not a secret). */
export const TEST_DNC_HMAC_KEY = Buffer.alloc(32, 0x5a).toString('base64');

/** Starts the real application (all modules) against the aceva_test database and Redis. */
export async function createTestApp(
  options: { extraControllers?: Type[]; overrides?: Array<{ provide: unknown; useValue: unknown }>; twoFactor?: 'on' | 'off'; activityOnlyWhenCheckedIn?: 'on' | 'off'; financeWorkflow?: 'manual' | 'classic' } = {},
): Promise<TestApp> {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.NODE_ENV = 'test';
  // Set every time: backend/.env may switch authenticator codes off on a developer's PC, and tests cover them on.
  process.env.TWO_FACTOR = options.twoFactor ?? 'on';
  // Activity is recorded only between check-in and check-out in real use. The module tests of other areas have people who never check in,
  // so tests run with the rule off unless a test asks for it (test/m4-on-the-clock.test.ts does).
  process.env.ACTIVITY_ONLY_WHEN_CHECKED_IN = options.activityOnlyWhenCheckedIn ?? 'off';
  // The earlier finance tests are about automatic postings and two-person approval; test/finance-manual.test.ts asks for
  // the manual workflow, which is what a real server runs.
  process.env.FINANCE_WORKFLOW = options.financeWorkflow ?? 'classic';
  // Tests never touch real session data. TEST_REDIS_PREFIX lets parallel test runs (one per development track, each with its
  // own TEST_DATABASE_URL) keep their sessions apart; the default is unchanged.
  process.env.REDIS_KEY_PREFIX = process.env.TEST_REDIS_PREFIX ?? 'aceva:test:';
  process.env.FILE_STORAGE_ROOT = mkdtempSync(join(tmpdir(), 'aceva-private-'));
  process.env.TRUST_PROXY = '1'; // tests choose the client address with X-Forwarded-For
  // Module 4: tests deliver outbox events and build daily summaries themselves (OutboxDispatcher.tick(),
  // ActivitySummaryService.buildDay()), so nothing runs in the background while a test looks at the tables.
  switchOffBackgroundWork();
  // The local city list for tests (documentation address ranges, never used by freshIp()): 192.0.2.x is "Karachi",
  // 198.51.100.x is "Lahore". No outside GeoIP service is ever called.
  process.env.GEOIP_RANGES = '192.0.2.0/24=Karachi; 198.51.100.0/24=Lahore';
  // Module 15.4: a fixed, test-only key for the do-not-contact list's keyed hash (never a real secret).
  process.env.SALES_DNC_HMAC_KEY = TEST_DNC_HMAC_KEY;
  process.env.SALES_DNC_HMAC_KEY_ID = 'test';

  const clock = new FakeClock();
  const mailer = new MemoryMailer();
  let builder = Test.createTestingModule({ imports: [AppModule], controllers: options.extraControllers ?? [] })
    .overrideProvider(Clock)
    .useValue(clock)
    .overrideProvider(Mailer)
    .useValue(mailer);
  // A test may replace a provider (for example a fake port while the real module is still being built).
  for (const o of options.overrides ?? []) builder = builder.overrideProvider(o.provide).useValue(o.useValue);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();

  const secrets = new Map<string, string>(); // authenticator secrets created by signIn
  const lastStep = new Map<string, number>(); // a code may be used once per 30-second step
  const codeFor = (empId: string): string => {
    const secret = secrets.get(empId);
    if (!secret) throw new Error(`No authenticator secret known for ${empId}`);
    return generateSync({ secret, epoch: clock.now().getTime() / 1000 });
  };
  /**
   * The server accepts a code only when its 30-second step is NEWER than the last one this person used. So before a code
   * is used, move the test clock past that step. It can be the same step, or an older one: codes used while the clock was
   * ahead stay used after a test calls clock.reset(), which is easy to hit when password hashing is fast (as in CI).
   */
  const takeCode = (empId: string): string => {
    const step = () => Math.floor(clock.now().getTime() / 30_000);
    const last = lastStep.get(empId);
    if (last !== undefined && step() <= last) clock.advance((last - step() + 1) * 30_000);
    lastStep.set(empId, step());
    return codeFor(empId);
  };

  // Clean out any session data left in Redis by an earlier run.
  const redis = app.get(RedisService);
  if (redis.isReady) {
    const keys = await redis.client.keys(`${redis.prefix}*`);
    if (keys.length) await redis.client.del(...keys);
  }

  let ipCounter = 0;
  const freshIp = () => {
    ipCounter++;
    return `10.${(Date.now() >> 4) % 250}.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  };
  const rawLogin: TestApp['rawLogin'] = (body, opts = {}) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', opts.ip ?? freshIp())
      .set('User-Agent', opts.userAgent ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36')
      .send(body);

  const signIn: TestApp['signIn'] = async (empId, opts = {}) => {
    const password = opts.password ?? TEST_PASSWORD;
    const login = await rawLogin({ empId, password, rememberMe: opts.rememberMe }, { ip: opts.ip, userAgent: opts.userAgent });
    if (login.status !== 200) throw new Error(`Login for ${empId} failed: ${login.status} ${JSON.stringify(login.body)}`);
    const cookieHeader = (login.headers['set-cookie'] as unknown as string[] | undefined)?.find((c) => c.startsWith('aceva_session='));
    if (!cookieHeader) throw new Error(`Login for ${empId} gave no session cookie (status ${login.body.status})`);
    const cookie = cookieHeader.split(';')[0];
    const csrfToken: string = login.body.csrfToken;
    let status: string = login.body.status;

    const headers = () => ({ Cookie: cookie, 'X-CSRF-Token': csrfToken });
    const apply = (r: request.Test) => r.set(headers());
    const client = clientWith(app, apply);

    if (status === '2fa_setup_required') {
      const setup = await client.post('/api/v1/auth/2fa/setup').expect(200);
      secrets.set(empId, setup.body.secret);
      status = '2fa_required';
    }
    if (status === '2fa_required') {
      await client.post('/api/v1/auth/2fa/verify').send({ code: takeCode(empId) }).expect(200);
      status = 'ok';
    }
    if (status !== 'ok') throw new Error(`Login for ${empId} ended in "${status}"`);
    return { ...client, empId, cookie, csrfToken, headers };
  };

  const personas = new Map<string, SignedIn>();
  const fixtures = { HR: '' };
  const ensureFixtures = async () => {
    const prisma = createTestPrisma();
    try {
      Object.assign(fixtures, await createFixtureStaff(prisma));
      await seedDevPasswords(prisma, TEST_PASSWORD);
    } finally {
      await prisma.$disconnect();
    }
  };
  const signInAll = async () => {
    await ensureFixtures();
    const everyone = [...DEMO_EMPLOYEES.map((p) => p.empId), fixtures.HR];
    for (const empId of everyone) personas.set(empId, await signIn(empId));
  };

  return {
    app,
    clock,
    mailer,
    storageRoot: process.env.FILE_STORAGE_ROOT!,
    signIn,
    rawLogin,
    freshIp,
    codeFor,
    fixtures,
    ensureFixtures,
    signInAll,
    as: (empId) => {
      if (!empId) return clientWith(app, (r) => r);
      const person = personas.get(empId);
      if (!person) throw new Error(`${empId} is not logged in: call signInAll() in beforeAll`);
      return person;
    },
    stepUp: async (who) => {
      const empId = typeof who === 'string' ? who : who.empId;
      const person = typeof who === 'string' ? personas.get(who) : who;
      if (!person) throw new Error(`${empId} is not logged in: call signInAll() in beforeAll`);
      const body: { password: string; code?: string } = { password: TEST_PASSWORD };
      if (secrets.has(empId)) body.code = takeCode(empId);
      await person.post('/api/v1/auth/step-up').send(body).expect(200);
    },
    anonymous: () => clientWith(app, (r) => r),
    close: () => app.close(),
  };
}
