import { usableWindowTitle, type BrowserDayView, type BrowserSignalRequest } from '@aceva/contracts';
import { MINUTE_MS } from './activity-time';

/**
 * What the browser tab does inside Aceva (Module 4 add-on). Pure functions: no Nest, no database.
 *
 * The browser sends small signals (contracts/activity.ts browserSignalRequestSchema): the Aceva tab went to the
 * background ("away"), came back ("back", with how long it was away), or the person opened another tab inside the current
 * screen ("section"). A web page can never see WHICH other tab or app took over, so those three say only that the Aceva tab
 * was in the background, and for how long.
 *
 * The fourth, "site", comes from the Aceva browser companion (an extension the person installs): the host name of the
 * website that is in front now ("github.com", never a path, title or content), or null when another app is in front. Each
 * one starts a stretch that lasts until the next site signal, the logout or the session's last heartbeat. The fifth, "app",
 * comes from the Windows helper of the same companion: the name of the program in front ("Microsoft Excel", never a window
 * title or content), or null when the screen is locked or a system window is in front. It works the same way as "site".
 *
 * "Time on screens" is worked out from what the system already has: the one-a-minute "still here" heartbeats, the screen
 * the person was on at that minute, and the stretches the tab was away. A minute counts for a screen only when the tab
 * was in front.
 */

/** A tab inside a screen, written the way people read it: "Tasks › Board". */
export const placeOf = (screen: string, section?: string | null): string => (section ? `${screen} › ${section}` : screen);

