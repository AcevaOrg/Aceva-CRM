import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, CurrentSessionId, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { RecordActivity, SensitiveView } from '../activity/activity.decorators';
import { StatementCopyService } from './statement-copy.service';
import { StatementCopyCreateDto, StatementCopyExportQueryDto, StatementCopyListQueryDto, StatementCopyParamsDto, StatementCopyUpdateDto } from './statements.dto';
import { StatementExportService } from './statement-export.service';

const VIEW = 'statements.view';
const NO_STORE = 'private, no-store';

/**
 * Edited copies of the statements (statement-copy.service.ts). A finance screen like the statements themselves. Reading needs
 * `statements.view`; creating, changing and deleting also need to be the Director or hold the finance duty (checked in the
 * service); exporting needs `statements.export` and confirm again, like the statements.
 */
@ApiTags('statements')
@FinanceScreen()
@Controller('statement-copies')
export class StatementCopiesController {
  constructor(
    private readonly copies: StatementCopyService,
    private readonly exports: StatementExportService,
  ) {}

  @Get()
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'The edited copies, newest first. ?type narrows to one statement' })
  list(@Query() q: StatementCopyListQueryDto) {
    return this.copies.list(q.type);
  }

  @Get(':id')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @SensitiveView({ category: 'finance_statement', describe: 'Opened an edited copy of a financial statement' })
  @ApiOperation({ summary: 'One edited copy with its lines' })
  get(@Param() p: StatementCopyParamsDto) {
    return this.copies.get(p.id);
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @RecordActivity({ action: 'create', describe: 'Saved an edited copy of a financial statement' })
  @ApiOperation({ summary: 'Save a new edited copy (the Director or Finance). The books are not changed' })
  create(@CurrentActor() actor: Actor, @Body() body: StatementCopyCreateDto, @ClientInfo() client: RequestInfo) {
    return this.copies.create(actor, body, client);
  }

  @Patch(':id')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @RecordActivity({ action: 'edit', describe: 'Changed an edited copy of a financial statement' })
  @ApiOperation({ summary: 'Change an edited copy. Body carries the version that was opened; 409 version_conflict' })
  update(@CurrentActor() actor: Actor, @Param() p: StatementCopyParamsDto, @Body() body: StatementCopyUpdateDto, @ClientInfo() client: RequestInfo) {
    return this.copies.update(actor, p.id, body, client);
  }

  @Delete(':id')
  @RequirePermission(VIEW)
  @RecordActivity({ action: 'delete', describe: 'Deleted an edited copy of a financial statement' })
  @ApiOperation({ summary: 'Delete an edited copy (it is hidden; the audit log keeps who and when)' })
  remove(@CurrentActor() actor: Actor, @Param() p: StatementCopyParamsDto, @ClientInfo() client: RequestInfo) {
    return this.copies.remove(actor, p.id, client);
  }

  @Get(':id/export')
  @RequirePermission(VIEW, 'statements.export')
  @ApiOperation({ summary: 'Export an edited copy as CSV (default) or the printable page (format=html): the same rules as a statement export' })
  async export(
    @CurrentActor() actor: Actor,
    @Param() p: StatementCopyParamsDto,
    @Query() q: StatementCopyExportQueryDto,
    @CurrentSessionId() sessionId: string | null,
    @ClientInfo() client: RequestInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.exports.exportCopy(actor, p.id, q.format, sessionId, client);
    res.set(file.headers);
    return file.body;
  }
}
