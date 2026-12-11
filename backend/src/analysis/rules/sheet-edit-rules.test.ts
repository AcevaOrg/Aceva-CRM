import { describe, expect, it } from 'vitest';
import { dec, sum } from '../../common/money';
import {
  CORRECTION_REASON_MAX,
  CORRECTION_REASON_MIN,
  EDITABLE_LINE_FIELDS,
  NEEDS_COMPOSER_MESSAGE,
  SHEET_MAX_DESCRIPTION,
  applyLineEdits,
  assertBalanced,
  assertCorrectable,
  assertCorrectionOrder,
  assertDraftEditable,
  assertPeriodOpen,
  balanceProblem,
  correctionOrderProblem,
  defaultCorrectionReason,
  planCorrection,
  type CorrectableEntry,
  type EntryLineFacts,
  type LineChange,
  type LineEdit,
} from './sheet-edit-rules';
import { SheetRuleError } from './sheet-rule-error';

function thrown(fn: () => unknown): SheetRuleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SheetRuleError);
    return error as SheetRuleError;
  }
  throw new Error('expected an error');
}

/** Design Example C: JE-2026-0042, posted 3 Nov, manual: Dr 5300 Software 15,000.00 / Cr 1100 Bank 15,000.00, "Internet top-up". */
const L1: EntryLineFacts = { id: 'l1', lineNo: 1, accountId: 'acc-5300', description: null, debit: '15000.00', credit: '0.00', baseDebit: '15000.00', baseCredit: '0.00', partyId: null, employeeId: null };
const L2: EntryLineFacts = { id: 'l2', lineNo: 2, accountId: 'acc-1100', description: null, debit: '0.00', credit: '15000.00', baseDebit: '0.00', baseCredit: '15000.00', partyId: null, employeeId: null };
const TWO_LINES = { lines: [L1, L2] };

const THREE_LINES = {
  lines: [
    { id: 'a', lineNo: 1, accountId: 'acc-5200', description: 'Ads', debit: '42000.00', credit: '0.00' },
    { id: 'b', lineNo: 2, accountId: 'acc-2100', description: null, debit: '0.00', credit: '40000.00' },
    { id: 'c', lineNo: 3, accountId: 'acc-2200', description: null, debit: '0.00', credit: '2000.00' },
  ] as EntryLineFacts[],
};

function entry(overrides: Partial<CorrectableEntry> = {}): CorrectableEntry {
  return {
    id: 'e42',
    number: 'JE-2026-0042',
    status: 'posted',
    source: 'manual',
    description: 'Internet top-up',
    currency: 'PKR',
    exchangeRate: '1.000000',
    projectId: null,
    lines: [L1, L2],
    reversedBy: null,
    correctedBy: null,
    ...overrides,
  };
}

const edit = (partial: Partial<LineEdit> & { lineId: string }): LineEdit => partial;

/* ------------------------------------------------------------------ applyLineEdits */

describe('applyLineEdits: the table of design 4.5', () => {
  it('description only: that line description changes and nothing else', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'Broadband top-up' })]);
    expect(r.changes).toEqual([{ lineNo: 1, field: 'description', from: '', to: 'Broadband top-up' }]);
    expect(r.mirrored).toBe(false);
    expect(r.lines[0]).toMatchObject({ lineNo: 1, accountId: 'acc-5300', description: 'Broadband top-up', debit: '15000.00', credit: '0.00' });
    expect(r.lines[1]).toMatchObject({ lineNo: 2, accountId: 'acc-1100', description: null, debit: '0.00', credit: '15000.00' });
  });

  it('a description is trimmed, and replaces an old one (the old text is the "from")', () => {
    const r = applyLineEdits({ lines: [{ ...L1, description: 'Old text' }, L2] }, [edit({ lineId: 'l1', description: '  New text  ' })]);
    expect(r.changes).toEqual([{ lineNo: 1, field: 'description', from: 'Old text', to: 'New text' }]);
    expect(r.lines[0].description).toBe('New text');
  });

  it('an empty or null description clears it', () => {
    const entryWithText = { lines: [{ ...L1, description: 'Old text' }, L2] };
    expect(applyLineEdits(entryWithText, [edit({ lineId: 'l1', description: '' })]).lines[0].description).toBeNull();
    expect(applyLineEdits(entryWithText, [edit({ lineId: 'l1', description: null })]).lines[0].description).toBeNull();
    expect(applyLineEdits(entryWithText, [edit({ lineId: 'l1', description: '   ' })]).changes).toEqual([{ lineNo: 1, field: 'description', from: 'Old text', to: '' }]);
  });

  it('Example C: the Debit of line 1 becomes 12500.00 and the credit of line 2 follows, so the entry still balances', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500.00' })]);
    expect(r.changes).toEqual([{ lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' }]);
    expect(r.mirrored).toBe(true);
    expect(r.lines).toEqual([
      { lineNo: 1, accountId: 'acc-5300', description: null, debit: '12500.00', credit: '0.00', partyId: null, employeeId: null },
      { lineNo: 2, accountId: 'acc-1100', description: null, debit: '0.00', credit: '12500.00', partyId: null, employeeId: null },
    ]);
    expect(balanceProblem(r.lines)).toBeNull();
  });

  it('the credit of the credit line works the same way, the debit line follows', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l2', credit: '9000' })]);
    expect(r.changes).toEqual([{ lineNo: 2, field: 'credit', from: '15000.00', to: '9000.00' }]);
    expect(r.lines.map((l) => [l.debit, l.credit])).toEqual([['9000.00', '0.00'], ['0.00', '9000.00']]);
  });

  it('amounts may be written 12500, 12500.5 or 12500.50 and a number is accepted too', () => {
    expect(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500' })]).lines[0].debit).toBe('12500.00');
    expect(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500.5' })]).lines[0].debit).toBe('12500.50');
    expect(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: 12500.5 })]).lines[0].debit).toBe('12500.50');
    expect(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: ' 0012500.50 ' })]).lines[0].debit).toBe('12500.50');
  });

  it('the largest amount the column holds (12 whole digits) is accepted', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '999999999999.99' })]);
    expect(r.lines.map((l) => [l.debit, l.credit])).toEqual([['999999999999.99', '0.00'], ['0.00', '999999999999.99']]);
  });

  it('amounts are in the ENTRY currency (a USD entry is edited in USD) and the other fields are carried', () => {
    const usd = { lines: [{ ...L1, partyId: 'p1', employeeId: 'emp1', debit: '100.00', baseDebit: '28100.00' }, { ...L2, partyId: 'p2', credit: '100.00', baseCredit: '28100.00' }] };
    const r = applyLineEdits(usd, [edit({ lineId: 'l1', debit: '120.50' })]);
    expect(r.lines).toEqual([
      { lineNo: 1, accountId: 'acc-5300', description: null, debit: '120.50', credit: '0.00', partyId: 'p1', employeeId: 'emp1' },
      { lineNo: 2, accountId: 'acc-1100', description: null, debit: '0.00', credit: '120.50', partyId: 'p2', employeeId: null },
    ]);
    expect(r.lines[0]).not.toHaveProperty('baseDebit'); // the PKR amounts are worked out again by the normal rule
  });
});

