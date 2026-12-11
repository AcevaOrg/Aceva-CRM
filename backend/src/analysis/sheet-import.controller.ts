import { Body, Controller, Header, HttpCode, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { sheetImportCommitSchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { SheetImportUpload } from './sheet-import-upload';
import { SheetImportService, type UploadedCsv } from './sheet-import.service';

class SheetImportCommitDto extends createZodDto(sheetImportCommitSchema) {}

/** Reading a file and listing its problems needs the finance screen AND the right to import; saving also needs the right to prepare entries. */
const PREVIEW = ['finance.view', 'sheet.import'] as const;
const COMMIT = [...PREVIEW, 'finance.entry_create'] as const;
/** The answer holds the person's own file back again (rows, accounts, amounts): no browser or proxy keeps a copy. */
const NO_STORE = 'private, no-store';

/**
 * CSV import into the spreadsheet (Module 11, design 5.3). A finance screen: a person without the permissions gets 404 (audited) before
 * the body is read, and the 10-minute idle rule applies. Multipart, one file in the field `file`, at most 2 MB, CSV only (judged by the
 * content, not by the name or the declared type).
 *
 *   POST /sheet/import          preview: every row and entry with its problems; saves nothing. 200.
 *   POST /sheet/import/commit   saves each good entry as a draft (optional `submit=true` also submits it); 201. The server reads the file
 *                               again and never trusts rows from the browser. 409 nothing_to_save when no entry can be saved.
 *
 * A file that cannot be read at all answers 400 (413 when it is over 2 MB) with `{ statusCode, code, message, errors[] }`.
 */
@ApiTags('spreadsheet')
@FinanceScreen()
@Controller('sheet/import')
export class SheetImportController {
  constructor(private readonly imports: SheetImportService) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...PREVIEW)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(SheetImportUpload)
  @ApiOperation({
    summary:
      'Preview a CSV import: field "file" (one CSV, UTF-8, at most 2 MB, 5,000 rows; columns ref, date, account, description, debit, credit and optionally project). Lists every row and entry with its problems; saves nothing. 400 no_file | empty | missing_columns | excel_not_supported | not_utf8 | too_many_rows ..., 413 file_too_large',
  })
  preview(@UploadedFile() file: UploadedCsv | undefined) {
    return this.imports.preview(file);
  }

  @Post('commit')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...COMMIT)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(SheetImportUpload)
  @ApiOperation({
    summary:
      'Save the good entries of the same file as drafts (PKR, accounts and projects by code); submit=true also submits them. The file is read and checked again; an entry that became invalid meanwhile is listed in skipped. 409 nothing_to_save',
  })
  commit(@CurrentActor() actor: Actor, @UploadedFile() file: UploadedCsv | undefined, @Body() body: SheetImportCommitDto, @ClientInfo() client: RequestInfo) {
    return this.imports.commit(actor, file, body.submit, client);
  }
}
