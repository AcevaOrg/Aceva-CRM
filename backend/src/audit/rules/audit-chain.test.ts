import { describe, expect, it } from 'vitest';
import { AUDIT_CHAIN_FAILURE_REASONS } from '@aceva/contracts';
import {
  CHAIN_FAILURE_REASONS,
  GENESIS_HASH,
  anchorLine,
  anchorOf,
  auditRowHash,
  canonicalAuditText,
  canonicalDetails,
  describeChainFailure,
  extendChain,
  isChainHash,
  linkHash,
  sameAnchor,
  shortHash,
  shouldAlertChainBreak,
  verifyChain,
  type AuditRowFields,
  type ChainAnchor,
  type ChainedRow,
} from './audit-chain';

/** The row of the known answers, with the values the `finance.entry.approved` rows really carry. */
const SAMPLE: AuditRowFields = {
  id: '11111111-1111-4111-8111-111111111111',
  occurredAt: new Date('2026-11-20T09:05:07.123Z'),
  actorId: '22222222-2222-4222-8222-222222222222',
  action: 'finance.entry.approved',
  targetType: 'journal_entry',
  targetId: 'JE-2026-0309',
  outcome: 'success',
  reason: 'Checked the invoice',
  details: { before: { status: 'pending_approval' }, after: { status: 'posted' } },
  ip: '39.45.12.7',
  userAgent: 'Mozilla/5.0',
  requestId: 'req-1',
};

/** The frozen canonical text of SAMPLE and its two hashes, worked out with `sha256sum` on the text (not with this code). */
const SAMPLE_TEXT =
  '36:11111111-1111-4111-8111-111111111111|24:2026-11-20T09:05:07.123Z|36:22222222-2222-4222-8222-222222222222|22:finance.entry.approved|13:journal_entry|12:JE-2026-0309|7:success|19:Checked the invoice|68:{"after":{"status":"posted"},"before":{"status":"pending_approval"}}|10:39.45.12.7|11:Mozilla/5.0|5:req-1';
const SAMPLE_ROW_HASH = '0e6e823de2c22d7b9d582c51e1296b74130f3f86b84071d9b7ee83d3dabfa211';
const SAMPLE_LINK_FROM_GENESIS = '7df6af0e7ad658d0ad80954d7c48f7d431c923a9b38739a24e097b8362703bcf';

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

/** Row i: timestamps deliberately NOT in order of i (a long transaction commits its old timestamps late). */
function row(i: number, over: Partial<AuditRowFields> = {}): AuditRowFields {
  const minutes = i % 2 === 0 ? 100 - i : i; // 1, 98, 3, 96, ... : not monotonic
  return {
    id: uuid(i),
    occurredAt: new Date(Date.UTC(2026, 10, 20, 9, 0, 0, 0) + minutes * 60_000 + i),
    actorId: i % 3 === 0 ? null : uuid(900 + i),
    action: i % 2 === 0 ? 'task.updated' : 'finance.entry.created',
    targetType: i % 2 === 0 ? 'task' : 'journal_entry',
    targetId: `T-${i}`,
    outcome: 'success',
    reason: i % 4 === 0 ? null : `Reason ${i}`,
    details: { before: { n: i }, after: { n: i + 1 } },
    ip: `10.0.0.${i}`,
    userAgent: 'vitest',
    requestId: `req-${i}`,
    ...over,
  };
}

function rowsOf(n: number): AuditRowFields[] {
  return Array.from({ length: n }, (_, k) => row(k + 1));
}

/** A valid chain of n rows as `{ entry, row }` pairs. */
function chainOf(n: number): ChainedRow[] {
  const rows = rowsOf(n);
  return extendChain(null, rows).map((entry, k) => ({ entry, row: rows[k] }));
}

const clone = <T>(v: T): T => structuredClone(v);

