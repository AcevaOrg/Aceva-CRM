import { z } from 'zod';
import type { LogoutReason } from './auth';
import { ALERT_KINDS, ALERT_SEVERITIES, empIdSchema } from './events';

// ---------------------------------------------------------------------------
// Module 4: employee activity tracking (plan section 8, spec section 9.4)
// Tracking data is insert-only: there is no request that edits or deletes it.
// ---------------------------------------------------------------------------

/** Where an activity event comes from: this system, or a connected sales tool (Module 16). */
export const ACTIVITY_SOURCES = ['aceva', 'apollo', 'millionverifier', 'mailbox', 'hubspot'] as const;
export const activitySourceSchema = z.enum(ACTIVITY_SOURCES);
export type ActivitySource = z.infer<typeof activitySourceSchema>;

/** What an activity event records. The last five are sales-tool work counts (Module 16). */
export const ACTIVITY_ACTIONS = [
  'login',
  'logout',
  'login_failed',
  'screen_view',
  'create',
  'edit',
  'delete',
  'submit',
  'assign',
  'approve',
  'reject',
  'comment',
  'upload',
  'download',
  'export',
  'print',
  'sensitive_view',
  'blocked',
  'security',
  'email_sent',
  'reply',
  'bounce',
  'call',
  'email_check',
  'browser',
] as const;
export const activityActionSchema = z.enum(ACTIVITY_ACTIONS);
export type ActivityActionName = z.infer<typeof activityActionSchema>;

/**
 * Every module label the server records on an activity event (backend rules/activity-classify.ts moduleOf, plus "System"
 * for a signal without a page). The activity search "Module" filter offers exactly these; an exact match finds the rows.
 */
export const ACTIVITY_MODULES = [
  'Home',
  'Login',
  'People',
  'Org',
  'Approvals',
  'Activity',
  'Tasks',
  'Performance',
  'Attendance',
  'Leave',
  'Payroll',
  'Finance',
  'Ledger',
  'Banking',
  'Bills and expenses',
  'Month close',
  'Statements',
  'Spreadsheet',
  'Insights',
  'Billing',
  'Subscriptions',
  'Settings',
  'Audit',
  'Messages',
  'Announcements',
  'Meetings',
  'Sales',
  'Integrations',
  'Notifications',
  'System',
] as const;
export type ActivityModuleName = (typeof ACTIVITY_MODULES)[number];

/**
 * GET /activity/alerts returns EVERY open alert (an open alert is never cut off) plus at most this many of the newest
 * checked ones. The screens say so when the checked list reaches this size.
 */
export const ALERTS_CHECKED_LIMIT = 500;

/** How a session ended, in the words the screens use (from M2's end reasons). */
export type LogoutHow = LogoutReason;

/** The alert rules (the lists themselves live in events.ts, next to the events that carry them). */
export type AlertKindName = (typeof ALERT_KINDS)[number];
export type AlertSeverityName = (typeof ALERT_SEVERITIES)[number];

const isoDay = z.iso.date();
/** Query strings arrive as text; an empty filter ("Any action") means no filter. */
const optionalFilter = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema.optional());

// ---------- requests ----------

/** POST /activity/heartbeat: sent every 60 seconds while the app is open. Only a yes/no: was the mouse or keyboard used? */
export const heartbeatRequestSchema = z.object({ active: z.boolean() }).strict();
export type HeartbeatRequest = z.infer<typeof heartbeatRequestSchema>;

