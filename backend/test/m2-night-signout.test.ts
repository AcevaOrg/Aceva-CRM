import { createHash } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Authenticated, FinanceScreen } from '../src/access/decorators';
import { SessionHooks, type AttendanceSessionHook } from '../src/auth/session/session-hooks';
import { SessionService } from '../src/auth/session/session.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { RedisService } from '../src/redis/redis.service';
import { createTestApp, TEST_PASSWORD, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Attendance plan D2 (section 7.7, AC5) and the session hooks of 7.6 (AC4.6, 4.7, 4.13, 4.15):
 *  - a person who is checked in (the web session is "on the clock") keeps working past 2:00 AM; a person who is not is signed
 *    out at 2:00 AM as before; the 12-hour and idle limits apply to everyone;
 *  - new sign-ins store exactly 12 hours, and the database refuses more;
 *  - sign-in asks the attendance module (through SessionHooks) whether the person is still checked in; an idle ending asks it
 *    to close an idle attendance session; a clicked logout does not.
 * The attendance module itself is replaced by a fake hook here, so these tests depend only on the session code.
 */

/** A finance screen: 10 minutes of inactivity ends the session here (30 minutes elsewhere). */
@Controller('test-night-finance')
class NightFinanceScreenController {
  @Get()
  @Authenticated()
  @FinanceScreen()
  screen() {
    return { ok: true };
  }
}

const SALES1 = 'ACV-0009';
const SALES2 = 'ACV-0012';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';

/** Stands in for the attendance module's idle service: records every call and answers from `open`. */
class FakeAttendanceHook implements AttendanceSessionHook {
  readonly calls: Array<{ employeeId: string; liveSessionsAtCall: number }> = [];
  readonly open = new Set<string>();
  readonly openChecks: string[] = [];
  failing = false;

  constructor(private readonly prisma: PrismaClient) {}

  async closeIfIdle(employeeId: string): Promise<{ open: boolean }> {
    const liveSessionsAtCall = await this.prisma.session.count({ where: { employeeId, revokedAt: null } });
    this.calls.push({ employeeId, liveSessionsAtCall });
    if (this.failing) throw new Error('attendance is down');
    return { open: this.open.has(employeeId) };
  }

  /** The truth the 2:00 AM rule asks for (security finding M2): an open attendance session right now. */
  async hasOpenSession(employeeId: string): Promise<boolean> {
    this.openChecks.push(employeeId);
    if (this.failing) throw new Error('attendance is down');
    return this.open.has(employeeId);
  }

  callsFor(employeeId: string) {
    return this.calls.filter((c) => c.employeeId === employeeId);
  }

  clear(): void {
    this.calls.length = 0;
    this.openChecks.length = 0;
    this.open.clear();
    this.failing = false;
  }
}

let t: TestApp;
let prisma: PrismaClient;
let redis: RedisService;
let sessions: SessionService;
let hook: FakeAttendanceHook;
const ids = new Map<string, string>();

beforeAll(async () => {
  t = await createTestApp({ extraControllers: [NightFinanceScreenController] });
  prisma = createTestPrisma();
  await t.ensureFixtures();
  redis = t.app.get(RedisService);
  sessions = t.app.get(SessionService);
  hook = new FakeAttendanceHook(prisma);
  // Registered after the app started, in place of whatever the attendance module registered (register() refuses a second
  // hook, so the test-only reset comes first).
  const hooks = t.app.get(SessionHooks);
  hooks.resetForTests();
  hooks.register(hook);
  for (const empId of [SALES1, SALES2, DEV1, DEV2, DEV3]) {
    ids.set(empId, (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })).id);
  }
});
beforeEach(() => hook.clear());
afterEach(() => t.clock.reset());
afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

