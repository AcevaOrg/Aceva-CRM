import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service';
import { SessionService } from './session/session.service';

const now = new Date('2026-11-26T12:00:00Z');
const actor = { id: 'employee', empId: 'ACV-0006', fullName: 'Employee', levelNumber: 5, roleKey: 'developer' };
const client = { ip: '127.0.0.1', userAgent: 'test' };

/** The HTTP status and body of a refusal (plain values, easy to compare). */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return { status: error.getStatus(), body: error.getResponse() as Record<string, unknown> };
    throw error;
  }
  throw new Error('expected a refusal');
}

function authFixture() {
  const tokens = [{ usedAt: null as Date | null }, { usedAt: null as Date | null }];
  // One object serves as the client and as the transaction: the answer checks run inside a transaction (advisory lock).
  const tx = {
    passwordResetToken: { updateMany: vi.fn(async () => { tokens.forEach(t => { t.usedAt = now; }); return { count: 2 }; }) },
    credential: { upsert: vi.fn(), findUnique: vi.fn(async () => ({ passwordHash: 'hash' })) },
    passwordHistory: { create: vi.fn() },
    totpSecret: {
      findUnique: vi.fn(async () => ({ secretEncrypted: 'encrypted', confirmedAt: now, lastUsedStep: null })),
      deleteMany: vi.fn(async () => ({ count: 1 })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    session: { findMany: vi.fn(async () => [] as Array<{ id: string }>) },
    $queryRaw: vi.fn(async () => [{ locked: true }]),
  };
  const prisma = { ...tx, $transaction: vi.fn(async (run: (db: typeof tx) => unknown) => run(tx)) };
  const passwords = { violations: () => [], hash: async () => 'new-hash', isReused: async () => false, verify: vi.fn(async () => true) };
  const totp = { verify: vi.fn(() => ({ valid: true, step: 100 })) };
  const sessions = { end: vi.fn(async () => true), markTwoFactorVerified: vi.fn(), markStepUp: vi.fn() };
  const throttle = { recentTwoFactorFailures: vi.fn(async () => 0), record: vi.fn() };
  const state = { get: vi.fn(async () => ({ twoFactorRequired: false, twoFactorEnabled: false, mustChangePassword: false })), stage: () => 'ok' };
  const audit = { record: vi.fn() };
  const outbox = { emit: vi.fn() };
  const service = new AuthService(prisma as never, passwords as never, { decrypt: () => 'secret' } as never,
    totp as never, sessions as never, throttle as never,
    state as never, {} as never, {} as never,
    audit as never, outbox as never, {} as never, { now: () => now } as never, {} as never, { require: vi.fn() } as never);
  return { service, tokens, tx, prisma, passwords, totp, sessions, throttle, state, audit };
}

describe('password and authenticator security regressions', () => {
  it('invalidates all outstanding recovery links when replacing a password', async () => {
    const f = authFixture();
    await f.service.setPassword(actor.id, 'New-password-123!', { mustChange: false, actorId: actor.id });
    expect(f.tokens.every(t => t.usedAt === now)).toBe(true);
    expect(f.tx.passwordResetToken.updateMany).toHaveBeenCalledWith({ where: { employeeId: actor.id, usedAt: null }, data: { usedAt: now } });
    expect(f.tx.credential.upsert).toHaveBeenCalledOnce();
  });

  it('records a failed attempt to disable the authenticator', async () => {
    const f = authFixture();
    f.passwords.verify.mockResolvedValue(false);
    await expect(f.service.twoFactorDisable(actor, { password: 'wrong', code: '123456' }, client)).rejects.toThrow();
    // recorded inside the transaction that holds the per-person lock
    expect(f.throttle.record).toHaveBeenCalledWith(expect.objectContaining({ failureReason: 'two_factor_failed', success: false }), f.tx);
    expect(f.prisma.totpSecret.deleteMany).not.toHaveBeenCalled();
  });

  it('blocks further disable attempts after five failures', async () => {
    const f = authFixture();
    f.throttle.recentTwoFactorFailures.mockResolvedValue(5);
    await expect(f.service.twoFactorDisable(actor, { password: 'correct', code: '123456' }, client)).rejects.toThrow();
    expect(f.prisma.totpSecret.findUnique).not.toHaveBeenCalled();
    expect(f.prisma.totpSecret.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses a code consumed by a competing request without announcing success', async () => {
    const f = authFixture();
    f.prisma.totpSecret.deleteMany.mockResolvedValue({ count: 0 });
    await expect(f.service.twoFactorDisable(actor, { password: 'correct', code: '123456' }, client)).rejects.toThrow();
    expect(f.prisma.totpSecret.deleteMany).toHaveBeenCalledWith({ where: {
      employeeId: actor.id, secretEncrypted: 'encrypted', OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: 100 } }],
    } });
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('still allows a correct password and unused code', async () => {
    const f = authFixture();
    await f.service.twoFactorDisable(actor, { password: 'correct', code: '123456' }, client);
    expect(f.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.2fa.disabled' }));
  });
});

describe('authenticator code guessing (verify, step-up, disable)', () => {
  const codeUser = { twoFactorRequired: true, twoFactorEnabled: true, mustChangePassword: false };

  it('refuses at the limit BEFORE looking at the code, and ends every unfinished login of the person', async () => {
    const f = authFixture();
    f.throttle.recentTwoFactorFailures.mockResolvedValue(5);
    f.state.get.mockResolvedValue(codeUser);
    f.tx.session.findMany.mockResolvedValue([{ id: 'other-half-finished' }]);
    expect(await refusal(f.service.twoFactorVerify(actor, 'session', '123456', client))).toMatchObject({ status: 403, body: { code: 'too_many_wrong_codes' } });
    expect(f.totp.verify).not.toHaveBeenCalled();
    expect(f.tx.totpSecret.updateMany).not.toHaveBeenCalled();
    expect(f.throttle.record).not.toHaveBeenCalled(); // nothing was checked, so nothing new is counted
    expect(f.sessions.end).toHaveBeenCalledWith('session', 'too_many_wrong_codes');
    expect(f.sessions.end).toHaveBeenCalledWith('other-half-finished', 'too_many_wrong_codes');
    expect(f.tx.session.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { employeeId: actor.id, revokedAt: null, twoFactorVerifiedAt: null } }));
    expect(f.sessions.markTwoFactorVerified).not.toHaveBeenCalled();
  });

  it('turns away a second check for the same person while one is running (no waiting, nothing checked)', async () => {
    const f = authFixture();
    f.tx.$queryRaw.mockResolvedValue([{ locked: false }]);
    expect(await refusal(f.service.twoFactorVerify(actor, 'session', '123456', client))).toMatchObject({ status: 429, body: { code: 'check_in_progress' } });
    expect((await refusal(f.service.stepUp(actor, 'session', { password: 'x' }, client))).status).toBe(429);
    expect((await refusal(f.service.twoFactorDisable(actor, { password: 'x', code: '123456' }, client))).status).toBe(429);
    expect(f.totp.verify).not.toHaveBeenCalled();
    expect(f.passwords.verify).not.toHaveBeenCalled();
    expect(f.throttle.record).not.toHaveBeenCalled();
  });

  it('counts a wrong code inside the locked transaction and ends the logins when it reaches the limit', async () => {
    const f = authFixture();
    f.totp.verify.mockReturnValue({ valid: false } as never);
    f.throttle.recentTwoFactorFailures.mockResolvedValueOnce(4).mockResolvedValueOnce(5);
    f.state.get.mockResolvedValue(codeUser);
    expect((await refusal(f.service.twoFactorVerify(actor, 'session', '000000', client))).status).toBe(403);
    expect(f.throttle.record).toHaveBeenCalledWith(expect.objectContaining({ failureReason: 'two_factor_failed' }), f.tx);
    expect(f.throttle.recentTwoFactorFailures).toHaveBeenCalledWith(actor.id, f.tx);
    expect(f.sessions.end).toHaveBeenCalledWith('session', 'too_many_wrong_codes');
  });

  it('a wrong code below the limit is a plain 400 and ends nothing', async () => {
    const f = authFixture();
    f.totp.verify.mockReturnValue({ valid: false } as never);
    expect(await refusal(f.service.twoFactorVerify(actor, 'session', '000000', client))).toMatchObject({ status: 400, body: { code: 'invalid_code' } });
    expect(f.sessions.end).not.toHaveBeenCalled();
  });

  it('step-up at the limit checks neither the password nor the code', async () => {
    const f = authFixture();
    f.throttle.recentTwoFactorFailures.mockResolvedValue(5);
    expect((await refusal(f.service.stepUp(actor, 'session', { password: 'correct', code: '123456' }, client))).status).toBe(403);
    expect(f.passwords.verify).not.toHaveBeenCalled();
    expect(f.totp.verify).not.toHaveBeenCalled();
    expect(f.sessions.markStepUp).not.toHaveBeenCalled();
    expect(f.sessions.end).toHaveBeenCalledWith('session', 'too_many_wrong_codes');
  });

  it('step-up still works with the right answers below the limit', async () => {
    const f = authFixture();
    await expect(f.service.stepUp(actor, 'session', { password: 'correct', code: '123456' }, client)).resolves.toMatchObject({ ok: true });
    expect(f.sessions.markStepUp).toHaveBeenCalledWith('session');
    expect(f.throttle.record).not.toHaveBeenCalled();
  });
});

describe('session revocation with a stale Redis entry', () => {
  function fixture(live: boolean) {
    const session = { id: 'session', employeeId: actor.id, empId: actor.empId, createdAt: now.getTime(),
      lastActiveAt: now.getTime(), absoluteExpiresAt: now.getTime() + 60_000, pgSyncedAt: now.getTime(), csrfHash: 'csrf', rememberMe: false, twoFactorVerified: true };
    const prisma = { session: { findFirst: vi.fn(async () => live ? { id: session.id } : null) } };
    const store = { get: async () => ({ ...session }), delete: vi.fn(), set: vi.fn() };
    const service = new SessionService(prisma as never, store as never, { sha256: () => 'token-hash' } as never,
      { now: () => now } as never, {} as never, {} as never, {} as never, { attendance: null } as never, {} as never);
    return { service, store, prisma };
  }

  it('refuses and evicts a cached session revoked in PostgreSQL', async () => {
    const f = fixture(false);
    expect(await f.service.authenticate('token', { financeScreen: false })).toEqual({ ok: false, reason: 'invalid' });
    expect(f.store.delete).toHaveBeenCalledWith('token-hash');
    expect(f.store.set).not.toHaveBeenCalled();
  });

  it('preserves a live cached session and binds the database check to its token', async () => {
    const f = fixture(true);
    expect(await f.service.authenticate('token', { financeScreen: false })).toMatchObject({ ok: true });
    expect(f.prisma.session.findFirst).toHaveBeenCalledWith({ where: { id: 'session', tokenHash: 'token-hash', revokedAt: null }, select: { id: true } });
    expect(f.store.set).toHaveBeenCalledOnce();
  });

  it('checks revocation even when a request does not count as activity', async () => {
    const f = fixture(false);
    expect(await f.service.authenticate('token', { financeScreen: false, touch: false })).toEqual({ ok: false, reason: 'invalid' });
    expect(f.store.set).not.toHaveBeenCalled();
  });

  it('does not refresh a live session for background reads', async () => {
    const f = fixture(true);
    expect(await f.service.authenticate('token', { financeScreen: false, touch: false })).toMatchObject({ ok: true });
    expect(f.store.set).not.toHaveBeenCalled();
  });
});
