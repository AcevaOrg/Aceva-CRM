import { dec, ZERO, type DecimalInput } from '../src/common/money';
import { LedgerPostingPort } from '../src/finance/ledger-posting.port';
import { PrismaService } from '../src/prisma/prisma.service';
import { buildBalanceSheet } from '../src/statements/rules/balance-sheet';
import { buildCashFlow } from '../src/statements/rules/cash-flow';
import { buildComprehensiveIncome } from '../src/statements/rules/comprehensive-income';
import { buildEquityStatement } from '../src/statements/rules/equity-statement';
import { figuresOfEntries } from '../src/statements/rules/figures-from-lines.testkit';
import { GOLDEN_CREATED_ACCOUNTS, GOLDEN_ENTRIES, GOLDEN_OCI_ACCOUNT, GOLDEN_PROJECTS, type GoldenEntry } from '../src/statements/rules/golden-fixtures';
import { buildIncomeStatement } from '../src/statements/rules/income-statement';
import { listChecks, statementChecks } from '../src/statements/rules/statement-checks';
import type { AccountFigures, AccountMeta, FigureKey, Window } from '../src/statements/rules/statement-types';
import { buildTrialBalance } from '../src/statements/rules/trial-balance';
import { StatementDataService } from '../src/statements/statement-data.service';
import type { TestApp } from './helpers/app';
import { API, FINANCE, approveEntry, postEntry } from './helpers/finance-fixtures';

/**
 * Module 10 database-test support (pattern of `m7-support.ts`): loads the golden entries of design 4.19
 * (`src/statements/rules/golden-fixtures.ts`) into the test database through the real API and the shared `finance-fixtures.ts`, and
 * builds what the pure rules need from the real chart (`StatementDataService.accounts`).
 *
 * Dates. Every entry carries its exact date in the request (`date`, and the last day of the month for a revaluation), so the books do not
 * depend on the day a test runs and the fake clock is NOT moved: a clock that jumps forward ends the sessions of everybody signed in
 * (30 idle minutes). Tests that need the clock reset it in `afterAll`, as the other files do.
 *
 * Who does what (decision D26): Finance (ACV-0010) prepares every entry, the Director (ACV-0003) approves it.
 */

/** What `loadGolden` knows about the books it made. */
export interface GoldenBooks {
  /** Account id by code. */
  ids: Record<string, string>;
  /** Account code by id. */
  codes: Record<string, string>;
  /** Finance project id by code ('P1', 'P2'). */
  projects: Record<string, string>;
  /** The posted entry of each golden entry, by golden id ('G1'). */
  entries: Record<string, { id: string; number: string }>;
  /** The golden entries posted so far, in the order they were posted: the input of the pure reference. */
  posted: GoldenEntry[];
}

export interface LoadGoldenOptions {
  /** The entries to post, in this order. Default: the base set G1 to G16 and G18 (`GOLDEN_ENTRIES`). */
  entries?: readonly GoldenEntry[];
  /** More accounts the entries need besides the five of design 4.19 (the OCI reserve 3500 is added by itself when an entry uses it). */
  accounts?: readonly AccountMeta[];
}

class StepFailed extends Error {
  constructor(step: string, status: number, body: unknown) {
    super(`${step} failed: ${status} ${JSON.stringify(body)}`);
  }
}

// ------------------------------------------------------------------------------------------------------------------- accounts and projects

/**
 * Finds the chart by code and creates the accounts of `wanted` that are missing, through `POST /accounts` with their statement role
 * (and the OCI flag). Returns the code-to-id map of the whole chart, so a later call sees the accounts of an earlier one.
 */
