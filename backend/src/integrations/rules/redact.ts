/**
 * Module 16: a tool's raw answer is kept 30 days to help fix problems, but "email text, call recordings and private
 * messages are never read or stored". Only the fields listed here are kept, BEFORE the answer is saved: a field nobody
 * listed (a new one, a free-text one, a phone number) is dropped. Pure: no database, no network.
 */

const KEPT = new Set([
  // the lists
  'users', 'emailer_messages', 'phone_calls', 'contacts', 'contact', 'pagination',
  // ids, states and times
  'id', 'user_id', 'owner_id', 'contact_id', 'emailer_campaign_id', 'status', 'completed_at', 'due_at', 'created_at',
  'start_time', 'end_time', 'duration', 'replied', 'reply_class', 'bounce', 'spam_blocked', 'deleted',
  // addresses, to see why an item matched a lead or did not (deleted with everything else after 30 days)
  'email', 'to_email', 'from_email',
  // paging, the health check and the credits
  'page', 'per_page', 'total_pages', 'total_entries', 'num_fetch_result', 'healthy', 'is_logged_in', 'credits',
]);

/**
 * HubSpot's answers have their own shape, so they get their own list (Apollo's list above stays as it was). Ids, owner
 * ids, states, times and paging only: no names, no deal names or amounts, no call or meeting text, no recording link.
 * Email addresses are kept (an owner's, and a contact's with its opt-out flag), like Apollo's, and deleted with
 * everything else after 30 days.
 */
export const HUBSPOT_KEPT: ReadonlySet<string> = new Set([
  // the lists and paging
  'results', 'paging', 'next', 'after', 'total', 'from', 'to', 'toObjectId',
  // ids, states and times
  'id', 'userId', 'archived', 'createdAt', 'updatedAt', 'email', 'properties',
  'hs_object_id', 'hubspot_owner_id', 'hs_timestamp', 'hs_createdate', 'createdate', 'hs_lastmodifieddate',
  'hs_call_direction', 'hs_call_status', 'hs_call_duration', 'hs_meeting_outcome', 'hs_meeting_start_time',
  'hs_email_optout', 'dealstage', 'pipeline', 'closedate', 'hs_is_closed', 'hs_is_closed_won', 'deal_currency_code',
  // pipelines: stage ids only (a label is the company's own wording, not a person's)
  'stages', 'label', 'displayOrder',
]);

const MAX_STRING = 300;
const MAX_ITEMS = 200;
const MAX_DEPTH = 6;

export function redactRaw(value: unknown, depth = 0, kept: ReadonlySet<string> = KEPT): unknown {
  if (depth > MAX_DEPTH) return null;
  if (typeof value === 'string') return value.length > MAX_STRING ? '[long text removed]' : value;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => redactRaw(v, depth + 1, kept));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => kept.has(key))
        .map(([key, v]) => [key, redactRaw(v, depth + 1, kept)]),
    );
  }
  return value;
}
