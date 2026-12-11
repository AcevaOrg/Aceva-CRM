import { Body, Controller, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { sheetCorrectionSchema, sheetEntryParamsSchema, sheetLineEditSchema, sheetLineParamsSchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { SheetEditService } from './sheet-edit.service';

class SheetLineParamsDto extends createZodDto(sheetLineParamsSchema) {}
class SheetEntryParamsDto extends createZodDto(sheetEntryParamsSchema) {}
class SheetLineEditDto extends createZodDto(sheetLineEditSchema) {}
class SheetCorrectionDto extends createZodDto(sheetCorrectionSchema) {}

/** Editing needs the finance screen AND the right to prepare entries: the Finance duty only (the Owner and the Director get 404). */
const EDIT = ['finance.view', 'finance.entry_create'] as const;

/**
 * Editing in the spreadsheet (Module 11, design 5.4). The paths share the `journal-entries` prefix with Module 9's `JournalController`
 * (`:id`, `:id/submit`, `:id/reverse`, ...); `:id/lines/:lineId` and `:id/correction` are different paths, so they never meet.
 * A finance screen: a person without both permissions gets 404 (audited) and the 10-minute idle rule applies.
 *
 *   PATCH :id/lines/:lineId   a cell of a draft: the maker only, manual source, open month. 409 invalid_transition, 403 not_maker,
 *                             400 wrong_side | needs_composer | no_change | invalid_line | unbalanced_entry
 *   POST  :id/correction      a posted manual entry becomes two drafts in one step: a reversal and a corrected copy. 201.
 *                             404, 409 invalid_transition | not_correctable | already_corrected | already_reversed | period_closed | period_closing
 */
@ApiTags('spreadsheet')
@FinanceScreen()
@Controller('journal-entries')
export class SheetEditController {
  constructor(private readonly edits: SheetEditService) {}

  @Patch(':id/lines/:lineId')
  @RequirePermission(...EDIT)
  @ApiOperation({
    summary:
      'Change one cell of a DRAFT entry (description, debit or credit). Only the maker, only a manual draft, only an open month. On a two-line entry the other line follows; more lines: 400 needs_composer',
  })
  editLine(@CurrentActor() actor: Actor, @Param() params: SheetLineParamsDto, @Body() body: SheetLineEditDto, @ClientInfo() client: RequestInfo) {
    return this.edits.editLine(actor, params.id, params.lineId, body, client);
  }

  @Post(':id/correction')
  @RequirePermission(...EDIT)
  @ApiOperation({
    summary:
      'Correct a POSTED manual entry: one step makes a reversal draft and a corrected copy (both dated today by default; submit: true also submits both). The copy cannot be approved before the reversal (409 correction_needs_reversal)',
  })
  correct(@CurrentActor() actor: Actor, @Param() params: SheetEntryParamsDto, @Body() body: SheetCorrectionDto, @ClientInfo() client: RequestInfo) {
    return this.edits.correct(actor, params.id, body, client);
  }
}