export async function ensureAccounts(t: TestApp, wanted: readonly AccountMeta[]): Promise<Record<string, string>> {
  const list = await t.as(FINANCE).get(`${API}/accounts`);
  if (list.status !== 200) throw new StepFailed('Listing the chart of accounts', list.status, list.body);
  const ids: Record<string, string> = Object.fromEntries((list.body as Array<{ code: string; id: string }>).map((a) => [a.code, a.id]));
  for (const a of wanted) {
    if (ids[a.code]) continue;
    const created = await t.as(FINANCE).post(`${API}/accounts`).send({
      code: a.code,
      name: a.name,
      group: a.group,
      currency: a.currency,
      statementRole: a.role,
      ...(a.isOci ? { isOci: true } : {}),
    });
    if (created.status !== 201) throw new StepFailed(`Creating account ${a.code}`, created.status, created.body);
    ids[a.code] = (created.body as { id: string }).id;
  }
  return ids;
}

async function ensureProjects(t: TestApp): Promise<Record<string, string>> {
  const list = await t.as(FINANCE).get(`${API}/finance-projects`);
  if (list.status !== 200) throw new StepFailed('Listing the projects', list.status, list.body);
  const ids: Record<string, string> = Object.fromEntries((list.body as Array<{ code: string; id: string }>).map((p) => [p.code, p.id]));
  for (const code of GOLDEN_PROJECTS) {
    if (ids[code]) continue;
    const created = await t.as(FINANCE).post(`${API}/finance-projects`).send({ code, name: `Project ${code}` });
    if (created.status !== 201) throw new StepFailed(`Creating project ${code}`, created.status, created.body);
    ids[code] = (created.body as { id: string }).id;
  }
  return ids;
}

// ------------------------------------------------------------------------------------------------------------------- posting

/**
 * Posts the golden entries of design 4.19 into the test database, in the order given, and returns what it made. Missing accounts and the
 * projects P1 and P2 are created with the right group and role first. Manual entries go through `postEntry`; a payroll entry through
 * `LedgerPostingPort.createSystemEntry`; a revaluation through `POST /exchange-rates` and `POST /periods/<month>/revalue`; a reversal
 * through `POST /journal-entries/<id>/reverse`. Every entry is approved by the Director, so it is POSTED when this returns. Each posted
 * entry is checked against its golden lines (account by account, base PKR), so a fixture that drifts from the design fails here.
 */
export async function loadGolden(t: TestApp, opts: LoadGoldenOptions = {}): Promise<GoldenBooks> {
  const entries = opts.entries ?? GOLDEN_ENTRIES;
  const wanted: AccountMeta[] = [...GOLDEN_CREATED_ACCOUNTS, ...(opts.accounts ?? [])];
  if (entries.some((e) => e.lines.some((l) => l.code === GOLDEN_OCI_ACCOUNT.code))) wanted.push(GOLDEN_OCI_ACCOUNT);
  const ids = await ensureAccounts(t, wanted);
  const books: GoldenBooks = {
    ids,
    codes: Object.fromEntries(Object.entries(ids).map(([code, id]) => [id, code])),
    projects: await ensureProjects(t),
    entries: {},
    posted: [],
  };
  await postGolden(t, books, entries);
  return books;
}

/** Posts more golden entries into books `loadGolden` made (creates an account first when an entry needs one that is not in the chart yet). */
export async function postGolden(t: TestApp, books: GoldenBooks, entries: readonly GoldenEntry[], accounts: readonly AccountMeta[] = []): Promise<void> {
  const ids = await ensureAccounts(t, accounts);
  Object.assign(books.ids, ids);
  for (const [code, id] of Object.entries(ids)) books.codes[id] = code;
  for (const entry of entries) {
    if (books.entries[entry.id]) continue;
    const made =
      entry.source === 'revaluation' ? await postRevaluation(t, entry) : entry.source === 'payroll' ? await postPayroll(t, books, entry) : entry.reverses ? await postReversal(t, books, entry) : await postManual(t, books, entry);
    await expectPostedLike(t, books, entry, made.id);
    books.entries[entry.id] = made;
    books.posted.push(entry);
  }
}

