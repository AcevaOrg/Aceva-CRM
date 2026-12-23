import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { changePasswordRequestSchema } from '@aceva/contracts';
import { DUTY_SEEDS } from '../../../prisma/permission-catalogue';
import { FINANCE_IDLE_LIMIT_MS, IDLE_LIMIT_MS, MAX_SESSION_MS, idleLimitMs } from '../../auth/session/session-limits';
import {
  MAX_FAILED_PASSWORDS,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  NIGHTLY_SIGN_OUT_TEXT,
  PASSWORD_HISTORY_DEPTH,
  RESET_LINK_MINUTES,
  TWO_FACTOR_DUTIES,
  TWO_FACTOR_OFF_TEXT,
  TWO_FACTOR_ON_TEXT,
  TWO_FACTOR_REQUIRED_UP_TO_LEVEL,
  securityPolicyLines,
  securityPolicyView,
} from './security-policy';

const source = (file: string): string => readFileSync(resolve(process.cwd(), 'src', file), 'utf8');

/** `export const NAME = 12;` in a source file: the number, or undefined when the line is not there. */
function exportedNumber(file: string, name: string): number | undefined {
  const match = new RegExp(`export const ${name} = (\\d+)\\b`).exec(source(file));
  return match ? Number(match[1]) : undefined;
}

describe('the view shows the numbers of Module 2', () => {
  it('is the screen contract of the design (and of the mock)', () => {
    expect(securityPolicyView()).toEqual({
      minLength: 10,
      maxLength: 128,
      historyCount: 3,
      lockoutAttempts: 5,
      idleMinutes: 30,
      financeIdleMinutes: 10,
      maxSessionHours: 12,
      resetLinkMinutes: 15,
      twoFactorFor: 'levels_1_3_and_finance',
      twoFactorText: 'Required for the Owner, the Director, the CTO and anyone with the Finance duty. Optional for everyone else.',
      twoFactorUpToLevel: 3,
      twoFactorDuties: ['finance'],
      rememberMeForFinance: false,
      officeOnlyFinance: false,
    });
  });

  it('says that two-step login is switched off on a server with TWO_FACTOR=off, and never that it is required', () => {
    const off = securityPolicyView(false);
    expect(off.twoFactorText).toBe(TWO_FACTOR_OFF_TEXT);
    expect(off.twoFactorText).toMatch(/SWITCHED OFF.*TWO_FACTOR=off.*password only/);
    expect(off.twoFactorText).not.toMatch(/Required for/);
    expect(off.twoFactorText.length).toBeLessThanOrEqual(300); // the contract's limit
    expect(securityPolicyView(true).twoFactorText).toBe(TWO_FACTOR_ON_TEXT);
    // nothing else of the view depends on the switch
    expect({ ...off, twoFactorText: TWO_FACTOR_ON_TEXT }).toEqual(securityPolicyView(true));
    expect(securityPolicyLines(off)).toContain(TWO_FACTOR_OFF_TEXT);
  });

  it('reads the session limits from the session code itself (imported, not copied)', () => {
    const view = securityPolicyView();
    expect(view.idleMinutes * 60_000).toBe(IDLE_LIMIT_MS);
    expect(view.financeIdleMinutes * 60_000).toBe(FINANCE_IDLE_LIMIT_MS);
    expect(view.maxSessionHours * 3_600_000).toBe(MAX_SESSION_MS);
    expect(idleLimitMs(false) / 60_000).toBe(view.idleMinutes);
    expect(idleLimitMs(true) / 60_000).toBe(view.financeIdleMinutes);
  });

  it('pins the password rules to password.service.ts', () => {
    expect(exportedNumber('auth/password.service.ts', 'MIN_PASSWORD_LENGTH')).toBe(MIN_PASSWORD_LENGTH);
    expect(exportedNumber('auth/password.service.ts', 'MAX_PASSWORD_LENGTH')).toBe(MAX_PASSWORD_LENGTH);
    expect(exportedNumber('auth/password.service.ts', 'PASSWORD_HISTORY_DEPTH')).toBe(PASSWORD_HISTORY_DEPTH);
  });

  it('pins the lockout and the reset link to auth.service.ts', () => {
    expect(exportedNumber('auth/auth.service.ts', 'MAX_FAILED_PASSWORDS')).toBe(MAX_FAILED_PASSWORDS);
    expect(exportedNumber('auth/auth.service.ts', 'RESET_LINK_MINUTES')).toBe(RESET_LINK_MINUTES);
  });

  it('pins the two-step rule: level 3 and below, and the duties that ask for it', () => {
    expect(source('auth/auth-state.service.ts')).toContain(`e.levelNumber <= ${TWO_FACTOR_REQUIRED_UP_TO_LEVEL} ||`);
    expect(source('access/permission.service.ts')).toContain(`employee.levelNumber <= ${TWO_FACTOR_REQUIRED_UP_TO_LEVEL} ||`);
    expect(DUTY_SEEDS.filter((d) => d.requiresTwoFactor).map((d) => d.key)).toEqual([...TWO_FACTOR_DUTIES]);
  });

  it('pins "remember me is never given to a person with the Finance duty" to the login code', () => {
    expect(source('auth/auth.service.ts')).toContain('!authState.hasFinanceDuty');
  });

  it('matches the password length of the change-password request in the contracts', () => {
    const schema = changePasswordRequestSchema;
    const attempt = (length: number) => schema.safeParse({ newPassword: 'a'.repeat(length) }).success;
    expect(attempt(MIN_PASSWORD_LENGTH - 1)).toBe(false);
    expect(attempt(MIN_PASSWORD_LENGTH)).toBe(true);
    expect(attempt(MAX_PASSWORD_LENGTH)).toBe(true);
    expect(attempt(MAX_PASSWORD_LENGTH + 1)).toBe(false);
  });

  it('is a fresh object every time (the screen cannot change the rules by editing the answer)', () => {
    const a = securityPolicyView();
    a.minLength = 1;
    a.twoFactorDuties.push('hr');
    expect(securityPolicyView().minLength).toBe(10);
    expect(securityPolicyView().twoFactorDuties).toEqual(['finance']);
  });
});

describe('the plain-English lines', () => {
  it('state every number of the view', () => {
    const lines = securityPolicyLines().join('\n');
    for (const needle of ['at least 10', 'at most 128', 'last 3 passwords', 'locks after 5 wrong passwords', 'after 30 minutes', '10 minutes on finance screens', 'after 12 hours', 'works for 15 minutes', 'Finance duty', 'remember me']) {
      expect(lines, needle).toContain(needle);
    }
  });

  it('say that a person is signed out at 2:00 AM unless checked in, and after 12 hours at most (attendance plan D2)', () => {
    const lines = securityPolicyLines().join('\n');
    expect(NIGHTLY_SIGN_OUT_TEXT).toBe('2:00 AM');
    expect(lines).toContain('12 hours at most');
    expect(lines).toContain('at 2:00 AM unless they are checked in');
    expect(lines).not.toMatch(/everyone is signed out at 2:00 AM/i);
  });

  it('follow a view that is passed in', () => {
    const view = { ...securityPolicyView(), minLength: 12, lockoutAttempts: 3 };
    const lines = securityPolicyLines(view).join('\n');
    expect(lines).toContain('at least 12');
    expect(lines).toContain('locks after 3 wrong passwords');
  });
});
