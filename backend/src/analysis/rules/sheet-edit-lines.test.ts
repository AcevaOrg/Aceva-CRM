import { describe, expect, it } from 'vitest';
import { dec } from '../../common/money';
import { AUDIT_CHANGE_TEXT_MAX, auditEditsOf, draftLinesOf, lineFactsOf, updateLinesOf, withoutRoundingNote, type StoredLine } from './sheet-edit-lines';
import { applyLineEdits, planCorrection } from './sheet-edit-rules';

const stored = (over: Partial<StoredLine> & Pick<StoredLine, 'id' | 'lineNo'>): StoredLine => ({
  accountId: 'acc-1',
  description: null,
  debit: '0',
  credit: '0',
  baseDebit: '0',
  baseCredit: '0',
  partyId: null,
  employeeId: null,
  ...over,
});

describe('withoutRoundingNote', () => {
  it('takes off the note Module 9 adds after a line text', () => {
    expect(withoutRoundingNote('Consulting (PKR rounding adjusted by 0.01)')).toBe('Consulting');
    expect(withoutRoundingNote('Consulting (PKR rounding adjusted by 12.50)')).toBe('Consulting');
  });
  it('takes off a bare note (the line had no text of its own)', () => {
    expect(withoutRoundingNote('PKR rounding adjusted by 0.02')).toBeNull();
  });
  it('leaves every other text alone', () => {
    expect(withoutRoundingNote(null)).toBeNull();
    expect(withoutRoundingNote('')).toBe('');
    expect(withoutRoundingNote('Internet top-up')).toBe('Internet top-up');
    expect(withoutRoundingNote('PKR rounding adjusted by 0.01 and more')).toBe('PKR rounding adjusted by 0.01 and more');
    expect(withoutRoundingNote('(PKR rounding adjusted by 0.01) first')).toBe('(PKR rounding adjusted by 0.01) first');
  });
  it('takes off one note only, the last one', () => {
    expect(withoutRoundingNote('A (PKR rounding adjusted by 0.01) (PKR rounding adjusted by 0.02)')).toBe('A (PKR rounding adjusted by 0.01)');
  });
});

describe('lineFactsOf', () => {
  const rows = [
    stored({ id: 'l2', lineNo: 2, accountId: 'bank', credit: dec('15000'), baseCredit: dec('15000') }),
    stored({ id: 'l1', lineNo: 1, accountId: 'software', description: 'Internet top-up (PKR rounding adjusted by 0.01)', debit: dec('15000.5'), baseDebit: '15000.50', partyId: 'p1', employeeId: 'e1' }),
  ];
  it('sorts by line number and writes every amount with two decimals', () => {
    const facts = lineFactsOf(rows);
    expect(facts.map((l) => l.lineNo)).toEqual([1, 2]);
    expect(facts[0]).toEqual({
      id: 'l1',
      lineNo: 1,
      accountId: 'software',
      description: 'Internet top-up',
      debit: '15000.50',
      credit: '0.00',
      baseDebit: '15000.50',
      baseCredit: '0.00',
      partyId: 'p1',
      employeeId: 'e1',
    });
    expect(facts[1].credit).toBe('15000.00');
  });
  it('does not change the rows it reads', () => {
    lineFactsOf(rows);
    expect(rows[1].description).toBe('Internet top-up (PKR rounding adjusted by 0.01)');
  });
});

describe('the lines of a draft edit and of a corrected copy (Example C)', () => {
  const original = [
    stored({ id: 'l1', lineNo: 1, accountId: 'software', description: 'Internet top-up', debit: '15000.00', baseDebit: '15000.00' }),
    stored({ id: 'l2', lineNo: 2, accountId: 'bank', credit: '15000.00', baseCredit: '15000.00', employeeId: 'emp-uuid' }),
  ];
  const applied = applyLineEdits({ lines: lineFactsOf(original) }, [{ lineId: 'l1', debit: '12500.00' }]);

  it('updateLinesOf gives Module 9 Emp-IDs, leaves out empty text, keeps both sides as two-decimal strings', () => {
    expect(updateLinesOf(applied.lines, (id) => (id === 'emp-uuid' ? 'ACV-0006' : undefined))).toEqual([
      { accountId: 'software', description: 'Internet top-up', debit: '12500.00', credit: '0.00' },
      { accountId: 'bank', debit: '0.00', credit: '12500.00', empId: 'ACV-0006' },
    ]);
  });
  it('updateLinesOf refuses a line whose employee is unknown (never drops the tag silently)', () => {
    expect(() => updateLinesOf(applied.lines, () => undefined)).toThrow(/employee/);
  });
  it('draftLinesOf gives exact decimals and the UUIDs createDraftTx takes', () => {
    const lines = draftLinesOf(applied.lines);
    expect(lines.map((l) => [l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([
      ['12500.00', '0.00'],
      ['0.00', '12500.00'],
    ]);
    expect(lines[1].employeeId).toBe('emp-uuid');
    expect(lines[0].description).toBe('Internet top-up');
    expect(lines[0].partyId).toBeNull();
  });
  it('the corrected copy of a plan keeps the order and the sides and balances to the paisa', () => {
    const plan = planCorrection(
      { id: 'o', number: 'JE-2026-0042', status: 'posted', source: 'manual', description: 'Internet top-up', currency: 'PKR', exchangeRate: '1.000000', projectId: null, lines: lineFactsOf(original) },
      { edits: [{ lineId: 'l1', debit: '12500.00' }], today: '2026-11-19', period: null },
    );
    const lines = draftLinesOf(plan.corrected.lines);
    const debit = lines.reduce((s, l) => s.plus(l.debit), dec(0));
    const credit = lines.reduce((s, l) => s.plus(l.credit), dec(0));
    expect(debit.toFixed(2)).toBe('12500.00');
    expect(credit.equals(debit)).toBe(true);
    // the reversal cancels the ORIGINAL exactly (15,000.00), not the corrected copy
    const swapped = plan.reversal.lines.map((l) => [l.debit, l.credit]);
    expect(swapped).toEqual([
      ['0.00', '15000.00'],
      ['15000.00', '0.00'],
    ]);
  });
});

describe('auditEditsOf', () => {
  it('lists line, field, old and new value', () => {
    expect(auditEditsOf([{ lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' }])).toEqual([{ lineNo: 1, field: 'debit', from: '15000.00', to: '12500.00' }]);
  });
  it('cuts a long text so the row stays small', () => {
    const long = 'x'.repeat(500);
    const [edit] = auditEditsOf([{ lineNo: 2, field: 'description', from: long, to: 'short' }]);
    expect([...edit.from]).toHaveLength(AUDIT_CHANGE_TEXT_MAX);
    expect(edit.from.endsWith('...')).toBe(true);
    expect(edit.to).toBe('short');
  });
  it('never cuts a character in half', () => {
    const emoji = '\u{1F600}'.repeat(200);
    const [edit] = auditEditsOf([{ lineNo: 1, field: 'description', from: emoji, to: '' }]);
    expect([...edit.from].slice(0, AUDIT_CHANGE_TEXT_MAX - 3).every((c) => c === '\u{1F600}')).toBe(true);
  });
});