/** POST /activity/screen: one event each time a screen opens (its label, and the page path). */
export const screenViewRequestSchema = z
  .object({
    screen: z.string().trim().min(1).max(120),
    path: z.string().trim().max(300).regex(/^\//, 'A page path starts with /').optional(),
  })
  .strict();
export type ScreenViewRequest = z.infer<typeof screenViewRequestSchema>;

/**
 * How the Aceva tab left the front: `tab` = another browser tab came up or the window was minimised (the page is hidden),
 * `window` = the tab is still visible but another window or app has the keyboard focus. The browser never says WHICH tab
 * or app: nothing outside Aceva is ever sent.
 */
export const AWAY_HOWS = ['tab', 'window'] as const;
export type AwayHow = (typeof AWAY_HOWS)[number];

const browserScreen = z.string().trim().min(1).max(120);
const browserPath = z.string().trim().max(300).regex(/^\//, 'A page path starts with /');
/** The label of a tab inside a screen (for example "Alerts" on Activity). Interface text only, never page content. */
const browserSection = z.string().trim().min(1).max(60);

/**
 * The host name of the website that is in front, the way the address bar shows it ("github.com"): letters, digits, dots and
 * dashes. A web address with a path, a query, a port or a scheme is refused, so a page title or a private link can never
 * be stored by accident. Only the Aceva browser companion (an extension the person installs) can see it.
 */
export const siteHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/, 'A site is only its host name, for example github.com');

/**
 * The name of the program that is in front on the computer, as the program calls itself ("Microsoft Excel", "Visual Studio
 * Code"): letters, digits, spaces and a few marks. No path, no address, no window title: a value with a slash, a colon, an
 * at sign or anything else outside that is refused, so a document name or an email subject cannot get into the NAME. (The
 * window title travels separately, as `title`, and is cleaned.) Only the Windows helper of the browser companion can see it.
 */
export const appNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} .,_+()&'-]*$/u, 'A program is only its name, for example Microsoft Excel');

/** The longest window title that is kept (after cleaning). */
export const WINDOW_TITLE_MAX = 150;

/**
 * Programs whose window titles are NEVER recorded: browsers (their window title is the page title, which the system promises
 * never to record: the website's name is reported separately) and password managers. Matched against the program's name, on
 * the server as well as in the Windows helper, so a modified helper cannot send them.
 */
const PRIVATE_TITLE_PROGRAMS = /\b(?:chrome|chromium|edge|firefox|brave|opera|vivaldi|safari|browser)\b|keepass|1password|bitwarden|lastpass|dashlane|enpass|nordpass|password/i;

/**
 * Makes a window title safe to keep: control characters become spaces, web links, email addresses and any number of eight or
 * more digits (a phone, card or ID number; spaces and dashes inside it count) are replaced by [link], [email] and [number],
 * spaces are collapsed, and the result is cut to WINDOW_TITLE_MAX. Null when nothing is left. This is the one rule the
 * server applies to every title it receives; the Windows helper applies the same rule first.
 */
export function cleanWindowTitle(raw: string): string | null {
  // eslint-disable-next-line no-control-regex
  let title = raw.replace(/[\u0000-\u001f\u007f-\u009f\u{2028}\u{2029}]/gu, ' ');
  title = title.replace(/\b(?:https?|ftp|file):\/\/\S+|\bwww\.\S+/gi, '[link]');
  title = title.replace(/[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;]+\.[^\s@<>()[\]"',;]+/g, '[email]');
  title = title.replace(/\d(?:[ -]?\d){7,}/g, '[number]');
  title = title.replace(/\s+/g, ' ').trim();
  if (title.length > WINDOW_TITLE_MAX) title = title.slice(0, WINDOW_TITLE_MAX).trimEnd();
  return title.length ? title : null;
}

/** The window title to keep for a program: cleaned, and none at all for browsers and password managers (or when there is no program). */
export function usableWindowTitle(app: string | null, title: string | null | undefined): string | null {
  if (app === null || title === null || title === undefined || PRIVATE_TITLE_PROGRAMS.test(app)) return null;
  return cleanWindowTitle(title);
}

/**
 * POST /activity/browser: what the browser tab is doing inside Aceva. Five kinds of signal; only labels, a duration, a
 * site's host name or a program's name (no page content, no page title, no window title, no address path, no keystrokes):
 *   away     the Aceva tab went to the background (after a few seconds, so a quick glance elsewhere is not recorded)
 *   back     it came back to the front; `awaySeconds` is how long it was away
 *   section  the person opened another tab inside the current screen
 *   site     the browser companion says which website is in front now (`host`), or that none is (`host: null`: another
 *            app, or a browser page that is not a website). `own` is the Aceva site itself.
 *   app      the Windows helper of the companion says which program is in front now (`app`), or that none is
 *            (`app: null`: the screen is locked, or a system window), and optionally the program's window `title` (the
 *            server cleans it: see cleanWindowTitle, and drops it for browsers and password managers)
 */
export const browserSignalRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('away'), how: z.enum(AWAY_HOWS), screen: browserScreen, path: browserPath.optional(), section: browserSection.optional() }).strict(),
  z.object({ kind: z.literal('back'), awaySeconds: z.number().int().min(0).max(86_400), screen: browserScreen, path: browserPath.optional(), section: browserSection.optional() }).strict(),
  z.object({ kind: z.literal('section'), section: browserSection, screen: browserScreen, path: browserPath.optional() }).strict(),
  z.object({ kind: z.literal('site'), host: siteHostSchema.nullable(), own: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('app'), app: appNameSchema.nullable(), title: z.string().max(500).optional() }).strict(),
]);
export type BrowserSignalRequest = z.infer<typeof browserSignalRequestSchema>;