const MINUTE = 60_000;
const HOUR = 3_600_000;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const tokenOf = (cookie: string) => cookie.split('=')[1];
const redisKey = (cookie: string) => redis.key(`sess:${sha256(tokenOf(cookie))}`);
const get = (url: string, cookie: string) => request(t.app.getHttpServer()).get(url).set('Cookie', cookie);
const rowOf = (cookie: string) => prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(tokenOf(cookie)) } });
const cachedOf = async (cookie: string) => {
  const raw = await redis.client.get(redisKey(cookie));
  return raw ? (JSON.parse(raw) as { onTheClock?: boolean; lastActiveAt: number }) : null;
};
const idOf = (empId: string) => ids.get(empId)!;
/** A Pakistan wall-clock time (UTC+5) as a Date. */
const pkTime = (day: string, time: string) => new Date(`${day}T${time}:00.000+05:00`);
/** What a check-in does: the attendance session is open (the fake hook says so) and every web session is marked. */
async function checkIn(empId: string): Promise<void> {
  hook.open.add(idOf(empId));
  await sessions.setOnTheClock(idOf(empId), true);
}
/** What a check-out does: no open attendance session any more, and the marks are cleared. */
async function checkOut(empId: string): Promise<void> {
  hook.open.delete(idOf(empId));
  await sessions.setOnTheClock(idOf(empId), false);
}
/** Ends every live session the person still has from earlier tests (not an idle ending: the hook is not asked). */
async function freshStart(empId: string): Promise<void> {
  await sessions.endAllFor(idOf(empId), 'forced');
  hook.clear();
}
/** Requests every `stepMin` minutes until `until`, each expected to succeed (the person is active the whole time). */
async function stayActive(cookie: string, until: Date, stepMin = 20): Promise<void> {
  while (t.clock.now().getTime() + stepMin * MINUTE < until.getTime()) {
    t.clock.advance(stepMin * MINUTE);
    await get('/api/v1/auth/me', cookie).expect(200);
  }
}

describe('AC5.1 the 2:00 AM sign-out applies only to a person who is not checked in', () => {
  it('checked in: the web session continues past 2:00 AM, on requests and through the sweeper', async () => {
    t.clock.set(pkTime('2026-12-10', '19:30'));
    const me = await t.signIn(SALES1);
    await checkIn(SALES1);
    await stayActive(me.cookie, pkTime('2026-12-11', '01:55'));
    t.clock.set(pkTime('2026-12-11', '02:00'));
    await get('/api/v1/auth/me', me.cookie).expect(200);
    t.clock.set(pkTime('2026-12-11', '02:01'));
    await sessions.sweepExpired();
    expect((await rowOf(me.cookie)).revokedAt).toBeNull();
    await stayActive(me.cookie, pkTime('2026-12-11', '03:30'));
    expect((await rowOf(me.cookie)).revokedAt).toBeNull();
  }, 60000);

  it('not checked in: it ends at 2:00 AM as before', async () => {
    t.clock.set(pkTime('2026-12-12', '19:30'));
    const me = await t.signIn(SALES2);
    await stayActive(me.cookie, pkTime('2026-12-13', '01:55'));
    t.clock.set(pkTime('2026-12-13', '02:00'));
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('max_duration');
  }, 60000);

  it('the sweeper ends a session of a person not checked in at 2:00 AM, and leaves the checked-in one alone', async () => {
    t.clock.set(pkTime('2026-12-14', '23:45'));
    const off = await t.signIn(DEV1);
    const on = await t.signIn(DEV2);
    await checkIn(DEV2);
    for (let step = 1; step <= 6; step++) {
      t.clock.advance(20 * MINUTE); // 00:05 ... 01:45: both in use
      await get('/api/v1/auth/me', off.cookie).expect(200);
      await get('/api/v1/auth/me', on.cookie).expect(200);
    }
    t.clock.set(pkTime('2026-12-15', '02:01'));
    expect(await sessions.sweepExpired()).toBeGreaterThanOrEqual(1);
    expect(await rowOf(off.cookie)).toMatchObject({ revokedReason: 'max_duration' });
    expect(await redis.client.get(redisKey(off.cookie))).toBeNull();
    expect((await rowOf(on.cookie)).revokedAt).toBeNull();
    await get('/api/v1/auth/me', on.cookie).expect(200);
  });

  it('a cached copy that missed the check-in is corrected from PostgreSQL before the 2:00 AM rule ends anything', async () => {
    t.clock.set(pkTime('2026-12-16', '19:30'));
    const me = await t.signIn(DEV3);
    await checkIn(DEV3);
    // A request that read the copy just before the check-in wrote it back afterwards: the copy says "not checked in".
    const raw = JSON.parse((await redis.client.get(redisKey(me.cookie)))!);
    await redis.client.set(redisKey(me.cookie), JSON.stringify({ ...raw, onTheClock: false }), 'KEEPTTL');
    await stayActive(me.cookie, pkTime('2026-12-17', '01:55'));
    t.clock.set(pkTime('2026-12-17', '02:05'));
    await get('/api/v1/auth/me', me.cookie).expect(200);
    expect((await cachedOf(me.cookie))?.onTheClock).toBe(true);
  }, 60000);
});

