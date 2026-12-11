import { describe, expect, it } from 'vitest';
import { extendChain, GENESIS_HASH, linkHash, verifyChain, type AuditRowFields, type ChainAnchor, type ChainEntry, type ChainedRow, type ChainVerdict } from './audit-chain';
import { ChainWalker } from './audit-chain-walker';

/** A small deterministic random source (mulberry32), so a failing case can be replayed from its number. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function auditRow(n: number): AuditRowFields {
  return {
    id: uuid(n),
    occurredAt: new Date(Date.UTC(2026, 10, 1, 8, 0, 0, n)),
    actorId: n % 3 === 0 ? null : uuid(900 + (n % 5)),
    action: n % 2 === 0 ? 'finance.entry.approved' : 'employee.profile.updated',
    targetType: n % 2 === 0 ? 'journal_entry' : 'employee',
    targetId: `T-${n}`,
    outcome: 'success',
    reason: n % 4 === 0 ? 'because | of a "reason"' : null,
    details: { before: { level: n }, after: { level: n + 1 } },
    ip: '192.0.2.1',
    userAgent: null,
    requestId: `req-${n}`,
  };
}

/** A clean chain of n entries with the current content of its rows. */
function cleanChain(n: number): ChainedRow[] {
  const rows = Array.from({ length: n }, (_, i) => auditRow(i + 1));
  return extendChain(null, rows).map((entry, i) => ({ entry, row: rows[i] }));
}

function walk(rows: readonly ChainedRow[], anchors: readonly ChainAnchor[] = []) {
  const walker = new ChainWalker(anchors);
  for (const { entry, row } of [...rows].sort((a, b) => a.entry.seq - b.entry.seq)) walker.push(entry, row);
  return walker.finish();
}

const verdictOf = (v: ChainVerdict) => ({ ok: v.ok, rows: v.rows, headSeq: v.headSeq, headHash: v.headHash, brokenAtSeq: v.brokenAtSeq, reason: v.reason, newestBrokenAtSeq: v.newestBrokenAtSeq, brokenRows: v.brokenRows });
const otherHash = (h: string) => (h[0] === 'a' ? 'b' : 'a') + h.slice(1);

