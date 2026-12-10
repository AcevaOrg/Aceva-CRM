/**
 * TEST KIT (never imported by production code): the pure reference for `StatementDataService.figures` (design 4.1). A later
 * database test builds the same `LineFact`s from the ledger and proves that the grouped SQL gives exactly these numbers.
 *
 * `figuresFromLines(lines, window)` takes one fact per ledger line. Each fact carries what the SQL gets from the join with
 * `ledger_accounts` (is the account cash, is it the exchange account, is it a USD account), so the signature stays
 * `(lines, window)` as in the design.
 *
 *   - Only status `posted` counts. Drafts, pending and rejected entries never do.
 *   - Windows (all on the ENTRY date): uptoTo = on or before `to`; beforeFrom = before `from`; inPeriod = `from`..`to`;
 *     beforeFy = before `fyStart`; fyToDate = `fyStart`..`to`.
 *   - fxOnCash = the part of `inPeriod` on cash accounts that belongs to a pure exchange entry: a posted entry dated in the window
 *     whose lines are ONLY cash and fx accounts, with at least one of each (a revaluation and its reversal).
 *   - foreign = USD accounts only: the sum of the USD net of their lines dated up to `to`; null for any other account.
 *
 * Also here: helpers that turn the golden entries into line facts, so a test can ask for the figures of any window.
 */
import { dec, ZERO, type Decimal } from '../../common/money';
import type { GoldenEntry } from './golden-fixtures';
import { isCashAccount } from './statement-roles';
import type { AccountFigures, AccountMeta, Window } from './statement-types';

export type EntryStatus = 'draft' | 'pending_approval' | 'posted' | 'rejected';

export interface LineFact {
  entryId: string;
  status: EntryStatus;
  /** The entry date, 'YYYY-MM-DD'. */
  date: string;
  accountId: string;
  /** Base PKR. */
  debit: Decimal;
  credit: Decimal;
  /** USD debit minus credit of a line of a USD-currency entry; null for a PKR line. */
  foreignNet: Decimal | null;
  isCash: boolean;
  isFx: boolean;
  isUsd: boolean;
}

export function figuresFromLines(lines: readonly LineFact[], window: Window): AccountFigures[] {
  const posted = lines.filter((l) => l.status === 'posted');
  const byAccount = new Map<string, AccountFigures>();
  const figuresOf = (accountId: string, isUsd: boolean): AccountFigures => {
    let f = byAccount.get(accountId);
    if (!f) {
      f = { accountId, beforeFrom: ZERO, inPeriod: ZERO, uptoTo: ZERO, beforeFy: ZERO, fyToDate: ZERO, fxOnCash: ZERO, foreign: isUsd ? ZERO : null };
      byAccount.set(accountId, f);
    }
    return f;
  };

  for (const l of posted) {
    const net = l.debit.minus(l.credit);
    const f = figuresOf(l.accountId, l.isUsd);
    if (l.date <= window.to) f.uptoTo = f.uptoTo.plus(net);
    if (l.date < window.from) f.beforeFrom = f.beforeFrom.plus(net);
    else if (l.date <= window.to) f.inPeriod = f.inPeriod.plus(net);
    if (l.date < window.fyStart) f.beforeFy = f.beforeFy.plus(net);
    else if (l.date <= window.to) f.fyToDate = f.fyToDate.plus(net);
    if (l.isUsd && l.date <= window.to && l.foreignNet !== null) f.foreign = (f.foreign ?? ZERO).plus(l.foreignNet);
  }

  // fxOnCash: pure exchange entries (cash and fx lines only, at least one of each) dated in the window.
  const entries = new Map<string, LineFact[]>();
  for (const l of posted) entries.set(l.entryId, [...(entries.get(l.entryId) ?? []), l]);
  for (const entryLines of entries.values()) {
    const date = entryLines[0].date;
    if (date < window.from || date > window.to) continue;
    const onlyCashAndFx = entryLines.every((l) => l.isCash || l.isFx);
    if (!onlyCashAndFx || !entryLines.some((l) => l.isCash) || !entryLines.some((l) => l.isFx)) continue;
    for (const l of entryLines) {
      if (!l.isCash) continue;
      const f = figuresOf(l.accountId, l.isUsd);
      f.fxOnCash = f.fxOnCash.plus(l.debit.minus(l.credit));
    }
  }

  return [...byAccount.values()].sort((a, b) => a.accountId.localeCompare(b.accountId));
}

/** The line facts of golden entries. Every entry gets `status` (default posted); a line of an unknown account code throws. */
export function lineFactsFromEntries(entries: readonly GoldenEntry[], accounts: readonly AccountMeta[], status: EntryStatus = 'posted'): LineFact[] {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const facts: LineFact[] = [];
  for (const entry of entries) {
    for (const line of entry.lines) {
      const account = byCode.get(line.code);
      if (!account) throw new Error(`Entry ${entry.id} uses account ${line.code}, which is not in the chart`);
      const debit = dec(line.debit);
      const credit = dec(line.credit);
      facts.push({
        entryId: entry.id,
        status,
        date: entry.date,
        accountId: account.id,
        debit,
        credit,
        foreignNet: line.usd ? (debit.gt(0) ? dec(line.usd) : dec(line.usd).negated()) : null,
        isCash: isCashAccount(account),
        isFx: account.role === 'fx',
        isUsd: account.currency === 'USD',
      });
    }
  }
  return facts;
}

/** The figures of posted golden entries for a window (the usual call of a test). */
export function figuresOfEntries(entries: readonly GoldenEntry[], accounts: readonly AccountMeta[], window: Window): AccountFigures[] {
  return figuresFromLines(lineFactsFromEntries(entries, accounts), window);
}
