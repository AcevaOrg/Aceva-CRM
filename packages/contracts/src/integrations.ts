import { z } from 'zod';
import { empIdSchema } from './events';
import { normalizeEmail } from './sales';
import type { SalesEmailCheck, SalesPersonRef } from './sales';
import { daySchema, decisionReasonSchema } from './shared';

// ---------------------------------------------------------------------------
// Module 16: sales tool integrations (plan section 21, spec section 9.16).
// Apollo (read only), MillionVerifier (email checks), the outreach mailboxes (read-only IMAP, headers only) and HubSpot
// (read only: owners, calls, meetings, contacts and deals; plan docs/PLAN-HUBSPOT.md).
// A saved key or password is never sent back: only the last 4 characters of an API key, and nothing of a password.
// ---------------------------------------------------------------------------

/**
 * The connections that always exist (one row each). Salesforce is listed on the screen but is not connectable (plan:
 * Module 15 does its job). More Apollo accounts can be added next to the first one (see APOLLO_TOOL_RULE).
 */
export const INTEGRATION_TOOLS = ['apollo', 'millionverifier', 'mailboxes', 'hubspot'] as const;

/**
 * Apollo accounts (Option B, one per sales team). The first account keeps the name "apollo", so its key and history need
 * no change. Every other account is "apollo-" plus a label of 2 to 20 lowercase letters, digits and single hyphens that
 * starts and ends with a letter or digit, for example apollo-sara, apollo-team2 or apollo-sales-01.
 * The same rule is in the database (migration 20261216090000_m16_apollo_accounts) and is used by the API and the screens.
 */
export const APOLLO_TOOL = 'apollo';
export const APOLLO_TOOL_PREFIX = 'apollo-';
export const APOLLO_LABEL_MIN = 2;
export const APOLLO_LABEL_MAX = 20;
/** An extra account's label (the part after "apollo-"). */
export const APOLLO_LABEL_RULE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** At most this many Apollo accounts, the first one included. */
export const APOLLO_ACCOUNTS_MAX = 20;

export type ApolloTool = typeof APOLLO_TOOL | `${typeof APOLLO_TOOL_PREFIX}${string}`;
export type IntegrationTool = ApolloTool | 'millionverifier' | 'mailboxes' | 'hubspot';

/** True for a valid extra-account label (without the "apollo-" prefix). */
export function isApolloLabel(label: string): boolean {
  return label.length >= APOLLO_LABEL_MIN && label.length <= APOLLO_LABEL_MAX && APOLLO_LABEL_RULE.test(label);
}

/** "Is this an Apollo connection?": apollo, or apollo- plus a valid label. */
export function isApolloTool(tool: string): tool is ApolloTool {
  return tool === APOLLO_TOOL || (tool.startsWith(APOLLO_TOOL_PREFIX) && isApolloLabel(tool.slice(APOLLO_TOOL_PREFIX.length)));
}

/** Any connection name the system accepts. */
export function isIntegrationTool(tool: string): tool is IntegrationTool {
  return tool === 'millionverifier' || tool === 'mailboxes' || tool === 'hubspot' || isApolloTool(tool);
}

export const integrationToolSchema = z.custom<IntegrationTool>((v) => typeof v === 'string' && isIntegrationTool(v), 'Unknown integration');

/** Tools whose users are linked to an Emp-ID: every Apollo account, the mailboxes and HubSpot (its owners). */
export function isLinkedTool(tool: string): boolean {
  return tool === 'mailboxes' || tool === 'hubspot' || isApolloTool(tool);
}

/** The label typed for a new Apollo account. Upper case is not changed silently: the name must be typed as it is kept. */
export const apolloLabelSchema = z
  .string()
  .trim()
  .min(APOLLO_LABEL_MIN, `Use ${APOLLO_LABEL_MIN} to ${APOLLO_LABEL_MAX} characters`)
  .max(APOLLO_LABEL_MAX, `Use ${APOLLO_LABEL_MIN} to ${APOLLO_LABEL_MAX} characters`)
  .regex(APOLLO_LABEL_RULE, 'Use lowercase letters, digits and single hyphens, starting and ending with a letter or digit');

/** An Apollo account's team name ("Team Sara"): one line of plain text. */
export const apolloTeamNameSchema = z
  .string()
  .trim()
  .min(2, 'Enter a team name')
  .max(60, 'Use at most 60 characters')
  .regex(/^[^\r\n\0<>]+$/, 'A team name is one line of plain text');

