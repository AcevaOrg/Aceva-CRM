import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PermissionService } from '../access/permission.service';
import { loadEnv } from '../config/env';
import { AuthStateService } from './auth-state.service';
import { AuthService } from './auth.service';

/** The TWO_FACTOR setting: "off" lets a correct password sign in; anything else keeps the authenticator codes. */

const now = new Date('2026-11-30T12:00:00Z');
const actor = { id: 'employee', empId: 'ACV-0003', fullName: 'Director', levelNumber: 2, roleKey: 'director' };
const client = { ip: '127.0.0.1', userAgent: 'test' };

const base = {
  DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/none',
  REDIS_URL: 'redis://127.0.0.1:6379',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

/** A Director with Finance duty and a confirmed authenticator: the strictest case. */
function authState(env: object, options: { mustChangePassword?: boolean; enrolled?: boolean } = {}) {
  // The login state is read with one SQL statement (access/access-facts.ts): the fake answers with that row.
  const prisma = {
    $queryRaw: async () => [
      {
        status: 'active',
        level_number: 2,
        has_credential: true,
        must_change_password: options.mustChangePassword ?? false,
        login_disabled_at: null,
        locked_at: null,
        must_enroll_two_factor: true,
        totp_confirmed_at: options.enrolled === false ? null : now,
        duties: [{ key: 'finance', requiresTwoFactor: true }],
      },
    ],
  };
  return new AuthStateService(prisma as never, env as never);
}

async function stageOf(service: AuthStateService) {
  const state = (await service.get('employee'))!;
  return service.stage(state, false);
}

describe('TWO_FACTOR setting', () => {
  it('is on unless it says off, and refuses any other value', () => {
    expect(loadEnv(base).TWO_FACTOR).toBe('on');
    expect(loadEnv({ ...base, TWO_FACTOR: 'off' }).TWO_FACTOR).toBe('off');
    expect(() => loadEnv({ ...base, TWO_FACTOR: 'false' })).toThrow(/TWO_FACTOR/);
  });

  it('on (and when not set at all): the code or the set-up is still asked for', async () => {
    expect(await stageOf(authState({ TWO_FACTOR: 'on' }))).toBe('2fa_required');
    expect(await stageOf(authState({}))).toBe('2fa_required');
    expect(await stageOf(authState({}, { enrolled: false }))).toBe('2fa_setup_required');
  });

  it('off: a correct password is enough, with or without an authenticator set up', async () => {
    expect(await stageOf(authState({ TWO_FACTOR: 'off' }))).toBe('ok');
    expect(await stageOf(authState({ TWO_FACTOR: 'off' }, { enrolled: false }))).toBe('ok');
  });

  it('off: a temporary password must still be changed', async () => {
    expect(await stageOf(authState({ TWO_FACTOR: 'off' }, { mustChangePassword: true }))).toBe('password_change_required');
  });

  it('off: nobody is reported as required to use two-step login', async () => {
    const prisma = { $queryRaw: async () => [{ level_number: 1, role_permissions: [], duties: [] }] };
    expect((await new PermissionService(prisma as never, { TWO_FACTOR: 'off' } as never).getEffectiveAccess('x')).twoFactorRequired).toBe(false);
    expect((await new PermissionService(prisma as never, {} as never).getEffectiveAccess('x')).twoFactorRequired).toBe(true);
  });
});

/** AuthService with a person who HAS a confirmed authenticator. */
function authService(env: object, passwordRight = true) {
  const tx = {
    credential: { findUnique: vi.fn(async () => ({ passwordHash: 'hash' })) },
    totpSecret: {
      findUnique: vi.fn(async () => ({ secretEncrypted: 'encrypted', confirmedAt: now, lastUsedStep: null })),
      updateMany: vi.fn(async () => ({ count: 1 })),
      upsert: vi.fn(),
    },
    $queryRaw: vi.fn(async () => [{ locked: true }]),
  };
  const prisma = { ...tx, $transaction: vi.fn(async (run: (db: typeof tx) => unknown) => run(tx)) };
  const totp = { verify: vi.fn(() => ({ valid: true, step: 100 })), newSecret: vi.fn() };
  const sessions = { markStepUp: vi.fn(), end: vi.fn() };
  const throttle = { recentTwoFactorFailures: vi.fn(async () => 0), record: vi.fn() };
  const service = new AuthService(prisma as never, { verify: async () => passwordRight } as never, { decrypt: () => 'secret' } as never,
    totp as never, sessions as never, throttle as never,
    {} as never, {} as never, {} as never,
    { record: vi.fn() } as never, { emit: vi.fn() } as never, {} as never, { now: () => now } as never, env as never, {} as never);
  return { service, tx, totp, sessions };
}

async function refusal(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error.getResponse() as Record<string, unknown>;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('"confirm again" and authenticator set-up follow the setting', () => {
  it('off: the password alone confirms, even for someone who has an authenticator', async () => {
    const f = authService({ TWO_FACTOR: 'off' });
    await expect(f.service.stepUp(actor, 'session', { password: 'right' }, client)).resolves.toMatchObject({ ok: true });
    expect(f.totp.verify).not.toHaveBeenCalled();
    expect(f.sessions.markStepUp).toHaveBeenCalledWith('session');
  });

  it('off: a wrong password still does not confirm', async () => {
    const f = authService({ TWO_FACTOR: 'off' }, false);
    expect(await refusal(f.service.stepUp(actor, 'session', { password: 'wrong' }, client))).toMatchObject({ code: 'invalid_credentials', message: 'The password is not right' });
    expect(f.sessions.markStepUp).not.toHaveBeenCalled();
  });

  it('on: the code is still needed', async () => {
    const f = authService({});
    expect(await refusal(f.service.stepUp(actor, 'session', { password: 'right' }, client))).toMatchObject({ code: 'code_required' });
    expect(f.sessions.markStepUp).not.toHaveBeenCalled();
  });

  it('off: setting up a new authenticator is refused, so nobody thinks codes protect the account', async () => {
    const f = authService({ TWO_FACTOR: 'off' });
    expect(await refusal(f.service.twoFactorSetup(actor))).toMatchObject({ code: 'two_factor_off' });
    expect(f.tx.totpSecret.upsert).not.toHaveBeenCalled();
  });
});
