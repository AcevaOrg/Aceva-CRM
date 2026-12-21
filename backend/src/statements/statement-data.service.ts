import { Injectable } from '@nestjs/common';
import {
  FINANCIAL_STATEMENT_TYPES,
  type AgingView,
  type BillsDueView,
  type Currency,
  type FinancialStatementCheckView,
  type FinancialStatementSectionView,
  type FinancialStatementType,
  type GeneralLedgerView,
  type JournalSource,
  type ProfitView,
  type TrialBalanceView,
} from '@aceva/contracts';
import {
  accountIdsOfClass,
  buildAging,
  cashAtMonthEnds as cashAtMonthEndsOf,
  cashBalance,
  classifyAccount,
  expenseByAccount,
  pnl as pnlOf,
  pnlByMonth as pnlByMonthOf,
  profitByKey,
  type AggregationAccount,
  type AgingSummary,
  type ExpenseAccountAmount,
  type LedgerNet,
  type MonthEndCash,
  type MonthlyLedgerNet,
  type MonthlyPnl,
  type OpenInvoice,
  type Pnl,
  type ProfitByResult,
} from '../analysis/rules/aggregation-rules';
import {
  DRILL_MAX_LINES,
  NONE_KEY,
  OTHER_SLICE_KEY,
  drillAmount,
  drillItems,
  drillKeyProblem,
  drillWindow,
  expenseDrillAccountIds,
  monthsBetween,
  type DrillItem,
  type DrillKind,
  type DrillLine,
} from '../analysis/rules/insights-rules';
import { REVERSAL_CHAIN_DEPTH } from '../analysis/rules/sheet-rows-rules';
import { dec, ZERO, type Decimal } from '../common/money';
import { dayOf, dbDate, DAY_PATTERN, MONTH_PATTERN } from '../common/pakistan-time';
import { Prisma, type StatementSnapshot } from '../generated/prisma/client';
import { badRequest, notFound } from '../finance/finance-errors';
import { LedgerQueryService } from '../finance/ledger-query.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TaxAccountMovement } from './rules/report-tables';
import type { StoredStatement } from './rules/statement-hash';
import { dayLabel } from './rules/statement-labels';
import type { StatementRole } from './rules/statement-roles';
import type { FinalFact, PeriodFact, PeriodStatus, SnapshotFact } from './rules/statement-status';
import { windowOf, type AccountFigures, type AccountMeta, type Window } from './rules/statement-types';
import { PKR_DISPLAY, usdDisplay, type DisplayCurrency } from './rules/statement-usd';

/** The database handle every method takes: the one connection, or the client of a transaction (the snapshot consumer reads inside one). */
export type StatementDb = PrismaService | Prisma.TransactionClient;

/** The content of a stored snapshot or final statement: PKR sections and checks, amounts as decimal strings (design 3.5). */
export interface StoredStatementContent {
  sections: FinancialStatementSectionView[];
  checks: FinancialStatementCheckView[];
}

/** A month of `finance_periods` with its events (what `resolveSource` and `closeNumber` read), plus who closed it and when. */
export interface PeriodRecord extends PeriodFact {
  /** The employee id (UUID) of the person who approved the close, or null. Never shown; the backfill job passes it on as the creator. */
  closedById: string | null;
  /** ISO instant of the approval, or null. */
  closedAt: string | null;
}

/** One stored statement of a closed month (`statement_snapshots`). It satisfies `SnapshotFact` and `StoredStatement` as it is. */
export interface StoredSnapshot extends SnapshotFact, StoredStatement {
  id: string;
  /** PKR per 1 USD (six decimals) fixed when the snapshot was taken, or null when no rate was saved. */
  usdRate: string | null;
  usdRateDate: string | null;
  source: 'close' | 'backfill';
  /** The employee id (UUID) of the Director who approved the close; null for a backfill with no known approver. Never shown. */
  createdById: string | null;
}

/** One saved version of a month's five statements. `byEmpId` is the Emp-ID of the approver (never the UUID). */
export interface SnapshotVersion {
  version: number;
  /** ISO instant of the first row of the version. */
  createdAt: string;
  byEmpId: string | null;
  source: 'close' | 'backfill';
  /** The statement types stored for the version, in the order of `FINANCIAL_STATEMENT_TYPES`. */
  types: FinancialStatementType[];
}

/** A statement the Director marked final (`statement_finals`). It satisfies `FinalFact` and `StoredStatement` as it is. */
export interface StoredFinal extends FinalFact, StoredStatement {
  id: string;
  usdRate: string | null;
  usdRateDate: string | null;
  /** The employee id (UUID) of the Director. Never shown; `markedByEmpId` is. */
  markedById: string;
}

const STATEMENT_TYPE_ORDER: readonly string[] = FINANCIAL_STATEMENT_TYPES;
const DEFAULT_FINANCE_YEAR_START_MONTH = 7;

function assertDay(day: string, what: string): void {
  if (!DAY_PATTERN.test(day)) throw new RangeError(`${what} must be a day like 2026-08-31, not ${day}`);
}

function assertMonth(month: string): void {
  if (!MONTH_PATTERN.test(month)) throw new RangeError(`A month must look like 2026-08, not ${month}`);
}

