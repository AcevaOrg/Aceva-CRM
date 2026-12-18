/**
 * The read-only `security` section: the password and session rules that Module 2 enforces, shown on the Settings screen (Module 12,
 * design 4.5 and decision M12-D10; RECONCILIATION E.12: read-only this cycle, editing is a later Module 2 change with its own security
 * review). Pure: no Nest, no Prisma, no database. The one thing that differs between servers, whether two-step login is on at all
 * (TWO_FACTOR), is passed in, so the screen never says it is required while it is switched off.
 *
 * The view must show the numbers the code REALLY uses. Where the number is exported from a light file it is imported here, so the view
 * cannot drift:
 *   idle 30 minutes, finance idle 10 minutes, longest session 12 hours, the 2:00 AM sign-out of a person who is not checked in
 *                                                                        <- `auth/session/session-limits.ts` (imported)
 * The others live in files that load Nest, Prisma or argon2 (`auth.service.ts`, `password.service.ts`), which a pure rule must not
 * pull in, so they are copied here and PINNED by a test that reads the source of those files:
 *   minimum password length 10 and maximum 128, the last 3 passwords cannot be reused   <- `auth/password.service.ts`
 *   the account locks after 5 wrong passwords, the reset link works 15 minutes           <- `auth/auth.service.ts`
 *   two-step login is required up to level 3 and for a duty that asks for it (Finance)   <- `auth/auth-state.service.ts`, `access/permission.service.ts`
 * The minimum and maximum length are also checked against the request schema of `POST /auth/password/change` in the contracts package.
 * If one of these numbers changes in Module 2, the pin test fails until this file follows.
 *
 * "Remember me" is never allowed for a person with the Finance duty (`auth.service.ts` login), and office-only access to finance screens is
 * a management decision that is not built (plan 16, spec open question 2): both are shown as facts, not as switches.
 */
import { FINANCE_IDLE_LIMIT_MS, IDLE_LIMIT_MS, MAX_SESSION_MS, NIGHTLY_SIGN_OUT_HOUR_PK } from '../../auth/session/session-limits';

/**
 * When a person who is NOT checked in is signed out each night (attendance plan D2): from the hour in session-limits.ts, so the
 * text cannot drift. A person with an open attendance session keeps working past it (only the 12-hour and idle limits apply).
 */
export const NIGHTLY_SIGN_OUT_TEXT = `${NIGHTLY_SIGN_OUT_HOUR_PK}:00 AM`;

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;
export const PASSWORD_HISTORY_DEPTH = 3;
export const MAX_FAILED_PASSWORDS = 5;
export const RESET_LINK_MINUTES = 15;
/** Two-step login is required for every level up to and including this one (the Owner, the Director, the CTO). */
export const TWO_FACTOR_REQUIRED_UP_TO_LEVEL = 3;
/** The duties whose holders must use two-step login (`requiresTwoFactor` on the duty). */
export const TWO_FACTOR_DUTIES: readonly string[] = ['finance'];

export interface SecurityPolicyView {
  minLength: number;
  maxLength: number;
  historyCount: number;
  lockoutAttempts: number;
  idleMinutes: number;
  financeIdleMinutes: number;
  maxSessionHours: number;
  resetLinkMinutes: number;
  /** Who needs two-step login, as the screen's key (`levels_1_3_and_finance`). */
  twoFactorFor: 'levels_1_3_and_finance';
  /** The same, in words. */
  twoFactorText: string;
  twoFactorUpToLevel: number;
  twoFactorDuties: string[];
  /** "Remember me" is never offered to a person with the Finance duty. */
  rememberMeForFinance: false;
  /** Office-only access to finance screens is not built. */
  officeOnlyFinance: false;
}

/** What the view says about two-step login on a server where it is switched on (the default). */
export const TWO_FACTOR_ON_TEXT = 'Required for the Owner, the Director, the CTO and anyone with the Finance duty. Optional for everyone else.';
/** And on a server where it is switched off with TWO_FACTOR=off: nobody is asked for a code, at sign-in or at "confirm again". */
export const TWO_FACTOR_OFF_TEXT =
  'SWITCHED OFF on this server (TWO_FACTOR=off). Nobody is asked for an authenticator code: signing in and "confirm again" take the password only, also for the Owner, the Director, the CTO and Finance.';

/** The values the view shows, from the constants above and this server's TWO_FACTOR (`codesOn`). A fresh object on every call. */
export function securityPolicyView(codesOn: boolean = true): SecurityPolicyView {
  return {
    minLength: MIN_PASSWORD_LENGTH,
    maxLength: MAX_PASSWORD_LENGTH,
    historyCount: PASSWORD_HISTORY_DEPTH,
    lockoutAttempts: MAX_FAILED_PASSWORDS,
    idleMinutes: IDLE_LIMIT_MS / 60_000,
    financeIdleMinutes: FINANCE_IDLE_LIMIT_MS / 60_000,
    maxSessionHours: MAX_SESSION_MS / 3_600_000,
    resetLinkMinutes: RESET_LINK_MINUTES,
    twoFactorFor: 'levels_1_3_and_finance',
    twoFactorText: codesOn ? TWO_FACTOR_ON_TEXT : TWO_FACTOR_OFF_TEXT,
    twoFactorUpToLevel: TWO_FACTOR_REQUIRED_UP_TO_LEVEL,
    twoFactorDuties: [...TWO_FACTOR_DUTIES],
    rememberMeForFinance: false,
    officeOnlyFinance: false,
  };
}

/**
 * The plain-English lines under the numbers ("At least 10 characters", "Locked after 5 wrong passwords", ...), for the read-only panel and
 * the acceptance sheet. Built from the same constants.
 */
export function securityPolicyLines(view: SecurityPolicyView = securityPolicyView()): string[] {
  return [
    `Passwords are at least ${view.minLength} and at most ${view.maxLength} characters, and cannot repeat any of the last ${view.historyCount} passwords.`,
    `An account locks after ${view.lockoutAttempts} wrong passwords and stays locked until an authorised person unlocks it.`,
    `A person is signed out after ${view.idleMinutes} minutes without activity (${view.financeIdleMinutes} minutes on finance screens), after ${view.maxSessionHours} hours at most, and at ${NIGHTLY_SIGN_OUT_TEXT} unless they are checked in.`,
    `A password reset link works for ${view.resetLinkMinutes} minutes and only once.`,
    view.twoFactorText,
    'Finance people cannot use "remember me". Office-only access to finance screens is not switched on.',
  ];
}