describe('canonical text of an audit row', () => {
  it('writes the twelve fields in the frozen order with a length in front of each (known answer)', () => {
    expect(canonicalAuditText(SAMPLE)).toBe(SAMPLE_TEXT);
  });

  it('hashes it to the SHA-256 worked out outside this code', () => {
    expect(auditRowHash(SAMPLE)).toBe(SAMPLE_ROW_HASH);
  });

  it('links to the previous hash as sha256(prevHash || canonical): the known answer from the genesis', () => {
    expect(linkHash(GENESIS_HASH, SAMPLE)).toBe(SAMPLE_LINK_FROM_GENESIS);
    expect(linkHash(GENESIS_HASH, SAMPLE)).not.toBe(auditRowHash(SAMPLE));
    expect(linkHash(SAMPLE_ROW_HASH, SAMPLE)).not.toBe(SAMPLE_LINK_FROM_GENESIS);
  });

  it('has an explicit genesis of 64 zeros', () => {
    expect(GENESIS_HASH).toBe('0'.repeat(64));
    expect(isChainHash(GENESIS_HASH)).toBe(true);
  });

  it('writes null as "-", the empty string as "0:" and a pipe inside a value without confusion', () => {
    const nulls = canonicalAuditText({ ...SAMPLE, reason: null, targetId: null, ip: null, userAgent: null, requestId: null, actorId: null, details: null });
    expect(nulls.split('|').filter((p) => p === '-')).toHaveLength(7);
    expect(canonicalAuditText({ ...SAMPLE, reason: '' })).toContain('|0:|');
    expect(auditRowHash({ ...SAMPLE, reason: null })).not.toBe(auditRowHash({ ...SAMPLE, reason: '' }));
    // "a|b" in one field and "a" + "b" in two neighbouring fields can never give the same text
    const one = canonicalAuditText({ ...SAMPLE, action: 'a|b', targetType: 'c' });
    const two = canonicalAuditText({ ...SAMPLE, action: 'a', targetType: 'b|c' });
    expect(one).not.toBe(two);
    expect(auditRowHash({ ...SAMPLE, action: 'a|b', targetType: 'c' })).not.toBe(auditRowHash({ ...SAMPLE, action: 'a', targetType: 'b|c' }));
  });

  it('counts characters (code points), so a SQL length() gives the same prefix', () => {
    expect(canonicalAuditText({ ...SAMPLE, reason: 'café' })).toContain('|4:café|');
    expect(canonicalAuditText({ ...SAMPLE, reason: 'a😀b' })).toContain('|3:a😀b|');
  });

  it('treats a missing details value like null', () => {
    const withoutDetails: AuditRowFields = { ...SAMPLE };
    delete withoutDetails.details;
    expect(canonicalAuditText(withoutDetails)).toBe(canonicalAuditText({ ...SAMPLE, details: null }));
    expect(canonicalAuditText({ ...SAMPLE, details: undefined })).toBe(canonicalAuditText({ ...SAMPLE, details: null }));
  });

  it('does not depend on the key order of the details or on a Date versus its ISO text', () => {
    const reordered = { ...SAMPLE, details: { after: { status: 'posted' }, before: { status: 'pending_approval' } } };
    expect(auditRowHash(reordered)).toBe(SAMPLE_ROW_HASH);
    expect(auditRowHash({ ...SAMPLE, occurredAt: '2026-11-20T09:05:07.123Z' })).toBe(SAMPLE_ROW_HASH);
    expect(auditRowHash({ ...SAMPLE, occurredAt: '2026-11-20T14:05:07.123+05:00' })).toBe(SAMPLE_ROW_HASH);
  });

  it('keeps the milliseconds (a change of one millisecond changes the hash)', () => {
    expect(auditRowHash({ ...SAMPLE, occurredAt: new Date('2026-11-20T09:05:07.124Z') })).not.toBe(SAMPLE_ROW_HASH);
  });

  it('refuses a row with no valid time and a bad previous hash', () => {
    expect(() => canonicalAuditText({ ...SAMPLE, occurredAt: 'not a date' })).toThrow(RangeError);
    expect(() => linkHash('abc', SAMPLE)).toThrow(RangeError);
    expect(() => linkHash(GENESIS_HASH.toUpperCase().replace(/0/g, 'A'), SAMPLE)).toThrow(RangeError);
  });

  it('writes the details as canonical JSON (sorted keys, no spaces, arrays in order, numbers as JavaScript prints them)', () => {
    expect(canonicalDetails({ b: [3, 1, { z: 1, a: 2 }], a: 'x', c: null, d: true, e: 0.35 })).toBe('{"a":"x","b":[3,1,{"a":2,"z":1}],"c":null,"d":true,"e":0.35}');
    expect(canonicalDetails({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalDetails([undefined, 1])).toBe('[null,1]');
    expect(canonicalDetails('say "hi"\n')).toBe('"say \\"hi\\"\\n"');
    expect(() => canonicalDetails({ a: Number.NaN })).toThrow(TypeError);
    expect(() => canonicalDetails({ a: 10n })).toThrow(TypeError);
  });
});

describe('the hash does not depend on occurred_at ordering', () => {
  it('a row keeps the same fingerprint wherever it sits in the chain', () => {
    const rows = rowsOf(5);
    const alone = rows.map(auditRowHash);
    const reversed = [...rows].reverse().map(auditRowHash);
    expect(reversed).toEqual([...alone].reverse());
  });

  it('a chain whose occurred_at goes backwards still verifies (chain order is seq, not time)', () => {
    const chain = chainOf(8);
    const times = chain.map((c) => new Date(c.row!.occurredAt).getTime());
    expect(times.some((t, k) => k > 0 && t < times[k - 1])).toBe(true); // the fixture really goes backwards
    expect(verifyChain(chain)).toMatchObject({ ok: true, rows: 8, headSeq: 8, brokenAtSeq: null, reason: null });
  });

  it('chaining the same rows in another order is another, equally valid chain', () => {
    const rows = rowsOf(6);
    const byTime = [...rows].sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime());
    const a = extendChain(null, rows);
    const b = extendChain(null, byTime);
    expect(a.map((e) => e.hash)).not.toEqual(b.map((e) => e.hash));
    const asChained = (entries: typeof a, source: AuditRowFields[]): ChainedRow[] => entries.map((entry, k) => ({ entry, row: source[k] }));
    expect(verifyChain(asChained(a, rows)).ok).toBe(true);
    expect(verifyChain(asChained(b, byTime)).ok).toBe(true);
  });
});

describe('extendChain', () => {
  it('starts at the genesis and numbers from 1', () => {
    const entries = extendChain(null, rowsOf(3));
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(entries[0].prevHash).toBe(GENESIS_HASH);
    expect(entries[1].prevHash).toBe(entries[0].hash);
    expect(entries[2].prevHash).toBe(entries[1].hash);
    expect(entries.map((e) => e.auditId)).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(entries.every((e) => isChainHash(e.hash))).toBe(true);
  });

  it('appending in two steps gives exactly the chain built in one step', () => {
    const rows = rowsOf(7);
    const whole = extendChain(null, rows);
    const first = extendChain(null, rows.slice(0, 4));
    const second = extendChain({ seq: first[3].seq, hash: first[3].hash }, rows.slice(4));
    expect([...first, ...second]).toEqual(whole);
  });

  it('appending nothing gives nothing', () => {
    expect(extendChain(null, [])).toEqual([]);
    expect(extendChain({ seq: 4, hash: SAMPLE_ROW_HASH }, [])).toEqual([]);
  });
});

describe('verifyChain: a clean chain', () => {
  it('passes and reports the head', () => {
    const chain = chainOf(6);
    expect(verifyChain(chain)).toEqual({ ok: true, rows: 6, headSeq: 6, headHash: chain[5].entry.hash, brokenAtSeq: null, reason: null, newestBrokenAtSeq: null, brokenRows: 0 });
  });

  it('passes an empty chain (nothing chained yet)', () => {
    expect(verifyChain([])).toEqual({ ok: true, rows: 0, headSeq: null, headHash: null, brokenAtSeq: null, reason: null, newestBrokenAtSeq: null, brokenRows: 0 });
  });

  it('passes one row', () => {
    expect(verifyChain(chainOf(1)).ok).toBe(true);
  });

  it('does not care in which order the array is given (seq decides)', () => {
    const chain = chainOf(6);
    const shuffled = [chain[3], chain[0], chain[5], chain[2], chain[1], chain[4]];
    expect(verifyChain(shuffled)).toEqual(verifyChain(chain));
  });
});

describe('verifyChain: a changed row (hash_mismatch) in every field', () => {
  const mutations: Array<[string, (r: AuditRowFields) => AuditRowFields]> = [
    ['id', (r) => ({ ...r, id: uuid(777) })],
    ['occurredAt (one millisecond)', (r) => ({ ...r, occurredAt: new Date(new Date(r.occurredAt).getTime() + 1) })],
    ['actorId', (r) => ({ ...r, actorId: uuid(555) })],
    ['actorId removed', (r) => ({ ...r, actorId: r.actorId === null ? uuid(1) : null })],
    ['action', (r) => ({ ...r, action: 'task.deleted' })],
    ['targetType', (r) => ({ ...r, targetType: 'other' })],
    ['targetId', (r) => ({ ...r, targetId: 'T-9999' })],
    ['targetId removed', (r) => ({ ...r, targetId: null })],
    ['outcome', (r) => ({ ...r, outcome: 'denied' })],
    ['reason', (r) => ({ ...r, reason: 'Edited afterwards' })],
    ['reason emptied', (r) => ({ ...r, reason: '' })],
    ['details value', (r) => ({ ...r, details: { before: { n: 3 }, after: { n: 4000 } } })],
    ['details key added', (r) => ({ ...r, details: { ...(r.details as object), extra: 1 } })],
    ['details removed', (r) => ({ ...r, details: null })],
    ['ip', (r) => ({ ...r, ip: '6.6.6.6' })],
    ['userAgent', (r) => ({ ...r, userAgent: 'curl' })],
    ['requestId', (r) => ({ ...r, requestId: 'req-forged' })],
  ];

  it.each(mutations)('a change to %s is found at that row', (_name, mutate) => {
    const chain = chainOf(6);
    chain[2] = { entry: chain[2].entry, row: mutate(chain[2].row!) };
    expect(verifyChain(chain)).toMatchObject({ ok: false, rows: 6, headSeq: 6, brokenAtSeq: 3, reason: 'hash_mismatch' });
  });

  it('covers every column of AuditRowFields (a new field must be added to the hash and to this list)', () => {
    expect(Object.keys(row(1)).sort()).toEqual(
      ['action', 'actorId', 'details', 'id', 'ip', 'occurredAt', 'outcome', 'reason', 'requestId', 'targetId', 'targetType', 'userAgent'],
    );
  });

  it('finds a change to the first and to the last row', () => {
    const first = chainOf(5);
    first[0] = { entry: first[0].entry, row: { ...first[0].row!, reason: 'x' } };
    expect(verifyChain(first)).toMatchObject({ brokenAtSeq: 1, reason: 'hash_mismatch' });
    const last = chainOf(5);
    last[4] = { entry: last[4].entry, row: { ...last[4].row!, reason: 'x' } };
    expect(verifyChain(last)).toMatchObject({ brokenAtSeq: 5, reason: 'hash_mismatch' });
  });

  it('finds an entry whose own stored hash was edited', () => {
    const chain = chainOf(5);
    chain[1] = { ...chain[1], entry: { ...chain[1].entry, hash: 'f'.repeat(64) } };
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 2, reason: 'hash_mismatch' });
  });

  it('finds an entry that points at another audit row', () => {
    const chain = chainOf(5);
    chain[2] = { ...chain[2], entry: { ...chain[2].entry, auditId: uuid(42) } };
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 3, reason: 'hash_mismatch' });
  });

  it('finds a stored hash that is not a hash at all', () => {
    const chain = chainOf(4);
    chain[1] = { ...chain[1], entry: { ...chain[1].entry, hash: 'zz' } };
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 2, reason: 'hash_mismatch' });
  });

  it('reports a changed row and its hash rewritten to match as a broken LINK at the next row', () => {
    const chain = chainOf(6);
    const edited = { ...chain[2].row!, reason: 'Edited and re-hashed' };
    chain[2] = { entry: { ...chain[2].entry, hash: linkHash(chain[2].entry.prevHash, edited) }, row: edited };
    expect(verifyChain(chain)).toMatchObject({ ok: false, brokenAtSeq: 4, reason: 'prev_hash_mismatch' });
  });
});