/** "45 seconds", "14 min", "1 h 05 min". */
export function durationWords(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${String(rest).padStart(2, '0')} min` : `${h} h`;
}

/**
 * The words a browser signal is recorded with. The server words every record itself: the browser only supplies the screen
 * label and the tab label (interface text the person sees), never a sentence.
 */
export function browserWords(signal: BrowserSignalRequest): { target: string; description: string } {
  switch (signal.kind) {
    case 'away': {
      const place = placeOf(signal.screen, signal.section);
      return {
        target: signal.screen,
        description:
          signal.how === 'tab'
            ? `Left the Aceva tab (another tab came to the front, or the window was minimised) on ${place}`
            : `Aceva lost focus (another window or app is in front) on ${place}`,
      };
    }
    case 'back':
      return { target: signal.screen, description: `Back on the Aceva tab after ${durationWords(signal.awaySeconds)} away (${placeOf(signal.screen, signal.section)})` };
    case 'section':
      return { target: signal.screen, description: `Opened the ${signal.section} tab on ${signal.screen}` };
    case 'site':
      if (signal.host === null) return { target: NOT_A_WEBSITE, description: 'In front: another app, or a page that is not a website' };
      return signal.own ? { target: 'Aceva', description: 'In front: the Aceva tab' } : { target: signal.host, description: `In front: ${signal.host}` };
    case 'app': {
      if (signal.app === null) return { target: NO_PROGRAM, description: 'In front: no program (the screen is locked, or a system window)' };
      // The title is cleaned here, whatever was sent (links, emails and long numbers hidden), and there is none for browsers and password managers.
      const title = usableWindowTitle(signal.app, signal.title);
      return { target: signal.app, description: `In front: ${signal.app} (a program on the computer)${title ? `, window title: ${title}` : ''}` };
    }
  }
}

/** What a record's target says when the companion reports that no website is in front. */
export const NOT_A_WEBSITE = 'Not a website';
/** What a record's target says when the Windows helper reports that no program is in front. */
export const NO_PROGRAM = 'No program';

/** The small structured extras kept with the record (never secrets, never page content). */
export function browserDetails(signal: BrowserSignalRequest, path: string | null): Record<string, unknown> {
  if (signal.kind === 'site') return { kind: 'site', host: signal.host, ...(signal.own ? { own: true } : {}) };
  if (signal.kind === 'app') {
    const title = usableWindowTitle(signal.app, signal.title);
    return { kind: 'app', app: signal.app, ...(title ? { title } : {}) };
  }
  return {
    kind: signal.kind,
    screen: signal.screen,
    ...(path ? { path } : {}),
    ...(signal.kind === 'away' ? { how: signal.how } : {}),
    ...(signal.kind === 'back' ? { awaySeconds: signal.awaySeconds } : {}),
    ...(signal.section ? { section: signal.section } : {}),
  };
}

export interface BrowserDetails {
  kind: 'away' | 'back' | 'section' | 'site' | 'app';
  screen?: string;
  how?: 'tab' | 'window';
  awaySeconds?: number;
  section?: string;
  /** Only for kind site: the website in front (null: another app or a page that is not a website). */
  host?: string | null;
  own?: boolean;
  /** Only for kind app: the program in front (null: the screen is locked, or a system window). */
  app?: string | null;
  /** Only for kind app: the program's window title, already cleaned when it was stored. */
  title?: string;
}

/** Reads the details of a stored record defensively (it is JSON: trust nothing about its shape). Null when it is not a browser record. */
export function parseBrowserDetails(details: unknown): BrowserDetails | null {
  if (!details || typeof details !== 'object') return null;
  const d = details as Record<string, unknown>;
  if (d.kind !== 'away' && d.kind !== 'back' && d.kind !== 'section' && d.kind !== 'site' && d.kind !== 'app') return null;
  return {
    kind: d.kind,
    ...(typeof d.screen === 'string' ? { screen: d.screen } : {}),
    ...(d.how === 'tab' || d.how === 'window' ? { how: d.how } : {}),
    ...(typeof d.awaySeconds === 'number' && Number.isFinite(d.awaySeconds) ? { awaySeconds: d.awaySeconds } : {}),
    ...(typeof d.section === 'string' ? { section: d.section } : {}),
    ...(d.kind === 'site' ? { host: typeof d.host === 'string' ? d.host : null, ...(d.own === true ? { own: true } : {}) } : {}),
    ...(d.kind === 'app' ? { app: typeof d.app === 'string' ? d.app : null, ...(typeof d.title === 'string' && d.title ? { title: d.title } : {}) } : {}),
  };
}

/** Which program is in front now, from a session's newest "app" record: null when the Windows helper never reported. */
export function appNow(latest: { at: Date; details: unknown } | null | undefined): { name: string | null; title?: string; since: Date } | null {
  const d = latest ? parseBrowserDetails(latest.details) : null;
  if (!latest || d?.kind !== 'app') return null;
  return { name: d.app ?? null, ...(d.title ? { title: d.title } : {}), since: latest.at };
}

/** Which website is in front now, from a session's newest "site" record: null when no companion ever reported. */
export function siteNow(latest: { at: Date; details: unknown } | null | undefined): { host: string | null; own?: boolean; since: Date } | null {
  const d = latest ? parseBrowserDetails(latest.details) : null;
  if (!latest || d?.kind !== 'site') return null;
  return { host: d.host ?? null, ...(d.own ? { own: true } : {}), since: latest.at };
}

/**
 * Where a live session's browser tab stands now, from its newest browser record: in front, or in the background since a
 * time. The tab shown for the person's current screen is only reported when the record is about that same screen.
 */
export function tabNow(
  latest: { at: Date; details: unknown } | null | undefined,
  currentScreen: string | null | undefined,
): { tab: 'front' | 'away'; awaySince?: Date; section?: string } {
  const d = latest ? parseBrowserDetails(latest.details) : null;
  if (!latest || !d) return { tab: 'front' };
  const section = d.section && d.screen && d.screen === currentScreen ? d.section : undefined;
  return d.kind === 'away' ? { tab: 'away', awaySince: latest.at, ...(section ? { section } : {}) } : { tab: 'front', ...(section ? { section } : {}) };
}

export interface DayEvent {
  at: Date;
  action: string;
  target: string | null;
  sessionId: string | null;
  details: unknown;
}

export interface DayBeat {
  at: Date;
  sessionId: string;
}

const bySession = <T extends { sessionId: string | null }>(rows: T[]): Map<string, T[]> => {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    if (!r.sessionId) continue;
    const list = map.get(r.sessionId);
    if (list) list.push(r);
    else map.set(r.sessionId, [r]);
  }
  return map;
};

/**
 * One person's day in the browser: how long the Aceva tab was in the background and how many times, and about how long
 * each screen was in front. Null when there is nothing to say (no browser signals and no minute could be given to a screen).
 *
 *  - away time is the sum of the "back" signals' own durations, plus the heartbeat minutes inside a stretch that never
 *    ended (the tab was closed, or the person signed out, while it was away);
 *  - a screen gets a minute for every heartbeat sent while it was the current screen of the session and the tab was in
 *    front; two tabs of one session never count a minute twice.
 */
export function browserDay(events: DayEvent[], beats: DayBeat[]): BrowserDayView | null {
  const sorted = [...events].sort((a, b) => a.at.getTime() - b.at.getTime());
  const browser = sorted.filter((e) => e.action === 'browser').map((e) => ({ ...e, d: parseBrowserDetails(e.details) })).filter((e) => e.d !== null);

  const aways = browser.filter((e) => e.d!.kind === 'away');
  const backs = browser.filter((e) => e.d!.kind === 'back');
  let awaySeconds = backs.reduce((sum, e) => sum + Math.max(0, e.d!.awaySeconds ?? 0), 0);
  let longestSeconds = backs.reduce((max, e) => Math.max(max, e.d!.awaySeconds ?? 0), 0);

  // A stretch runs from an "away" signal to the next "back" (or logout, or another "away") of the same session. One that
  // does not end with a "back" is "open": the tab was closed or the person signed out while it was away.
  const stretches: Array<{ sessionId: string; from: number; to: number; open: boolean; beatMinutes: number }> = [];
  const perSession = bySession(sorted);
  for (const [sessionId, list] of perSession) {
    list.forEach((e, i) => {
      if (e.action !== 'browser' || parseBrowserDetails(e.details)?.kind !== 'away') return;
      // Only another "away" or a "back" ends it; a tab opened inside the screen or a site report from the companion does not.
      const end = list.slice(i + 1).find((n) => n.action === 'logout' || (n.action === 'browser' && ['away', 'back'].includes(parseBrowserDetails(n.details)?.kind ?? '')));
      const endsWithBack = end?.action === 'browser' && parseBrowserDetails(end.details)?.kind === 'back';
      stretches.push({ sessionId, from: e.at.getTime(), to: end ? end.at.getTime() : Number.POSITIVE_INFINITY, open: !endsWithBack, beatMinutes: 0 });
    });
  }

  // One minute per session and minute (two tabs of one session send two heartbeats).
  const minutes = new Map<string, Map<number, number>>();
  for (const b of beats) {
    const m = Math.floor(b.at.getTime() / MINUTE_MS) * MINUTE_MS;
    const set = minutes.get(b.sessionId) ?? new Map<number, number>();
    set.set(m, b.at.getTime());
    minutes.set(b.sessionId, set);
  }

  const perScreen = new Map<string, number>();
  for (const [sessionId, set] of minutes) {
    const screens = (perSession.get(sessionId) ?? []).filter((e) => e.action === 'screen_view' && e.target);
    const mine = stretches.filter((s) => s.sessionId === sessionId);
    for (const at of set.values()) {
      const away = mine.find((s) => at >= s.from && at < s.to);
      if (away) {
        away.beatMinutes++;
        continue; // a minute spent away belongs to no screen
      }
      let screen: string | null = null;
      for (const s of screens) {
        if (s.at.getTime() <= at) screen = s.target;
        else break;
      }
      if (screen) perScreen.set(screen, (perScreen.get(screen) ?? 0) + 1);
    }
  }
  for (const s of stretches) {
    if (!s.open) continue;
    awaySeconds += s.beatMinutes * 60;
    longestSeconds = Math.max(longestSeconds, s.beatMinutes * 60);
  }

  // What was in front, from the browser companion (if the person has it): the websites ("site" records) and the programs
  // ("app" records). Each record starts a stretch that lasts until the next record of the same kind or the logout of its
  // session; the last one runs to the session's last heartbeat. A record that names nothing (null) is counted as "none".
  const stretchTotals = (kind: 'site' | 'app') => {
    const named = new Map<string, { seconds: number; own: boolean }>();
    const titled = new Map<string, Map<string, number>>(); // program -> window title -> seconds
    let noneSeconds = 0;
    for (const [sessionId, list] of perSession) {
      const lastBeat = Math.max(0, ...(minutes.get(sessionId)?.values() ?? []));
      list.forEach((e, i) => {
        const d = e.action === 'browser' ? parseBrowserDetails(e.details) : null;
        if (d?.kind !== kind) return;
        const next = list.slice(i + 1).find((n) => n.action === 'logout' || (n.action === 'browser' && parseBrowserDetails(n.details)?.kind === kind));
        const from = e.at.getTime();
        const seconds = Math.max(0, Math.round(((next ? next.at.getTime() : Math.max(from, lastBeat)) - from) / 1000));
        const name = kind === 'site' ? d.host : d.app;
        if (name) {
          const known = named.get(name);
          named.set(name, { seconds: (known?.seconds ?? 0) + seconds, own: (known?.own ?? false) || d.own === true });
          if (kind === 'app' && d.title) {
            const titles = titled.get(name) ?? new Map<string, number>();
            titles.set(d.title, (titles.get(d.title) ?? 0) + seconds);
            titled.set(name, titles);
          }
        } else {
          noneSeconds += seconds;
        }
      });
    }
    const byTime = [...named.entries()].sort((a, b) => b[1].seconds - a[1].seconds || a[0].localeCompare(b[0]));
    return { byTime, noneSeconds, titled };
  };
  const siteTotals = stretchTotals('site');
  const appTotals = stretchTotals('app');
  const elsewhereSeconds = siteTotals.noneSeconds;
  const sitesView = siteTotals.byTime.map(([host, v]) => ({ host, minutes: Math.round(v.seconds / 60), ...(v.own ? { own: true } : {}) }));
  const appsView = appTotals.byTime.map(([app, v]) => {
    // The window titles seen for this program, longest first (at most five).
    const titles = [...(appTotals.titled.get(app)?.entries() ?? [])]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([title, seconds]) => ({ title, minutes: Math.round(seconds / 60) }));
    return { app, minutes: Math.round(v.seconds / 60), ...(titles.length ? { titles } : {}) };
  });

  const screensView = [...perScreen.entries()].map(([screen, minutesIn]) => ({ screen, minutes: minutesIn })).sort((a, b) => b.minutes - a.minutes || a.screen.localeCompare(b.screen));
  if (!browser.length && !screensView.length) return null;
  return {
    awayMinutes: Math.round(awaySeconds / 60),
    awayCount: aways.length,
    longestAwayMinutes: Math.round(longestSeconds / 60),
    screens: screensView,
    ...(sitesView.length ? { sites: sitesView } : {}),
    ...(elsewhereSeconds > 0 ? { elsewhereMinutes: Math.round(elsewhereSeconds / 60) } : {}),
    ...(appsView.length ? { apps: appsView } : {}),
  };
}
