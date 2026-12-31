import { Injectable } from '@nestjs/common';
import type { Currency, FinancialReportType, FinancialStatementExportFormat, FinancialStatementType, FinancialStatementView } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import { exportFileName } from '../common/export/watermark';
import { ExportRecorder } from '../exports/export-recorder.service';
import { badRequest } from '../finance/finance-errors';
import { PrismaService } from '../prisma/prisma.service';
import { exportRowCount } from './rules/statement-export-format';
import {
  exportTargetId,
  statementExportBody,
  statementExportFacts,
  statementExportFileName,
  STATEMENT_EXPORT_ACTION,
  STATEMENT_EXPORT_CLASS,
  STATEMENT_EXPORT_STEP_UP_ACTION,
  type StatementExportKind,
} from './rules/statement-export-rules';
import { rangeProblem } from './rules/statement-range';
import { StatementCopyService } from './statement-copy.service';
import { StatementsService, type ReportRequest, type StatementRequest } from './statements.service';

/** A statement export request: the read's query plus the file format (CSV by default). */
export interface StatementExportRequest extends StatementRequest {
  format?: FinancialStatementExportFormat;
}

/** A report export request: the read's query plus the file format (CSV by default). */
export interface ReportExportRequest extends ReportRequest {
  format?: FinancialStatementExportFormat;
}

/** A finished file: the text, the response headers (download or printable page, never cached, never sniffed) and the file name. */
export interface StatementExportFile {
  body: string;
  headers: Record<string, string>;
  fileName: string;
}

/**
 * Module 10: export of a financial statement or report as CSV or as the printable page (design 4.17 and 5.2; RECONCILIATION A.4, A.5,
 * B8). The SERVER builds the file, through the one `ExportRecorder`, so the safeguards cannot be skipped from the browser:
 *
 *   1. the route checked `statements.view` AND `statements.export` (Owner and Director; a person without them gets 404 from the
 *      finance-screen guard, audited as a refused access);
 *   2. a range that can never work is refused (400 `invalid_range`) before anybody is asked to confirm again;
 *   3. `ExportRecorder.begin` FIRST: the person's LEVEL must be 1 to 3, else 403 `export_level_not_allowed` (audited as a denied access:
 *      a second lock for the day a duty or role carries the key to somebody at level 4 or below; the rule is in the recorder, so every
 *      export has it), then "confirm again" (403 `step_up_required`, audited), then the watermark line. Nothing is built, read from the
 *      books or returned when this fails;
 *   4. the view is built exactly as the read builds it for the same query (`StatementsService.build` / `buildReport`): the same status
 *      (draft, snapshot, final), the same figures, PKR unless `currency=USD` was asked for explicitly (then the file states the rate and
 *      its day);
 *   5. the file is built by the pure functions of `rules/statement-export-format.ts` (CSV: the byte-order mark, then the watermark as the
 *      first line; printable page: the watermark in the header and in the print footer);
 *   6. `ExportRecorder.record` writes the audit row `statements.exported` with `{ format, rows, currency, status }` and the row count
 *      reaches the M4 action recorder, which raises the large-export alert at the threshold. Never the data of the file.
 * Statements and reports are HIGHLY CONFIDENTIAL (RECONCILIATION A.5): the watermark, the file name and the class word say so.
 */
