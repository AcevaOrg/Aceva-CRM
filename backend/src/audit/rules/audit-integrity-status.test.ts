import { auditIntegrityCheckedV1, auditIntegrityViewSchema } from '@aceva/contracts';
import { describe, expect, it } from 'vitest';
import { anchorsFor, extentFromFailureRow, failureRowDetails, integrityEventPayload, integrityView, recordedAnchor, shouldWriteFailureRow, type CheckRowFacts, type IntegrityFacts, type PreviousCheck } from './audit-integrity-status';
import { GENESIS_HASH, type ChainVerdict } from './audit-chain';

const H = (c: string) => c.repeat(64);
const AT = new Date('2026-11-25T20:45:00.000Z');

const good: CheckRowFacts = { checkedAt: AT, ok: true, rowsChecked: 120, headSeq: 120, headHash: H('a'), brokenAtSeq: null, reason: null };
const bad: CheckRowFacts = { ...good, ok: false, brokenAtSeq: 57, reason: 'hash_mismatch' };
/** Asked 3 and a half hours after the check, with nothing waiting to be chained. */
const NOW_FACTS: IntegrityFacts = { now: new Date('2026-11-26T00:15:00.000Z'), waitingRows: 0 };
const view = (latest: CheckRowFacts | null, facts: IntegrityFacts = NOW_FACTS) => integrityView(latest, facts);

describe('integrityView', () => {
  it('is never_checked, with no head, before the first check', () => {
    const v = view(null);
    expect(v).toEqual({ status: 'never_checked', ok: true, checkedAt: null, rows: 0, headSeq: null, headHash: null, checkAgeHours: null, waitingRows: 0 });
    expect(auditIntegrityViewSchema.safeParse(v).success).toBe(true);
  });

  it('is ok with the head and the time of the newest check', () => {
    const v = view(good);
    expect(v).toEqual({ status: 'ok', ok: true, checkedAt: '2026-11-25T20:45:00.000Z', rows: 120, headSeq: 120, headHash: H('a'), checkAgeHours: 3, waitingRows: 0 });
    expect(auditIntegrityViewSchema.safeParse(v).success).toBe(true);
  });

  it('is broken, with where and why, when the newest check failed', () => {
    const v = view(bad);
    expect(v).toMatchObject({ status: 'broken', ok: false, brokenAt: 57, reason: 'hash_mismatch', headSeq: 120 });
    expect(auditIntegrityViewSchema.safeParse(v).success).toBe(true);
  });

  it('a broken view says the newest broken row and the count when they are known, and only when broken', () => {
    const v = view(bad, { ...NOW_FACTS, extent: { newestBrokenAtSeq: 900, brokenRows: 2 } });
    expect(v).toMatchObject({ status: 'broken', brokenAt: 57, newestBrokenAt: 900, brokenRows: 2 });
    expect(auditIntegrityViewSchema.safeParse(v).success).toBe(true);
    expect(view(bad, { ...NOW_FACTS, extent: null })).not.toHaveProperty('brokenRows');
    expect(view(good, { ...NOW_FACTS, extent: { newestBrokenAtSeq: 900, brokenRows: 2 } })).not.toHaveProperty('newestBrokenAt');
  });

  it('says how old the check is, in whole hours (never negative), and how many rows wait to be chained', () => {
    const at = (iso: string) => view(good, { now: new Date(iso), waitingRows: 7 });
    expect(at('2026-11-25T20:45:00.000Z')).toMatchObject({ checkAgeHours: 0, waitingRows: 7 });
    expect(at('2026-11-25T21:44:59.999Z').checkAgeHours).toBe(0);
    expect(at('2026-11-25T21:45:00.000Z').checkAgeHours).toBe(1);
    expect(at('2026-11-28T08:45:00.000Z').checkAgeHours).toBe(60); // a nightly check that stopped shows
    expect(at('2026-11-25T10:00:00.000Z').checkAgeHours).toBe(0); // a clock that is behind never gives a negative age
    expect(view(null, { now: AT, waitingRows: 41 }).waitingRows).toBe(41);
    expect(auditIntegrityViewSchema.safeParse(at('2026-11-28T08:45:00.000Z')).success).toBe(true);
  });

  it('an empty chain that passed has no head (both null) and is still valid', () => {
    const v = view({ ...good, rowsChecked: 0, headSeq: null, headHash: null });
    expect(v).toMatchObject({ status: 'ok', rows: 0, headSeq: null, headHash: null });
    expect(auditIntegrityViewSchema.safeParse(v).success).toBe(true);
  });

  it('every one of the five reasons gives a valid broken view', () => {
    for (const reason of ['hash_mismatch', 'prev_hash_mismatch', 'gap', 'truncated', 'anchor_mismatch']) {
      expect(auditIntegrityViewSchema.safeParse(view({ ...bad, reason })).success, reason).toBe(true);
    }
  });

  it('never carries a row: only the status, the numbers and the head', () => {
    expect(Object.keys(view(bad)).sort()).toEqual(['brokenAt', 'checkAgeHours', 'checkedAt', 'headHash', 'headSeq', 'ok', 'reason', 'rows', 'status', 'waitingRows']);
  });

  it('a head that is not a hash is dropped (the answer stays valid)', () => {
    expect(view({ ...good, headHash: 'not-a-hash' })).toMatchObject({ headSeq: null, headHash: null });
  });
});