/** POST /integrations/apollo-accounts (step-up): a new, empty Apollo account. It starts with no key and turned off. */
export const createApolloAccountSchema = z
  .object({
    label: apolloLabelSchema,
    /** Shown on the screens and in alerts, for example "Team Sara". */
    displayName: apolloTeamNameSchema,
  })
  .strict();
export type CreateApolloAccountRequest = z.infer<typeof createApolloAccountSchema>;

/**
 * not_connected: no key (or no mailbox) saved. off: saved, never turned on. paused: turned on, then paused.
 * working: on, the last sync was fine (or none has run yet). failing: on, the last sync failed.
 */
export const INTEGRATION_STATUSES = ['not_connected', 'off', 'paused', 'working', 'failing'] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export const INTEGRATION_SYNC_MINUTES = [15, 30] as const;
export type IntegrationSyncMinutes = (typeof INTEGRATION_SYNC_MINUTES)[number];
/** "If a tool does not answer or the key stops working, the job tries again after 1, 5 and 15 minutes." */
export const INTEGRATION_RETRY_MINUTES = [1, 5, 15] as const;
/** "The key is changed every 3 months." */
export const INTEGRATION_KEY_ROTATION_DAYS = 90;
/** "The tool's raw answers are kept for 30 days to help fix problems, then deleted." */
export const INTEGRATION_RAW_DAYS = 30;

/**
 * What one tool item records (plan: "email sent, reply, bounce, call or email check"). A meeting comes only from HubSpot:
 * it is shown in synced activity and is not counted toward any target.
 */
export const INTEGRATION_ITEM_KINDS = ['email_sent', 'reply', 'bounce', 'call', 'email_check', 'meeting'] as const;
export type IntegrationItemKind = (typeof INTEGRATION_ITEM_KINDS)[number];

export const INTEGRATION_RUN_RESULTS = ['running', 'ok', 'retrying', 'failed'] as const;
export type IntegrationRunResult = (typeof INTEGRATION_RUN_RESULTS)[number];
export const INTEGRATION_RUN_TRIGGERS = ['schedule', 'manual', 'retry'] as const;
export type IntegrationRunTrigger = (typeof INTEGRATION_RUN_TRIGGERS)[number];

export const INTEGRATION_ALERT_KINDS = ['sync_failed', 'failing', 'low_credits', 'bounce_rate', 'unlinked_user', 'key_rotation'] as const;
export type IntegrationAlertKind = (typeof INTEGRATION_ALERT_KINDS)[number];

// ------------------------------------------------------------------------------------------------------------ settings

/** Module settings (module "integrations": GET/PUT /settings/modules/integrations; the Director changes them). */
export const INTEGRATION_SETTINGS = 'integrations';
export const integrationSettingsSchema = z
  .object({
    /** "MillionVerifier credits fall below the set level, for example 1,000." */
    creditsAlertBelow: z.number().int().min(0).max(10_000_000),
    /** "A mailbox or domain bounces more than 3% of the day's emails." */
    bounceLimitPct: z.number().min(0.5).max(50),
    /** "A connection has been failing for more than 1 hour." */
    failingAlertMinutes: z.number().int().min(15).max(1440),
    /** "An email checked in the last 90 days is not checked again." */
    recheckDays: z.number().int().min(1).max(365),
  })
  .strict();
export type IntegrationSettings = z.infer<typeof integrationSettingsSchema>;
export const INTEGRATION_SETTINGS_DEFAULTS: IntegrationSettings = { creditsAlertBelow: 1000, bounceLimitPct: 3, failingAlertMinutes: 60, recheckDays: 90 };

// ------------------------------------------------------------------------------------------------------------ requests

/** An API key as pasted: no spaces or line breaks inside. */
const apiKeySchema = z
  .string()
  .trim()
  .min(10, "That doesn't look like a full key")
  .max(500)
  .regex(/^[\x21-\x7e]+$/, 'A key has no spaces or special characters');

/** POST /integrations/:tool/key (step-up). Apollo and MillionVerifier only; mailboxes have their own routes. */
export const saveIntegrationKeySchema = z.object({ apiKey: apiKeySchema }).strict();
export type SaveIntegrationKeyRequest = z.infer<typeof saveIntegrationKeySchema>;

/** PATCH /integrations/:tool. status 'off' needs step-up. displayName: Apollo accounts only. */
export const updateIntegrationSchema = z
  .object({
    syncEveryMin: z.union([z.literal(15), z.literal(30)]).optional(),
    status: z.enum(['on', 'paused', 'off']).optional(),
    displayName: apolloTeamNameSchema.optional(),
  })
  .strict()
  .refine((v) => v.syncEveryMin !== undefined || v.status !== undefined || v.displayName !== undefined, 'Change at least one thing');
