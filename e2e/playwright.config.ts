import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { assertDisposableTestDatabase } from '../backend/test/helpers/db-guard';
import { API_PORT, API_URL, E2E_FILES, WEB_PORT, WEB_URL } from './paths';

/**
 * Browser tests for the screens that are connected to the real API (Modules 1 to 3 and 5 to 15).
 * They start the REAL backend against the approved disposable test database (rebuilt and seeded first, then given the demo
 * books and demo notices of Modules 10 to 12) and the real Next.js frontend with those modules switched to "live".
 * Run from the repository root:  npm run test:e2e
 *
  * People log in through the real login screen (Emp-ID, password, authenticator code) and the API sees their
 * session cookie. Requires PostgreSQL and Redis to be running.
 *
 * Everything below can be set from the environment, without editing this file (the value on the left of "or" wins):
 *   TEST_DATABASE_URL        or backend/.env   the database that is emptied and rebuilt: an approved disposable test database
 *                                              only (backend/test/helpers/db-guard.ts: aceva_m15_test, or a name listed in
 *                                              ACEVA_APPROVED_TEST_DATABASES)
 *   E2E_API_PORT             or 4100           the port of the test API
 *   E2E_WEB_PORT             or 3100           the port of the test website
 *   E2E_REDIS_KEY_PREFIX     or aceva:e2e:     where the test API keeps its sessions in Redis
 *   E2E_OUTBOX_INTERVAL_MS   or 2000           how often the background work runs (above 0: Modules 10 and 12 need it)
 *   E2E_BACKUP_DIR           or (off)          a folder for real backup copies. Not on drive C:, and one you may delete files
 *                                              in. Without it backups are switched off and the "back up now" test is skipped.
 *   E2E_PG_DUMP_PATH         or BACKUP_PG_DUMP_PATH or pg_dump   used only with E2E_BACKUP_DIR (same for E2E_PG_RESTORE_PATH)
 *   E2E_MAILPIT_URL          or http://127.0.0.1:8025/api/v1     the Mailpit the m2 and m3 specs read AND EMPTY. Point it at a
 *                                              second Mailpit, with SMTP_HOST/SMTP_PORT for the test API, to keep your own inbox.
 *                                              (m12-live and m14-review read the default Mailpit only; they never empty it.)
 *   PW_PREBUILT              or (off)          1: use builds made beforehand (see PREBUILT below)
 */
if (existsSync('backend/.env')) process.loadEnvFile('backend/.env'); // does not override what is already set
const testDb = process.env.TEST_DATABASE_URL;
if (!testDb) {
  throw new Error('TEST_DATABASE_URL (an approved disposable test database) is required for the end-to-end tests');
}
// The browser run rebuilds this database: only an approved disposable test database, never a fallback (db-guard.ts).
assertDisposableTestDatabase(testDb);

export const API = API_URL;

/**
 * PW_PREBUILT=1: the backend (npm run build -w backend) and the frontend (next build, with the NEXT_PUBLIC_* values and
 * ALLOW_DEMO_BUILD below) were built beforehand, so the servers only reset the test database, load the demo books and
 * start. Both builds at the same time (the default) need a lot of memory at once; on a machine short of memory, build
 * first, one after the other.
 */
const PREBUILT = process.env.PW_PREBUILT === '1';

// Saved logins, authenticator secrets and uploaded test files belong to ONE run (the database is rebuilt for every run).
// This file is read again by every new worker, so the clean-up happens only the first time.
if (!process.env.PW_E2E_RUN) {
  process.env.PW_E2E_RUN = String(Date.now());
  rmSync('e2e/.auth', { recursive: true, force: true });
  rmSync(E2E_FILES, { recursive: true, force: true });
}

/**
 * Backups of the test API: OFF unless a folder is given (a BACKUP_ENABLED=true in backend/.env must not leak into a test
 * run). Every run gets its own new sub-folder, because the copies of an earlier run would make the rebuilt audit log look
 * broken. The key is made for this run only.
 */