describe('AC5.2 a check-out after 2:00 AM ends the web session at the next request', () => {
  it('checked in at night, checked out at 3:00 AM: the next request is refused', async () => {
    t.clock.set(pkTime('2026-12-18', '19:30'));
    const me = await t.signIn(SALES1);
    await checkIn(SALES1);
    await stayActive(me.cookie, pkTime('2026-12-19', '03:00'));
    t.clock.set(pkTime('2026-12-19', '03:00'));
    await get('/api/v1/auth/me', me.cookie).expect(200);
    await checkOut(SALES1);
    t.clock.advance(MINUTE);
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('max_duration');
  }, 60000);

  it('a cached copy that missed the check-out does not keep the person signed in: PostgreSQL decides after 2:00 AM', async () => {
    t.clock.set(pkTime('2026-12-19', '19:30'));
    const me = await t.signIn(DEV1);
    await checkIn(DEV1);
    await stayActive(me.cookie, pkTime('2026-12-20', '03:00'));
    await checkOut(DEV1);
    // A request that read the copy just before the check-out wrote it back afterwards: the copy still says "checked in".
    const raw = JSON.parse((await redis.client.get(redisKey(me.cookie)))!);
    await redis.client.set(redisKey(me.cookie), JSON.stringify({ ...raw, onTheClock: true }), 'KEEPTTL');
    t.clock.advance(MINUTE);
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('max_duration');
  }, 60000);
});

