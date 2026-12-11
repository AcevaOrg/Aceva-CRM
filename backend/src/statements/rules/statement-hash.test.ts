import { describe, expect, it } from 'vitest';
import type { FinancialStatementCheckView, FinancialStatementSectionView } from '@aceva/contracts';
import { canonicalJson, contentHash, figuresFingerprint, integrityOf, sha256Hex, verifySnapshot, type StatementHashInput as ReadonlyHashInput, type StoredStatement } from './statement-hash';
import { GOLDEN_WINDOWS } from './golden-fixtures';
import { goldenStatementView } from './statement-view.testkit';

/** The hash input with arrays a test may change (the production type takes read-only arrays). */
type StatementHashInput = Omit<ReadonlyHashInput, 'sections' | 'checks'> & { sections: FinancialStatementSectionView[]; checks: FinancialStatementCheckView[] };

const input: StatementHashInput = {
  type: 'balance-sheet',
  from: '2026-11-01',
  to: '2026-11-30',
  financeYearStartMonth: 7,
  sections: [
    {
      title: 'Assets',
      lines: [
        { key: 'acc:a', code: '1100', label: 'Bank', depth: 0, amount: '100.00' },
        { key: 'total:assets', label: 'Total assets', depth: 0, amount: '100.00', isTotal: true },
      ],
    },
  ],
  checks: [{ label: 'Assets must equal liabilities plus equity', left: { label: 'Total assets', amount: '100.00' }, right: { label: 'Liabilities + equity', amount: '100.00' }, pass: true }],
};

/** The same value with the keys of every object in the opposite order (what jsonb or another writer could produce). */
function reverseKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reverseKeys) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).reverse().map(([k, v]) => [k, reverseKeys(v)])) as T;
  }
  return value;
}

const stored = (i: StatementHashInput, sha = contentHash(i)): StoredStatement => ({
  type: i.type,
  from: i.from,
  to: i.to,
  financeYearStartMonth: i.financeYearStartMonth,
  content: { sections: i.sections, checks: i.checks },
  contentSha256: sha,
});

describe('canonicalJson', () => {
  it('sorts the keys at every level and writes no spaces', () => {
    expect(canonicalJson({ b: 1, a: { d: true, c: null }, e: [{ z: 'x', y: 'w' }] })).toBe('{"a":{"c":null,"d":true},"b":1,"e":[{"y":"w","z":"x"}]}');
  });

  it('keeps the order of an array', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalJson(['b', 'a'])).toBe('["b","a"]');
  });

  it('leaves out an undefined property, keeps null', () => {
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
    expect(canonicalJson({ a: undefined })).toBe('{}');
  });

  it('writes strings as JSON strings (quotes, backslashes, line breaks and non-ASCII text are escaped the same way every time)', () => {
    expect(canonicalJson('say "hi"\\\n')).toBe('"say \\"hi\\"\\\\\\n"');
    expect(canonicalJson({ 'k"ey': 'café €' })).toBe('{"k\\"ey":"café €"}');
  });

  it('writes whole numbers, booleans and null', () => {
    expect(canonicalJson(0)).toBe('0');
    expect(canonicalJson(-12)).toBe('-12');
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson(false)).toBe('false');
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson({})).toBe('{}');
    expect(canonicalJson([])).toBe('[]');
  });

  it('refuses what cannot be written the same on every machine: fractions, NaN, infinity, bigint, functions, undefined in an array', () => {
    expect(() => canonicalJson(1.5)).toThrow(TypeError);
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalJson(2 ** 60)).toThrow(TypeError);
    expect(() => canonicalJson(10n as never)).toThrow(TypeError);
    expect(() => canonicalJson((() => 1) as never)).toThrow(TypeError);
    expect(() => canonicalJson([undefined] as never)).toThrow(TypeError);
    expect(() => canonicalJson({ amount: 1250.5 } as never)).toThrow(TypeError);
  });
});

