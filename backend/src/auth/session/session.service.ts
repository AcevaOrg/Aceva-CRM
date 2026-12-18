import { Injectable, Logger } from '@nestjs/common';
import { CityLocator } from '../../common/city-locator';
import { Clock } from '../../common/clock';
import { OutboxService } from '../../events/outbox.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeBus } from '../../redis/realtime-bus.service';
import { AuthStateService } from '../auth-state.service';
import { CryptoService } from '../crypto.service';
import { parseUserAgent } from '../user-agent';
import {
  FINANCE_IDLE_LIMIT_MS, IDLE_LIMIT_MS, MAX_SESSION_MS, lastNightlySignOutAtOrBefore, newSessionAbsoluteEnd, sessionEndReason,
} from './session-limits';
import { SessionHooks } from './session-hooks';
import { CachedSession, SessionStore } from './session-store';

/** The fixed session limits (plan section 6) live in session-limits.ts; they are also exported from here. */
export { FINANCE_IDLE_LIMIT_MS, IDLE_LIMIT_MS, MAX_SESSION_MS };
/** PostgreSQL gets the "last active" time at most this often (Redis always has the exact value). */
const PG_SYNC_EVERY_MS = 60_000;
/** Relay topic: a session has ended (payload: the session id only). Every server closes that session's sockets. */
export const SESSION_ENDED_TOPIC = 'session-ended';

export type EndReason =
  | 'user'
  | 'idle_timeout'
  | 'max_duration'
  | 'password_changed'
  | 'forced'
  | 'employee_left'
  | 'user_other_device'
  | 'too_many_wrong_codes';

export type SessionCheck =
  | { ok: true; session: CachedSession }
  | { ok: false; reason: 'invalid' | 'expired' };

/**
 * The idle limit that applies to a session right now, for checks that are not tied to a screen (a live socket): the
 * finance limit when the person's last activity was on a finance screen, the normal one otherwise. When that is not known
 * (Redis lost the session and it was rebuilt from PostgreSQL) `financeFallback` decides: true for people with Finance
 * duty, so the stricter limit is never lost.
 */
export function idleLimitOf(session: CachedSession, financeFallback = false): number {
  return (session.financeActivity ?? financeFallback) ? FINANCE_IDLE_LIMIT_MS : IDLE_LIMIT_MS;
}

/** When this session ends if nothing happens: the idle limit above, or the 12-hour end, whichever comes first. */
export function sessionDeadline(session: CachedSession, financeFallback = false): number {
  return Math.min(session.lastActiveAt + idleLimitOf(session, financeFallback), session.absoluteExpiresAt);
}

export interface NewSession {
  employeeId: string;
  empId: string;
  rememberMe: boolean;
  twoFactorVerified: boolean;
  ip: string | null;
  userAgent: string | null;
  /** The person already has an open attendance session (asked at sign-in): the 2:00 AM sign-out is skipped. */
  onTheClock?: boolean;
}