describe('ChainWalker on known cases', () => {
  it('an empty chain is fine, with no head', () => {
    expect(verdictOf(walk([]))).toEqual({ ok: true, rows: 0, headSeq: null, headHash: null, brokenAtSeq: null, reason: null, newestBrokenAtSeq: null, brokenRows: 0 });
  });

  it('a clean chain is ok and reports its head', () => {
    const rows = cleanChain(6);
    const v = walk(rows);
    expect(v).toMatchObject({ ok: true, rows: 6, headSeq: 6, headHash: rows[5].entry.hash, brokenAtSeq: null, reason: null, newestBrokenAtSeq: null, brokenRows: 0, failedAnchor: null });
  });

  it('a changed row is hash_mismatch at its seq, and the rows after it are checked and pass', () => {
    const rows = cleanChain(6);
    rows[2] = { entry: rows[2].entry, row: { ...auditRow(3), reason: 'edited' } };
    expect(verdictOf(walk(rows))).toMatchObject({ ok: false, rows: 6, headSeq: 6, brokenAtSeq: 3, reason: 'hash_mismatch', newestBrokenAtSeq: 3, brokenRows: 1 });
  });

  it('after a break the walk goes on: a change far below it moves the newest number and the count (row 57, then row 900)', () => {
    const rows = cleanChain(1000);
    rows[56] = { entry: rows[56].entry, row: { ...auditRow(57), reason: 'edited' } };
    expect(walk(rows)).toMatchObject({ brokenAtSeq: 57, newestBrokenAtSeq: 57, brokenRows: 1 });
    rows[899] = { entry: rows[899].entry, row: { ...auditRow(900), reason: 'edited' } };
    expect(walk(rows)).toMatchObject({ brokenAtSeq: 57, reason: 'hash_mismatch', newestBrokenAtSeq: 900, brokenRows: 2 });
  });

  it('a huge run of missing numbers is counted without walking through them', () => {
    const rows = cleanChain(3);
    const walker = new ChainWalker();
    walker.push(rows[0].entry, rows[0].row);
    const far = { ...rows[1].entry, seq: 1_000_000_000 };
    walker.push(far, rows[1].row);
    expect(walker.finish()).toMatchObject({ brokenAtSeq: 2, reason: 'gap', newestBrokenAtSeq: 999_999_999, brokenRows: 999_999_998 });
  });

  it('a missing entry is a gap at the missing number', () => {
    const rows = cleanChain(6).filter((r) => r.entry.seq !== 4);
    expect(verdictOf(walk(rows))).toMatchObject({ ok: false, rows: 5, brokenAtSeq: 4, reason: 'gap' });
  });

  it('a chain that does not start at 1 is a gap at 1', () => {
    const rows = cleanChain(4).filter((r) => r.entry.seq !== 1);
    expect(verdictOf(walk(rows))).toMatchObject({ ok: false, brokenAtSeq: 1, reason: 'gap' });
  });

  it('an entry whose audit row is gone is a gap at that entry', () => {
    const rows = cleanChain(5);
    rows[3] = { entry: rows[3].entry, row: null };
    expect(verdictOf(walk(rows))).toMatchObject({ ok: false, brokenAtSeq: 4, reason: 'gap' });
  });

  it('a wrong prev hash is prev_hash_mismatch, a wrong own hash is hash_mismatch', () => {
    const a = cleanChain(5);
    a[2] = { entry: { ...a[2].entry, prevHash: otherHash(a[2].entry.prevHash) }, row: a[2].row };
    expect(verdictOf(walk(a))).toMatchObject({ brokenAtSeq: 3, reason: 'prev_hash_mismatch' });
    const b = cleanChain(5);
    b[2] = { entry: { ...b[2].entry, hash: otherHash(b[2].entry.hash) }, row: b[2].row };
    expect(verdictOf(walk(b))).toMatchObject({ brokenAtSeq: 3, reason: 'hash_mismatch' });
  });

  it('an entry that points at another audit row is hash_mismatch', () => {
    const rows = cleanChain(4);
    rows[1] = { entry: { ...rows[1].entry, auditId: uuid(77) }, row: rows[1].row };
    expect(verdictOf(walk(rows))).toMatchObject({ brokenAtSeq: 2, reason: 'hash_mismatch' });
  });

  it('cut-off rows are found by the anchor: truncated, at the last entry left', () => {
    const full = cleanChain(8);
    const anchor = { headSeq: 8, headHash: full[7].entry.hash };
    const v = walk(full.slice(0, 5), [anchor]);
    expect(v).toMatchObject({ ok: false, rows: 5, headSeq: 5, brokenAtSeq: 5, reason: 'truncated', failedAnchor: anchor });
    expect(walk(full.slice(0, 5)).ok).toBe(true); // without the anchor nothing can be seen
  });

  it('a chain that is rewritten and re-hashed from row 3 is anchor_mismatch at the anchored number', () => {
    const rows = Array.from({ length: 6 }, (_, i) => (i === 2 ? { ...auditRow(3), reason: 'rewritten' } : auditRow(i + 1)));
    const rewritten = extendChain(null, rows).map((entry, i) => ({ entry, row: rows[i] }));
    const original = cleanChain(6);
    expect(walk(rewritten).ok).toBe(true); // internally consistent
    const anchor = { headSeq: 6, headHash: original[5].entry.hash };
    expect(verdictOf(walk(rewritten, [anchor]))).toMatchObject({ ok: false, brokenAtSeq: 6, reason: 'anchor_mismatch' });
  });

  it('an anchor on a number below the head still catches a rewrite (the hash at that number differs)', () => {
    const rows = Array.from({ length: 6 }, (_, i) => (i === 1 ? { ...auditRow(2), reason: 'rewritten' } : auditRow(i + 1)));
    const rewritten = extendChain(null, rows).map((entry, i) => ({ entry, row: rows[i] }));
    const original = cleanChain(4);
    expect(verdictOf(walk(rewritten, [{ headSeq: 4, headHash: original[3].entry.hash }]))).toMatchObject({ brokenAtSeq: 4, reason: 'anchor_mismatch' });
  });

  it('a break inside the chain beats a later anchor failure, an earlier anchor failure beats a later break', () => {
    const original = cleanChain(8);
    const anchor6 = { headSeq: 6, headHash: otherHash(original[5].entry.hash) };
    const early = [...original];
    early[1] = { entry: early[1].entry, row: { ...auditRow(2), reason: 'edited' } };
    expect(walk(early, [anchor6])).toMatchObject({ brokenAtSeq: 2, reason: 'hash_mismatch', failedAnchor: null });
    const late = [...original];
    late[6] = { entry: late[6].entry, row: { ...auditRow(7), reason: 'edited' } };
    expect(walk(late, [anchor6])).toMatchObject({ brokenAtSeq: 6, reason: 'anchor_mismatch', failedAnchor: anchor6 });
  });

  it('an anchor of 0 (nothing anchored) never fails, and an empty chain with a real anchor is truncated at 0', () => {
    expect(walk(cleanChain(3), [{ headSeq: 0, headHash: GENESIS_HASH }]).ok).toBe(true);
    expect(verdictOf(walk([], [{ headSeq: 4, headHash: 'a'.repeat(64) }]))).toMatchObject({ ok: false, brokenAtSeq: 0, reason: 'truncated' });
  });

  it('with two anchors the smaller broken number wins, and the first of two equal ones', () => {
    const original = cleanChain(9);
    const rows = original.slice(0, 7); // 9 entries became 7
    const a5bad = { headSeq: 5, headHash: otherHash(original[4].entry.hash) };
    const a9 = { headSeq: 9, headHash: original[8].entry.hash };
    expect(walk(rows, [a9, a5bad])).toMatchObject({ brokenAtSeq: 5, reason: 'anchor_mismatch', failedAnchor: a5bad });
    expect(walk(rows, [a9, a5bad]).failedAnchor).toBe(a5bad);
    expect(verdictOf(walk(rows, [a9]))).toMatchObject({ brokenAtSeq: 7, reason: 'truncated' });
  });

  it('refuses entries that do not arrive in increasing order (a programming error, not a tampering)', () => {
    const rows = cleanChain(3);
    const walker = new ChainWalker();
    walker.push(rows[1].entry, rows[1].row);
    expect(() => walker.push(rows[0].entry, rows[0].row)).toThrow(RangeError);
    expect(() => walker.push(rows[1].entry, rows[1].row)).toThrow(RangeError);
  });

  it('keeps counting after a failure and can be asked for the verdict twice', () => {
    const rows = cleanChain(10);
    rows[0] = { entry: rows[0].entry, row: { ...auditRow(1), reason: 'edited' } };
    const walker = new ChainWalker();
    for (const r of rows) walker.push(r.entry, r.row);
    expect(walker.broken).toBe(true);
    expect(walker.rows).toBe(10);
    expect(walker.finish()).toEqual(walker.finish());
    expect(walker.finish()).toMatchObject({ rows: 10, headSeq: 10, brokenAtSeq: 1, reason: 'hash_mismatch' });
  });
});

