import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The ports of the two test servers. Change them with E2E_API_PORT and E2E_WEB_PORT (for example to run beside a development server). */
export const API_PORT = process.env.E2E_API_PORT || '4100';
export const WEB_PORT = process.env.E2E_WEB_PORT || '3100';
export const API_URL = `http://localhost:${API_PORT}/api/v1`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

/** Where the test backend keeps uploaded files (a throw-away folder, never the real private storage). */
export const E2E_FILES = join(tmpdir(), 'aceva-e2e-private-files');

/** The test-only HR officer added to the test database (the demo seed has no separate HR person; the Director holds HR duty). */
export const FIXTURE_HR = 'ACV-0015';
