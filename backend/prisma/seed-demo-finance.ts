import type { JournalSource, Prisma, PrismaClient } from '../src/generated/prisma/client';
import { dec, money, round2, sum, ZERO, type Decimal } from '../src/common/money';
import { DAY_PATTERN, addDays, dbDate, firstDayOfMonth, monthOf, pkDate, pkInstant } from '../src/common/pakistan-time';
import { ownerNotice, requiredApprovalLevel } from '../src/finance/approval-tier';
import { DEV_CHART } from './seed-cycle3';

/**
 * DEMO BOOKS for hand-checking Modules 10, 11 and 12 (design: shared-design 3.5). Development and test databases only.
 *
 * HOW TO LOAD IT (PowerShell, from the project folder; the aceva_dev database must already have every migration applied):
 *     npm run db:migrate -w backend
 *     npm run db:seed -w backend
 * `db:seed` loads the people and settings first and then this. It is safe to run again (nothing is added twice). Set
 * SEED_DEMO_FINANCE=0 to skip it. It is never loaded when NODE_ENV is production and never into the automated tests' database
 * (the test reset calls `seedDatabase`, which does not call this). The rows can only be removed by `npm run db:reset -w backend`.
 *
 * WHAT IS IN THE BOOKS (all amounts PKR except ONE USD invoice; the people are the demo people: Finance ACV-0010 prepares every
 * entry, the Director ACV-0003 approves it; the Owner only views). The figures below are what you see when you load it in the second
 * half of November 2026; the November lines belong to the CURRENT month, so they move to whatever month you load it in.
 *
 *   Opening      30 Jun 2026 bank balance brought forward 1,000,000 (against retained earnings, so it is the cash at the start of the
 *                finance year). 1 Jul share capital paid in 2,000,000 (account 3100, flagged "report to the Owner"). 2 Jul bank
 *                loan 1,500,000 (account 2500, also reported to the Owner).
 *   Every month the same three costs: office rent and utilities 100,000 (5th), software and cloud subscriptions 50,000 (15th) and
 *                salaries 800,000 (28th, July to October, booked as payroll entries so the month-close checklist is satisfied).
 *   Invoices     9 invoices from 3 clients (Lakeview Logistics, Northgate Retail, Harbor Analytics), 2 projects (DEMO-WEB customer
 *                portal, DEMO-APP mobile app): 10 Jul 700,000; 20 Jul 500,000; 12 Aug 800,000; 25 Aug 500,000; 15 Sep 800,000;
 *                20 Sep USD 2,500 at the saved rate 280.00 (PKR 700,000); 5 Oct 550,000; 15 Oct 700,000; and one on the 3rd of the
 *                current month, 600,000.
 *   Bills        3 vendor bills: 3 Aug CloudNine Hosting 80,000 (paid 20 Aug), 20 Oct CloudNine Hosting 85,000 (due 19 Nov, unpaid),
 *                the 9th of the current month Indus Office Supplies 45,000 (unpaid).
 *   Payments     6 received (8 Aug 700,000; 1 Sep 200,000; 10 Sep 800,000; 5 Oct 500,000; 20 Oct 300,000; the 12th of the current
 *                month 550,000) and 1 made (20 Aug 80,000).
 *   Waiting      ONE entry waiting for the Director, made by Finance: "Annual software licence renewal" 240,000 (it is in no figure
 *                below until it is approved; the Director confirms again to approve it because it is above 50,000).
 *   Closed       NOTHING is closed. July to October can be closed through the screens (every checklist item is met).
 *
 *   Month        Revenue      Expenses     Profit
 *   July         1,200,000      950,000     250,000
 *   August       1,300,000    1,030,000     270,000   (includes the 80,000 hosting bill)
 *   September    1,500,000      950,000     550,000   (includes the USD invoice, 700,000)
 *   October      1,250,000    1,035,000     215,000   (includes the 85,000 hosting bill)
 *   Current        600,000      195,000     405,000   (office rent, subscriptions, the 45,000 bill; salaries are booked on the 28th)
 *   Finance year to date (1 Jul 2026 to today): revenue 5,850,000, expenses 4,160,000 (salaries 3,200,000, office 545,000, software
 *   415,000), profit 1,690,000.
 *
 *   Balance sheet today: cash and bank 3,520,000; receivables 2,800,000; total assets 6,320,000. Payables 130,000 (the two unpaid
 *   bills); loans 1,500,000. Equity 4,690,000 = share capital 2,000,000 + retained earnings 1,000,000 + this year's profit 1,690,000.
 *   Liabilities plus equity 6,320,000, so the balance sheet balances. The cash flow starts from 1,000,000 and ends at 3,520,000.
 *   Unpaid invoices by age on 24 Nov 2026 (the ages are counted from the day you look, so they move): 0 to 30 days 600,000;
 *   31 to 60 days 700,000; 61 to 90 days 1,200,000; over 90 days 300,000 (total 2,800,000). Two invoices are part paid: the
 *   20 Jul invoice (200,000 of 500,000 paid, 300,000 open) and the 15 Sep invoice (300,000 of 800,000 paid, 500,000 open). The four
 *   age groups are all filled when you look between 15 Nov and 14 Dec 2026.
 *   Profit by project: DEMO-WEB 3,370,000 (revenue 3,450,000, hosting 80,000), DEMO-APP 2,315,000 (revenue 2,400,000, hosting
 *   85,000), "No project" minus 3,995,000 (salaries, rent, subscriptions, the 45,000 bill); together 1,690,000 = the net profit.
 *
 * HOW IT IS WRITTEN. `buildDemoFinancePlan(today)` is pure (fixed numbers; dates in July to October 2026 are fixed, the current
 * month's six entries follow `today` and are never later than it). `seedDemoFinance(prisma)` writes each entry in ONE transaction
 * through the states the database allows (draft, then waiting for approval, then posted by the Director, who is not the maker),
 * with the entry history and the audit rows the services write (`finance.entry.created`, `.submitted`, `.approved`, and
 * `.owner_notified` for capital, loan and large entries), stamped at the entry's own day. Every demo entry has `purpose = 'demo'` and
 * `sourceRef = 'demo-NNN'` (unique with the source), so a second run finds them and adds nothing. Parties and projects are matched by
 * name and code. It stops before writing anything, with a message, when the chart (`seed-cycle3.ts`), Finance, the Director, the
 * finance settings or an account role is missing, or when a month it still has to write into is closed.
 *
 * MODULE 12. The demo bell notices and the made-up backup rows are in `seed-demo-system.ts` (its header says what you see);
 * `seed.ts` loads it right after these books, under the same two switches (production, SEED_DEMO_FINANCE=0).
 */

