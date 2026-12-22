import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { addEntryLinkSchema, approveEntrySchema, createEntrySchema, entryListQuerySchema, linkableQuerySchema, rejectSchema, reverseEntrySchema, updateEntrySchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, CurrentSessionId, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { JournalService } from './journal.service';
import { LedgerLinksService } from './ledger-links.service';

class CreateEntryDto extends createZodDto(createEntrySchema) {}
class UpdateEntryDto extends createZodDto(updateEntrySchema) {}
class EntryListQueryDto extends createZodDto(entryListQuerySchema) {}
class ApproveEntryDto extends createZodDto(approveEntrySchema) {}
class RejectEntryDto extends createZodDto(rejectSchema) {}
class ReverseEntryDto extends createZodDto(reverseEntrySchema) {}
class AddEntryLinkDto extends createZodDto(addEntryLinkSchema) {}
class LinkableQueryDto extends createZodDto(linkableQuerySchema) {}

/** Journal entries (plan section 13). Every route is a finance screen: 10-minute idle limit, and "not found" for anyone else. */
@ApiTags('finance')
@FinanceScreen()
@Controller('journal-entries')
export class JournalController {
  constructor(
    private readonly journal: JournalService,
    private readonly links: LedgerLinksService,
  ) {}

  @Get()
  @RequirePermission('finance.view')
  @ApiOperation({ summary: 'Journal entries (paged). ?status&month&from&to&source&accountId&accountType&partyId&projectId&awaitingMe&q' })
  list(@CurrentActor() actor: Actor, @Query() query: EntryListQueryDto) {
    return this.journal.list(actor, query);
  }

  // Declared before ':id', so "linkable" is not read as an entry id.
  @Get('linkable')
  @RequirePermission('finance.view')
  @ApiOperation({ summary: 'Records that an entry can be linked to, with the entries they are already in. ?type=daily_record|invoice|bill|subscription&q' })
  linkable(@Query() query: LinkableQueryDto) {
    return this.links.linkable(query.type, query.q);
  }

  @Get(':id')
  @RequirePermission('finance.view')
  @ApiOperation({ summary: 'One entry with lines, history and receipts' })
  get(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.journal.view(actor, id);
  }

  @Post()
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Create a draft entry (submit: true also finalizes it). Finalizing needs debits equal to credits.' })
  create(@CurrentActor() actor: Actor, @Body() body: CreateEntryDto, @ClientInfo() client: RequestInfo) {
    return this.journal.create(actor, body, client);
  }

  @Patch(':id')
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Change a draft (the lines are replaced). Only the maker; only drafts.' })
  update(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: UpdateEntryDto, @ClientInfo() client: RequestInfo) {
    return this.journal.update(actor, id, body, client);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Finalize a draft: a small entry posts at once; a large one, or capital or a loan, goes to the Director' })
  submit(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @ClientInfo() client: RequestInfo) {
    return this.journal.submit(actor, id, client);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('finance.view', 'finance.entry_approve')
  @ApiOperation({ summary: 'Approve = post. Not the maker; the approver level must cover the tier; large entries need "confirm again".' })
  approve(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: ApproveEntryDto, @CurrentSessionId() sessionId: string | null, @ClientInfo() client: RequestInfo) {
    return this.journal.approve(actor, id, body.note, sessionId, client);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('finance.view', 'finance.entry_approve')
  @ApiOperation({ summary: 'Reject with a reason. A rejected entry never changes; the maker makes a new one.' })
  reject(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: RejectEntryDto, @ClientInfo() client: RequestInfo) {
    return this.journal.reject(actor, id, body.reason, client);
  }

  @Post(':id/reverse')
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Create a reversing DRAFT of a posted entry (once). It is finalized like any other entry.' })
  reverse(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: ReverseEntryDto, @ClientInfo() client: RequestInfo) {
    return this.journal.reverse(actor, id, body.reason, body.date, client);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Open your own finalized or waiting entry again to change it (a draft until finalized again). Reason required.' })
  reopen(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: RejectEntryDto, @ClientInfo() client: RequestInfo) {
    return this.journal.reopen(actor, id, body.reason, client);
  }

  @Post(':id/delete')
  @HttpCode(200)
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Delete your own finalized or waiting entry: it leaves the books; the record is kept. Reason required.' })
  removeEntry(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: RejectEntryDto, @ClientInfo() client: RequestInfo) {
    return this.journal.removeEntry(actor, id, body.reason, client);
  }

  @Delete(':id')
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Delete a draft (only its maker).' })
  removeDraft(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @ClientInfo() client: RequestInfo) {
    return this.journal.removeDraft(actor, id, client);
  }

  @Post(':id/links')
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Link a daily record, invoice, bill or subscription to the entry. A second entry for the same record needs confirmDuplicate.' })
  addLink(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: AddEntryLinkDto, @ClientInfo() client: RequestInfo) {
    return this.journal.addLink(actor, id, body, client);
  }

  @Delete(':id/links/:linkId')
  @RequirePermission('finance.view', 'finance.entry_create')
  @ApiOperation({ summary: 'Remove a link. The entry and the record stay as they are.' })
  removeLink(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Param('linkId', new ParseUUIDPipe()) linkId: string, @ClientInfo() client: RequestInfo) {
    return this.journal.removeLink(actor, id, linkId, client);
  }
}