/**
 * Sessions (plan section 6).
 *  - The browser holds a random token in an HttpOnly cookie. Only the SHA-256 hash of it is stored.
 *  - Every live session is kept in Redis (fast check) AND in the PostgreSQL `sessions` table (permanent record).
 *  - Verified on every request: 30 minutes idle (10 on finance screens), 12 hours in total, and never past 2:00 AM
 *    Pakistan time unless the person is checked in (`onTheClock`, attendance plan D2; the sweeper ends the others within a
 *    minute). Sessions stored before that change keep their stored 2:00 AM end.
 *  - Ending a session removes it from both stores at once, on every device when asked. PostgreSQL gets the exact last-active
 *    time first, so an ended session's last activity is exact (the attendance idle check reads it).
 *  - Every ending is passed to Module 4 as an `auth.logout` event. An ending for idleness also asks the attendance module
 *    to close an idle attendance session (SessionHooks); a clicked logout does not (decision Q6).
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger('Sessions');

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: SessionStore,
    private readonly crypto: CryptoService,
    private readonly clock: Clock,
    private readonly outbox: OutboxService,
    private readonly cities: CityLocator,
    private readonly bus: RealtimeBus,
    private readonly hooks: SessionHooks,
    private readonly authState: AuthStateService,
  ) {}

  /**
   * Asks the attendance module (when it registered a hook) to close the person's attendance session if they have been idle
   * for more than 30 minutes. Answers true when the person is still checked in afterwards. A missing hook answers false; a
   * failing one is logged and answers false: it never blocks a sign-in or a logout.
   */
  async closeIdleAttendance(employeeId: string): Promise<boolean> {
    const hook = this.hooks?.attendance;
    if (!hook) return false;
    try {
      return (await hook.closeIfIdle(employeeId)).open === true;
    } catch (error) {
      this.logger.warn(`Attendance idle check failed for ${employeeId}: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * May this person's session skip the 2:00 AM sign-out? Only when the session's PostgreSQL mark says "on the clock" AND the
   * attendance module (the truth) confirms an open attendance session right now. No mark, no hook, a "no" or a failing hook
   * all mean "not checked in": the person is signed out, the safe side.
   */
  private async checkedInNow(employeeId: string, markedOnTheClock: boolean): Promise<boolean> {
    if (!markedOnTheClock) return false;
    const hook = this.hooks?.attendance;
    if (!hook) return false;
    try {
      return (await hook.hasOpenSession(employeeId)) === true;
    } catch (error) {
      this.logger.warn(`Attendance open-session check failed for ${employeeId}, signing out at 2:00 AM: ${(error as Error).message}`);
      return false;
    }
  }

  /** Creates a session. Returns the secret token (for the cookie) and the CSRF token (for the page); neither is stored. */
  async create(input: NewSession): Promise<{ token: string; csrfToken: string; session: CachedSession }> {
    const now = this.clock.now();
    const token = this.crypto.randomToken(32);
    const csrfToken = this.crypto.csrfTokenFor(token);
    const tokenHash = this.crypto.sha256(token);
    const csrfHash = this.crypto.sha256(csrfToken);
    const device = parseUserAgent(input.userAgent);
    // Exactly 12 hours (session-limits.ts). The 2:00 AM sign-out of a person who is not checked in is decided on every
    // request and by the sweeper (sessionEndReason), so it no longer shortens the stored end.
    const absoluteExpiresAt = new Date(newSessionAbsoluteEnd(now.getTime()));
    const onTheClock = input.onTheClock === true;

    const row = await this.prisma.session.create({
      data: {
        employeeId: input.employeeId,
        tokenHash,
        csrfTokenHash: csrfHash,
        rememberMe: input.rememberMe,
        twoFactorVerifiedAt: input.twoFactorVerified ? now : null,
        ip: input.ip,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        device: device.device,
        browser: device.browser,
        os: device.os,
        // Module 4: the approximate city from the internet address only (a local list, never GPS, no outside service).
        city: this.cities.cityFor(input.ip),
        lastActiveAt: now,
        absoluteExpiresAt,
        onTheClock,
        // Keep createdAt explicit (same `now` as absoluteExpiresAt): the CHECK sessions_absolute_within_12h compares the two.
        createdAt: now,
        createdBy: input.employeeId,
      },
      select: { id: true },
    });

    const session: CachedSession = {
      id: row.id,
      employeeId: input.employeeId,
      empId: input.empId,
      createdAt: now.getTime(),
      lastActiveAt: now.getTime(),
      absoluteExpiresAt: absoluteExpiresAt.getTime(),
      rememberMe: input.rememberMe,
      twoFactorVerified: input.twoFactorVerified,
      csrfHash,
      pgSyncedAt: now.getTime(),
      onTheClock,
    };
    await this.store.set(tokenHash, session, (absoluteExpiresAt.getTime() - now.getTime()) / 1000);
    return { token, csrfToken, session };
  }

  /**
   * Checks the cookie token. On success the "last active" time moves to now, unless `touch` is false. An expired or
   * unknown session is ended (if it exists) and refused.
   *
   * `touch: false` does NOT count as activity and writes nothing: a heartbeat from an unused tab (Module 4), the WebSocket
   * handshake and the reads a screen makes on its own (Module 14), so an open screen never keeps a session alive without
   * the person doing anything. Such a check applies the limit of the screen the person was last active on (idleLimitOf),
   * or the finance limit when the request itself is for a finance screen.
   */
  /**
   * The session a cookie names, as the cache (or, if the cache lost it, the database) has it. Checks nothing and records
   * nothing: authenticate() decides. It lets a caller start other reads about the same person while authenticate() runs.
   */
  async peek(token: string): Promise<CachedSession | null> {
    const tokenHash = this.crypto.sha256(token);
    return (await this.store.get(tokenHash)) ?? (await this.restoreFromDatabase(tokenHash));
  }

  /** `known`: the result of peek() for the same token, so the cache and the database are not asked twice. */
  async authenticate(token: string, options: { financeScreen: boolean; touch?: boolean; financeFallback?: boolean; known?: CachedSession }): Promise<SessionCheck> {
    const now = this.clock.now().getTime();
    const tokenHash = this.crypto.sha256(token);

    let session = options.known ?? (await this.store.get(tokenHash));
    if (!session) session = await this.restoreFromDatabase(tokenHash);
    if (!session) return { ok: false, reason: 'invalid' };

    // A failed cache deletion or an in-flight request can leave a revoked session
    // in Redis. Check the permanent record even for requests that do not touch it.
    const live = await this.prisma.session.findFirst({
      where: { id: session.id, tokenHash, revokedAt: null },
      select: { id: true },
    });
    if (!live) {
      await this.store.delete(tokenHash);
      return { ok: false, reason: 'invalid' };
    }

    const touch = options.touch !== false;
    const idleLimit = touch
      ? options.financeScreen ? FINANCE_IDLE_LIMIT_MS : IDLE_LIMIT_MS
      : Math.min(idleLimitOf(session, options.financeFallback), options.financeScreen ? FINANCE_IDLE_LIMIT_MS : IDLE_LIMIT_MS);
    const expired = await this.endIfExpired(session, now, idleLimit);
    if (expired) return expired;
    if (!touch) return { ok: true, session };

    session.lastActiveAt = now;
    session.financeActivity = options.financeScreen;
    if (now - session.pgSyncedAt >= PG_SYNC_EVERY_MS) {
      session.pgSyncedAt = now;
      await this.prisma.session.updateMany({ where: { id: session.id, revokedAt: null }, data: { lastActiveAt: new Date(now) } });
    }
    await this.store.set(tokenHash, session, (session.absoluteExpiresAt - now) / 1000);
    return { ok: true, session };
  }

  /**
   * The read-only check without the token: used to re-check a live socket's session (by its id). Never counts as
   * activity. Applies the idle limit of the screen the person was last active on (idleLimitOf).
   */
  async validateById(sessionId: string, options: { financeFallback?: boolean } = {}): Promise<SessionCheck> {
    const row = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { tokenHash: true, revokedAt: true } });
    if (!row || row.revokedAt) return { ok: false, reason: 'invalid' };
    const session = (await this.store.get(row.tokenHash)) ?? (await this.restoreFromDatabase(row.tokenHash));
    if (!session) return { ok: false, reason: 'invalid' };
    const expired = await this.endIfExpired(session, this.clock.now().getTime(), idleLimitOf(session, options.financeFallback));
    return expired ?? { ok: true, session };
  }

  /**
   * Ends the session when one of the limits is reached (sessionEndReason): 12 hours (or an earlier stored end, such as the
   * 2:00 AM stored by sign-ins before the attendance change), the 2:00 AM sign-out of a person who is not checked in, or more
   * idle time than the limit. The cached copy's `onTheClock` is only a mirror: once the session's 2:00 AM has come, the
   * session goes on only when its PostgreSQL mark says "on the clock" AND the attendance module confirms an open attendance
   * session right now (checkedInNow), on every check. So a mark left true by a race, a correction or a month lock never lets
   * a person who is not checked in skip the 2:00 AM sign-out.
   */
  private async endIfExpired(session: CachedSession, now: number, idleLimit: number): Promise<SessionCheck | null> {
    const facts = {
      nowMs: now,
      createdAtMs: session.createdAt,
      absoluteExpiresAtMs: session.absoluteExpiresAt,
      lastActiveAtMs: session.lastActiveAt,
      idleLimitMs: idleLimit,
    };
    const onlyTheNightRuleDecides =
      sessionEndReason({ ...facts, onTheClock: false }) === 'max_duration' && sessionEndReason({ ...facts, onTheClock: true }) !== 'max_duration';
    if (onlyTheNightRuleDecides) {
      const row = await this.prisma.session.findUnique({ where: { id: session.id }, select: { onTheClock: true } });
      session.onTheClock = await this.checkedInNow(session.employeeId, row?.onTheClock === true);
    }
    const reason = sessionEndReason({ ...facts, onTheClock: session.onTheClock === true });
    if (!reason) return null;
    await this.end(session.id, reason);
    return { ok: false, reason: 'expired' };
  }

  /** Redis lost the session (restart, flush, outage): the PostgreSQL record is the truth, so rebuild from it. */
  private async restoreFromDatabase(tokenHash: string): Promise<CachedSession | null> {
    const row = await this.prisma.session.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        employeeId: true,
        rememberMe: true,
        twoFactorVerifiedAt: true,
        csrfTokenHash: true,
        lastActiveAt: true,
        absoluteExpiresAt: true,
        createdAt: true,
        revokedAt: true,
        onTheClock: true,
        employee: { select: { empId: true } },
      },
    });
    if (!row || row.revokedAt || !row.csrfTokenHash) return null;
    return {
      id: row.id,
      employeeId: row.employeeId,
      empId: row.employee.empId,
      createdAt: row.createdAt.getTime(),
      lastActiveAt: row.lastActiveAt.getTime(),
      absoluteExpiresAt: row.absoluteExpiresAt.getTime(),
      rememberMe: row.rememberMe,
      twoFactorVerified: row.twoFactorVerifiedAt !== null,
      csrfHash: row.csrfTokenHash,
      pgSyncedAt: row.lastActiveAt.getTime(),
      onTheClock: row.onTheClock,
    };
  }

  /** The person has proved their authenticator code in this session. */
  async markTwoFactorVerified(sessionId: string): Promise<void> {
    const now = this.clock.now();
    const row = await this.prisma.session.update({
      where: { id: sessionId },
      data: { twoFactorVerifiedAt: now },
      select: { tokenHash: true },
    });
    const cached = await this.store.get(row.tokenHash);
    if (cached) {
      cached.twoFactorVerified = true;
      await this.store.set(row.tokenHash, cached, (cached.absoluteExpiresAt - now.getTime()) / 1000);
    }
  }

/** How long a "confirm again" stays valid. */
  static readonly STEP_UP_VALID_MS = 5 * 60_000;

  /** The person has confirmed their password (and code) again in this session. */
  async markStepUp(sessionId: string): Promise<void> {
    await this.prisma.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { stepUpAt: this.clock.now() } });
  }

  /** True if this session confirmed again within the last 5 minutes (checked in PostgreSQL, the permanent record). */
  async hasRecentStepUp(sessionId: string | null): Promise<boolean> {
    if (!sessionId) return false;
    const row = await this.prisma.session.findFirst({ where: { id: sessionId, revokedAt: null }, select: { stepUpAt: true } });
    return !!row?.stepUpAt && this.clock.now().getTime() - row.stepUpAt.getTime() <= SessionService.STEP_UP_VALID_MS;
  }

  /**
   * When a live session last counted as active (Redis has the exact time, PostgreSQL a slightly older one), or null if it
   * has ended. Reading it does not count as activity.
   */
  async lastActiveAt(sessionId: string): Promise<number | null> {
    const row = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { tokenHash: true, lastActiveAt: true, revokedAt: true } });
    if (!row || row.revokedAt) return null;
    const cached = await this.store.get(row.tokenHash);
    return cached?.lastActiveAt ?? row.lastActiveAt.getTime();
  }

  /**
   * Ends one session everywhere and tells Module 4. Safe to call twice. When it ends for idleness ('idle_timeout': a request,
   * the sweeper, or a believed idle claim from the browser) the attendance module is asked afterwards to close an idle
   * attendance session; a clicked logout ('user') or any other reason does not ask (decision Q6).
   */
  async end(sessionId: string, reason: EndReason): Promise<boolean> {
    const row = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { id: true, employeeId: true, tokenHash: true, revokedAt: true, lastActiveAt: true, employee: { select: { empId: true } } },
    });
    if (!row) return false;
    // The fast copy has the exact last-active time (PostgreSQL's can be up to a minute older): it is written with the ending,
    // before the copy is cleared, so an ended session's last activity is exact. It only ever moves forward.
    const cached = row.revokedAt ? null : await this.store.get(row.tokenHash);
    const exactLastActive = cached && cached.lastActiveAt > row.lastActiveAt.getTime() ? new Date(cached.lastActiveAt) : null;
    // Database first (the permanent record), then the fast copy.
    const { count } = await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: this.clock.now(), revokedReason: reason, ...(exactLastActive ? { lastActiveAt: exactLastActive } : {}) },
    });
    await this.store.delete(row.tokenHash);
    // Close this session's live sockets on every server (Module 14, part 2). Sent even when the session had already
    // ended (harmless), never with anything but the id. If Redis is down the signal is lost: each server also re-checks
    // its sockets' sessions every minute against PostgreSQL.
    await this.bus.publish(SESSION_ENDED_TOPIC, { sessionId: row.id });
    if (count > 0) {
      await this.outbox.emit({
        type: 'auth.logout',
        actor: row.employee.empId as `ACV-${string}`,
        payload: { empId: row.employee.empId, sessionId: row.id, reason },
      });
      if (reason === 'idle_timeout') await this.closeIdleAttendance(row.employeeId);
    }
    return count > 0;
  }

  /**
   * Marks all the person's live web sessions (not ended, not past their absolute end) as checked in or not, in PostgreSQL
   * (the record) and in their cached copies. Called by the attendance module after a check-in (true) and after a manual or
   * automatic check-out (false). Only the server calls it; nothing a browser sends can set it.
   */
  async setOnTheClock(employeeId: string, on: boolean): Promise<void> {
    const now = this.clock.now();
    const live = await this.prisma.session.findMany({
      where: { employeeId, revokedAt: null, absoluteExpiresAt: { gt: now } },
      select: { id: true, tokenHash: true },
    });
    if (!live.length) return;
    await this.prisma.session.updateMany({ where: { id: { in: live.map((s) => s.id) }, revokedAt: null }, data: { onTheClock: on } });
    for (const { tokenHash } of live) {
      const cached = await this.store.get(tokenHash);
      if (!cached || cached.onTheClock === on) continue;
      cached.onTheClock = on;
      await this.store.set(tokenHash, cached, (cached.absoluteExpiresAt - now.getTime()) / 1000);
    }
  }

  /**
   * The person's newest "last active" time over their fully signed-in web sessions, or null if there is none: live sessions
   * from the cached copy when there is one (exact), else from PostgreSQL; ended sessions from PostgreSQL (exact, end() writes
   * it). Reading it does not count as activity. Used by the attendance idle check (plan 7.6).
   *
   * A session still in an unfinished login never counts: knowing the password alone must not keep an attendance session open.
   * For a person who must use an authenticator code, only sessions that passed it (two_factor_verified_at set) count; a live
   * session also does not count while the person must still change a temporary password. (The stage is not stored on the row:
   * it is worked out from the person's current login facts, as on every request.)
   */
  async lastActivityOf(employeeId: string): Promise<Date | null> {
    const state = await this.authState.get(employeeId);
    if (!state) return null;
    const needsCode = state.twoFactorRequired || state.twoFactorEnabled;
    const signedIn = needsCode ? { twoFactorVerifiedAt: { not: null } } : {};
    const [live, newestEnded] = await Promise.all([
      state.mustChangePassword
        ? Promise.resolve([] as Array<{ tokenHash: string; lastActiveAt: Date }>)
        : this.prisma.session.findMany({ where: { employeeId, revokedAt: null, ...signedIn }, select: { tokenHash: true, lastActiveAt: true } }),
      this.prisma.session.findFirst({
        where: { employeeId, revokedAt: { not: null }, ...signedIn },
        orderBy: { lastActiveAt: 'desc' },
        select: { lastActiveAt: true },
      }),
    ]);
    let newest = newestEnded?.lastActiveAt.getTime() ?? null;
    for (const row of live) {
      const cached = await this.store.get(row.tokenHash);
      const at = Math.max(cached?.lastActiveAt ?? 0, row.lastActiveAt.getTime());
      if (newest === null || at > newest) newest = at;
    }
    return newest === null ? null : new Date(newest);
  }

  /** Ends every session of a person (every device), optionally keeping one. Returns how many were ended. */
  async endAllFor(employeeId: string, reason: EndReason, exceptSessionId?: string): Promise<number> {
    const active = await this.prisma.session.findMany({
      where: { employeeId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      select: { id: true },
    });
    let ended = 0;
    for (const { id } of active) {
      if (await this.end(id, reason)) ended++;
    }
    return ended;
  }

  /** Live sessions of one person, newest first (for "My devices"). */
  async listActive(employeeId: string) {
    return this.prisma.session.findMany({
      where: { employeeId, revokedAt: null, absoluteExpiresAt: { gt: this.clock.now() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, device: true, browser: true, os: true, city: true, ip: true, createdAt: true, lastActiveAt: true, tokenHash: true },
    });
  }

  /**
   * Ends sessions that ran out of time while nobody was making requests (nothing else would notice).
   * Runs every minute. Redis has the exact "last active" time, PostgreSQL a slightly older one. The candidates: past their
   * absolute end (12 hours, or a stored 2:00 AM), idle in PostgreSQL for over 30 minutes, or not checked in and signed in
   * before the latest 2:00 AM (their 2:00 AM has come), whether marked "on the clock" or not. Such a session goes on only
   * when its PostgreSQL mark says "on the clock" AND the attendance module confirms an open attendance session (checkedInNow,
   * asked once per person per sweep), the same rule as on a request.
   */
  async sweepExpired(): Promise<number> {
    const now = this.clock.now();
    const nowMs = now.getTime();
    const candidates = await this.prisma.session.findMany({
      where: {
        revokedAt: null,
        OR: [
          { absoluteExpiresAt: { lt: now } },
          { lastActiveAt: { lt: new Date(nowMs - IDLE_LIMIT_MS) } },
          { createdAt: { lt: new Date(lastNightlySignOutAtOrBefore(nowMs)) } },
        ],
      },
      select: { id: true, employeeId: true, tokenHash: true, lastActiveAt: true, absoluteExpiresAt: true, createdAt: true, onTheClock: true },
      take: 500,
    });
    const checkedIn = new Map<string, Promise<boolean>>();
    let ended = 0;
    for (const row of candidates) {
      const cached = await this.store.get(row.tokenHash);
      const facts = {
        nowMs,
        createdAtMs: row.createdAt.getTime(),
        absoluteExpiresAtMs: row.absoluteExpiresAt.getTime(),
        lastActiveAtMs: Math.max(cached?.lastActiveAt ?? 0, row.lastActiveAt.getTime()),
        idleLimitMs: IDLE_LIMIT_MS,
      };
      let onTheClock = false;
      if (row.onTheClock && sessionEndReason({ ...facts, onTheClock: false }) === 'max_duration' && sessionEndReason({ ...facts, onTheClock: true }) !== 'max_duration') {
        // Only the 2:00 AM rule decides: ask the attendance module (once per person in this sweep).
        let answer = checkedIn.get(row.employeeId);
        if (!answer) {
          answer = this.checkedInNow(row.employeeId, true);
          checkedIn.set(row.employeeId, answer);
        }
        onTheClock = await answer;
      }
      const reason = sessionEndReason({ ...facts, onTheClock });
      if (reason && (await this.end(row.id, reason))) ended++;
    }
    if (ended) this.logger.log(`Ended ${ended} expired session(s)`);
    return ended;
  }
}