/* ------------------------------------------------------------------ differential test against verifyChain */

type Mutation = (rows: ChainedRow[], r: () => number) => ChainedRow[];

const pick = (rows: readonly ChainedRow[], r: () => number) => Math.floor(r() * rows.length);
const withRow = (rows: ChainedRow[], i: number, patch: Partial<ChainedRow>): ChainedRow[] => rows.map((x, j) => (j === i ? { ...x, ...patch } : x));

const MUTATIONS: Record<string, Mutation> = {
  editRow: (rows, r) => {
    const i = pick(rows, r);
    const row = rows[i].row;
    return row === null ? rows : withRow(rows, i, { row: { ...row, reason: `edited ${Math.floor(r() * 1000)}` } });
  },
  editDetails: (rows, r) => {
    const i = pick(rows, r);
    const row = rows[i].row;
    return row === null ? rows : withRow(rows, i, { row: { ...row, details: { before: { level: 99 }, after: { level: 100 } } } });
  },
  dropRow: (rows, r) => withRow(rows, pick(rows, r), { row: null }),
  dropEntry: (rows, r) => {
    const i = pick(rows, r);
    return rows.filter((_, j) => j !== i);
  },
  truncate: (rows, r) => rows.slice(0, Math.max(0, rows.length - 1 - Math.floor(r() * 3))),
  editPrev: (rows, r) => {
    const i = pick(rows, r);
    return withRow(rows, i, { entry: { ...rows[i].entry, prevHash: otherHash(rows[i].entry.prevHash) } });
  },
  editHash: (rows, r) => {
    const i = pick(rows, r);
    return withRow(rows, i, { entry: { ...rows[i].entry, hash: otherHash(rows[i].entry.hash) } });
  },
  editAuditId: (rows, r) => {
    const i = pick(rows, r);
    return withRow(rows, i, { entry: { ...rows[i].entry, auditId: uuid(5000 + i) } });
  },
  swapSeq: (rows, r) => {
    if (rows.length < 2) return rows;
    const i = pick(rows, r);
    let j = pick(rows, r);
    if (j === i) j = (i + 1) % rows.length;
    const si = rows[i].entry.seq;
    const sj = rows[j].entry.seq;
    return rows.map((x, k) => (k === i ? { ...x, entry: { ...x.entry, seq: sj } } : k === j ? { ...x, entry: { ...x.entry, seq: si } } : x));
  },
  rewriteFrom: (rows, r) => {
    const k = pick(rows, r);
    if (rows.some((x) => x.row === null)) return rows;
    const newRows = rows.map((x, i) => (i === k ? { ...x.row!, reason: 'rewritten' } : x.row!));
    const entries: ChainEntry[] = extendChain(null, newRows);
    return entries.map((entry, i) => ({ entry, row: newRows[i] }));
  },
};
const MUTATION_NAMES = Object.keys(MUTATIONS);

