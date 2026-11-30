/**
 * Module 16: Apollo's answers as standard items. Only the fields listed here are read; subjects and bodies are ignored.
 * Endpoints (docs.apollo.io): users/search, emailer_messages/search (filtered by delivered, bounced and unsubscribed),
 * phone_calls/search and contacts/search. Pure: no database, no network.
 */

export interface ToolItem {
  /** The tool's own id for this fact, unique per tool, so a sync that runs twice never counts it twice. */
  externalId: string;
  kind: 'email_sent' | 'reply' | 'bounce' | 'call';
  occurredAt: Date;
  externalUserId: string;
  contactEmail: string | null;
  mailboxAddress: string | null;
  /** Keep it only when the other side is one of Aceva's leads. */
  onlyIfLead?: boolean;
}

export interface ToolAccount {
  externalUserId: string;
  name: string;
  email: string;
}

export interface ApolloContact {
  id: string;
  ownerId: string;
  name: string;
  email: string;
  title: string | null;
  company: string | null;
  createdAt: Date;
}

type Json = Record<string, unknown>;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** One of Apollo's ids. Real ones are short: an oversized one is skipped, so it cannot stop every later sync. */
const ref = (v: unknown): string | null => {
  const t = text(v);
  return t && t.length <= 100 ? t : null;
};
const email = (v: unknown): string | null => {
  const t = text(v)?.toLowerCase() ?? null;
  return t && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? t : null;
};
const time = (v: unknown): Date | null => {
  const t = text(v);
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
};
export const asObjects = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === 'object' && !Array.isArray(x)) : []);

export function apolloUser(u: Json): (ToolAccount & { deleted: boolean }) | null {
  const id = ref(u.id);
  const address = email(u.email);
  if (!id || !address) return null;
  const name = text(u.name) ?? [text(u.first_name), text(u.last_name)].filter(Boolean).join(' ');
  return { externalUserId: id, name: (name || address).slice(0, 200), email: address, deleted: u.deleted === true };
}

/** Replies Apollo classifies as automatic are not answers from the lead. */
const NOT_A_REPLY = new Set(['out_of_office']);

export interface ApolloMessageFlags {
  bounced: boolean;
  unsubscribed: boolean;
}

export interface ApolloMessageFacts {
  items: ToolItem[];
  /** An address that unsubscribed: it goes on the do-not-contact list. */
  unsubscribedEmail: string | null;
}

/**
 * One Apollo email as items: the send (at its completion time), a bounce (counted on the day of the send, whose rate it
 * belongs to) and a reply. Apollo gives no time for a reply, so `seenAt` (when Aceva first saw it) is used; the item's id
 * keeps it from being counted again.
 */
export function apolloMessage(m: Json, flags: ApolloMessageFlags, seenAt: Date): ApolloMessageFacts {
  const none: ApolloMessageFacts = { items: [], unsubscribedEmail: null };
  const id = ref(m.id);
  const user = ref(m.user_id);
  const sentAt = time(m.completed_at);
  if (!id || !user || !sentAt) return none; // scheduled, drafted or not sent yet
  const contact = email(m.to_email);
  const from = email(m.from_email) ?? email((m.send_from as Json | undefined)?.email);
  const base = { externalUserId: user, contactEmail: contact, mailboxAddress: from };
  const items: ToolItem[] = [{ ...base, externalId: `msg:${id}:sent`, kind: 'email_sent', occurredAt: sentAt }];
  if (flags.bounced || m.bounce === true) items.push({ ...base, externalId: `msg:${id}:bounce`, kind: 'bounce', occurredAt: sentAt });
  const replyClass = text(m.reply_class);
  const replied = m.replied === true || replyClass !== null;
  if (replied && !(replyClass && NOT_A_REPLY.has(replyClass))) {
    items.push({ ...base, externalId: `msg:${id}:reply`, kind: 'reply', occurredAt: seenAt.getTime() > sentAt.getTime() ? seenAt : sentAt });
  }
  const unsubscribed = flags.unsubscribed || replyClass === 'unsubscribe';
  return { items, unsubscribedEmail: unsubscribed ? contact : null };
}

export function apolloCall(c: Json): ToolItem | null {
  const id = ref(c.id);
  const user = ref(c.user_id);
  const at = time(c.start_time);
  if (!id || !user || !at) return null;
  return { externalId: `call:${id}`, kind: 'call', occurredAt: at, externalUserId: user, contactEmail: email((c.contact as Json | undefined)?.email), mailboxAddress: null };
}

export function apolloContact(c: Json): ApolloContact | null {
  const id = ref(c.id);
  const owner = ref(c.owner_id);
  const address = email(c.email);
  const createdAt = time(c.created_at);
  if (!id || !owner || !address || !createdAt) return null;
  const name = text(c.name) ?? [text(c.first_name), text(c.last_name)].filter(Boolean).join(' ');
  if (!name) return null;
  return { id, ownerId: owner, name, email: address, title: text(c.title), company: text(c.organization_name), createdAt };
}