describe('applyLineEdits: wrong side and invalid amounts', () => {
  it('an amount typed on the wrong side (a credit on a debit line) is 400 wrong_side', () => {
    const error = thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', credit: '100.00' })]));
    expect(error.status).toBe(400);
    expect(error.code).toBe('wrong_side');
    expect(error.message).toBe('Line 1 is a debit line: change its debit, not its credit');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l2', debit: '100.00' })])).message).toBe('Line 2 is a credit line: change its credit, not its debit');
  });

  it('a wrong-side amount is refused even when the right side is given too', () => {
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500', credit: '12500' })])).code).toBe('wrong_side');
  });

  it('a zero or empty value on the other side is just the grid sending both columns', () => {
    for (const other of ['0', '0.00', '', '  ', null, undefined, 0, '000.0']) {
      const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500.00', credit: other })]);
      expect(r.lines[0].debit).toBe('12500.00');
    }
  });

  it('an amount that is not positive, has more than 2 decimals or is not a plain number is 400 invalid_line', () => {
    for (const bad of ['-5', '-0.01', '12.345', '1,250.00', '1e3', '1E3', 'abc', '12 500', '+12', '12.', '.5', '٣٠٠', '12500.00 PKR', '0x10', 'NaN', 'Infinity', '--1', '1_000']) {
      const error = thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: bad })]));
      expect(error.status).toBe(400);
      expect(error.code).toBe('invalid_line');
    }
  });

  it('a number that is not finite or not positive is invalid_line', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5, 1e21, 1.005]) {
      expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: bad })])).code).toBe('invalid_line');
    }
  });

  it('zero on the line\'s own side is invalid_line ("more than zero"), not silently ignored', () => {
    for (const zero of ['0', '0.00', 0]) {
      const error = thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: zero })]));
      expect(error.code).toBe('invalid_line');
      expect(error.message).toBe('Line 1: an amount must be more than zero');
    }
  });

  it('more than 12 whole digits is invalid_line (the column is numeric(14,2))', () => {
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '1000000000000.00' })])).message).toBe('Line 1: the amount is too large');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '9'.repeat(5000) })])).code).toBe('invalid_line');
  });

  it('a value that is not text or a number (an object, a list, a boolean) is invalid_line', () => {
    for (const bad of [{ $gt: 1 }, ['12500'], true]) {
      expect(thrown(() => applyLineEdits(TWO_LINES, [{ lineId: 'l1', debit: bad as unknown as string }])).code).toBe('invalid_line');
    }
  });

  it('an edit with nothing to change (no description, no amount) is invalid_line', () => {
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1' })])).message).toBe('Line 1: give a description, a debit or a credit to change');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '' })])).code).toBe('invalid_line');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: null, credit: null })])).code).toBe('invalid_line');
  });
});

describe('applyLineEdits: descriptions', () => {
  it('300 characters are fine, 301 are not', () => {
    expect(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'x'.repeat(SHEET_MAX_DESCRIPTION) })]).lines[0].description).toHaveLength(300);
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'x'.repeat(301) })])).code).toBe('invalid_line');
  });

  it('300 emoji are fine (counted as characters, not code units), 301 are not', () => {
    expect([...(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: '😀'.repeat(300) })]).lines[0].description ?? '')]).toHaveLength(300);
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: '😀'.repeat(301) })])).code).toBe('invalid_line');
  });

  it('a huge description (a million characters) is refused quickly', () => {
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'y'.repeat(1_000_000) })])).code).toBe('invalid_line');
  });

  it('a control character such as NUL is refused (the database cannot store it)', () => {
    for (const bad of ['a\u0000b', 'tab\there', 'line\nbreak', '\u0085']) {
      expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: bad })])).code).toBe('invalid_line');
    }
  });

  it('unicode text is kept, and formula-looking text is kept as typed (the file export neutralises it, not this rule)', () => {
    expect(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'Café اردو 日本語 😀' })]).lines[0].description).toBe('Café اردو 日本語 😀');
    expect(applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: '=HYPERLINK("http://evil")' })]).lines[0].description).toBe('=HYPERLINK("http://evil")');
  });

  it('a description that is not text is invalid_line', () => {
    expect(thrown(() => applyLineEdits(TWO_LINES, [{ lineId: 'l1', description: 5 as unknown as string }])).code).toBe('invalid_line');
    expect(thrown(() => applyLineEdits(TWO_LINES, [{ lineId: 'l1', description: { x: 1 } as unknown as string }])).code).toBe('invalid_line');
  });
});