/**
 * GET /activity/events: activity search. Dates are days in Pakistan time (YYYY-MM-DD), both ends included. At most 2000
 * rows, newest first.
 */
export const activityEventsQuerySchema = z.object({
  empId: optionalFilter(empIdSchema),
  /** A department code, for example dep-eng. */
  departmentId: optionalFilter(z.string().trim().min(1).max(40)),
  module: optionalFilter(z.string().trim().min(1).max(80)),
  action: optionalFilter(activityActionSchema),
  source: optionalFilter(activitySourceSchema),
  from: optionalFilter(isoDay),
  to: optionalFilter(isoDay),
});
export type ActivityEventsQuery = z.infer<typeof activityEventsQuerySchema>;

/** GET /activity/summaries?from&to&scope=team: daily summaries of the people below the caller. At most 31 days. */
export const summariesQuerySchema = z
  .object({ from: isoDay, to: isoDay, scope: optionalFilter(z.literal('team')) })
  .refine((q) => q.from <= q.to, { message: '"from" must not be after "to"', path: ['from'] });
export type SummariesQuery = z.infer<typeof summariesQuerySchema>;

/** GET /activity/timeline?empId&date */
export const timelineQuerySchema = z.object({ empId: empIdSchema, date: isoDay });
export type TimelineQuery = z.infer<typeof timelineQuerySchema>;

/** GET /activity/alerts?status (default: all). Every open alert, plus the newest ALERTS_CHECKED_LIMIT checked ones. */
export const alertsQuerySchema = z.object({ status: optionalFilter(z.enum(['open', 'checked', 'all'])) });
export type AlertsQuery = z.infer<typeof alertsQuerySchema>;

/** POST /activity/alerts/:id/check: the reviewer's note is kept with the alert. */
export const checkAlertRequestSchema = z.object({ note: z.string().trim().min(3, 'Write what you found (at least 3 characters)').max(500) }).strict();
export type CheckAlertRequest = z.infer<typeof checkAlertRequestSchema>;

/** POST /sessions/:id/force-logout and POST /employees/:empId/lock: the reason is saved and shown to the employee. */
export const controlReasonRequestSchema = z.object({ reason: z.string().trim().min(3, 'Please give a reason (at least 3 characters)').max(500) }).strict();
export type ControlReasonRequest = z.infer<typeof controlReasonRequestSchema>;

/** POST /employees/:empId/unlock */
export const unlockAccountRequestSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export type UnlockAccountRequest = z.infer<typeof unlockAccountRequestSchema>;

/**
 * POST /activity/export: the screens build Excel and PDF files themselves; the server records that the export happened
 * (and the large-export alert reads it). `module` is the screen's module (default Activity), `dataset` what was exported.
 * A flood is ignored: only the first few exports per session and per person in a minute are recorded (`recorded: false`).
 */