export type UpdateIntegrationRequest = z.infer<typeof updateIntegrationSchema>;

/** PUT /integrations/:tool/users/:externalUserId. null closes the link (history stays). */
export const linkToolUserSchema = z.object({ empId: empIdSchema.nullable() }).strict();
export type LinkToolUserRequest = z.infer<typeof linkToolUserSchema>;

/**
 * A mail server name: a public host name with a dot (never an IP address, "localhost" or an internal name). The server
 * also refuses a name that resolves to a private address, and always connects with TLS on port 993.
 */
const mailHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Enter a mail server name, for example imap.hostinger.com')
  .refine((v) => !/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(v), 'That is not a public mail server');

/** A mailbox password: anything printable on one line. */
const mailPasswordSchema = z
  .string()
  .min(4, 'Enter the mailbox password')
  .max(200)
  .regex(/^[^\r\n\0]+$/, 'A password is one line');

const mailAddressSchema = z.string().trim().max(254).pipe(z.email('Enter the mailbox address')).transform(normalizeEmail);

/** POST /integrations/mailboxes (step-up). */
export const addMailboxSchema = z
  .object({ address: mailAddressSchema, imapHost: mailHostSchema, password: mailPasswordSchema, ownerEmpId: empIdSchema.optional() })
  .strict();
export type AddMailboxRequest = z.input<typeof addMailboxSchema>;
export type AddMailboxData = z.output<typeof addMailboxSchema>;

/** PUT /integrations/mailboxes/:id/password (step-up). */
export const changeMailboxPasswordSchema = z.object({ password: mailPasswordSchema, imapHost: mailHostSchema.optional() }).strict();
export type ChangeMailboxPasswordRequest = z.infer<typeof changeMailboxPasswordSchema>;

/** PATCH /integrations/mailboxes/:id: pause or resume it, or say who uses it (null: nobody). */
export const updateMailboxSchema = z
  .object({ paused: z.boolean().optional(), ownerEmpId: empIdSchema.nullable().optional() })
  .strict()
  .refine((v) => v.paused !== undefined || v.ownerEmpId !== undefined, 'Change at least one thing');
export type UpdateMailboxRequest = z.infer<typeof updateMailboxSchema>;

export const integrationRunsQuerySchema = z.object({ tool: integrationToolSchema.optional() });
export type IntegrationRunsQuery = z.infer<typeof integrationRunsQuerySchema>;

/** At most this many leads are checked in one request. */
export const VERIFY_LEADS_LIMIT = 100;

/**
 * POST /sales/leads/verify/preview and POST /sales/leads/verify. No leadIds: the caller's own unchecked leads that have
 * an email (the oldest first, up to the limit).
 */
export const verifyLeadsSchema = z.object({ leadIds: z.array(z.uuid()).min(1).max(VERIFY_LEADS_LIMIT).optional() }).strict();
export type VerifyLeadsRequest = z.infer<typeof verifyLeadsSchema>;

/** GET /sales/tool-activity: my synced activity of one Pakistan day (the sales manager may name someone in the team). */
export const toolActivityQuerySchema = z.object({ day: daySchema.optional(), empId: empIdSchema.optional() });
export type ToolActivityQuery = z.infer<typeof toolActivityQuerySchema>;

/** GET /sales/hubspot-deals: the caller's HubSpot deals, or (the sales manager) a team member's. */
export const hubspotDealsQuerySchema = z.object({ empId: empIdSchema.optional() });
export type HubspotDealsQuery = z.infer<typeof hubspotDealsQuerySchema>;

/**
 * A HubSpot deal as HubSpot last reported it. Shown only: it is not part of the Pipeline, is never counted toward a
 * target, and the amount is in HubSpot's currency, never converted.
 */
export interface HubspotDealView {
  id: string;
  name: string;
  pipeline: string | null;
  stage: string | null;
  /** The amount as HubSpot gives it (a decimal in text), with its currency code. */
  amount: string | null;
  currencyCode: string | null;
  closeDate: string | null;
  closed: boolean;
  won: boolean;
  updatedAt: string | null;
}

export interface HubspotDealsView {
  person: SalesPersonRef;
  deals: HubspotDealView[];
  /** More deals than the list shows (the first 500, open ones first). */
  truncated: boolean;
  /** When HubSpot was last read successfully (null: never, or HubSpot is not connected). */
  lastSuccessAt: string | null;
}