describe('applyLineEdits: three or more lines', () => {
  it('an amount change is 400 needs_composer with the words of the design', () => {
    const error = thrown(() => applyLineEdits(THREE_LINES, [edit({ lineId: 'a', debit: '41000.00' })]));
    expect(error.status).toBe(400);
    expect(error.code).toBe('needs_composer');
    expect(error.message).toBe('This entry has more than two lines. Open it, reverse it and enter the corrected entry');
    expect(error.message).toBe(NEEDS_COMPOSER_MESSAGE);
    expect(thrown(() => applyLineEdits(THREE_LINES, [edit({ lineId: 'c', credit: '1500.00' })])).code).toBe('needs_composer');
  });

  it('a description change is fine on any number of lines', () => {
    const r = applyLineEdits(THREE_LINES, [edit({ lineId: 'b', description: 'Harbor ads payable' })]);
    expect(r.changes).toEqual([{ lineNo: 2, field: 'description', from: '', to: 'Harbor ads payable' }]);
    expect(r.lines.map((l) => l.debit)).toEqual(['42000.00', '0.00', '0.00']);
    expect(r.mirrored).toBe(false);
  });

  it('an amount that equals the old one is no_change, not needs_composer', () => {
    expect(thrown(() => applyLineEdits(THREE_LINES, [edit({ lineId: 'a', debit: '42000' })])).code).toBe('no_change');
  });

  it('a one-line or a two-debit entry cannot be mirrored: needs_composer', () => {
    expect(thrown(() => applyLineEdits({ lines: [L1] }, [edit({ lineId: 'l1', debit: '1.00' })])).code).toBe('needs_composer');
    const twoDebits = { lines: [L1, { ...L2, debit: '15000.00', credit: '0.00' }] };
    expect(thrown(() => applyLineEdits(twoDebits, [edit({ lineId: 'l1', debit: '1.00' })])).code).toBe('needs_composer');
  });
});

describe('applyLineEdits: no_change and several edits', () => {
  it('the new value equals the old: 400 no_change', () => {
    const error = thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '15000.00' })]));
    expect(error.status).toBe(400);
    expect(error.code).toBe('no_change');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '15000' })])).code).toBe('no_change');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l2', credit: '15000.0' })])).code).toBe('no_change');
    expect(thrown(() => applyLineEdits({ lines: [{ ...L1, description: 'Same' }, L2] }, [edit({ lineId: 'l1', description: ' Same ' })])).code).toBe('no_change');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: '' })])).code).toBe('no_change'); // already empty
  });

  it('several lines edited in one request: each is applied', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'Software' }), edit({ lineId: 'l2', description: 'Bank' })]);
    expect(r.changes).toEqual([
      { lineNo: 1, field: 'description', from: '', to: 'Software' },
      { lineNo: 2, field: 'description', from: '', to: 'Bank' },
    ]);
  });

  it('both sides named with the same new amount is fine and lists both changes', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500.00' }), edit({ lineId: 'l2', credit: '12500' })]);
    expect(r.changes).toEqual([
      { lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' },
      { lineNo: 2, field: 'credit', from: '15000.00', to: '12500.00' },
    ]);
    expect(r.lines.map((l) => [l.debit, l.credit])).toEqual([['12500.00', '0.00'], ['0.00', '12500.00']]);
  });

  it('two different amounts on a two-line entry cannot balance: 400 unbalanced_entry', () => {
    const error = thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500.00' }), edit({ lineId: 'l2', credit: '13000.00' })]));
    expect(error.status).toBe(400);
    expect(error.code).toBe('unbalanced_entry');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', debit: '12500.00' }), edit({ lineId: 'l2', credit: '15000.00' })])).code).toBe('unbalanced_entry');
  });

  it('a value equal to the old one beside a real change is skipped (no_change is for a request that changes nothing)', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: '', debit: '12500.00' })]);
    expect(r.changes).toEqual([{ lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' }]);
  });

  it('a description change and an amount change together', () => {
    const r = applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'Fibre', debit: '12500.00' })]);
    expect(r.changes).toEqual([
      { lineNo: 1, field: 'description', from: '', to: 'Fibre' },
      { lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' },
    ]);
  });

  it('an unknown line, the same line twice, no edits and more than 10 edits are 400 invalid_line', () => {
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'nope', description: 'x' })])).code).toBe('invalid_line');
    expect(thrown(() => applyLineEdits(TWO_LINES, [edit({ lineId: 'l1', description: 'x' }), edit({ lineId: 'l1', description: 'y' })])).code).toBe('invalid_line');
    expect(thrown(() => applyLineEdits(TWO_LINES, [])).code).toBe('invalid_line');
    const many = Array.from({ length: 11 }, () => edit({ lineId: 'l1', description: 'x' }));
    expect(thrown(() => applyLineEdits(TWO_LINES, many)).code).toBe('invalid_line');
  });

  it('ten edits are allowed (ten different lines)', () => {
    const lines: EntryLineFacts[] = Array.from({ length: 10 }, (_, i) => ({ id: `x${i}`, lineNo: i + 1, accountId: `acc-${i}`, description: null, debit: i < 5 ? '10.00' : '0.00', credit: i < 5 ? '0.00' : '10.00' }));
    const r = applyLineEdits({ lines }, lines.map((l) => edit({ lineId: l.id, description: `line ${l.lineNo}` })));
    expect(r.changes).toHaveLength(10);
  });

  it('the input is never changed, and lines come back in line order whatever order they arrived in', () => {
    const input = { lines: [L2, L1] };
    const copy = JSON.parse(JSON.stringify(input));
    const r = applyLineEdits(input, [edit({ lineId: 'l1', debit: '12500.00' })]);
    expect(input).toEqual(copy);
    expect(r.lines.map((l) => l.lineNo)).toEqual([1, 2]);
  });

  it('only description, debit and credit are editable fields', () => {
    expect([...EDITABLE_LINE_FIELDS]).toEqual(['description', 'debit', 'credit']);
  });
});

