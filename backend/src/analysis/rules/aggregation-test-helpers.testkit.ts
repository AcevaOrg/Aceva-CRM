/**
 * TEST KIT (never imported by production code): turns the golden entries of Module 10 into the grouped ledger rows the aggregation
 * rules take, the way the SQL of the shared service will group them (design 4.2, A3). Used by the tests of the aggregation and the
 * insight rules so a graph, a card and a statement are proven against the same hand-worked ledger.
 */
import { dec, ZERO, type Decimal } from '../../common/money';
import { GOLDEN_ACCOUNTS, GOLDEN_ENTRIES, type GoldenEntry } from '../../statements/rules/golden-fixtures';
import type { AccountMeta } from '../../statements/rules/statement-types';
import type { AggregationAccount, LedgerNet, MonthlyLedgerNet, ProfitByLine } from './aggregation-rules';
import type { DrillLine } from './insights-rules';

/** An account of Module 10's golden chart as the aggregation sees it (`fx` role = the `fx_gain_loss` system role). */
export const toAggregationAccount = (a: AccountMeta): AggregationAccount => ({
  id: a.id,
  code: a.code,
  name: a.name,
  group: a.group,
  isBank: a.isBank,
  isOci: a.isOci,
  systemRole: a.role === 'fx' ? 'fx_gain_loss' : null,
});

export const GOLDEN_AGG_ACCOUNTS: readonly AggregationAccount[] = GOLDEN_ACCOUNTS.map(toAggregationAccount);

interface Fact {
  entry: GoldenEntry;
  entryNo: number;
  lineNo: number;
  accountId: string;
  code: string;
  date: string;
  debit: Decimal;
  credit: Decimal;
}

function facts(entries: readonly GoldenEntry[], from: string, to: string): Fact[] {
  const out: Fact[] = [];
  entries.forEach((entry, e) => {
    entry.lines.forEach((l, i) => {
      if (entry.date < from || entry.date > to) return;
      out.push({ entry, entryNo: e + 1, lineNo: i + 1, accountId: `acc-${l.code}`, code: l.code, date: entry.date, debit: dec(l.debit), credit: dec(l.credit) });
    });
  });
  return out;
}

/** Posted lines dated from `from` to `to` (both included), grouped by account. */
export function rowsBetween(entries: readonly GoldenEntry[], from: string, to: string): LedgerNet[] {
  const map = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const f of facts(entries, from, to)) {
    const cur = map.get(f.accountId) ?? { debit: ZERO, credit: ZERO };
    map.set(f.accountId, { debit: cur.debit.plus(f.debit), credit: cur.credit.plus(f.credit) });
  }
  return [...map.entries()].map(([accountId, v]) => ({ accountId, debit: v.debit, credit: v.credit }));
}

/** Posted lines dated on or before `day`, grouped by account (the opening balance or the balance at a day). */
export function rowsUpTo(entries: readonly GoldenEntry[], day: string): LedgerNet[] {
  return rowsBetween(entries, '0000-01-01', day);
}

/** Posted lines dated before `day`, grouped by account (the opening balance of a range that starts on `day`). */
export function rowsBefore(entries: readonly GoldenEntry[], day: string): LedgerNet[] {
  const map = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const f of facts(entries, '0000-01-01', '9999-12-31')) {
    if (f.date >= day) continue;
    const cur = map.get(f.accountId) ?? { debit: ZERO, credit: ZERO };
    map.set(f.accountId, { debit: cur.debit.plus(f.debit), credit: cur.credit.plus(f.credit) });
  }
  return [...map.entries()].map(([accountId, v]) => ({ accountId, debit: v.debit, credit: v.credit }));
}

/** Posted lines from `from` to `to` grouped by account and calendar month. */
export function monthlyRows(entries: readonly GoldenEntry[], from: string, to: string): MonthlyLedgerNet[] {
  const map = new Map<string, MonthlyLedgerNet>();
  for (const f of facts(entries, from, to)) {
    const month = f.date.slice(0, 7);
    const key = `${f.accountId}|${month}`;
    const cur = map.get(key) ?? { accountId: f.accountId, month, debit: ZERO, credit: ZERO };
    map.set(key, { ...cur, debit: dec(cur.debit).plus(f.debit), credit: dec(cur.credit).plus(f.credit) });
  }
  return [...map.values()];
}

/** Posted lines grouped by project (the golden entries tag a whole entry with P1 or P2) and account. */
export function projectRows(entries: readonly GoldenEntry[], from: string, to: string): ProfitByLine[] {
  const map = new Map<string, ProfitByLine>();
  for (const f of facts(entries, from, to)) {
    const project = f.entry.project ?? null;
    const key = `${project ?? ''}|${f.accountId}`;
    const cur = map.get(key) ?? { accountId: f.accountId, key: project, label: project ?? 'No project', debit: ZERO, credit: ZERO };
    map.set(key, { ...cur, debit: dec(cur.debit).plus(f.debit), credit: dec(cur.credit).plus(f.credit) });
  }
  return [...map.values()];
}

/** Every posted line of the entries as a drill-down line (entry numbers JE-2026-0001 ... by the position of the entry in the list). */
export function drillLines(entries: readonly GoldenEntry[], from: string, to: string, keep?: (f: { entry: GoldenEntry; code: string }) => boolean): DrillLine[] {
  return facts(entries, from, to)
    .filter((f) => !keep || keep(f))
    .map((f) => ({
      lineId: `${f.entry.id}-${f.lineNo}`,
      entryId: f.entry.id,
      entryNumber: `JE-2026-${String(f.entryNo).padStart(4, '0')}`,
      date: f.date,
      accountId: f.accountId,
      accountCode: f.code,
      accountName: GOLDEN_ACCOUNTS.find((a) => a.code === f.code)?.name ?? f.code,
      description: f.entry.description,
      partyName: null,
      debit: f.debit,
      credit: f.credit,
    }));
}

/** The base set (G1 to G16 and G18), in the order of the design. */
export const BASE_ENTRIES: readonly GoldenEntry[] = GOLDEN_ENTRIES;
