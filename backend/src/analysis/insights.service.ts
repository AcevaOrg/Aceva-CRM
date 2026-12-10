import { Injectable } from '@nestjs/common';
import type { InsightDrillQuery, InsightExpenseBreakdownQuery, InsightKpisQuery, InsightProfitByQuery, InsightRangeQuery } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { PermissionService } from '../access/permission.service';
import { Clock } from '../common/clock';
import type { DayRange } from '../common/finance-year';
import { firstDayOfMonth, lastDayOfMonth, pkDate } from '../common/pakistan-time';
import { badRequest } from '../finance/finance-errors';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isRealDay, rangeProblem } from '../statements/rules/statement-range';
import { StatementDataService } from '../statements/statement-data.service';
import type { AgingBucketKey } from './rules/aggregation-rules';
import {
  agingSeries,
  buildKpis,
  cashSeries,
  DRILL_MAX_LINES,
  defaultInsightRange,
  drillTitle,
  expenseBreakdown as breakdownOf,
  kpiWindows,
  profitBySeries,
  profitTrendSeries,
  revenueExpenseSeries,
  shapeAgingDrill,
  shapeDrill,
  type AgingDrillView,
  type DrillView,
  type FinanceKpis,
  type WithDisplay,
  type AgingBody,
  type CashSeriesBody,
  type ExpenseBreakdownBody,
  type ProfitByBody,
  type ProfitTrendBody,
  type RevenueExpenseBody,
} from './rules/insights-rules';
import { hiddenSources } from './rules/sheet-rows-rules';