export const exportLogRequestSchema = z
  .object({
    rows: z.number().int().min(0).max(10_000_000),
    format: z.enum(['xlsx', 'pdf', 'csv']),
    module: z.string().trim().min(1).max(40).optional(),
    dataset: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type ExportLogRequest = z.infer<typeof exportLogRequestSchema>;

// ---------- responses (the shapes of frontend/src/features/activity/types.ts) ----------

export interface FieldDiffView {
  field: string;
  from: string;
  to: string;
}

export interface ActivityEventView {
  id: string;
  empId: string;
  at: string;
  source: ActivitySource;
  action: ActivityActionName;
  module: string;
  target?: string;
  description: string;
  /** Old and new values, joined from the audit log of the same request (never copied into the activity tables). */
  changes?: FieldDiffView[];
  ip?: string;
  city?: string;
  device?: string;
  /** For logout events. */
  how?: LogoutHow;
}

export interface OnlineSessionView {
  sessionId: string;
  empId: string;
  since: string;
  currentScreen: string;
  /** The tab open inside the current screen, when the screen has tabs and the person opened one. */
  currentSection?: string;
  /** Is the Aceva tab in front (default) or in the background? Only the browser's own report; never which other tab or app. */
  tab?: 'front' | 'away';
  /** When the Aceva tab went to the background (only with tab: away). */
  awaySince?: string;
  /** The website in front now, from the browser companion (host name only; `host: null` = another app or a browser page). Missing when the companion is not installed. */
  site?: { host: string | null; own?: boolean; since: string };
  /** The program in front now, from the Windows helper of the companion (its name only; `name: null` = the screen is locked or a system window). Missing without the helper. */
  app?: { name: string | null; title?: string; since: string };
  state: 'active' | 'idle';
  device: string;
  city: string;
  newDevice?: boolean;
}

export interface IdleSpanView {
  from: string;
  to: string;
}

export interface DailySummaryView {
  empId: string;
  /** The day in Pakistan time (YYYY-MM-DD). */
  date: string;
  firstLogin?: string;
  /** Missing while the person is still signed in. */
  lastLogout?: string;
  activeMinutes: number;
  idleMinutes: number;
  actions: number;
  /** 0 until Module 5 (tasks) is connected. */
  tasksTouched: number;
  /** Missing until Module 7 (attendance) is connected. */
  checkIn?: string;
  idleSpans?: IdleSpanView[];
}

export interface SecurityAlertView {
  id: string;
  rule: string;
  severity: AlertSeverityName;
  empId: string;
  at: string;
  details: string;
  status: 'open' | 'checked';
  checkedBy?: string;
  checkedAt?: string;
  note?: string;
  kind?: AlertKindName;
}

export interface AccountLockView {
  empId: string;
  at: string;
  /** The Emp-ID of whoever locked it, or "system" (5 wrong passwords). */
  by: string;
  reason: string;
}

/** Where the browser tab spent the day (from its own signals). Time on screens is approximate: counted from one screen to the next, minus time away. */
export interface BrowserDayView {
  /** Minutes the Aceva tab was in the background (another tab or window in front). */
  awayMinutes: number;
  /** How many times it left the front. */
  awayCount: number;
  longestAwayMinutes: number;
  /** Minutes in front per screen, most first. */
  screens: Array<{ screen: string; minutes: number }>;
  /** From the browser companion: minutes each website was in front (host name only), most first. `own` is the Aceva site. Missing without the companion. */
  sites?: Array<{ host: string; minutes: number; own?: boolean }>;
  /** From the companion: minutes another window or app, or a page that is not a website, was in front. */
  elsewhereMinutes?: number;
  /** From the Windows helper of the companion: minutes each program was in front (its name only), most first. Missing without the helper. */
  apps?: Array<{ app: string; minutes: number; /** The window titles seen for this program (cleaned), longest first, at most 5. */ titles?: Array<{ title: string; minutes: number }> }>;
}

export interface TimelineResponse {
  summary?: DailySummaryView;
  /** null when the caller may see the person's daily summary but not the full timeline. */
  events: ActivityEventView[] | null;
  /** The day's browser-tab picture (only with the full timeline, and only when the browser sent signals). */
  browser?: BrowserDayView;
}

export interface MyActivityResponse {
  /** Today so far, worked out live from every session, heartbeat and action (missing before the first login today). */
  today?: DailySummaryView;
  /** My own records of the last 14 days, newest first (at most 200). */
  events: ActivityEventView[];
  /** Screens opened in this session, newest first (at most 40). */
  liveScreens: Array<{ at: string; screen: string }>;
  /** This session's "still here" signals today, newest first (at most 120). Already counted in `today`. */
  heartbeats: Array<{ at: string; active: boolean }>;
}

/** POST /activity/heartbeat, /activity/screen and /activity/export answer this. `recorded` is false when the signal was ignored (no session, or too many at once). */
export interface SignalResponse {
  ok: true;
  recorded: boolean;
}