describe('anchorsFor', () => {
  it('uses the head of the last check that passed, then the backup manifest head', () => {
    expect(anchorsFor({ headSeq: 120, headHash: H('a') }, { headSeq: 100, headHash: H('b') })).toEqual([
      { headSeq: 120, headHash: H('a'), source: 'previous_check' },
      { headSeq: 100, headHash: H('b'), source: 'backup' },
    ]);
  });

  it('has none on the very first check, and leaves out an empty or malformed one', () => {
    expect(anchorsFor(null)).toEqual([]);
    expect(anchorsFor({ headSeq: null, headHash: null }, null)).toEqual([]);
    expect(anchorsFor({ headSeq: 0, headHash: GENESIS_HASH })).toEqual([]);
    expect(anchorsFor({ headSeq: 5, headHash: 'xyz' }, { headSeq: 0, headHash: H('b') })).toEqual([]);
  });

  it('takes every copy the backups hold, in the order given, one of each, leaving out the malformed ones', () => {
    const copies = [{ headSeq: 150, headHash: H('b') }, { headSeq: 150, headHash: H('b') }, { headSeq: 0, headHash: H('c') }, { headSeq: 90, headHash: 'nope' }, { headSeq: 150, headHash: H('d') }, { headSeq: 80, headHash: H('e') }];
    expect(anchorsFor({ headSeq: 150, headHash: H('b') }, copies)).toEqual([
      { headSeq: 150, headHash: H('b'), source: 'previous_check' },
      { headSeq: 150, headHash: H('b'), source: 'backup' },
      { headSeq: 150, headHash: H('d'), source: 'backup' },
      { headSeq: 80, headHash: H('e'), source: 'backup' },
    ]);
    expect(anchorsFor(null, [])).toEqual([]);
  });
});

describe('recordedAnchor', () => {
  const anchors = anchorsFor({ headSeq: 120, headHash: H('a') }, { headSeq: 150, headHash: H('b') });

  it('records the anchor that exposed the failure', () => {
    expect(recordedAnchor(anchors, { headSeq: 150, headHash: H('b') })?.source).toBe('backup');
    expect(recordedAnchor(anchors, { headSeq: 120, headHash: H('a') })?.source).toBe('previous_check');
  });

  it('otherwise the newest copy that was compared (the highest number)', () => {
    expect(recordedAnchor(anchors, null)).toMatchObject({ headSeq: 150, source: 'backup' });
    expect(recordedAnchor([], null)).toBeNull();
  });
});

