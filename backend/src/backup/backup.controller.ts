import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Actor } from '../access/access.types';
import { ClientInfo, CountsAsActivityWhen, CurrentActor, RequirePermission, type RequestInfo } from '../access/decorators';
import { NotRecorded } from '../activity/activity.decorators';
import { BackupRestoreTestDto, BackupRunDto, BackupVerifyDto } from './backup.dto';
import { BackupService } from './backup.service';
import { RestoreTesterService } from './restore-tester.service';

/** No browser or proxy keeps a copy of the backup status. */
const NO_STORE = 'private, no-store';

/**
 * Module 12, part B: the Backups screen's routes (design 5.2). NOT a finance screen: a person without the permission gets a normal 403.
 * No route downloads a backup, shows a key or lists the storage path of a file (plan 16: keys and secrets, "nobody through the app").
 *
 *   GET  /backups/status                  backup.view    Owner, Director, CTO. Polled by the screen: it never keeps a session alive and is not recorded.
 *   POST /backups/run                     backup.manage  Director, CTO. 202 { runId } at once; 409 backup_running, 409 backup_not_configured.
 *   POST /backups/restore-tests           backup.manage  a person records that a real restore was tried. 201; 404, 409 run_not_restorable.
 *   POST /backups/restore-tests/verify    backup.manage  runs the automatic check now (as a job). 202 { jobId }; 409 backup_not_configured.
 */
@ApiTags('backups')
@Controller('backups')
export class BackupController {
  constructor(
    private readonly backups: BackupService,
    private readonly tests: RestoreTesterService,
  ) {}

  @Get('status')
  @Header('Cache-Control', NO_STORE)
  @RequirePermission('backup.view')
  // The screen polls this route while a run is going on. A poll is not activity: it must not keep a session alive (RECONCILIATION A.9).
  @CountsAsActivityWhen(() => false)
  @NotRecorded()
  @ApiOperation({ summary: 'The state of the backups: last backup, copies kept, restore tests, running now, configured and off-site flags' })
  status() {
    return this.backups.status();
  }

  @Post('run')
  @HttpCode(202)
  @RequirePermission('backup.manage')
  @ApiOperation({ summary: 'Start a backup now (Director, CTO). Answers 202 { runId } at once; 409 backup_running, 409 backup_not_configured' })
  run(@CurrentActor() actor: Actor, @Body() _body: BackupRunDto, @ClientInfo() client: RequestInfo) {
    return this.backups.startManual(actor, client);
  }

  @Post('restore-tests')
  @RequirePermission('backup.manage')
  @ApiOperation({ summary: 'Record that a real restore was tried on a test server (Director, CTO). 201; 404 unknown run, 409 run_not_restorable' })
  record(@CurrentActor() actor: Actor, @Body() body: BackupRestoreTestDto, @ClientInfo() client: RequestInfo) {
    return this.tests.recordManual(actor, body, client);
  }

  @Post('restore-tests/verify')
  @HttpCode(202)
  @RequirePermission('backup.manage')
  @ApiOperation({ summary: 'Run the automatic restore check on the newest copy now (Director, CTO). Answers 202 { jobId }; 409 backup_not_configured' })
  verify(@CurrentActor() actor: Actor, @Body() _body: BackupVerifyDto, @ClientInfo() client: RequestInfo) {
    return this.tests.requestVerify(actor, client);
  }
}