// ---------------------------------------------------------------------------------------------------------------------- constants

export const DEMO_PURPOSE = 'demo';
/** The books start on 1 Nov 2026: the history stops at 31 Oct 2026 and the current month follows `today`. */
export const DEMO_FIRST_DAY = '2026-11-01';
/** The person who prepares every demo entry (Finance) and the one who approves it (the Director). */
export const DEMO_MAKER = 'ACV-0010';
export const DEMO_APPROVER = 'ACV-0003';

const BANK = '1100';
const RECEIVABLE = '1200';
const PAYABLE = '2100';
const LOANS = '2500';
const SHARE_CAPITAL = '3100';
const RETAINED = '3300';
const INCOME = '4100';
const SALARY = '5100';
const OFFICE = '5200';
const SOFTWARE = '5300';
/** The accounts of the development chart the demo posts to. */
export const DEMO_ACCOUNT_CODES: readonly string[] = [BANK, RECEIVABLE, PAYABLE, LOANS, SHARE_CAPITAL, RETAINED, INCOME, SALARY, OFFICE, SOFTWARE];

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 'July 2026' for '2026-07'. */
function monthName(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

// ---------------------------------------------------------------------------------------------------------------------- plan types

export interface DemoParty {
  key: string;
  kind: 'client' | 'vendor';
  name: string;
  email: string;
  country: string;
  currency: 'PKR' | 'USD';
}

export interface DemoProject {
  code: string;
  name: string;
}

export interface DemoLine {
  /** Account code of the development chart. */
  account: string;
  description: string;
  /** Key of a `DemoParty`, or null. */
  party: string | null;
  /** In the entry currency, 2 decimals. */
  debit: string;
  credit: string;
  /** In PKR, 2 decimals. */
  baseDebit: string;
  baseCredit: string;
}

export interface DemoEntry {
  /** 'demo-001' ... Fixed for ever: it is the idempotency key together with the source and the purpose 'demo'. */
  ref: string;
  date: string;
  description: string;
  /** 'payroll' for the four salary entries (so the month-close item "payroll posted" is met), 'manual' for the rest. */
  source: 'manual' | 'payroll';
  currency: 'PKR' | 'USD';
  /** PKR per 1 unit of the entry currency, 6 decimals ('1.000000' for PKR). */
  exchangeRate: string;
  /** Code of a `DemoProject`, or null. */
  project: string | null;
  state: 'posted' | 'pending';
  /** The PKR total of the debits (= of the credits). */
  totalBase: string;
  lines: DemoLine[];
}

export interface DemoInvoice {
  key: string;
  /** The `ref` of its entry. */
  entry: string;
  party: string;
  issueDate: string;
  dueDate: string;
  currency: 'PKR' | 'USD';
  exchangeRate: string;
  total: string;
  project: string | null;
  lines: Array<{ description: string; quantity: string; unitPrice: string; amount: string; account: string }>;
}

export interface DemoBill {
  key: string;
  entry: string;
  party: string;
  vendorRef: string;
  billDate: string;
  dueDate: string;
  currency: 'PKR';
  exchangeRate: string;
  total: string;
  account: string;
  project: string | null;
  description: string;
}

export interface DemoPayment {
  key: string;
  entry: string;
  direction: 'received' | 'made';
  party: string;
  bank: string;
  paymentDate: string;
  currency: 'PKR';
  exchangeRate: string;
  amount: string;
  method: string;
  reference: string;
  /** Exactly one of `invoice` / `bill` (the key of the document). */
  allocations: Array<{ invoice?: string; bill?: string; amount: string }>;
}

/** The one saved USD rate (PKR per 1 USD). */
export interface DemoRate {
  currency: 'USD';
  date: string;
  rate: string;
  source: string;
}

export interface DemoFigures {
  /** Natural balance in PKR of every account the posted entries touch (assets and expenses debit-positive, the rest credit-positive). */
  balances: Record<string, string>;
  /** Months that have income or expense, oldest first. */
  months: Array<{ month: string; revenue: string; expenses: string; profit: string }>;
  totals: {
    revenue: string;
    expenses: string;
    profit: string;
    cash: string;
    receivables: string;
    payables: string;
    assets: string;
    liabilities: string;
    /** Booked equity (share capital and retained earnings accounts), without the profit of the books. */
    equityBooked: string;
    /** Booked equity plus all profit. */
    equity: string;
    liabilitiesAndEquity: string;
    /** The expected balance-sheet total: total assets (= liabilities plus equity). */
    balanceSheetTotal: string;
  };
  entriesPosted: number;
  entriesPending: number;
}

export interface DemoAging {
  asAt: string;
  buckets: { d0_30: string; d31_60: string; d61_90: string; d90_plus: string };
  /** Number of open invoices in each bucket. */
  counts: { d0_30: number; d31_60: number; d61_90: number; d90_plus: number };
  total: string;
}

export interface DemoFinancePlan {
  today: string;
  parties: DemoParty[];
  projects: DemoProject[];
  /** The ONE saved rate (the USD invoice is booked at it). */
  usdRate: DemoRate;
  entries: DemoEntry[];
  invoices: DemoInvoice[];
  bills: DemoBill[];
  payments: DemoPayment[];
  /** What the statements must show on `today`, worked out here by plain sums (a test compares them with the real statements). */
  expected: { figures: DemoFigures; aging: DemoAging };
}

// ---------------------------------------------------------------------------------------------------------------------- the plan (pure)

const PARTIES: Record<string, DemoParty> = {
  lakeview: { key: 'lakeview', kind: 'client', name: 'Lakeview Logistics', email: 'accounts@lakeview-logistics.example', country: 'Pakistan', currency: 'PKR' },
  northgate: { key: 'northgate', kind: 'client', name: 'Northgate Retail', email: 'finance@northgate-retail.example', country: 'Pakistan', currency: 'PKR' },
  harbor: { key: 'harbor', kind: 'client', name: 'Harbor Analytics', email: 'payables@harbor-analytics.example', country: 'United States', currency: 'USD' },
  cloudnine: { key: 'cloudnine', kind: 'vendor', name: 'CloudNine Hosting', email: 'billing@cloudnine-hosting.example', country: 'Pakistan', currency: 'PKR' },
  indus: { key: 'indus', kind: 'vendor', name: 'Indus Office Supplies', email: 'sales@indus-office-supplies.example', country: 'Pakistan', currency: 'PKR' },
};

const PROJECTS: Record<string, DemoProject> = {
  web: { code: 'DEMO-WEB', name: 'Customer portal (Lakeview Logistics)' },
  app: { code: 'DEMO-APP', name: 'Mobile app (Northgate Retail and Harbor Analytics)' },
};

/** 'YYYY-MM-DD' that is a real calendar day, or an error that says so. */
function assertDay(value: string): void {
  const ok = DAY_PATTERN.test(value) && (() => {
    const [y, m, d] = value.split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    return check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
  })();
  if (!ok) throw new Error(`"${value}" is not a day (expected YYYY-MM-DD)`);
}

interface LineSpec {
  account: string;
  debit?: string;
  credit?: string;
  description: string;
  party?: string;
}

interface EntrySpec {
  ref: string;
  date: string;
  description: string;
  lines: LineSpec[];
  source?: 'manual' | 'payroll';
  project?: string;
  currency?: 'PKR' | 'USD';
  /** PKR per 1 unit of the currency. */
  rate?: string;
  state?: 'posted' | 'pending';
}

/** One entry with the PKR amount of every line worked out the way the journal does (amount times rate, to the paisa). */
function entryOf(s: EntrySpec): DemoEntry {
  const rate = dec(s.rate ?? 1);
  const lines: DemoLine[] = s.lines.map((l) => {
    const debit = dec(l.debit);
    const credit = dec(l.credit);
    return {
      account: l.account,
      description: l.description,
      party: l.party ?? null,
      debit: money(debit),
      credit: money(credit),
      baseDebit: money(round2(debit.times(rate))),
      baseCredit: money(round2(credit.times(rate))),
    };
  });
  return {
    ref: s.ref,
    date: s.date,
    description: s.description,
    source: s.source ?? 'manual',
    currency: s.currency ?? 'PKR',
    exchangeRate: rate.toFixed(6),
    project: s.project ?? null,
    state: s.state ?? 'posted',
    totalBase: money(sum(lines.map((l) => l.baseDebit))),
    lines,
  };
}

/**
 * The whole demo: the same plan for the same `today`. Fixed numbers; the history (30 Jun to 28 Oct 2026) has fixed dates, the six
 * entries of the current month are on the 3rd, 9th, 12th, 15th, 18th and 20th of it, or on `today` when that comes first, so no date
 * is ever in the future. `today` must be 1 Nov 2026 or later. All amounts are PKR except the USD invoice of 20 Sep 2026.
 */
export function buildDemoFinancePlan(today: string): DemoFinancePlan {
  assertDay(today);
  if (today < DEMO_FIRST_DAY) throw new Error(`The demo books start on ${DEMO_FIRST_DAY}: "${today}" is earlier`);
  const monthStart = firstDayOfMonth(monthOf(today));
  /** The n-th day of the current month, but never after today. */
  const dayN = (n: number): string => {
    const d = addDays(monthStart, n - 1);
    return d > today ? today : d;
  };
  const currentMonth = monthName(monthOf(today));

  const entries: DemoEntry[] = [];
  const invoices: DemoInvoice[] = [];
  const bills: DemoBill[] = [];
  const payments: DemoPayment[] = [];

  const plain = (spec: EntrySpec) => entries.push(entryOf(spec));
  const pair = (debit: string, credit: string, amount: string, what: string, paid = 'Paid from the bank'): LineSpec[] => [
    { account: debit, debit: amount, description: what },
    { account: credit, credit: amount, description: paid },
  ];

  const rent = (ref: string, date: string, label: string) => plain({ ref, date, description: `Office rent and utilities, ${label}`, lines: pair(OFFICE, BANK, '100000.00', 'Office rent and utilities') });
  const subscriptions = (ref: string, date: string, label: string) =>
    plain({ ref, date, description: `Software and cloud subscriptions, ${label}`, lines: pair(SOFTWARE, BANK, '50000.00', 'Software and cloud subscriptions') });
  const salaries = (ref: string, date: string, label: string) =>
    plain({ ref, date, description: `Salaries for ${label}`, source: 'payroll', lines: pair(SALARY, BANK, '800000.00', `Salaries for ${label}`) });

  /** An invoice and its entry (Dr receivable, Cr service income, both lines carry the client). `usdRate` makes it a USD invoice. */
  const invoice = (key: string, ref: string, partyKey: string, date: string, total: string, project: 'web' | 'app', what: string, usdRate?: string) => {
    const party = PARTIES[partyKey];
    const currency = usdRate ? 'USD' : 'PKR';
    const rate = usdRate ?? '1';
    invoices.push({
      key,
      entry: ref,
      party: partyKey,
      issueDate: date,
      dueDate: addDays(date, 30),
      currency,
      exchangeRate: dec(rate).toFixed(6),
      total: money(total),
      project: PROJECTS[project].code,
      lines: [{ description: what, quantity: '1.00', unitPrice: money(total), amount: money(total), account: INCOME }],
    });
    plain({
      ref,
      date,
      description: `Invoice to ${party.name}: ${what}`,
      project: PROJECTS[project].code,
      currency,
      rate,
      lines: [
        { account: RECEIVABLE, debit: total, description: `Invoice to ${party.name}`, party: partyKey },
        { account: INCOME, credit: total, description: what, party: partyKey },
      ],
    });
  };

  /** A vendor bill and its entry (Dr expense, Cr payable). */
  const bill = (key: string, ref: string, partyKey: string, date: string, total: string, account: string, project: 'web' | 'app' | null, what: string, vendorRef: string) => {
    const party = PARTIES[partyKey];
    bills.push({ key, entry: ref, party: partyKey, vendorRef, billDate: date, dueDate: addDays(date, 30), currency: 'PKR', exchangeRate: '1.000000', total: money(total), account, project: project ? PROJECTS[project].code : null, description: what });
    plain({
      ref,
      date,
      description: `Bill from ${party.name}: ${what}`,
      project: project ? PROJECTS[project].code : undefined,
      lines: [
        { account, debit: total, description: what, party: partyKey },
        { account: PAYABLE, credit: total, description: `Bill ${vendorRef}`, party: partyKey },
      ],
    });
  };

  /** A payment received from a client (Dr bank, Cr receivable) or made to a vendor (Dr payable, Cr bank), with what it settles. */
  const payment = (key: string, ref: string, direction: 'received' | 'made', partyKey: string, date: string, amount: string, settles: { invoice?: string; bill?: string }, reference: string) => {
    const party = PARTIES[partyKey];
    const label = `${direction === 'received' ? 'Payment received from' : 'Payment to'} ${party.name} (${reference})`;
    payments.push({
      key,
      entry: ref,
      direction,
      party: partyKey,
      bank: BANK,
      paymentDate: date,
      currency: 'PKR',
      exchangeRate: '1.000000',
      amount: money(amount),
      method: 'Bank transfer',
      reference,
      allocations: [{ ...settles, amount: money(amount) }],
    });
    plain({
      ref,
      date,
      description: label,
      lines:
        direction === 'received'
          ? [
              { account: BANK, debit: amount, description: label },
              { account: RECEIVABLE, credit: amount, description: label, party: partyKey },
            ]
          : [
              { account: PAYABLE, debit: amount, description: label, party: partyKey },
              { account: BANK, credit: amount, description: label },
            ],
    });
  };

  // ---- the opening (before and at the start of the finance year 2026-27) ----
  plain({ ref: 'demo-001', date: '2026-06-30', description: 'Opening bank balance brought forward', lines: [
    { account: BANK, debit: '1000000.00', description: 'Opening balance, bank' },
    { account: RETAINED, credit: '1000000.00', description: 'Opening balance, retained earnings' },
  ] });
  plain({ ref: 'demo-002', date: '2026-07-01', description: 'Share capital paid in', lines: [
    { account: BANK, debit: '2000000.00', description: 'Share capital paid in' },
    { account: SHARE_CAPITAL, credit: '2000000.00', description: 'Share capital paid in' },
  ] });
  plain({ ref: 'demo-003', date: '2026-07-02', description: 'Bank loan received', lines: [
    { account: BANK, debit: '1500000.00', description: 'Bank loan received' },
    { account: LOANS, credit: '1500000.00', description: 'Bank loan received' },
  ] });

  // ---- July ----
  rent('demo-004', '2026-07-05', 'July 2026');
  invoice('I1', 'demo-005', 'lakeview', '2026-07-10', '700000.00', 'web', 'Customer portal, milestone 1');
  subscriptions('demo-006', '2026-07-15', 'July 2026');
  invoice('I2', 'demo-007', 'northgate', '2026-07-20', '500000.00', 'app', 'Mobile app, discovery and design');
  salaries('demo-008', '2026-07-28', 'July 2026');

  // ---- August ----
  bill('B0', 'demo-009', 'cloudnine', '2026-08-03', '80000.00', SOFTWARE, 'web', 'Cloud hosting for the customer portal', 'CN-0803');
  rent('demo-010', '2026-08-05', 'August 2026');
  payment('P1', 'demo-011', 'received', 'lakeview', '2026-08-08', '700000.00', { invoice: 'I1' }, 'DEMO-PAY-001');
  invoice('I3', 'demo-012', 'lakeview', '2026-08-12', '800000.00', 'web', 'Customer portal, milestone 2');
  subscriptions('demo-013', '2026-08-15', 'August 2026');
  payment('P2', 'demo-014', 'made', 'cloudnine', '2026-08-20', '80000.00', { bill: 'B0' }, 'DEMO-PAY-002');
  invoice('I4', 'demo-015', 'northgate', '2026-08-25', '500000.00', 'app', 'Mobile app, first build');
  salaries('demo-016', '2026-08-28', 'August 2026');

  // ---- September ----
  payment('P3', 'demo-017', 'received', 'northgate', '2026-09-01', '200000.00', { invoice: 'I2' }, 'DEMO-PAY-003');
  rent('demo-018', '2026-09-05', 'September 2026');
  payment('P4', 'demo-019', 'received', 'lakeview', '2026-09-10', '800000.00', { invoice: 'I3' }, 'DEMO-PAY-004');
  invoice('I5', 'demo-020', 'lakeview', '2026-09-15', '800000.00', 'web', 'Customer portal, milestone 3');
  subscriptions('demo-021', '2026-09-15', 'September 2026');
  invoice('I6', 'demo-022', 'harbor', '2026-09-20', '2500.00', 'app', 'Analytics dashboard (USD 2,500)', '280.000000');
  salaries('demo-023', '2026-09-28', 'September 2026');

  // ---- October ----
  rent('demo-024', '2026-10-05', 'October 2026');
  invoice('I7', 'demo-025', 'lakeview', '2026-10-05', '550000.00', 'web', 'Customer portal, support retainer');
  payment('P5', 'demo-026', 'received', 'northgate', '2026-10-05', '500000.00', { invoice: 'I4' }, 'DEMO-PAY-005');
  invoice('I8', 'demo-027', 'northgate', '2026-10-15', '700000.00', 'app', 'Mobile app, second build');
  subscriptions('demo-028', '2026-10-15', 'October 2026');
  bill('B1', 'demo-029', 'cloudnine', '2026-10-20', '85000.00', SOFTWARE, 'app', 'Cloud hosting for the mobile app', 'CN-1020');
  payment('P6', 'demo-030', 'received', 'lakeview', '2026-10-20', '300000.00', { invoice: 'I5' }, 'DEMO-PAY-006');
  salaries('demo-031', '2026-10-28', 'October 2026');

  // ---- the current month (relative to today; six entries, one of them waiting for the Director) ----
  invoice('I9', 'demo-032', 'lakeview', dayN(3), '600000.00', 'web', 'Customer portal, milestone 4');
  bill('B2', 'demo-033', 'indus', dayN(9), '45000.00', OFFICE, null, 'Office supplies', 'IOS-7731');
  payment('P7', 'demo-034', 'received', 'lakeview', dayN(12), '550000.00', { invoice: 'I7' }, 'DEMO-PAY-007');
  rent('demo-035', dayN(15), currentMonth);
  subscriptions('demo-036', dayN(18), currentMonth);
  plain({ ref: 'demo-037', date: dayN(20), description: 'Annual software licence renewal', state: 'pending', lines: pair(SOFTWARE, BANK, '240000.00', 'Annual software licences') });

  const plan = {
    today,
    parties: Object.values(PARTIES),
    projects: Object.values(PROJECTS),
    usdRate: { currency: 'USD' as const, date: '2026-09-20', rate: '280.000000', source: 'Demo data' },
    entries,
    invoices,
    bills,
    payments,
  };
  return { ...plan, expected: { figures: demoFigures(entries), aging: demoAging(plan, today) } };
}

// ---------------------------------------------------------------------------------------------------------------------- expected figures (pure)

const GROUP_OF = new Map(DEV_CHART.map((a) => [a.code, a.group]));
const groupOf = (code: string) => {
  const g = GROUP_OF.get(code);
  if (!g) throw new Error(`Account ${code} is not in the development chart`);
  return g;
};

/**
 * What the posted demo entries add up to, by plain sums over the plan (no database, none of the statement code): balances of the
 * accounts, revenue, expenses and profit by month, and the balance-sheet totals. A waiting entry counts for nothing.
 */
export function demoFigures(entries: readonly DemoEntry[]): DemoFigures {
  const net = new Map<string, Decimal>(); // debit minus credit, PKR
  const byMonth = new Map<string, { revenue: Decimal; expenses: Decimal }>();
  let posted = 0;
  let pending = 0;
  for (const e of entries) {
    if (e.state !== 'posted') {
      pending += 1;
      continue;
    }
    posted += 1;
    const month = monthOf(e.date);
    for (const l of e.lines) {
      const d = dec(l.baseDebit).minus(l.baseCredit);
      net.set(l.account, (net.get(l.account) ?? ZERO).plus(d));
      const group = groupOf(l.account);
      if (group === 'income' || group === 'expense') {
        const m = byMonth.get(month) ?? { revenue: ZERO, expenses: ZERO };
        if (group === 'income') m.revenue = m.revenue.minus(d);
        else m.expenses = m.expenses.plus(d);
        byMonth.set(month, m);
      }
    }
  }
  const natural = (code: string): Decimal => {
    const d = net.get(code) ?? ZERO;
    const g = groupOf(code);
    return g === 'asset' || g === 'expense' ? d : d.negated();
  };
  const ofGroup = (group: string): Decimal => sum([...net.keys()].filter((c) => groupOf(c) === group).map(natural));
  const revenue = ofGroup('income');
  const expenses = ofGroup('expense');
  const profit = revenue.minus(expenses);
  const assets = ofGroup('asset');
  const liabilities = ofGroup('liability');
  const equityBooked = ofGroup('equity');
  const equity = equityBooked.plus(profit);
  return {
    balances: Object.fromEntries([...net.keys()].sort().map((c) => [c, money(natural(c))])),
    months: [...byMonth.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, m]) => ({ month, revenue: money(m.revenue), expenses: money(m.expenses), profit: money(m.revenue.minus(m.expenses)) })),
    totals: {
      revenue: money(revenue),
      expenses: money(expenses),
      profit: money(profit),
      cash: money(natural(BANK)),
      receivables: money(natural(RECEIVABLE)),
      payables: money(natural(PAYABLE)),
      assets: money(assets),
      liabilities: money(liabilities),
      equityBooked: money(equityBooked),
      equity: money(equity),
      liabilitiesAndEquity: money(liabilities.plus(equity)),
      balanceSheetTotal: money(assets),
    },
    entriesPosted: posted,
    entriesPending: pending,
  };
}