describe('shouldWriteFailureRow', () => {
  const fail = { ok: false, brokenAtSeq: 57, reason: 'hash_mismatch' as const, newestBrokenAtSeq: 57, brokenRows: 1 };
  const same: PreviousCheck = { ok: false, brokenAtSeq: 57, reason: 'hash_mismatch', extent: { newestBrokenAtSeq: 57, brokenRows: 1 } };
  const clean: PreviousCheck = { ok: true, brokenAtSeq: null, reason: null, extent: null };

  it('never for a check that passed', () => {
    expect(shouldWriteFailureRow({ ok: true, brokenAtSeq: null, reason: null, newestBrokenAtSeq: null, brokenRows: 0 }, null)).toBe(false);
  });

  it('for the first failure, and for a failure after a clean check', () => {
    expect(shouldWriteFailureRow(fail, null)).toBe(true);
    expect(shouldWriteFailureRow(fail, clean)).toBe(true);
  });

  it('not again for the same unfixed break (one row per break, not one per night)', () => {
    expect(shouldWriteFailureRow(fail, same)).toBe(false);
  });

  it('again for a different place or a different reason', () => {
    expect(shouldWriteFailureRow(fail, { ...same, brokenAtSeq: 58 })).toBe(true);
    expect(shouldWriteFailureRow(fail, { ...same, reason: 'gap' })).toBe(true);
  });

  it('again when only the newest broken row or the count changes (a later change below the first break), then once for the new state', () => {
    const wider = { ...fail, newestBrokenAtSeq: 900, brokenRows: 2 };
    expect(shouldWriteFailureRow(wider, same)).toBe(true);
    expect(shouldWriteFailureRow({ ...fail, brokenRows: 2 }, same)).toBe(true); // one more, not a newer one
    expect(shouldWriteFailureRow({ ...fail, newestBrokenAtSeq: 900 }, same)).toBe(true); // a newer one, the same count
    expect(shouldWriteFailureRow(wider, { ...same, extent: { newestBrokenAtSeq: 900, brokenRows: 2 } })).toBe(false);
  });

  it('again when what the check before found is not known (its row is missing or does not say): the row then records it', () => {
    expect(shouldWriteFailureRow(fail, { ...same, extent: null })).toBe(true);
  });
});

describe('extentFromFailureRow: the newest broken row and the count, read back from the failure row', () => {
  const check = { brokenAtSeq: 57, reason: 'hash_mismatch' };
  const details = { brokenAtSeq: 57, newestBrokenAtSeq: 900, brokenRows: 2, reason: 'hash_mismatch', rows: 1000, headSeq: 1000, source: 'job' };

  it('reads them back from what failureRowDetails writes', () => {
    expect(extentFromFailureRow(details, check)).toEqual({ newestBrokenAtSeq: 900, brokenRows: 2 });
  });

  it('is null for a row about another place or reason, an older row without the numbers, or numbers that make no sense', () => {
    for (const patch of [{ brokenAtSeq: 56 }, { reason: 'gap' }, { newestBrokenAtSeq: undefined }, { newestBrokenAtSeq: 56 }, { newestBrokenAtSeq: '900' }, { newestBrokenAtSeq: Number.POSITIVE_INFINITY }, { newestBrokenAtSeq: 900.5 }, { brokenRows: 0 }, { brokenRows: null }, { brokenRows: 1.5 }]) {
      expect(extentFromFailureRow({ ...details, ...patch }, check), JSON.stringify(patch)).toBeNull();
    }
    for (const odd of [null, undefined, 'text', 57, [details], {}]) expect(extentFromFailureRow(odd, check)).toBeNull();
    expect(extentFromFailureRow(details, { brokenAtSeq: null, reason: null })).toBeNull();
  });
});

describe('what the failure row and the event carry', () => {
  const verdict: ChainVerdict = { ok: false, rows: 120, headSeq: 120, headHash: H('a'), brokenAtSeq: 57, reason: 'prev_hash_mismatch', newestBrokenAtSeq: 90, brokenRows: 3 };

  it('the failure row holds numbers and words only: no row, no hash, no Emp-ID', () => {
    const details = failureRowDetails(verdict, 'job');
    expect(details).toEqual({ brokenAtSeq: 57, newestBrokenAtSeq: 90, brokenRows: 3, reason: 'prev_hash_mismatch', rows: 120, headSeq: 120, source: 'job' });
    expect(JSON.stringify(details)).not.toMatch(/[0-9a-f]{64}|ACV-/);
  });

  it('the event payload is valid for the contract and has no hash', () => {
    const payload = integrityEventPayload(verdict);
    expect(payload).toEqual({ ok: false, rows: 120, headSeq: 120, brokenAtSeq: 57, reason: 'prev_hash_mismatch', newestBrokenAtSeq: 90, brokenRows: 3 });
    expect(auditIntegrityCheckedV1.shape.payload.safeParse(payload).success).toBe(true);
    expect(JSON.stringify(payload)).not.toMatch(/[0-9a-f]{64}/);
  });

  it('a passed check has no broken row and no reason in the event, and an empty chain has a null head', () => {
    const ok = integrityEventPayload({ ok: true, rows: 0, headSeq: null, headHash: null, brokenAtSeq: null, reason: null, newestBrokenAtSeq: null, brokenRows: 0 });
    expect(ok).toEqual({ ok: true, rows: 0, headSeq: null, brokenAtSeq: null, reason: null });
    expect(auditIntegrityCheckedV1.shape.payload.safeParse(ok).success).toBe(true);
  });
});
