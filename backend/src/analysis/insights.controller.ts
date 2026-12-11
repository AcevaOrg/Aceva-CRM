import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  insightDrillQuerySchema,
  insightExpenseBreakdownQuerySchema,
  insightKpisQuerySchema,
  insightProfitByQuerySchema,
  insightRangeQuerySchema,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { CurrentActor, FinanceScreen, RequirePermission } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { InsightsService } from './insights.service';

/*
 * Request classes: the contract schemas themselves (the field rules, the 3,660-day cap and, for the drill-down, the rule that the key
 * fits the kind), so the website and the server refuse the same things. A range completed by the defaults (only `from` or only `to`
 * given) is checked again by the service, which answers 400 `invalid_range`.
 */
class InsightKpisQueryDto extends createZodDto(insightKpisQuerySchema) {}
class InsightRangeQueryDto extends createZodDto(insightRangeQuerySchema) {}
class InsightExpenseBreakdownQueryDto extends createZodDto(insightExpenseBreakdownQuerySchema) {}
class InsightProfitByQueryDto extends createZodDto(insightProfitByQuerySchema) {}
class InsightDrillQueryDto extends createZodDto(insightDrillQuerySchema) {}

/** Every graph needs the finance screen AND the insights screen. */
const VIEW = ['finance.view', 'insights.view'] as const;
/** Profit and cash are highly confidential: no browser or proxy keeps a copy of an answer. */
const NO_STORE = 'private, no-store';

/**
 * The analysis graphs (Module 11, design 5.5, routes 11 to 18): the five KPI cards, the six graphs and the drill-down behind a bar.
 * A finance screen: a person without both permissions gets 404 (the refusal is audited) and the 10-minute idle rule applies. These
 * routes are real activity (a request keeps the session alive); the screens must NOT poll them in the background. A read writes no
 * audit row (the M4 recorder already notes the visit as "Insights").
 *
 * PKR is the default; `currency=USD` is an optional display at the latest saved rate (400 `rate_missing` when none is saved), and the
 * answer then carries the rate, its day and the PKR figures too. Money is a two-decimal string.
 *
 *   GET kpis                the five cards (this month so far and today)
 *   GET revenue-expense     revenue, other income, expenses and profit by month (zero filled)
 *   GET profit-trend        the profit of each month
 *   GET cash                cash and bank at each month end
 *   GET expense-breakdown   the top expense accounts and everything else
 *   GET ar-aging            unpaid invoices by age as at min(to, today)
 *   GET profit-by-project   profit by project or client (?by), the untagged lines apart
 *   GET drill               the lines (or invoices) behind a bar, with the exact total
 */
@ApiTags('insights')
@FinanceScreen()
@Controller('insights')
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Get('kpis')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'The five KPI cards: cash, revenue, expenses, profit (this month so far against the same days last month) and unpaid invoices. PKR unless ?currency=USD (400 rate_missing)' })
  kpis(@Query() query: InsightKpisQueryDto) {
    return this.insights.kpis(query);
  }

  @Get('revenue-expense')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Revenue, other income, expenses and profit by month, zero filled. ?from&to&currency (default: the last 6 months to today; at most 3,660 days)' })
  revenueExpense(@Query() query: InsightRangeQueryDto) {
    return this.insights.revenueExpense(query);
  }

  @Get('profit-trend')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'The profit of each month (negative when the month made a loss). ?from&to&currency' })
  profitTrend(@Query() query: InsightRangeQueryDto) {
    return this.insights.profitTrend(query);
  }

  @Get('cash')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Cash and bank at each month end (the last month: at `to`). ?from&to&currency' })
  cash(@Query() query: InsightRangeQueryDto) {
    return this.insights.cash(query);
  }

  @Get('expense-breakdown')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'The top expense accounts (?top=6, 1 to 12) with everything else in one slice. ?from&to&currency' })
  expenseBreakdown(@Query() query: InsightExpenseBreakdownQueryDto) {
    return this.insights.expenseBreakdown(query);
  }

  @Get('ar-aging')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Unpaid invoices by age (0-30, 31-60, 61-90, 90+ days since the issue date) as at min(to, today): a payment dated after that day is not paid yet. ?to&currency' })
  arAging(@Query() query: InsightRangeQueryDto) {
    return this.insights.arAging(query);
  }

  @Get('profit-by-project')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Profit by project or client (?by=project|client), highest first, the lines with no tag apart as `untagged`. ?from&to&currency' })
  profitByProject(@Query() query: InsightProfitByQueryDto) {
    return this.insights.profitBy(query);
  }

  @Get('drill')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({
    summary:
      'The ledger lines (or, for an aging bucket, the invoices) behind a bar or slice: ?kind&key&from&to&currency&top. At most 1,000 lines, newest first, amounts in PKR; `total` is the exact total of ALL the lines (`truncated` says the list is cut)',
  })
  drill(@CurrentActor() actor: Actor, @Query() query: InsightDrillQueryDto) {
    return this.insights.drill(query, actor);
  }
}
