import { Controller, Get, Header, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { sheetExportQuerySchema, sheetRowsQuerySchema } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { ClientInfo, CurrentActor, CurrentSessionId, FinanceScreen, RequirePermission, type RequestInfo } from '../access/decorators';
import { createZodDto } from '../common/zod-validation.pipe';
import { filtersOfQuery } from './rules/sheet-rows-query';
import { sheetRulesSync } from './sheet-http';
import { SheetRowsService } from './sheet-rows.service';

/*
 * Request classes. The contract schemas end with the range rule (`from <= to`); the service answers that case itself as 400
 * `bad_range` (design 5.1), so the classes check the FIELDS with the contract's own rules and leave the range to `filtersOfQuery`
 * (`.shape` is the schema without its range refinements, the same way the statements routes do it).
 *
 * `display` is the export's one extra: the file is in PKR (the ledger base) unless the person asks for `USD`, and then it adds two
 * converted columns and states the rate and its day. The `currency` filter of the contract is something else (PKR or USD ENTRIES).
 */
class SheetRowsQueryDto extends createZodDto(z.object(sheetRowsQuerySchema.shape)) {}
class SheetRowsExportQueryDto extends createZodDto(
  z.object({
    ...sheetExportQuerySchema.shape,
    display: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.enum(['PKR', 'USD']).optional()),
  }),
) {}

/** Both reads need the finance screen AND the spreadsheet. */
const VIEW = ['finance.view', 'sheet.view'] as const;
/** Same cache rule as every finance read: no browser or proxy keeps a copy of ledger lines. */
const NO_STORE = 'private, no-store';

/**
 * The spreadsheet rows (Module 11, design 5.1): every ledger line as one row, with the exact totals of the window, and its CSV.
 * A finance screen: a person without the permissions gets 404 (audited) and the 10-minute idle rule applies. These paths share the
 * `ledger` prefix with Module 9's `LedgerReportsController` (`reports/*`, `export`); the paths differ (`rows`, `rows/export`), so
 * they never meet (a database test pins it).
 *
 *   GET rows          finance.view AND sheet.view
 *   GET rows/export   finance.view AND sheet.view AND finance.export (Owner and Director); confirm again; CSV only
 */
@ApiTags('spreadsheet')
@FinanceScreen()
@Controller('ledger')
export class SheetRowsController {
  constructor(private readonly rows: SheetRowsService) {}

  @Get('rows')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission(...VIEW)
  @ApiOperation({
    summary:
      'Ledger lines as spreadsheet rows. ?from&to&status&account&client&project&emp&group&currency&q&page&pageSize&sort. Totals are exact sums of the whole window in PKR. 400 too_many_rows (over 20,000, with total), 400 bad_range',
  })
  page(@CurrentActor() actor: Actor, @Query() query: SheetRowsQueryDto) {
    return this.rows.page(actor, sheetRulesSync(() => filtersOfQuery(query)));
  }

  @Get('rows/export')
  @RequirePermission(...VIEW, 'finance.export')
  @ApiOperation({
    summary:
      'CSV of the same window (no paging). Owner and Director only (levels 1 to 3); confirm again first (403 step_up_required); watermarked CONFIDENTIAL, logged, in PKR unless display=USD. 400 too_many_rows over 20,000',
  })
  async export(
    @CurrentActor() actor: Actor,
    @Query() query: SheetRowsExportQueryDto,
    @CurrentSessionId() sessionId: string | null,
    @ClientInfo() client: RequestInfo,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { display, ...fields } = query;
    const request = sheetRulesSync(() => filtersOfQuery(fields));
    const file = await this.rows.exportCsv(actor, request, display ?? 'PKR', sessionId, client);
    res.set(file.headers);
    return file.body;
  }
}
