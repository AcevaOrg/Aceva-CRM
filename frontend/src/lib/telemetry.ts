/**
 * Client-side activity signals (plan §8, spec §4.6):
 *  - screen views: one event each time a screen opens
 *  - heartbeat: every 60 s, whether the mouse/keyboard was used that minute (nothing else: no keys, no screen content)
 * Mock: kept in memory so Activity → "My activity" shows your own clicks live.
 * Live (Module 4 on the server, NEXT_PUBLIC_LIVE_MODULES contains m4): POST /activity/screen and POST /activity/heartbeat.
 */
import type { ActivityEvent } from "@/features/activity/types";
import { http, isLive } from "@/lib/api/http";
import { uid } from "@/lib/utils";
import { table } from "@/mocks/db";
import { seedEvents } from "@/mocks/seed/activity";

export interface LiveScreenEvent {
  empId: string;
  at: string;
  screen: string;
}

export interface LiveHeartbeat {
  empId: string;
  at: string;
  active: boolean;
}

export const liveScreens = () => table<LiveScreenEvent>("telemetry.screens", () => []);
export const liveHeartbeats = () => table<LiveHeartbeat>("telemetry.heartbeats", () => []);

/** One screen was opened: its label (what people see) and the page path. */
export function trackScreen(empId: string, screen: string, path?: string) {
  if (isLive("m4")) {
    const page = path && path.startsWith("/") ? path.split(/[?#]/)[0].slice(0, 300) : undefined;
    void http.post("/activity/screen", { screen: screen.slice(0, 120) || "Page", ...(page ? { path: page } : {}) }).catch(() => undefined);
    return;
  }
  liveScreens().unshift({ empId, screen, at: new Date().toISOString() });
}

/**
 * What the browser tab does inside Aceva: it went to the background ("away"), came back ("back", with how long it was
 * away), or the person opened another tab of the screen ("section"). A web page cannot see other tabs, so those three carry
 * only labels and a duration. The fourth, "site", comes from the Aceva browser companion (an extension): the host name of
 * the website that is in front ("github.com"; null = another app or a page that is not a website). Never a page address,
 * title or content, and never keystrokes.
 */
export type BrowserSignal =
  | { kind: "away"; how: "tab" | "window"; screen: string; path?: string; section?: string }
  | { kind: "back"; awaySeconds: number; screen: string; path?: string; section?: string }
  | { kind: "section"; section: string; screen: string; path?: string }
  | { kind: "site"; host: string | null; own?: boolean }
  | { kind: "app"; app: string | null; title?: string };

const placeOf = (screen: string, section?: string) => (section ? `${screen} › ${section}` : screen);

/** The mock's words for a signal: the same sentences the server writes. */
function browserDescription(s: BrowserSignal): string {
  if (s.kind === "app") return s.app === null ? "In front: no program (the screen is locked, or a system window)" : `In front: ${s.app} (a program on the computer)${s.title ? `, window title: ${s.title}` : ""}`;
  if (s.kind === "site") return s.host === null ? "In front: another app, or a page that is not a website" : s.own ? "In front: the Aceva tab" : `In front: ${s.host}`;
  if (s.kind === "section") return `Opened the ${s.section} tab on ${s.screen}`;
  const place = placeOf(s.screen, s.section);
  if (s.kind === "away") {
    return s.how === "tab"
      ? `Left the Aceva tab (another tab came to the front, or the window was minimised) on ${place}`
      : `Aceva lost focus (another window or app is in front) on ${place}`;
  }
  const m = Math.round(s.awaySeconds / 60);
  return `Back on the Aceva tab after ${s.awaySeconds < 60 ? `${s.awaySeconds} seconds` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`} away (${place})`;
}

export function trackBrowser(empId: string, signal: BrowserSignal) {
  if (isLive("m4")) {
    if (signal.kind === "site") {
      void http.post("/activity/browser", { kind: "site", host: signal.host, ...(signal.own ? { own: true } : {}) }).catch(() => undefined);
      return;
    }
    if (signal.kind === "app") {
      void http.post("/activity/browser", { kind: "app", app: signal.app, ...(signal.title ? { title: signal.title.slice(0, 500) } : {}) }).catch(() => undefined);
      return;
    }
    const { path: rawPath, ...rest } = signal;
    const path = rawPath && rawPath.startsWith("/") ? rawPath.split(/[?#]/)[0].slice(0, 300) : undefined;
    void http.post("/activity/browser", { ...rest, screen: signal.screen.slice(0, 120) || "Page", ...(path ? { path } : {}) }).catch(() => undefined);
    return;
  }
  // Mock: kept with the demo's other activity records, so "My activity" and the timeline show it.
  const where =
    signal.kind === "site"
      ? { module: "System", target: signal.host === null ? "Not a website" : signal.own ? "Aceva" : signal.host }
      : signal.kind === "app"
        ? { module: "System", target: signal.app === null ? "No program" : signal.app }
        : { module: signal.screen, target: signal.screen };
  table<ActivityEvent>("activity.events", seedEvents).unshift({
    id: uid("ev"),
    empId,
    at: new Date().toISOString(),
    source: "aceva",
    action: "browser",
    ...where,
    description: browserDescription(signal),
  });
}

export function sendHeartbeat(empId: string, active: boolean, financeScreen = false) {
  // Preserve the stricter finance idle limit, including checks made by live sockets.
  const screen = financeScreen ? { "X-Aceva-Screen": "finance" } : undefined;
  // Live tracking (Module 4): every minute, used or not. The server counts only a used minute as activity for the idle
  // timer, so an open but unused tab still times out after 30 minutes.
  if (isLive("m4")) {
    void http.post("/activity/heartbeat", { active }, screen).catch(() => undefined);
    return;
  }
  // Live login only (Module 2): a minute with real activity counts as activity for the server's idle timer.
  // A minute with no mouse or keyboard use sends nothing, so the idle limit keeps counting down.
  if (isLive("m2")) {
    if (active) void http.get("/auth/me", undefined, screen).catch(() => undefined);
    return;
  }
  liveHeartbeats().unshift({ empId, active, at: new Date().toISOString() });
}