/* ------------------------------------------------------------------ balanceProblem */

describe('balanceProblem and assertBalanced', () => {
  it('a balanced entry has no problem', () => {
    expect(balanceProblem([{ debit: '10.00', credit: '0.00' }, { debit: '0.00', credit: '10.00' }])).toBeNull();
    expect(() => assertBalanced([{ debit: '10.00', credit: '0.00' }, { debit: '0.00', credit: '10.00' }])).not.toThrow();
  });

  it('one line, a line with both sides, a zero line, a negative line, three decimals: not valid', () => {
    expect(balanceProblem([{ debit: '10.00', credit: '0.00' }])).toEqual({ code: 'unbalanced_entry', message: 'An entry needs at least two lines' });
    expect(balanceProblem([{ debit: '10.00', credit: '10.00' }, { debit: '0.00', credit: '10.00' }])?.code).toBe('invalid_line');
    expect(balanceProblem([{ debit: '0.00', credit: '0.00' }, { debit: '0.00', credit: '10.00' }])?.code).toBe('invalid_line');
    expect(balanceProblem([{ debit: '-10.00', credit: '0.00' }, { debit: '0.00', credit: '-10.00' }])?.code).toBe('invalid_line');
    expect(balanceProblem([{ debit: '10.005', credit: '0.00' }, { debit: '0.00', credit: '10.005' }])?.message).toBe('Line 1: amounts have at most 2 decimals');
  });

  it('debits that do not equal credits say both totals', () => {
    const problem = balanceProblem([{ debit: '42000.00', credit: '0.00' }, { debit: '0.00', credit: '40000.00' }]);
    expect(problem).toEqual({ code: 'unbalanced_entry', message: 'Total debits (42000.00) must equal total credits (40000.00)' });
    expect(thrown(() => assertBalanced([{ debit: '42000.00', credit: '0.00' }, { debit: '0.00', credit: '40000.00' }])).code).toBe('unbalanced_entry');
  });

  it('a long entry of many lines balances to the paisa', () => {
    const lines = [...Array.from({ length: 50 }, () => ({ debit: '0.01', credit: '0.00' })), { debit: '0.00', credit: '0.50' }];
    expect(balanceProblem(lines)).toBeNull();
  });
});

/* ------------------------------------------------------------------ editing a draft */

describe('assertDraftEditable (endpoint 9)', () => {
  const draft = { number: 'JE-2026-0073', status: 'draft' as const, source: 'manual' as const, makerEmpId: 'ACV-0010' };

  it('the maker edits a manual draft in an open month', () => {
    expect(() => assertDraftEditable(draft, 'ACV-0010', { month: '2026-11', status: 'open' })).not.toThrow();
    expect(() => assertDraftEditable(draft, 'ACV-0010', null)).not.toThrow();
  });

  it('only a draft: 409 invalid_transition', () => {
    for (const status of ['pending_approval', 'posted', 'rejected'] as const) {
      const error = thrown(() => assertDraftEditable({ ...draft, status }, 'ACV-0010', null));
      expect(error.status).toBe(409);
      expect(error.code).toBe('invalid_transition');
    }
  });

  it('only the maker: 403 not_maker', () => {
    const error = thrown(() => assertDraftEditable(draft, 'ACV-0011', null));
    expect(error.status).toBe(403);
    expect(error.code).toBe('not_maker');
    expect(error.message).toBe('Only the person who made this draft can change it');
    expect(thrown(() => assertDraftEditable(draft, 'ACV-0003', null)).code).toBe('not_maker');
  });

  it('only a manual entry: 409 invalid_transition for a system draft', () => {
    const error = thrown(() => assertDraftEditable({ ...draft, source: 'invoice' }, 'ACV-0010', null));
    expect(error.status).toBe(409);
    expect(error.code).toBe('invalid_transition');
    expect(error.message).toBe('An entry created by the system cannot be edited by hand');
  });

  it('a closed month: 409 period_closed; a month waiting for its close approval: 409 period_closing', () => {
    expect(thrown(() => assertDraftEditable(draft, 'ACV-0010', { month: '2026-10', status: 'closed' })).code).toBe('period_closed');
    expect(thrown(() => assertDraftEditable(draft, 'ACV-0010', { month: '2026-10', status: 'closing' })).code).toBe('period_closing');
    expect(thrown(() => assertPeriodOpen({ month: '2026-10', status: 'closed' })).status).toBe(409);
    expect(() => assertPeriodOpen({ month: '2026-11', status: 'open' })).not.toThrow();
  });

  it('the checks run in the order status, maker, source, month', () => {
    expect(thrown(() => assertDraftEditable({ ...draft, status: 'posted', makerEmpId: 'ACV-0001' }, 'ACV-0010', { month: '2026-10', status: 'closed' })).code).toBe('invalid_transition');
    expect(thrown(() => assertDraftEditable({ ...draft, source: 'payroll' }, 'ACV-0011', { month: '2026-10', status: 'closed' })).code).toBe('not_maker');
    expect(thrown(() => assertDraftEditable({ ...draft, source: 'payroll' }, 'ACV-0010', { month: '2026-10', status: 'closed' })).code).toBe('invalid_transition');
  });
});

