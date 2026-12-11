import { BadRequestException, Injectable } from '@nestjs/common';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import { ExportRecorder } from '../exports/export-recorder.service';
import { AuditQueryService } from './audit-query.service';
import { AUDIT_CSV_BOM, AUDIT_EXPORT_MAX_ROWS, auditExportFileName, auditExportRowCount, auditExportTooLarge, auditToCsv } from './rules/audit-export-format';
import { filtersForAudit } from './rules/audit-search';

/** The audit action of an export (the audit row written when the file was made) and of the confirm-again it needs. */
export const AUDIT_EXPORTED_ACTION = 'audit.exported';
export const AUDIT_EXPORT_STEP_UP_ACTION = 'audit.export';

/** A finished file: the text (with the byte-order mark), the response headers and the file name. */
export interface AuditExportFile {
  body: string;
  headers: Record<string, string>;
  fileName: string;
  rows: number;
}

/**
 * Module 12, the audit log export (design 5.1; RECONCILIATION A.4, A.5, B8): `GET /audit/export`, CSV only, HIGHLY CONFIDENTIAL.
 * The SERVER builds the file, through the one `ExportRecorder`, so the safeguards cannot be skipped from the browser:
 *
 *   1. the route checked `audit.view` AND `audit.export` (Owner and Director; anyone else gets a normal 403);
 *   2. the filters are validated first (a request that can never work is a 400 before anybody confirms again);
 *   3. `ExportRecorder.begin` FIRST: the level must be 1 to 3 (403 `export_level_not_allowed`, audited), then "confirm again"
 *      (403 `step_up_required`, audited), then the watermark line. Nothing is read from the log when this fails;
 *   4. the rows are read and presented exactly as the search presents them (redacted first), at most 20,000: one more is a 400
 *      `too_many_rows` ("narrow the dates"), nothing is exported and nothing is written;
 *   5. the CSV is built by the pure `auditToCsv`: the byte-order mark, the watermark as the first line, every cell neutralised against
 *      spreadsheet formulas (also the full-width forms and formulas hidden behind spaces or control characters);
 *   6. `ExportRecorder.record` writes the audit row `audit.exported` with the format, the row count and the closed filters
 *      (`filtersForAudit`: never the data, never the free text or the record value; the target says which days) and tells the M4
 *      action recorder the row count, so the large-export alert works.
 */
@Injectable()
export class AuditExportService {
  constructor(
    private readonly query: AuditQueryService,
    private readonly recorder: ExportRecorder,
  ) {}

  async export(actor: Actor, rawQuery: Record<string, unknown>, sessionId: string | null, client: RequestInfo): Promise<AuditExportFile> {
    // 2. A request that cannot work is the person's mistake: say so before asking them to confirm again. CSV is the only format (decision
    //    D15: no PDF or Excel library): another one is refused, not answered with a CSV the person did not ask for.
    const wanted = Array.isArray(rawQuery?.format) ? rawQuery.format[0] : rawQuery?.format;
    if (wanted !== undefined && wanted !== null && String(wanted).trim() !== '' && String(wanted).trim().toLowerCase() !== 'csv') {
      throw new BadRequestException({ statusCode: 400, error: 'Bad Request', message: 'Validation failed', issues: [{ path: 'format', message: 'format must be csv' }] });
    }
    const plan = this.query.plan(rawQuery, { paging: false });
    const { from, to } = plan.filters;
    const target = { type: 'audit', id: `${from ?? 'all'}..${to ?? 'all'}` };

    // 3. Level check, confirm again, watermark: the one path of every export. Nothing below runs when it throws.
    const { watermark } = await this.recorder.begin(
      actor,
      sessionId,
      { action: AUDIT_EXPORT_STEP_UP_ACTION, permissionChecked: true, target, cls: 'highly_confidential', stepUp: true },
      client,
    );

    // 4. One row more than the cap tells "too many" without counting the whole log.
    const rows = await this.query.presentedRows(actor, plan, AUDIT_EXPORT_MAX_ROWS + 1);
    if (auditExportTooLarge(rows.length)) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'too_many_rows',
        message: `More than ${AUDIT_EXPORT_MAX_ROWS.toLocaleString('en-US')} rows match. Narrow the dates or the filters and try again.`,
      });
    }

    // 5. The file.
    const body = AUDIT_CSV_BOM + auditToCsv(watermark, rows);
    const fileName = auditExportFileName(from, to);
    const headers = this.recorder.fileHeaders('csv', fileName);

    // 6. The audit row (format, row count and which closed filters chose the rows) and the row count for the large-export alert.
    const count = auditExportRowCount(rows);
    await this.recorder.record(actor, { action: AUDIT_EXPORTED_ACTION, target, format: 'csv', rows: count, extra: filtersForAudit(plan.filters) }, client);
    return { body, headers, fileName, rows: count };
  }
}