/** Row shapes of the raw queries (every amount is cast to text in SQL so no float and no driver-specific number type is involved). */
interface FigureRow {
  account_id: string;
  before_from: string;
  in_period: string;
  upto_to: string;
  before_fy: string;
  fy_to_date: string;
  foreign_usd: string | null;
}
interface FxOnCashRow {
  account_id: string;
  fx_on_cash: string;
}
interface TaxRow {
  account_id: string;
  code: string;
  name: string;
  kind: 'tax_payable' | 'tax_asset';
  archived: boolean;
  before_from: string;
  debits: string;
  credits: string;
}
/** Module 11 rows: posted lines of one account summed in base PKR, by month or by project/client tag, and the drill-down queries. */
interface NetRow {
  account_id: string;
  debit: string;
  credit: string;
}
interface MonthNetRow extends NetRow {
  /** 'YYYY-MM'; null for the lines dated before the range (the opening balance). */
  month: string | null;
}
interface TaggedNetRow extends NetRow {
  key: string | null;
  label: string | null;
}
interface DrillTotalRow extends NetRow {
  lines: number;
}
interface DrillLineRow extends NetRow {
  line_id: string;
  entry_id: string;
  entry_number: string;
  date: string;
  account_code: string;
  account_name: string;
  description: string;
  party_name: string | null;
}

/** The first and last day a day-range query reads when a side is open (PostgreSQL's `date` holds both). */
const DAY_MIN = '0001-01-01';
const DAY_MAX = '9999-12-31';

/** What `drill` hands back: the newest ledger lines with the exact total, or (for an aging bucket) the unpaid invoices. */
export type DrillResult =
  | {
      kind: 'lines';
      /** The name of the account, project or client a key stands for; undefined for a month, `other` or `none`. */
      label: string | undefined;
      /** At most `DRILL_MAX_LINES` lines, newest first. PKR amounts. */
      items: DrillItem[];
      /** How many lines there are behind the figure (not the length of `items`). */
      count: number;
      /** The exact total of ALL those lines (an aggregate over the database, never the sum of the page). */
      total: Decimal;
    }
  | { kind: 'invoices'; aging: AgingSummary };

const EMPTY_DRILL: Extract<DrillResult, { kind: 'lines' }> = { kind: 'lines', label: undefined, items: [], count: 0, total: ZERO };

/**
 * The extra condition of a project or client drill-down (parameterised; the key was checked as a UUID or `none` by `drillKeyProblem`).
 * A project is the one on the ENTRY; a client is the party on the LINE, and only a party of kind client counts (a vendor on a line is
 * "no client"), exactly the grouping of `profitByProjectOrClient` and of M9's `profitByProject` and `profitByClient`.
 */