describe('ChainWalker gives exactly the answer of verifyChain', () => {
  it('on 3,000 randomly damaged chains (0 to 3 mutations, with or without an outside anchor)', () => {
    let failures = 0;
    let anchoredFailures = 0;
    let severalBroken = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const r = random(seed);
      const size = 1 + Math.floor(r() * 12);
      const original = cleanChain(size);
      // the anchor is the head the chain had when it was last seen; sometimes it is older, sometimes there is none
      const anchorSeq = Math.max(1, size - Math.floor(r() * Math.min(size, 3)));
      const anchor: ChainAnchor | null = r() < 0.6 ? { headSeq: anchorSeq, headHash: original[anchorSeq - 1].entry.hash } : null;
      let rows = original;
      const count = Math.floor(r() * 4);
      const used: string[] = [];
      for (let m = 0; m < count && rows.length > 0; m++) {
        const name = MUTATION_NAMES[Math.floor(r() * MUTATION_NAMES.length)];
        used.push(name);
        rows = MUTATIONS[name](rows, r);
      }
      const expected = verifyChain(rows, { anchor });
      const got = walk(rows, anchor ? [anchor] : []);
      expect(verdictOf(got), `seed ${seed} (${used.join(', ') || 'no damage'})`).toEqual(verdictOf(expected));
      if (!expected.ok) failures++;
      if (!expected.ok && expected.reason !== null && (expected.reason === 'truncated' || expected.reason === 'anchor_mismatch')) anchoredFailures++;
      if (expected.brokenRows > 1) severalBroken++;
    }
    // the random damage really breaks chains, in every way, so the comparison above is not about empty verdicts
    expect(failures).toBeGreaterThan(1500);
    expect(anchoredFailures).toBeGreaterThan(100);
    expect(severalBroken).toBeGreaterThan(500); // the newest broken number and the count are compared on chains with more than one break
  });

  it('with two anchors it gives the smaller broken number of the two single-anchor answers (the first on a tie)', () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const r = random(10_000 + seed);
      const size = 2 + Math.floor(r() * 10);
      const original = cleanChain(size);
      const seqA = 1 + Math.floor(r() * size);
      const seqB = 1 + Math.floor(r() * size);
      const a: ChainAnchor = { headSeq: seqA, headHash: original[seqA - 1].entry.hash };
      const b: ChainAnchor = { headSeq: seqB, headHash: original[seqB - 1].entry.hash };
      let rows = original;
      const count = Math.floor(r() * 3);
      for (let m = 0; m < count && rows.length > 0; m++) rows = MUTATIONS[MUTATION_NAMES[Math.floor(r() * MUTATION_NAMES.length)]](rows, r);
      const va = verifyChain(rows, { anchor: a });
      const vb = verifyChain(rows, { anchor: b });
      const failing = [va, vb].filter((v) => !v.ok);
      const first = failing.length === 0 ? va : failing.reduce((best, v) => (v.brokenAtSeq! < best.brokenAtSeq! ? v : best));
      // the newest broken number is the higher of the two answers; the count is the walk's own plus the numbers only an anchor shows
      const inside = verifyChain(rows);
      const head = rows.reduce((max, x) => Math.max(max, x.entry.seq), 0);
      const placeOf = (anchor: ChainAnchor) => (head < anchor.headSeq ? head : anchor.headSeq);
      const onlyAnchored = new Set<number>();
      if (va.brokenRows > inside.brokenRows) onlyAnchored.add(placeOf(a));
      if (vb.brokenRows > inside.brokenRows) onlyAnchored.add(placeOf(b));
      const newest = failing.length === 0 ? null : Math.max(...failing.map((v) => v.newestBrokenAtSeq!));
      const expected = { ...first, newestBrokenAtSeq: newest, brokenRows: inside.brokenRows + onlyAnchored.size };
      expect(verdictOf(walk(rows, [a, b])), `seed ${seed}`).toEqual(verdictOf(expected));
    }
  });

  it('a link hash really depends on the row and on the previous hash (the walker is not comparing two empty things)', () => {
    const row = auditRow(1);
    expect(linkHash(GENESIS_HASH, row)).not.toBe(linkHash(GENESIS_HASH, { ...row, reason: 'x' }));
    expect(linkHash(GENESIS_HASH, row)).not.toBe(linkHash('1'.repeat(64), row));
  });
});
