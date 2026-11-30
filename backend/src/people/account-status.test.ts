import { describe, expect, it } from 'vitest';
import { accountStatus, twoFactorState } from './account-status';

const NOW = new Date('2026-11-20T05:00:00Z');
const open = { loginDisabledAt: null, lockedAt: null };

describe('account status', () => {
  it('a fresh account nobody has signed in to is new; once someone has, it is active', () => {
    expect(accountStatus(open, false)).toBe('new');
    expect(accountStatus(open, true)).toBe('active');
  });

  it('a locked account is locked, whether or not it was ever used', () => {
    expect(accountStatus({ ...open, lockedAt: NOW }, true)).toBe('locked');
    expect(accountStatus({ ...open, lockedAt: NOW }, false)).toBe('locked');
  });

  it('a closed login is disabled, and beats a lock', () => {
    expect(accountStatus({ loginDisabledAt: NOW, lockedAt: null }, true)).toBe('disabled');
    expect(accountStatus({ loginDisabledAt: NOW, lockedAt: NOW }, true)).toBe('disabled');
  });

  it('a person with no login at all cannot sign in, so the account reads as disabled', () => {
    expect(accountStatus(null, false)).toBe('disabled');
  });
});

describe('two-step login state', () => {
  it('is on once an authenticator is confirmed, off otherwise', () => {
    expect(twoFactorState(NOW, false)).toBe('on');
    expect(twoFactorState(null, false)).toBe('off');
    expect(twoFactorState(undefined, undefined)).toBe('off');
  });

  it('a reset asks for a fresh authenticator, even though an old confirmation may linger', () => {
    expect(twoFactorState(null, true)).toBe('reset_required');
    expect(twoFactorState(NOW, true)).toBe('reset_required');
  });
});
