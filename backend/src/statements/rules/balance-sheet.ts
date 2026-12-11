/**
 * Balance sheet at `window.to` (Module 10, design 4.4, rule R6). Pure: no Nest, no Prisma, no database.
 *
 * Signature (open in the design, chosen here): `buildBalanceSheet(accounts, figures, window)`. It reads only `uptoTo`, `beforeFy`,
 * `fyToDate` and `foreign` of the figures; the finance-year window supplies the "From 1 Jul 2026" note.
 *
 *   - Value of an asset, liability or equity account = `uptoTo` times its natural sign. Zero lines are left out (totals stay).
 *   - Header accounts (`isHeader`) are a heading row, their children indented one level, and a subtotal "Total <name>"; a header
 *     whose children are all zero is left out. The development chart has no headers, so its lines are flat, ordered by code.
 *   - Prior-year profit (minus the sum of `beforeFy` over income and expense accounts) is carried by the first account (lowest
 *     code) with role `retained_earnings`: "Retained earnings (incl. prior-year profit)". With no such account and a non-zero
 *     prior-year profit the Equity section gets the line `eq:prior-profit`.
 *   - The Equity section ends with `eq:current-profit` ("Profit for the current year", note "From 1 Jul 2026"), then the totals.
 *   - Cash and bank = sum of `uptoTo` of cash accounts (`isCashAccount`: role cash, or the bank flag while the role is null).
 *   - A USD account line carries the USD balance as a note ("USD 1,000.00").
 *
 * The result also carries the totals the checks need (`statement-checks.ts`). Nothing here knows about the checks.
 */
import { Decimal, ZERO } from '../../common/money';
import { naturalSign, type AccountGroup } from '../../finance/figures/account-classes';
import { groupedAmount, dayLabel } from './statement-labels';
import { isCashAccount } from './statement-roles';
import {
  byCode,
  figuresOf,
  indexFigures,
  isNegligible,
  profitOf,
  type AccountFigures,
  type AccountMeta,
  type FigureIndex,
  type StatementLine,
  type StatementSection,
  type Window,
} from './statement-types';

export interface BalanceSheetTotals {
  assets: Decimal;
  liabilities: Decimal;
  /** Total equity as printed: booked equity accounts plus prior-year and current-year profit. */
  equity: Decimal;
  liabilitiesAndEquity: Decimal;
  /** Cash and bank: the sum of `uptoTo` over cash accounts. */
  cash: Decimal;
  /** The equity accounts alone (credit-positive), before any profit is added. */
  bookedEquity: Decimal;
  priorYearProfit: Decimal;
  currentYearProfit: Decimal;
}

export interface BalanceSheet {
  sections: StatementSection[];
  totals: BalanceSheetTotals;
}

/** Prior-year and current-year profit of the finance year that holds `window.to` (no year-end entry is needed, M10-D3). */
export function yearProfits(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): { prior: Decimal; current: Decimal } {
  return { prior: profitOf(accounts, figures, 'beforeFy'), current: profitOf(accounts, figures, 'fyToDate') };
}

/** The account that carries the prior-year profit: the lowest code with role `retained_earnings`. */
export function retainedEarningsCarrier(accounts: readonly AccountMeta[]): AccountMeta | undefined {
  return accounts
    .filter((a) => a.group === 'equity' && !a.isHeader && a.role === 'retained_earnings')
    .sort(byCode)[0];
}

interface Walk {
  lines: StatementLine[];
  /** The sum of the leaf values, zero lines included. */
  total: Decimal;
}

