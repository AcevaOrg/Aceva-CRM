"use client";
/**
 * The Aceva browser companion (a browser extension the employee installs) talks to this page with window messages.
 * A web page cannot see other tabs, so the companion reports, in its own words, only the host name of the website that is
 * in front ("github.com"; null when another app or a browser page is in front). The page forwards it to the server over its
 * own signed-in session: the companion holds no password, token or address of the server.
 *
 *   page -> companion   { source: "aceva-app", type: "ready" }           "I am listening" (sent when the signed-in app opens)
 *                       { source: "aceva-app", type: "ack", id }          "I took message id"
 *   companion -> page   { source: "aceva-companion", type: "hello", version }
 *                       { source: "aceva-companion", type: "site", host, id? }   (id: wants an "ack")
 *                       { source: "aceva-companion", type: "app", app, title?, id? }   the program in front (Windows helper)
 *                       { source: "aceva-companion", type: "helper", on }        is the Windows helper connected
 *                       { source: "aceva-companion", type: "ping", id }
 *
 * Nothing else is accepted: a message from another window or origin, an unknown shape, or a host that is not a plain host
 * name is ignored.
 */
import { useSyncExternalStore } from "react";

/** The same rule as the server's site host (packages/contracts siteHostSchema): letters, digits, dots and dashes, never an address or a title. */
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** The same rule as the server's program name (packages/contracts appNameSchema): a name, never a path, address or window title. */
const APP_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,_+()&'-]*$/u;

export type CompanionMessage =
  | { type: "hello"; version: string }
  | { type: "site"; host: string | null; id?: string }
  | { type: "app"; app: string | null; title?: string; id?: string }
  | { type: "helper"; on: boolean }
  | { type: "working" }
  | { type: "ping"; id: string };

/** Reads the data of a window message; null when it is not a valid message from the companion. */
export function readCompanionMessage(data: unknown): CompanionMessage | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.source !== "aceva-companion") return null;
  const id = typeof d.id === "string" || typeof d.id === "number" ? String(d.id).slice(0, 64) : undefined;
  if (d.type === "hello") return { type: "hello", version: typeof d.version === "string" ? d.version.slice(0, 20) : "unknown" };
  if (d.type === "ping") return id ? { type: "ping", id } : null;
  if (d.type === "site") {
    if (d.host === null) return { type: "site", host: null, ...(id ? { id } : {}) };
    if (typeof d.host !== "string") return null;
    const host = d.host.trim().toLowerCase();
    return host.length <= 253 && HOST.test(host) ? { type: "site", host, ...(id ? { id } : {}) } : null;
  }
  if (d.type === "app") {
    if (d.app === null) return { type: "app", app: null, ...(id ? { id } : {}) };
    if (typeof d.app !== "string") return null;
    const app = d.app.trim();
    if (app.length < 1 || app.length > 60 || !APP_NAME.test(app)) return null;
    // The window title is free text, cleaned by the helper and again by the server; here it only has to be a sensible length.
    const title = typeof d.title === "string" ? d.title.trim().slice(0, 500) : "";
    return { type: "app", app, ...(title ? { title } : {}), ...(id ? { id } : {}) };
  }
  if (d.type === "working") return { type: "working" };
  if (d.type === "helper") return typeof d.on === "boolean" ? { type: "helper", on: d.on } : null;
  return null;
}

/** The window event by which the session timers hear that the person is working in another tool. */
export const WORKING_EVENT = "aceva:working";

export interface CompanionState {
  /** Did the companion answer? False until it does (it never does when it is not installed). */
  installed: boolean;
  version: string | null;
  /** The last website the companion reported (null: another app; undefined: nothing yet). */
  host: string | null | undefined;
  at: number | null;
  /** Is the Windows helper connected (it reports the program in front)? */
  helper: boolean;
  /** The last program the helper reported (null: none, or the screen is locked; undefined: nothing yet). */
  app: string | null | undefined;
  /** The window title the helper last reported with that program (already cleaned by the helper), if any. */
  appTitle: string | null;
  appAt: number | null;
}

const NOTHING: CompanionState = { installed: false, version: null, host: undefined, at: null, helper: false, app: undefined, appTitle: null, appAt: null };
let state: CompanionState = NOTHING;
const listeners = new Set<() => void>();

export function setCompanion(patch: Partial<CompanionState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export const resetCompanion = () => setCompanion({ ...NOTHING });

/** Whether the browser companion is installed and connected to this page, and the last website it reported. */
export function useCompanion(): CompanionState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => NOTHING,
  );
}