/** One consistent view of the books for a whole read: every figure of one answer comes from the same moment. */
const READ_OPTIONS = { timeout: 60_000, maxWait: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

const MONTH_DRILLS: readonly string[] = ['revenue-month', 'expense-month', 'profit-month', 'cash-month'];

type Db = Prisma.TransactionClient;

/**
 * Module 11: the analysis graphs (design 4.3 and 5.5, routes 11 to 18). Every figure is read through the ONE aggregation service
 * (`StatementDataService`) and shaped by the pure rules of `rules/insights-rules.ts`, so a graph, a KPI card and a drill-down can
 * never disagree with Module 10's statements: they run the same classification (`account-classes.ts`), over the same posted lines, in
 * base PKR.
 *
 * PKR is the default and the truth. USD is an optional display switch: each shown number is converted from its own exact PKR figure
 * at the latest rate saved on or before the last day of the answer (the day for the cards, the report day for the aging), and the
 * answer carries the rate, its day and the PKR figures too. 400 `rate_missing` when USD is asked for and no rate is saved. Nothing is
 * stored. Drill-down lines are always PKR so they add up to the PKR total of the bar.
 *
 * Reads only: no audit row, no event, nothing written. These are finance screens (the controller says so): a person without the
 * permission gets 404, the 10-minute idle rule applies, and a request counts as real activity (the screens do not poll them).
 */
@Injectable()
export class InsightsService {
  /**
   * The most lines one drill-down lists. A property, not read from the constant at the point of use, so a test can lower it and prove
   * the total stays exact when the list is cut (`DRILL_MAX_LINES` stays the production value).
   */
  drillLimit = DRILL_MAX_LINES;

  constructor(
    private readonly prisma: PrismaService,
    private readonly data: StatementDataService,
    private readonly clock: Clock,
    private readonly permissions: PermissionService,
  ) {}

  // ----------------------------------------------------------------------------------------------------------------- 11: the cards

  /** `GET /insights/kpis`: this month so far against the same days last month, cash against last month's end, unpaid invoices today. */
  async kpis(query: InsightKpisQuery): Promise<FinanceKpis> {
    const today = this.today();
    const windows = kpiWindows(today);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, today);
      const thisMonth = await this.data.pnl(db, windows.month.from, windows.month.to);
      const previousMonth = await this.data.pnl(db, windows.previous.from, windows.previous.to);
      const cashToday = await this.data.cashAt(db, today);
      const cashLastMonthEnd = await this.data.cashAt(db, windows.lastMonthEnd);
      const receivables = await this.data.receivables(db, today);
      return buildKpis({ asOf: today, thisMonth, previousMonth, cashToday, cashLastMonthEnd, receivables }, display);
    });
  }

  // ----------------------------------------------------------------------------------------------------------------- 12 to 14: the series

  /** `GET /insights/revenue-expense`: revenue, other income, expenses and profit by month, zero filled. */
  async revenueExpense(query: InsightRangeQuery): Promise<WithDisplay<RevenueExpenseBody>> {
    const { from, to } = this.rangeOf(query);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, to);
      return revenueExpenseSeries(await this.data.pnlByMonth(db, from, to), display);
    });
  }

  /** `GET /insights/profit-trend`: the profit of each month (a negative month stays negative). */
  async profitTrend(query: InsightRangeQuery): Promise<WithDisplay<ProfitTrendBody>> {
    const { from, to } = this.rangeOf(query);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, to);
      return profitTrendSeries(await this.data.pnlByMonth(db, from, to), display);
    });
  }

  /** `GET /insights/cash`: cash and bank at each month end (the last month: at `to`). */
  async cash(query: InsightRangeQuery): Promise<WithDisplay<CashSeriesBody>> {
    const { from, to } = this.rangeOf(query);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, to);
      return cashSeries(await this.data.cashAtMonthEnds(db, from, to), display);
    });
  }

  // ----------------------------------------------------------------------------------------------------------------- 15 to 17

  /** `GET /insights/expense-breakdown?top=6`: the top expense accounts and "everything else". */
  async expenseBreakdown(query: InsightExpenseBreakdownQuery): Promise<WithDisplay<ExpenseBreakdownBody>> {
    const { from, to } = this.rangeOf(query);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, to);
      return breakdownOf(await this.data.expenseBreakdown(db, from, to), query.top, display);
    });
  }

  /** `GET /insights/ar-aging`: unpaid invoices by age as at `min(to, today)` (a payment dated after that day is not paid yet). */
  async arAging(query: InsightRangeQuery): Promise<WithDisplay<AgingBody>> {
    const asOf = this.agingDay(this.rangeOf(query).to);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, asOf);
      return agingSeries(await this.data.receivables(db, asOf), display);
    });
  }

  /** `GET /insights/profit-by-project?by=project|client`: rows sorted by profit and the lines with no tag apart. */
  async profitBy(query: InsightProfitByQuery): Promise<WithDisplay<ProfitByBody>> {
    const { from, to } = this.rangeOf(query);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, to);
      return profitBySeries(query.by, await this.data.profitByProjectOrClient(db, from, to, query.by), display);
    });
  }

  // ----------------------------------------------------------------------------------------------------------------- 18: the drill-down

  /**
   * `GET /insights/drill?kind&key&from&to&currency&top`: the lines behind a bar or a slice (at most 1,000, newest first) with the EXACT
   * total of all of them, in PKR, and `truncated` when the list is cut. An aging bucket lists its invoices as at `min(to, today)`.
   * A month drill asked with no range at all is that whole month.
   *
   * Rule S1 (the same as the sheet rows): a caller without `payroll.view` gets no line of a payroll, payroll payment or advance entry,
   * nor of a reversal of one (at any depth of reversals), and the count and total leave them out too. Today every holder of
   * `insights.view` also holds `payroll.view`, so nothing is hidden now; this keeps a future role from reading salaries here.
   */
  async drill(query: InsightDrillQuery, actor: Pick<Actor, 'id'>): Promise<DrillView | AgingDrillView> {
    if (query.kind === 'aging-bucket') {
      const asOf = this.agingDay(this.rangeOf(query).to);
      return this.read(async (db) => {
        const display = await this.data.displayRate(db, query.currency, asOf);
        const result = await this.data.drill(db, 'aging-bucket', query.key, asOf, asOf);
        if (result.kind !== 'invoices') throw new Error('The aging drill-down must answer with invoices');
        return shapeAgingDrill(result.aging, query.key as AgingBucketKey, display, this.drillLimit);
      });
    }
    const month = MONTH_DRILLS.includes(query.kind) && query.from === undefined && query.to === undefined ? query.key : null;
    const { from, to } = month === null ? this.rangeOf(query) : { from: firstDayOfMonth(month), to: lastDayOfMonth(month) };
    const hidden = hiddenSources([...(await this.permissions.getEffectiveAccess(actor.id)).permissions]);
    return this.read(async (db) => {
      const display = await this.data.displayRate(db, query.currency, to);
      const result = await this.data.drill(db, query.kind, query.key, from, to, query.top, this.drillLimit, hidden);
      if (result.kind !== 'lines') throw new Error('A drill-down of lines must answer with lines');
      return shapeDrill({
        kind: query.kind,
        key: query.key,
        title: drillTitle(query.kind, query.key, result.label),
        from,
        to,
        items: result.items,
        display,
        exact: { count: result.count, total: result.total },
        limit: this.drillLimit,
      });
    });
  }

  // ----------------------------------------------------------------------------------------------------------------- helpers

  /** Today in Pakistan. */
  private today(): string {
    return pkDate(this.clock.now());
  }

  private read<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(fn, READ_OPTIONS);
  }

  /**
   * The days of a series request. A missing `to` is today, a missing `from` is the first day of the month five months before `to` (six
   * calendar months). 400 `invalid_range` when the days are not real days, `from` is after `to`, or the range is over 3,660 days (the
   * request schema says the same for a range given whole; this also covers a range completed by these defaults).
   */
  private rangeOf(query: { from?: string; to?: string }): DayRange {
    const to = query.to ?? this.today();
    if (!isRealDay(to) || (query.from !== undefined && !isRealDay(query.from))) throw badRequest('invalid_range', 'Dates must be real days like 2026-08-31');
    const from = query.from ?? defaultInsightRange(to).from;
    const problem = rangeProblem(from, to);
    if (problem) throw badRequest('invalid_range', problem);
    return { from, to };
  }

  /** The day the aging is read "as at": the end of the range, never later than today. */
  private agingDay(to: string): string {
    const today = this.today();
    return to < today ? to : today;
  }
}