describe('verifyChain: a broken link (prev_hash_mismatch)', () => {
  it('finds an entry whose prevHash was edited', () => {
    const chain = chainOf(6);
    chain[3] = { ...chain[3], entry: { ...chain[3].entry, prevHash: 'a'.repeat(64) } };
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 4, reason: 'prev_hash_mismatch' });
  });

  it('finds a first entry that does not start at the genesis', () => {
    const chain = chainOf(3);
    chain[0] = { ...chain[0], entry: { ...chain[0].entry, prevHash: 'b'.repeat(64) } };
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 1, reason: 'prev_hash_mismatch' });
  });

  it('finds two entries that swapped their seq (a reordering)', () => {
    const chain = chainOf(6);
    const swapped = clone(chain);
    swapped[2] = { ...chain[2], entry: { ...chain[2].entry, seq: 4 } };
    swapped[3] = { ...chain[3], entry: { ...chain[3].entry, seq: 3 } };
    expect(verifyChain(swapped)).toMatchObject({ ok: false, brokenAtSeq: 3, reason: 'prev_hash_mismatch' });
  });

  it('finds two audit rows swapped between their entries (a reordering of the content)', () => {
    const chain = chainOf(6);
    const swapped = [...chain];
    swapped[1] = { entry: chain[1].entry, row: chain[2].row };
    swapped[2] = { entry: chain[2].entry, row: chain[1].row };
    expect(verifyChain(swapped)).toMatchObject({ ok: false, brokenAtSeq: 2 });
  });

  it('finds an entry inserted in the middle with a forged link', () => {
    const chain = chainOf(5);
    const forgedRow = row(99);
    const forged: ChainedRow = { entry: { seq: 3, auditId: forgedRow.id, prevHash: chain[1].entry.hash, hash: linkHash(chain[1].entry.hash, forgedRow) }, row: forgedRow };
    const renumbered = [chain[0], chain[1], forged, ...chain.slice(2).map((c) => ({ ...c, entry: { ...c.entry, seq: c.entry.seq + 1 } }))];
    expect(verifyChain(renumbered)).toMatchObject({ ok: false, brokenAtSeq: 4, reason: 'prev_hash_mismatch' });
  });
});

