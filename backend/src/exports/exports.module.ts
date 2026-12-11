import { Global, Module } from '@nestjs/common';
import { ExportRecorder } from './export-recorder.service';

/**
 * Shared exports (Modules 10 to 12): the one ExportRecorder that every finance, statement, sheet and audit export
 * goes through (confirm again, watermark, audit row, row count for the large-export alert). Global, so any module injects it.
 * It needs only global services (StepUpService, AuditService, Clock), so it imports nothing.
 */
@Global()
@Module({
  providers: [ExportRecorder],
  exports: [ExportRecorder],
})
export class ExportsModule {}
