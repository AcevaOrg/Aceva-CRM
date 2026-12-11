import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, CurrentSessionId, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { RecordActivity, SensitiveView } from '../activity/activity.decorators';
import { MarkFinalBodyDto, MarkFinalParamsDto, SnapshotParamsDto, StatementExportQueryDto, StatementParamsDto, StatementQueryDto } from './statements.dto';
import { StatementExportService } from './statement-export.service';
import { StatementFinalService } from './statement-final.service';
import { StatementsService } from './statements.service';
import { viewedWords } from './statements.words';

const VIEW = 'statements.view';
/** The figures are highly confidential: no browser or proxy may keep a copy of a statement answer (the exports set the same header themselves). */
const NO_STORE = 'private, no-store';

/**
 * The five financial statements (Module 10, design 5): balance sheet, income, cash flow, changes in equity, comprehensive income.
 * A finance screen: a person without the permission a route needs gets 404 (the refusal is audited), and the 10-minute idle rule applies.
 * Every read is a sensitive view (activity record); a read writes no audit row. `snapshots/:month` is declared before `:type` so the
 * word "snapshots" is never taken for a statement type.
 *
 *   GET  snapshots/:month     statements.view
 *   GET  :type                statements.view
 *   POST :type/mark-final     statements.view AND finance.close_approve (the Director only); no confirm-again
 *   GET  :type/export         statements.view AND statements.export (Owner, Director), levels 1 to 3, confirm again
 */
@ApiTags('statements')
@FinanceScreen()
@Controller('statements')
export class StatementsController {
  constructor(
    private readonly statements: StatementsService,
    private readonly finals: StatementFinalService,
    private readonly exports: StatementExportService,
  ) {}

  @Get('snapshots/:month')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @SensitiveView({ category: 'finance_statement', describe: 'Viewed the saved versions of a closed month' })
  @ApiOperation({ summary: 'The saved versions (snapshots) of a month: current or superseded, verified, and which statements each holds' })
  snapshots(@CurrentActor() actor: Actor, @Param() p: SnapshotParamsDto) {
    return this.statements.snapshotVersions(actor, p.month);
  }

  @Get(':type')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @SensitiveView({ category: 'finance_statement', describe: viewedWords })
  @ApiOperation({
    summary: 'A financial statement (balance-sheet, income, cash-flow, equity, comprehensive) for a range, in PKR unless currency=USD. ?from&to&currency&compare&version',
  })
  get(@CurrentActor() actor: Actor, @Param() p: StatementParamsDto, @Query() q: StatementQueryDto) {
    return this.statements.get(actor, p.type, q);
  }

  @Post(':type/mark-final')
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW, 'finance.close_approve')
  @RecordActivity({ action: 'approve', describe: 'Marked the :type statement final' })
  @ApiOperation({
    summary:
      'Mark a statement FINAL for a range (the Director only, finance.close_approve; no confirm-again). Every month of the range must be closed and all six checks must pass. 400 not_a_statement, 409 already_snapshot, period_not_closed (months), checks_failed (checks), already_final',
  })
  markFinal(@CurrentActor() actor: Actor, @Param() p: MarkFinalParamsDto, @Body() body: MarkFinalBodyDto, @ClientInfo() client: RequestInfo) {
    return this.finals.markFinal(actor, p.type, body, client);
  }

  @Get(':type/export')
  @RequirePermission(VIEW, 'statements.export')
  @ApiOperation({
    summary:
      'Export a statement as CSV (default) or the printable page (format=html). Owner and Director, levels 1 to 3; confirm again first (403 step_up_required); watermarked HIGHLY CONFIDENTIAL, logged, in PKR unless currency=USD',
  })
  async export(
    @CurrentActor() actor: Actor,
    @Param() p: StatementParamsDto,
    @Query() q: StatementExportQueryDto,
    @CurrentSessionId() sessionId: string | null,
    @ClientInfo() client: RequestInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.exports.exportStatement(actor, p.type, q, sessionId, client);
    res.set(file.headers);
    return file.body;
  }
}