describe('verifyChain: a missing row (gap)', () => {
  it('finds a deleted chain entry in the middle at the missing number', () => {
    const chain = chainOf(6);
    chain.splice(2, 1); // entries 1, 2, 4, 5, 6
    expect(verifyChain(chain)).toMatchObject({ ok: false, rows: 5, headSeq: 6, brokenAtSeq: 3, reason: 'gap' });
  });

  it('finds a deleted first entry', () => {
    const chain = chainOf(4);
    chain.shift();
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 1, reason: 'gap' });
  });

  it('finds several deleted entries at the first missing number', () => {
    const chain = chainOf(8);
    chain.splice(3, 3); // 1, 2, 3, 7, 8
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 4, reason: 'gap' });
  });

  it('finds a deleted audit row in the middle (its entry is still there)', () => {
    const chain = chainOf(6);
    chain[3] = { entry: chain[3].entry, row: null };
    expect(verifyChain(chain)).toMatchObject({ ok: false, brokenAtSeq: 4, reason: 'gap' });
  });

  it('finds a deleted audit row at the very end', () => {
    const chain = chainOf(6);
    chain[5] = { entry: chain[5].entry, row: null };
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 6, reason: 'gap' });
  });

  it('finds a repeated seq', () => {
    const chain = chainOf(4);
    chain.splice(2, 0, clone(chain[1]));
    expect(verifyChain(chain)).toMatchObject({ ok: false, brokenAtSeq: 2, reason: 'gap' });
  });
});

