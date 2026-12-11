import { Controller, Get, Header, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, CurrentSessionId, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { SensitiveView } from '../activity/activity.decorators';
import { ReportExportQueryDto, ReportParamsDto, ReportQueryDto } from './statements.dto';
import { StatementExportService } from './statement-export.service';
import { StatementsService } from './statements.service';
import { viewedWords } from './statements.words';

/**
 * The six reports as tables (Module 10, design 4.16 and 5): trial balance, general ledger, unpaid invoices by age, bills to pay, profit
 * by project or client, tax payable. Same envelope as the statements (`table` instead of `sections`), same access rule: `statements.view`,
 * 404 for everybody else, every read a sensitive view, no audit row. The export needs `statements.export` as well (Owner, Director),
 * levels 1 to 3 and confirm again, like a statement export.
 */
@ApiTags('statements')
@FinanceScreen()
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly statements: StatementsService,
    private readonly exports: StatementExportService,
  ) {}

  @Get(':type')
  @Header('Cache-Control', 'private, no-store') // highly confidential figures: no browser or proxy keeps a copy
  @RequirePermission('statements.view')
  @SensitiveView({ category: 'finance_statement', describe: viewedWords })
  @ApiOperation({
    summary:
      'A report as a table (trial-balance, general-ledger, ar-aging, ap-due, profit-by-project, tax-payable) for a range, in PKR unless currency=USD. ?from&to&currency&accountId (general ledger)&by=project|client (profit)',
  })
  get(@CurrentActor() actor: Actor, @Param() p: ReportParamsDto, @Query() q: ReportQueryDto) {
    return this.statements.report(actor, p.type, q);
  }

  @Get(':type/export')
  @RequirePermission('statements.view', 'statements.export')
  @ApiOperation({
    summary:
      'Export a report as CSV (default) or the printable page (format=html). Owner and Director, levels 1 to 3; confirm again first (403 step_up_required); watermarked HIGHLY CONFIDENTIAL, logged, in PKR unless currency=USD',
  })
  async export(
    @CurrentActor() actor: Actor,
    @Param() p: ReportParamsDto,
    @Query() q: ReportExportQueryDto,
    @CurrentSessionId() sessionId: string | null,
    @ClientInfo() client: RequestInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.exports.exportReport(actor, p.type, q, sessionId, client);
    res.set(file.headers);
    return file.body;
  }
}