function drillTag(kind: DrillKind, key: string): Prisma.Sql {
  if (kind === 'project') return key === NONE_KEY ? Prisma.sql`AND e.project_id IS NULL` : Prisma.sql`AND e.project_id = ${key}::uuid`;
  if (kind === 'client') {
    return key === NONE_KEY
      ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM parties q WHERE q.id = l.party_id AND q.kind = 'client')`
      : Prisma.sql`AND EXISTS (SELECT 1 FROM parties q WHERE q.id = l.party_id AND q.kind = 'client' AND q.id = ${key}::uuid)`;
  }
  return Prisma.empty;
}

/**
 * Rule S1 for the drill-down (the same rule as the rows of the sheet, `rowWhere`): a caller without `payroll.view` gets no line of an
 * entry whose source is one of `hidden`, nor of a reversal whose chain of "the entry it reverses" reaches such a source within
 * `REVERSAL_CHAIN_DEPTH` entries (a longer chain is hidden too: fail closed). The recursive part walks `reversal_of_id` upwards from
 * the entry `e` of the surrounding query. Nothing is added when nothing is hidden.
 */
function hiddenSourceFilter(hidden: readonly JournalSource[]): Prisma.Sql {
  if (hidden.length === 0) return Prisma.empty;
  return Prisma.sql`AND NOT EXISTS (
         WITH RECURSIVE chain(source, reversal_of_id, depth) AS (
           SELECT e.source::text, e.reversal_of_id, 1
           UNION ALL
           SELECT y.source::text, y.reversal_of_id, c.depth + 1
             FROM chain c JOIN journal_entries y ON y.id = c.reversal_of_id
            WHERE c.depth < ${REVERSAL_CHAIN_DEPTH}
         )
         SELECT 1 FROM chain
          WHERE source IN (${Prisma.join([...hidden])}) OR (depth = ${REVERSAL_CHAIN_DEPTH} AND reversal_of_id IS NOT NULL)
       )`;
}

/**
 * Module 10: the data layer behind the statements and reports. ONE service for everything the statement builders, the snapshot
 * consumer, the exports and (later) Module 11's insights read from the ledger (RECONCILIATION A.10, A.11, B7).
 *
 * EXTENDING IT. Module 11 adds its own methods to THIS class (`pnl`, `pnlByMonth`, `cashAt`, `receivables`, `displayRate`) after this
 * task; do not create a second aggregation service. Rules for a new method:
 *   - the first parameter is `db: StatementDb` when the method reads the database itself, so a caller can read inside one
 *     transaction (a snapshot is built from ONE consistent view of the books);
 *   - only POSTED entries count (`journal_entries.status = 'posted'`), amounts are the BASE PKR columns (`base_debit`, `base_credit`) and
 *     are returned as `Decimal` (raw SQL casts them to text first and wraps them in `dec`); days are 'YYYY-MM-DD' strings, months 'YYYY-MM';
 *   - raw SQL uses Prisma's tagged `$queryRaw` with parameters; user input is never joined into a SQL string;
 *   - the meaning of "cash" and "exchange" must stay equal to `rules/statement-roles.ts` (`isCashAccount`, role `fx`); a database test
 *     proves the SQL equals the pure reference `figuresFromLines` on the golden entries.
 *
 * The report feeds at the end (`trialBalance`, `generalLedger`, `receivablesAging`, `payablesDue`, `profitByProject`, `profitByClient`)
 * delegate to M9's `LedgerQueryService`, which reads through its own connection; they take no `db` argument.
 */
@Injectable()
export class StatementDataService {
  constructor(private readonly ledger: LedgerQueryService) {}

  // ------------------------------------------------------------------------------------------------------ chart and settings

  /**
   * Every ledger account (archived ones too: an archived account can still hold a balance), by code, as the rules see it. A header
   * account is one with at least one active child, like M9's `AccountView.isHeader`.
   */
  async accounts(db: StatementDb): Promise<AccountMeta[]> {
    const rows = await db.ledgerAccount.findMany({
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        group: true,
        statementRole: true,
        isOci: true,
        isBank: true,
        parentId: true,
        currency: true,
        children: { where: { archivedAt: null }, select: { id: true }, take: 1 },
      },
    });
    return rows.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      group: a.group,
      role: a.statementRole as StatementRole | null,
      isOci: a.isOci,
      isBank: a.isBank,
      parentId: a.parentId,
      isHeader: a.children.length > 0,
      currency: a.currency,
    }));
  }

  /** The first month of the finance year (`finance_settings`, default 7 = July when the row is missing). */
  async financeYearStartMonth(db: StatementDb): Promise<number> {
    const row = await db.financeSetting.findUnique({ where: { id: 1 }, select: { financeYearStartMonth: true } });
    return row?.financeYearStartMonth ?? DEFAULT_FINANCE_YEAR_START_MONTH;
  }

  /** The window of a range: the finance year that holds `to`, from the saved start month. */
  async window(db: StatementDb, from: string, to: string): Promise<Window> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    return windowOf(from, to, await this.financeYearStartMonth(db));
  }

  // ------------------------------------------------------------------------------------------------------ the figures

  /**
   * The posted figures of every account that has a posted line dated on or before `window.to`, all in base PKR, as net (debit minus
   * credit), by account id (an account with no such line has no row: its figures are all zero). ONE grouped SQL with
   * `SUM(...) FILTER (WHERE ...)` for the five windows of design 4.1, one grouped query for `fxOnCash`, and `foreign` in the first query:
   *
   *   uptoTo     posted, dated on or before `to`            beforeFrom  dated before `from`
   *   inPeriod   dated from `from` to `to`                  beforeFy    dated before `fyStart`
   *   fyToDate   dated from `fyStart` to `to`
   *   fxOnCash   cash accounts' share of the pure exchange entries dated `from`..`to`: a posted entry whose lines are ONLY cash and fx
   *              accounts, at least one of each (a revaluation and its reversal)
   *   foreign    USD accounts only: USD debit minus credit of the lines of USD-currency entries up to `to`; null for a PKR account
   *
   * "Cash" is an asset with statement role `cash`, or with the bank flag while the role is empty; "fx" is an income OR an expense account
   * with role `fx` (a gain or a loss). Both mirror `isCashAccount` and `roleAllowedForGroup` of `rules/statement-roles.ts` and the
   * reference `figures-from-lines.testkit.ts` (role `fx` in any group).
   */
  async figures(db: StatementDb, window: Window): Promise<AccountFigures[]> {
    assertDay(window.from, 'from');
    assertDay(window.to, 'to');
    assertDay(window.fyStart, 'fyStart');
    const { from, to, fyStart } = window;

    const [rows, fxRows] = await Promise.all([
      db.$queryRaw<FigureRow[]>`
        SELECT l.account_id::text AS account_id,
               COALESCE(SUM(l.base_debit - l.base_credit) FILTER (WHERE e.entry_date < ${from}::date), 0)::text AS before_from,
               COALESCE(SUM(l.base_debit - l.base_credit) FILTER (WHERE e.entry_date >= ${from}::date), 0)::text AS in_period,
               COALESCE(SUM(l.base_debit - l.base_credit), 0)::text AS upto_to,
               COALESCE(SUM(l.base_debit - l.base_credit) FILTER (WHERE e.entry_date < ${fyStart}::date), 0)::text AS before_fy,
               COALESCE(SUM(l.base_debit - l.base_credit) FILTER (WHERE e.entry_date >= ${fyStart}::date), 0)::text AS fy_to_date,
               CASE WHEN a.currency = 'USD' THEN COALESCE(SUM(l.debit - l.credit) FILTER (WHERE e.currency = 'USD'), 0)::text END AS foreign_usd
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
          JOIN ledger_accounts a ON a.id = l.account_id
         WHERE e.status = 'posted' AND e.entry_date <= ${to}::date
         GROUP BY l.account_id, a.code, a.currency
         ORDER BY a.code`,
      db.$queryRaw<FxOnCashRow[]>`
        WITH tagged AS (
          SELECT l.entry_id, l.account_id, l.base_debit, l.base_credit,
                 (a.account_group = 'asset' AND (COALESCE(a.statement_role = 'cash', false) OR (a.statement_role IS NULL AND a.is_bank))) AS is_cash,
                 (a.account_group IN ('income', 'expense') AND COALESCE(a.statement_role = 'fx', false)) AS is_fx
            FROM journal_lines l
            JOIN journal_entries e ON e.id = l.entry_id
            JOIN ledger_accounts a ON a.id = l.account_id
           WHERE e.status = 'posted' AND e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date
        ), pure_exchange AS (
          SELECT entry_id FROM tagged GROUP BY entry_id
          HAVING bool_and(is_cash OR is_fx) AND bool_or(is_cash) AND bool_or(is_fx)
        )
        SELECT t.account_id::text AS account_id, SUM(t.base_debit - t.base_credit)::text AS fx_on_cash
          FROM tagged t
         WHERE t.is_cash AND t.entry_id IN (SELECT entry_id FROM pure_exchange)
         GROUP BY t.account_id`,
    ]);

    const fxByAccount = new Map(fxRows.map((r) => [r.account_id, dec(r.fx_on_cash)]));
    return rows.map((r) => ({
      accountId: r.account_id,
      beforeFrom: dec(r.before_from),
      inPeriod: dec(r.in_period),
      uptoTo: dec(r.upto_to),
      beforeFy: dec(r.before_fy),
      fyToDate: dec(r.fy_to_date),
      fxOnCash: fxByAccount.get(r.account_id) ?? ZERO,
      foreign: r.foreign_usd === null ? null : dec(r.foreign_usd),
    }));
  }

  // ------------------------------------------------------------------------------------------------------ the USD rate

  /**
   * The latest saved USD rate dated on or before `day`: PKR per 1 USD with six decimals (the way Module 9 stores it in
   * `exchange_rates` and uses it on entries), and the day it was saved for. Null when no rate is saved on or before that day.
   */
  async rateOn(db: StatementDb, day: string): Promise<{ date: string; rate: string } | null> {
    assertDay(day, 'The rate day');
    const row = await db.exchangeRate.findFirst({ where: { currency: 'USD', rateDate: { lte: dbDate(day) } }, orderBy: { rateDate: 'desc' }, select: { rateDate: true, rate: true } });
    return row ? { date: dayOf(row.rateDate), rate: dec(row.rate).toFixed(6) } : null;
  }

  // ------------------------------------------------------------------------------------------------------ months and their status

  /**
   * The status of each month in `months` (in the order given, repeated months once), with its events in time order. A month with no
   * `finance_periods` row is `open` with no events (a month is open until somebody closes it).
   */
  async periodStatus(db: StatementDb, months: readonly string[]): Promise<PeriodRecord[]> {
    const wanted = [...new Set(months)];
    wanted.forEach(assertMonth);
    if (!wanted.length) return [];
    const rows = await db.financePeriod.findMany({
      where: { month: { in: wanted } },
      include: { events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { action: true, createdAt: true } } },
    });
    const byMonth = new Map(rows.map((r) => [r.month, r]));
    return wanted.map((month) => {
      const row = byMonth.get(month);
      return {
        month,
        status: (row?.status ?? 'open') as PeriodStatus,
        events: (row?.events ?? []).map((e) => ({ action: e.action, at: e.createdAt.toISOString() })),
        closedById: row?.closedBy ?? null,
        closedAt: row?.closedAt?.toISOString() ?? null,
      };
    });
  }

  // ------------------------------------------------------------------------------------------------------ snapshots and finals

  /** Every stored statement of a month (all versions, all types), oldest version first. */
  async snapshotsFor(db: StatementDb, month: string): Promise<StoredSnapshot[]> {
    assertMonth(month);
    const rows = await db.statementSnapshot.findMany({ where: { month }, orderBy: [{ version: 'asc' }, { statementType: 'asc' }] });
    return rows.map(toStoredSnapshot);
  }

  /** The highest version stored for a month and statement type, or null. */
  async latestSnapshot(db: StatementDb, month: string, type: FinancialStatementType): Promise<StoredSnapshot | null> {
    assertMonth(month);
    const row = await db.statementSnapshot.findFirst({ where: { month, statementType: type }, orderBy: { version: 'desc' } });
    return row ? toStoredSnapshot(row) : null;
  }

  /** One named version of a month's statement (an old snapshot opened on purpose), or null. */
  async snapshotVersion(db: StatementDb, month: string, type: FinancialStatementType, version: number): Promise<StoredSnapshot | null> {
    assertMonth(month);
    const row = await db.statementSnapshot.findUnique({ where: { month_version_statementType: { month, version, statementType: type } } });
    return row ? toStoredSnapshot(row) : null;
  }

  /** The saved versions of a month, oldest first: when, by whom (Emp-ID), from where, and which statement types it holds. */
  async versions(db: StatementDb, month: string): Promise<SnapshotVersion[]> {
    assertMonth(month);
    const rows = await db.statementSnapshot.findMany({
      where: { month },
      orderBy: [{ version: 'asc' }, { createdAt: 'asc' }],
      select: { version: true, statementType: true, createdAt: true, source: true, createdBy: true },
    });
    const empIds = await this.empIds(db, rows.map((r) => r.createdBy));
    const byVersion = new Map<number, SnapshotVersion>();
    for (const r of rows) {
      const known = byVersion.get(r.version);
      if (known) {
        known.types.push(r.statementType as FinancialStatementType);
      } else {
        byVersion.set(r.version, {
          version: r.version,
          createdAt: r.createdAt.toISOString(),
          byEmpId: r.createdBy ? (empIds.get(r.createdBy) ?? null) : null,
          source: r.source as 'close' | 'backfill',
          types: [r.statementType as FinancialStatementType],
        });
      }
    }
    return [...byVersion.values()].map((v) => ({ ...v, types: [...v.types].sort((a, b) => STATEMENT_TYPE_ORDER.indexOf(a) - STATEMENT_TYPE_ORDER.indexOf(b)) }));
  }

  /** The statements marked final for exactly this type and range, the latest mark first (a reopen and a new close allows a new mark). */
  async finalsFor(db: StatementDb, type: FinancialStatementType, from: string, to: string): Promise<StoredFinal[]> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const rows = await db.statementFinal.findMany({ where: { statementType: type, fromDate: dbDate(from), toDate: dbDate(to) }, orderBy: { markedAt: 'desc' } });
    const empIds = await this.empIds(db, rows.map((r) => r.markedBy));
    return rows.map((r) => ({
      id: r.id,
      type: r.statementType as FinancialStatementType,
      from: dayOf(r.fromDate),
      to: dayOf(r.toDate),
      financeYearStartMonth: r.financeYearStartMonth,
      usdRate: r.usdRate === null ? null : dec(r.usdRate).toFixed(6),
      usdRateDate: r.usdRateDate ? dayOf(r.usdRateDate) : null,
      content: r.content as unknown as StoredStatementContent,
      contentSha256: r.contentSha256,
      markedAt: r.markedAt.toISOString(),
      markedById: r.markedBy,
      markedByEmpId: empIds.get(r.markedBy) ?? null,
    }));
  }

  private async empIds(db: StatementDb, ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (!wanted.length) return new Map();
    const people = await db.employee.findMany({ where: { id: { in: wanted } }, select: { id: true, empId: true } });
    return new Map(people.map((p) => [p.id, p.empId]));
  }

  // ------------------------------------------------------------------------------------------------------ tax payable summary

  /**
   * The tax payable summary (design 4.16): one row per account whose statement role is `tax_payable` or `tax_asset`, in base PKR from
   * POSTED lines: `beforeFrom` = debit minus credit before `from`, `debits` and `credits` = the sums of the lines dated `from`..`to`.
   * `rules/report-tables.ts` (`taxPayableTable`) turns the rows into opening, added, paid and closing. An archived account is left out
   * when it has no balance and no movement; an active one is always listed.
   */
  async taxPayable(db: StatementDb, from: string, to: string): Promise<TaxAccountMovement[]> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const rows = await db.$queryRaw<TaxRow[]>`
      SELECT a.id::text AS account_id, a.code AS code, a.name AS name, a.statement_role::text AS kind, (a.archived_at IS NOT NULL) AS archived,
             COALESCE(SUM(l.base_debit - l.base_credit) FILTER (WHERE e.entry_date < ${from}::date), 0)::text AS before_from,
             COALESCE(SUM(l.base_debit) FILTER (WHERE e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date), 0)::text AS debits,
             COALESCE(SUM(l.base_credit) FILTER (WHERE e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date), 0)::text AS credits
        FROM ledger_accounts a
        LEFT JOIN journal_lines l ON l.account_id = a.id
        LEFT JOIN journal_entries e ON e.id = l.entry_id AND e.status = 'posted' AND e.entry_date <= ${to}::date
       WHERE a.statement_role IN ('tax_payable', 'tax_asset')
       GROUP BY a.id, a.code, a.name, a.statement_role, a.archived_at
       ORDER BY a.code`;
    return rows
      .filter((r) => !r.archived || !dec(r.before_from).isZero() || !dec(r.debits).isZero() || !dec(r.credits).isZero())
      .map((r) => ({ accountId: r.account_id, code: r.code, name: r.name, kind: r.kind, beforeFrom: dec(r.before_from), debits: dec(r.debits), credits: dec(r.credits) }));
  }

  // ------------------------------------------------------------------------------------------------------ Module 11: the figures behind the graphs

  /**
   * The chart as the Module 11 rules see it: every ledger account (archived ones too) with the fields `classifyAccount` reads (the
   * ONE class function of `finance/figures/account-classes.ts`): group, bank flag, OCI flag and system role. Classification is always
   * done on these objects in TypeScript, never as a database filter (a NULL system role must stay "revenue").
   */
  async aggregationAccounts(db: StatementDb): Promise<AggregationAccount[]> {
    const rows = await db.ledgerAccount.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, group: true, isBank: true, isOci: true, systemRole: true, statementRole: true },
    });
    return rows.map((a) => ({ id: a.id, code: a.code, name: a.name, group: a.group, isBank: a.isBank, isOci: a.isOci, systemRole: a.systemRole, statementRole: a.statementRole }));
  }

  /** Posted lines dated `from`..`to` (either side open), summed in base PKR per account. ONE grouped query. */
  private async netByAccount(db: StatementDb, range: { from?: string; to?: string }): Promise<LedgerNet[]> {
    const from = range.from ?? DAY_MIN;
    const to = range.to ?? DAY_MAX;
    const rows = await db.$queryRaw<NetRow[]>`
      SELECT l.account_id::text AS account_id, SUM(l.base_debit)::text AS debit, SUM(l.base_credit)::text AS credit
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE e.status = 'posted' AND e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date
       GROUP BY l.account_id`;
    return rows.map((r) => ({ accountId: r.account_id, debit: r.debit, credit: r.credit }));
  }

  /**
   * Revenue, other income, expenses and net profit of the days `from`..`to` (design A2): revenue = credit - debit over class revenue,
   * other income = credit - debit over the exchange gain or loss account (it can be negative), expenses = debit - credit over class
   * expense, profit = revenue + other income - expenses. Other comprehensive income and cash never reach profit.
   */
  async pnl(db: StatementDb, from: string, to: string): Promise<Pnl> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const [accounts, rows] = await Promise.all([this.aggregationAccounts(db), this.netByAccount(db, { from, to })]);
    return pnlOf(accounts, rows);
  }

  /**
   * The same figures for each calendar month the range touches, zero filled (a month with no posted line is all zeros). A partial month
   * holds only the days inside the range, so the months add up to `pnl(from, to)` (invariant I1). ONE grouped query by account and month.
   */
  async pnlByMonth(db: StatementDb, from: string, to: string): Promise<MonthlyPnl[]> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const months = monthsBetween(from, to);
    const [accounts, rows] = await Promise.all([
      this.aggregationAccounts(db),
      db.$queryRaw<MonthNetRow[]>`
        SELECT l.account_id::text AS account_id, to_char(e.entry_date, 'YYYY-MM') AS month,
               SUM(l.base_debit)::text AS debit, SUM(l.base_credit)::text AS credit
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
         WHERE e.status = 'posted' AND e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date
         GROUP BY 1, 2`,
    ]);
    return pnlByMonthOf(accounts, rows.map((r) => ({ accountId: r.account_id, month: r.month!, debit: r.debit, credit: r.credit })), months);
  }

  /** Cash and bank at the end of `day`: debit - credit over class cash (every bank account), posted lines dated on or before the day. */
  async cashAt(db: StatementDb, day: string): Promise<Decimal> {
    assertDay(day, 'The day');
    const [accounts, rows] = await Promise.all([this.aggregationAccounts(db), this.netByAccount(db, { to: day })]);
    return cashBalance(accounts, rows);
  }

  /**
   * Cash at the end of each month of the range (the last month: at `to`) and the movement of each month. ONE grouped query: the lines
   * dated before `from` come back with no month (the opening balance), the others by month.
   */
  async cashAtMonthEnds(db: StatementDb, from: string, to: string): Promise<MonthEndCash[]> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const months = monthsBetween(from, to);
    const [accounts, rows] = await Promise.all([
      this.aggregationAccounts(db),
      db.$queryRaw<MonthNetRow[]>`
        SELECT l.account_id::text AS account_id,
               CASE WHEN e.entry_date < ${from}::date THEN NULL ELSE to_char(e.entry_date, 'YYYY-MM') END AS month,
               SUM(l.base_debit)::text AS debit, SUM(l.base_credit)::text AS credit
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
         WHERE e.status = 'posted' AND e.entry_date <= ${to}::date
         GROUP BY 1, 2`,
    ]);
    const opening: LedgerNet[] = rows.filter((r) => r.month === null).map((r) => ({ accountId: r.account_id, debit: r.debit, credit: r.credit }));
    const inside: MonthlyLedgerNet[] = rows.filter((r) => r.month !== null).map((r) => ({ accountId: r.account_id, month: r.month!, debit: r.debit, credit: r.credit }));
    return cashAtMonthEndsOf(accounts, opening, inside, months);
  }

  /**
   * Unpaid client invoices "as at" `asOf` (design A5, M9's rule): four buckets by days since the ISSUE date, an invoice issued after
   * `asOf` does not exist yet, and a payment counts as paid only when its entry is posted and dated on or before `asOf`
   * (`LedgerQueryService.allocationTotals(..., asOf)`). Reads through `db`, so a caller can read inside one transaction. The amounts are
   * the open balance in PKR (`open x the invoice's rate`, rounded to the paisa, exactly as M9's `receivablesAging` does it).
   */
  async receivables(db: StatementDb, asOf: string): Promise<AgingSummary> {
    assertDay(asOf, 'asOf');
    const invoices = await db.invoice.findMany({
      where: { cancelledAt: null, status: 'issued', issueDate: { lte: dbDate(asOf) } },
      include: { party: { select: { name: true } } },
      orderBy: { issueDate: 'asc' },
    });
    const entryIds = invoices.map((i) => i.journalEntryId).filter((x): x is string => !!x);
    const postedRows = entryIds.length ? await db.journalEntry.findMany({ where: { id: { in: entryIds }, status: 'posted' }, select: { id: true } }) : [];
    const posted = new Set(postedRows.map((r) => r.id));
    // An invoice with no ledger entry of its own (the manual workflow) is owed from the day it is issued.
    const live = invoices.filter((i) => !i.journalEntryId || posted.has(i.journalEntryId));
    const paid = await this.ledger.allocationTotals('invoice', live.map((i) => i.id), db, asOf);
    const open: OpenInvoice[] = live.map((inv) => {
      const left = dec(inv.total).minus(paid.get(inv.id)?.paid ?? ZERO);
      return {
        id: inv.id,
        number: inv.number,
        entryId: inv.journalEntryId,
        partyId: inv.partyId,
        partyName: inv.party.name,
        issueDate: dayOf(inv.issueDate),
        dueDate: dayOf(inv.dueDate),
        openBase: left.lte(0) ? ZERO : left.times(inv.exchangeRate).toDecimalPlaces(2),
      };
    });
    return buildAging(open, asOf);
  }

  /**
   * The net amount of every expense account that has a posted line in the days `from`..`to`, largest first (a refund can make it zero or
   * negative). The expense breakdown and its drill-down both take their slices from the SAME rows, so they always agree.
   */
  async expenseBreakdown(db: StatementDb, from: string, to: string): Promise<ExpenseAccountAmount[]> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const [accounts, rows] = await Promise.all([this.aggregationAccounts(db), this.netByAccount(db, { from, to })]);
    return expenseByAccount(accounts, rows);
  }

  /**
   * Profit by project (the project on the entry) or by client (the client tagged on the line; a vendor on a line is "no client"), the
   * way M9's `profitByProject` and `profitByClient` group them, but from the classes of `account-classes.ts` and in ONE grouped query.
   * Rows are sorted by profit; the lines with no tag come back apart as `untagged`; rows + untagged = the net profit of the same days.
   */
  async profitByProjectOrClient(db: StatementDb, from: string, to: string, by: 'project' | 'client'): Promise<ProfitByResult> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const untaggedLabel = by === 'project' ? 'No project' : 'No client';
    const [accounts, rows] = await Promise.all([
      this.aggregationAccounts(db),
      by === 'project'
        ? db.$queryRaw<TaggedNetRow[]>`
            SELECT l.account_id::text AS account_id, e.project_id::text AS key, (pr.code || ' ' || pr.name) AS label,
                   SUM(l.base_debit)::text AS debit, SUM(l.base_credit)::text AS credit
              FROM journal_lines l
              JOIN journal_entries e ON e.id = l.entry_id
              LEFT JOIN finance_projects pr ON pr.id = e.project_id
             WHERE e.status = 'posted' AND e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date
             GROUP BY l.account_id, e.project_id, pr.code, pr.name`
        : db.$queryRaw<TaggedNetRow[]>`
            SELECT l.account_id::text AS account_id,
                   CASE WHEN p.kind = 'client' THEN l.party_id::text END AS key,
                   CASE WHEN p.kind = 'client' THEN p.name END AS label,
                   SUM(l.base_debit)::text AS debit, SUM(l.base_credit)::text AS credit
              FROM journal_lines l
              JOIN journal_entries e ON e.id = l.entry_id
              LEFT JOIN parties p ON p.id = l.party_id
             WHERE e.status = 'posted' AND e.entry_date >= ${from}::date AND e.entry_date <= ${to}::date
             GROUP BY 1, 2, 3`,
    ]);
    return profitByKey(
      accounts,
      rows.map((r) => ({ accountId: r.account_id, debit: r.debit, credit: r.credit, key: r.key, label: r.label ?? untaggedLabel })),
      untaggedLabel,
    );
  }

  /**
   * The lines (or, for an aging bucket, the invoices) behind a bar or a slice (design 5.5 #18). Amounts are PKR: what each line adds to
   * the figure it sits behind (`drillAmount`), so the lines add up to the exact PKR total. The total and the count come from ONE grouped
   * query over ALL the lines, never from the page that is shown, so a list cut at `DRILL_MAX_LINES` still has the exact total.
   *
   * The classes of each kind come from `account-classes.ts` (`accountIdsOfClass`); `expense-account` uses the same top-N split as the
   * expense breakdown (`expenseDrillAccountIds`), so `other` is exactly the "Everything else" slice. For `aging-bucket` the day is
   * `to` (the caller passes the report day) and the answer is the whole aging: the caller picks the bucket.
   * `limit` is the most lines loaded (the route's `DRILL_MAX_LINES`; a test lowers it). 404 for an expense account, project or client
   * that does not exist. `hidden` are the entry sources the caller may not see (rule S1: `hiddenSources(permissions)`); their lines
   * are left out of the list, the count AND the total, so the total can never reveal what the list hides. Empty = everything.
   */
  async drill(
    db: StatementDb,
    kind: DrillKind,
    key: string,
    from: string,
    to: string,
    top?: number | null,
    limit: number = DRILL_MAX_LINES,
    hidden: readonly JournalSource[] = [],
  ): Promise<DrillResult> {
    assertDay(from, 'from');
    assertDay(to, 'to');
    const problem = drillKeyProblem(kind, key);
    if (problem) throw new RangeError(problem);
    if (kind === 'aging-bucket') return { kind: 'invoices', aging: await this.receivables(db, to) };

    const window = drillWindow(kind, key, from, to);
    const accounts = await this.aggregationAccounts(db);
    const byId = new Map(accounts.map((a) => [a.id, a] as const));
    let ids: string[];
    let label: string | undefined;
    switch (kind) {
      case 'revenue-month':
        ids = [...accountIdsOfClass(accounts, 'revenue')];
        break;
      case 'expense-month':
        ids = [...accountIdsOfClass(accounts, 'expense')];
        break;
      case 'profit-month':
      case 'project':
      case 'client':
        ids = [...accountIdsOfClass(accounts, 'revenue', 'other_income', 'expense')];
        break;
      case 'cash-month':
        ids = [...accountIdsOfClass(accounts, 'cash')];
        break;
      case 'expense-account': {
        if (key !== OTHER_SLICE_KEY) {
          const account = byId.get(key);
          if (!account || classifyAccount(account) !== 'expense') throw notFound('Expense account');
          label = account.name;
        }
        if (window === null) return EMPTY_DRILL;
        const slices = expenseDrillAccountIds(expenseByAccount(accounts, await this.netByAccount(db, window)), top, key);
        ids = slices ?? [key]; // an expense account with no line in the days: nothing to list
        break;
      }
      default:
        throw new RangeError(`Not a drill-down of ledger lines: ${String(kind)}`);
    }
    if (kind === 'project' && key !== NONE_KEY) {
      const project = await db.financeProject.findUnique({ where: { id: key }, select: { code: true, name: true } });
      if (!project) throw notFound('Project');
      label = `${project.code} ${project.name}`;
    }
    if (kind === 'client' && key !== NONE_KEY) {
      const client = await db.party.findFirst({ where: { id: key, kind: 'client' }, select: { name: true } });
      if (!client) throw notFound('Client');
      label = client.name;
    }
    if (window === null || ids.length === 0) return { ...EMPTY_DRILL, label };

    const tag = drillTag(kind, key);
    const hiddenFilter = hiddenSourceFilter(hidden);
    const days = window;
    const classes = new Map(accounts.map((a) => [a.id, classifyAccount(a)] as const));
    const [totals, lines] = await Promise.all([
      db.$queryRaw<DrillTotalRow[]>`
        SELECT l.account_id::text AS account_id, COUNT(*)::int AS lines, SUM(l.base_debit)::text AS debit, SUM(l.base_credit)::text AS credit
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
         WHERE e.status = 'posted' AND e.entry_date >= ${days.from}::date AND e.entry_date <= ${days.to}::date
           AND l.account_id IN (${Prisma.join(ids)}) ${tag} ${hiddenFilter}
         GROUP BY l.account_id`,
      db.$queryRaw<DrillLineRow[]>`
        SELECT l.id::text AS line_id, e.id::text AS entry_id, e.number AS entry_number, to_char(e.entry_date, 'YYYY-MM-DD') AS date,
               l.account_id::text AS account_id, a.code AS account_code, a.name AS account_name,
               COALESCE(l.description, e.description) AS description, p.name AS party_name,
               l.base_debit::text AS debit, l.base_credit::text AS credit
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
          JOIN ledger_accounts a ON a.id = l.account_id
          LEFT JOIN parties p ON p.id = l.party_id
         WHERE e.status = 'posted' AND e.entry_date >= ${days.from}::date AND e.entry_date <= ${days.to}::date
           AND l.account_id IN (${Prisma.join(ids)}) ${tag} ${hiddenFilter}
         ORDER BY e.entry_date DESC, e.number DESC, l.id ASC
         LIMIT ${limit}`,
    ]);

    let total = ZERO;
    let count = 0;
    for (const row of totals) {
      const amount = drillAmount(kind, classes.get(row.account_id)!, row.debit, row.credit);
      if (amount === null) continue;
      total = total.plus(amount);
      count += row.lines;
    }
    const drillLines: DrillLine[] = lines.map((r) => ({
      lineId: r.line_id,
      entryId: r.entry_id,
      entryNumber: r.entry_number,
      date: r.date,
      accountId: r.account_id,
      accountCode: r.account_code,
      accountName: r.account_name,
      description: r.description,
      partyName: r.party_name,
      debit: r.debit,
      credit: r.credit,
    }));
    return { kind: 'lines', label, items: drillItems(accounts, kind, drillLines), count, total };
  }

  /**
   * The display currency of an answer: PKR (the default) is the exact figures with the rate "1.000000"; USD is PKR per 1 USD, the latest
   * saved rate on or before `day` (`rateOn`). 400 `rate_missing` when none is saved. Never stored anywhere.
   */
  async displayRate(db: StatementDb, currency: Currency, day: string): Promise<DisplayCurrency> {
    assertDay(day, 'The rate day');
    if (currency === 'PKR') return PKR_DISPLAY;
    const saved = await this.rateOn(db, day);
    if (!saved) throw badRequest('rate_missing', `No USD rate is saved on or before ${dayLabel(day)}. Save the rate first, or view the figures in PKR.`);
    return usdDisplay(saved.rate, saved.date);
  }

  // ------------------------------------------------------------------------------------------------------ report feeds (M9's LedgerQueryService)

  /** Trial balance as at a day (posted lines, base PKR). The statement-style trial balance is built from `figures` by the rules. */
  trialBalance(asOf: string): Promise<TrialBalanceView> {
    return this.ledger.trialBalance(asOf);
  }

  /** One account's lines from `from` to `to` with the opening and closing balance. */
  generalLedger(accountId: string, from: string, to: string): Promise<GeneralLedgerView> {
    return this.ledger.generalLedger(accountId, from, to);
  }

  /** Unpaid client invoices by age since the issue date, "as at" `asOf`: a payment dated after it does not count as paid yet. */
  receivablesAging(asOf: string): Promise<AgingView> {
    return this.ledger.receivablesAging(asOf);
  }

  /** Vendor bills with an amount still to pay, earliest due first, with the days overdue counted from `asOf`. */
  payablesDue(asOf: string): Promise<BillsDueView> {
    return this.ledger.billsToPay(asOf);
  }

  /** Income minus expenses by project tag. */
  profitByProject(from: string, to: string): Promise<ProfitView> {
    return this.ledger.profitByProject(from, to);
  }

  /** Income minus expenses by the client tagged on the line. */
  profitByClient(from: string, to: string): Promise<ProfitView> {
    return this.ledger.profitByClient(from, to);
  }
}

function toStoredSnapshot(row: StatementSnapshot): StoredSnapshot {
  return {
    id: row.id,
    month: row.month,
    version: row.version,
    type: row.statementType as FinancialStatementType,
    from: dayOf(row.fromDate),
    to: dayOf(row.toDate),
    financeYearStartMonth: row.financeYearStartMonth,
    usdRate: row.usdRate === null ? null : dec(row.usdRate).toFixed(6),
    usdRateDate: row.usdRateDate ? dayOf(row.usdRateDate) : null,
    content: row.content as unknown as StoredStatementContent,
    contentSha256: row.contentSha256,
    source: row.source as 'close' | 'backfill',
    createdById: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}
