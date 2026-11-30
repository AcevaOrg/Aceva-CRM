import type { LoginAccountStatus } from '@aceva/contracts';

/**
 * Where a login account stands (the Accounts screen). Pure: no Nest, no database.
 *
 *   disabled  the login is closed (the person left), or the person has no login at all (it cannot be used either way)
 *   locked    locked after too many wrong passwords, or by a manager
 *   new       created by the Director and nobody has signed in yet
 *   active    in use
 *
 * The strongest state wins: a closed login is "disabled" even if it was locked first.
 */
export function accountStatus(credential: { loginDisabledAt: Date | null; lockedAt: Date | null } | null, hasSignedIn: boolean): LoginAccountStatus {
  if (!credential || credential.loginDisabledAt) return 'disabled';
  if (credential.lockedAt) return 'locked';
  return hasSignedIn ? 'active' : 'new';
}

/** `reset_required` (the authenticator was reset, a fresh one is set up at the next sign-in) comes before `on`: the old secret is gone. */
export function twoFactorState(totpConfirmedAt: Date | null | undefined, mustEnroll: boolean | undefined): 'on' | 'off' | 'reset_required' {
  if (mustEnroll) return 'reset_required';
  return totpConfirmedAt ? 'on' : 'off';
}