/* ------------------------------------------------------------------ assertCorrectable */

describe('assertCorrectable: which posted entries can be corrected', () => {
  it('a posted manual entry with no reversal and no correction', () => {
    expect(() => assertCorrectable(entry())).not.toThrow();
  });

  it('only a posted entry: 409 invalid_transition', () => {
    for (const status of ['draft', 'pending_approval', 'rejected'] as const) {
      expect(thrown(() => assertCorrectable(entry({ status }))).code).toBe('invalid_transition');
    }
  });

  it('a system entry is 409 not_correctable and the words name where it was made', () => {
    const cases: Record<string, string> = {
      invoice: 'an invoice',
      bill: 'a bill',
      payment: 'a payment',
      transfer: 'a transfer',
      payroll: 'payroll',
      payroll_payment: 'a payroll payment',
      advance: 'a salary advance',
      revaluation: 'a revaluation',
      opening: 'an opening balance',
    };
    for (const [source, phrase] of Object.entries(cases)) {
      const error = thrown(() => assertCorrectable(entry({ source: source as CorrectableEntry['source'] })));
      expect(error.status).toBe(409);
      expect(error.code).toBe('not_correctable');
      expect(error.message).toBe(`JE-2026-0042 was made from ${phrase}, so it cannot be corrected here. Correct it where it was made`);
      expect(error.extra).toEqual({ source });
    }
  });

  it('a reversal cannot be corrected', () => {
    const error = thrown(() => assertCorrectable(entry({ source: 'reversal' })));
    expect(error.code).toBe('not_correctable');
    expect(error.message).toBe('JE-2026-0042 is a reversal, so it cannot be corrected. Make a new entry');
  });

  it('a live corrected copy: 409 already_corrected naming it', () => {
    const error = thrown(() => assertCorrectable(entry({ correctedBy: { number: 'JE-2026-0072', status: 'draft' } })));
    expect(error.status).toBe(409);
    expect(error.code).toBe('already_corrected');
    expect(error.message).toBe('JE-2026-0042 is already being corrected by JE-2026-0072');
    expect(error.extra).toEqual({ correctedBy: 'JE-2026-0072' });
  });

  it('a live reversal: 409 already_reversed naming it', () => {
    const error = thrown(() => assertCorrectable(entry({ reversedBy: { number: 'JE-2026-0071', status: 'posted' } })));
    expect(error.code).toBe('already_reversed');
    expect(error.message).toBe('JE-2026-0042 already has a reversing entry (JE-2026-0071)');
  });

  it('after a correction both exist, and asking again answers already_corrected (the copy is checked first)', () => {
    const corrected = entry({ reversedBy: { number: 'JE-2026-0071', status: 'draft' }, correctedBy: { number: 'JE-2026-0072', status: 'draft' } });
    expect(thrown(() => assertCorrectable(corrected)).code).toBe('already_corrected');
  });

  it('a rejected copy or reversal does not count: a new correction is allowed', () => {
    expect(() => assertCorrectable(entry({ correctedBy: { number: 'JE-2026-0072', status: 'rejected' } }))).not.toThrow();
    expect(() => assertCorrectable(entry({ reversedBy: { number: 'JE-2026-0071', status: 'rejected' } }))).not.toThrow();
    // the copy was rejected but its reversal is still live: only the reversal blocks
    const half = entry({ reversedBy: { number: 'JE-2026-0071', status: 'pending_approval' }, correctedBy: { number: 'JE-2026-0072', status: 'rejected' } });
    expect(thrown(() => assertCorrectable(half)).code).toBe('already_reversed');
  });

  it('status is checked before source, source before the links', () => {
    expect(thrown(() => assertCorrectable(entry({ status: 'draft', source: 'invoice' }))).code).toBe('invalid_transition');
    expect(thrown(() => assertCorrectable(entry({ source: 'invoice', correctedBy: { number: 'JE-2026-0072', status: 'draft' } }))).code).toBe('not_correctable');
  });
});

/* ------------------------------------------------------------------ planCorrection (Example C) */

const TODAY = '2026-11-19';
const OPEN = { month: '2026-11', status: 'open' as const };

