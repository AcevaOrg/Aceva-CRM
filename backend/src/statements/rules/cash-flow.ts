/**
 * Cash flow statement, indirect method (Module 10, design 4.6, rule R8). Pure: no Nest, no Prisma, no database.
 *
 * Signature (open in the design, chosen here): `buildCashFlow(accounts, figures)`. It reads `inPeriod`, `beforeFrom` and `fxOnCash`
 * only, so it needs no window. Its `totals.end` is the closing cash that check 3 compares with the balance sheet
 * (`statementChecks(accounts, figures, window, { cash: cashFlow.totals.end, equity: equityStatement.totals.end })`).
 *
 * One identity carries it: over any period the cash accounts move by minus the movement of every other account (every entry
 * balances), so the statement is exact when every non-cash balance-sheet account has a role. An account with NO role is in no
 * bucket, its movement is missing from the closing cash, and check 3 fails: that is what the check is for.
 *
 *   cash account            `isCashAccount`: an asset with role `cash`, or the bank flag while the role is null (header accounts skipped)
 *   Operating activities    Net profit for the period (minus the sum of `inPeriod` over every income and expense account);
 *                           Add back: depreciation (accumulated depreciation, minus its movement, when not zero);
 *                           Less: unrealised exchange gain on cash (minus `fxOnCash` of the cash accounts, when not zero);
 *                           one line per working-capital account (minus `inPeriod`, when not zero);
 *                           Other comprehensive income (non-cash) (OCI equity accounts, minus `inPeriod`, when not zero)
 *   Investing activities    one line per fixed asset (minus `inPeriod`): "Purchase of ..." when negative, "Sale of ..." when positive
 *   Financing activities    one line per loan, share capital, dividends, retained earnings and other equity account (non-OCI)
 *   Cash position           Effect of exchange rate changes on cash (always shown); Net increase (or decrease) in cash;
 *                           Cash and bank at the start of the period (`beforeFrom` of the cash accounts); at the end of the period
 *
 * Labels. Wording is the design's. The casing follows the design's own example "Increase in accounts receivable": in a verb phrase
 * ("Increase in ...", "Decrease in ...", "Purchase of ...", "Sale of ...") the account name starts with a small letter, so the
 * design's one capitalised case ("Purchase of Computers and equipment") is written "Purchase of computers and equipment", as the
 * mock does. A name that starts with an acronym or a proper name keeps its capital (`lowerFirstWord`). Financing lines use the
 * account name as it is ("Loans", "Share capital", "Dividends"), as in the design.
 *
 * Two wordings the design leaves open: the exchange adjustment reads "Less: unrealised exchange gain on cash" for a gain and
 * "Add back: unrealised exchange loss on cash" for a loss; the net line reads "Net decrease in cash" when it is negative.
 *
 * Amounts are `Decimal` (PKR). A line carries `accountId` and `code` when it stands for one account (the per-account lines, and the
 * depreciation or OCI line when exactly one account moved). Sections, line keys and depths follow the mock screen.
 */
import { Decimal, ZERO } from '../../common/money';
import { cashFlowSectionOf } from './statement-roles';
import { byCode, figuresOf, indexFigures, isNegligible, profitOf, type AccountFigures, type AccountMeta, type StatementLine, type StatementSection } from './statement-types';

export interface CashFlowTotals {
  /** Net profit for the period. */
  profit: Decimal;
  /** "Add back: depreciation": minus the movement of the accumulated depreciation accounts. */
  depreciation: Decimal;
  /** The exchange adjustment of the operating section: minus `fxEffect` (negative for an unrealised gain). */
  fxAdjustment: Decimal;
  /** The sum of the working-capital lines. */
  workingCapital: Decimal;
  /** "Other comprehensive income (non-cash)": minus the movement of the OCI equity accounts. */
  oci: Decimal;
  operating: Decimal;
  investing: Decimal;
  financing: Decimal;
  /** "Effect of exchange rate changes on cash": the sum of `fxOnCash` over the cash accounts. */
  fxEffect: Decimal;
  /** Operating plus investing plus financing plus the exchange effect. */
  netChange: Decimal;
  /** Cash and bank at the start of the period: the sum of `beforeFrom` over the cash accounts. */
  start: Decimal;
  /** Cash and bank at the end of the period: start plus the net change. This is "closing cash" of check 3. */
  end: Decimal;
}

export interface CashFlow {
  sections: StatementSection[];
  totals: CashFlowTotals;
}

/** The first words that keep their capital letter in a label (names of places, banks and companies). Acronyms are kept by rule. */
const PROPER_FIRST_WORDS: readonly string[] = ['Sindh', 'Punjab', 'Meezan', 'Payoneer'];

/**
 * An account name inside a verb phrase: "Accounts receivable" becomes "accounts receivable". The first word keeps its capital when
 * it is an acronym (two or more capital letters: "HBL", "USD", "FBR") or one of `PROPER_FIRST_WORDS`, and when it does not start
 * with a capital letter at all.
 */
export function lowerFirstWord(name: string): string {
  const first = name.split(' ')[0];
  const capitals = first.replace(/[^A-Z]/g, '').length;
  if (first === '' || !/^[A-Z]/.test(first) || capitals >= 2 || PROPER_FIRST_WORDS.includes(first)) return name;
  return name.charAt(0).toLowerCase() + name.slice(1);
}

interface Item {
  account: AccountMeta;
  /** The cash effect of the account: minus its `inPeriod`. */
  value: Decimal;
}

