import type { ToolAccount } from './apollo-rules';

/**
 * Module 16, HubSpot (plan docs/PLAN-HUBSPOT.md): HubSpot's answers turned into Aceva's facts. Pure: no database, no
 * network. Only ids, emails, names of owners, states and times are read; no call, meeting or deal text.
 */

type Json = Record<string, unknown>;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** A HubSpot id: digits in text (or a number). An oversized or odd one is skipped, so it cannot stop every later sync. */
const ref = (v: unknown): string | null => {
  const t = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : text(v);
  return t && t.length <= 40 && /^[0-9A-Za-z_-]+$/.test(t) ? t : null;
};
const email = (v: unknown): string | null => {
  const t = text(v)?.toLowerCase() ?? null;
  return t && t.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? t : null;
};

/**
 * One HubSpot owner as a tool user. The owner `id` is what records carry in `hubspot_owner_id` (not `userId`), so it is
 * the external id. An owner without an email is skipped (it cannot be told apart on the screen).
 */
export function hubspotOwner(o: Json): (ToolAccount & { archived: boolean }) | null {
  const id = ref(o.id);
  const address = email(o.email);
  if (!id || !address) return null;
  const name = [text(o.firstName), text(o.lastName)].filter(Boolean).join(' ');
  return { externalUserId: id, name: (name || address).slice(0, 200), email: address, archived: o.archived === true };
}

const props = (r: Json): Json => (r.properties && typeof r.properties === 'object' && !Array.isArray(r.properties) ? (r.properties as Json) : {});
/** HubSpot sends times as ISO text or as milliseconds in text. */
const time = (v: unknown): Date | null => {
  const t = text(v);
  if (!t) return null;
  const d = /^\d+$/.test(t) ? new Date(Number(t)) : new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
};
const yes = (v: unknown): boolean => v === true || (typeof v === 'string' && v.trim().toLowerCase() === 'true');

/** "Manually logged" activity created this long after its own time is kept but not counted (plan Q6). */
export const BACKDATED_AFTER_MS = 48 * 3_600_000;
/** Calls with a final outcome count (plan Q7). Ones still running are picked up by a later sync when they finish. */
export const COUNTED_CALL_STATUSES = new Set(['COMPLETED', 'BUSY', 'NO_ANSWER', 'FAILED']);

/** A HubSpot call or meeting as Aceva keeps it (the contact's email is added from the associations). */
export interface HubspotActivity {
  id: string;
  kind: 'call' | 'meeting';
  ownerId: string;
  occurredAt: Date;
  /** Logged in HubSpot more than 48 hours after it happened: recorded, not counted. */
  backdated: boolean;
}

const backdated = (at: Date, created: Date | null): boolean => created !== null && created.getTime() - at.getTime() > BACKDATED_AFTER_MS;

/** An outbound call with a final outcome and an owner; anything else is not a "call made". */
export function hubspotCall(r: Json): HubspotActivity | null {
  const p = props(r);
  const id = ref(r.id);
  const owner = ref(p.hubspot_owner_id);
  const at = time(p.hs_timestamp);
  if (!id || !owner || !at) return null;
  if (text(p.hs_call_direction)?.toUpperCase() !== 'OUTBOUND') return null;
  if (!COUNTED_CALL_STATUSES.has(text(p.hs_call_status)?.toUpperCase() ?? '')) return null;
  return { id, kind: 'call', ownerId: owner, occurredAt: at, backdated: backdated(at, time(p.hs_createdate)) };
}

/** A meeting with an owner, at its start time (or HubSpot's activity time). A cancelled one is not kept. */
export function hubspotMeeting(r: Json): HubspotActivity | null {
  const p = props(r);
  const id = ref(r.id);
  const owner = ref(p.hubspot_owner_id);
  const at = time(p.hs_meeting_start_time) ?? time(p.hs_timestamp);
  if (!id || !owner || !at) return null;
  if (text(p.hs_meeting_outcome)?.toUpperCase() === 'CANCELED') return null;
  return { id, kind: 'meeting', ownerId: owner, occurredAt: at, backdated: backdated(at, time(p.hs_createdate)) };
}

/** A new HubSpot contact that may become a lead (the same shape as Apollo's, plus HubSpot's email opt-out). */
export interface HubspotContact {
  id: string;
  ownerId: string;
  name: string;
  email: string;
  title: string | null;
  company: string | null;
  createdAt: Date;
  optedOut: boolean;
  /** Who added it, from the "added_by" contact property: for a team that shares one HubSpot login. */
  addedBy: string | null;
  /** The name of the file it was imported from, or null when it did not come from an import. */
  importFile: string | null;
}

