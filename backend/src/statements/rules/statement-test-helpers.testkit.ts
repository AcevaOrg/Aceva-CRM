/**
 * TEST KIT (never imported by production code): small helpers the statement rule tests share.
 */
import { dec, money, type DecimalInput } from '../../common/money';
import { GOLDEN_ACCOUNTS, GOLDEN_ENTRIES, type GoldenEntry } from './golden-fixtures';
import { figuresOfEntries, type LineFact } from './figures-from-lines.testkit';
import {
  emptyFigures,
  type AccountFigures,
  type AccountMeta,
  type StatementCheck,
  type StatementLine,
  type StatementSection,
  type Window,
} from './statement-types';

/** A section as [label, amount] pairs; a heading row has the amount ''. */
export const pairs = (section: StatementSection | undefined): Array<[string, string]> => (section?.lines ?? []).map((l) => [l.label, l.amount === null ? '' : money(l.amount)]);

export const sectionNamed = (sections: StatementSection[], title: string): StatementSection => {
  const found = sections.find((s) => s.title === title);
  if (!found) throw new Error(`No section "${title}" (have ${sections.map((s) => s.title).join(', ')})`);
  return found;
};

export const lineOf = (section: StatementSection, label: string): StatementLine => {
  const found = section.lines.find((l) => l.label === label);
  if (!found) throw new Error(`No line "${label}" in ${section.title}`);
  return found;
};

/** The figures of the base golden set, optionally with more entries (posted), for a window. */
export function goldenFigures(window: Window, extra: readonly GoldenEntry[] = [], accounts: readonly AccountMeta[] = GOLDEN_ACCOUNTS, base: readonly GoldenEntry[] = GOLDEN_ENTRIES): AccountFigures[] {
  return figuresOfEntries([...base, ...extra], accounts, window);
}

/** The same chart with one account changed (for example a role set to null). */
export function withAccount(accounts: readonly AccountMeta[], code: string, over: Partial<AccountMeta>): AccountMeta[] {
  if (!accounts.some((a) => a.code === code)) throw new Error(`No account ${code}`);
  return accounts.map((a) => (a.code === code ? { ...a, ...over } : a));
}

/** Figures of one account from net amounts (everything not named is zero). */
export const fig = (accountId: string, over: Partial<Record<'beforeFrom' | 'inPeriod' | 'uptoTo' | 'beforeFy' | 'fyToDate' | 'fxOnCash', DecimalInput>> & { foreign?: DecimalInput | null }): AccountFigures => {
  const base = emptyFigures(accountId);
  return {
    ...base,
    beforeFrom: dec(over.beforeFrom),
    inPeriod: dec(over.inPeriod),
    uptoTo: dec(over.uptoTo),
    beforeFy: dec(over.beforeFy),
    fyToDate: dec(over.fyToDate),
    fxOnCash: dec(over.fxOnCash),
    foreign: over.foreign === undefined || over.foreign === null ? null : dec(over.foreign),
  };
};

/** An account with the fields a test does not care about filled in. */
export const acct = (over: Partial<AccountMeta> & { id: string; group: AccountMeta['group'] }): AccountMeta => ({
  code: over.id,
  name: over.id,
  role: null,
  isOci: false,
  isBank: false,
  parentId: null,
  isHeader: false,
  currency: 'PKR',
  ...over,
});

/** One balanced two-line posting (debit one account, credit another) as line facts, for small synthetic ledgers. */
export function posting(entryId: string, date: string, debitAccountId: string, creditAccountId: string, amount: DecimalInput, status: LineFact['status'] = 'posted'): LineFact[] {
  const base = { entryId, status, date, foreignNet: null, isCash: false, isFx: false, isUsd: false };
  return [
    { ...base, accountId: debitAccountId, debit: dec(amount), credit: dec(0) },
    { ...base, accountId: creditAccountId, debit: dec(0), credit: dec(amount) },
  ];
}

/** A check as the plain strings the fixtures use. */
export const checkAsStrings = (c: StatementCheck) => ({
  label: c.label,
  left: { label: c.left.label, amount: money(c.left.amount) },
  right: { label: c.right.label, amount: money(c.right.amount) },
  pass: c.pass,
});