export function buildBalanceSheet(accounts: readonly AccountMeta[], figures: readonly AccountFigures[], window: Window): BalanceSheet {
  const index = indexFigures(figures);
  const { prior, current } = yearProfits(accounts, figures);
  const carrier = retainedEarningsCarrier(accounts);

  const leafValue = (a: AccountMeta): Decimal => {
    const natural = figuresOf(index, a.id).uptoTo.times(naturalSign(a.group));
    return carrier && a.id === carrier.id ? natural.plus(prior) : natural;
  };

  const carrierId = carrier?.id;
  const assets = walkGroup('asset', accounts, index, leafValue, carrierId);
  const liabilities = walkGroup('liability', accounts, index, leafValue, carrierId);
  const equityWalk = walkGroup('equity', accounts, index, leafValue, carrierId);

  // Prior-year profit with no retained-earnings account to carry it.
  const equityLines = [...equityWalk.lines];
  let equity = equityWalk.total;
  if (!carrier && !isNegligible(prior)) {
    equityLines.push({ key: 'eq:prior-profit', label: 'Retained earnings (prior-year profit)', depth: 0, amount: prior });
    equity = equity.plus(prior);
  }
  equityLines.push({ key: 'eq:current-profit', label: 'Profit for the current year', depth: 0, amount: current, note: `From ${dayLabel(window.fyStart)}` });
  equity = equity.plus(current);

  const liabilitiesAndEquity = liabilities.total.plus(equity);

  let cash = ZERO;
  for (const a of accounts) if (!a.isHeader && isCashAccount(a)) cash = cash.plus(figuresOf(index, a.id).uptoTo);

  let bookedEquity = ZERO;
  for (const a of accounts) if (a.group === 'equity' && !a.isHeader) bookedEquity = bookedEquity.plus(figuresOf(index, a.id).uptoTo.times(naturalSign(a.group)));

  const total = (key: string, label: string, amount: Decimal): StatementLine => ({ key, label, depth: 0, amount, isTotal: true });

  return {
    sections: [
      { title: 'Assets', lines: [...assets.lines, total('total:assets', 'Total assets', assets.total)] },
      { title: 'Liabilities', lines: [...liabilities.lines, total('total:liabilities', 'Total liabilities', liabilities.total)] },
      {
        title: 'Equity',
        lines: [...equityLines, total('total:equity', 'Total equity', equity), total('total:le', 'Total liabilities and equity', liabilitiesAndEquity)],
      },
    ],
    totals: { assets: assets.total, liabilities: liabilities.total, equity, liabilitiesAndEquity, cash, bookedEquity, priorYearProfit: prior, currentYearProfit: current },
  };
}

/** The lines of one group: the accounts as a tree (headers with children), flat when there are no headers. */
function walkGroup(
  group: AccountGroup,
  accounts: readonly AccountMeta[],
  index: FigureIndex,
  leafValue: (a: AccountMeta) => Decimal,
  carrierId: string | undefined,
): Walk {
  const inGroup = accounts.filter((a) => a.group === group);
  const byId = new Map(inGroup.map((a) => [a.id, a]));
  const childrenOf = new Map<string, AccountMeta[]>();
  const roots: AccountMeta[] = [];
  for (const a of inGroup) {
    const parent = a.parentId ? byId.get(a.parentId) : undefined;
    if (parent && parent.id !== a.id) childrenOf.set(parent.id, [...(childrenOf.get(parent.id) ?? []), a]);
    else roots.push(a);
  }

  const visited = new Set<string>();
  const walk = (a: AccountMeta, depth: number): Walk => {
    visited.add(a.id);
    if (a.isHeader) {
      const kids = (childrenOf.get(a.id) ?? []).sort(byCode).filter((k) => !visited.has(k.id));
      const lines: StatementLine[] = [];
      let sub = ZERO;
      for (const kid of kids) {
        const w = walk(kid, depth + 1);
        lines.push(...w.lines);
        sub = sub.plus(w.total);
      }
      if (lines.length === 0) return { lines: [], total: sub };
      return {
        lines: [
          { key: `hdr:${a.id}`, label: a.name, depth, amount: null, isHeading: true },
          ...lines,
          { key: `sub:${a.id}`, label: `Total ${a.name}`, depth, amount: sub, isSubtotal: true },
        ],
        total: sub,
      };
    }
    const value = leafValue(a);
    if (isNegligible(value)) return { lines: [], total: value };
    const line: StatementLine = { key: `acc:${a.id}`, accountId: a.id, code: a.code, label: a.id === carrierId ? 'Retained earnings (incl. prior-year profit)' : a.name, depth, amount: value };
    const foreign = figuresOf(index, a.id).foreign;
    if (a.currency === 'USD' && foreign !== null) line.note = `USD ${groupedAmount(foreign.times(naturalSign(a.group)))}`;
    return { lines: [line], total: value };
  };

  const lines: StatementLine[] = [];
  let total = ZERO;
  for (const root of roots.sort(byCode)) {
    const w = walk(root, 0);
    lines.push(...w.lines);
    total = total.plus(w.total);
  }
  // Accounts caught in a parent loop are not reachable from a root: show them flat so no balance is lost.
  for (const a of inGroup.sort(byCode)) {
    if (visited.has(a.id)) continue;
    const w = walk(a, 0);
    lines.push(...w.lines);
    total = total.plus(w.total);
  }
  return { lines, total };
}
