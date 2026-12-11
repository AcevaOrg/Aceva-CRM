import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { sheetViewCreateSchema, sheetViewParamsSchema, sheetViewUpdateSchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { SheetViewsService } from './sheet-views.service';

class SheetViewParamsDto extends createZodDto(sheetViewParamsSchema) {}
class SheetViewCreateDto extends createZodDto(sheetViewCreateSchema) {}
class SheetViewUpdateDto extends createZodDto(sheetViewUpdateSchema) {}

const VIEW = ['finance.view', 'sheet.view'] as const;
const NO_STORE = 'private, no-store';

/**
 * Saved views of the spreadsheet (Module 11, design 5.2). Every holder of the spreadsheet keeps their own views, the Owner too.
 * A finance screen (404 for anybody else, 10-minute idle rule). Who may change what is decided by the service: the owner only; a
 * private view of someone else is 404, a shared one 403 `not_owner`, a built-in one 409 `built_in`.
 *
 *   GET    /sheet/views       built-in views, then mine, then the views others shared
 *   POST   /sheet/views       201; 409 view_name_taken, 409 view_limit (50)
 *   PATCH  /sheet/views/:id   rename, share, replace the definition (owner only)
 *   DELETE /sheet/views/:id   204 (owner only)
 */
@ApiTags('spreadsheet')
@FinanceScreen()
@Controller('sheet/views')
export class SheetViewsController {
  constructor(private readonly views: SheetViewsService) {}

  @Get()
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Saved views: the built-in ones first, then mine, then the ones others shared with everybody who holds the spreadsheet' })
  list(@CurrentActor() actor: Actor) {
    return this.views.list(actor);
  }

  @Post()
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Save a view (private unless shared is true). 409 view_name_taken, 409 view_limit (50 per person)' })
  create(@CurrentActor() actor: Actor, @Body() body: SheetViewCreateDto, @ClientInfo() client: RequestInfo) {
    return this.views.create(actor, body, client);
  }

  @Patch(':id')
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Rename, share or unshare a view, or replace its definition. The owner only: 403 not_owner (shared), 404 (private of someone else), 409 built_in' })
  update(@CurrentActor() actor: Actor, @Param() params: SheetViewParamsDto, @Body() body: SheetViewUpdateDto, @ClientInfo() client: RequestInfo) {
    return this.views.update(actor, params.id, body, client);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(...VIEW)
  @ApiOperation({ summary: 'Delete a view (204). The owner only; a built-in view cannot be deleted (409 built_in)' })
  async remove(@CurrentActor() actor: Actor, @Param() params: SheetViewParamsDto, @ClientInfo() client: RequestInfo): Promise<void> {
    await this.views.remove(actor, params.id, client);
  }
}