function backupSettings(): Record<string, string> {
  const root = process.env.E2E_BACKUP_DIR;
  if (!root) return { BACKUP_ENABLED: 'false', BACKUP_RESTORE_TEST_DATABASE_URL: '' };
  const folder = join(root, `e2e-run-${process.env.PW_E2E_RUN}`);
  mkdirSync(folder, { recursive: true });
  return {
    BACKUP_ENABLED: 'true',
    BACKUP_TARGET: 'local',
    BACKUP_LOCAL_DIR: folder,
    BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    BACKUP_ENCRYPTION_KEY_ID: 'e2e',
    BACKUP_RESTORE_TEST_DATABASE_URL: '', // a browser test never restores into a database
    BACKUP_PG_DUMP_PATH: process.env.E2E_PG_DUMP_PATH || process.env.BACKUP_PG_DUMP_PATH || 'pg_dump',
    BACKUP_PG_RESTORE_PATH: process.env.E2E_PG_RESTORE_PATH || process.env.BACKUP_PG_RESTORE_PATH || 'pg_restore',
  };
}

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: { baseURL: WEB_URL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: [
    {
      // After the rebuild, seed-demo-books.ts adds the demo books of Modules 10 and 11 and the demo notices of Module 12.
      command: PREBUILT
        ? 'npx tsx e2e/reset-test-db.ts && npx tsx e2e/seed-demo-books.ts && node backend/dist/main.js'
        : 'npx tsx e2e/reset-test-db.ts && npx tsx e2e/seed-demo-books.ts && npm run build -w backend && node backend/dist/main.js',
      cwd: '..',
      url: `${API_URL}/health`,
      timeout: 240_000,
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'test',
        PORT: API_PORT,
        DATABASE_URL: testDb,
        TEST_DATABASE_URL: testDb,
        CORS_ORIGIN: WEB_URL,
        // Set here: backend/.env may switch authenticator codes off on a developer's PC, and these tests cover them on.
        TWO_FACTOR: 'on',
        // The browser tests were written for posting from invoices and bills; the manual books have their own tests (finance-manual).
        FINANCE_WORKFLOW: 'classic',
        REDIS_KEY_PREFIX: process.env.E2E_REDIS_KEY_PREFIX || 'aceva:e2e:',
        FILE_STORAGE_ROOT: E2E_FILES,
        TRUST_PROXY: '0',
        // Cycle 3 foundation: the outbox readers and the notification emails run on their own timers, as in production.
        BACKGROUND_WORKERS: 'on',
        // The older mailers, the month-close snapshot and the Module 12 jobs run only while this is above 0.
        OUTBOX_DISPATCH_INTERVAL_MS: process.env.E2E_OUTBOX_INTERVAL_MS || '2000',
        // Module 15.4: a fixed, test-only key for the do-not-contact list (32 bytes of 0x5a; never a real secret).
        SALES_DNC_HMAC_KEY: Buffer.alloc(32, 0x5a).toString('base64'),
        SALES_DNC_HMAC_KEY_ID: 'test',
        ...backupSettings(),
      },
    },
    {
      command: PREBUILT ? `npx next start -p ${WEB_PORT}` : `npx next build && npx next start -p ${WEB_PORT}`,
      cwd: '../frontend',
      url: `${WEB_URL}/login`,
      timeout: 480_000,
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'production', // Playwright sets NODE_ENV=test, which breaks next build
        NEXT_PUBLIC_API_MODE: 'mock',
        // A partly live build is a demo build: next build refuses it without this (with PW_PREBUILT=1 set it too).
        ALLOW_DEMO_BUILD: 'true',
        // Every module that has a server runs against it here.
        NEXT_PUBLIC_LIVE_MODULES: 'm1,m2,m3,m4,m5,m6,m7,m8,m9,m10,m11,m12,m13,m14,m15,m16',
        NEXT_PUBLIC_API_URL: API_URL,
      },
    },
  ],
});