/** A manual entry through the shared `postEntry`; a USD entry is posted in USD at its rate (the PKR amounts follow from the rate). */
async function postManual(t: TestApp, books: GoldenBooks, e: GoldenEntry): Promise<{ id: string; number: string }> {
  const usd = e.usdRate !== undefined;
  const number = await postEntry(t, {
    date: e.date,
    memo: e.description,
    ...(usd ? { currency: 'USD' as const, exchangeRate: e.usdRate } : {}),
    ...(e.project ? { projectId: books.projects[e.project] } : {}),
    lines: e.lines.map((l) => {
      const amount = usd ? l.usd : (l.debit ?? l.credit);
      if (amount === undefined) throw new Error(`Golden entry ${e.id} has a USD rate but a line of ${l.code} has no USD amount`);
      return l.debit !== undefined ? { account: l.code, debit: amount } : { account: l.code, credit: amount };
    }),
  });
  return { id: await entryId(t, number), number };
}

/** A payroll entry the way Module 8 makes it (through the ledger port, made by Finance), approved by the Director. */
async function postPayroll(t: TestApp, books: GoldenBooks, e: GoldenEntry): Promise<{ id: string; number: string }> {
  const prisma = t.app.get(PrismaService);
  const finance = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE }, select: { id: true } });
  const entry = await prisma.$transaction((tx) =>
    t.app.get(LedgerPostingPort).createSystemEntry(tx, {
      source: 'payroll',
      sourceRef: `golden-${e.id}`,
      purpose: 'salary',
      entryDate: e.date,
      description: e.description,
      makerId: finance.id,
      lines: e.lines.map((l) => ({ accountId: books.ids[l.code], ...(l.debit !== undefined ? { debit: dec(l.debit) } : { credit: dec(l.credit) }) })),
    }),
  );
  await approveEntry(t, entry.id);
  return { id: entry.id, number: entry.number };
}

/** A month-end revaluation: save the rate of the day, run `revalue` for the month, approve the entry it made. */
async function postRevaluation(t: TestApp, e: GoldenEntry): Promise<{ id: string; number: string }> {
  if (!e.rateToSave) throw new Error(`Golden entry ${e.id} is a revaluation but names no rate to save`);
  const saved = await t.as(FINANCE).post(`${API}/exchange-rates`).send({ date: e.rateToSave.date, rate: e.rateToSave.rate });
  if (saved.status !== 201 && saved.status !== 409) throw new StepFailed(`Saving the rate of ${e.rateToSave.date}`, saved.status, saved.body); // 409: already saved
  const made = await t.as(FINANCE).post(`${API}/periods/${e.date.slice(0, 7)}/revalue`).send({});
  if (made.status !== 201) throw new StepFailed(`Revaluing ${e.date.slice(0, 7)}`, made.status, made.body);
  const entry = made.body as { id: string; number: string };
  await approveEntry(t, entry.id);
  return { id: entry.id, number: entry.number };
}

/** The reversal of an earlier golden entry: a reversing draft (dated as the golden entry says), submitted by Finance, approved by the Director. */
async function postReversal(t: TestApp, books: GoldenBooks, e: GoldenEntry): Promise<{ id: string; number: string }> {
  const original = books.entries[e.reverses!];
  if (!original) throw new Error(`Golden entry ${e.id} reverses ${e.reverses}, which has not been posted`);
  const draft = await t.as(FINANCE).post(`${API}/journal-entries/${original.id}/reverse`).send({ reason: `Reversal of ${e.reverses} (golden test)`, date: e.date });
  if (draft.status !== 201) throw new StepFailed(`Reversing ${e.reverses}`, draft.status, draft.body);
  const reversal = draft.body as { id: string; number: string };
  const submitted = await t.as(FINANCE).post(`${API}/journal-entries/${reversal.id}/submit`).send({});
  if (submitted.status !== 200) throw new StepFailed(`Submitting the reversal of ${e.reverses}`, submitted.status, submitted.body);
  await approveEntry(t, reversal.id);
  return { id: reversal.id, number: reversal.number };
}

