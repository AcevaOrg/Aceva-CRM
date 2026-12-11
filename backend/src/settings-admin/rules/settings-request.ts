/**
 * The request side of `PATCH /settings/:section` (Module 12, design 5.5; RECONCILIATION B4): what the service does to the body BEFORE
 * the planner (`settings-patch.ts`) sees it. Pure: no Nest, no Prisma, no database.
 *
 * The version of a stored section is the `updated_at` of its `system_settings` row (RECONCILIATION B4: no new column, so no change to
 * an M4 table). On the wire it is the ISO text of that time (`2026-11-25T09:30:12.480Z`); `null` means "no row yet, I read the
 * defaults". The planner compares NUMBERS (`settings-concurrency.ts` says to pass epoch milliseconds in that case), so this file turns
 * the text into milliseconds going in and back into text coming out. A row has millisecond precision (`timestamptz(3)`), and the
 * service never gives two writes the same instant (see `nextStamp`), so two different saves can never have the same version.
 *
 * Also here, two guards the pure schemas do not have:
 *   - the reason is one line (no line breaks or other control characters: it is copied into audit rows and exports);
 *   - no text value contains `<` or `>`, or a control, zero-width or text-direction character (the company details are printed on
 *     invoices and payslips: markup and hidden characters are never stored; the contract's company schema says the same).
 * Both answer `400 validation_failed` with the field, like every other bad value.
 */
import { settingsPatchBodySchema, type SettingsIssue } from './settings-schemas';

/** The version text of a stored row: the ISO time of `updated_at`. `0` (no row) has no text. */
export function versionToIso(ms: number): string | null {
  if (!Number.isSafeInteger(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type VersionInput = { ok: true; ms: number } | { ok: false };

/**
 * The version the person read, as the number the planner compares. Accepts `null` and `0` (nothing stored yet) and the exact ISO text
 * with milliseconds and `Z` that `GET` returned. Anything else (a number that is not 0, a date in another format, a text that only looks
 * like a date) is refused, so a sloppy value can never accidentally equal the stored one.
 */
export function parseVersionInput(input: unknown): VersionInput {
  if (input === null || input === 0) return { ok: true, ms: 0 };
  if (typeof input !== 'string' || !ISO_MS.test(input)) return { ok: false };
  const ms = Date.parse(input);
  if (!Number.isSafeInteger(ms) || new Date(ms).toISOString() !== input) return { ok: false };
  return { ok: true, ms };
}

/**
 * The instant to store for a change: the current time, but never at or before the previous stamp of the row. Two saves in the same
 * millisecond would otherwise leave the version unchanged, and a person holding the old version could overwrite the newer values.
 */
export function nextStamp(nowMs: number, previousMs: number): number {
  return Math.max(nowMs, previousMs + 1);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Control characters, line and paragraph separators, zero-width marks and the characters that flip the writing direction. */
export function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
    if (c >= 0x200b && c <= 0x200f) return true;
    if (c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff) return true;
  }
  return false;
}

const MAX_SCAN_DEPTH = 6;

/**
 * The text values that hold `<` or `>`, or a hidden character, with what to tell the person (at most 6 levels deep; deeper than that
 * is refused by the schemas anyway).
 */
function badTextPaths(value: unknown, path: string, depth: number, out: Array<{ path: string; message: string }>): void {
  if (typeof value === 'string') {
    if (value.includes('<') || value.includes('>')) out.push({ path, message: 'Remove < and > from the text' });
    else if (hasControlCharacter(value)) out.push({ path, message: 'Remove line breaks and other control characters' });
    return;
  }
  if (depth >= MAX_SCAN_DEPTH || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => badTextPaths(item, `${path}.${index}`, depth + 1, out));
    return;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) badTextPaths(item, `${path}.${key}`, depth + 1, out);
}

export type NormalizedBody = { ok: true; body: unknown } | { ok: false; issues: SettingsIssue[] };

/**
 * Turns the request body into what `planSettingsPatch` expects (`{ reason, version: number, value }`) or says what is wrong, ALL of
 * it in one answer: the shape of the body (the planner's own schema: no unknown key, a reason of 5 to 500 characters, a non-empty
 * `value` of at most 8 KB), the version text, the one-line reason and the markup rule. The service calls it before it asks a
 * person to confirm again, so a body that is plainly wrong is a 400 even when the confirmation is stale. The input is not changed.
 */
export function normalizePatchBody(raw: unknown): NormalizedBody {
  const issues: SettingsIssue[] = [];
  const body: Record<string, unknown> = isPlainObject(raw) ? { ...raw } : {};

  if (isPlainObject(raw)) {
    if (Object.prototype.hasOwnProperty.call(raw, 'version')) {
      const version = parseVersionInput(raw.version);
      if (version.ok) body.version = version.ms;
      else issues.push({ path: 'version', code: 'invalid', message: 'Send the version exactly as you received it (the date and time of the last change), or null when nothing was saved yet' });
    }

    if (typeof raw.reason === 'string' && hasControlCharacter(raw.reason)) {
      issues.push({ path: 'reason', code: 'invalid', message: 'Remove line breaks and other control characters' });
    }

    if (isPlainObject(raw.value)) {
      // `__proto__` from JSON is an own key that a schema would drop without a word: name it instead
      if (Object.prototype.hasOwnProperty.call(raw.value, '__proto__')) issues.push({ path: 'value.__proto__', code: 'unknown_key', message: 'This setting does not exist' });
      const found: Array<{ path: string; message: string }> = [];
      for (const [key, item] of Object.entries(raw.value)) badTextPaths(item, key, 0, found);
      for (const bad of found) issues.push({ path: `value.${bad.path}`, code: 'invalid', message: bad.message });
    }
    if (Object.prototype.hasOwnProperty.call(raw, '__proto__')) issues.push({ path: '__proto__', code: 'unknown_key', message: 'This property does not exist' });
  }

  if (issues.length > 0) return { ok: false, issues };

  const shape = settingsPatchBodySchema.safeParse(isPlainObject(raw) ? body : raw);
  if (!shape.success) {
    return {
      ok: false,
      issues: shape.error.issues.flatMap((i): SettingsIssue[] => {
        if (i.code === 'unrecognized_keys') return i.keys.map((k) => ({ path: k, code: 'unknown_key' as const, message: 'This property does not exist' }));
        return [{ path: i.path.map(String).join('.'), code: 'invalid' as const, message: i.message }];
      }),
    };
  }
  return { ok: true, body: isPlainObject(raw) ? body : raw };
}
