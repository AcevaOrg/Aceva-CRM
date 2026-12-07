/**
 * The website's first line of defence for signed-in pages (used by src/proxy.ts).
 *
 * Every signed-in screen used to be sent to anyone as an empty page shell (status 200); the browser then noticed there was no
 * sign-in and moved to /login. No company data was in that shell (data comes only from the API, which checks the session on every
 * request), but a visitor with no sign-in should not be handed the screens at all. The proxy now answers such a visitor with a
 * redirect to /login before anything is rendered.
 *
 * It looks only for the PRESENCE of the session cookie (an "optimistic" check, as Next.js recommends for a proxy): it cannot tell a
 * real session from a made-up cookie, and it does not try to. A made-up or expired cookie gets the shell, the browser asks the API
 * who it is, the API answers 401, and the browser goes to /login. The API stays the only judge of a session.
 */

/** The API's session cookie (backend/src/auth/session/session-cookie.ts). HttpOnly, path "/", set by the API on the same site. */
export const SESSION_COOKIE = "aceva_session";

/**
 * Does the check run? Only for the real system (live mode) with the API on the website's own origin (a path such as /api/v1, as on
 * the server). The demo has no sign-in cookie at all, and an API on another origin sets its cookie for that origin, which the
 * website never receives: in both cases the check would send every visitor back to /login.
 */
export function guardApplies(apiMode: string | undefined, apiUrl: string | undefined): boolean {
  if (apiMode !== "live") return false;
  const url = apiUrl?.trim();
  return !url || url.startsWith("/");
}

/** Where a visitor without a sign-in is sent. */
export const LOGIN_PATH = "/login";