/** POST /sales/tool-activity/:id/flag: "this count is wrong". */
export const flagToolActivitySchema = z.object({ reason: decisionReasonSchema }).strict();
export type FlagToolActivityRequest = z.infer<typeof flagToolActivitySchema>;

export const toolActivityFlagsQuerySchema = z.object({ status: z.enum(['open', 'resolved', 'all']).default('open') });
export type ToolActivityFlagsQuery = z.infer<typeof toolActivityFlagsQuerySchema>;

/** POST /sales/tool-activity/flags/:id/resolve: keep the count, or leave the item out of it. */
export const resolveToolActivityFlagSchema = z.object({ resolution: z.enum(['kept', 'excluded']), note: decisionReasonSchema }).strict();
export type ResolveToolActivityFlagRequest = z.infer<typeof resolveToolActivityFlagSchema>;

// --------------------------------------------------------------------------------------------------------------- views

export interface IntegrationConnectionView {
  tool: IntegrationTool;
  /** The name on the screens and in alerts: "Apollo", "Apollo (Team Sara)", "MillionVerifier", "Outreach mailboxes". */
  label: string;
  /** An Apollo account's team name (null for the first account until one is given, and for the other tools). */
  displayName: string | null;
  /** An added Apollo account, which can be removed as a whole. The fixed connections only lose their key. */
  removable: boolean;
  status: IntegrationStatus;
  /** The last 4 characters of the API key; null when none is saved (and always null for mailboxes). */
  keyLast4: string | null;
  keySetAt: string | null;
  /** Apollo: the master key should be changed by this time (every 3 months). */
  keyRotationDueAt: string | null;
  /** The last successful "Test connection" of the saved key. Turning on needs one. */
  testedAt: string | null;
  syncEveryMin: IntegrationSyncMinutes;
  connectedAt: string | null;
  connectedBy: SalesPersonRef | null;
  lastSuccessAt: string | null;
  failingSince: string | null;
  /** A safe description of the last failure (never a key, address or tool answer). */
  lastError: string | null;
  nextSyncAt: string | null;
  /** Items received from the tool today (Pakistan time). */
  itemsToday: number;
  /** Apollo's rate limit as its last answer reported it (null: not reported). */
  callsUsed: number | null;
  callsLimit: number | null;
  /** MillionVerifier. */
  creditsLeft: number | null;
  creditsUsedPerDay: number | null;
  creditsRunwayDays: number | null;
  creditsAlertBelow: number | null;
}

export interface IntegrationAlertView {
  id: string;
  tool: IntegrationTool;
  kind: IntegrationAlertKind;
  severity: 'warning' | 'danger';
  title: string;
  detail: string;
  raisedAt: string;
}

/** GET /integrations */
export interface IntegrationOverviewView {
  connections: IntegrationConnectionView[];
  alerts: IntegrationAlertView[];
  /** Tool users not linked to an Emp-ID. */
  unmatchedUsers: number;
  /** Items waiting because their tool user is not linked. */
  unmatchedItems: number;
  settings: IntegrationSettings;
}

export interface ToolUserView {
  tool: IntegrationTool;
  externalUserId: string;
  name: string;
  email: string;
  linkedTo: SalesPersonRef | null;
  linkedAt: string | null;
  /** When the last link ended (the person left or was unlinked). */
  closedAt: string | null;
  /** The tool no longer lists this user. */
  gone: boolean;
  waitingItems: number;
  /**
   * HubSpot only: the active salesperson whose work email equals this owner's email, offered on the screen. Nothing is
   * linked until the CTO or the Director clicks. null for every other tool.
   */
  suggestedEmpId: string | null;
}

export interface IntegrationRunView {
  id: string;
  tool: IntegrationTool;
  trigger: IntegrationRunTrigger;
  startedAt: string;
  finishedAt: string | null;
  /** New items received. */
  items: number;
  /** Of those, the same email already counted from the other tool (never counted twice). */
  duplicates: number;
  /** Of those, items waiting for their user to be linked. */
  unmatched: number;
  result: IntegrationRunResult;
  /** 1 = the first try; the retries are 2, 3 and 4. */
  attempt: number;
  error: string | null;
}

/** GET /integrations/:tool */
export interface IntegrationToolDetailView {
  connection: IntegrationConnectionView;
  users: ToolUserView[];
  runs: IntegrationRunView[];
}

/** POST /integrations/:tool/test and POST /integrations/mailboxes/:id/test */
export interface IntegrationTestResultView {
  ok: boolean;
  canRead: string[];
  /** HubSpot: what this key cannot read, with the missing scope's name when HubSpot gave it. The sync still runs. */
  cannotRead?: string[];
  error: string | null;
}