const DAY_MS = 86_400_000;
const daysFrom = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * Unpaid invoices by age on `asAt` (the rule of the aging report: days since the issue date, 0-30, 31-60, 61-90, over 90; an
 * invoice issued after the day does not exist yet, a payment dated after it is not paid yet; a USD invoice at its booked rate).
 */
export function demoAging(plan: Pick<DemoFinancePlan, 'entries' | 'invoices' | 'payments'>, asAt: string): DemoAging {
  const posted = new Set(plan.entries.filter((e) => e.state === 'posted').map((e) => e.ref));
  const buckets = { d0_30: ZERO, d31_60: ZERO, d61_90: ZERO, d90_plus: ZERO };
  const counts = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  for (const inv of plan.invoices) {
    if (!posted.has(inv.entry) || inv.issueDate > asAt) continue;
    const paid = sum(
      plan.payments
        .filter((p) => posted.has(p.entry) && p.paymentDate <= asAt)
        .flatMap((p) => p.allocations.filter((a) => a.invoice === inv.key).map((a) => a.amount)),
    );
    const open = dec(inv.total).minus(paid);
    if (open.lte(0)) continue;
    const age = daysFrom(inv.issueDate, asAt);
    const bucket = age <= 30 ? 'd0_30' : age <= 60 ? 'd31_60' : age <= 90 ? 'd61_90' : 'd90_plus';
    buckets[bucket] = buckets[bucket].plus(round2(open.times(inv.exchangeRate)));
    counts[bucket] += 1;
  }
  return {
    asAt,
    buckets: { d0_30: money(buckets.d0_30), d31_60: money(buckets.d31_60), d61_90: money(buckets.d61_90), d90_plus: money(buckets.d90_plus) },
    counts,
    total: money(sum(Object.values(buckets))),
  };
}

