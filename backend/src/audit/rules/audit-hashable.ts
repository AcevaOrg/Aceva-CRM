/**
 * What the chain hashes for a row exactly as the database holds it (Module 12). Pure: no Nest, no Prisma, no database.
 *
 * The frozen canonical text (`audit-chain.ts`) is made from JavaScript values. PostgreSQL can hold values those cannot carry:
 *   - a time that is infinite or outside what a JavaScript date can say;
 *   - a number in `details` with more digits than a JavaScript number keeps (`12345678901234567890`), too large for one (`1e400`) or
 *     so small that it reads as zero (`1e-400`);
 *   - `details` nested so deeply that walking it overflows the stack;
 *   - the JSON value `null`, which would otherwise read the same as no details at all.
 * Left alone, such a value would make the hashing THROW (the check stops without a verdict and the last "ok" stays on the screen; the
 * chaining stops for every later row), or two different stored values would hash the same (a change nobody sees). Whoever can write
 * to the database could use either. So such a row is hashed in its RAW FORM instead: the stored TEXT of the details and of the time,
 * exactly as PostgreSQL writes them, inside the same canonical text. Then every change still changes the hash and nothing throws.
 *
 * Two rules keep this safe:
 *   - which form a row gets is decided from the stored text ALONE (never from catching an error, never from how much stack is left),
 *     so the chaining and every later check choose the same one;
 *   - the raw form marks the action with a NUL character. PostgreSQL text cannot hold a NUL, so no stored row can ever produce the
 *     canonical text of a raw-form row by itself, and no ordinary row can be rewritten to look like one.
 * Ordinary rows (everything the application writes) get exactly the canonical text of `audit-chain.ts`.
 */
import type { AuditRowFields } from './audit-chain';

/** A row as it is read from the database: the time and the details as text. */
export interface StoredAuditRow {
  id: string;
  /** Seconds since 1970 as PostgreSQL writes them (`1796000000.123000`, `Infinity`, `-Infinity`). It does not depend on any time zone or date style. */
  occurredEpoch: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: 'success' | 'denied';
  reason: string | null;
  /** The jsonb value as PostgreSQL writes it, or null when the column is empty. */
  detailsText: string | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

/** Details nested more deeply than this are hashed from their text (the application writes a few levels). */
export const HASH_MAX_DEPTH = 100;
/** A decimal number with at most this many significant digits survives a trip through a JavaScript number unchanged. */
export const HASH_MAX_DIGITS = 15;

/** Added to the action of a raw-form row. No stored text can contain the NUL it starts with. */
export const RAW_FORM_MARK = `${String.fromCharCode(0)}raw`;

/** A JSON string (skipped as one token, so brackets and digits inside it count for nothing), a bracket, or a number. */
const TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*"|[[\]{}]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** True when this number would not come back from a JavaScript number as the value it is. */
function inexactNumber(token: string): boolean {
  const value = Number(token);
  if (!Number.isFinite(value)) return true;
  const digits = token
    .replace(/[eE].*$/, '')
    .replace(/[-.]/g, '')
    .replace(/^0+/, '')
    .replace(/0+$/, '');
  if (digits.length > HASH_MAX_DIGITS) return true;
  return value === 0 && digits.length > 0; // too small to be told apart from zero
}

/** How deep the brackets of a JSON text go, and whether a number in it cannot be carried exactly. */
export function inspectJsonText(json: string): { depth: number; inexact: boolean } {
  let depth = 0;
  let deepest = 0;
  let inexact = false;
  for (const match of json.matchAll(TOKENS)) {
    const token = match[0];
    const first = token[0];
    if (first === '"') continue;
    if (first === '[' || first === '{') {
      depth += 1;
      if (depth > deepest) deepest = depth;
    } else if (first === ']' || first === '}') depth -= 1;
    else if (!inexact && inexactNumber(token)) inexact = true;
  }
  return { depth: deepest, inexact };
}

/** The instant of the stored seconds, to the millisecond (the column keeps milliseconds), or null when no JavaScript date can say it. */
export function instantOfEpoch(epoch: string): Date | null {
  const at = new Date(Math.round(Number(epoch) * 1000));
  return Number.isNaN(at.getTime()) ? null : at;
}

/** True when the details can be hashed from their parsed value without losing anything. */
function exactDetails(text: string | null): boolean {
  if (text === null) return true;
  if (text === 'null') return false;
  const { depth, inexact } = inspectJsonText(text);
  return depth <= HASH_MAX_DEPTH && !inexact;
}

/** The fields the hash covers: the ordinary ones, or the raw form for a row the ordinary ones cannot carry exactly. */
export function hashableFields(row: StoredAuditRow): AuditRowFields {
  const at = instantOfEpoch(row.occurredEpoch);
  const common = {
    id: row.id,
    actorId: row.actorId,
    targetType: row.targetType,
    targetId: row.targetId,
    outcome: row.outcome,
    reason: row.reason,
    ip: row.ip,
    userAgent: row.userAgent,
    requestId: row.requestId,
  };
  if (at !== null && exactDetails(row.detailsText)) {
    return { ...common, occurredAt: at, action: row.action, details: row.detailsText === null ? null : (JSON.parse(row.detailsText) as unknown) };
  }
  return { ...common, occurredAt: new Date(0), action: `${row.action}${RAW_FORM_MARK}`, details: { epoch: row.occurredEpoch, text: row.detailsText } };
}

/** The details as the screen may read them: parsed, or a short note when they are nested too deeply to walk. */
export function displayDetails(text: string | null): unknown {
  if (text === null) return null;
  if (inspectJsonText(text).depth > HASH_MAX_DEPTH) return { note: 'The details are nested too deeply to show' };
  return JSON.parse(text) as unknown;
}
