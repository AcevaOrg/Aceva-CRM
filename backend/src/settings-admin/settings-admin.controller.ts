import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { settingsHistoryQuerySchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { Authenticated, ClientInfo, CurrentActor, CurrentSessionId, RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { SettingsAdminService } from './settings-admin.service';

class HistoryQueryDto extends createZodDto(settingsHistoryQuerySchema) {}

/**
 * The generic settings routes (Module 12). `SettingsAdminModule` is imported LAST in `AppModule`, so the static `/settings/...` routes
 * of the other modules (finance, work-schedule, office-networks, leave-entitlements, tax-slabs, score-weights, task-sizes) are
 * registered first and are never swallowed by `GET /settings/:section`. A test boots the app and requests every one of them.
 *
 * Every route here is `@Authenticated()` and the service decides, because a caller who may not see a section gets 404 (not 403), the
 * same answer as for a section that does not exist (RECONCILIATION A.8). The Owner and the CTO may read and get 403 on a change.
 */
@ApiTags('settings')
@Controller('settings')
export class SettingsAdminController {
  constructor(private readonly settings: SettingsAdminService) {}

  @Get()
  @Authenticated()
  @ApiOperation({ summary: 'The settings sections the caller may open: kind (stored, linked, view, deferred), whether it can be changed, where a linked one is edited. Empty without settings.view' })
  index(@CurrentActor() actor: Actor) {
    return this.settings.index(actor);
  }

  @Get(':section/history')
  @Authenticated()
  @ApiOperation({ summary: 'The recent changes of a section (who, when, why, old and new value). For everyone who may open the section; 404 otherwise' })
  history(@CurrentActor() actor: Actor, @Param('section') section: string, @Query() query: HistoryQueryDto, @ClientInfo() client: RequestInfo) {
    return this.settings.history(actor, section, query.limit, client);
  }

  @Get(':section')
  @Authenticated()
  @ApiOperation({ summary: 'One section. Stored: values and version. Security: the password and session rules, read only. Linked: where it is edited. 404 for an unknown section, no settings.view, or a finance or sales section the caller may not view' })
  get(@CurrentActor() actor: Actor, @Param('section') section: string, @ClientInfo() client: RequestInfo) {
    return this.settings.get(actor, section, client);
  }

  @Patch(':section')
  @Authenticated()
  @ApiOperation({
    summary:
      'Change a stored section (company, alert-rules, retention). The Director only: body { reason, version, value }, the version is the one read from GET (null when nothing is saved yet). 403 view only for the Owner and the CTO, 409 edit_in_module for a linked section, 409 version_conflict when someone saved first, 400 below_policy_floor under the retention floors. A starred section needs "confirm again". Audited',
  })
  patch(@CurrentActor() actor: Actor, @Param('section') section: string, @Body() body: unknown, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.settings.patch(actor, section, body, sessionId, client);
  }
}
