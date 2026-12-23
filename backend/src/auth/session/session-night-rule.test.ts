import { describe, expect, it, vi } from 'vitest';
import { SessionHooks, type AttendanceSessionHook } from './session-hooks';
import { SessionService } from './session.service';
import type { CachedSession } from './session-store';

/**
 * The 2:00 AM rule with the attendance module as the truth (security finding M2) and lastActivityOf leaving out unfinished
 * logins (finding L1). SessionService with stand-ins for PostgreSQL, Redis and the attendance hook: no database.
 */

/** A Pakistan wall-clock time (UTC+5) as milliseconds. */
const pk = (day: string, time: string) => new Date(`${day}T${time}:00.000+05:00`).getTime();
const MINUTE = 60_000;
const SIGNED_IN = pk('2026-12-10', '19:30');
const AFTER_TWO = pk('2026-12-11', '02:30');
const BEFORE_TWO = pk('2026-12-11', '01:30');

function cached(overrides: Partial<CachedSession> = {}): CachedSession {
  return {
    id: 's1', employeeId: 'e1', empId: 'ACV-0009', createdAt: SIGNED_IN, lastActiveAt: SIGNED_IN, absoluteExpiresAt: SIGNED_IN + 12 * 3_600_000,
    rememberMe: false, twoFactorVerified: true, csrfHash: 'csrf', pgSyncedAt: SIGNED_IN, onTheClock: true, ...overrides,
  };
}

