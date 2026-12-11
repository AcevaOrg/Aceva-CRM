import { describe, expect, it } from 'vitest';
import { auditRowHash, canonicalAuditText, type AuditRowFields } from './audit-chain';
import { displayDetails, hashableFields, HASH_MAX_DEPTH, HASH_MAX_DIGITS, inspectJsonText, instantOfEpoch, RAW_FORM_MARK, type StoredAuditRow } from './audit-hashable';

const NUL = String.fromCharCode(0);
const AT = '2026-11-20T10:00:00.123Z';
const epochOf = (iso: string) => (Date.parse(iso) / 1000).toFixed(6);

function stored(over: Partial<StoredAuditRow> = {}): StoredAuditRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    occurredEpoch: epochOf(AT),
    actorId: null,
    action: 'finance.entry.approved',
    targetType: 'journal_entry',
    targetId: 'JE-2026-0001',
    outcome: 'success',
    reason: 'Looks right',
    detailsText: '{"after": {"status": "posted"}, "before": {"status": "pending"}}',
    ip: '192.0.2.5',
    userAgent: null,
    requestId: 'req-1',
    ...over,
  };
}

const isRaw = (fields: AuditRowFields) => fields.action.endsWith(RAW_FORM_MARK);
const hashOf = (over: Partial<StoredAuditRow> = {}) => auditRowHash(hashableFields(stored(over)));

/** Text of arrays nested `depth` deep. */
const nested = (depth: number) => '['.repeat(depth) + ']'.repeat(depth);

describe('an ordinary row', () => {
  it('is hashed exactly as the frozen canonical text says: the parsed details and the real time', () => {
    const fields = hashableFields(stored());
    expect(isRaw(fields)).toBe(false);
    expect(canonicalAuditText(fields)).toBe(
      canonicalAuditText({
        id: stored().id,
        occurredAt: AT,
        actorId: null,
        action: 'finance.entry.approved',
        targetType: 'journal_entry',
        targetId: 'JE-2026-0001',
        outcome: 'success',
        reason: 'Looks right',
        details: { before: { status: 'pending' }, after: { status: 'posted' } },
        ip: '192.0.2.5',
        userAgent: null,
        requestId: 'req-1',
      }),
    );
  });

  it('keeps the milliseconds for every millisecond of a second (no rounding drift from the seconds text)', () => {
    for (let ms = 0; ms < 1000; ms++) {
      const iso = new Date(Date.UTC(2026, 10, 20, 10, 0, 0, ms)).toISOString();
      expect(instantOfEpoch(epochOf(iso))!.toISOString()).toBe(iso);
    }
  });

  it('with no details, small numbers, decimals and numbers inside texts stays ordinary', () => {
    for (const detailsText of [
      null,
      '{}',
      '[]',
      '{"amount": 1500}',
      '{"amount": -0.25}',
      '{"rows": 20000, "rate": 281.456789}',
      '{"big": 123456789012345}', // exactly HASH_MAX_DIGITS digits
      '{"round": 1000000000000000000}', // large but one significant digit
      '{"scale": 1.50000000000000000000}', // trailing zeros are not digits that matter
      '{"small": 0.000000000000000001}',
      '{"account": "12345678901234567890 and 1e400"}', // inside a text: only text
      '{"12345678901234567890": "a key is text too", "quote": "\\" [[[ 99999999999999999999 "}',
      '"just a text"',
      'true',
      '0',
    ]) {
      expect(isRaw(hashableFields(stored({ detailsText }))), String(detailsText)).toBe(false);
    }
  });

  it('a date before our era or after the year 9999 that JavaScript can say stays ordinary, and differs from our-era dates with the same digits', () => {
    const ad = Date.UTC(2026, 10, 20, 10, 0, 0, 123);
    const bc = new Date(ad);
    bc.setUTCFullYear(-2025); // the year 2026 BC
    const bcFields = hashableFields(stored({ occurredEpoch: (bc.getTime() / 1000).toFixed(6) }));
    const farFields = hashableFields(stored({ occurredEpoch: (Date.UTC(12000, 0, 1) / 1000).toFixed(6) }));
    expect(isRaw(bcFields)).toBe(false);
    expect(isRaw(farFields)).toBe(false);
    expect(() => canonicalAuditText(bcFields)).not.toThrow();
    expect(auditRowHash(bcFields)).not.toBe(hashOf());
    expect(auditRowHash(farFields)).not.toBe(hashOf());
  });
});

