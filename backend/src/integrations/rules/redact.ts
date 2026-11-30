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

const MAX_STRING = 300;
const MAX_ITEMS = 200;
const MAX_DEPTH = 6;

export function redactRaw(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return null;
  if (typeof value === 'string') return value.length > MAX_STRING ? '[long text removed]' : value;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => redactRaw(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => KEPT.has(key))
        .map(([key, v]) => [key, redactRaw(v, depth + 1)]),
    );
  }
  return value;
}
