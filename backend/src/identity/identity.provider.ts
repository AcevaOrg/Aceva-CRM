import type { Request } from 'express';

/**
 * How far a login has got. Only 'ok' may use the application; the others may only finish logging in.
 *  password_change_required  the password is temporary and must be changed first
 *  2fa_required              the 6-digit authenticator code is still to be entered
 *  2fa_setup_required        2FA is mandatory (or switched on) but the authenticator app is not set up yet
 */
export type SessionStage = 'ok' | 'password_change_required' | '2fa_required' | '2fa_setup_required';

export interface ResolvedIdentity {
  empId: string;
  /** The employee's id (not the Emp-ID), when the provider knows it: lets the guard read what the person may do at the same time as who they are. */
  employeeId?: string;
  stage: SessionStage;
  sessionId: string | null;
  /** SHA-256 of the CSRF token this session expects on change requests. */
  csrfHash: string;
}

export interface ResolveOptions {
  /** A finance screen has the shorter idle limit. */
  financeScreen: boolean;
  /** Does this request count as activity (moves the session's "last active" time)? Default true. */
  touch?: boolean;
}

/**
 * "Who is making this request?"  Returning null means "not logged in" and the request gets 401.
 * The real implementation reads the session cookie (SessionIdentityProvider).
 */
export abstract class IdentityProvider {
  abstract resolve(request: Request, options: ResolveOptions): Promise<ResolvedIdentity | null>;
  /**
   * Optional, cheap and without any check: who the request's cookie CLAIMS to be. The guard uses it to start reading that
   * person's details and permissions while resolve() verifies the session; the answer is only used when resolve() names
   * the same person, so this can never grant anything.
   */
  peek?(request: Request): Promise<{ empId: string; employeeId: string } | null>;
}