describe('AC5.3 the 12-hour and idle limits still end a checked-in session', () => {
  it('12 hours after sign-in, even when active and checked in the whole time', async () => {
    t.clock.set(pkTime('2026-12-20', '19:30'));
    const me = await t.signIn(SALES2);
    await checkIn(SALES2);
    await stayActive(me.cookie, pkTime('2026-12-21', '07:30'), 25);
    expect((await rowOf(me.cookie)).revokedAt).toBeNull();
    t.clock.set(pkTime('2026-12-21', '07:31')); // the sign-in itself took a moment past 19:30
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('max_duration');
  }, 90000);

  it('30 minutes idle after 2:00 AM, checked in', async () => {
    t.clock.set(pkTime('2026-12-22', '19:30'));
    const me = await t.signIn(DEV1);
    await checkIn(DEV1);
    await stayActive(me.cookie, pkTime('2026-12-23', '02:30'));
    t.clock.advance(31 * MINUTE);
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
  }, 60000);

  it('10 minutes idle on a finance screen, checked in (Q9)', async () => {
    t.clock.set(pkTime('2026-12-24', '14:00'));
    const me = await t.signIn(DEV2);
    await checkIn(DEV2);
    await get('/api/v1/test-night-finance', me.cookie).expect(200);
    t.clock.advance(11 * MINUTE);
    await get('/api/v1/test-night-finance', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
  });

  it('the sweeper ends an idle checked-in session', async () => {
    t.clock.set(pkTime('2026-12-26', '20:00'));
    const me = await t.signIn(DEV3);
    await checkIn(DEV3);
    t.clock.advance(31 * MINUTE);
    await sessions.sweepExpired();
    expect(await rowOf(me.cookie)).toMatchObject({ revokedReason: 'idle_timeout' });
  });
});

describe('AC5.4 the database refuses a session longer than 12 hours', () => {
  const insert = (createdAt: Date, absoluteExpiresAt: Date) =>
    prisma.session.create({
      data: { employeeId: idOf(SALES1), tokenHash: sha256(`night-signout-${Math.random()}`), createdAt, lastActiveAt: createdAt, absoluteExpiresAt },
      select: { id: true },
    });

  it('a new row ending later than created_at + 12 hours is refused; exactly 12 hours is accepted', async () => {
    const created = pkTime('2026-12-10', '19:30');
    await expect(insert(created, new Date(created.getTime() + 12 * HOUR + 1000))).rejects.toThrow(/sessions_absolute_within_12h|check constraint/i);
    const ok = await insert(created, new Date(created.getTime() + 12 * HOUR));
    // ... and a later change cannot stretch it either.
    await expect(prisma.session.update({ where: { id: ok.id }, data: { absoluteExpiresAt: new Date(created.getTime() + 13 * HOUR) } })).rejects.toThrow(
      /sessions_absolute_within_12h|check constraint/i,
    );
    await prisma.session.update({ where: { id: ok.id }, data: { revokedAt: created, revokedReason: 'forced' } });
  });

  it('a sign-in stores exactly 12 hours, whatever the time of day', async () => {
    for (const at of [pkTime('2026-12-28', '09:00'), pkTime('2026-12-28', '19:30'), pkTime('2026-12-29', '01:30')]) {
      t.clock.set(at);
      const me = await t.signIn(SALES1);
      const row = await rowOf(me.cookie);
      expect(row.absoluteExpiresAt.getTime() - row.createdAt.getTime()).toBe(12 * HOUR);
    }
  });
});

describe('AC5.5 the remember-me cookie never outlives absoluteExpiresAt', () => {
  it('Max-Age is at most the time left until the stored absolute end (12 hours)', async () => {
    t.clock.set(pkTime('2026-12-30', '19:30'));
    const login = await t.rawLogin({ empId: SALES2, password: TEST_PASSWORD, rememberMe: true }).expect(200);
    const setCookie = (login.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('aceva_session='))!;
    const maxAgeSec = Number(setCookie.match(/Max-Age=(\d+)/)![1]);
    const row = await rowOf(setCookie.split(';')[0]);
    expect(maxAgeSec * 1000).toBeLessThanOrEqual(row.absoluteExpiresAt.getTime() - row.createdAt.getTime());
    expect(maxAgeSec).toBeLessThanOrEqual(12 * 3600);
    expect(maxAgeSec).toBeGreaterThan(12 * 3600 - 120);
  });
});

describe('the attendance module is the truth at 2:00 AM (security finding M2)', () => {
  it('marked on the clock but no open attendance session (a stale mark): signed out at 2:00 AM on the next request', async () => {
    t.clock.set(pkTime('2027-01-01', '19:30'));
    await freshStart(SALES2);
    const me = await t.signIn(SALES2);
    await sessions.setOnTheClock(idOf(SALES2), true); // the mark says "checked in"; the fake attendance module says no
    await stayActive(me.cookie, pkTime('2027-01-02', '01:55'));
    expect((await rowOf(me.cookie)).onTheClock).toBe(true);
    t.clock.set(pkTime('2027-01-02', '02:00'));
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('max_duration');
    expect(hook.openChecks).toContain(idOf(SALES2));
  }, 60000);

  it('the sweeper ends a stale-marked session at 2:00 AM and keeps the really checked-in one', async () => {
    t.clock.set(pkTime('2027-01-02', '23:45'));
    await freshStart(DEV3);
    await freshStart(DEV1);
    const stale = await t.signIn(DEV3);
    const real = await t.signIn(DEV1);
    await sessions.setOnTheClock(idOf(DEV3), true); // stale: no open attendance session
    await checkIn(DEV1);
    for (let step = 1; step <= 6; step++) {
      t.clock.advance(20 * MINUTE); // 00:05 ... 01:45
      await get('/api/v1/auth/me', stale.cookie).expect(200);
      await get('/api/v1/auth/me', real.cookie).expect(200);
    }
    t.clock.set(pkTime('2027-01-03', '02:01'));
    await sessions.sweepExpired();
    expect(await rowOf(stale.cookie)).toMatchObject({ revokedReason: 'max_duration' });
    expect((await rowOf(real.cookie)).revokedAt).toBeNull();
  });

  it('a failing attendance check at 2:00 AM signs the person out (the safe side)', async () => {
    t.clock.set(pkTime('2027-01-03', '19:30'));
    await freshStart(DEV2);
    const me = await t.signIn(DEV2);
    await checkIn(DEV2);
    await stayActive(me.cookie, pkTime('2027-01-04', '01:55'));
    hook.failing = true;
    t.clock.set(pkTime('2027-01-04', '02:00'));
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('max_duration');
  }, 60000);
});

describe('AC5.6 sign-in with an open attendance session, and setOnTheClock', () => {
  it('sign-in asks the attendance module first; when it says "still checked in" the new session is on the clock', async () => {
    t.clock.set(pkTime('2027-01-04', '20:00'));
    await freshStart(DEV1);
    const before = await prisma.session.count({ where: { employeeId: idOf(DEV1), revokedAt: null } });
    hook.open.add(idOf(DEV1));
    const me = await t.signIn(DEV1);
    // Asked once, before the new session existed.
    expect(hook.callsFor(idOf(DEV1))).toEqual([{ employeeId: idOf(DEV1), liveSessionsAtCall: before }]);
    expect((await rowOf(me.cookie)).onTheClock).toBe(true);
    expect((await cachedOf(me.cookie))?.onTheClock).toBe(true);
    // ... and so it survives 2:00 AM.
    await stayActive(me.cookie, pkTime('2027-01-05', '02:10'));
    expect((await rowOf(me.cookie)).revokedAt).toBeNull();
  }, 60000);

  it('when the attendance module says "not checked in", the new session is not on the clock', async () => {
    t.clock.set(pkTime('2027-01-06', '20:00'));
    await freshStart(DEV2);
    const me = await t.signIn(DEV2);
    expect(hook.callsFor(idOf(DEV2))).toHaveLength(1);
    expect((await rowOf(me.cookie)).onTheClock).toBe(false);
  });

  it('a failing attendance check is logged and never blocks the sign-in', async () => {
    t.clock.set(pkTime('2027-01-07', '20:00'));
    hook.failing = true;
    const me = await t.signIn(DEV3);
    await get('/api/v1/auth/me', me.cookie).expect(200);
    expect((await rowOf(me.cookie)).onTheClock).toBe(false);
  });

  it('check-in sets it on every live session of the person and check-out clears it, in PostgreSQL and in the cached copies', async () => {
    t.clock.set(pkTime('2027-01-08', '20:00'));
    const a = await t.signIn(SALES1);
    const b = await t.signIn(SALES1);
    const other = await t.signIn(SALES2);
    await sessions.setOnTheClock(idOf(SALES1), true);
    for (const s of [a, b]) {
      expect((await rowOf(s.cookie)).onTheClock).toBe(true);
      expect((await cachedOf(s.cookie))?.onTheClock).toBe(true);
    }
    expect((await rowOf(other.cookie)).onTheClock).toBe(false); // nobody else's
    await sessions.setOnTheClock(idOf(SALES1), false);
    for (const s of [a, b]) {
      expect((await rowOf(s.cookie)).onTheClock).toBe(false);
      expect((await cachedOf(s.cookie))?.onTheClock).toBe(false);
    }
  });

  it('a session rebuilt from PostgreSQL after Redis lost it keeps its on-the-clock mark', async () => {
    t.clock.set(pkTime('2027-01-10', '20:00'));
    const me = await t.signIn(DEV1);
    await sessions.setOnTheClock(idOf(DEV1), true);
    await redis.client.del(redisKey(me.cookie));
    await get('/api/v1/auth/me', me.cookie).expect(200);
    expect((await cachedOf(me.cookie))?.onTheClock).toBe(true);
  });
});

describe('the attendance idle hook on session endings (AC4.6, 4.7, 4.13, 4.15)', () => {
  it('an idle ending on a request asks the attendance module to close an idle attendance session', async () => {
    t.clock.set(pkTime('2027-01-11', '15:00'));
    await freshStart(DEV2);
    const me = await t.signIn(DEV2);
    hook.clear();
    t.clock.advance(31 * MINUTE);
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
    expect(hook.callsFor(idOf(DEV2))).toEqual([{ employeeId: idOf(DEV2), liveSessionsAtCall: 0 }]); // after the session ended
  });

  it('an idle ending by the sweeper asks it too', async () => {
    t.clock.set(pkTime('2027-01-12', '15:00'));
    await freshStart(DEV3);
    const me = await t.signIn(DEV3);
    hook.clear();
    t.clock.advance(31 * MINUTE);
    await sessions.sweepExpired();
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
    expect(hook.callsFor(idOf(DEV3))).toHaveLength(1);
  });

  it('a believed idle logout from the browser asks it', async () => {
    t.clock.set(pkTime('2027-01-13', '15:00'));
    await freshStart(SALES2);
    const me = await t.signIn(SALES2);
    hook.clear();
    t.clock.advance(29 * MINUTE);
    await me.post('/api/v1/auth/logout').send({ reason: 'idle_timeout' }).expect(200);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
    expect(hook.callsFor(idOf(SALES2))).toHaveLength(1);
  });

  it('a clicked logout never asks it (Q6), and neither does an idle claim made too early', async () => {
    t.clock.set(pkTime('2027-01-14', '15:00'));
    await freshStart(SALES1);
    const clicked = await t.signIn(SALES1);
    const early = await t.signIn(SALES1);
    hook.clear();
    await clicked.post('/api/v1/auth/logout').send({}).expect(200);
    expect((await rowOf(clicked.cookie)).revokedReason).toBe('user');
    t.clock.advance(5 * MINUTE);
    await early.post('/api/v1/auth/logout').send({ reason: 'idle_timeout' }).expect(200);
    expect((await rowOf(early.cookie)).revokedReason).toBe('user');
    expect(hook.callsFor(idOf(SALES1))).toEqual([]);
  });

  it('the 12-hour or 2:00 AM ending does not ask it', async () => {
    t.clock.set(pkTime('2027-01-15', '19:30'));
    await freshStart(DEV1);
    const me = await t.signIn(DEV1);
    await stayActive(me.cookie, pkTime('2027-01-16', '01:55'));
    hook.clear();
    t.clock.set(pkTime('2027-01-16', '02:00'));
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('max_duration');
    expect(hook.callsFor(idOf(DEV1))).toEqual([]);
  }, 60000);

  it('a failing hook never blocks an idle logout', async () => {
    t.clock.set(pkTime('2027-01-17', '15:00'));
    const me = await t.signIn(DEV2);
    hook.failing = true;
    t.clock.advance(31 * MINUTE);
    await get('/api/v1/auth/me', me.cookie).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
  });
});

describe('lastActivityOf: the newest exact last activity over live and ended sessions (plan 7.6)', () => {
  it('reads the exact time from the cached copy of a live session, and end() writes it to PostgreSQL', async () => {
    t.clock.set(pkTime('2027-01-18', '15:00'));
    await freshStart(DEV3);
    const a = await t.signIn(DEV3);
    const b = await t.signIn(DEV3);
    t.clock.advance(5 * MINUTE);
    await get('/api/v1/auth/me', a.cookie).expect(200); // PostgreSQL synced (a minute has passed since sign-in)
    t.clock.advance(20_000);
    await get('/api/v1/auth/me', a.cookie).expect(200); // only the cached copy has this one (synced at most once a minute)
    const exact = t.clock.now().getTime();
    expect((await rowOf(a.cookie)).lastActiveAt.getTime()).toBeLessThan(exact);
    expect((await sessions.lastActivityOf(idOf(DEV3)))?.getTime()).toBe((await cachedOf(a.cookie))!.lastActiveAt);
    const cachedExact = (await cachedOf(a.cookie))!.lastActiveAt;

    // Ending the session writes the exact time before the copy is cleared.
    await sessions.end((await rowOf(a.cookie)).id, 'user');
    expect((await rowOf(a.cookie)).lastActiveAt.getTime()).toBe(cachedExact);
    expect((await sessions.lastActivityOf(idOf(DEV3)))?.getTime()).toBe(cachedExact);

    // Newer activity on the other live session wins.
    t.clock.advance(3 * MINUTE);
    await get('/api/v1/auth/me', b.cookie).expect(200);
    expect((await sessions.lastActivityOf(idOf(DEV3)))?.getTime()).toBe((await cachedOf(b.cookie))!.lastActiveAt);
  });

  it('ignores a session still in an unfinished login: the password alone never counts as activity (security finding L1)', async () => {
    const CTO = 'ACV-0004'; // level 3: an authenticator code is required
    const ctoId = (await prisma.employee.findUniqueOrThrow({ where: { empId: CTO }, select: { id: true } })).id;
    t.clock.set(pkTime('2027-01-19', '15:00'));
    await sessions.endAllFor(ctoId, 'forced');
    const full = await t.signIn(CTO); // password and code
    await get('/api/v1/auth/me', full.cookie).expect(200);
    const fullLast = (await cachedOf(full.cookie))!.lastActiveAt;

    t.clock.advance(10 * MINUTE);
    const half = await t.rawLogin({ empId: CTO, password: TEST_PASSWORD }).expect(200); // password only
    expect(half.body.status).toMatch(/^2fa_/);
    const halfCookie = (half.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('aceva_session='))!.split(';')[0];
    t.clock.advance(MINUTE);
    await get('/api/v1/auth/me', halfCookie).expect(200); // allowed while unfinished, recorded on that session
    expect((await cachedOf(halfCookie))!.lastActiveAt).toBeGreaterThan(fullLast);

    expect((await sessions.lastActivityOf(ctoId))?.getTime()).toBe(fullLast);
    // Ended, it still does not count.
    await sessions.end((await rowOf(halfCookie)).id, 'user');
    expect((await sessions.lastActivityOf(ctoId))?.getTime()).toBe(fullLast);
  });

  it('is null for a person who never had a web session', async () => {
    const someone = await prisma.employee.findFirstOrThrow({ where: { sessions: { none: {} } }, select: { id: true } });
    expect(await sessions.lastActivityOf(someone.id)).toBeNull();
  });
});
