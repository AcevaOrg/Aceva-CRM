/**
 * Module 16 · Sales tool integrations: Apollo, MillionVerifier, outreach mailboxes, Salesforce (plan §21)
 * Owners: Developer A (hub, Apollo, security) and Developer C (MillionVerifier, mailboxes, health screen),
 * Phase 2, cycles 6 and 7. Spec §9.16.
 * The shapes the screens use. Live mode maps the server's views (packages/contracts/src/integrations.ts) onto them.
 */

/**
 * Option B: the first Apollo account is "apollo"; each added one (one per sales team) is "apollo-<label>", where the label
 * is 2 to 20 lower-case letters, digits and single hyphens. The server checks the name; screens use isApolloTool().
 */
export type ToolId = "apollo" | `apollo-${string}` | "millionverifier" | "mailboxes" | "hubspot" | "salesforce";
/** off: saved but not turned on. paused: turned on, then paused. */
export type ConnectionStatus = "not_connected" | "off" | "paused" | "working" | "failing";

export interface ToolConnection {
  tool: ToolId;
  status: ConnectionStatus;
  /** What the server calls it: "Apollo", "Apollo (Team Sara)", "MillionVerifier". */
  label?: string;
  /** Apollo accounts: the sales team the account belongs to. */
  displayName?: string;
  /** Only an added Apollo account can be removed as a whole (the first one and the other tools are disconnected instead). */
  removable?: boolean;
  /** Only the last 4 characters are ever sent to the browser (plan §21). Mailbox passwords show nothing. */
  keyLast4?: string;
  keySetAt?: string;
  /** Apollo: the master key is changed every 3 months. */
  keyRotationDueAt?: string;
  /** The last successful test of the saved login. Turning on needs one. */
  testedAt?: string;
  syncEveryMin: 15 | 30;
  lastSuccessAt?: string;
  failingSince?: string;
  lastError?: string;
  nextSyncAt?: string;
  itemsToday: number;
  callsUsed?: number;
  callsLimit?: number;
  callsWindow?: string;
  creditsLeft?: number;
  creditAlertAt?: number;
  creditsUsedPerDay?: number;
  creditsRunwayDays?: number;
  connectedBy?: string;
  connectedAt?: string;
}

export interface ToolUserLink {
  tool: ToolId;
  externalUserId: string;
  name: string;
  email: string;
  empId?: string;
  closedAt?: string;
  /** The tool no longer lists this user. */
  gone?: boolean;
  waitingItems?: number;
  /** HubSpot only: a salesperson whose email matches this owner, offered as a one-click link. */
  suggestedEmpId?: string;
}

export interface SyncRun {
  id: string;
  tool: ToolId;
  startedAt: string;
  finishedAt?: string;
  items: number;
  /** Of the new items: the same email already counted from the other tool, and items waiting for a user link. */
  duplicates?: number;
  unmatched?: number;
  result: "running" | "ok" | "retrying" | "failed";
  /** 1 = first try; retries after 1, 5 and 15 minutes (plan §21). */
  attempt: number;
  error?: string;
}

export interface MailboxStat {
  id: string;
  mailbox: string;
  domain: string;
  imapHost?: string;
  ownerEmpId?: string;
  sentToday: number;
  repliesToday: number;
  bouncesToday: number;
  sentWeek: number;
  bouncesWeek: number;
  paused: boolean;
  overLimit?: boolean;
  lastSuccessAt?: string;
  failingSince?: string;
  lastError?: string;
}

export interface DomainStat {
  domain: string;
  mailboxes: number;
  sentToday: number;
  bouncesToday: number;
  sentWeek: number;
  bouncesWeek: number;
  overLimit: boolean;
}

export interface MailboxOverview {
  mailboxes: MailboxStat[];
  domains: DomainStat[];
  bounceLimitPct: number;
}

export interface UnmatchedItem {
  id: string;
  tool: ToolId;
  externalUserId: string;
  userName: string;
  userEmail?: string;
  kind: "email_sent" | "reply" | "bounce" | "call" | "email_check" | "meeting";
  at: string;
  /** What kind of work is waiting. Nothing about the prospect. */
  summary: string;
}

export interface IntegrationAlert {
  id: string;
  tool: ToolId;
  kind?: string;
  severity: "warning" | "danger";
  title: string;
  detail: string;
}

export interface TestResult {
  ok: boolean;
  canRead: string[];
  /** HubSpot: what this key cannot read (the sync still runs without it). */
  cannotRead?: string[];
  error?: string;
}

export interface ToolOverview {
  connections: ToolConnection[];
  alerts: IntegrationAlert[];
  unmatchedUsers: number;
  unmatchedItems?: number;
}

export interface ToolDetail {
  connection: ToolConnection;
  users: ToolUserLink[];
  runs: SyncRun[];
}

/** status "off" and removing need "confirm again" on the server. */
export interface ConnectionPatch {
  syncEveryMin?: 15 | 30;
  status?: "on" | "paused" | "off";
  /** Apollo accounts only: the team name shown on its card. */
  displayName?: string;
}

/** Option B: a new Apollo account starts with no key and turned off (step-up on the server). */
export interface AddApolloAccountInput {
  label: string;
  displayName: string;
}

export interface AddMailboxInput {
  address: string;
  imapHost: string;
  password: string;
  ownerEmpId?: string;
}

/** What the real API (live-api.ts) and the demo data (api.ts) both provide. */
export interface IntegrationsApi {
  overview(): Promise<ToolOverview>;
  get(tool: ToolId): Promise<ToolDetail>;
  saveKey(tool: ToolId, key: string): Promise<{ keyLast4: string }>;
  removeConnection(tool: ToolId): Promise<void>;
  addApolloAccount(input: AddApolloAccountInput): Promise<ToolConnection>;
  test(tool: ToolId): Promise<TestResult>;
  linkUser(tool: ToolId, externalUserId: string, empId: string | null): Promise<void>;
  update(tool: ToolId, patch: ConnectionPatch): Promise<void>;
  syncNow(tool: ToolId): Promise<{ items: number; failed?: string }>;
  syncRuns(): Promise<SyncRun[]>;
  mailboxes(): Promise<MailboxOverview>;
  pauseMailbox(id: string, paused: boolean): Promise<void>;
  addMailbox(input: AddMailboxInput): Promise<void>;
  setMailboxOwner(id: string, empId: string | null): Promise<void>;
  changeMailboxPassword(id: string, password: string, imapHost?: string): Promise<void>;
  removeMailbox(id: string): Promise<void>;
  testMailbox(id: string): Promise<TestResult>;
  unmatched(): Promise<UnmatchedItem[]>;
}