export function hubspotContact(r: Json): HubspotContact | null {
  const p = props(r);
  const id = ref(r.id);
  const owner = ref(p.hubspot_owner_id);
  const address = email(p.email);
  const createdAt = time(p.createdate);
  if (!id || !owner || !address || !createdAt) return null;
  const name = [text(p.firstname), text(p.lastname)].filter(Boolean).join(' ');
  if (!name) return null;
  return { id, ownerId: owner, name: name.slice(0, 200), email: address, title: text(p.jobtitle)?.slice(0, 200) ?? null, company: text(p.company)?.slice(0, 200) ?? null, createdAt, optedOut: yes(p.hs_email_optout), addedBy: text(p.added_by), importFile: p.hs_object_source_label === 'IMPORT' ? text(p.hs_object_source_detail_1) : null };
}

/** The email address of a contact from a batch read (to match a call to a lead). */
export function hubspotContactEmail(r: Json): { id: string; email: string } | null {
  const id = ref(r.id);
  const address = email(props(r).email);
  return id && address ? { id, email: address } : null;
}

/** A HubSpot deal as the deals panel shows it. Labels come from the pipelines; nothing is converted. */
export interface HubspotDeal {
  id: string;
  ownerId: string | null;
  name: string;
  pipelineId: string | null;
  stageId: string | null;
  amount: string | null;
  currencyCode: string | null;
  closeDate: Date | null;
  closed: boolean;
  won: boolean;
  updatedAt: Date | null;
}

/**
 * A HubSpot amount as text with 2 decimals, rounded half up on the digits themselves (never through a float, which loses
 * cents past 15 digits). At most 16 digits before the point, also after rounding, so it always fits NUMERIC(18,2): an
 * odd value is left empty instead of failing the save and stopping every later sync.
 */
export function hubspotAmount(v: unknown): string | null {
  const m = /^(-?)(\d{1,16})(?:\.(\d+))?$/.exec(text(v) ?? '');
  if (!m) return null;
  const frac = (m[3] ?? '').padEnd(3, '0');
  const cents = BigInt(m[2]) * 100n + BigInt(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1n : 0n);
  const whole = (cents / 100n).toString();
  if (whole.length > 16) return null;
  const rest = (cents % 100n).toString().padStart(2, '0');
  return `${m[1] && cents > 0n ? '-' : ''}${whole}.${rest}`;
}

/** A deal date HubSpot could send that a database time column cannot hold (or that is plainly wrong) is left empty. */
const DEAL_TIME_MIN = Date.UTC(1970, 0, 1);
const DEAL_TIME_MAX = Date.UTC(2200, 0, 1);
const dealTime = (v: unknown): Date | null => {
  const d = time(v);
  return d && d.getTime() >= DEAL_TIME_MIN && d.getTime() < DEAL_TIME_MAX ? d : null;
};

export function hubspotDeal(r: Json): HubspotDeal | null {
  const p = props(r);
  const id = ref(r.id);
  if (!id) return null;
  const amount = hubspotAmount(p.amount);
  const currency = text(p.deal_currency_code)?.toUpperCase() ?? null;
  const closed = yes(p.hs_is_closed);
  return {
    id,
    ownerId: ref(p.hubspot_owner_id),
    name: (text(p.dealname) ?? 'Unnamed deal').slice(0, 200),
    pipelineId: ref(p.pipeline),
    stageId: text(p.dealstage)?.slice(0, 100) ?? null,
    amount,
    currencyCode: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
    closeDate: dealTime(p.closedate),
    closed,
    won: closed && yes(p.hs_is_closed_won),
    updatedAt: dealTime(p.hs_lastmodifieddate),
  };
}

/** Pipeline and stage labels from GET /crm/v3/pipelines/deals: pipeline id -> label, stage id -> label. */
export function hubspotPipelineLabels(pipelines: Json[]): { pipelines: Map<string, string>; stages: Map<string, string> } {
  const out = { pipelines: new Map<string, string>(), stages: new Map<string, string>() };
  for (const p of pipelines) {
    const id = text(p.id);
    if (!id) continue;
    out.pipelines.set(id, (text(p.label) ?? id).slice(0, 200));
    for (const s of Array.isArray(p.stages) ? p.stages : []) {
      const sid = text((s as Json)?.id);
      if (sid) out.stages.set(sid, (text((s as Json).label) ?? sid).slice(0, 200));
    }
  }
  return out;
}

/** A word in an import's file name, and the salesperson whose leads that file holds (the team shares one HubSpot login). */
const IMPORT_FILE_OWNERS: ReadonlyArray<[word: string, empId: string]> = [
  ['shahzaman', 'ACV-0011'],
  ['acevatech', 'ACV-0011'],
  ['shahzad', 'ACV-0009'],
];

/** The Emp-ID an import file name stands for, or null: no word, or words of two different people. */
export function importFileOwner(fileName: string | null | undefined): string | null {
  const name = (fileName ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const owners = new Set(IMPORT_FILE_OWNERS.filter(([word]) => name.includes(word)).map(([, empId]) => empId));
  return owners.size === 1 ? [...owners][0]! : null;
}
