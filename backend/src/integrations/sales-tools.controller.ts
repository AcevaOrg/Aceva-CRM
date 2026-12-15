import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { flagToolActivitySchema, hubspotDealsQuerySchema, resolveToolActivityFlagSchema, toolActivityFlagsQuerySchema, toolActivityQuerySchema, verifyLeadsSchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, RequirePermission, type RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { SALES_OWN } from '../sales/sales-access.service';
import { ToolActivityService } from './tool-activity.service';
import { VerifyService } from './verify.service';

class VerifyDto extends createZodDto(verifyLeadsSchema) {}
class ActivityQueryDto extends createZodDto(toolActivityQuerySchema) {}
class FlagDto extends createZodDto(flagToolActivitySchema) {}
class FlagsQueryDto extends createZodDto(toolActivityFlagsQuerySchema) {}
class ResolveFlagDto extends createZodDto(resolveToolActivityFlagSchema) {}
class HubspotDealsQueryDto extends createZodDto(hubspotDealsQuerySchema) {}

/**
 * Module 16, the sales team's side (under /sales, so Module 4 records it as "Sales"). Every route needs sales.own; what
 * each person sees and may change inside follows Module 15's rules.
 */
@ApiTags('sales')
@Controller('sales')
export class SalesToolsController {
  constructor(
    private readonly verifier: VerifyService,
    private readonly activity: ToolActivityService,
  ) {}

  @Post('leads/verify/preview')
  @HttpCode(200)
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: how many emails would be checked and how many credits it would cost. Nothing is sent' })
  preview(@CurrentActor() actor: Actor, @Body() body: VerifyDto) {
    return this.verifier.preview(actor, body);
  }

  @Post('leads/verify')
  @HttpCode(200)
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: check lead emails with MillionVerifier (1 credit each; checked in the last 90 days is skipped)' })
  verify(@CurrentActor() actor: Actor, @Body() body: VerifyDto, @ClientInfo() client: RequestInfo) {
    return this.verifier.verify(actor, body, client);
  }

  @Get('tool-status')
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: how fresh each tool is, so nobody reads old numbers as today\'s' })
  status() {
    return this.activity.status();
  }

  @Get('hubspot-deals')
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: HubSpot deals, shown read-only (never part of the Pipeline or any target)' })
  hubspotDeals(@CurrentActor() actor: Actor, @Query() query: HubspotDealsQueryDto) {
    return this.activity.hubspotDeals(actor, query);
  }

  @Get('tool-activity')
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: my synced activity of a day (?day=&empId= for the sales manager\'s team)' })
  mine(@CurrentActor() actor: Actor, @Query() query: ActivityQueryDto) {
    return this.activity.activity(actor, query);
  }

  @Get('tool-activity/flags')
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: flagged counts (mine, or my team\'s for the sales manager)' })
  flags(@CurrentActor() actor: Actor, @Query() query: FlagsQueryDto) {
    return this.activity.flags(actor, query);
  }

  @Post('tool-activity/:id/flag')
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: say one of my synced counts is wrong' })
  flag(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() body: FlagDto, @ClientInfo() client: RequestInfo) {
    return this.activity.flag(actor, id, body.reason, client);
  }

  @Post('tool-activity/flags/:id/resolve')
  @HttpCode(200)
  @RequirePermission(SALES_OWN)
  @ApiOperation({ summary: 'M16: the sales manager keeps the count or leaves the item out (never their own flag)' })
  resolve(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() body: ResolveFlagDto, @ClientInfo() client: RequestInfo) {
    return this.activity.resolve(actor, id, body, client);
  }
}
