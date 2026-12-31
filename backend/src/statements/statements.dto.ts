import {
  financialReportExportQuerySchema,
  financialStatementCopyCreateSchema,
  financialStatementCopyExportQuerySchema,
  financialStatementCopyListQuerySchema,
  financialStatementCopyParamsSchema,
  financialStatementCopyUpdateSchema,
  financialReportParamsSchema,
  financialReportQuerySchema,
  financialStatementExportQuerySchema,
  financialStatementMarkFinalSchema,
  financialStatementParamsSchema,
  financialStatementQuerySchema,
  financialStatementSnapshotParamsSchema,
} from '@aceva/contracts';
import { z } from 'zod';
import { createZodDto } from '../common/zod-validation.pipe';

/*
 * Request classes of the statements and reports routes. The contract query schemas end with the range rule (`from <= to`, at most
 * 3,660 days). The routes answer that case themselves as 400 `invalid_range` (the service, one rule for every caller), so the classes
 * below validate the FIELDS with the contract's own field rules and leave the range to the service: `.shape` is the schema without
 * its range refinements. Everything else (a bad day, `currency=EUR`, `compare=yes`, `version=0`, `by=x`, an array or an object where a
 * text belongs) is the usual 400 "Validation failed" with the list of issues.
 */
export class StatementParamsDto extends createZodDto(financialStatementParamsSchema) {}
export class ReportParamsDto extends createZodDto(financialReportParamsSchema) {}
export class SnapshotParamsDto extends createZodDto(financialStatementSnapshotParamsSchema) {}
export class StatementQueryDto extends createZodDto(z.object(financialStatementQuerySchema.shape)) {}
export class ReportQueryDto extends createZodDto(z.object(financialReportQuerySchema.shape)) {}

/*
 * Export routes: the same query as the read plus `format` (csv by default). Same rule for the range: the service answers 400
 * `invalid_range`, before it asks for confirm again.
 */
export class StatementExportQueryDto extends createZodDto(z.object(financialStatementExportQuerySchema.shape)) {}
export class ReportExportQueryDto extends createZodDto(z.object(financialReportExportQuerySchema.shape)) {}

/*
 * Mark final: the type in the path is read as plain text on purpose. A word that is not one of the five statements (a report name, a
 * typo) is the service's 400 `not_a_statement` (design 5.2), not a generic validation error. The body is `{ from, to }`; its range rule is
 * the service's 400 `invalid_range`, like the reads.
 */
export class MarkFinalParamsDto extends createZodDto(z.object({ type: z.string().trim().min(1).max(40) })) {}
export class MarkFinalBodyDto extends createZodDto(z.object(financialStatementMarkFinalSchema.shape)) {}

/* Edited copies (statement-copies.controller.ts). */
export class StatementCopyParamsDto extends createZodDto(financialStatementCopyParamsSchema) {}
export class StatementCopyListQueryDto extends createZodDto(financialStatementCopyListQuerySchema) {}
export class StatementCopyCreateDto extends createZodDto(financialStatementCopyCreateSchema) {}
export class StatementCopyUpdateDto extends createZodDto(financialStatementCopyUpdateSchema) {}
export class StatementCopyExportQueryDto extends createZodDto(financialStatementCopyExportQuerySchema) {}
