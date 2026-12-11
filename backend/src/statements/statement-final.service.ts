import { Injectable } from '@nestjs/common';
import type { FinancialStatementView } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { withDbRules } from '../common/db-rules';
import { dbDate } from '../common/pakistan-time';
import { badRequest, conflict } from '../finance/finance-errors';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { finalAuditDetails, finalLockKey, finalTargetId, refusalOf } from './rules/statement-final-rules';
import { monthsInRange } from './rules/statement-compare';
import { contentOf } from './rules/statement-compute';
import { contentHash } from './rules/statement-hash';
import { rangeProblem } from './rules/statement-range';
import { finalEligibility, isStatementType } from './rules/statement-status';
import { checkToView } from './rules/statement-view-map';
import { StatementDataService, type StatementDb } from './statement-data.service';
import { StatementsService } from './statements.service';

/**
 * One mark-final transaction reads the whole books of the range and writes two rows: allow it the time the snapshot consumer gets.
 * It runs at REPEATABLE READ so the accounts, the figures and the exchange effect are read from ONE state of the books (at READ
 * COMMITTED a posting that commits between those reads would give a statement that mixes two states). The snapshot is taken at the
 * first statement, the advisory lock below, so the check for an existing final reads outside it (see `markFinal`).
 */
const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

/**
 * Module 10: the Director marks a statement FINAL (design 4.13, 5.2, 6.3, 7; RECONCILIATION A.6). Authority is the route's:
 * `statements.view` AND `finance.close_approve`, which only the Director holds (a person without it gets 404 from the finance-screen
 * guard, audited as a refused access). There is no "confirm again" for this action (decision M10-D4, plan section 16 does not list it).
 *
 * What the service does, in ONE transaction:
 *   1. holds a share lock on the finance-period rows of the range, so nobody can reopen one of the months until the final is stored
 *      (a reopen waits; the final then exists and the reopen supersedes it, as the read shows);
 *   2. builds the statements of the range live, exactly as the read does (`StatementsService.compute`): all five statements, the trial
 *      balance and the six checks from one read of the books;
 *   3. asks `finalEligibility` (pure): not a statement, a whole closed month (already a snapshot), a month not closed, a failing check
 *      (ANY of the six, not only the one this statement carries: a bad chart that fails check 3 on the cash flow also refuses the balance
 *      sheet), or a valid final already there;
 *   4. inserts ONE `statement_finals` row: the content in PKR and its SHA-256, the finance-year start month, the saved USD rate and its
 *      day when there is one, and who marked it;
 *   5. writes the audit row `statements.marked_final` with `{ sha256, checksPassed, count }`: no amount, no figure.
 * A database trigger refuses the same two cases (`period_not_closed`, `checks_failed`) if this code ever has a bug; the db-rules mapper
 * turns that refusal into the same 409 codes.
 *
 * The answer is the statement as the read now shows it: `status: final`, `finalBy` (an Emp-ID), `finalAt`, `integrity`.
 */
@Injectable()
export class StatementFinalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statements: StatementsService,
    private readonly data: StatementDataService,
    private readonly audit: AuditService,
  ) {}

  /**
   * `POST /statements/:type/mark-final`. `type` is read as plain text: anything that is not one of the five statements is 400
   * `not_a_statement`. 400 `invalid_range`; 409 `already_snapshot`, `period_not_closed` (with `months`), `checks_failed` (with `checks`),
   * `already_final`.
   */
  async markFinal(actor: Actor, type: string, range: { from: string; to: string }, client: RequestInfo): Promise<FinancialStatementView> {
    const { from, to } = range;
    // The two cheap refusals first (the same order as `finalEligibility`: a word that is no statement comes before everything).
    if (!isStatementType(type)) throw this.refuse({ ok: false, code: 'not_a_statement' }, []);
    const problem = rangeProblem(from, to);
    if (problem) throw badRequest('invalid_range', problem);

    const months = monthsInRange(from, to);
    await withDbRules(() =>
      this.prisma.$transaction(async (tx) => {
        // Two marks of the same statement and range at the same moment (a double click, two tabs) are served one after the other: the
        // second waits here, then finds the first one's final. A share lock cannot do this (two share locks do not block each other).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${finalLockKey(type, from, to)}::text))`;
        await this.holdMonths(tx, months);

        // The existing finals are read OUTSIDE this transaction's snapshot (which was taken before the wait above): a final stored by
        // the call we waited for is committed by now, and only a fresh read sees it.
        const [set, periods, finals] = await Promise.all([this.statements.compute(tx, from, to), this.data.periodStatus(tx, months), this.data.finalsFor(this.prisma, type, from, to)]);
        const checks = set.checkList;
        const verdict = finalEligibility({ type, from, to, periods, checks, finals });
        if (!verdict.ok) throw this.refuse(verdict, checks.map(checkToView));

        const content = contentOf(set, type);
        const sha256 = contentHash(content);
        const rate = await this.data.rateOn(tx, to);
        await tx.statementFinal.create({
          data: {
            statementType: type,
            fromDate: dbDate(from),
            toDate: dbDate(to),
            financeYearStartMonth: content.financeYearStartMonth,
            usdRate: rate?.rate ?? null,
            usdRateDate: rate ? dbDate(rate.date) : null,
            // The stored content is exactly what the hash covers (sections and the statement's own check); `undefined` keys are dropped.
            content: JSON.parse(JSON.stringify({ sections: content.sections, checks: content.checks })) as Prisma.InputJsonValue,
            contentSha256: sha256,
            markedBy: actor.id,
          },
        });
        await this.audit.record(
          {
            actorId: actor.id,
            action: 'statements.marked_final',
            targetType: 'statement',
            targetId: finalTargetId(type, from, to),
            details: finalAuditDetails(sha256, checks),
            ...client,
          },
          tx,
        );
      }, TX_OPTIONS),
    );

    // The statement as the read shows it now: final, by whom and when, with its integrity.
    return this.statements.build(this.prisma, type, { from, to });
  }

  /**
   * A share lock on the period rows of the range until this transaction ends. A reopen (an UPDATE of the row) waits for it, so the months
   * stay closed while the figures are read and the row is written. A month with no row is open: the eligibility check refuses it.
   */
  private async holdMonths(tx: StatementDb, months: readonly string[]): Promise<void> {
    await tx.$queryRaw`SELECT month FROM finance_periods WHERE month IN (${Prisma.join([...months])}) FOR SHARE`;
  }

  /** The API error of a refusal (design 5.2): the status, the stable `code`, the words, and the extra fields (`months`, `checks`). */
  private refuse(verdict: Parameters<typeof refusalOf>[0], checks: Parameters<typeof refusalOf>[1]) {
    const r = refusalOf(verdict, checks);
    return r.status === 400 ? badRequest(r.code, r.message, r.extra) : conflict(r.code, r.message, r.extra);
  }
}