async function entryId(t: TestApp, number: string): Promise<string> {
  return (await t.app.get(PrismaService).journalEntry.findUniqueOrThrow({ where: { number }, select: { id: true } })).id;
}

/** The posted entry carries exactly the golden lines: status posted, the date, and per account the PKR debit and credit. */
async function expectPostedLike(t: TestApp, books: GoldenBooks, e: GoldenEntry, id: string): Promise<void> {
  const row = await t.app.get(PrismaService).journalEntry.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const date = row.entryDate.toISOString().slice(0, 10);
  if (row.status !== 'posted' || date !== e.date) throw new Error(`Golden entry ${e.id} was made as ${row.status} on ${date}, expected posted on ${e.date}`);
  const net = (lines: Array<{ accountId: string; baseDebit: DecimalInput; baseCredit: DecimalInput }>) => {
    const m = new Map<string, string>();
    for (const l of lines) m.set(l.accountId, dec(m.get(l.accountId) ?? 0).plus(dec(l.baseDebit)).minus(dec(l.baseCredit)).toFixed(2));
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  };
  const wanted = net(e.lines.map((l) => ({ accountId: books.ids[l.code], baseDebit: l.debit ?? '0', baseCredit: l.credit ?? '0' })));
  const got = net(row.lines);
  if (JSON.stringify(wanted) !== JSON.stringify(got)) throw new Error(`Golden entry ${e.id} was posted with other lines than the design: wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
}

/**
 * An entry that must NOT count in any statement: left as a draft, left waiting for approval, or rejected by the Director. The lines are
 * those of a golden entry. Returns the entry id.
 */
export async function leaveUnposted(t: TestApp, books: GoldenBooks, e: GoldenEntry, state: 'draft' | 'pending' | 'rejected'): Promise<string> {
  const created = await t.as(FINANCE).post(`${API}/journal-entries`).send({
    date: e.date,
    description: `${e.description} (${state})`,
    submit: state !== 'draft',
    lines: e.lines.map((l) => ({ accountId: books.ids[l.code], ...(l.debit !== undefined ? { debit: l.debit } : { credit: l.credit }) })),
  });
  if (created.status !== 201) throw new StepFailed(`Creating the ${state} entry`, created.status, created.body);
  const id = (created.body as { id: string }).id;
  if (state === 'rejected') {
    const rejected = await t.as('ACV-0003').post(`${API}/journal-entries/${id}/reject`).send({ reason: 'Rejected on purpose by the test' });
    if (rejected.status !== 200) throw new StepFailed('Rejecting the entry', rejected.status, rejected.body);
  }
  return id;
}

// ------------------------------------------------------------------------------------------------------------------- reading

/** The chart as the pure rules need it, read through the real `StatementDataService`. */
export function accountMetas(t: TestApp): Promise<AccountMeta[]> {
  return t.app.get(StatementDataService).accounts(t.app.get(PrismaService));
}

/** The pure reference (`figuresFromLines`) of golden entries for a window, over the real chart (ids are the real ids). */
export function referenceFigures(entries: readonly GoldenEntry[], accounts: readonly AccountMeta[], window: Window): AccountFigures[] {
  return figuresOfEntries(entries, accounts, window);
}

const NET_KEYS: readonly FigureKey[] = ['beforeFrom', 'inPeriod', 'uptoTo', 'beforeFy', 'fyToDate', 'fxOnCash'];

/** One account's figures as plain strings (two decimals); `foreign` is 'null' for no USD figure. */
export function figureStrings(f: AccountFigures | undefined, account: Pick<AccountMeta, 'currency'>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of NET_KEYS) out[key] = (f?.[key] ?? ZERO).toFixed(2);
  // A USD account with no figure row counts as USD 0.00 (the reference makes a zero row for any account that has a line at all).
  const foreign = f?.foreign ?? null;
  out.foreign = account.currency === 'USD' ? (foreign ?? ZERO).toFixed(2) : foreign === null ? 'null' : foreign.toFixed(2);
  return out;
}

/**
 * Every difference between two figure lists, account by account to the paisa (empty list = equal). An account missing from one side
 * counts as all zero; a PKR account must never carry a `foreign` figure; a row for an account that is not in `accounts` is a difference.
 */
export function figureDifferences(actual: readonly AccountFigures[], expected: readonly AccountFigures[], accounts: readonly AccountMeta[]): string[] {
  const a = new Map(actual.map((f) => [f.accountId, f]));
  const e = new Map(expected.map((f) => [f.accountId, f]));
  const known = new Set(accounts.map((x) => x.id));
  const out: string[] = [];
  for (const id of [...a.keys(), ...e.keys()]) if (!known.has(id)) out.push(`figures for an unknown account id ${id}`);
  for (const account of accounts) {
    const got = figureStrings(a.get(account.id), account);
    const want = figureStrings(e.get(account.id), account);
    for (const key of Object.keys(want)) if (got[key] !== want[key]) out.push(`${account.code} ${key}: ${got[key]} but expected ${want[key]}`);
  }
  return out;
}

/** The figures of a list by account code. */
export function figuresByCode(figures: readonly AccountFigures[], accounts: readonly AccountMeta[]): Map<string, AccountFigures> {
  const byId = new Map(figures.map((f) => [f.accountId, f]));
  const out = new Map<string, AccountFigures>();
  for (const a of accounts) {
    const f = byId.get(a.id);
    if (f) out.set(a.code, f);
  }
  return out;
}

/**
 * The whole chain from figures to statements, as the statements service will wire it: the five builders, the trial balance and the six
 * checks (checks 3 and 4 take the closing cash and closing equity of the cash flow and the equity statement).
 */
export function buildStatements(accounts: readonly AccountMeta[], figures: readonly AccountFigures[], window: Window) {
  const balanceSheet = buildBalanceSheet(accounts, figures, window);
  const income = buildIncomeStatement(accounts, figures);
  const comprehensive = buildComprehensiveIncome(accounts, figures);
  const cashFlow = buildCashFlow(accounts, figures);
  const equity = buildEquityStatement(accounts, figures);
  const trialBalance = buildTrialBalance(accounts, figures);
  const checks = listChecks(statementChecks(accounts, figures, window, { cash: cashFlow.totals.end, equity: equity.totals.end }));
  return { balanceSheet, income, comprehensive, cashFlow, equity, trialBalance, checks };
}

// ------------------------------------------------------------------------------------------------------------------- statements as plain strings

type Statements = ReturnType<typeof buildStatements>;
type Section = { title: string; lines: Array<{ key: string; code?: string; label: string; amount: { toFixed: (n: number) => string } | null; note?: string }> };

const sectionNamed = (sections: readonly Section[], title: string): Section => {
  const found = sections.find((s) => s.title === title);
  if (!found) throw new Error(`No section "${title}" (have ${sections.map((s) => s.title).join(', ')})`);
  return found;
};
const pairsOf = (section: Section): Array<[string, string]> => section.lines.map((l) => [l.label, l.amount === null ? '' : l.amount.toFixed(2)]);
const accountLinesOf = (section: Section): Array<[string, string]> => section.lines.filter((l) => l.key.startsWith('acc:')).map((l) => [l.code!, l.amount!.toFixed(2)]);

/**
 * The statements of `buildStatements` as the plain strings of the golden constants (`ExpectedSet` of `golden-fixtures.ts`: lines as
 * [label, amount] pairs, totals as two-decimal strings, cash flow lines by account code), so a test can compare the whole chain with
 * `toEqual(GOLDEN_JUL_AUG)` section by section.
 */
export function asExpectedSet(s: Statements) {
  const bs = s.balanceSheet;
  const is = s.income;
  const ci = s.comprehensive;
  const cf = s.cashFlow;
  const eq = s.equity;
  const money = (d: { toFixed: (n: number) => string }) => d.toFixed(2);
  const notes: Record<string, string> = {};
  for (const l of sectionNamed(bs.sections, 'Assets').lines) if (l.code && l.note) notes[l.code] = l.note;
  return {
    balanceSheet: {
      assets: pairsOf(sectionNamed(bs.sections, 'Assets')),
      liabilities: pairsOf(sectionNamed(bs.sections, 'Liabilities')),
      equity: pairsOf(sectionNamed(bs.sections, 'Equity')),
      notes,
      totals: {
        assets: money(bs.totals.assets),
        liabilities: money(bs.totals.liabilities),
        equity: money(bs.totals.equity),
        liabilitiesAndEquity: money(bs.totals.liabilitiesAndEquity),
        cash: money(bs.totals.cash),
        priorYearProfit: money(bs.totals.priorYearProfit),
        currentYearProfit: money(bs.totals.currentYearProfit),
      },
    },
    income: {
      revenue: pairsOf(sectionNamed(is.sections, 'Revenue')),
      operatingExpenses: pairsOf(sectionNamed(is.sections, 'Operating expenses')),
      other: pairsOf(sectionNamed(is.sections, 'Other income and costs')),
      totals: {
        revenue: money(is.totals.revenue),
        operatingExpenses: money(is.totals.operatingExpenses),
        operatingProfit: money(is.totals.operatingProfit),
        otherIncome: money(is.totals.otherIncome),
        otherCosts: money(is.totals.otherCosts),
        netProfit: money(is.totals.netProfit),
        expensesNetOfOtherIncome: money(is.totals.expensesNetOfOtherIncome),
      },
    },
    comprehensive: {
      profitOrLoss: pairsOf(sectionNamed(ci.sections, 'Profit or loss')),
      oci: pairsOf(sectionNamed(ci.sections, 'Other comprehensive income')),
      totals: { netProfit: money(ci.totals.netProfit), oci: money(ci.totals.oci), totalComprehensiveIncome: money(ci.totals.totalComprehensiveIncome) },
    },
    trialBalance: {
      rows: s.trialBalance.rows.map((r) => [r.code, r.debit === null ? null : money(r.debit), r.credit === null ? null : money(r.credit)] as [string, string | null, string | null]),
      totalDebit: money(s.trialBalance.totalDebit),
      totalCredit: money(s.trialBalance.totalCredit),
    },
    cashFlow: {
      operating: {
        profit: money(cf.totals.profit),
        depreciation: money(cf.totals.depreciation),
        fxAdjustment: money(cf.totals.fxAdjustment),
        workingCapital: accountLinesOf(sectionNamed(cf.sections, 'Operating activities')),
        oci: money(cf.totals.oci),
        net: money(cf.totals.operating),
      },
      investing: { lines: accountLinesOf(sectionNamed(cf.sections, 'Investing activities')), net: money(cf.totals.investing) },
      financing: { lines: accountLinesOf(sectionNamed(cf.sections, 'Financing activities')), net: money(cf.totals.financing) },
      fxEffect: money(cf.totals.fxEffect),
      netChange: money(cf.totals.netChange),
      start: money(cf.totals.start),
      end: money(cf.totals.end),
    },
    equity: {
      start: money(eq.totals.start),
      profit: money(eq.totals.profit),
      oci: money(eq.totals.oci),
      totalComprehensiveIncome: money(eq.totals.totalComprehensiveIncome),
      sharesIssued: money(eq.totals.sharesIssued),
      dividends: money(eq.totals.dividends),
      other: money(eq.totals.other),
      end: money(eq.totals.end),
    },
    checks: s.checks.map((c) => ({
      label: c.label,
      left: { label: c.left.label, amount: money(c.left.amount) },
      right: { label: c.right.label, amount: money(c.right.amount) },
      pass: c.pass,
    })),
  };
}