/** The link fields of a line that stands for several accounts: set only when exactly one of them moved. */
function singleAccount(items: readonly Item[]): Pick<StatementLine, 'accountId' | 'code'> {
  const moved = items.filter((i) => !isNegligible(i.value));
  return moved.length === 1 ? { accountId: moved[0].account.id, code: moved[0].account.code } : {};
}

const sumOf = (items: readonly Item[]): Decimal => items.reduce((total, i) => total.plus(i.value), ZERO);
const shown = (items: readonly Item[]): Item[] => items.filter((i) => !isNegligible(i.value));

/** "Increase in ..." or "Decrease in ...": an asset that went up used cash (negative effect), a liability that went up gave cash. */
function workingCapitalLabel(item: Item): string {
  const asset = item.account.group === 'asset';
  const increased = asset ? item.value.lt(0) : item.value.gt(0);
  return `${increased ? 'Increase' : 'Decrease'} in ${lowerFirstWord(item.account.name)}`;
}

export function buildCashFlow(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): CashFlow {
  const index = indexFigures(figures);
  const profit = profitOf(accounts, figures, 'inPeriod');

  let start = ZERO;
  let fxEffect = ZERO;
  const working: Item[] = [];
  const addback: Item[] = [];
  const oci: Item[] = [];
  const investing: Item[] = [];
  const financing: Item[] = [];

  for (const account of [...accounts].sort(byCode)) {
    if (account.isHeader) continue;
    const f = figuresOf(index, account.id);
    const section = cashFlowSectionOf(account);
    if (section === 'cash') {
      start = start.plus(f.beforeFrom);
      fxEffect = fxEffect.plus(f.fxOnCash);
      continue;
    }
    const item: Item = { account, value: f.inPeriod.negated() };
    if (section === 'operating') working.push(item);
    else if (section === 'operating_addback') addback.push(item);
    else if (section === 'oci') oci.push(item);
    else if (section === 'investing') investing.push(item);
    else if (section === 'financing') financing.push(item);
    // 'profit_and_loss' is already inside the net profit; null (no role) is in no bucket, which check 3 reports.
  }

  const depreciation = sumOf(addback);
  const fxAdjustment = fxEffect.negated();
  const workingCapital = sumOf(working);
  const ociTotal = sumOf(oci);
  const operating = profit.plus(depreciation).plus(fxAdjustment).plus(workingCapital).plus(ociTotal);
  const investingTotal = sumOf(investing);
  const financingTotal = sumOf(financing);
  const netChange = operating.plus(investingTotal).plus(financingTotal).plus(fxEffect);
  const end = start.plus(netChange);

  const accountLine = (item: Item, label: string): StatementLine => ({
    key: `acc:${item.account.id}`,
    accountId: item.account.id,
    code: item.account.code,
    label,
    depth: 1,
    amount: item.value,
  });

  const operatingLines: StatementLine[] = [{ key: 'cf:profit', label: 'Net profit for the period', depth: 1, amount: profit }];
  if (!isNegligible(depreciation)) operatingLines.push({ key: 'cf:dep', label: 'Add back: depreciation', depth: 1, amount: depreciation, ...singleAccount(addback) });
  if (!isNegligible(fxAdjustment)) {
    const label = fxEffect.gt(0) ? 'Less: unrealised exchange gain on cash' : 'Add back: unrealised exchange loss on cash';
    operatingLines.push({ key: 'cf:fx-adj', label, depth: 1, amount: fxAdjustment });
  }
  for (const item of shown(working)) operatingLines.push(accountLine(item, workingCapitalLabel(item)));
  if (!isNegligible(ociTotal)) operatingLines.push({ key: 'cf:oci', label: 'Other comprehensive income (non-cash)', depth: 1, amount: ociTotal, ...singleAccount(oci) });
  operatingLines.push({ key: 'sub:operating', label: 'Net cash from operating activities', depth: 0, amount: operating, isSubtotal: true });

  const investingLines: StatementLine[] = [
    ...shown(investing).map((item) => accountLine(item, `${item.value.lt(0) ? 'Purchase' : 'Sale'} of ${lowerFirstWord(item.account.name)}`)),
    { key: 'sub:investing', label: 'Net cash from investing activities', depth: 0, amount: investingTotal, isSubtotal: true },
  ];

  const financingLines: StatementLine[] = [
    ...shown(financing).map((item) => accountLine(item, item.account.name)),
    { key: 'sub:financing', label: 'Net cash from financing activities', depth: 0, amount: financingTotal, isSubtotal: true },
  ];

  const positionLines: StatementLine[] = [
    { key: 'cf:fx', label: 'Effect of exchange rate changes on cash', depth: 1, amount: fxEffect },
    { key: 'cf:change', label: netChange.lt(0) ? 'Net decrease in cash' : 'Net increase in cash', depth: 0, amount: netChange, isSubtotal: true },
    { key: 'cf:open', label: 'Cash and bank at the start of the period', depth: 0, amount: start },
    { key: 'cf:close', label: 'Cash and bank at the end of the period', depth: 0, amount: end, isTotal: true },
  ];

  return {
    sections: [
      { title: 'Operating activities', lines: operatingLines },
      { title: 'Investing activities', lines: investingLines },
      { title: 'Financing activities', lines: financingLines },
      { title: 'Cash position', lines: positionLines },
    ],
    totals: { profit, depreciation, fxAdjustment, workingCapital, oci: ociTotal, operating, investing: investingTotal, financing: financingTotal, fxEffect, netChange, start, end },
  };
}
