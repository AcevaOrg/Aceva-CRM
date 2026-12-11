import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { StepUpService } from '../auth/step-up.service';
import { Clock } from '../common/clock';
import { watermarkLine } from '../common/export/watermark';
import { noteActivity } from '../common/request-context';
import { activityNoteFor, assertBegin, assertRecord, auditDetails, exportLevelAllowed, fileHeaders, type ExportBegin, type ExportFormat, type ExportRecord } from './export-rules';

/**
 * The one path every finance, statement, spreadsheet and audit export goes through (shared design 5.2; plan section 16 "export
 * control"). The server builds the file, so the steps cannot be skipped by the browser:
 *
 *   1. the controller checks the permission (`@RequirePermission`, and `@FinanceScreen()` where the screen answers 404);
 *   2. `begin`   refuses a person above level 3 (403 `export_level_not_allowed`, audited), asks for "confirm again"
 *                (403 `step_up_required`, the refusal is audited) and returns the watermark line;
 *   3. the controller builds the file, with the watermark as its first line (CSV) or in the header and footer (printable page);
 *   4. `record`  writes the audit row (what, who, which format, how many rows: never the data) and tells the M4 action recorder
 *                the row count, so the "large export" alert works;
 *   5. the controller sends the file with `fileHeaders`.
 *
 * Global (ExportsModule). The checks themselves are in `export-rules.ts` (pure, unit-tested).
 */
@Injectable()
export class ExportRecorder {
  constructor(
    private readonly stepUp: StepUpService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /**
   * The level check, then confirm-again, then the watermark line for this export. Throws 403 `export_level_not_allowed` (audited as a
   * denied access, before anybody is asked to confirm) for a person above level 3, and 403 `step_up_required` when this session has not
   * confirmed in the last 5 minutes.
   */
  async begin(actor: Actor, sessionId: string | null, req: ExportBegin, client: RequestInfo): Promise<{ watermark: string; at: Date }> {
    assertBegin(req);
    // Levels 1 to 3 only, for every export (a second lock for the day a duty or role gives the key to somebody at level 4 or below).
    if (!exportLevelAllowed(actor.levelNumber)) {
      await this.audit.record({
        actorId: actor.id,
        action: 'access.denied',
        targetType: req.target.type,
        targetId: req.target.id ?? null,
        outcome: 'denied',
        reason: 'export_level_not_allowed',
        details: { attempted: req.action, level: actor.levelNumber },
        ...client,
      });
      throw new ForbiddenException({ statusCode: 403, code: 'export_level_not_allowed', message: 'Only levels 1 to 3 may export' });
    }
    await this.stepUp.require(actor, sessionId, req.action, req.target, client);
    const at = this.clock.now();
    return { watermark: watermarkLine(actor.empId, at, req.cls), at };
  }

  /** The audit row and the activity note (with the row count) of a finished export. Never receives or stores the data. */
  async record(actor: Actor, rec: ExportRecord, client: RequestInfo): Promise<void> {
    assertRecord(rec);
    await this.audit.record({ actorId: actor.id, action: rec.action, targetType: rec.target.type, targetId: rec.target.id ?? null, details: auditDetails(rec), ...client });
    noteActivity(activityNoteFor(rec));
  }

  /** The response headers of the file: see `fileHeaders` in export-rules.ts. */
  fileHeaders(format: ExportFormat, fileName: string): Record<string, string> {
    return fileHeaders(format, fileName);
  }
}