describe('verifyChain: the outside anchor', () => {
  it('passes when the chain has the anchored head, or has grown since', () => {
    const chain = chainOf(8);
    expect(verifyChain(chain, { anchor: anchorOf(chain.map((c) => c.entry)) }).ok).toBe(true);
    const earlier: ChainAnchor = { headSeq: 5, headHash: chain[4].entry.hash };
    expect(verifyChain(chain, { anchor: earlier }).ok).toBe(true);
  });

  it('finds rows cut off the end as truncated, at the last row that is left', () => {
    const full = chainOf(8);
    const anchor = anchorOf(full.map((c) => c.entry));
    const cut = full.slice(0, 6);
    expect(verifyChain(cut, { anchor })).toMatchObject({ ok: false, rows: 6, headSeq: 6, brokenAtSeq: 6, reason: 'truncated' });
  });

  it('finds a chain emptied completely as truncated at 0', () => {
    const anchor: ChainAnchor = { headSeq: 120, headHash: 'c'.repeat(64) };
    expect(verifyChain([], { anchor })).toEqual({ ok: false, rows: 0, headSeq: null, headHash: null, brokenAtSeq: 0, reason: 'truncated', newestBrokenAtSeq: 0, brokenRows: 1 });
  });

  it('finds a chain rewritten and re-hashed from a changed row as anchor_mismatch', () => {
    const rows = rowsOf(8);
    const original = extendChain(null, rows);
    const anchor = anchorOf(original)!;
    const tampered = rows.map((r, k) => (k === 2 ? { ...r, reason: 'Rewritten history' } : r));
    const rehashed = extendChain(null, tampered).map((entry, k) => ({ entry, row: tampered[k] }));
    expect(verifyChain(rehashed).ok).toBe(true); // by itself the rewritten chain is consistent: only the anchor exposes it
    expect(verifyChain(rehashed, { anchor })).toMatchObject({ ok: false, brokenAtSeq: 8, reason: 'anchor_mismatch' });
  });

  it('reports the anchor mismatch at the anchored seq even when the chain grew after it', () => {
    const rows = rowsOf(8);
    const oldChain = extendChain(null, rows.slice(0, 5));
    const anchor = anchorOf(oldChain)!;
    const tampered = rows.map((r, k) => (k === 1 ? { ...r, reason: 'Rewritten' } : r));
    const rehashed = extendChain(null, tampered).map((entry, k) => ({ entry, row: tampered[k] }));
    expect(verifyChain(rehashed, { anchor })).toMatchObject({ brokenAtSeq: 5, reason: 'anchor_mismatch' });
  });

  it('ignores a missing or empty anchor (the first check has nothing to compare with)', () => {
    const chain = chainOf(4);
    expect(verifyChain(chain, { anchor: null }).ok).toBe(true);
    expect(verifyChain(chain, { anchor: { headSeq: 0, headHash: GENESIS_HASH } }).ok).toBe(true);
    expect(verifyChain(chain, {}).ok).toBe(true);
  });

  it('puts the first failure first: a changed row before a truncation wins, and so does a lower anchor mismatch', () => {
    const full = chainOf(8);
    const anchor = anchorOf(full.map((c) => c.entry))!;
    const cut = full.slice(0, 6);
    cut[1] = { entry: cut[1].entry, row: { ...cut[1].row!, reason: 'x' } };
    expect(verifyChain(cut, { anchor })).toMatchObject({ brokenAtSeq: 2, reason: 'hash_mismatch' });

    const lowAnchor: ChainAnchor = { headSeq: 2, headHash: 'd'.repeat(64) };
    const damaged = chainOf(8);
    damaged[5] = { entry: damaged[5].entry, row: { ...damaged[5].row!, reason: 'x' } };
    expect(verifyChain(damaged, { anchor: lowAnchor })).toMatchObject({ brokenAtSeq: 2, reason: 'anchor_mismatch' });
  });

  it('puts the first failure first among row failures: rows 3 and 5 changed gives 3', () => {
    const chain = chainOf(8);
    chain[2] = { entry: chain[2].entry, row: { ...chain[2].row!, reason: 'x' } };
    chain[4] = { entry: chain[4].entry, row: { ...chain[4].row!, reason: 'y' } };
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 3, reason: 'hash_mismatch' });
  });

  it('on a tie the row-level failure wins over the truncation', () => {
    const full = chainOf(5);
    const anchor = anchorOf(full.map((c) => c.entry))!;
    const cut = full.slice(0, 3);
    cut[2] = { entry: cut[2].entry, row: { ...cut[2].row!, reason: 'x' } };
    expect(verifyChain(cut, { anchor })).toMatchObject({ brokenAtSeq: 3, reason: 'hash_mismatch', newestBrokenAtSeq: 3, brokenRows: 1 });
  });
});