// ---------------------------------------------------------------------------------------------------------------------- what must exist first (pure)

export interface DemoPrerequisites {
  /** The chart accounts found, by code. */
  accounts: ReadonlyMap<string, { name: string; archived: boolean; role: string | null; hasChildren: boolean }>;
  financeFound: boolean;
  directorFound: boolean;
  settingsFound: boolean;
  /** Months of the entries still to be written that are closed or waiting for their close approval. */
  closedMonths: readonly string[];
}

/** Everything that is missing, in plain words. Empty = the demo can be written. */
export function demoPrerequisiteProblems(p: DemoPrerequisites, codes: readonly string[] = DEMO_ACCOUNT_CODES): string[] {
  const problems: string[] = [];
  for (const code of codes) {
    const a = p.accounts.get(code);
    if (!a) problems.push(`Account ${code} is not in the chart of accounts. The development chart is added by "npm run db:seed -w backend" (backend/prisma/seed-cycle3.ts); an accountant's own chart needs these ten accounts or the demo cannot be loaded.`);
    else if (a.archived) problems.push(`Account ${code} (${a.name}) is archived.`);
    else if (a.hasChildren) problems.push(`Account ${code} (${a.name}) groups other accounts and takes no postings.`);
    else if (!a.role) problems.push(`Account ${code} (${a.name}) has no statement role. Set it in the chart of accounts (Module 10) so the six statement checks can pass.`);
  }
  if (!p.financeFound) problems.push(`Finance (${DEMO_MAKER}) is missing: the demo people are added by "npm run db:seed -w backend".`);
  if (!p.directorFound) problems.push(`The Director (${DEMO_APPROVER}) is missing: the demo people are added by "npm run db:seed -w backend".`);
  if (!p.settingsFound) problems.push('The finance settings row is missing (it is added by "npm run db:seed -w backend").');
  for (const month of p.closedMonths) {
    problems.push(`${month} is closed or waiting for its close approval, so the demo entries dated in it cannot be added. Reopen it, or rebuild the database with "npm run db:reset -w backend".`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------------- writing it

/** A message for the person running the seed (printed without a stack). */
export class DemoFinanceSeedError extends Error {}

export interface DemoFinanceSeedResult {
  entriesCreated: number;
  entriesSkipped: number;
  posted: number;
  pending: number;
  invoices: number;
  bills: number;
  payments: number;
}

type Tx = Prisma.TransactionClient;

interface Ctx {
  nowMs: number;
  finance: { id: string; level: number };
  director: { id: string };
  accounts: ReadonlyMap<string, { id: string; flagged: boolean }>;
  parties: ReadonlyMap<string, string>;
  projects: ReadonlyMap<string, string>;
  notifyAbove: Decimal;
}

/** A moment of the entry's own day (Pakistan time, `minuteOfDay` after midnight), never later than `nowMs`: no row is stamped in the future. */
export function demoMoment(day: string, minuteOfDay: number, nowMs: number): Date {
  return new Date(Math.min(pkInstant(day, minuteOfDay).getTime(), nowMs));
}
const at = (ctx: Ctx, day: string, minuteOfDay: number): Date => demoMoment(day, minuteOfDay, ctx.nowMs);

async function audit(tx: Tx, actorId: string, action: string, targetType: string, targetId: string, details: Prisma.InputJsonValue, when: Date): Promise<void> {
  await tx.auditLog.create({ data: { actorId, action, targetType, targetId, outcome: 'success', details, occurredAt: when } });
}

/** The id of a demo invoice or bill that was written by an earlier entry (or an earlier run). */
async function documentId(tx: Tx, kind: 'invoice' | 'bill', key: string, plan: DemoFinancePlan): Promise<string> {
  const doc = kind === 'invoice' ? plan.invoices.find((i) => i.key === key) : plan.bills.find((b) => b.key === key);
  if (!doc) throw new DemoFinanceSeedError(`The demo plan has no ${kind} "${key}".`);
  const entry = await tx.journalEntry.findFirst({ where: { purpose: DEMO_PURPOSE, sourceRef: doc.entry }, select: { id: true } });
  if (!entry) throw new DemoFinanceSeedError(`The entry ${doc.entry} of ${kind} ${key} has not been written.`);
  const row = kind === 'invoice' ? await tx.invoice.findUnique({ where: { journalEntryId: entry.id }, select: { id: true } }) : await tx.bill.findUnique({ where: { journalEntryId: entry.id }, select: { id: true } });
  if (!row) throw new DemoFinanceSeedError(`The ${kind} ${key} has not been written.`);
  return row.id;
}

/** One entry, its history, its audit rows and its invoice, bill or payment, in the order the services use. */
async function writeEntry(tx: Tx, e: DemoEntry, plan: DemoFinancePlan, ctx: Ctx): Promise<void> {
  const { finance, director } = ctx;
  const created = at(ctx, e.date, 10 * 60);
  const submitted = at(ctx, e.date, 10 * 60 + 5);
  const decided = at(ctx, e.date, 15 * 60);
  const account = (code: string): { id: string; flagged: boolean } => {
    const a = ctx.accounts.get(code);
    if (!a) throw new DemoFinanceSeedError(`Account ${code} is missing.`);
    return a;
  };

  // 1. draft with its lines
  const entry = await tx.journalEntry.create({
    data: {
      entryDate: dbDate(e.date),
      description: e.description,
      source: e.source as JournalSource,
      sourceRef: e.ref,
      purpose: DEMO_PURPOSE,
      currency: e.currency,
      exchangeRate: e.exchangeRate,
      totalBase: e.totalBase,
      status: 'draft',
      projectId: e.project ? (ctx.projects.get(e.project) ?? null) : null,
      makerId: finance.id,
      createdBy: finance.id,
      updatedBy: finance.id,
      createdAt: created,
      updatedAt: created,
    },
  });
  await tx.journalLine.createMany({
    data: e.lines.map((l, i) => ({
      entryId: entry.id,
      lineNo: i + 1,
      accountId: account(l.account).id,
      description: l.description,
      debit: l.debit,
      credit: l.credit,
      baseDebit: l.baseDebit,
      baseCredit: l.baseCredit,
      partyId: l.party ? (ctx.parties.get(l.party) ?? null) : null,
      createdAt: created,
    })),
  });
  await tx.journalEntryEvent.create({ data: { entryId: entry.id, action: 'created', actorId: finance.id, createdAt: created } });
  await audit(tx, finance.id, 'finance.entry.created', 'journal_entry', entry.number, { source: e.source, currency: e.currency, lines: e.lines.length }, created);

  // 2. waiting for approval (the Director approves whatever the maker's level, because Finance is below the Director)
  const tier = requiredApprovalLevel(finance.level);
  if (!tier.ok) throw new DemoFinanceSeedError('Finance has no approver above it.');
  await tx.journalEntry.update({ where: { id: entry.id }, data: { status: 'pending_approval', submittedAt: submitted, requiredLevel: tier.level, updatedBy: finance.id, updatedAt: submitted } });
  await tx.journalEntryEvent.create({ data: { entryId: entry.id, action: 'submitted', actorId: finance.id, note: `Needs ${tier.label} approval (level ${tier.level})`, createdAt: submitted } });
  await audit(tx, finance.id, 'finance.entry.submitted', 'journal_entry', entry.number, { requiredLevel: tier.level }, submitted);
  const notice = ownerNotice(dec(e.totalBase), ctx.notifyAbove, e.lines.some((l) => account(l.account).flagged));
  if (notice) await audit(tx, finance.id, 'finance.entry.owner_notified', 'journal_entry', entry.number, { notice }, submitted);

  // 3. posted by the Director (not the maker); the entry that stays "pending" stops at step 2
  if (e.state === 'posted') {
    await tx.journalEntry.update({ where: { id: entry.id }, data: { status: 'posted', approvedBy: director.id, postedAt: decided, updatedBy: director.id, updatedAt: decided } });
    await tx.journalEntryEvent.create({ data: { entryId: entry.id, action: 'approved', actorId: director.id, createdAt: decided } });
    await tx.journalEntryEvent.create({ data: { entryId: entry.id, action: 'posted', actorId: director.id, createdAt: decided } });
    await audit(tx, director.id, 'finance.entry.approved', 'journal_entry', entry.number, { requiredLevel: tier.level, approverLevel: 2, source: e.source }, decided);
  }

  // 4. the document the entry belongs to
  const invoice = plan.invoices.find((i) => i.entry === e.ref);
  if (invoice) {
    // In two steps, as Module 9 and 13 make an invoice: the lines first, then the link to the ledger entry. Once an invoice has
    // its entry, the database refuses every new or changed line (triggers of Module 13); setting the entry the first time is allowed.
    const row = await tx.invoice.create({
      data: {
        partyId: ctx.parties.get(invoice.party)!,
        issueDate: dbDate(invoice.issueDate),
        dueDate: dbDate(invoice.dueDate),
        currency: invoice.currency,
        exchangeRate: invoice.exchangeRate,
        total: invoice.total,
        projectId: invoice.project ? (ctx.projects.get(invoice.project) ?? null) : null,
        createdBy: finance.id,
        updatedBy: finance.id,
        createdAt: created,
        updatedAt: created,
        lines: { create: invoice.lines.map((l, i) => ({ lineNo: i + 1, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, amount: l.amount, accountId: account(l.account).id })) },
      },
      select: { id: true, number: true },
    });
    await tx.invoice.update({ where: { id: row.id }, data: { journalEntryId: entry.id, updatedAt: created } });
    await audit(tx, finance.id, 'finance.invoice.created', 'invoice', row.number, { entry: entry.number, currency: invoice.currency, lines: invoice.lines.length }, created);
  }
  const bill = plan.bills.find((b) => b.entry === e.ref);
  if (bill) {
    const row = await tx.bill.create({
      data: {
        partyId: ctx.parties.get(bill.party)!,
        vendorRef: bill.vendorRef,
        billDate: dbDate(bill.billDate),
        dueDate: dbDate(bill.dueDate),
        currency: bill.currency,
        exchangeRate: bill.exchangeRate,
        total: bill.total,
        accountId: account(bill.account).id,
        projectId: bill.project ? (ctx.projects.get(bill.project) ?? null) : null,
        description: bill.description,
        journalEntryId: entry.id,
        createdBy: finance.id,
        updatedBy: finance.id,
        createdAt: created,
        updatedAt: created,
      },
      select: { number: true },
    });
    await audit(tx, finance.id, 'finance.bill.created', 'bill', row.number, { entry: entry.number, currency: bill.currency }, created);
  }
  const payment = plan.payments.find((p) => p.entry === e.ref);
  if (payment) {
    const allocations: Array<{ invoiceId?: string; billId?: string; amount: string; createdAt: Date }> = [];
    for (const a of payment.allocations) {
      if (a.invoice) allocations.push({ invoiceId: await documentId(tx, 'invoice', a.invoice, plan), amount: a.amount, createdAt: created });
      if (a.bill) allocations.push({ billId: await documentId(tx, 'bill', a.bill, plan), amount: a.amount, createdAt: created });
    }
    const row = await tx.payment.create({
      data: {
        direction: payment.direction,
        partyId: ctx.parties.get(payment.party)!,
        bankAccountId: account(payment.bank).id,
        paymentDate: dbDate(payment.paymentDate),
        currency: payment.currency,
        exchangeRate: payment.exchangeRate,
        amount: payment.amount,
        method: payment.method,
        reference: payment.reference,
        journalEntryId: entry.id,
        createdBy: finance.id,
        createdAt: created,
        allocations: { create: allocations },
      },
      select: { id: true },
    });
    await audit(tx, finance.id, `finance.payment.${payment.direction}`, 'payment', row.id, { entry: entry.number, allocations: allocations.length, currency: payment.currency }, created);
  }
}

/**
 * Writes the demo books (see the header). Idempotent: an entry whose `demo-NNN` reference exists is left alone, parties and projects
 * are matched by name and code. Nothing is written when a prerequisite is missing (it throws a `DemoFinanceSeedError`). Each entry is
 * one transaction. `today` is the Pakistan day by default; a test passes a fixed one.
 */
export async function seedDemoFinance(prisma: PrismaClient, today: string = pkDate(new Date())): Promise<DemoFinanceSeedResult> {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo finance data in production.');
  const plan = buildDemoFinancePlan(today);

  // ---- what must exist first ----
  const accountRows = await prisma.ledgerAccount.findMany({
    where: { code: { in: [...DEMO_ACCOUNT_CODES] } },
    select: { id: true, code: true, name: true, archivedAt: true, statementRole: true, requiresOwnerApproval: true, children: { where: { archivedAt: null }, select: { id: true }, take: 1 } },
  });
  const finance = await prisma.employee.findUnique({ where: { empId: DEMO_MAKER }, select: { id: true, level: { select: { number: true } } } });
  const director = await prisma.employee.findUnique({ where: { empId: DEMO_APPROVER }, select: { id: true } });
  const settings = await prisma.financeSetting.findUnique({ where: { id: 1 } });
  const existing = new Set((await prisma.journalEntry.findMany({ where: { purpose: DEMO_PURPOSE, sourceRef: { in: plan.entries.map((e) => e.ref) } }, select: { sourceRef: true } })).map((r) => r.sourceRef));
  const todo = plan.entries.filter((e) => !existing.has(e.ref));
  const todoMonths = [...new Set(todo.map((e) => monthOf(e.date)))];
  const closed = todoMonths.length ? await prisma.financePeriod.findMany({ where: { month: { in: todoMonths }, status: { in: ['closed', 'closing'] } }, select: { month: true } }) : [];
  const problems = demoPrerequisiteProblems({
    accounts: new Map(accountRows.map((a) => [a.code, { name: a.name, archived: !!a.archivedAt, role: a.statementRole, hasChildren: a.children.length > 0 }])),
    financeFound: !!finance,
    directorFound: !!director,
    settingsFound: !!settings,
    closedMonths: closed.map((c) => c.month).sort(),
  });
  if (problems.length || !finance || !director || !settings) {
    throw new DemoFinanceSeedError(`The demo finance data was not loaded (nothing was written):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }

  // ---- parties, projects and the one saved rate (matched by name, code and day) ----
  const parties = new Map<string, string>();
  for (const p of plan.parties) {
    const found = await prisma.party.findFirst({ where: { kind: p.kind, name: p.name }, select: { id: true } });
    const row = found ?? (await prisma.party.create({ data: { kind: p.kind, name: p.name, email: p.email, country: p.country, currency: p.currency, createdBy: finance.id, updatedBy: finance.id }, select: { id: true } }));
    parties.set(p.key, row.id);
  }
  const projects = new Map<string, string>();
  for (const p of plan.projects) {
    const row = await prisma.financeProject.upsert({ where: { code: p.code }, update: {}, create: { code: p.code, name: p.name, createdBy: finance.id, updatedBy: finance.id }, select: { id: true } });
    projects.set(p.code, row.id);
  }
  await prisma.exchangeRate.upsert({
    where: { currency_rateDate: { currency: plan.usdRate.currency, rateDate: dbDate(plan.usdRate.date) } },
    update: {},
    create: { currency: plan.usdRate.currency, rateDate: dbDate(plan.usdRate.date), rate: plan.usdRate.rate, source: plan.usdRate.source, createdBy: finance.id },
  });

  // ---- the entries, oldest first, one transaction each ----
  const ctx: Ctx = {
    nowMs: Date.now(),
    finance: { id: finance.id, level: finance.level.number },
    director: { id: director.id },
    accounts: new Map(accountRows.map((a) => [a.code, { id: a.id, flagged: a.requiresOwnerApproval }])),
    parties,
    projects,
    notifyAbove: dec(settings.ownerNotifyAbove),
  };
  const result: DemoFinanceSeedResult = { entriesCreated: 0, entriesSkipped: plan.entries.length - todo.length, posted: 0, pending: 0, invoices: 0, bills: 0, payments: 0 };
  for (const e of todo) {
    await prisma.$transaction((tx) => writeEntry(tx, e, plan, ctx), { maxWait: 30_000, timeout: 30_000 });
    result.entriesCreated += 1;
    if (e.state === 'posted') result.posted += 1;
    else result.pending += 1;
    if (plan.invoices.some((i) => i.entry === e.ref)) result.invoices += 1;
    if (plan.bills.some((b) => b.entry === e.ref)) result.bills += 1;
    if (plan.payments.some((p) => p.entry === e.ref)) result.payments += 1;
  }
  return result;
}
