/**
 * HTTP client for the NestJS API (spec §7). Used when a module is switched from
 * mock to live (spec §13). The session is an HTTP-only cookie, so we only send credentials.
 *
 * Live modules: NEXT_PUBLIC_API_MODE=live switches every module; NEXT_PUBLIC_LIVE_MODULES=m1
 * (a comma list) switches just those modules, which is how the app is moved over one module at a time.
 */
import type { ApiErrorBody } from "@/types";
import { useSession } from "@/lib/auth/session";
import { getCsrf, setCsrf } from "./csrf";
import { ApiError } from "./mock";

export const API_MODE = (process.env.NEXT_PUBLIC_API_MODE ?? "mock") as "mock" | "live";
const BASE = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";
const LIVE_MODULES = (process.env.NEXT_PUBLIC_LIVE_MODULES ?? "")
  .split(",")
  .map((m) => m.trim().toLowerCase())
  .filter(Boolean);

/** The API server's origin (Module 14's WebSocket connects there, at /socket.io). */
export function apiOrigin(): string {
  return new URL(BASE, typeof window === "undefined" ? "http://localhost" : window.location.origin).origin;
}

/** Is this module talking to the real API (true) or the in-browser mock data (false)? */
export const isLive = (module: string) => API_MODE === "live" || LIVE_MODULES.includes(module.toLowerCase());

/**
 * Some parts have no server side in this code yet and keep their data in the browser: a few settings and pieces of My
 * sales day. They are shown only in the full demo. Once people sign in for real (M2 live) they are hidden or say they are
 * not connected, so no invented data ever appears next to real data. Remove each part from this rule when its live
 * version arrives.
 */
export const DEMO_ONLY_PARTS = !isLive("m2");

/**
 * Pages whose server side has its own switch (Statements, the finance spreadsheet, Insights, the audit log): shown in the
 * full demo, and with the real sign-in only once one of the page's switches is on, so sample data never stands in.
 */
export const serverPartOn = (modules: readonly string[]) => DEMO_ONLY_PARTS || modules.some(isLive);

type Params = Record<string, string | number | boolean | undefined | null>;

function url(path: string, params?: Params) {
  const u = new URL(BASE + path, typeof window === "undefined" ? "http://localhost" : window.location.origin);
  Object.entries(params ?? {}).forEach(([k, v]) => v !== undefined && v !== null && u.searchParams.set(k, String(v)));
  return u.toString();
}

/** The full address of an API path, for what cannot use fetch: an <img> loading a profile photo (sent with the session cookie). */
export const apiUrl = (path: string, params?: Params) => url(path, params);