describe('sha256Hex', () => {
  it('matches the standard SHA-256 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('contentHash (design 4.15)', () => {
  it('is the SHA-256 of the canonical JSON of the six fields (a known answer, worked by hand)', () => {
    const canonical =
      '{"checks":[{"label":"Assets must equal liabilities plus equity","left":{"amount":"100.00","label":"Total assets"},"pass":true,"right":{"amount":"100.00","label":"Liabilities + equity"}}],' +
      '"financeYearStartMonth":7,"from":"2026-11-01","sections":[{"lines":[{"amount":"100.00","code":"1100","depth":0,"key":"acc:a","label":"Bank"},' +
      '{"amount":"100.00","depth":0,"isTotal":true,"key":"total:assets","label":"Total assets"}],"title":"Assets"}],"to":"2026-11-30","type":"balance-sheet"}';
    expect(contentHash(input)).toBe(sha256Hex(canonical));
    expect(contentHash(input)).toBe('025d22d1a48af5a52222886243d2eba6f2e6d7db7984cab4e686fcdb038412e0');
  });

  it('is 64 lowercase hex characters', () => {
    expect(contentHash(input)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is stable: the same content gives the same hash every time', () => {
    expect(contentHash(input)).toBe(contentHash(structuredClone(input)));
  });

  it('is the same whatever the order of the keys, at every level', () => {
    expect(contentHash(reverseKeys(input))).toBe(contentHash(input));
    expect(contentHash(JSON.parse(JSON.stringify(reverseKeys(input))))).toBe(contentHash(input));
  });

  it('an absent optional field and one that is undefined are the same content', () => {
    const withUndefined = structuredClone(input);
    withUndefined.sections[0].lines[0].note = undefined;
    withUndefined.sections[0].lines[0].accountId = undefined;
    expect(contentHash(withUndefined)).toBe(contentHash(input));
  });

  it('changes when any one amount changes, even by a cent', () => {
    for (const edit of [
      (i: StatementHashInput) => (i.sections[0].lines[0].amount = '100.01'),
      (i: StatementHashInput) => (i.sections[0].lines[1].amount = '99.99'),
      (i: StatementHashInput) => (i.checks[0].left.amount = '100.01'),
      (i: StatementHashInput) => (i.checks[0].right.amount = '-100.00'),
    ]) {
      const changed = structuredClone(input);
      edit(changed);
      expect(contentHash(changed)).not.toBe(contentHash(input));
    }
  });

  it('changes when anything else in the content changes: a label, a code, a key, depth, a flag, a check result, a section title', () => {
    const edits: Array<(i: StatementHashInput) => void> = [
      (i) => (i.sections[0].lines[0].label = 'Bank account'),
      (i) => (i.sections[0].lines[0].code = '1101'),
      (i) => (i.sections[0].lines[0].key = 'acc:b'),
      (i) => (i.sections[0].lines[0].depth = 1),
      (i) => (i.sections[0].lines[1].isTotal = undefined),
      (i) => (i.sections[0].lines[0].note = 'USD 1,000.00'),
      (i) => (i.checks[0].pass = false),
      (i) => (i.checks[0].label = 'Another label'),
      (i) => (i.checks[0].left.label = 'Assets'),
      (i) => (i.sections[0].title = 'Asset'),
      (i) => i.sections.push({ title: 'Liabilities', lines: [] }),
      (i) => i.checks.push({ label: 'x', left: { label: 'l', amount: '0.00' }, right: { label: 'r', amount: '0.00' }, pass: true }),
      (i) => i.sections[0].lines.reverse(),
    ];
    const hashes = new Set([contentHash(input)]);
    for (const edit of edits) {
      const changed = structuredClone(input);
      edit(changed);
      hashes.add(contentHash(changed));
    }
    expect(hashes.size).toBe(edits.length + 1); // every edit gave its own hash
  });

  it('changes with the type, the dates and the finance-year start month (the split of profit never changes after a close)', () => {
    const base = contentHash(input);
    expect(contentHash({ ...input, type: 'income' })).not.toBe(base);
    expect(contentHash({ ...input, from: '2026-11-02' })).not.toBe(base);
    expect(contentHash({ ...input, to: '2026-11-29' })).not.toBe(base);
    expect(contentHash({ ...input, financeYearStartMonth: 1 })).not.toBe(base);
  });

  it('does not cover warnings, generatedAt or any other property of a view passed in', () => {
    const view = { ...input, warnings: [{ code: 'unmapped_account', message: 'x' }], generatedAt: '2027-01-12T09:05:00.000Z', currency: 'PKR', status: 'draft' };
    expect(contentHash(view as StatementHashInput)).toBe(contentHash(input));
  });

  it('every golden line gives its own hash when changed by one cent', () => {
    const golden = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);
    const as = (): StatementHashInput => ({ type: 'balance-sheet', from: golden.from, to: golden.to, financeYearStartMonth: 7, sections: structuredClone(golden.sections), checks: structuredClone(golden.checks) });
    const original = contentHash(as());
    expect(contentHash(as())).toBe(original);
    const hashes = new Set<string>([original]);
    let lines = 0;
    golden.sections.forEach((section, s) => {
      section.lines.forEach((line, l) => {
        const changed = as();
        changed.sections[s].lines[l].amount = (Number(line.amount) + 0.01).toFixed(2);
        hashes.add(contentHash(changed));
        lines += 1;
      });
    });
    expect(lines).toBeGreaterThan(10);
    expect(hashes.size).toBe(lines + 1);
  });
});

describe('verifySnapshot', () => {
  it('is true for stored content that still hashes to the stored SHA-256', () => {
    expect(verifySnapshot(stored(input))).toBe(true);
  });

  it('is true after the content went through a jsonb-like round trip that reordered the keys', () => {
    const row = stored(input);
    row.content = JSON.parse(JSON.stringify(reverseKeys(row.content)));
    expect(verifySnapshot(row)).toBe(true);
  });

  it('is false when one stored amount was changed', () => {
    const row = stored(input);
    row.content = structuredClone(row.content);
    row.content.sections[0].lines[0].amount = '100.01';
    expect(verifySnapshot(row)).toBe(false);
  });

  it('is false when a check result or label was changed', () => {
    const row = stored(input);
    row.content = structuredClone(row.content);
    row.content.checks[0].pass = false;
    expect(verifySnapshot(row)).toBe(false);
  });

  it('is false when the stored hash was changed by one character, or written in capitals', () => {
    const good = contentHash(input);
    expect(verifySnapshot(stored(input, `${good.slice(0, 63)}${good[63] === '0' ? '1' : '0'}`))).toBe(false);
    expect(verifySnapshot(stored(input, good.toUpperCase()))).toBe(false);
    expect(verifySnapshot(stored(input, ''))).toBe(false);
  });

  it('is false when the type, the dates or the stored finance-year start month no longer match', () => {
    const row = stored(input);
    expect(verifySnapshot({ ...row, type: 'income' })).toBe(false);
    expect(verifySnapshot({ ...row, from: '2026-11-02' })).toBe(false);
    expect(verifySnapshot({ ...row, to: '2026-12-01' })).toBe(false);
    expect(verifySnapshot({ ...row, financeYearStartMonth: 1 })).toBe(false);
  });
});

describe('integrityOf', () => {
  it('a snapshot that verifies and still matches the live books', () => {
    expect(integrityOf(stored(input), input)).toEqual({ sha256: contentHash(input), verified: true, liveMatches: true });
  });

  it('liveMatches is false when the books changed after the close', () => {
    const live = structuredClone(input);
    live.sections[0].lines[0].amount = '150.00';
    expect(integrityOf(stored(input), live)).toEqual({ sha256: contentHash(input), verified: true, liveMatches: false });
  });

  it('liveMatches is null when the live statement was not recomputed', () => {
    expect(integrityOf(stored(input), null)).toEqual({ sha256: contentHash(input), verified: true, liveMatches: null });
  });

  it('verified is false for tampered stored content, and the stored hash is what is reported', () => {
    const row = stored(input);
    row.content = structuredClone(row.content);
    row.content.sections[0].lines[1].amount = '1.00';
    expect(integrityOf(row, input)).toEqual({ sha256: row.contentSha256, verified: false, liveMatches: true });
  });

  it('a renamed account does not turn liveMatches false (the full hash still differs, the figures do not)', () => {
    const live = structuredClone(input);
    live.sections[0].lines[0].label = 'Operating bank account';
    live.sections[0].lines[0].code = '1101';
    live.sections[0].lines[0].note = 'renamed';
    expect(contentHash(live)).not.toBe(contentHash(input));
    expect(integrityOf(stored(input), live)).toEqual({ sha256: contentHash(input), verified: true, liveMatches: true });
  });

  it('a changed depth, section title, heading or roll-up line does not turn liveMatches false', () => {
    const base = structuredClone(input);
    base.sections[0].lines.unshift({ key: 'hdr:x', label: 'Current assets', depth: 0, amount: '' });
    base.sections[0].lines.push({ key: 'sub:x', label: 'Total current assets', depth: 0, amount: '100.00', isSubtotal: true });
    const live = structuredClone(base);
    live.sections[0].title = 'Assets (all)';
    live.sections[0].lines[1].depth = 2;
    live.sections[0].lines = live.sections[0].lines.filter((l) => !l.key.startsWith('hdr:') && !l.key.startsWith('sub:'));
    live.sections[0].lines[0].label = 'Bank';
    expect(integrityOf(stored(base), live).liveMatches).toBe(true);
  });

  it('a changed amount of an account line turns liveMatches false, even by a cent', () => {
    const row = structuredClone(input);
    row.sections[0].lines[0].accountId = '11111111-1111-4111-8111-111111111111';
    const live = structuredClone(row);
    live.sections[0].lines[0].amount = '100.01';
    expect(integrityOf(stored(row), live)).toMatchObject({ verified: true, liveMatches: false });
    live.sections[0].lines[0].amount = '100.00';
    expect(integrityOf(stored(row), live).liveMatches).toBe(true);
  });

  it('an amount moved to another account turns liveMatches false even when the total is the same', () => {
    const row: StatementHashInput = structuredClone(input);
    row.sections[0].lines = [
      { key: 'acc:a', accountId: '11111111-1111-4111-8111-111111111111', code: '1100', label: 'Bank', depth: 0, amount: '60.00' },
      { key: 'acc:b', accountId: '22222222-2222-4222-8222-222222222222', code: '1110', label: 'Cash', depth: 0, amount: '40.00' },
      { key: 'total:assets', label: 'Total assets', depth: 0, amount: '100.00', isTotal: true },
    ];
    const live = structuredClone(row);
    live.sections[0].lines[0].amount = '40.00';
    live.sections[0].lines[1].amount = '60.00';
    expect(integrityOf(stored(row), live).liveMatches).toBe(false);
  });

  it('a changed amount of a line that belongs to no account (such as a dividend line) turns liveMatches false', () => {
    const row: StatementHashInput = structuredClone(input);
    row.sections[0].lines = [
      { key: 'eq:shares', label: 'Shares issued', depth: 1, amount: '70.00' },
      { key: 'eq:div', label: 'Dividends', depth: 1, amount: '-30.00' },
      { key: 'eq:close', label: 'Equity at the end of the period', depth: 0, amount: '40.00', isTotal: true },
    ];
    const live = structuredClone(row);
    live.sections[0].lines[0].amount = '80.00';
    live.sections[0].lines[1].amount = '-40.00';
    expect(integrityOf(stored(row), live).liveMatches).toBe(false);
  });

  it('a changed check amount or pass flag turns liveMatches false; a changed check label does not', () => {
    const live = structuredClone(input);
    live.checks[0].left.amount = '100.01';
    expect(integrityOf(stored(input), live).liveMatches).toBe(false);
    const flipped = structuredClone(input);
    flipped.checks[0].pass = false;
    expect(integrityOf(stored(input), flipped).liveMatches).toBe(false);
    const relabelled = structuredClone(input);
    relabelled.checks[0].label = 'Another label';
    relabelled.checks[0].left.label = 'Assets';
    expect(integrityOf(stored(input), relabelled).liveMatches).toBe(true);
  });
});

describe('figuresFingerprint', () => {
  it('is 64 lowercase hex characters and the same whatever the order of the lines or the keys', () => {
    const a: StatementHashInput = structuredClone(input);
    a.sections[0].lines = [
      { key: 'acc:a', accountId: '11111111-1111-4111-8111-111111111111', label: 'A', depth: 0, amount: '1.00' },
      { key: 'acc:b', accountId: '22222222-2222-4222-8222-222222222222', label: 'B', depth: 0, amount: '2.00' },
    ];
    const b = reverseKeys(structuredClone(a));
    b.sections[0].lines.reverse();
    expect(figuresFingerprint(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(figuresFingerprint(b)).toBe(figuresFingerprint(a));
  });

  it('does not read the stored hash, the type, the dates or the finance-year start month', () => {
    const other: StatementHashInput = { ...input, financeYearStartMonth: 1, from: '2026-01-01', type: 'income' };
    expect(figuresFingerprint({ sections: input.sections, checks: input.checks })).toBe(figuresFingerprint(input));
    expect(figuresFingerprint(other)).toBe(figuresFingerprint(input));
  });

  it('every golden balance-sheet account line changes it when moved by one cent, and a rename of every line changes nothing', () => {
    const golden = goldenStatementView('balance-sheet', GOLDEN_WINDOWS.julAug);
    const as = () => ({ sections: structuredClone(golden.sections), checks: structuredClone(golden.checks) });
    const original = figuresFingerprint(as());
    const renamed = as();
    for (const section of renamed.sections) for (const line of section.lines) line.label = `${line.label} (renamed)`;
    expect(figuresFingerprint(renamed)).toBe(original);
    const seen = new Set<string>([original]);
    let moved = 0;
    golden.sections.forEach((section, s) => {
      section.lines.forEach((line, l) => {
        if (!line.accountId) return;
        const changed = as();
        changed.sections[s].lines[l].amount = (Number(line.amount) + 0.01).toFixed(2);
        seen.add(figuresFingerprint(changed));
        moved += 1;
      });
    });
    expect(moved).toBeGreaterThan(5);
    expect(seen.size).toBe(moved + 1);
  });
});
