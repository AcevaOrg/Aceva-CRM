/**
 * The before and after of a settings change, as it is written into the audit row (Module 12, design 5.5: `details { before, after, version }`).
 * Pure: no Nest, no Prisma, no database.
 *
 *   diffSettings({ largeExportRows: 500, newCity: true }, { largeExportRows: 800, newCity: true })
 *     { before: { largeExportRows: 500 }, after: { largeExportRows: 800 }, changed: ['largeExportRows'], hidden: [] }
 *
 * Only the fields that changed are listed (so the audit screen, which diffs `before` and `after`, shows exactly those). Two values are
 * the same when their canonical JSON is the same (key order inside an object does not matter, an array's order does, `1` and `"1"` differ).
 * A field present on one side only counts as changed.
 *
 * No secrets: a field whose NAME is a secret or an identifier (`audit-redact.ts`: password, token, API key, bank account number, CNIC, ...)
 * is never copied; its name is listed in `hidden` so the row still says that it changed. Text values are scrubbed of CNICs, IBANs and
 * tokens and cut at 500 characters. The salary and finance fields stay (the audit screen hides them from people without the right when
 * it shows the row).
 */
import { canonicalDetails } from '../../audit/rules/audit-chain';
import { keyClass, redactText } from '../../audit/rules/audit-redact';

export type SettingsValues = Record<string, unknown>;

export interface SettingsDiff {
  /** The changed fields, with their old values (a field that did not exist is left out). */
  before: SettingsValues;
  /** The changed fields, with their new values (a field that was removed is left out). */
  after: SettingsValues;
  /** The names of the changed fields, sorted. */
  changed: string[];
  /** The names of changed fields whose values were not copied because the name is a secret or an identifier. */
  hidden: string[];
}

const MAX_TEXT = 500;

function same(a: unknown, b: unknown): boolean {
  return canonicalDetails(a) === canonicalDetails(b);
}

/** A value as it may be stored in the audit row: text scrubbed and cut, objects and arrays walked. */
function safeValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const scrubbed = redactText(value) ?? '';
    return scrubbed.length > MAX_TEXT ? `${scrubbed.slice(0, MAX_TEXT - 1)}…` : scrubbed;
  }
  if (Array.isArray(value)) return value.map(safeValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const klass = keyClass(key);
      if (klass === 'secret' || klass === 'identifier') continue;
      out[key] = safeValue(item);
    }
    return out;
  }
  return value;
}

/** The changed fields between two sets of values (see the header). */
export function diffSettings(before: SettingsValues, after: SettingsValues): SettingsDiff {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const out: SettingsDiff = { before: {}, after: {}, changed: [], hidden: [] };
  for (const key of keys) {
    const inBefore = Object.prototype.hasOwnProperty.call(before, key) && before[key] !== undefined;
    const inAfter = Object.prototype.hasOwnProperty.call(after, key) && after[key] !== undefined;
    if (inBefore && inAfter && same(before[key], after[key])) continue;
    if (!inBefore && !inAfter) continue;
    out.changed.push(key);
    const klass = keyClass(key);
    if (klass === 'secret' || klass === 'identifier') {
      out.hidden.push(key);
      continue;
    }
    if (inBefore) out.before[key] = safeValue(before[key]);
    if (inAfter) out.after[key] = safeValue(after[key]);
  }
  return out;
}

/** True when anything changed (a patch that changes nothing is refused with `nothing_changed` and writes no audit row). */
export function hasChanges(diff: SettingsDiff): boolean {
  return diff.changed.length > 0;
}

/** The `details` of the audit row of a settings change: `{ before, after, version }` plus the names of any hidden fields. */
export function settingsAuditDetails(diff: SettingsDiff, version: number): { before: SettingsValues; after: SettingsValues; version: number; hiddenFields?: string[] } {
  const details: { before: SettingsValues; after: SettingsValues; version: number; hiddenFields?: string[] } = { before: diff.before, after: diff.after, version };
  if (diff.hidden.length > 0) details.hiddenFields = diff.hidden;
  return details;
}