describe('verifyChain: the check goes on past the first break', () => {
  const edit = (chain: ChainedRow[], seq: number) => {
    chain[seq - 1] = { entry: chain[seq - 1].entry, row: { ...chain[seq - 1].row!, reason: 'edited' } };
  };

  it('one changed row is one broken row: the later rows are checked against the STORED hash of the one before them', () => {
    const chain = chainOf(12);
    edit(chain, 3);
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 3, newestBrokenAtSeq: 3, brokenRows: 1, reason: 'hash_mismatch' });
  });

  it('a later change is seen too: the first stays, the newest and the count move', () => {
    const chain = chainOf(12);
    edit(chain, 3);
    edit(chain, 9);
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 3, newestBrokenAtSeq: 9, brokenRows: 2, reason: 'hash_mismatch' });
    edit(chain, 12);
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 3, newestBrokenAtSeq: 12, brokenRows: 3 });
  });

  it('every kind of later damage counts: an edited hash (its row and the next link), a missing entry, a missing row', () => {
    const chain = chainOf(12);
    edit(chain, 2);
    chain[4] = { ...chain[4], entry: { ...chain[4].entry, hash: 'f'.repeat(64) } }; // entry 5, and so the link of entry 6
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 2, newestBrokenAtSeq: 6, brokenRows: 3 });
    chain.splice(7, 2); // entries 8 and 9 are gone: two missing numbers, and entry 10 is judged by its own hash alone
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 2, newestBrokenAtSeq: 9, brokenRows: 5, rows: 10 });
    chain[chain.length - 1] = { entry: chain[chain.length - 1].entry, row: null }; // the audit row of entry 12
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 2, newestBrokenAtSeq: 12, brokenRows: 6 });
  });

  it('the entry right after a gap is still checked against its own recorded hash', () => {
    const chain = chainOf(8);
    chain.splice(2, 1); // entry 3 is gone
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 3, newestBrokenAtSeq: 3, brokenRows: 1, reason: 'gap' });
    chain[2] = { entry: chain[2].entry, row: { ...chain[2].row!, reason: 'edited' } }; // entry 4
    expect(verifyChain(chain)).toMatchObject({ brokenAtSeq: 3, newestBrokenAtSeq: 4, brokenRows: 2, reason: 'gap' });
  });

  it('an anchor that disagrees does not hide a later change, and its number is counted once', () => {
    const chain = chainOf(12);
    const anchor: ChainAnchor = { headSeq: 4, headHash: 'd'.repeat(64) };
    expect(verifyChain(chain, { anchor })).toMatchObject({ brokenAtSeq: 4, newestBrokenAtSeq: 4, brokenRows: 1, reason: 'anchor_mismatch' });
    edit(chain, 10);
    expect(verifyChain(chain, { anchor })).toMatchObject({ brokenAtSeq: 4, newestBrokenAtSeq: 10, brokenRows: 2, reason: 'anchor_mismatch' });
    edit(chain, 4); // the anchored row itself now fails too: still two numbers, and the entry rule names it
    expect(verifyChain(chain, { anchor })).toMatchObject({ brokenAtSeq: 4, newestBrokenAtSeq: 10, brokenRows: 2, reason: 'hash_mismatch' });
  });

  it('a cut chain that also has a change keeps both: the cut counts once, and once only when the last row left is the changed one', () => {
    const full = chainOf(8);
    const anchor = anchorOf(full.map((c) => c.entry))!;
    const cut = full.slice(0, 6);
    edit(cut, 2);
    expect(verifyChain(cut, { anchor })).toMatchObject({ brokenAtSeq: 2, newestBrokenAtSeq: 6, brokenRows: 2 });
    edit(cut, 6);
    expect(verifyChain(cut, { anchor })).toMatchObject({ brokenAtSeq: 2, newestBrokenAtSeq: 6, brokenRows: 2 });
  });
});

