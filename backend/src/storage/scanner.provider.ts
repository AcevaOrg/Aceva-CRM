import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { ClamdScanner, MALWARE_SCANNER } from './malware-scanner';

/** The virus checker (ClamAV), for each module that takes uploads. */
export const scannerProvider = { provide: MALWARE_SCANNER, inject: [ENV], useFactory: (env: Env) => new ClamdScanner(env.CLAMD_HOST, env.CLAMD_PORT, env.CLAMD_TIMEOUT_MS) };