const CODE_BY_STATUS: Record<number, string> = { 400: "validation", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict" };

/** Turns the server's error body (validation issues, rule violations or a plain message) into an ApiError. */
export function toApiError(status: number, body: unknown, fallback: string): ApiError {
  const b = (body ?? {}) as {
    code?: string;
    message?: string | string[];
    details?: Record<string, string[]>;
    issues?: Array<{ path: string; message: string }>;
    violations?: Array<{ code: string; message: string }>;
    warnings?: Array<{ code: string; message: string }>;
  };
  let message = Array.isArray(b.message) ? b.message.join(" ") : (b.message ?? fallback);
  let details = b.details;
  if (b.violations?.length) message = b.violations.map((v) => v.message).join(" ");
  if (b.issues?.length) {
    message = b.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join(" ");
    details = b.issues.reduce<Record<string, string[]>>((acc, i) => ((acc[i.path || "form"] ||= []).push(i.message), acc), {});
  }
  // Soft warnings of a 409 "confirmation_required" answer: each sentence is kept so the screen can ask the person about them.
  if (b.warnings?.length) {
    details = { ...(details ?? {}), warnings: b.warnings.map((w) => w.message) };
    message = b.warnings.map((w) => w.message).join(" ");
  }
  return new ApiError(b.code ?? CODE_BY_STATUS[status] ?? "http_error", message, status, details, body ?? undefined);
}

/** Calls that are allowed to fail with 401 without it meaning "your session ended". */
const AUTH_ENTRY_PATHS = new Set(["/auth/login", "/auth/logout", "/auth/password/forgot", "/auth/password/reset", "/auth/me"]);

/**
 * Module 2: when the server says the session is gone (401) or the login is unfinished (403 auth_incomplete), send
 * the person to the right screen. The session store is cleared so no stale screen stays open.
 */
function handleAuthFailure(status: number, path: string, body: { code?: string; stage?: string }) {
  if (typeof window === "undefined") return;
  const here = window.location.pathname;
  const onAuthScreen = here.startsWith("/login") || here.startsWith("/first-login") || here.startsWith("/forgot-password") || here.startsWith("/reset-password");
  if (status === 401 && !AUTH_ENTRY_PATHS.has(path) && !onAuthScreen) {
    useSession.getState().signOutLocal();
    window.location.assign("/login?expired=1");
  } else if (status === 403 && body.code === "auth_incomplete" && !onAuthScreen) {
    const next = body.stage === "password_change_required" ? "/first-login" : body.stage === "2fa_required" ? "/login/verify" : "/login/setup";
    window.location.assign(next);
  }
}

/** The change requests that need no session (and so no CSRF token): signing in and the forgotten-password pages. */
const NO_SESSION_PATHS = ["/auth/login", "/auth/password/forgot", "/auth/password/reset"];

let csrfLookup: Promise<string | null> | null = null;

/**
 * This tab's CSRF token, fetched with GET /auth/me when the tab has none yet. The token is kept per tab (sessionStorage),
 * so a newly opened tab only has it once its first /auth/me call has returned. Without this, a change made before that
 * (an early click) was sent without the token and refused. The read is passive (it does not count as activity), one
 * lookup at a time is shared by every request waiting for it, and a failure simply leaves the request without a token.
 */
function loadCsrf(): Promise<string | null> {
  csrfLookup ??= fetch(url("/auth/me"), { credentials: "include", headers: { "X-Aceva-Passive": "1" } })
    .then((res) => (res.ok ? (res.json() as Promise<{ csrfToken?: string }>) : null))
    .then((me) => {
      if (me?.csrfToken && !getCsrf()) setCsrf(me.csrfToken);
      return getCsrf();
    })
    .catch(() => null)
    .finally(() => {
      csrfLookup = null;
    });
  return csrfLookup;
}

async function request<T>(method: string, path: string, body?: unknown, params?: Params, as: "json" | "blob" = "json", extraHeaders: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { ...extraHeaders };
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  // A multipart body sets its own Content-Type (with the boundary).
  if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";
  // Module 2: the session is an HttpOnly cookie; a change request also carries this tab's CSRF token.
  if (method !== "GET" && !headers["X-CSRF-Token"]) {
    // Read at once (sign-out clears the token right after starting its request); fetched only when this tab has none.
    const csrf = getCsrf() ?? (isLive("m2") && !NO_SESSION_PATHS.includes(path) ? await loadCsrf() : null);
    if (csrf) headers["X-CSRF-Token"] = csrf;
  }
  let res: Response;
  try {
    res = await fetch(url(path, params), {
      method,
      credentials: "include",
      headers,
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network", "Can't reach the server. Check your connection and try again.", 0);
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ code: "http_error", message: res.statusText }))) as ApiErrorBody & { stage?: string };
    if (isLive("m2")) handleAuthFailure(res.status, path, err);
    throw toApiError(res.status, err, res.statusText);
  }
  if (as === "blob") return (await res.blob()) as T;
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/**
 * Reads that are on their way right now, by address. When a second part of the screen asks for the SAME thing while the first
 * request is still travelling (a screen opens and several widgets each need the payroll runs or the holidays), they share
 * that one request instead of sending it again. Only requests in flight are shared (nothing is kept afterwards, so an answer
 * can never be stale), and each caller gets its own copy of the data, so one cannot change what another sees.
 */
const flights = new Map<string, { promise: Promise<unknown>; callers: number }>();

function sharedGet<T>(path: string, params: Params | undefined, headers: Record<string, string> | undefined): Promise<T> {
  const key = `${url(path, params)}|${JSON.stringify(headers ?? {})}`;
  let flight = flights.get(key);
  if (!flight) {
    const promise = request<T>("GET", path, undefined, params, "json", headers).finally(() => flights.delete(key));
    flight = { promise, callers: 0 };
    flights.set(key, flight);
  }
  const shared = flight;
  shared.callers++;
  return shared.promise.then((data) => (shared.callers > 1 ? structuredClone(data) : data)) as Promise<T>;
}

export const http = {
  get: <T>(path: string, params?: Params, headers?: Record<string, string>) => sharedGet<T>(path, params, headers),
  /**
   * Module 14: a read the screen makes on its own (live updates, catching up). The server checks the session exactly as
   * usual but does not count it as the person's activity, so an open screen never keeps an idle session alive. (Real
   * activity is reported by the "still here" heartbeat, only for minutes with mouse or keyboard use.)
   */
  getPassive: <T>(path: string, params?: Params) => sharedGet<T>(path, params, { "X-Aceva-Passive": "1" }),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>("POST", path, body, undefined, "json", headers),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  delete: <T>(path: string, body?: unknown) => request<T>("DELETE", path, body),
  /** Multipart upload (files). */
  upload: <T>(path: string, form: FormData) => request<T>("POST", path, form),
  /** A file download as a Blob (sent with the session cookie, so the server checks permission). `params` is the query string (exports). */
  blob: (path: string, params?: Params) => request<Blob>("GET", path, undefined, params, "blob"),
};
