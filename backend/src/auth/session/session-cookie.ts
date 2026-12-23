import type { CookieOptions } from 'express';
import type { Env } from '../../config/env';
import { MAX_SESSION_MS } from './session-limits';

export const SESSION_COOKIE = 'aceva_session';

/**
 * The session cookie: HttpOnly (page scripts cannot read it), SameSite=Lax (not sent on cross-site requests
 * that change data), Secure over HTTPS in production. Without "remember me" it is a browser-session cookie;
 * with it, the cookie survives closing the browser until the session's absolute end (absoluteExpiresAt), and never longer
 * than the 12-hour session limit. (The 2:00 AM sign-out of a person who is not checked in is decided on the server: the
 * cookie may outlive it, the session does not.)
 */
export function sessionCookieOptions(env: Env, remember: boolean, absoluteExpiresAt: number, nowMs: number): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    path: '/',
    ...(remember ? { maxAge: Math.min(MAX_SESSION_MS, Math.max(0, absoluteExpiresAt - nowMs)) } : {}),
  };
}

export function clearCookieOptions(env: Env): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production', path: '/' };
}