describe('anchors and alerts', () => {
  it('takes the head of a list of entries, whatever its order, and nothing from an empty chain', () => {
    const entries = chainOf(5).map((c) => c.entry);
    expect(anchorOf([entries[2], entries[4], entries[0]])).toEqual({ headSeq: 5, headHash: entries[4].hash });
    expect(anchorOf([])).toBeNull();
  });

  it('compares anchors', () => {
    const a: ChainAnchor = { headSeq: 3, headHash: 'a'.repeat(64) };
    expect(sameAnchor(a, { ...a })).toBe(true);
    expect(sameAnchor(a, { ...a, headSeq: 4 })).toBe(false);
    expect(sameAnchor(a, { ...a, headHash: 'b'.repeat(64) })).toBe(false);
    expect(sameAnchor(null, null)).toBe(true);
    expect(sameAnchor(a, null)).toBe(false);
  });

  it('writes the anchor line for the backup manifest and the Owner email (short hash only)', () => {
    expect(anchorLine({ headSeq: 1204, headHash: '3fa9c2e41b07aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })).toBe('Audit log head: row 1,204, hash 3fa9c2e41b07');
    expect(anchorLine({ headSeq: 7, headHash: 'ab'.repeat(32) })).toBe('Audit log head: row 7, hash abababababab');
    expect(anchorLine(null)).toBe('Audit log head: no rows chained yet');
    expect(shortHash('0123456789abcdef')).toBe('0123456789ab');
  });

  it('alerts once per distinct broken row, not once per night', () => {
    expect(shouldAlertChainBreak({ ok: false, brokenAtSeq: 57 }, [])).toBe(true);
    expect(shouldAlertChainBreak({ ok: false, brokenAtSeq: 57 }, [57])).toBe(false);
    expect(shouldAlertChainBreak({ ok: false, brokenAtSeq: 57 }, new Set([12, 57]))).toBe(false);
    expect(shouldAlertChainBreak({ ok: false, brokenAtSeq: 58 }, [57])).toBe(true);
    expect(shouldAlertChainBreak({ ok: true, brokenAtSeq: null }, [])).toBe(false);
    expect(shouldAlertChainBreak({ ok: false, brokenAtSeq: null }, [])).toBe(false);
    expect(shouldAlertChainBreak({ ok: false, brokenAtSeq: 0 }, [])).toBe(true); // everything removed
  });
});

describe('the five reasons', () => {
  it('are exactly those of the audit.integrity.checked event', () => {
    expect([...CHAIN_FAILURE_REASONS]).toEqual([...AUDIT_CHAIN_FAILURE_REASONS]);
  });

  it('every reason has a plain-English sentence with the row number', () => {
    for (const reason of CHAIN_FAILURE_REASONS) {
      const text = describeChainFailure(reason, 57);
      expect(text).toContain('57');
      expect(text.length).toBeGreaterThan(30);
    }
    expect(describeChainFailure('hash_mismatch', 57)).toBe('Chain broken at row 57: the row was changed after it was recorded');
    expect(describeChainFailure('gap', 3)).toBe('Chain broken at row 3: a row is missing');
    expect(describeChainFailure('truncated', 118)).toBe('Chain cut short after row 118: rows at the end were removed');
  });

  it('every reason the verifier can give is one of the five', () => {
    const seen = new Set<string>();
    const chain = chainOf(6);
    const changed = clone(chain);
    changed[1] = { entry: changed[1].entry, row: { ...changed[1].row!, reason: 'x' } };
    seen.add(verifyChain(changed).reason!);
    const link = clone(chain);
    link[1] = { ...link[1], entry: { ...link[1].entry, prevHash: 'a'.repeat(64) } };
    seen.add(verifyChain(link).reason!);
    seen.add(verifyChain(chain.slice(1)).reason!);
    const anchor = anchorOf(chain.map((c) => c.entry))!;
    seen.add(verifyChain(chain.slice(0, 4), { anchor }).reason!);
    seen.add(verifyChain(chain, { anchor: { headSeq: 6, headHash: 'e'.repeat(64) } }).reason!);
    expect([...seen].sort()).toEqual([...CHAIN_FAILURE_REASONS].sort());
  });
});