describe('planCorrection: design Example C, exactly', () => {
  const plan = planCorrection(entry(), { edits: [edit({ lineId: 'l1', debit: '12500.00' })], today: TODAY, period: OPEN });

  it('both drafts are dated today (19 Nov) and the reason is the default words of the design', () => {
    expect(plan.date).toBe('2026-11-19');
    expect(plan.reversal.date).toBe('2026-11-19');
    expect(plan.corrected.date).toBe('2026-11-19');
    expect(plan.reason).toBe('Correcting the debit of line 1 (15,000.00 to 12,500.00)');
  });

  it('the reversal draft: source reversal, reversal_of = 0042, Dr 1100 15,000.00 / Cr 5300 15,000.00', () => {
    expect(plan.reversal.source).toBe('reversal');
    expect(plan.reversal.reversalOfId).toBe('e42');
    expect(plan.reversal.description).toBe('Reversal of JE-2026-0042: Correcting the debit of line 1 (15,000.00 to 12,500.00)');
    expect(plan.reversal.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ['acc-5300', '0.00', '15000.00'], // Cr 5300 Software
      ['acc-1100', '15000.00', '0.00'], // Dr 1100 Bank
    ]);
    expect(plan.reversal.lines.map((l) => [l.baseDebit, l.baseCredit])).toEqual([['0.00', '15000.00'], ['15000.00', '0.00']]);
  });

  it('the corrected draft: source manual, corrects_id = 0042, Dr 5300 12,500.00 / Cr 1100 12,500.00', () => {
    expect(plan.corrected.source).toBe('manual');
    expect(plan.corrected.correctsId).toBe('e42');
    expect(plan.corrected.description).toBe('Correction of JE-2026-0042: Internet top-up');
    expect(plan.corrected.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      ['acc-5300', '12500.00', '0.00'],
      ['acc-1100', '0.00', '12500.00'],
    ]);
  });

  it('the audit edits are [{ lineNo: 1, field: debit, from: 15000.00, to: 12500.00 }]', () => {
    expect(plan.changes).toEqual<LineChange[]>([{ lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' }]);
  });

  it('once both are approved November software expense is 12,500.00 (original + reversal + corrected)', () => {
    const software = (lines: ReadonlyArray<{ accountId: string; debit: string; credit: string }>) =>
      sum(lines.filter((l) => l.accountId === 'acc-5300').map((l) => dec(l.debit).minus(dec(l.credit))));
    const total = software(entry().lines).plus(software(plan.reversal.lines)).plus(software(plan.corrected.lines));
    expect(total.toFixed(2)).toBe('12500.00');
    const bank = (lines: ReadonlyArray<{ accountId: string; debit: string; credit: string }>) =>
      sum(lines.filter((l) => l.accountId === 'acc-1100').map((l) => dec(l.credit).minus(dec(l.debit))));
    expect(bank(entry().lines).plus(bank(plan.reversal.lines)).plus(bank(plan.corrected.lines)).toFixed(2)).toBe('12500.00');
  });

  it('the reversal cancels the original to the paisa; the corrected copy is a balanced draft with no PKR amounts yet', () => {
    const original = entry().lines;
    for (const [i, l] of plan.reversal.lines.entries()) {
      expect(dec(l.debit).plus(dec(original[i].debit)).toFixed(2)).toBe(dec(l.credit).plus(dec(original[i].credit)).toFixed(2));
    }
    expect(balanceProblem(plan.reversal.lines)).toBeNull();
    expect(balanceProblem(plan.corrected.lines)).toBeNull();
    expect(plan.corrected.lines[0]).not.toHaveProperty('baseDebit');
  });

  it('the currency, the rate and the project of the original are kept on both drafts', () => {
    const usd = planCorrection(entry({ currency: 'USD', exchangeRate: '281.000000', projectId: 'prj-harbor' }), { edits: [edit({ lineId: 'l1', debit: '12500.00' })], today: TODAY, period: OPEN });
    for (const d of [usd.reversal, usd.corrected]) {
      expect(d.currency).toBe('USD');
      expect(d.exchangeRate).toBe('281.000000');
      expect(d.projectId).toBe('prj-harbor');
    }
  });

  it('the entry that is passed in is not changed', () => {
    const original = entry();
    const copy = JSON.parse(JSON.stringify(original));
    planCorrection(original, { edits: [edit({ lineId: 'l1', debit: '12500.00' })], today: TODAY, period: OPEN });
    expect(original).toEqual(copy);
  });
});

describe('planCorrection: reason and date', () => {
  const run = (input: Partial<Parameters<typeof planCorrection>[1]> = {}, e: CorrectableEntry = entry()) =>
    planCorrection(e, { edits: [edit({ lineId: 'l1', debit: '12500.00' })], today: TODAY, period: OPEN, ...input });

  it('a reason given by the person is used, trimmed', () => {
    const p = run({ reason: '  Wrong amount typed  ' });
    expect(p.reason).toBe('Wrong amount typed');
    expect(p.reversal.description).toBe('Reversal of JE-2026-0042: Wrong amount typed');
    expect(p.corrected.description).toBe('Correction of JE-2026-0042: Internet top-up');
  });

  it('the reason is 5 to 500 characters', () => {
    expect(run({ reason: 'a'.repeat(CORRECTION_REASON_MIN) }).reason).toHaveLength(5);
    expect(run({ reason: 'a'.repeat(CORRECTION_REASON_MAX) }).reason).toHaveLength(500);
    for (const bad of ['abcd', '    ab  ', 'a'.repeat(501)]) {
      const error = thrown(() => run({ reason: bad }));
      expect(error.status).toBe(400);
      expect(error.code).toBe('invalid_reason');
    }
    expect(thrown(() => run({ reason: 'bad\u0000reason' })).code).toBe('invalid_reason');
    expect(run({ reason: '😀'.repeat(500) }).reason).toHaveLength(1000); // 500 characters
  });

  it('a missing, null or blank reason uses the default; an empty string is too short', () => {
    expect(run({ reason: undefined }).reason).toBe('Correcting the debit of line 1 (15,000.00 to 12,500.00)');
    expect(run({ reason: null }).reason).toBe('Correcting the debit of line 1 (15,000.00 to 12,500.00)');
    expect(thrown(() => run({ reason: '' })).code).toBe('invalid_reason');
  });

  it('a long reason gives a reversal description of at most 300 characters (as JournalService.reverse words it)', () => {
    const p = run({ reason: 'r'.repeat(500) });
    expect(p.reversal.description).toHaveLength(300);
    expect(p.reversal.description.startsWith('Reversal of JE-2026-0042: rrr')).toBe(true);
  });

  it('a long original description is cut at 300 characters in the corrected draft', () => {
    const p = run({}, entry({ description: 'd'.repeat(300) }));
    expect(p.corrected.description).toHaveLength(300);
  });

  it('both drafts take the date given, in an open month', () => {
    const p = run({ date: '2026-11-20' });
    expect(p.reversal.date).toBe('2026-11-20');
    expect(p.corrected.date).toBe('2026-11-20');
    expect(run({ date: null }).date).toBe(TODAY);
    expect(run({ date: '' }).date).toBe(TODAY);
  });

  it('a date that is not a real day is 400 invalid_date', () => {
    for (const bad of ['2026-02-30', 'tomorrow', '2026-11-19T00:00:00Z', '19/11/2026']) {
      expect(thrown(() => run({ date: bad })).code).toBe('invalid_date');
    }
  });

  it('a closed month, or one waiting for its close approval, takes no correction: 409', () => {
    expect(thrown(() => run({ period: { month: '2026-11', status: 'closed' } })).code).toBe('period_closed');
    expect(thrown(() => run({ period: { month: '2026-11', status: 'closing' } })).code).toBe('period_closing');
    expect(thrown(() => run({ period: { month: '2026-11', status: 'closed' } })).message).toBe('November 2026 is closed. Ask the Director to reopen it');
  });

  it('the ORIGINAL may sit in a closed month: the correction is dated today in an open one (nothing of October is touched)', () => {
    // the original is not asked about its month at all: only the month of the new drafts
    const p = run({ date: '2026-11-19', period: { month: '2026-11', status: 'open' } }, entry({ id: 'oct' }));
    expect(p.date).toBe('2026-11-19');
  });
});

describe('planCorrection: the order of the checks', () => {
  const edits = [edit({ lineId: 'l1', debit: '12500.00' })];

  it('the entry is checked before the edits: a system entry says not_correctable, not invalid_line', () => {
    expect(thrown(() => planCorrection(entry({ source: 'invoice' }), { edits: [edit({ lineId: 'nope', description: 'x' })], today: TODAY, period: OPEN })).code).toBe('not_correctable');
  });

  it('the edits are checked before the month: a bad edit says so even if the month is closed', () => {
    expect(thrown(() => planCorrection(entry(), { edits: [edit({ lineId: 'l1', debit: 'abc' })], today: TODAY, period: { month: '2026-11', status: 'closed' } })).code).toBe('invalid_line');
    expect(thrown(() => planCorrection(entry(), { edits: [edit({ lineId: 'l1', debit: '15000' })], today: TODAY, period: { month: '2026-11', status: 'closed' } })).code).toBe('no_change');
  });

  it('the reason and the date (the request itself) come before the entry rules', () => {
    expect(thrown(() => planCorrection(entry({ status: 'draft' }), { edits, reason: 'abc', today: TODAY, period: OPEN })).code).toBe('invalid_reason');
    expect(thrown(() => planCorrection(entry({ status: 'draft' }), { edits, date: '2026-02-30', today: TODAY, period: OPEN })).code).toBe('invalid_date');
  });

  it('draft, pending and rejected entries, an entry already corrected or reversed are refused', () => {
    for (const status of ['draft', 'pending_approval', 'rejected'] as const) {
      expect(thrown(() => planCorrection(entry({ status }), { edits, today: TODAY, period: OPEN })).code).toBe('invalid_transition');
    }
    expect(thrown(() => planCorrection(entry({ correctedBy: { number: 'JE-2026-0072', status: 'pending_approval' } }), { edits, today: TODAY, period: OPEN })).code).toBe('already_corrected');
    expect(thrown(() => planCorrection(entry({ reversedBy: { number: 'JE-2026-0071', status: 'posted' } }), { edits, today: TODAY, period: OPEN })).code).toBe('already_reversed');
  });

  it('after a rejected copy a new correction is allowed (the reversal was rejected too)', () => {
    const rejected = entry({ reversedBy: { number: 'JE-2026-0071', status: 'rejected' }, correctedBy: { number: 'JE-2026-0072', status: 'rejected' } });
    expect(planCorrection(rejected, { edits, today: TODAY, period: OPEN }).corrected.lines[0].debit).toBe('12500.00');
  });
});

describe('planCorrection: edits of other kinds', () => {
  it('a description only: the default reason names the line and not the text', () => {
    const p = planCorrection(entry(), { edits: [edit({ lineId: 'l2', description: 'Paid from Meezan' })], today: TODAY, period: OPEN });
    expect(p.reason).toBe('Correcting the description of line 2');
    expect(p.corrected.lines[1].description).toBe('Paid from Meezan');
    expect(p.corrected.lines.map((l) => [l.debit, l.credit])).toEqual([['15000.00', '0.00'], ['0.00', '15000.00']]);
  });

  it('an amount edit on an entry of three lines is 400 needs_composer', () => {
    const three = entry({ lines: THREE_LINES.lines });
    expect(thrown(() => planCorrection(three, { edits: [edit({ lineId: 'a', debit: '41000' })], today: TODAY, period: OPEN })).code).toBe('needs_composer');
  });

  it('a description edit on an entry of three lines is a correction with every line carried over', () => {
    const three = entry({ lines: THREE_LINES.lines });
    const p = planCorrection(three, { edits: [edit({ lineId: 'a', description: 'Harbor launch ads' })], today: TODAY, period: OPEN });
    expect(p.corrected.lines).toHaveLength(3);
    expect(p.reversal.lines).toHaveLength(3);
    expect(balanceProblem(p.corrected.lines)).toBeNull();
    expect(p.reversal.lines.map((l) => l.baseDebit)).toEqual([undefined, undefined, undefined]); // this original carried no PKR amounts
  });

  it('several changes are joined in the reason', () => {
    const p = planCorrection(entry(), { edits: [edit({ lineId: 'l1', debit: '12500.00' }), edit({ lineId: 'l2', credit: '12500.00' })], today: TODAY, period: OPEN });
    expect(p.reason).toBe('Correcting the debit of line 1 (15,000.00 to 12,500.00) and the credit of line 2 (15,000.00 to 12,500.00)');
  });

  it('the party and the employee of each line travel to both drafts', () => {
    const tagged = entry({ lines: [{ ...L1, partyId: 'p-acme', employeeId: 'emp-1' }, { ...L2, partyId: null, employeeId: null }] });
    const p = planCorrection(tagged, { edits: [edit({ lineId: 'l1', debit: '12500.00' })], today: TODAY, period: OPEN });
    expect(p.reversal.lines[0]).toMatchObject({ partyId: 'p-acme', employeeId: 'emp-1' });
    expect(p.corrected.lines[0]).toMatchObject({ partyId: 'p-acme', employeeId: 'emp-1' });
  });

  it('lines that arrive out of order are returned in line order on both drafts', () => {
    const p = planCorrection(entry({ lines: [L2, L1] }), { edits: [edit({ lineId: 'l1', debit: '12500.00' })], today: TODAY, period: OPEN });
    expect(p.reversal.lines.map((l) => l.lineNo)).toEqual([1, 2]);
    expect(p.corrected.lines.map((l) => l.lineNo)).toEqual([1, 2]);
  });

  it('a hostile description is kept as typed and never throws', () => {
    const p = planCorrection(entry(), { edits: [edit({ lineId: 'l1', description: '=HYPERLINK("http://evil","x")' })], today: TODAY, period: OPEN });
    expect(p.corrected.lines[0].description).toBe('=HYPERLINK("http://evil","x")');
  });
});

describe('defaultCorrectionReason', () => {
  const debit = (lineNo: number): LineChange => ({ lineNo, field: 'debit', from: '1234567.50', to: '1000.00' });
  it('one amount change, with thousands separators', () => {
    expect(defaultCorrectionReason([debit(1)])).toBe('Correcting the debit of line 1 (1,234,567.50 to 1,000.00)');
  });
  it('a description change names the line only', () => {
    expect(defaultCorrectionReason([{ lineNo: 3, field: 'description', from: 'a', to: 'b' }])).toBe('Correcting the description of line 3');
  });
  it('three changes are joined with commas and "and"', () => {
    const text = defaultCorrectionReason([{ lineNo: 1, field: 'description', from: '', to: 'x' }, debit(1), { lineNo: 2, field: 'credit', from: '5.00', to: '4.50' }]);
    expect(text).toBe('Correcting the description of line 1, the debit of line 1 (1,234,567.50 to 1,000.00) and the credit of line 2 (5.00 to 4.50)');
  });
  it('never more than 500 characters', () => {
    const many = Array.from({ length: 10 }, (_, i) => debit(i + 1));
    expect(defaultCorrectionReason(many).length).toBeLessThanOrEqual(500);
  });
});

/* ------------------------------------------------------------------ the approval order */

describe('the approval order: the corrected copy cannot post before its original reversal (correction_needs_reversal)', () => {
  const copy = { correctsId: 'e42', correctsNumber: 'JE-2026-0042' };

  it('Example C: approving JE-2026-0072 first is refused and names JE-2026-0071', () => {
    const problem = correctionOrderProblem(copy, { number: 'JE-2026-0071', status: 'pending_approval' });
    expect(problem).toEqual({
      code: 'correction_needs_reversal',
      message: 'JE-2026-0071 (the reversal of JE-2026-0042) must be approved first',
      waitsForNumber: 'JE-2026-0071',
    });
    const error = thrown(() => assertCorrectionOrder(copy, { number: 'JE-2026-0071', status: 'pending_approval' }));
    expect(error.status).toBe(409);
    expect(error.code).toBe('correction_needs_reversal');
    expect(error.body()).toEqual({ statusCode: 409, code: 'correction_needs_reversal', message: 'JE-2026-0071 (the reversal of JE-2026-0042) must be approved first', waitsFor: 'JE-2026-0071' });
  });

  it('a reversal still in draft also holds the copy back', () => {
    expect(correctionOrderProblem(copy, { number: 'JE-2026-0071', status: 'draft' })?.waitsForNumber).toBe('JE-2026-0071');
  });

  it('once the reversal is posted the copy may post', () => {
    expect(correctionOrderProblem(copy, { number: 'JE-2026-0071', status: 'posted' })).toBeNull();
    expect(() => assertCorrectionOrder(copy, { number: 'JE-2026-0071', status: 'posted' })).not.toThrow();
  });

  it('if the Director rejects the reversal, the copy can never post: it has no live reversal to wait for', () => {
    for (const reversal of [{ number: 'JE-2026-0071', status: 'rejected' as const }, null, undefined]) {
      const problem = correctionOrderProblem(copy, reversal);
      expect(problem?.code).toBe('correction_needs_reversal');
      expect(problem?.waitsForNumber).toBeNull();
      expect(problem?.message).toBe('JE-2026-0042 has no live reversal. Reverse it first, then approve this correction');
    }
  });

  it('an entry that is not a corrected copy has no such rule', () => {
    expect(correctionOrderProblem({ correctsId: null }, null)).toBeNull();
    expect(correctionOrderProblem({}, { number: 'JE-2026-0071', status: 'draft' })).toBeNull();
    expect(correctionOrderProblem({ correctsId: undefined, correctsNumber: 'x' }, null)).toBeNull();
  });

  it('a copy whose original number is unknown still gets a clear message', () => {
    expect(correctionOrderProblem({ correctsId: 'e42' }, { number: 'JE-2026-0071', status: 'draft' })?.message).toBe('JE-2026-0071 (the reversal of the original entry) must be approved first');
  });
});
