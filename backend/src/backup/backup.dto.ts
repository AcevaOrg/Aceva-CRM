import { backupRestoreTestRequestSchema, backupRunRequestSchema, backupVerifyRequestSchema } from '@aceva/contracts';
import { createZodDto } from '../common/zod-validation.pipe';

/*
 * Request classes of the backup routes (the contract schemas, so the browser and the server agree). The two "start" bodies must be empty
 * (an unknown field is a 400, not silently dropped); the restore-test record is strict too, so a stray `checks` or `path` is refused.
 */
export class BackupRunDto extends createZodDto(backupRunRequestSchema) {}
export class BackupVerifyDto extends createZodDto(backupVerifyRequestSchema) {}
export class BackupRestoreTestDto extends createZodDto(backupRestoreTestRequestSchema) {}
