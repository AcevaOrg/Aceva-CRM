import { Module } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { FILE_STORAGE } from '../storage/file-storage';
import { LocalFileStorage } from '../storage/local-file-storage';
import { scannerProvider } from '../storage/scanner.provider';
import { OrgModule } from '../org/org.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { JoiningService } from './joining.service';
import { OffboardingService } from './offboarding.service';
import { HireRequestsController, PeopleController } from './people.controller';
import { PeopleService } from './people.service';

/** Module 3: employee profiles, joining and leaving. */
@Module({
  imports: [OrgModule],
  controllers: [PeopleController, HireRequestsController, DocumentsController, AccountsController],
  providers: [
    PeopleService,
    AccountsService,
    JoiningService,
    DocumentsService,
    OffboardingService,
    // Private file storage. Today a private folder on this computer; AWS S3 or Cloudflare R2 plug in here later.
    { provide: FILE_STORAGE, inject: [ENV], useFactory: (env: Env) => new LocalFileStorage(env.FILE_STORAGE_ROOT) },
    scannerProvider, // ZIP and Excel files are checked for viruses before they are kept
  ],
  exports: [PeopleService],
})
export class PeopleModule {}