@Injectable()
export class StatementExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statements: StatementsService,
    private readonly recorder: ExportRecorder,
    private readonly copies: StatementCopyService,
  ) {}

  /** `GET /statements/:type/export`. */
  exportStatement(actor: Actor, type: FinancialStatementType, request: StatementExportRequest, sessionId: string | null, client: RequestInfo): Promise<StatementExportFile> {
    return this.deliver(actor, 'statement', type, request, () => this.statements.build(this.prisma, type, request), sessionId, client);
  }

  /** `GET /reports/:type/export`. */
  exportReport(actor: Actor, type: FinancialReportType, request: ReportExportRequest, sessionId: string | null, client: RequestInfo): Promise<StatementExportFile> {
    return this.deliver(actor, 'report', type, request, () => this.statements.buildReport(this.prisma, type, request), sessionId, client);
  }

  /**
   * `GET /statement-copies/:id/export`: the same safeguards as a statement export. The file says in its first lines that it is an
   * edited copy and not the books, and its name says so too.
   */
  async exportCopy(actor: Actor, id: string, format: FinancialStatementExportFormat, sessionId: string | null, client: RequestInfo): Promise<StatementExportFile> {
    const copy = await this.copies.get(id);
    const target = { type: 'statement' as const, id: `${exportTargetId(copy.type, copy.from, copy.to)}:edited-copy` };
    const { watermark } = await this.recorder.begin(
      actor,
      sessionId,
      { action: STATEMENT_EXPORT_STEP_UP_ACTION, permissionChecked: true, target, cls: STATEMENT_EXPORT_CLASS, stepUp: true },
      client,
    );
    const view = {
      type: copy.type,
      from: copy.from,
      to: copy.to,
      currency: 'PKR' as const,
      rate: '1.000000',
      rateDate: null,
      ...(copy.compare ? { compare: copy.compare } : {}),
      sections: copy.content.sections,
      checks: [],
      warnings: [],
      status: 'draft' as const,
      notice: 'Edited copy: changed by hand, so it can differ from the books.',
      edited: { title: copy.title, byEmpId: copy.updatedByEmpId, at: copy.updatedAt },
    };
    const body = statementExportBody(format, view, watermark);
    const fileName = exportFileName('statements', [copy.type, copy.from, copy.to, 'edited-copy'], STATEMENT_EXPORT_CLASS, format);
    const headers = this.recorder.fileHeaders(format, fileName);
    if (format === 'html') headers['Content-Disposition'] = `inline; filename="${fileName}"`;
    await this.recorder.record(actor, { action: STATEMENT_EXPORT_ACTION, target, format, rows: exportRowCount(view), extra: statementExportFacts(view) }, client);
    return { body, headers, fileName };
  }

  private async deliver(
    actor: Actor,
    kind: StatementExportKind,
    type: FinancialStatementType | FinancialReportType,
    request: { from: string; to: string; currency?: Currency; format?: FinancialStatementExportFormat },
    buildView: () => Promise<FinancialStatementView>,
    sessionId: string | null,
    client: RequestInfo,
  ): Promise<StatementExportFile> {
    const { from, to } = request;
    const format = request.format ?? 'csv';
    const target = { type: kind, id: exportTargetId(type, from, to) };

    // 2. A range that cannot work is the person's mistake: say so before asking them to confirm again.
    const problem = rangeProblem(from, to);
    if (problem) throw badRequest('invalid_range', problem);

    // 3. The level check (levels 1 to 3 only: 403 `export_level_not_allowed`, audited), then confirm again (403 `step_up_required`,
    //    audited), then the watermark: all inside `ExportRecorder.begin`, the one path of every export. Nothing below runs when it throws.
    const { watermark } = await this.recorder.begin(
      actor,
      sessionId,
      { action: STATEMENT_EXPORT_STEP_UP_ACTION, permissionChecked: true, target, cls: STATEMENT_EXPORT_CLASS, stepUp: true },
      client,
    );

    // 4 and 5. The view exactly as the read builds it, then the file.
    const view = await buildView();
    const body = statementExportBody(format, view, watermark);
    const fileName = statementExportFileName(kind, type, from, to, view.currency, format);
    const headers = this.recorder.fileHeaders(format, fileName);
    // A printable page is shown, not downloaded (no attachment); this names it for the browser's own "save page" all the same.
    if (format === 'html') headers['Content-Disposition'] = `inline; filename="${fileName}"`;

    // 6. The audit row and the row count for the large-export alert (never the data).
    await this.recorder.record(actor, { action: STATEMENT_EXPORT_ACTION, target, format, rows: exportRowCount(view), extra: statementExportFacts(view) }, client);
    return { body, headers, fileName };
  }
}
