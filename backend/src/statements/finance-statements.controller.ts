import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createFinanceStatementSchema,
  financeInsightsQuerySchema,
  financeStatementListQuerySchema,
  financeStatementReferenceQuerySchema,
  reopenFinanceStatementSchema,
  updateFinanceStatementSchema,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { SensitiveView } from '../activity/activity.decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { FinanceStatementsService } from './finance-statements.service';

class ListQueryDto extends createZodDto(financeStatementListQuerySchema) {}
class ReferenceQueryDto extends createZodDto(financeStatementReferenceQuerySchema) {}
class InsightsQueryDto extends createZodDto(financeInsightsQuerySchema) {}
class CreateDto extends createZodDto(createFinanceStatementSchema) {}
class UpdateDto extends createZodDto(updateFinanceStatementSchema) {}
class ReopenStatementDto extends createZodDto(reopenFinanceStatementSchema) {}

const VIEW = 'statements.view';
/** The finance person prepares the statements; everyone else with statements.view only reads them. */
const PREPARE = 'finance.entry_create';
const NO_STORE = 'private, no-store';

/**
 * The statements the finance person prepares by hand (cash flow, income, changes in equity, balance sheet). Separate from
 * /statements, which computes statements from the books.
 */
@ApiTags('statements')
@FinanceScreen()
@Controller('finance-statements')
export class FinanceStatementsController {
  constructor(private readonly statements: FinanceStatementsService) {}

  @Get()
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @SensitiveView({ category: 'finance_statement', describe: 'Viewed the list of prepared statements' })
  @ApiOperation({ summary: 'Prepared statements with their totals, latest period first. ?type=cash-flow|income|equity|balance-sheet' })
  list(@Query() query: ListQueryDto) {
    return this.statements.list(query.type);
  }

  // Declared before ':id', so these words are never read as an id.
  @Get('reference')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @SensitiveView({ category: 'finance_statement', describe: 'Viewed the ledger figures beside a statement' })
  @ApiOperation({ summary: 'The general ledger of a period: each account with its movement and balance, and the posted lines. ?from&to' })
  reference(@Query() query: ReferenceQueryDto) {
    return this.statements.reference(query.from, query.to);
  }

  @Get('insights')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @SensitiveView({ category: 'finance_statement', describe: 'Viewed the finance insights' })
  @ApiOperation({ summary: 'Figures from FINAL prepared statements, by month, quarter or finance year. ?view=month|quarter|year' })
  insights(@Query() query: InsightsQueryDto) {
    return this.statements.insights(query.view);
  }

  @Get(':id')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(VIEW)
  @SensitiveView({ category: 'finance_statement', describe: 'Viewed a prepared statement' })
  @ApiOperation({ summary: 'One prepared statement with its lines and history' })
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.statements.get(id);
  }

  @Post()
  @RequirePermission(VIEW, PREPARE)
  @ApiOperation({ summary: 'A new draft statement with the lines the finance person entered' })
  create(@CurrentActor() actor: Actor, @Body() body: CreateDto, @ClientInfo() client: RequestInfo) {
    return this.statements.create(actor, body, client);
  }

  @Put(':id')
  @RequirePermission(VIEW, PREPARE)
  @ApiOperation({ summary: 'Save a draft (the lines are replaced). 409 version_conflict when it changed meanwhile.' })
  update(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: UpdateDto, @ClientInfo() client: RequestInfo) {
    return this.statements.update(actor, id, body, client);
  }

  @Post(':id/finalize')
  @HttpCode(200)
  @RequirePermission(VIEW, PREPARE)
  @ApiOperation({ summary: 'Make a draft final. 409 unbalanced_statement (balance sheet), already_final (same type and period).' })
  finalize(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @ClientInfo() client: RequestInfo) {
    return this.statements.finalize(actor, id, client);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission(VIEW, PREPARE)
  @ApiOperation({ summary: 'Make a final statement a draft again, with the reason (kept in its history)' })
  reopen(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: ReopenStatementDto, @ClientInfo() client: RequestInfo) {
    return this.statements.reopen(actor, id, body.reason, client);
  }

  @Delete(':id')
  @RequirePermission(VIEW, PREPARE)
  @ApiOperation({ summary: 'Delete a draft (kept in the database)' })
  remove(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @ClientInfo() client: RequestInfo) {
    return this.statements.remove(actor, id, client);
  }
}
