/**
 * Module 4 · Employee activity tracking (plan §8)
 * Owner: Developer A (cycle 2). Spec §9.4.
 * API contract for the module. Tracking tables are append-only: no edit, no delete.
 */

export type ActivitySource = "aceva" | "apollo" | "millionverifier" | "mailbox" | "hubspot";

export type ActivityAction =
  | "login" | "logout" | "login_failed" | "screen_view"
  | "create" | "edit" | "delete" | "submit" | "assign" | "approve" | "reject" | "comment"
  | "upload" | "download" | "export" | "print"
  | "sensitive_view" | "blocked" | "security"
  | "email_sent" | "reply" | "bounce" | "call" | "email_check"
  | "browser";

export type LogoutHow = "clicked" | "timed_out" | "forced" | "password_changed";

export interface FieldDiff {
  field: string;
  from: string;
  to: string;
}

export interface ActivityEvent {
  id: string;
  empId: string;
  at: string;
  source: ActivitySource;
  action: ActivityAction;
  module: string;
  target?: string;
  description: string;
  changes?: FieldDiff[];
  ip?: string;
  city?: string;
  device?: string;
  /** For logout events. */
  how?: LogoutHow;
}

export interface OnlineSession {
  sessionId: string;
  empId: string;
  since: string;
  currentScreen: string;
  /** The tab open inside the current screen (for example "Alerts" on Activity), when there is one. */
  currentSection?: string;
  /** Is the Aceva tab in front (default) or in the background? Only the browser's own report: never which other tab or app. */
  tab?: "front" | "away";
  /** When the Aceva tab went to the background (with tab: away). */
  awaySince?: string;
  /** The website in front now, from the browser companion (host name only; host null: another app or a browser page). Missing without the companion. */
  site?: { host: string | null; own?: boolean; since: string };
  /** The program in front now, from the Windows helper (its name only; name null: the screen is locked or a system window). Missing without the helper. */
  app?: { name: string | null; title?: string; since: string };
  state: "active" | "idle";
  device: string;
  city: string;
  newDevice?: boolean;
}

export interface IdleSpan {
  from: string;
  to: string;
}

export interface DailySummary {
  empId: string;
  date: string;
  firstLogin?: string;
  lastLogout?: string;
  activeMinutes: number;
  idleMinutes: number;
  actions: number;
  tasksTouched: number;
  /** Attendance check-in (Module 7), shown next to the first login. */
  checkIn?: string;
  idleSpans?: IdleSpan[];
}

export type AlertSeverity = "low" | "medium" | "high";

export interface SecurityAlert {
  id: string;
  rule: string;
  severity: AlertSeverity;
  empId: string;
  at: string;
  details: string;
  status: "open" | "checked";
  checkedBy?: string;
  checkedAt?: string;
  note?: string;
  /** For "account locked" alerts: the account can be unlocked from the alert. */
  kind?: "account_locked" | "new_device" | "finance_attempts" | "large_export" | "outside_hours" | "salary_views";
}

export interface AccountLock {
  empId: string;
  at: string;
  by: string;
  reason: string;
}

export interface ActivityQuery {
  empId?: string;
  departmentId?: string;
  module?: string;
  action?: ActivityAction | "";
  source?: ActivitySource | "";
  from?: string;
  to?: string;
}

/** Where the browser tab spent one day (its own signals). Time on screens is approximate. */
export interface BrowserDay {
  awayMinutes: number;
  awayCount: number;
  longestAwayMinutes: number;
  screens: { screen: string; minutes: number }[];
  /** From the browser companion: minutes each website was in front (host name only). Missing without the companion. */
  sites?: { host: string; minutes: number; own?: boolean }[];
  /** From the companion: minutes another window or app, or a page that is not a website, was in front. */
  elsewhereMinutes?: number;
  /** From the Windows helper: minutes each program was in front (its name only). Missing without the helper. */
  apps?: { app: string; minutes: number; /** The window titles seen for this program (cleaned), longest first. */ titles?: { title: string; minutes: number }[] }[];
}

/** One person, one day: the summary, the events in order, and the browser-tab picture. */
export interface TimelineData {
  summary?: DailySummary;
  /** null when the viewer may see the day summary but not the full timeline. */
  events: ActivityEvent[] | null;
  browser?: BrowserDay;
}

/** The viewer's own activity page ("mine"). */
export interface MyActivity {
  today?: DailySummary;
  events: ActivityEvent[];
  liveScreens: { at: string; screen: string }[];
  heartbeats: { at: string; active: boolean }[];
}
