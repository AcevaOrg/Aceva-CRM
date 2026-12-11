/**
 * TEST KIT (never imported by production code): an independent reference for the totals of the cash-flow statement and the
 * statement of changes in equity. Checks 3 and 4 compare their closing figures with the balance sheet. The builders of task A2b
 * are tested against these totals; until they exist the references let the checks of task A2a be exercised on a bad chart.
 *
 * They are the plain accounting identities written without building a single statement line (design 4.6 and 4.7):
 *   cash flow     operating = profit + depreciation add-back - fxCash + (minus the movement of every working-capital account)
 *                           + (minus the movement of every OCI account)
 *                 investing = minus the movement of fixed assets; financing = minus the movement of loans, capital, dividends, reserves
 *                 net increase = operating + investing + financing + fxCash;  end = start + net increase
 *   equity        end = start + profit + OCI + shares issued + dividends + other movements
 * An account with no role is in no cash-flow bucket, so its movement is missing from the closing cash: that is check 3.
 */
import { Decimal, ZERO } from '../../common/money';
import { isOci } from '../../finance/figures/account-classes';
import { cashFlowSectionOf, equityBucket, toAccountLike } from './statement-roles';
import { figuresOf, indexFigures, isProfitAndLoss, profitOf, type AccountFigures, type AccountMeta } from './statement-types';

export interface ReferenceCashFlow {
  start: Decimal;
  operating: Decimal;
  investing: Decimal;
  financing: Decimal;
  fxEffect: Decimal;
  netChange: Decimal;
  end: Decimal;
}

export function referenceCashFlow(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): ReferenceCashFlow {
  const index = indexFigures(figures);
  const profit = profitOf(accounts, figures, 'inPeriod');
  let start = ZERO;
  let fxEffect = ZERO;
  let working = ZERO; // working capital, depreciation add-back and OCI
  let investing = ZERO;
  let financing = ZERO;

  for (const a of accounts) {
    if (a.isHeader) continue;
    const f = figuresOf(index, a.id);
    const cashEffect = f.inPeriod.negated();
    switch (cashFlowSectionOf(a)) {
      case 'cash':
        start = start.plus(f.beforeFrom);
        fxEffect = fxEffect.plus(f.fxOnCash);
        break;
      case 'operating':
      case 'operating_addback':
      case 'oci':
        working = working.plus(cashEffect);
        break;
      case 'investing':
        investing = investing.plus(cashEffect);
        break;
      case 'financing':
        financing = financing.plus(cashEffect);
        break;
      default:
        break; // profit and loss (inside profit) or no role at all (in no bucket)
    }
  }

  const operating = profit.plus(working).minus(fxEffect);
  const netChange = operating.plus(investing).plus(financing).plus(fxEffect);
  return { start, operating, investing, financing, fxEffect, netChange, end: start.plus(netChange) };
}

export interface ReferenceEquity {
  start: Decimal;
  profit: Decimal;
  oci: Decimal;
  sharesIssued: Decimal;
  dividends: Decimal;
  other: Decimal;
  end: Decimal;
}

export function referenceEquity(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): ReferenceEquity {
  const index = indexFigures(figures);
  let start = ZERO;
  let oci = ZERO;
  let sharesIssued = ZERO;
  let dividends = ZERO;
  let other = ZERO;

  for (const a of accounts) {
    if (a.isHeader) continue;
    const f = figuresOf(index, a.id);
    if (isProfitAndLoss(a)) {
      start = start.minus(f.beforeFrom);
    } else if (a.group === 'equity') {
      start = start.minus(f.beforeFrom);
      const movement = f.inPeriod.negated();
      switch (equityBucket(a.role, isOci(toAccountLike(a)))) {
        case 'oci':
          oci = oci.plus(movement);
          break;
        case 'shares_issued':
          sharesIssued = sharesIssued.plus(movement);
          break;
        case 'dividends':
          dividends = dividends.plus(movement);
          break;
        case 'other_movements':
          other = other.plus(movement);
          break;
      }
    }
  }

  const profit = profitOf(accounts, figures, 'inPeriod');
  return { start, profit, oci, sharesIssued, dividends, other, end: start.plus(profit).plus(oci).plus(sharesIssued).plus(dividends).plus(other) };
}
