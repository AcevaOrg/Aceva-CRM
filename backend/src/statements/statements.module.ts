import { Inject, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { FinanceModule } from '../finance/finance.module';
import { FinanceStatementsController } from './finance-statements.controller';
import { FinanceStatementsService } from './finance-statements.service';
import { ReportsController } from './reports.controller';
import { StatementCopiesController } from './statement-copies.controller';
import { StatementCopyService } from './statement-copy.service';
import { StatementDataService } from './statement-data.service';
import { StatementExportService } from './statement-export.service';
import { StatementFinalService } from './statement-final.service';
import { StatementSnapshotBackfill } from './statement-snapshot.backfill';
import { StatementSnapshotConsumer } from './statement-snapshot.consumer';
import { StatementSnapshotService } from './statement-snapshot.service';
import { StatementsController } from './statements.controller';
import { StatementsService } from './statements.service';

/**
 * Module 10: financial statements and reports, the statement data service, snapshots and the final marks.
 *
 * `StatementDataService` (the one aggregation service of Modules 10 and 11, RECONCILIATION A.10) is provided and exported here; it
 * reads M9's `LedgerQueryService` through `FinanceModule`. `StatementsService` builds the statements and reports (the read side:
 * `GET /statements/:type`, `GET /statements/snapshots/:month`, `GET /reports/:type`); its `build` and `compute` are what the export
 * routes, the final service and the snapshot service call, with the one connection or with a transaction client.
 *
 * `StatementFinalService` is `POST /statements/:type/mark-final` (the Director marks a statement final); `StatementExportService` is
 * `GET /statements/:type/export` and `GET /reports/:type/export` (through the global `ExportRecorder`).
 *
 * The month-close snapshot: `StatementSnapshotService` stores the five statements of a closed month; `StatementSnapshotConsumer` is the
 * outbox consumer `statements.snapshot` of `finance.period.closed` (registered on the one OutboxDispatcher); `StatementSnapshotBackfill`
 * is the job `statements.snapshot_backfill` (registered on the one JobRunner) that repairs closed months with no snapshot. The repair is
 * scheduled once when the server starts, unless background work is off (OUTBOX_DISPATCH_INTERVAL_MS <= 0, as in the tests).
 */
@Module({
  imports: [FinanceModule],
  controllers: [StatementsController, ReportsController, StatementCopiesController, FinanceStatementsController],
  providers: [StatementDataService, StatementsService, StatementFinalService, StatementExportService, StatementSnapshotService, StatementSnapshotConsumer, StatementSnapshotBackfill, StatementCopyService, FinanceStatementsService],
  exports: [StatementDataService, StatementsService],
})
export class StatementsModule implements OnApplicationBootstrap {
  private readonly logger = new Logger('StatementsModule');

  constructor(
    private readonly backfill: StatementSnapshotBackfill,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Lists the closed months with no snapshot and schedules their repair jobs. Off when background work is off. Never throws. */
  onApplicationBootstrap(): void {
    if (this.env.OUTBOX_DISPATCH_INTERVAL_MS <= 0) return;
    this.backfill.scheduleMissing().catch((error) => this.logger.error(`Could not schedule the statement snapshot repair: ${(error as Error).message}`));
  }
}