function fixture(opts: {
  nowMs: number;
  markedOnTheClock?: boolean;
  hook?: Partial<AttendanceSessionHook> | null;
  authState?: { twoFactorRequired: boolean; twoFactorEnabled: boolean; mustChangePassword: boolean } | null;
}) {
  const prisma = {
    session: {
      findFirst: vi.fn(async (_args?: unknown): Promise<unknown> => ({ id: 's1' })),
      findUnique: vi.fn(async () => ({ onTheClock: opts.markedOnTheClock ?? true })),
      findMany: vi.fn(async (_args?: unknown): Promise<unknown[]> => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  const store = { get: vi.fn(async (_hash: string): Promise<CachedSession | null> => null), set: vi.fn(), delete: vi.fn() };
  const hooks = new SessionHooks();
  const hasOpenSession = vi.fn(opts.hook?.hasOpenSession ?? (async () => true));
  if (opts.hook !== null) hooks.register({ closeIfIdle: async () => ({ open: false }), ...opts.hook, hasOpenSession });
  const authState = { get: vi.fn(async () => (opts.authState === undefined ? { twoFactorRequired: false, twoFactorEnabled: false, mustChangePassword: false } : opts.authState)) };
  const service = new SessionService(prisma as never, store as never, { sha256: () => 'token-hash' } as never,
    { now: () => new Date(opts.nowMs) } as never, {} as never, {} as never, {} as never, hooks, authState as never);
  const end = vi.spyOn(service, 'end').mockResolvedValue(true);
  return { service, prisma, store, hasOpenSession, end, authState };
}

const check = (f: ReturnType<typeof fixture>, session: CachedSession) => f.service.authenticate('token', { financeScreen: false, known: session });

describe('a request after 2:00 AM: the session goes on only when marked AND the attendance module confirms an open session', () => {
  const active = (nowMs: number, extra: Partial<CachedSession> = {}) => cached({ lastActiveAt: nowMs - MINUTE, pgSyncedAt: nowMs - MINUTE, ...extra });

  it('marked on the clock and checked in: it goes on', async () => {
    const f = fixture({ nowMs: AFTER_TWO });
    expect(await check(f, active(AFTER_TWO))).toMatchObject({ ok: true });
    expect(f.hasOpenSession).toHaveBeenCalledWith('e1');
    expect(f.end).not.toHaveBeenCalled();
  });

  it('marked on the clock but NO open attendance session (a stale mark): signed out at 2:00 AM', async () => {
    const f = fixture({ nowMs: AFTER_TWO, hook: { hasOpenSession: async () => false } });
    expect(await check(f, active(AFTER_TWO))).toEqual({ ok: false, reason: 'expired' });
    expect(f.end).toHaveBeenCalledWith('s1', 'max_duration');
  });

  it('a failing attendance check counts as "not checked in"', async () => {
    const f = fixture({ nowMs: AFTER_TWO, hook: { hasOpenSession: async () => { throw new Error('down'); } } });
    expect(await check(f, active(AFTER_TWO))).toEqual({ ok: false, reason: 'expired' });
    expect(f.end).toHaveBeenCalledWith('s1', 'max_duration');
  });

  it('no attendance hook registered counts as "not checked in"', async () => {
    const f = fixture({ nowMs: AFTER_TWO, hook: null });
    expect(await check(f, active(AFTER_TWO))).toEqual({ ok: false, reason: 'expired' });
    expect(f.end).toHaveBeenCalledWith('s1', 'max_duration');
  });

  it('not marked in PostgreSQL (whatever the cached copy says): signed out, and attendance is not even asked', async () => {
    const f = fixture({ nowMs: AFTER_TWO, markedOnTheClock: false });
    expect(await check(f, active(AFTER_TWO, { onTheClock: true }))).toEqual({ ok: false, reason: 'expired' });
    expect(f.hasOpenSession).not.toHaveBeenCalled();
    expect(f.end).toHaveBeenCalledWith('s1', 'max_duration');
  });

  it('before 2:00 AM nothing extra is asked', async () => {
    const f = fixture({ nowMs: BEFORE_TWO });
    expect(await check(f, active(BEFORE_TWO, { onTheClock: false }))).toMatchObject({ ok: true });
    expect(f.prisma.session.findUnique).not.toHaveBeenCalled();
    expect(f.hasOpenSession).not.toHaveBeenCalled();
  });

  it('the 12-hour limit ends it even when checked in, without asking', async () => {
    const twelve = SIGNED_IN + 12 * 3_600_000;
    const f = fixture({ nowMs: twelve });
    expect(await check(f, active(twelve))).toEqual({ ok: false, reason: 'expired' });
    expect(f.hasOpenSession).not.toHaveBeenCalled();
    expect(f.end).toHaveBeenCalledWith('s1', 'max_duration');
  });
});

describe('the sweeper after 2:00 AM applies the same rule', () => {
  const row = (id: string, employeeId: string, onTheClock: boolean) => ({
    id, employeeId, tokenHash: `h-${id}`, lastActiveAt: new Date(AFTER_TWO - MINUTE), absoluteExpiresAt: new Date(SIGNED_IN + 12 * 3_600_000),
    createdAt: new Date(SIGNED_IN), onTheClock,
  });

  it('also looks at marked sessions signed in before the latest 2:00 AM, asks attendance once per person, and ends the stale ones', async () => {
    const open = new Set(['checked-in']);
    const f = fixture({ nowMs: AFTER_TWO, hook: { hasOpenSession: async (id: string) => open.has(id) } });
    f.prisma.session.findMany.mockResolvedValueOnce([
      row('a', 'checked-in', true),
      row('b', 'checked-in', true), // a second device of the same person
      row('c', 'stale-mark', true),
      row('d', 'not-marked', false),
    ]);
    await f.service.sweepExpired();
    const where = (f.prisma.session.findMany.mock.calls[0][0] as { where: { OR: unknown[] } }).where;
    expect(where.OR).toContainEqual({ createdAt: { lt: new Date(pk('2026-12-11', '02:00')) } }); // marked or not
    expect(f.hasOpenSession.mock.calls.map((c) => c[0]).sort()).toEqual(['checked-in', 'stale-mark']);
    expect(f.end.mock.calls).toEqual([['c', 'max_duration'], ['d', 'max_duration']]);
  });
});

describe('lastActivityOf counts only fully signed-in sessions (an unfinished login never counts)', () => {
  type Where = { where: Record<string, unknown> };
  const wheres = (f: ReturnType<typeof fixture>) => ({
    live: (f.prisma.session.findMany.mock.calls[0]?.[0] as Where | undefined)?.where,
    ended: (f.prisma.session.findFirst.mock.calls[0]?.[0] as Where | undefined)?.where,
  });

  it('a person who needs an authenticator code: only sessions that passed it', async () => {
    const f = fixture({ nowMs: AFTER_TWO, authState: { twoFactorRequired: true, twoFactorEnabled: false, mustChangePassword: false } });
    f.prisma.session.findFirst.mockResolvedValueOnce(null);
    await f.service.lastActivityOf('e1');
    expect(wheres(f).live).toMatchObject({ employeeId: 'e1', revokedAt: null, twoFactorVerifiedAt: { not: null } });
    expect(wheres(f).ended).toMatchObject({ employeeId: 'e1', revokedAt: { not: null }, twoFactorVerifiedAt: { not: null } });
  });

  it('optional code switched on counts the same as required', async () => {
    const f = fixture({ nowMs: AFTER_TWO, authState: { twoFactorRequired: false, twoFactorEnabled: true, mustChangePassword: false } });
    f.prisma.session.findFirst.mockResolvedValueOnce(null);
    await f.service.lastActivityOf('e1');
    expect(wheres(f).live).toMatchObject({ twoFactorVerifiedAt: { not: null } });
  });

  it('no code needed: the password completes the login, every session counts', async () => {
    const f = fixture({ nowMs: AFTER_TWO });
    f.prisma.session.findFirst.mockResolvedValueOnce({ lastActiveAt: new Date(AFTER_TWO - 40 * MINUTE) });
    f.prisma.session.findMany.mockResolvedValueOnce([{ tokenHash: 'h1', lastActiveAt: new Date(AFTER_TWO - 20 * MINUTE) }]);
    f.store.get.mockResolvedValueOnce(cached({ lastActiveAt: AFTER_TWO - 5 * MINUTE }));
    expect((await f.service.lastActivityOf('e1'))?.getTime()).toBe(AFTER_TWO - 5 * MINUTE);
    expect(wheres(f).live).not.toHaveProperty('twoFactorVerifiedAt');
  });

  it('while a temporary password must still be changed, live sessions do not count', async () => {
    const f = fixture({ nowMs: AFTER_TWO, authState: { twoFactorRequired: false, twoFactorEnabled: false, mustChangePassword: true } });
    f.prisma.session.findFirst.mockResolvedValueOnce({ lastActiveAt: new Date(AFTER_TWO - 60 * MINUTE) });
    f.prisma.session.findMany.mockResolvedValueOnce([{ tokenHash: 'h1', lastActiveAt: new Date(AFTER_TWO - MINUTE) }]);
    expect((await f.service.lastActivityOf('e1'))?.getTime()).toBe(AFTER_TWO - 60 * MINUTE);
    expect(f.prisma.session.findMany).not.toHaveBeenCalled();
  });

  it('an unknown person has no activity', async () => {
    const f = fixture({ nowMs: AFTER_TWO, authState: null });
    expect(await f.service.lastActivityOf('nobody')).toBeNull();
  });
});