export interface MailboxView {
  id: string;
  address: string;
  domain: string;
  imapHost: string;
  owner: SalesPersonRef | null;
  paused: boolean;
  lastSuccessAt: string | null;
  failingSince: string | null;
  lastError: string | null;
  sentToday: number;
  repliesToday: number;
  bouncesToday: number;
  sentWeek: number;
  bouncesWeek: number;
  /** null: nothing sent. */
  bounceRateTodayPct: number | null;
  bounceRateWeekPct: number | null;
  /** Today's bounce rate is over the limit: pause this mailbox before the domain's reputation is damaged. */
  overLimit: boolean;
}

export interface MailDomainView {
  domain: string;
  mailboxes: number;
  sentToday: number;
  bouncesToday: number;
  sentWeek: number;
  bouncesWeek: number;
  bounceRateTodayPct: number | null;
  bounceRateWeekPct: number | null;
  overLimit: boolean;
}

/** GET /integrations/mailboxes */
export interface MailboxesView {
  connection: IntegrationConnectionView;
  mailboxes: MailboxView[];
  domains: MailDomainView[];
  runs: IntegrationRunView[];
  bounceLimitPct: number;
}

/** GET /integrations/unmatched: items waiting for a link. Nothing about the prospect is shown here. */
export interface UnmatchedItemView {
  id: string;
  tool: IntegrationTool;
  externalUserId: string;
  userName: string;
  userEmail: string;
  kind: IntegrationItemKind;
  at: string;
}

/**
 * GET /sales/tool-status: so nobody reads old numbers as today's ("Apollo: last updated 2 hours ago"). Apollo is one
 * combined status over every Apollo account: connected when any is on, failing when any that is on is failing, and the
 * oldest last successful sync of the accounts that are on (the figures are only as fresh as the stalest account).
 */
export interface SalesToolStatusView {
  apollo: { connected: boolean; failing: boolean; lastSuccessAt: string | null };
  mailboxes: { connected: boolean; failing: boolean; lastSuccessAt: string | null };
  millionverifier: { connected: boolean; failing: boolean; creditsLeft: number | null };
  /** HubSpot, when its connection exists. */
  hubspot?: { connected: boolean; failing: boolean; lastSuccessAt: string | null };
}

export interface VerifyLeadsPreviewView {
  connected: boolean;
  /** The leads that would be sent to MillionVerifier (1 credit each). */
  toCheck: number;
  /** Checked within the last `recheckDays` days: the saved result is used, no credit. */
  skippedRecent: number;
  noEmail: number;
  /** Not the caller's to change, archived, or unknown. */
  notAllowed: number;
  creditsNeeded: number;
  creditsLeft: number | null;
  recheckDays: number;
}

export interface VerifyLeadsResultView {
  checked: number;
  skippedRecent: number;
  noEmail: number;
  notAllowed: number;
  /** MillionVerifier could not answer for these; they stay unchecked and cost nothing in Aceva. */
  failed: number;
  results: Record<Exclude<SalesEmailCheck, 'unchecked'>, number>;
  creditsUsed: number;
  creditsLeft: number | null;
  leads: Array<{ leadId: string; result: SalesEmailCheck; from: 'checked' | 'recent' }>;
  /** Why the run stopped early, if it did. */
  stopped: 'no_credits' | 'bad_key' | 'tool_unavailable' | null;
}

export interface ToolActivityItemView {
  id: string;
  tool: IntegrationTool;
  kind: IntegrationItemKind;
  at: string;
  /** The lead it was matched to, when the caller sees that lead. */
  lead: { id: string; fullName: string } | null;
  /** Left out of the counts after a flag was accepted. */
  excluded: boolean;
  flag: { id: string; status: 'open' | 'resolved'; resolution: 'kept' | 'excluded' | null } | null;
}

/** GET /sales/tool-activity */
export interface ToolActivityView {
  person: SalesPersonRef;
  day: string;
  counts: Record<IntegrationItemKind, number>;
  items: ToolActivityItemView[];
  status: SalesToolStatusView;
}

export interface ToolActivityFlagView {
  id: string;
  person: SalesPersonRef;
  item: { id: string; tool: IntegrationTool; kind: IntegrationItemKind; at: string };
  reason: string;
  flaggedAt: string;
  resolution: 'kept' | 'excluded' | null;
  note: string | null;
  resolvedBy: SalesPersonRef | null;
  resolvedAt: string | null;
  /** The caller may decide it (the sales manager, never on their own flag). */
  canResolve: boolean;
}
