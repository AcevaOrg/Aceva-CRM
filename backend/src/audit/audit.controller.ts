import { Controller, Get, Header, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Actor } from '../access/access.types';
import { Authenticated, ClientInfo, CurrentActor, CurrentSessionId, RequirePermission, type RequestInfo } from '../access/decorators';
import { AuditExportService } from './audit-export.service';
import { AuditQueryService } from './audit-query.service';

/** The log is highly confidential: no browser or proxy may keep a copy of an answer (the export sets the same header itself). */
const NO_STORE = 'private, no-store';

/**
 * The audit log (Module 12, design 5.1). NOT a finance screen: a person without the permission gets a normal 403 (the frontend hides the
 * screen), the refusal is audited by the access guard, and the 30-minute idle rule applies.
 *
 *   GET /audit             audit.view                      search, newest first, redacted
 *   GET /audit/integrity   audit.view OR activity.security  the status of the chain (the CTO reads this, never the rows)
 *   GET /audit/export      audit.view AND audit.export      CSV, confirm again, HIGHLY CONFIDENTIAL (Owner and Director)
 *
 * Read only: there is no route that writes, edits or deletes an audit row. `/audit/integrity` is not one of the polled routes of
 * RECONCILIATION A.9, so it keeps a session alive like any other request.
 */
@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(
    private readonly queries: AuditQueryService,
    private readonly exports: AuditExportService,
  ) {}

  @Get()
  @Header('Cache-Control', NO_STORE)
  @RequirePermission('audit.view')
  @ApiOperation({
    summary:
      'Search the audit log, newest first. ?empId&module&action&rawAction&recordType&recordId&outcome&from&to&q&page&pageSize (pageSize at most 500). Secrets, tokens and bank or ID numbers never appear; pay and finance figures only for those who may see them',
  })
  search(@CurrentActor() actor: Actor, @Query() query: Record<string, unknown>) {
    return this.queries.search(actor, query);
  }

  @Get('integrity')
  @Header('Cache-Control', NO_STORE)
  @Authenticated() // audit.view OR activity.security: the service decides (a RequirePermission list means ALL of them)
  @ApiOperation({ summary: 'The status of the audit chain: ok, broken (where and why) or never_checked, with the newest head. Status only, never rows' })
  integrity(@CurrentActor() actor: Actor, @ClientInfo() client: RequestInfo, @Req() request: Request) {
    // The same words as the access guard writes for a refused route, so a refusal made here reads like every other one.
    return this.queries.integrity(actor, client, `${request.method} ${request.route?.path ?? request.path}`);
  }

  @Get('export')
  @RequirePermission('audit.view', 'audit.export')
  @ApiOperation({
    summary:
      'Export the audit log as CSV (Owner and Director, levels 1 to 3). Confirm again first (403 step_up_required); watermarked HIGHLY CONFIDENTIAL; at most 20,000 rows (400 too_many_rows); logged as audit.exported with the row count and the filters (never the search text or a record number)',
  })
  async export(
    @CurrentActor() actor: Actor,
    @Query() query: Record<string, unknown>,
    @CurrentSessionId() sessionId: string | null,
    @ClientInfo() client: RequestInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.exports.export(actor, query, sessionId, client);
    res.set(file.headers);
    return file.body;
  }
}
