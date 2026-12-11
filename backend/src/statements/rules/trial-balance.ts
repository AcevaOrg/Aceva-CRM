/**
 * Trial balance as at `window.to` (Module 10, design 4.9, rule R11). Pure: no Nest, no Prisma, no database.
 *
 * Signature (open in the design, chosen here): `buildTrialBalance(accounts, figures)`; it reads `uptoTo` only. A row exists for
 * every non-header account with a non-zero `uptoTo`: the amount is a debit when positive, a credit (shown positive) when
 * negative. It is the sum of the ledger from the beginning: profit and loss accounts are not reset at the finance year (as M9
 * does today). The totals feed check 6.
 */
import { Decimal, ZERO } from '../../common/money';
import { byCode, figuresOf, indexFigures, isNegligible, type AccountFigures, type AccountMeta } from './statement-types';

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: string;
  debit: Decimal | null;
  credit: Decimal | null;
}

export interface TrialBalance {
  rows: TrialBalanceRow[];
  totalDebit: Decimal;
  totalCredit: Decimal;
}

export function buildTrialBalance(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): TrialBalance {
  const index = indexFigures(figures);
  const rows: TrialBalanceRow[] = [];
  let totalDebit = ZERO;
  let totalCredit = ZERO;

  for (const a of [...accounts].sort(byCode)) {
    if (a.isHeader) continue;
    const net = figuresOf(index, a.id).uptoTo;
    if (isNegligible(net)) continue;
    if (net.gt(0)) {
      totalDebit = totalDebit.plus(net);
      rows.push({ accountId: a.id, code: a.code, name: a.name, debit: net, credit: null });
    } else {
      totalCredit = totalCredit.plus(net.negated());
      rows.push({ accountId: a.id, code: a.code, name: a.name, debit: null, credit: net.negated() });
    }
  }
  return { rows, totalDebit, totalCredit };
}
