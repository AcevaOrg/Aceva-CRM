import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type {
  AUTH_SECURITY_KINDS,
  ChangePasswordRequest,
  DisableTwoFactorRequest,
  StepUpRequest,
  StepUpResponse,
  ForgotPasswordRequest,
  LoginHistoryItem,
  LoginRequest,
  LoginResult,
  LogoutReason,
  LogoutRequest,
  MeResponse,
  ResetPasswordRequest,
  SessionInfo,
  TwoFactorSetupResponse,
  TwoFactorStatus,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { ScopeService } from '../access/scope.service';
import { Clock } from '../common/clock';
import { escapeHtml } from '../common/text-safety';
import { ENV } from '../config/config.module';
import { twoFactorOn, type Env } from '../config/env';
import { OutboxService } from '../events/outbox.service';
import { Prisma } from '../generated/prisma/client';
import type { SessionStage } from '../identity/identity.provider';
import { Mailer } from '../mail/mailer';
import { PrismaService } from '../prisma/prisma.service';
import { AuthStateService } from './auth-state.service';
import { CryptoService } from './crypto.service';
import { LoginThrottleService } from './login-throttle.service';
import { PasswordService } from './password.service';
import { idleLogoutIsGenuine } from './session/session-limits';
import { EndReason, SessionService } from './session/session.service';
import { StepUpService } from './step-up.service';
import { TotpService } from './totp.service';

/**
 * Wrong passwords before the account locks (plan section 6). Counting stops while an account is locked, so a locked
 * account with at least this many failed attempts was locked by wrong passwords; an administrator's lock has fewer.
 */
export const MAX_FAILED_PASSWORDS = 5;
export const RESET_LINK_MINUTES = 15;
/** The link in the welcome email. Longer than a reset link: a new person may not open their mail for a few days. */
export const WELCOME_LINK_DAYS = 7;
const RESET_REQUESTS_PER_HOUR = 3;
/** Wrong authenticator codes (or "confirm again" answers) per person in 15 minutes; after that no code is checked. */
export const MAX_WRONG_CODES = 5;
/** Logins of one person still waiting for their code or new password; a newer login ends the oldest beyond this. */
export const MAX_UNFINISHED_SESSIONS = 3;
/** The company's own mail. For these the reset link is the only way back in; others may also get a temporary password. */
const OFFICIAL_EMAIL_DOMAIN = '@acevatech.com';

/** What the controller needs to set (or clear) the session cookie. */
export interface IssuedSession {
  token: string;
  csrfToken: string;
  rememberMe: boolean;
  absoluteExpiresAt: number;
}

type FailureReason = 'invalid_credentials' | 'locked' | 'rate_limited' | 'two_factor_failed' | 'disabled';
type SecurityKind = (typeof AUTH_SECURITY_KINDS)[number];
/** The result of one answer check (see checkAnswer): `wrong` = an answer was looked at and was wrong. */
type AnswerOutcome<T> = { ok: true; value: T } | { ok: false; wrong: boolean; limitReached: boolean };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Employee ID login (plan section 6): password, optional or mandatory authenticator code, lockout after five
 * wrong passwords, secure password reset, forced logout, and the events Module 4 will read.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly crypto: CryptoService,
    private readonly totp: TotpService,
    private readonly sessions: SessionService,
    private readonly throttle: LoginThrottleService,
    private readonly state: AuthStateService,
    private readonly permissions: PermissionService,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly mailer: Mailer,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    private readonly stepUpCheck: StepUpService,
  ) {}

  // ===================================================================== login

  async login(dto: LoginRequest, client: RequestInfo): Promise<{ result: LoginResult; session?: IssuedSession }> {
    const ip = client.ip ?? 'unknown';

    // Per-address rate limit: slow down, then block for a while.
    const decision = await this.throttle.check(ip);
    if (decision.blocked) {
      await this.recordFailure(dto.empId, null, client, 'rate_limited');
      return { result: { status: 'rate_limited', retryAfterSec: decision.retryAfterSec } };
    }
    if (decision.delayMs) await sleep(decision.delayMs);

    const employee = await this.prisma.employee.findUnique({
      where: { empId: dto.empId },
      select: {
        id: true,
        empId: true,
        status: true,
        credential: { select: { passwordHash: true, lockedAt: true, loginDisabledAt: true } },
      },
    });

    // Unknown Emp-ID or no credential: take the same time as a real check and say nothing useful.
    if (!employee || !employee.credential) {
      await this.passwords.burnTime(dto.password);
      await this.recordFailure(dto.empId, null, client, 'invalid_credentials');
      return { result: { status: 'invalid' } };
    }
    if (employee.status === 'left' || employee.credential.loginDisabledAt) {
      await this.passwords.burnTime(dto.password);
      await this.recordFailure(dto.empId, employee, client, 'disabled');
      return { result: { status: 'invalid' } };
    }
    if (employee.credential.lockedAt) {
      await this.recordFailure(dto.empId, employee, client, 'locked');
      return { result: { status: 'locked' } };
    }
    // Too many wrong authenticator codes (or "confirm again" answers) recently: no new login until the 15 minutes have
    // passed, so nobody can open fresh half-finished logins to keep guessing. Asked BEFORE the password is checked, so
    // the answer never tells whether a password was right.
    const codeWaitSec = await this.throttle.twoFactorRetryAfterSec(employee.id, MAX_WRONG_CODES);
    if (codeWaitSec > 0) {
      await this.recordFailure(dto.empId, employee, client, 'rate_limited');
      return { result: { status: 'rate_limited', retryAfterSec: codeWaitSec } };
    }

    if (!(await this.passwords.verify(employee.credential.passwordHash, dto.password))) {
      const locked = await this.countWrongPassword(employee, dto.empId, client);
      // The number of attempts left is not revealed (it would show which Emp-IDs are real).
      return { result: { status: locked ? 'locked' : 'invalid' } };
    }

    // Correct password.
    await this.prisma.credential.update({ where: { employeeId: employee.id }, data: { failedAttempts: 0 } });
    if (this.passwords.needsRehash(employee.credential.passwordHash)) {
      await this.prisma.credential.update({ where: { employeeId: employee.id }, data: { passwordHash: await this.passwords.hash(dto.password) } });
    }
    const authState = await this.state.get(employee.id);
    if (!authState) return { result: { status: 'invalid' } };

    const rememberMe = !!dto.rememberMe && !authState.hasFinanceDuty; // no "remember me" for finance users
    const stage = this.state.stage(authState, false);
    if (stage !== 'ok') await this.makeRoomForUnfinishedLogin(employee.id);
    // Before the session exists, the attendance module closes an attendance session the person left idle for more than 30
    // minutes (at their last activity). If they are still checked in, the new session skips the 2:00 AM sign-out (plan D2).
    // A failing check is logged and never blocks the sign-in.
    const onTheClock = await this.sessions.closeIdleAttendance(employee.id);
    const issued = await this.sessions.create({
      employeeId: employee.id,
      empId: employee.empId,
      rememberMe,
      twoFactorVerified: false,
      ip,
      userAgent: client.userAgent,
      onTheClock,
    });
    await this.throttle.record({ empIdAttempted: dto.empId, employeeId: employee.id, ip, userAgent: client.userAgent, success: true });
    await this.outbox.emit({
      type: 'auth.login',
      actor: employee.empId as `ACV-${string}`,
      payload: { empId: employee.empId, sessionId: issued.session.id, ip, userAgent: client.userAgent?.slice(0, 300) ?? null },
    });

    return {
      result: { status: stage === 'ok' ? 'ok' : stage },
      session: { token: issued.token, csrfToken: issued.csrfToken, rememberMe, absoluteExpiresAt: issued.session.absoluteExpiresAt },
    };
  }

  /**
   * One wrong password (at login, or as the current password when changing it). Counted atomically, so several
   * simultaneous wrong guesses cannot slip past the limit, and only while the account is not locked: once it is locked
   * (by this rule or by an administrator) the counter stays as it was, which is how resetPassword tells the two apart.
   * Returns true when the account is now locked.
   */
  private async countWrongPassword(employee: { id: string; empId: string }, empIdAttempted: string, client: RequestInfo): Promise<boolean> {
    const now = this.clock.now();
    const rows = await this.prisma.$queryRaw<Array<{ failed_attempts: number; locked_at: Date | null }>>`
      UPDATE credentials
      SET failed_attempts = failed_attempts + 1,
          locked_at = CASE WHEN failed_attempts + 1 >= ${MAX_FAILED_PASSWORDS} THEN ${now} ELSE locked_at END,
          updated_at = ${now}
      WHERE employee_id = ${employee.id}::uuid AND locked_at IS NULL
      RETURNING failed_attempts, locked_at`;
    const lockedNow = !!rows[0]?.locked_at;
    if (lockedNow) {
      await this.audit.record({
        actorId: null,
        action: 'auth.account.locked',
        targetType: 'employee',
        targetId: employee.empId,
        reason: `${MAX_FAILED_PASSWORDS} wrong passwords`,
        details: { failedAttempts: rows[0].failed_attempts },
        ...client,
      });
      await this.securityEvent(employee.empId, 'account_locked', null);
    }
    // No row: a simultaneous request (or an administrator) locked the account in the meantime.
    const locked = lockedNow || rows.length === 0;
    await this.recordFailure(empIdAttempted, employee, client, locked ? 'locked' : 'invalid_credentials');
    return locked;
  }

  /**
   * At most MAX_UNFINISHED_SESSIONS logins of one person may wait for their code or new password: before another one is
   * opened, the oldest beyond that end (as if logged out from the newer device).
   */
  private async makeRoomForUnfinishedLogin(employeeId: string): Promise<void> {
    const older = await this.prisma.session.findMany({
      where: { employeeId, revokedAt: null, twoFactorVerifiedAt: null },
      orderBy: { createdAt: 'desc' },
      skip: MAX_UNFINISHED_SESSIONS - 1,
      select: { id: true },
    });
    for (const { id } of older) await this.sessions.end(id, 'user_other_device');
  }

  private async recordFailure(empIdAttempted: string, employee: { id: string; empId: string } | null, client: RequestInfo, reason: FailureReason, tx?: Prisma.TransactionClient): Promise<void> {
    const ip = client.ip ?? 'unknown';
    await this.throttle.record({ empIdAttempted, employeeId: employee?.id ?? null, ip, userAgent: client.userAgent, success: false, failureReason: reason }, tx);
    await this.outbox.emit(
      {
        type: 'auth.login_failed',
        actor: (employee?.empId as `ACV-${string}` | undefined) ?? 'system',
        payload: { empIdAttempted: empIdAttempted.slice(0, 40), empId: (employee?.empId as `ACV-${string}` | undefined) ?? null, reason, ip, userAgent: client.userAgent?.slice(0, 300) ?? null },
      },
      tx,
    );
  }

  // ===================================================================== who am I

  async me(actor: Actor, sessionToken: string | null, stage: SessionStage): Promise<MeResponse> {
    // What the person may do and their login state are independent reads: together (one round trip).
    const [access, authState] = await Promise.all([this.permissions.getEffectiveAccess(actor.id), this.state.get(actor.id)]);
    return {
      empId: actor.empId,
      name: actor.fullName,
      level: actor.levelNumber,
      roleKey: actor.roleKey,
      duties: access.duties,
      permissions: [...access.permissions].sort(),
      twoFactorRequired: access.twoFactorRequired,
      twoFactorEnabled: !!authState?.twoFactorEnabled,
      stage,
      csrfToken: sessionToken ? this.crypto.csrfTokenFor(sessionToken) : '',
      rememberAllowed: !authState?.hasFinanceDuty,
    };
  }

  // ===================================================================== two-step login (TOTP)

  /** Starts setting up an authenticator app. The secret is shown once and stored encrypted. */
  async twoFactorSetup(actor: Actor): Promise<TwoFactorSetupResponse> {
    if (!twoFactorOn(this.env)) throw new ConflictException({ statusCode: 409, code: 'two_factor_off', message: 'Two-step login is switched off on this system' });
    const existing = await this.prisma.totpSecret.findUnique({ where: { employeeId: actor.id }, select: { confirmedAt: true } });
    if (existing?.confirmedAt) throw new ConflictException({ statusCode: 409, code: 'already_enabled', message: 'Two-step login is already set up' });
    const secret = this.totp.newSecret();
    const data = { secretEncrypted: this.crypto.encrypt(secret), keyId: 'v1', confirmedAt: null, lastUsedStep: null, updatedBy: actor.id };
    await this.prisma.totpSecret.upsert({ where: { employeeId: actor.id }, update: data, create: { employeeId: actor.id, createdBy: actor.id, ...data } });
    return { secret, otpauthUrl: this.totp.otpauthUrl(actor.empId, secret) };
  }

  /**
   * Checks the 6-digit code on the server. The first correct code also confirms the set-up. The same code cannot be used
   * twice. Five wrong codes in 15 minutes (counted per person, over every session) end this login and every other
   * unfinished login of the person; after that no code is checked until the 15 minutes have passed (checkAnswer).
   */
  async twoFactorVerify(actor: Actor, sessionId: string, code: string, client: RequestInfo): Promise<{ stage: SessionStage }> {
    const outcome = await this.checkAnswer(actor, client, async (tx) => {
      const row = await tx.totpSecret.findUnique({ where: { employeeId: actor.id } });
      if (!row) throw new BadRequestException({ statusCode: 400, code: 'two_factor_not_set_up', message: 'Set up the authenticator app first' });
      const now = this.clock.now();
      const check = this.totp.verify(this.crypto.decrypt(row.secretEncrypted), code, now, row.lastUsedStep === null ? null : Number(row.lastUsedStep));
      if (!check.valid) return null;
      const { count } = await tx.totpSecret.updateMany({
        where: { employeeId: actor.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: check.step! } }] },
        data: { lastUsedStep: check.step!, ...(row.confirmedAt ? {} : { confirmedAt: now }) },
      });
      return count > 0 ? { confirmedNow: !row.confirmedAt } : null;
    });

    if (!outcome.ok) {
      if (outcome.limitReached) await this.tooManyWrongAnswers(actor, sessionId, client, 'Too many wrong codes. Please log in again.');
      throw new BadRequestException({ statusCode: 400, code: 'invalid_code', message: 'That code is not right. Try the current code from your app.' });
    }
    if (outcome.value.confirmedNow) {
      await this.prisma.credential.updateMany({ where: { employeeId: actor.id }, data: { mustEnrollTwoFactor: false } });
      await this.audit.record({ actorId: actor.id, action: 'auth.2fa.enabled', targetType: 'employee', targetId: actor.empId, ...client });
      await this.securityEvent(actor.empId, 'two_factor_enabled', actor.empId);
    }
    await this.sessions.markTwoFactorVerified(sessionId);
    const state = await this.state.get(actor.id);
    return { stage: state ? this.state.stage(state, true) : 'ok' };
  }

  /**
   * "Confirm again" for risky actions (plan section 6): the password, and the current authenticator code for people who
   * use one. Both are checked HERE, on the server. A correct answer makes risky actions available for 5 minutes in this
   * session only. Five wrong answers in 15 minutes (shared with the login codes) end the session and the person's
   * unfinished logins, and nothing is checked after that until the 15 minutes have passed. A code works once, so a code
   * that was just used to log in cannot be used again within the same 30 seconds.
   */
  async stepUp(actor: Actor, sessionId: string, dto: StepUpRequest, client: RequestInfo): Promise<StepUpResponse> {
    const codesOn = twoFactorOn(this.env);
    const outcome = await this.checkAnswer(actor, client, async (tx) => {
      const credential = await tx.credential.findUnique({ where: { employeeId: actor.id }, select: { passwordHash: true } });
      const totp = await tx.totpSecret.findUnique({ where: { employeeId: actor.id } });
      const usesCode = codesOn && !!totp?.confirmedAt;
      if (usesCode && !dto.code) {
        throw new BadRequestException({ statusCode: 400, code: 'code_required', message: 'Enter the 6-digit code from your authenticator app' });
      }
      if (!credential || !(await this.passwords.verify(credential.passwordHash, dto.password))) return null;
      if (!usesCode) return true;
      const check = this.totp.verify(this.crypto.decrypt(totp!.secretEncrypted), dto.code!, this.clock.now(), totp!.lastUsedStep === null ? null : Number(totp!.lastUsedStep));
      if (!check.valid) return null;
      const { count } = await tx.totpSecret.updateMany({
        where: { employeeId: actor.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: check.step! } }] },
        data: { lastUsedStep: check.step! },
      });
      return count > 0 ? true : null;
    });

    if (!outcome.ok) {
      if (outcome.wrong) await this.audit.record({ actorId: actor.id, action: 'auth.step_up.failed', targetType: 'employee', targetId: actor.empId, outcome: 'denied', ...client });
      if (outcome.limitReached) await this.tooManyWrongAnswers(actor, sessionId, client, 'Too many wrong answers. Please log in again.');
      // The same answer whichever part was wrong: it does not tell an attacker which one to fix.
      throw new BadRequestException({ statusCode: 400, code: 'invalid_credentials', message: codesOn ? 'The password or the code is not right' : 'The password is not right' });
    }
    await this.sessions.markStepUp(sessionId);
    await this.audit.record({ actorId: actor.id, action: 'auth.step_up', targetType: 'employee', targetId: actor.empId, ...client });
    return { ok: true, validForSec: SessionService.STEP_UP_VALID_MS / 1000 };
  }

  /** Switch two-step login off. Only possible where it is optional, and needs the password and a current code. */
  async twoFactorDisable(actor: Actor, dto: DisableTwoFactorRequest, client: RequestInfo): Promise<void> {
    const state = await this.state.get(actor.id);
    if (!state) throw new NotFoundException('Employee not found');
    if (state.twoFactorRequired) {
      throw new ForbiddenException({ statusCode: 403, code: 'two_factor_required', message: 'Two-step login is required for your level or duty' });
    }
    const outcome = await this.checkAnswer(actor, client, async (tx) => {
      const credential = await tx.credential.findUnique({ where: { employeeId: actor.id }, select: { passwordHash: true } });
      const row = await tx.totpSecret.findUnique({ where: { employeeId: actor.id } });
      const check = row?.confirmedAt ? this.totp.verify(this.crypto.decrypt(row.secretEncrypted), dto.code, this.clock.now(), row.lastUsedStep === null ? null : Number(row.lastUsedStep)) : { valid: false };
      if (!credential || !row || !check.valid || !(await this.passwords.verify(credential.passwordHash, dto.password))) return null;
      // A competing request that used the same code first makes this one count as wrong.
      const removed = await tx.totpSecret.deleteMany({
        where: { employeeId: actor.id, secretEncrypted: row.secretEncrypted, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: check.step! } }] },
      });
      return removed.count > 0 ? true : null;
    });
    if (!outcome.ok) {
      if (!outcome.wrong) throw new ForbiddenException({ statusCode: 403, code: 'too_many_wrong_codes', message: 'Too many wrong answers. Try again later.' });
      throw new BadRequestException({ statusCode: 400, code: 'invalid_credentials', message: 'The password or the code is not right' });
    }
    await this.audit.record({ actorId: actor.id, action: 'auth.2fa.disabled', targetType: 'employee', targetId: actor.empId, ...client });
    await this.securityEvent(actor.empId, 'two_factor_disabled', actor.empId);
  }

  async twoFactorStatus(actor: Actor): Promise<TwoFactorStatus> {
    const [state, row] = await Promise.all([
      this.state.get(actor.id),
      this.prisma.totpSecret.findUnique({ where: { employeeId: actor.id }, select: { confirmedAt: true } }),
    ]);
    const available = twoFactorOn(this.env);
    const confirmedAt = available ? row?.confirmedAt : undefined;
    return { required: !!state?.twoFactorRequired, enabled: !!confirmedAt, enabledAt: confirmedAt?.toISOString(), available };
  }

  /**
   * Checks one answer of a person (an authenticator code, or the password and a code) so that parallel requests cannot
   * outrun the limit. A PostgreSQL advisory lock (held for this transaction, so on every server) lets one check per person
   * run at a time; a second one that arrives meanwhile is turned away at once with 429 (nobody sends two codes together)
   * instead of waiting and holding a database connection. Inside the lock the recent wrong answers are counted BEFORE the
   * answer is looked at: at the limit nothing is checked. A wrong answer is recorded in the same transaction, so the next
   * check sees it. `check` returns null for a wrong answer; everything it reads and writes goes through `tx`.
   */
  private async checkAnswer<T>(actor: Actor, client: RequestInfo, check: (tx: Prisma.TransactionClient) => Promise<T | null>): Promise<AnswerOutcome<T>> {
    return this.prisma.$transaction(
      async (tx): Promise<AnswerOutcome<T>> => {
        const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`auth_answer:${actor.id}`}, 0)) AS locked`;
        if (!lock?.locked) {
          throw new HttpException({ statusCode: 429, code: 'check_in_progress', message: 'Another check is still running. Try again in a moment.' }, HttpStatus.TOO_MANY_REQUESTS);
        }
        if ((await this.throttle.recentTwoFactorFailures(actor.id, tx)) >= MAX_WRONG_CODES) return { ok: false, wrong: false, limitReached: true };
        const value = await check(tx);
        if (value !== null) return { ok: true, value };
        await this.recordFailure(actor.empId, { id: actor.id, empId: actor.empId }, client, 'two_factor_failed', tx);
        return { ok: false, wrong: true, limitReached: (await this.throttle.recentTwoFactorFailures(actor.id, tx)) >= MAX_WRONG_CODES };
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  }

  /**
   * The limit of wrong answers is reached: this session ends, and so does every unfinished login of the person (one
   * waiting for its code), so none of them can be used to keep guessing. Always throws 403 too_many_wrong_codes.
   */
  private async tooManyWrongAnswers(actor: Actor, sessionId: string | null, client: RequestInfo, message: string): Promise<never> {
    await this.audit.record({ actorId: actor.id, action: 'auth.2fa.too_many_failures', targetType: 'employee', targetId: actor.empId, outcome: 'denied', ...client });
    const state = await this.state.get(actor.id);
    // Without a code to give (two-step login neither on nor required) no other login is waiting for one.
    const codeStage = !!state && (state.twoFactorEnabled || state.twoFactorRequired || state.mustChangePassword);
    const unfinished = codeStage
      ? await this.prisma.session.findMany({ where: { employeeId: actor.id, revokedAt: null, twoFactorVerifiedAt: null }, select: { id: true } })
      : [];
    const ids = new Set(unfinished.map((s) => s.id));
    if (sessionId) ids.add(sessionId);
    for (const id of ids) await this.sessions.end(id, 'too_many_wrong_codes');
    throw new ForbiddenException({ statusCode: 403, code: 'too_many_wrong_codes', message });
  }

  // ===================================================================== passwords

  /**
   * Sets a new password: at least 10 characters, not one of the last 3. All sessions on every device end at
   * once; the current device gets a fresh session so the person stays logged in.
   *
   * An unfinished login may do this only when choosing a new password IS the step it is on (a temporary password). At the
   * "enter your code" step the password alone has not proved who this is, so it is refused there. A wrong current
   * password counts like a wrong password at login (lockout after five, and the per-address limit).
   */
  async changePassword(actor: Actor, sessionId: string, dto: ChangePasswordRequest, client: RequestInfo): Promise<{ session: IssuedSession; stage: SessionStage }> {
    const credential = await this.prisma.credential.findUnique({ where: { employeeId: actor.id }, select: { passwordHash: true, mustChangePassword: true, lockedAt: true } });
    if (!credential) throw new NotFoundException('No login for this employee');
    const previous = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { twoFactorVerifiedAt: true, rememberMe: true } });
    const before = await this.state.get(actor.id);
    const stageNow = before ? this.state.stage(before, !!previous?.twoFactorVerifiedAt) : 'ok';
    if (stageNow !== 'ok' && stageNow !== 'password_change_required') {
      throw new ForbiddenException({ statusCode: 403, code: 'auth_incomplete', message: 'Finish logging in first', stage: stageNow });
    }
    // A locked account answers no password question (otherwise the lock would not stop the guessing).
    if (credential.lockedAt) throw new ForbiddenException({ statusCode: 403, code: 'account_locked', message: 'This account is locked' });

    // A normal change proves the current password; a first-login change already did (the temporary password).
    if (!credential.mustChangePassword || dto.currentPassword) {
      if (!dto.currentPassword || !(await this.passwords.verify(credential.passwordHash, dto.currentPassword))) {
        if (dto.currentPassword) await this.countWrongPassword(actor, actor.empId, client);
        throw new BadRequestException({ statusCode: 400, code: 'wrong_current_password', message: 'The current password is not right' });
      }
    }

    await this.setPassword(actor.id, dto.newPassword, { mustChange: false, actorId: actor.id });
    await this.sessions.endAllFor(actor.id, 'password_changed');
    await this.audit.record({ actorId: actor.id, action: 'auth.password.changed', targetType: 'employee', targetId: actor.empId, ...client });
    await this.securityEvent(actor.empId, 'password_changed', actor.empId);

    // The replacement session is a new sign-in: a person who is checked in keeps skipping the 2:00 AM sign-out (plan D2).
    const onTheClock = await this.sessions.closeIdleAttendance(actor.id);
    const issued = await this.sessions.create({
      employeeId: actor.id,
      empId: actor.empId,
      rememberMe: previous?.rememberMe ?? false,
      twoFactorVerified: !!previous?.twoFactorVerifiedAt,
      ip: client.ip,
      userAgent: client.userAgent,
      onTheClock,
    });
    const state = await this.state.get(actor.id);
    return {
      session: { token: issued.token, csrfToken: issued.csrfToken, rememberMe: issued.session.rememberMe, absoluteExpiresAt: issued.session.absoluteExpiresAt },
      stage: state ? this.state.stage(state, issued.session.twoFactorVerified) : 'ok',
    };
  }

  /**
   * Validates and stores a password (Argon2id hash only) and remembers it in the history.
   * Throws a 400 for a short password or a reused one.
   */
  async setPassword(employeeId: string, password: string, options: { mustChange: boolean; actorId: string | null; unlock?: boolean }): Promise<void> {
    const problems = this.passwords.violations(password);
    if (problems.length) throw new BadRequestException({ statusCode: 400, code: 'weak_password', message: problems.join('. '), violations: problems });
    const hash = await this.passwords.hash(password);
    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      if (await this.passwords.isReused(tx, employeeId, password)) {
        throw new BadRequestException({ statusCode: 400, code: 'password_reused', message: 'You cannot reuse any of your last 3 passwords' });
      }
      await this.writeCredential(tx, employeeId, hash, now, options);
    });
  }

  /** Creates or replaces the credential row and adds the new hash to the history. */
  private async writeCredential(tx: Prisma.TransactionClient, employeeId: string, hash: string, now: Date, options: { mustChange: boolean; actorId: string | null }): Promise<void> {
    // A password replacement invalidates every outstanding recovery link in
    // the same transaction, including temporary/welcome password changes.
    await tx.passwordResetToken.updateMany({ where: { employeeId, usedAt: null }, data: { usedAt: now } });
    await tx.credential.upsert({
      where: { employeeId },
      update: { passwordHash: hash, mustChangePassword: options.mustChange, passwordChangedAt: now, failedAttempts: 0, updatedBy: options.actorId },
      create: { employeeId, passwordHash: hash, mustChangePassword: options.mustChange, passwordChangedAt: now, createdBy: options.actorId },
    });
    await tx.passwordHistory.create({ data: { employeeId, passwordHash: hash, createdAt: now, createdBy: options.actorId } });
  }

  /**
   * Creates the login of a new employee with a temporary password that must be changed at first login.
   * Used by the employee joining workflow (Module 3). Returns the temporary password once.
   */
  async provisionCredential(employeeId: string, actorId: string | null, password?: string, tx?: Prisma.TransactionClient): Promise<string> {
    const temporary = password ?? this.passwords.generateTemporaryPassword();
    const hash = await this.passwords.hash(temporary);
    const run = (client: Prisma.TransactionClient) => this.writeCredential(client, employeeId, hash, this.clock.now(), { mustChange: true, actorId });
    if (tx) await run(tx);
    else await this.prisma.$transaction(run);
    return temporary;
  }

  /**
   * A new temporary password for someone who has not yet finished their first login (used to resend the welcome
   * email). Refused once the person has chosen their own password.
   */
  async issueWelcomePassword(employeeId: string, actorId: string): Promise<string> {
    const credential = await this.prisma.credential.findUnique({ where: { employeeId }, select: { mustChangePassword: true } });
    if (!credential) throw new NotFoundException('No login for this employee');
    if (!credential.mustChangePassword) {
      throw new ConflictException({ statusCode: 409, code: 'already_activated', message: 'This person has already chosen their own password' });
    }
    const temporary = this.passwords.generateTemporaryPassword();
    const hash = await this.passwords.hash(temporary);
    await this.prisma.$transaction((tx) => this.writeCredential(tx, employeeId, hash, this.clock.now(), { mustChange: true, actorId }));
    await this.sessions.endAllFor(employeeId, 'password_changed');
    const people = await this.prisma.employee.findMany({ where: { id: { in: [employeeId, actorId] } }, select: { id: true, empId: true } });
    const empIdOf = (id: string) => people.find((p) => p.id === id)?.empId ?? null;
    const target = empIdOf(employeeId);
    if (target) await this.securityEvent(target, 'temporary_password_set', empIdOf(actorId), empIdOf(actorId));
    return temporary;
  }

  /**
   * The one-time link of the welcome email: the new person chooses their own password with it, so no password is ever sent.
   * It works once, for WELCOME_LINK_DAYS days, and older links of this person stop working. Only the hash is stored.
   * The page it opens (`welcome=1`) also shows the tracking policy.
   */
  async createWelcomeLink(employeeId: string, actorId: string): Promise<string> {
    const now = this.clock.now();
    const token = this.crypto.randomToken(32);
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.updateMany({ where: { employeeId, usedAt: null }, data: { usedAt: now } });
      await tx.passwordResetToken.create({
        data: { employeeId, tokenHash: this.crypto.sha256(token), expiresAt: new Date(now.getTime() + WELCOME_LINK_DAYS * 86_400_000), createdAt: now, createdBy: actorId },
      });
    });
    return `${this.env.APP_URL}/reset-password?token=${encodeURIComponent(token)}&welcome=1`;
  }

  /** Sends a one-time reset link to the email on the account (company or personal). Always answers the same way. */
  async forgotPassword(dto: ForgotPasswordRequest, client: RequestInfo): Promise<void> {
    const now = this.clock.now();
    const employee = await this.prisma.employee.findUnique({
      where: { empId: dto.empId },
      select: { id: true, empId: true, fullName: true, status: true, officialEmail: true, credential: { select: { loginDisabledAt: true, mustChangePassword: true } } },
    });
    const email = employee?.officialEmail?.toLowerCase();
    if (!employee || !employee.credential || employee.credential.loginDisabledAt || employee.status === 'left' || !email) {
      return; // no email on the account: the Director or HR sets a temporary password instead
    }
    const recent = await this.prisma.passwordResetToken.count({ where: { employeeId: employee.id, createdAt: { gte: new Date(now.getTime() - 3_600_000) } } });
    if (recent >= RESET_REQUESTS_PER_HOUR) return; // quietly limit mail-bombing

    const token = this.crypto.randomToken(32);
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.updateMany({ where: { employeeId: employee.id, usedAt: null }, data: { usedAt: now } }); // older links stop working
      await tx.passwordResetToken.create({
        data: { employeeId: employee.id, tokenHash: this.crypto.sha256(token), expiresAt: new Date(now.getTime() + RESET_LINK_MINUTES * 60_000), createdAt: now },
      });
    });
    await this.audit.record({ actorId: null, action: 'auth.password.reset_requested', targetType: 'employee', targetId: employee.empId, ...client });

    // Someone who never chose a password (say the welcome link ran out) gets the welcome screen, with the tracking policy.
    const welcome = employee.credential.mustChangePassword ? '&welcome=1' : '';
    const link = `${this.env.APP_URL}/reset-password?token=${encodeURIComponent(token)}${welcome}`;
    try {
      await this.mailer.send({
        to: email,
        subject: 'Reset your Aceva password',
        text: `Hello ${employee.fullName},\n\nUse this link to choose a new password. It works once and expires in ${RESET_LINK_MINUTES} minutes:\n\n${link}\n\nIf you did not ask for this, you can ignore this email. Your password has not changed.`,
        html: `<p>Hello ${escapeHtml(employee.fullName)},</p><p>Use this link to choose a new password. It works once and expires in ${RESET_LINK_MINUTES} minutes:</p><p><a href="${link}">Choose a new password</a></p><p>If you did not ask for this, you can ignore this email. Your password has not changed.</p>`,
      });
    } catch {
      // Already logged by the mailer. The person simply asks again; nothing is revealed here.
    }
  }

  /**
   * Uses a reset link once. Ends every session of the person. A lock caused by wrong passwords ends too (the person has
   * just proved they read the official mailbox), so nobody can keep the Owner or the Director out for good by typing
   * wrong passwords for their Emp-ID. A lock an administrator set, a disabled login and someone who has left stay as they
   * are.
   */
  async resetPassword(dto: ResetPasswordRequest, client: RequestInfo): Promise<void> {
    const now = this.clock.now();
    const tokenHash = this.crypto.sha256(dto.token);
    const invalid = () => new BadRequestException({ statusCode: 400, code: 'invalid_or_expired_link', message: 'This link is not valid any more. Ask for a new one.' });

    const row = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { employeeId: true, usedAt: true, expiresAt: true, employee: { select: { empId: true, status: true } } },
    });
    if (!row || row.usedAt || row.expiresAt <= now) throw invalid();

    const problems = this.passwords.violations(dto.newPassword);
    if (problems.length) throw new BadRequestException({ statusCode: 400, code: 'weak_password', message: problems.join('. '), violations: problems });

    const hash = await this.passwords.hash(dto.newPassword);
    const unlocked = await this.prisma.$transaction(async (tx) => {
      if (await this.passwords.isReused(tx, row.employeeId, dto.newPassword)) {
        throw new BadRequestException({ statusCode: 400, code: 'password_reused', message: 'You cannot reuse any of your last 3 passwords' });
      }
      // Single use: only one request can claim the link, even if two arrive together.
      const claimed = await tx.passwordResetToken.updateMany({ where: { tokenHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (claimed.count === 0) throw invalid();
      // Only a lock from wrong passwords: failed attempts stop counting once an account is locked (countWrongPassword),
      // and an administrator's lock is set below the limit (lockAccount), so it never matches here.
      const cleared =
        row.employee.status === 'left'
          ? 0
          : (
              await tx.credential.updateMany({
                where: { employeeId: row.employeeId, lockedAt: { not: null }, failedAttempts: { gte: MAX_FAILED_PASSWORDS }, loginDisabledAt: null },
                data: { lockedAt: null },
              })
            ).count;
      await this.writeCredential(tx, row.employeeId, hash, now, { mustChange: false, actorId: row.employeeId });
      return cleared > 0;
    });
    await this.sessions.endAllFor(row.employeeId, 'password_changed');
    await this.audit.record({ actorId: null, action: 'auth.password.reset', targetType: 'employee', targetId: row.employee.empId, ...client });
    await this.securityEvent(row.employee.empId, 'password_reset', row.employee.empId);
    if (unlocked) {
      await this.audit.record({
        actorId: null,
        action: 'auth.account.unlocked',
        targetType: 'employee',
        targetId: row.employee.empId,
        reason: 'Password reset with the emailed link',
        details: { by: 'password_reset' },
        ...client,
      });
      await this.securityEvent(row.employee.empId, 'account_unlocked', row.employee.empId);
    }
  }

  // ===================================================================== administration

  /**
   * A higher level (above them in the reporting line) or HR unlocks a locked account. The CEO / Founder / Owner
   * unlocks only his direct report (the Director), never anyone else: he manages nobody.
   *
   * `confirmIn`: the caller's session, when THIS method must ask for the recent confirm-again (the /auth route). It is
   * asked after the access check, so people who may not do this still just hear "no access". The activity screens'
   * unlock (ActivityControlsService) checks the confirm-again itself before calling, and leaves it out.
   */
  async unlock(actor: Actor, targetEmpId: string, reason: string | undefined, client: RequestInfo, confirmIn?: { sessionId: string | null }): Promise<void> {
    const target = await this.requireTarget(targetEmpId);
    const isOwner = actor.levelNumber === 1;
    const isHr = !isOwner && (await this.permissions.getEffectiveAccess(actor.id)).duties.includes('hr');
    const allowed = isOwner
      ? (await this.prisma.employee.count({ where: { id: target.id, reportsToId: actor.id } })) === 1 // his direct report only
      : isHr || (await this.scope.canAccess(actor.id, target.id, 'below'));
    if (!allowed) {
      await this.denyAdmin(actor, 'auth.account.unlock', target.empId, client);
    }
    if (confirmIn) await this.stepUpCheck.require(actor, confirmIn.sessionId, 'auth.unlock_account', { type: 'employee', id: target.empId }, client);
    const { count } = await this.prisma.credential.updateMany({ where: { employeeId: target.id, lockedAt: { not: null } }, data: { lockedAt: null, failedAttempts: 0, updatedBy: actor.id } });
    if (count === 0) throw new ConflictException({ statusCode: 409, code: 'not_locked', message: 'This account is not locked' });
    await this.audit.record({ actorId: actor.id, action: 'auth.account.unlocked', targetType: 'employee', targetId: target.empId, reason: reason ?? null, details: { byHrDuty: isHr }, ...client });
    await this.securityEvent(target.empId, 'account_unlocked', actor.empId, actor.empId);
  }

  /**
   * Module 4 admin control: lock someone's account. Every session ends at once and the person cannot sign in until it
   * is unlocked (unlock() above). THE CALLER CHECKS ACCESS: ActivityControlsService (backend/src/activity) allows it only
   * with session.force_logout AND auth.unlock_account (the Director and the CTO), for someone below the caller in the
   * reporting line, after a recent confirm-again.
   *
   * An account locked by wrong passwords can still be locked deliberately (a reset link ends a lock from wrong
   * passwords, not this one). The failed-attempt counter goes to 0, below the limit, which marks the lock as deliberate.
   */
  async lockAccount(actor: Actor, target: { id: string; empId: string }, reason: string, client: RequestInfo): Promise<{ ended: number }> {
    const { count } = await this.prisma.credential.updateMany({
      where: { employeeId: target.id, OR: [{ lockedAt: null }, { failedAttempts: { gte: MAX_FAILED_PASSWORDS } }] },
      data: { lockedAt: this.clock.now(), failedAttempts: 0, updatedBy: actor.id },
    });
    if (count === 0) {
      if (!(await this.prisma.credential.count({ where: { employeeId: target.id } }))) throw new NotFoundException('This employee has no login');
      throw new ConflictException({ statusCode: 409, code: 'already_locked', message: 'This account is already locked' });
    }
    const ended = await this.sessions.endAllFor(target.id, 'forced');
    await this.audit.record({ actorId: actor.id, action: 'auth.account.locked', targetType: 'employee', targetId: target.empId, reason, details: { by: 'administrator', ended }, ...client });
    await this.securityEvent(target.empId, 'account_locked', actor.empId, actor.empId);
    return { ended };
  }

  /** An administrator ends every session of someone below them, on every device, at once (after a recent confirm-again). */
  async forceLogout(actor: Actor, sessionId: string | null, targetEmpId: string, reason: string | undefined, client: RequestInfo): Promise<{ ended: number }> {
    const target = await this.requireTarget(targetEmpId);
    if (!(await this.scope.canAccess(actor.id, target.id, 'below'))) await this.denyAdmin(actor, 'auth.session.force_logout', target.empId, client);
    await this.stepUpCheck.require(actor, sessionId, 'auth.session.force_logout', { type: 'employee', id: target.empId }, client);
    const ended = await this.sessions.endAllFor(target.id, 'forced');
    await this.audit.record({ actorId: actor.id, action: 'auth.session.forced_logout', targetType: 'employee', targetId: target.empId, reason: reason ?? null, details: { ended }, ...client });
    return { ended };
  }

  /**
   * Director or HR: a temporary password for someone WITHOUT a company email (people with one use the reset link).
   * Returned once, never stored in plain text; it must be changed at the next login. Needs a recent confirm-again.
   */
  async setTemporaryPassword(actor: Actor, sessionId: string | null, targetEmpId: string, reason: string | undefined, client: RequestInfo): Promise<{ temporaryPassword: string }> {
    const target = await this.prisma.employee.findUnique({
      where: { empId: targetEmpId },
      select: { id: true, empId: true, status: true, officialEmail: true, level: { select: { number: true } } },
    });
    if (!target) throw new NotFoundException('Employee not found');
    // Only for people of a lower rank, or below you in the reporting line (nobody resets a superior).
    const lowerRank = target.level.number > actor.levelNumber;
    if (target.id === actor.id || !(lowerRank || (await this.scope.canAccess(actor.id, target.id, 'below')))) {
      await this.denyAdmin(actor, 'auth.set_temporary_password', target.empId, client);
    }
    if (target.status === 'left') throw new BadRequestException({ statusCode: 400, code: 'employee_left', message: 'This employee has left the company' });
    if (target.officialEmail?.toLowerCase().endsWith(OFFICIAL_EMAIL_DOMAIN)) {
      throw new ConflictException({ statusCode: 409, code: 'has_official_email', message: 'This person has an official email: send them a reset link instead' });
    }
    await this.stepUpCheck.require(actor, sessionId, 'auth.set_temporary_password', { type: 'employee', id: target.empId }, client);
    const temporary = this.passwords.generateTemporaryPassword();
    const hash = await this.passwords.hash(temporary);
    await this.prisma.$transaction((tx) => this.writeCredential(tx, target.id, hash, this.clock.now(), { mustChange: true, actorId: actor.id }));
    await this.sessions.endAllFor(target.id, 'password_changed');
    await this.audit.record({ actorId: actor.id, action: 'auth.password.temporary_set', targetType: 'employee', targetId: target.empId, reason: reason ?? null, ...client });
    await this.securityEvent(target.empId, 'temporary_password_set', actor.empId, actor.empId);
    return { temporaryPassword: temporary };
  }

  /**
   * Lost authenticator phone. The Director may reset anyone below them in the reporting chain; HR duty people of lower
   * rank; the CEO / Founder / Owner ONLY his direct report (the Director), never anyone else.
   * Never oneself, never the same level, never upward.
   * The old secret is destroyed, every session ends, and a fresh authenticator must be set up at the next login.
   */
  async resetTwoFactor(actor: Actor, targetEmpId: string, reason: string, client: RequestInfo): Promise<{ ended: number }> {
    const target = await this.prisma.employee.findUnique({ where: { empId: targetEmpId }, select: { id: true, empId: true, status: true, reportsToId: true, level: { select: { number: true } } } });
    if (!target) throw new NotFoundException('Employee not found');
    const access = await this.permissions.getEffectiveAccess(actor.id);
    const lowerRank = target.level.number > actor.levelNumber; // strictly lower: never self, same level or upward
    const isOwner = actor.levelNumber === 1;
    const byOwner = isOwner && target.reportsToId === actor.id; // his direct report (the Director), nobody else
    const byDirector = !isOwner && actor.roleKey === 'director' && (await this.scope.canAccess(actor.id, target.id, 'below'));
    const byHr = !isOwner && access.duties.includes('hr');
    const allowed = target.id !== actor.id && lowerRank && (byOwner || byDirector || byHr);
    if (!allowed) await this.denyAdmin(actor, 'auth.reset_two_factor', target.empId, client);
    if (target.status === 'left') throw new BadRequestException({ statusCode: 400, code: 'employee_left', message: 'This employee has left the company' });

    await this.prisma.$transaction(async (tx) => {
      await tx.totpSecret.deleteMany({ where: { employeeId: target.id } }); // the old authenticator secret is destroyed
      await tx.credential.updateMany({ where: { employeeId: target.id }, data: { mustEnrollTwoFactor: true, updatedBy: actor.id } });
    });
    const ended = await this.sessions.endAllFor(target.id, 'forced');
    await this.audit.record({
      actorId: actor.id,
      action: 'auth.2fa.reset',
      targetType: 'employee',
      targetId: target.empId,
      reason,
      details: { ended, rule: byOwner ? 'owner_direct_report' : byDirector ? 'director' : 'hr_duty' },
      ...client,
    });
    await this.securityEvent(target.empId, 'two_factor_reset', actor.empId, actor.empId);
    return { ended };
  }

  /** Called when an employee's last working day is processed (Module 3): no more logins, all sessions end. */
  async disableLogin(employeeId: string, actorId: string | null): Promise<void> {
    await this.prisma.credential.updateMany({ where: { employeeId }, data: { loginDisabledAt: this.clock.now(), updatedBy: actorId } });
    await this.sessions.endAllFor(employeeId, 'employee_left');
  }

  private async requireTarget(empId: string) {
    const target = await this.prisma.employee.findUnique({ where: { empId }, select: { id: true, empId: true } });
    if (!target) throw new NotFoundException('Employee not found');
    return target;
  }

  /**
   * Tells Module 4 about a security change on an account (auth.security). `actor` is who caused it: the person, the
   * administrator (`byEmpId`), or the system (5 wrong passwords).
   */
  private async securityEvent(empId: string, kind: SecurityKind, actorEmpId: string | null, byEmpId: string | null = null): Promise<void> {
    await this.outbox.emit({
      type: 'auth.security',
      actor: (actorEmpId ?? 'system') as `ACV-${string}`,
      payload: { empId: empId as `ACV-${string}`, kind, byEmpId: byEmpId as `ACV-${string}` | null },
    });
  }

  private async denyAdmin(actor: Actor, action: string, targetEmpId: string, client: RequestInfo): Promise<never> {
    await this.audit.record({ actorId: actor.id, action: 'access.denied', targetType: 'employee', targetId: targetEmpId, outcome: 'denied', reason: 'out_of_scope', details: { attempted: action }, ...client });
    throw new ForbiddenException({ statusCode: 403, code: 'forbidden', message: 'You do not have access to this' });
  }

  // ===================================================================== sessions: logout, My devices, history

  async logout(sessionId: string | null, reason: EndReason = 'user'): Promise<void> {
    if (sessionId) await this.sessions.end(sessionId, reason);
  }

  /**
   * POST /auth/logout. Without a claim it is a clicked logout ('user'). With the browser tab open, the browser's own
   * idle timer always runs out before the server's, so it says why it is logging out. That claim is believed only when
   * the session really was idle for about the limit (30 minutes, 10 on a finance screen): then Module 4 records
   * "Timed out", exactly like the sweeper does. A claim made too early is recorded as a clicked logout.
   * A believed idle logout also asks the attendance module to close an idle attendance session (SessionService.end does it
   * for every 'idle_timeout' ending); a clicked logout never checks the person out (decision Q6).
   */
  async logoutFromBrowser(sessionId: string | null, claim: LogoutRequest): Promise<EndReason> {
    if (!sessionId) return 'user';
    let reason: EndReason = 'user';
    if (claim.reason === 'idle_timeout') {
      const lastActiveAtMs = await this.sessions.lastActiveAt(sessionId);
      if (lastActiveAtMs !== null && idleLogoutIsGenuine({ nowMs: this.clock.now().getTime(), lastActiveAtMs, financeScreen: claim.financeScreen === true })) {
        reason = 'idle_timeout';
      }
    }
    await this.logout(sessionId, reason);
    return reason;
  }

  async listSessions(actor: Actor, currentSessionId: string | null): Promise<SessionInfo[]> {
    const rows = await this.sessions.listActive(actor.id);
    return rows.map((s) => ({
      id: s.id,
      device: s.device ?? 'Unknown device',
      browser: s.browser ?? 'Unknown browser',
      os: s.os ?? 'Unknown',
      city: s.city ?? '',
      ip: s.ip ?? '',
      startedAt: s.createdAt.toISOString(),
      lastActiveAt: s.lastActiveAt.toISOString(),
      current: s.id === currentSessionId,
    }));
  }

  /** Log out one other device. Someone else's session looks exactly like one that does not exist. */
  async endSession(actor: Actor, sessionId: string, currentSessionId: string | null, client: RequestInfo): Promise<void> {
    if (sessionId === currentSessionId) throw new BadRequestException({ statusCode: 400, code: 'current_session', message: 'Use log out to end this session' });
    const session = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { employeeId: true, revokedAt: true } });
    if (!session || session.employeeId !== actor.id || session.revokedAt) {
      if (session && session.employeeId !== actor.id) {
        await this.audit.record({ actorId: actor.id, action: 'access.denied', targetType: 'session', targetId: sessionId, outcome: 'denied', reason: 'not_own_session', ...client });
      }
      throw new NotFoundException('Session not found');
    }
    // 'user_other_device': ended from another device. Module 4 must not count it as a signal from that session (a shut laptop).
    await this.sessions.end(sessionId, 'user_other_device');
  }

  async endOtherSessions(actor: Actor, currentSessionId: string | null): Promise<{ ended: number }> {
    return { ended: await this.sessions.endAllFor(actor.id, 'user_other_device', currentSessionId ?? undefined) };
  }

  async loginHistory(actor: Actor): Promise<LoginHistoryItem[]> {
    const [sessions, failures] = await Promise.all([
      this.prisma.session.findMany({ where: { employeeId: actor.id }, orderBy: { createdAt: 'desc' }, take: 30 }),
      this.prisma.loginAttempt.findMany({ where: { employeeId: actor.id, success: false }, orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);
    const endReason = (r: string | null): LogoutReason | undefined =>
      r === 'user' || r === 'user_other_device' ? 'clicked' : r === 'idle_timeout' || r === 'max_duration' ? 'timed_out' : r === 'password_changed' ? 'password_changed' : r ? 'forced' : undefined;
    const items: LoginHistoryItem[] = [
      ...sessions.map((s) => ({
        id: s.id,
        at: s.createdAt.toISOString(),
        endedAt: s.revokedAt?.toISOString(),
        success: true,
        twoFactor: s.twoFactorVerifiedAt !== null,
        device: s.device ?? 'Unknown device',
        city: s.city ?? '',
        ip: s.ip ?? '',
        endReason: endReason(s.revokedReason),
      })),
      ...failures.map((f) => ({ id: f.id, at: f.createdAt.toISOString(), success: false, twoFactor: false, device: 'Unknown device', city: '', ip: f.ip })),
    ];
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 40);
  }
}