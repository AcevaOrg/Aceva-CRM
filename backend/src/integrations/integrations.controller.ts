import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  addMailboxSchema,
  changeMailboxPasswordSchema,
  createApolloAccountSchema,
  integrationRunsQuerySchema,
  integrationToolSchema,
  type IntegrationTool,
  linkToolUserSchema,
  saveIntegrationKeySchema,
  updateIntegrationSchema,
  updateMailboxSchema,
} from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, CurrentSessionId, RequirePermission, type RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { notFound } from '../sales/sales-errors';
import { ConnectionsService } from './connections.service';
import { MailboxesService } from './mailboxes.service';
import { SyncService } from './sync.service';

export const INTEGRATIONS_VIEW = 'integrations.view';
export const INTEGRATIONS_MANAGE = 'integrations.manage';

class RunsQueryDto extends createZodDto(integrationRunsQuerySchema) {}
class SaveKeyDto extends createZodDto(saveIntegrationKeySchema) {}
class UpdateDto extends createZodDto(updateIntegrationSchema) {}
class LinkDto extends createZodDto(linkToolUserSchema) {}
class AddMailboxDto extends createZodDto(addMailboxSchema) {}
class UpdateMailboxDto extends createZodDto(updateMailboxSchema) {}
class ChangePasswordDto extends createZodDto(changeMailboxPasswordSchema) {}
class CreateApolloAccountDto extends createZodDto(createApolloAccountSchema) {}

/** An unknown tool name in the address (or one that breaks the Apollo naming rule) is simply not found. */
function toolOf(value: string): IntegrationTool {
  const parsed = integrationToolSchema.safeParse(value);
  if (!parsed.success) notFound('Integration not found');
  return parsed.data;
}

/**
 * Module 16: sales tool integrations (plan section 21). integrations.view (the CTO, the Director and the CEO / Founder /
 * Owner) sees; integrations.manage (the CTO and the Director only) changes. No route ever returns a key or a password.
 * Each Apollo account is its own ':tool' ("apollo", "apollo-sara", ...). The routes with a fixed word (sync-runs,
 * unmatched, mailboxes, apollo-accounts) come before ':tool'.
 */
@ApiTags('integrations')
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly connections: ConnectionsService,
    private readonly mailboxes: MailboxesService,
    private readonly sync: SyncService,
  ) {}

  @Get()
  @RequirePermission(INTEGRATIONS_VIEW)
  @ApiOperation({ summary: 'M16: connection health: each tool, the open alerts and how much waits for a user link' })
  overview() {
    return this.connections.overview();
  }

  @Get('sync-runs')
  @RequirePermission(INTEGRATIONS_VIEW)
  @ApiOperation({ summary: 'M16: the latest sync runs (?tool=)' })
  runs(@Query() query: RunsQueryDto) {
    return this.connections.runs(query.tool);
  }

  @Get('unmatched')
  @RequirePermission(INTEGRATIONS_VIEW)
  @ApiOperation({ summary: 'M16: items waiting because their tool user is not linked (nothing about the prospect)' })
  unmatched() {
    return this.connections.unmatched();
  }

  @Get('mailboxes')
  @RequirePermission(INTEGRATIONS_VIEW)
  @ApiOperation({ summary: 'M16: the outreach mailboxes and domains with sent, replies, bounces and bounce rates' })
  mailboxList() {
    return this.mailboxes.overview();
  }

  @Post('mailboxes')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: add a mailbox with its read-only IMAP login (step-up). The password is never shown again' })
  addMailbox(@CurrentActor() actor: Actor, @Body() body: AddMailboxDto, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.mailboxes.add(actor, body, sessionId, client);
  }

  @Patch('mailboxes/:id')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: pause or resume a mailbox, or say who uses it' })
  updateMailbox(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateMailboxDto, @ClientInfo() client: RequestInfo) {
    return this.mailboxes.update(actor, id, body, client);
  }

  @Put('mailboxes/:id/password')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: "M16: change a mailbox's login (step-up)" })
  changePassword(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() body: ChangePasswordDto, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.mailboxes.changePassword(actor, id, body, sessionId, client);
  }

  @Delete('mailboxes/:id')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: remove a mailbox (step-up). Its password is erased; what was counted stays' })
  removeMailbox(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.mailboxes.remove(actor, id, sessionId, client);
  }

  @Post('mailboxes/:id/test')
  @HttpCode(200)
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: test a mailbox login (opens the folders read-only; reads nothing)' })
  testMailbox(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() client: RequestInfo) {
    return this.mailboxes.test(actor, id, client);
  }

  @Post('apollo-accounts')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: add an Apollo account for another sales team (step-up). It starts with no key and turned off' })
  createApolloAccount(@CurrentActor() actor: Actor, @Body() body: CreateApolloAccountDto, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.connections.createAccount(actor, body, sessionId, client);
  }

  @Get(':tool')
  @RequirePermission(INTEGRATIONS_VIEW)
  @ApiOperation({ summary: 'M16: one tool: its connection, users and latest runs' })
  detail(@Param('tool') tool: string) {
    return this.connections.detail(toolOf(tool));
  }

  @Post(':tool/key')
  @HttpCode(200)
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: save or change an API key (step-up). Encrypted at once; only the last 4 characters come back' })
  saveKey(@CurrentActor() actor: Actor, @Param('tool') tool: string, @Body() body: SaveKeyDto, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.connections.saveKey(actor, toolOf(tool), body.apiKey, sessionId, client);
  }

  @Delete(':tool')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: "M16: remove a connection's key (step-up). An added Apollo account is removed as a whole; its history stays" })
  remove(@CurrentActor() actor: Actor, @Param('tool') tool: string, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.connections.remove(actor, toolOf(tool), sessionId, client);
  }

  @Post(':tool/test')
  @HttpCode(200)
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: test the saved key and say what it can read' })
  test(@CurrentActor() actor: Actor, @Param('tool') tool: string, @ClientInfo() client: RequestInfo) {
    return this.connections.test(actor, toolOf(tool), client);
  }

  @Patch(':tool')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: "M16: sync every 15 or 30 minutes; turn on, pause, or turn off (off needs step-up); an Apollo account's team name" })
  update(@CurrentActor() actor: Actor, @Param('tool') tool: string, @Body() body: UpdateDto, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.connections.update(actor, toolOf(tool), body, sessionId, client);
  }

  @Get(':tool/users')
  @RequirePermission(INTEGRATIONS_VIEW)
  @ApiOperation({ summary: "M16: the tool's users and who each is linked to" })
  users(@Param('tool') tool: string) {
    return this.connections.users(toolOf(tool));
  }

  @Put(':tool/users/:externalUserId')
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: link a tool user to an Emp-ID in Sales (null closes the link; history stays)' })
  link(@CurrentActor() actor: Actor, @Param('tool') tool: string, @Param('externalUserId') externalUserId: string, @Body() body: LinkDto, @ClientInfo() client: RequestInfo) {
    return this.connections.link(actor, toolOf(tool), externalUserId, body, client);
  }

  @Post(':tool/sync-now')
  @HttpCode(200)
  @RequirePermission(INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'M16: sync this tool now' })
  syncNow(@CurrentActor() actor: Actor, @Param('tool') tool: string, @ClientInfo() client: RequestInfo) {
    return this.sync.syncNow(actor, toolOf(tool), client);
  }
}
