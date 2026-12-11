import { Injectable } from '@nestjs/common';
import type {
  Currency,
  FinancialReportType,
  FinancialStatementCheckView,
  FinancialStatementSectionView,
  FinancialStatementSnapshotListView,
  FinancialStatementTableView,
  FinancialStatementType,
  FinancialStatementView,
  FinancialStatementWarningView,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { Clock } from '../common/clock';
import { badRequest, notFound } from '../finance/finance-errors';
import { PrismaService } from '../prisma/prisma.service';
import { apDueTable, arAgingTable, generalLedgerTable, profitTable, taxPayableTable, trialBalanceTable } from './rules/report-tables';
import { mergeCompare, monthsInRange, previousPeriod, wholeMonthSpan } from './rules/statement-compare';
import { computeStatementSet, contentOf, viewSectionsOf, warningsOf, type StatementSet } from './rules/statement-compute';
import { trialBalanceCheck } from './rules/statement-checks';
import { integrityOf, verifySnapshot } from './rules/statement-hash';
import { dayLabel } from './rules/statement-labels';
import { rangeProblem } from './rules/statement-range';
import { resolveSource, snapshotVersionState } from './rules/statement-status';
import { windowOf } from './rules/statement-types';
import { convertView, PKR_DISPLAY, usdDisplay, type DisplayCurrency } from './rules/statement-usd';
import { checkToView } from './rules/statement-view-map';
import { buildTrialBalance } from './rules/trial-balance';
import { StatementDataService, type StatementDb, type StoredFinal, type StoredSnapshot } from './statement-data.service';

/** What a statement request needs. A caller other than the HTTP route (the exporter, the final service) may leave out the optional parts. */
export interface StatementRequest {
  from: string;
  to: string;
  /** PKR by default. */
  currency?: Currency;
  /** Add the previous period (design 4.11). */
  compare?: boolean;
  /** A snapshot version of a whole closed month. */
  version?: number;
}

/** What a report request needs (`accountId` for the general ledger, `by` for the profit report). */
export interface ReportRequest {
  from: string;
  to: string;
  currency?: Currency;
  accountId?: string;
  by?: 'project' | 'client';
}

/**
 * Module 10: reads of the financial statements and the six reports (design 5.3). Nothing here writes: no audit row, no snapshot, no
 * record; the controller marks each read as a sensitive view and the action recorder writes the activity record.
 *
 * ONE builder for every caller. `build(db, type, request)` returns the finished `FinancialStatementView` (status resolution, compare,
 * warnings, integrity, display currency). The HTTP read (`get`), the export service (A3c) and any later reader call it with the one
 * connection or with the client of a transaction. `compute(db, from, to)` gives the exact PKR figures of the five statements and the six
 * checks of a window from one read of the books: the snapshot consumer (A3d) builds its five rows from it and the final service (A3c)
 * decides on it; `contentOf(set, type)` (rules/statement-compute) is what they store and hash.
 *
 * A statement is built entirely from the exact PKR figures. USD is a display conversion of the finished PKR statement and nothing else;
 * PKR is the default and says rate "1.000000".
 *
 * The report feeds of M9 (`generalLedger`, aging, bills, profit) read through their own connection (`StatementDataService`), not through
 * `db`; the statements and the trial balance read through `db`.
 */
@Injectable()
export class StatementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly data: StatementDataService,
    private readonly clock: Clock,
  ) {}

  // ------------------------------------------------------------------------------------------------------ the HTTP reads

  /** `GET /statements/:type`. The caller has `statements.view` (the controller checked); a read writes nothing. */
  get(_actor: Actor, type: FinancialStatementType, query: StatementRequest): Promise<FinancialStatementView> {
    return this.build(this.prisma, type, query);
  }

  /** `GET /reports/:type`. */
  report(_actor: Actor, type: FinancialReportType, query: ReportRequest): Promise<FinancialStatementView> {
    return this.buildReport(this.prisma, type, query);
  }

  /**
   * `GET /statements/snapshots/:month`: the saved versions of a month's five statements, oldest first. A month with no finance period
   * row and no snapshot is unknown (404); a known month with no snapshot yet answers an empty list.
   */
  async snapshotVersions(_actor: Actor, month: string): Promise<FinancialStatementSnapshotListView> {
    const db = this.prisma;
    const [rows, periods, periodRows] = await Promise.all([this.data.snapshotsFor(db, month), this.data.periodStatus(db, [month]), db.financePeriod.count({ where: { month } })]);
    if (rows.length === 0 && periodRows === 0) throw notFound('Month');
    const versions = await this.data.versions(db, month);
    return {
      month,
      versions: versions.map((v) => {
        const state = snapshotVersionState(periods[0], v.version);
        const mine = rows.filter((r) => r.version === v.version);
        return {
          version: v.version,
          createdAt: v.createdAt,
          byEmpId: v.byEmpId,
          source: v.source,
          current: state.current,
          supersededAt: state.supersededAt,
          verified: mine.length > 0 && mine.every(verifySnapshot),
          types: v.types,
        };
      }),
    };
  }

  // ------------------------------------------------------------------------------------------------------ the shared builders

  /**
   * The exact PKR statements of a window from ONE read of the books: the five builders, the trial balance and the six checks. `db` may
   * be the client of a transaction. `fyStartMonth` lets a caller rebuild a stored statement with the finance-year start month it was
   * stored with (the live setting is used when it is left out).
   */
  async compute(db: StatementDb, from: string, to: string, fyStartMonth?: number): Promise<StatementSet> {
    this.assertRange(from, to);
    const [accounts, startMonth] = await Promise.all([this.data.accounts(db), fyStartMonth ?? this.data.financeYearStartMonth(db)]);
    const window = windowOf(from, to, startMonth);
    return computeStatementSet(accounts, await this.data.figures(db, window), window);
  }

  /** Does the month of `day` have a posted revaluation (a reversed one does not count)? Used for the `usd_not_revalued` warning. */
  async revaluedInMonthOf(db: StatementDb, day: string): Promise<boolean> {
    const count = await db.journalEntry.count({
      where: { source: 'revaluation', sourceRef: day.slice(0, 7), status: 'posted', reversedBy: { none: { status: { not: 'rejected' } } } },
    });
    return count > 0;
  }

  /**
   * One finished statement view (design 5.3): the status (live draft, a closed-month snapshot, a statement marked final), the stored or
   * the live PKR content, the compare column, the warnings, the integrity of a stored statement, and the display currency.
   *   400 `invalid_range`, 400 `rate_missing` (USD asked, no rate saved), 404 for a snapshot version that does not exist.
   */
  async build(db: StatementDb, type: FinancialStatementType, request: StatementRequest): Promise<FinancialStatementView> {
    const { from, to } = request;
    this.assertRange(from, to);

    // 1. The months the range touches, the stored statements that could answer, and what the status rules decide.
    const span = wholeMonthSpan(from, to);
    const month = span !== null && span.count === 1 ? span.firstMonth : null;
    const [periods, latest, asked, finals] = await Promise.all([
      this.data.periodStatus(db, monthsInRange(from, to)),
      month === null ? null : this.data.latestSnapshot(db, month, type),
      month === null || request.version === undefined ? null : this.data.snapshotVersion(db, month, type, request.version),
      this.data.finalsFor(db, type, from, to),
    ]);
    const snapshots = [latest, asked].filter((s, i, all): s is StoredSnapshot => s !== null && all.findIndex((o) => o?.version === s.version) === i);
    const decision = resolveSource({ type, from, to, periods, snapshots, finals, version: request.version });
    if (decision.source === 'version_not_found') throw notFound('Snapshot version');

    // 2. The stored statement (if any) and the live one. A stored statement is rebuilt live with ITS finance-year start month, for the
    //    integrity check and the warnings; a live statement uses the setting as it is now.
    const storedSnapshot: StoredSnapshot | null = decision.source === 'snapshot' ? (snapshots.find((s) => s.version === decision.version) ?? null) : null;
    const storedFinal: StoredFinal | null = decision.source === 'final' ? (finals.find((f) => f.markedAt === decision.final.markedAt) ?? null) : null;
    const stored = storedSnapshot ?? storedFinal;
    if (decision.source !== 'live' && stored === null) throw new Error('A stored statement named by the status rules is missing');
    const fyStartMonth = stored?.financeYearStartMonth ?? (await this.data.financeYearStartMonth(db));
    const set = await this.compute(db, from, to, fyStartMonth);
    const live = contentOf(set, type);
    const content: { sections: FinancialStatementSectionView[]; checks: FinancialStatementCheckView[] } = stored
      ? { sections: [...stored.content.sections], checks: [...stored.content.checks] }
      : { sections: [...live.sections], checks: [...live.checks] };

    // 3. The previous period, always live (design 5.3 step 3).
    let sections: FinancialStatementSectionView[] = content.sections;
    let compare: { from: string; to: string } | undefined;
    if (request.compare) {
      const previous = previousPeriod(from, to);
      sections = mergeCompare(content.sections, viewSectionsOf(await this.compute(db, previous.from, previous.to, fyStartMonth), type));
      compare = previous;
    }

    // 4. Warnings (live), and the integrity of a stored statement.
    const needsRevaluation = type === 'balance-sheet' || type === 'cash-flow';
    const warnings: FinancialStatementWarningView[] = warningsOf(set, type, needsRevaluation ? await this.revaluedInMonthOf(db, to) : true);

    const view: FinancialStatementView = {
      type,
      from,
      to,
      currency: PKR_DISPLAY.currency,
      rate: PKR_DISPLAY.rate,
      rateDate: PKR_DISPLAY.rateDate,
      ...(compare ? { compare } : {}),
      sections,
      checks: content.checks,
      warnings,
      status: decision.status,
      ...(decision.source === 'snapshot' ? { snapshotAt: decision.snapshotAt, snapshotVersion: decision.version, superseded: decision.superseded } : {}),
      ...(storedFinal ? { ...(storedFinal.markedByEmpId ? { finalBy: storedFinal.markedByEmpId } : {}), finalAt: storedFinal.markedAt } : {}),
      ...(decision.notice === undefined ? {} : { notice: decision.notice }),
      ...(stored ? { integrity: integrityOf(stored, live) } : {}),
      generatedAt: this.clock.now().toISOString(),
    };

    // 5. The display currency (the checks are decided in PKR; only the amounts change).
    return request.currency === 'USD' ? convertView(view, await this.usdFor(db, to, stored)) : view;
  }

  /** One report as a table (design 4.16): `GET /reports/:type`. */
  async buildReport(db: StatementDb, type: FinancialReportType, request: ReportRequest): Promise<FinancialStatementView> {
    const { from, to } = request;
    this.assertRange(from, to);

    let table: FinancialStatementTableView;
    let checks: FinancialStatementCheckView[] = [];
    let accountId: string | undefined;
    switch (type) {
      case 'trial-balance': {
        const window = await this.data.window(db, from, to);
        const [accounts, figures] = await Promise.all([this.data.accounts(db), this.data.figures(db, window)]);
        const trial = buildTrialBalance(accounts, figures);
        table = trialBalanceTable(trial);
        checks = [checkToView(trialBalanceCheck(trial))];
        break;
      }
      case 'general-ledger': {
        if (!request.accountId) throw badRequest('account_required', 'Choose an account to see its general ledger');
        const account = await db.ledgerAccount.findUnique({ where: { id: request.accountId }, select: { id: true } });
        if (!account) throw badRequest('unknown_account', 'That account does not exist');
        table = generalLedgerTable(await this.data.generalLedger(request.accountId, from, to));
        accountId = request.accountId;
        break;
      }
      case 'ar-aging':
        table = arAgingTable((await this.data.receivablesAging(to)).items);
        break;
      case 'ap-due':
        table = apDueTable((await this.data.payablesDue(to)).items, to);
        break;
      case 'profit-by-project': {
        const by = request.by ?? 'project';
        table = profitTable((by === 'client' ? await this.data.profitByClient(from, to) : await this.data.profitByProject(from, to)).rows, by);
        break;
      }
      case 'tax-payable':
        table = taxPayableTable(await this.data.taxPayable(db, from, to));
        break;
    }

    const view: FinancialStatementView = {
      type,
      from,
      to,
      currency: PKR_DISPLAY.currency,
      rate: PKR_DISPLAY.rate,
      rateDate: PKR_DISPLAY.rateDate,
      sections: [],
      table,
      checks,
      warnings: [],
      status: 'draft',
      generatedAt: this.clock.now().toISOString(),
      ...(accountId ? { accountId } : {}),
    };
    return request.currency === 'USD' ? convertView(view, await this.usdFor(db, to, null)) : view;
  }

  // ------------------------------------------------------------------------------------------------------ helpers

  /** 400 `invalid_range` (from after to, more than 3,660 days, or a day that does not exist). */
  private assertRange(from: string, to: string): void {
    const problem = rangeProblem(from, to);
    if (problem) throw badRequest('invalid_range', problem);
  }

  /**
   * The USD display of an answer: a stored statement uses the rate stored with it; otherwise (live, a report, or a stored statement that
   * was taken when no rate was saved) the latest rate saved on or before `to`. 400 `rate_missing` when there is none.
   */
  private async usdFor(db: StatementDb, to: string, stored: { usdRate: string | null; usdRateDate: string | null } | null): Promise<DisplayCurrency> {
    const saved = stored?.usdRate && stored.usdRateDate ? { rate: stored.usdRate, date: stored.usdRateDate } : await this.data.rateOn(db, to);
    if (!saved) throw badRequest('rate_missing', `No USD rate is saved on or before ${dayLabel(to)}. Save the rate first, or view the figures in PKR.`);
    return usdDisplay(saved.rate, saved.date);
  }
}