describe('a row the ordinary form cannot carry exactly is hashed from its stored text', () => {
  const POISON: Array<[string, Partial<StoredAuditRow>]> = [
    ['a number too large for JavaScript', { detailsText: '{"n": 1e400}' }],
    ['the same number as PostgreSQL writes it', { detailsText: `{"n": 1${'0'.repeat(400)}}` }],
    ['a number with 20 digits', { detailsText: '{"ref": 12345678901234567890}' }],
    ['a decimal with more digits than a double keeps', { detailsText: '{"rate": 0.1000000000000000000001}' }],
    ['a number too small to tell from zero', { detailsText: `{"n": 0.${'0'.repeat(400)}1}` }],
    ['details nested deeper than the limit', { detailsText: nested(HASH_MAX_DEPTH + 1) }],
    ['details nested deep enough to overflow any stack', { detailsText: nested(200_000) }],
    ['the JSON value null', { detailsText: 'null' }],
    ['an infinite time', { occurredEpoch: 'Infinity' }],
    ['a minus infinite time', { occurredEpoch: '-Infinity' }],
    ['a time beyond what a JavaScript date can say', { occurredEpoch: '9200000000000.000000' }],
  ];

  it.each(POISON)('%s: the raw form, no throw, and a hash of its own', (_name, over) => {
    const fields = hashableFields(stored(over));
    expect(isRaw(fields)).toBe(true);
    expect(() => canonicalAuditText(fields)).not.toThrow();
    expect(auditRowHash(fields)).toMatch(/^[0-9a-f]{64}$/);
    expect(auditRowHash(fields)).not.toBe(hashOf());
    expect(auditRowHash(hashableFields(stored(over)))).toBe(auditRowHash(fields)); // the same form every time
  });

  it('every change of a raw-form row changes the hash, also changes the ordinary form could not see', () => {
    const pairs: Array<[Partial<StoredAuditRow>, Partial<StoredAuditRow>]> = [
      [{ detailsText: '{"ref": 12345678901234567890}' }, { detailsText: '{"ref": 12345678901234567891}' }],
      [{ detailsText: '{"rate": 0.1000000000000000000001}' }, { detailsText: '{"rate": 0.1000000000000000000002}' }],
      [{ detailsText: '{"n": 1e400}' }, { detailsText: '{"n": 1e401}' }],
      [{ detailsText: nested(500) }, { detailsText: nested(501) }],
      [{ occurredEpoch: 'Infinity' }, { occurredEpoch: '-Infinity' }],
      [{ occurredEpoch: '9200000000000.000000' }, { occurredEpoch: '9200000000001.000000' }],
      [{ detailsText: 'null', reason: 'a' }, { detailsText: 'null', reason: 'b' }],
      [{ occurredEpoch: 'Infinity', actorId: null }, { occurredEpoch: 'Infinity', actorId: '00000000-0000-4000-8000-000000000002' }],
    ];
    for (const [a, b] of pairs) expect(hashOf(a), JSON.stringify(a).slice(0, 80)).not.toBe(hashOf(b));
  });

  it('what looked the same before now differs: 0 and 1e-400, no details and JSON null', () => {
    expect(hashOf({ detailsText: '{"n": 0}' })).not.toBe(hashOf({ detailsText: `{"n": 0.${'0'.repeat(400)}1}` }));
    expect(hashOf({ detailsText: null })).not.toBe(hashOf({ detailsText: 'null' }));
  });

  it('no stored row can imitate the raw form: its action holds a NUL, which PostgreSQL text cannot', () => {
    expect(RAW_FORM_MARK.startsWith(NUL)).toBe(true);
    const raw = hashableFields(stored({ occurredEpoch: 'Infinity' }));
    // the nearest an attacker could store: the same details and the epoch of 1970, with every character a text column accepts
    const imitation = stored({ occurredEpoch: '0.000000', action: `finance.entry.approved${RAW_FORM_MARK.slice(1)}`, detailsText: JSON.stringify({ epoch: 'Infinity', text: stored().detailsText }) });
    expect(auditRowHash(hashableFields(imitation))).not.toBe(auditRowHash(raw));
    expect(canonicalAuditText(raw)).toContain(NUL);
  });

  it('the limits are the ones written down', () => {
    expect(HASH_MAX_DIGITS).toBe(15);
    expect(isRaw(hashableFields(stored({ detailsText: nested(HASH_MAX_DEPTH) })))).toBe(false);
    expect(isRaw(hashableFields(stored({ detailsText: nested(HASH_MAX_DEPTH + 1) })))).toBe(true);
    expect(isRaw(hashableFields(stored({ detailsText: '{"n": 1234567890123456}' })))).toBe(true); // 16 digits
  });
});

describe('inspectJsonText', () => {
  it('counts brackets outside texts only', () => {
    expect(inspectJsonText('{"a": [1, {"b": "[[[[["}]}')).toEqual({ depth: 3, inexact: false });
    expect(inspectJsonText('"[{[{"')).toEqual({ depth: 0, inexact: false });
    expect(inspectJsonText('[[], [], []]')).toEqual({ depth: 2, inexact: false });
  });

  it('reads a very long text without running out of stack', () => {
    expect(inspectJsonText(`{"a": "${'x\\"'.repeat(200_000)}"}`)).toEqual({ depth: 1, inexact: false });
  });
});

describe('displayDetails', () => {
  it('parses what the screen can walk and says so when it cannot', () => {
    expect(displayDetails(null)).toBeNull();
    expect(displayDetails('{"a": 1}')).toEqual({ a: 1 });
    expect(displayDetails(nested(200_000))).toEqual({ note: 'The details are nested too deeply to show' });
    expect(() => displayDetails('{"n": 1e400}')).not.toThrow();
  });
});
