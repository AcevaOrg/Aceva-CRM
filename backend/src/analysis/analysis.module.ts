import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { StatementsModule } from '../statements/statements.module';
import { SheetEditController } from './sheet-edit.controller';
import { SheetEditService } from './sheet-edit.service';
import { SheetRowsController } from './sheet-rows.controller';
import { SheetRowsService } from './sheet-rows.service';
import { SheetViewsController } from './sheet-views.controller';
import { SheetViewsService } from './sheet-views.service';
import { SheetImportController } from './sheet-import.controller';
import { SheetImportService } from './sheet-import.service';
import { InsightsController } from './insights.controller';
import { InsightsService } from './insights.service';

/**
 * Module 11: the spreadsheet (ledger rows, saved views, CSV import, corrections) and the insight graphs.
 *
 * Built so far (task B3a): the rows and their CSV export (`SheetRowsController`: `GET /ledger/rows`, `GET /ledger/rows/export`) and the
 * saved views (`SheetViewsController`: `GET|POST /sheet/views`, `PATCH|DELETE /sheet/views/:id`). Task B3b: editing in the sheet
 * (`SheetEditController`: `PATCH /journal-entries/:id/lines/:lineId`, `POST /journal-entries/:id/correction`).
 *
 * LATER TASKS APPEND to the three lists below and change nothing above them: B3b (line edit and correction: it needs `JournalService`
 * from `FinanceModule`, already imported), B3c (CSV import), B4 (insights: it needs `StatementDataService`, exported by
 * `StatementsModule`, already imported). Everything else the module uses is global (Prisma, audit, permissions, the clock and the
 * `ExportRecorder`).
 */
@Module({
  imports: [FinanceModule, StatementsModule],
  controllers: [SheetRowsController, SheetViewsController, SheetEditController, SheetImportController, InsightsController],
  providers: [SheetRowsService, SheetViewsService, SheetEditService, SheetImportService, InsightsService],
  exports: [SheetRowsService],
})
export class AnalysisModule {}
