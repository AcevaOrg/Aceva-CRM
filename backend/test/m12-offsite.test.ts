import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupRunAcceptedViewSchema, backupStatusViewSchema, type BackupStatusView } from '@aceva/contracts';
import { runOffsiteCheck } from '../scripts/backup-offsite-check';
import type { Actor } from '../src/access/access.types';
import { AuditService } from '../src/access/audit.service';
import { Clock } from '../src/common/clock';
import { pkInstant } from '../src/common/pakistan-time';
import { ENV } from '../src/config/config.module';
import type { Env } from '../src/config/env';
import { OutboxService } from '../src/events/outbox.service';
import type { BackupRun, PrismaClient } from '../src/generated/prisma/client';
import { JobRunner } from '../src/jobs/job-runner.service';
import { NotificationDeliveryService } from '../src/notifications/notification-delivery.service';
import { NotificationService } from '../src/notifications/notification.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { BackupJobs } from '../src/backup/backup-jobs.service';
import { BackupOffsiteService } from '../src/backup/backup-offsite.service';
import { BackupService } from '../src/backup/backup.service';
import { BACKUP_TARGET_TOKEN, DUMP_SOURCE, OFFSITE_TIMEOUTS, type DumpSource } from '../src/backup/backup.tokens';
import { LocalBackupTarget } from '../src/backup/local-backup-target';
import { destinationId, offsiteSettingsFrom, readOffsiteConfig } from '../src/backup/offsite/offsite-config';
import { OFFSITE_REASONS } from '../src/backup/offsite/offsite-errors';
import { createProcessRunner } from '../src/backup/offsite/offsite-runner';
import { DEFAULT_OFFSITE_TIMEOUTS, partialToken, type OffsiteTimeouts } from '../src/backup/offsite/offsite-transfer';
import type { PgDumpRun } from '../src/backup/pg-dump.runner';
import { runRef } from '../src/backup/rules/backup-config';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12: the OFF-SITE copy of the backups on a second server over SSH.
 *
 * What is real: the application and its database, the encryption and the local backup folder, the notices and the audit log, the program
 * runner that starts ssh and scp (with its time limit and kill), and the check command. What stands in: pg_dump (a small random stream)
 * and the SECOND SERVER: small Node programs (test/helpers/offsite-fake) set as BACKUP_OFFSITE_SSH_BIN and BACKUP_OFFSITE_SCP_BIN, which
 * check every option, accept only the fixed commands and keep the server's files in a folder. No test opens a network connection.
 *
 * The folders must allow deleting (retention and the temporary names): on this Windows computer drive D: does not, so they are made in
 * the user's temporary folder on drive C: (a few hundred kilobytes, removed at the end). ACEVA_TEST_DELETABLE_DIR can name another place.
 */
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const API = '/api/v1';
const HOST = 'backup.vps.test';
const USER = 'acevabackup';
const PORT = 2222;
const REMOTE_ROOT = '/srv/aceva-backups';
const NOTICE_TITLE = 'The off-site backup copy failed';

function deletableBase(): string {
  const base = process.env.ACEVA_TEST_DELETABLE_DIR ?? (process.platform === 'win32' && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp') : tmpdir());
  return mkdtempSync(join(base, 'aceva-offsite-it-'));
}

const BASE = deletableBase();
const FAKE = join(BASE, 'fake');
const SERVER = join(BASE, 'server');
const LOCAL = join(BASE, 'backups');
const KEYS = join(BASE, 'keys');
const KEY_FILE = join(KEYS, 'aceva_backup_ed25519');
const HOSTS_FILE = join(KEYS, 'aceva_backup_known_hosts');
const CALL_LOG = join(FAKE, 'calls.log');
const PID_FILE = join(FAKE, 'hang.pid');

const KEY_BODY = randomBytes(48).toString('base64');
const KEY_CONTENT = `-----BEGIN OPENSSH PRIVATE KEY-----\n${KEY_BODY}\n-----END OPENSSH PRIVATE KEY-----\n`;
const HOST_KEY = randomBytes(36).toString('base64');
const FINGERPRINT = randomBytes(32).toString('base64').replace(/=+$/, '');
const BACKUP_KEY = randomBytes(32).toString('base64');

interface FakeMode {
  ssh?: 'ok' | 'refused' | 'hostkey' | 'auth' | 'keyfile' | 'hang';
  scp?: 'ok' | 'refused' | 'corrupt' | 'diskfull' | 'hang';
  failRemove?: boolean;
  host?: string;
  /** A slow link: every file waits this long before it arrives. */
  delayMs?: number;
}

function setServer(mode: FakeMode = {}): void {
  writeFileSync(
    join(FAKE, 'fake-remote.json'),
    JSON.stringify({ remoteDir: SERVER, log: CALL_LOG, pidFile: PID_FILE, keyFile: KEY_FILE, knownHostsFile: HOSTS_FILE, fingerprint: FINGERPRINT, host: mode.host ?? HOST, user: USER, port: PORT, ssh: mode.ssh ?? 'ok', scp: mode.scp ?? 'ok', failRemove: mode.failRemove ?? false, delayMs: mode.delayMs ?? 0 }),
  );
}

interface Call {
  program?: 'ssh' | 'scp';
  args?: string[];
  cwd?: string;
  refused?: string;
}
const calls = (): Call[] => (existsSync(CALL_LOG) ? readFileSync(CALL_LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Call) : []);
const clearCalls = (): void => writeFileSync(CALL_LOG, '');
const remoteCommand = (call: Call): string => call.args!.at(-1)!;

const onServer = (key: string): string => join(SERVER, ...`${REMOTE_ROOT}/${key}`.slice(1).split('/'));
const onDisk = (key: string): string => join(LOCAL, ...key.split('/'));
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
/** Every file the stand-in server holds, as paths below the backup folder. */
function serverFiles(): string[] {
  const root = join(SERVER, 'srv', 'aceva-backups');
  const walk = (dir: string, prefix: string): string[] =>
    existsSync(dir) ? readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name), `${prefix}${name}/`) : [`${prefix}${name}`])) : [];
  return walk(root, '').sort();
}
const objectsOf = (run: BackupRun): string[] => [run.dbRef!, run.filesRef!, run.manifestRef!];

class SmallDump implements DumpSource {
  start(): PgDumpRun {
    const stream = new PassThrough();
    const done = new Promise<{ exitCode: 0; stderr: string; durationMs: number }>((resolveDone) => {
      setImmediate(() => {
        stream.end(randomBytes(20_000));
        resolveDone({ exitCode: 0, stderr: '', durationMs: 1 });
      });
    });
    return { stream, done };
  }
  async version(): Promise<string> {
    return '17.99';
  }
}

const timeouts: OffsiteTimeouts = { ...DEFAULT_OFFSITE_TIMEOUTS, commandTimeoutMs: 60_000, uploadBaseMs: 60_000 };
const OFFSITE_ENV: Record<string, string> = {
  BACKUP_ENABLED: 'true',
  BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
  BACKUP_OFFSITE_SSH_HOST: HOST,
  BACKUP_OFFSITE_SSH_PORT: String(PORT),
  BACKUP_OFFSITE_SSH_USER: USER,
  BACKUP_OFFSITE_SSH_PATH: REMOTE_ROOT,
  BACKUP_OFFSITE_SSH_KEY_FILE: KEY_FILE,
  BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: HOSTS_FILE,
  BACKUP_OFFSITE_SSH_BIN: join(FAKE, 'fake-ssh.cjs'),
  BACKUP_OFFSITE_SCP_BIN: join(FAKE, 'fake-scp.cjs'),
};
const savedEnv: Record<string, string | undefined> = {};

let t: TestApp;
let prisma: PrismaClient;
let env: Env;
let backups: BackupService;
let offsite: BackupOffsiteService;
let director: SignedIn;
let directorActor: Actor;
const logged: string[] = [];

async function actorOf(empId: string): Promise<Actor> {
  const person = await prisma.employee.findUniqueOrThrow({ where: { empId }, include: { role: true, level: true } });
  return { id: person.id, empId: person.empId, fullName: person.fullName, levelNumber: person.level.number, roleKey: person.role.key };
}
const runRow = (id: string): Promise<BackupRun> => prisma.backupRun.findUniqueOrThrow({ where: { id } });
async function manualBackup(service: BackupService = backups): Promise<BackupRun> {
  const outcome = await service.run('daily', 'manual', directorActor);
  expect(outcome.ok).toBe(true);
  return runRow(outcome.runId);
}
const records = (runId: string) => prisma.backupOffsiteCopy.findMany({ where: { runId }, orderBy: [{ copiedAt: 'asc' }, { id: 'asc' }] });
const auditRows = (action: string, runId: string) => prisma.auditLog.findMany({ where: { action, targetType: 'backup_run', targetId: runRef(runId) } });
const notices = (runId: string) => prisma.notification.findMany({ where: { dedupeKey: `backup.offsite_failed:${runRef(runId)}` }, include: { deliveries: true } });
/** The notice mails are queued by the notification core and sent by its delivery worker (off in tests: run it by hand). */
const sendQueuedMails = () => t.app.get(NotificationDeliveryService).drain();
const failureMails = () => t.mailer.sent.filter((m) => m.subject.includes(NOTICE_TITLE));
async function statusView(): Promise<BackupStatusView> {
  return backupStatusViewSchema.parse((await director.get(`${API}/backups/status`).expect(200)).body);
}

/** Services built by hand, for settings other than the application's own. */
function handMade(override: Partial<Env>, target = t.app.get<LocalBackupTarget>(BACKUP_TARGET_TOKEN)): { env: Env; offsite: BackupOffsiteService; backups: BackupService } {
  const useEnv = { ...env, ...override } as Env;
  const service = new BackupOffsiteService(t.app.get(PrismaService), t.app.get(AuditService), t.clock as Clock, useEnv, target, t.app.get(NotificationService), createProcessRunner(), timeouts);
  const made = new BackupService(t.app.get(PrismaService), t.app.get(OutboxService), t.app.get(AuditService), t.app.get(JobRunner), t.clock as Clock, useEnv, target, new SmallDump(), null, service);
  return { env: useEnv, offsite: service, backups: made };
}

beforeAll(async () => {
  for (const folder of [FAKE, SERVER, LOCAL, KEYS, join(SERVER, 'srv', 'aceva-backups')]) mkdirSync(folder, { recursive: true });
  for (const name of ['fake-remote.cjs', 'fake-ssh.cjs', 'fake-scp.cjs']) copyFileSync(resolve(__dirname, 'helpers', 'offsite-fake', name), join(FAKE, name));
  writeFileSync(KEY_FILE, KEY_CONTENT);
  writeFileSync(HOSTS_FILE, `[${HOST}]:${PORT} ssh-ed25519 ${HOST_KEY}\n`);
  setServer();
  clearCalls();
  for (const [name, value] of Object.entries(OFFSITE_ENV)) {
    savedEnv[name] = process.env[name];
    process.env[name] = value;
  }
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
  t = await createTestApp({
    overrides: [
      { provide: BACKUP_TARGET_TOKEN, useValue: new LocalBackupTarget({ rootDir: LOCAL, allowSystemDrive: true }) },
      { provide: DUMP_SOURCE, useValue: new SmallDump() },
      { provide: OFFSITE_TIMEOUTS, useValue: timeouts },
    ],
  });
  prisma = createTestPrisma();
  env = t.app.get<Env>(ENV);
  backups = t.app.get(BackupService);
  offsite = t.app.get(BackupOffsiteService);
  mkdirSync(join(t.storageRoot, 'documents'), { recursive: true });
  writeFileSync(join(t.storageRoot, 'documents', 'contract.pdf'), randomBytes(3000));
  director = await t.signIn(DIRECTOR);
  directorActor = await actorOf(DIRECTOR);
}, 180_000);

afterAll(async () => {
  vi.restoreAllMocks();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await t?.close();
  await prisma?.$disconnect();
  try {
    rmSync(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // leftovers in the temporary folder do no harm
  }
  await resetTestDatabase();
}, 180_000);

beforeEach(() => {
  setServer();
  clearCalls();
});

// ---------------------------------------------------------------------------------------------------------------- 1. success

describe('after a backup succeeds, its three files are sent to the second server and checked there', () => {
  let run: BackupRun;

  it('"Back up now": the local backup, then the same three files on the server with the same SHA-256, no temporary name left', async () => {
    const started = await director.post(`${API}/backups/run`).send({}).expect(202);
    const runId = backupRunAcceptedViewSchema.parse(started.body).runId;
    // the job runner's own 30-second tick must not take the job away while this test does it by hand
    await prisma.scheduledJob.updateMany({ where: { dedupeKey: `backup.manual:${runId}`, status: 'pending' }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
    const outcome = await backups.handleManualJob({ runId });
    expect(outcome).toMatchObject({ ok: true });
    run = await runRow(runId);
    expect(serverFiles()).toEqual(objectsOf(run).sort());
    for (const key of objectsOf(run)) expect(sha(onServer(key)), key).toBe(sha(onDisk(key)));
    expect(sha(onServer(run.dbRef!))).toBe(run.dbSha256);
    expect(sha(onServer(run.filesRef!))).toBe(run.filesSha256);
    expect(readFileSync(onServer(run.dbRef!)).subarray(0, 5).toString()).toBe('ACVBK'); // encrypted
  });

  it('every ssh and scp call is non-interactive with the pinned host key and the configured key; scp never sends to a final name', async () => {
    const copy = handMade({});
    const again = await manualBackup(copy.backups);
    const made = calls();
    expect(made.filter((c) => c.refused)).toEqual([]);
    expect(made.length).toBeGreaterThanOrEqual(13); // prepare, then look, send, check and rename for each of the three
    for (const call of made) {
      expect(call.args).toContain('BatchMode=yes');
      expect(call.args).toContain('StrictHostKeyChecking=yes');
      expect(call.args).toContain('IdentitiesOnly=yes');
      expect(call.args![call.args!.indexOf('-i') + 1]).toBe(KEY_FILE);
    }
    const sends = made.filter((c) => c.program === 'scp').map((c) => c.args!.at(-1)!);
    expect(sends.map((s) => s.split('/').at(-2))).toEqual(['db', 'files', 'manifest']);
    for (const send of sends) expect(send).toMatch(/\.partial-[0-9a-f]{12}$/);
    expect(serverFiles()).toEqual(expect.arrayContaining(objectsOf(again)));
  });

  it('the record, the audit row and the status say "copied and verified"; no notice', async () => {
    expect(await records(run.id)).toEqual([expect.objectContaining({ action: 'copy', verified: true, error: null, destination: destinationId(readOffsiteConfig(env)!, readFileSync(HOSTS_FILE, 'utf8')) })]);
    const audit = await auditRows('backup.offsite.copied', run.id);
    expect(audit).toEqual([expect.objectContaining({ actorId: null, outcome: 'success', details: { files: 3 } })]);
    expect(await notices(run.id)).toEqual([]);
    const newest = await prisma.backupRun.findFirstOrThrow({ where: { target: 'local', status: 'succeeded' }, orderBy: { startedAt: 'desc' } });
    const [record] = await records(newest.id);
    const view = await statusView();
    expect(view).toMatchObject({ configured: true, offsite: true, offsiteConfigured: true, offsiteError: null, offsiteCopiedAt: record.copiedAt.toISOString() });
    const text = JSON.stringify(view);
    for (const leak of [HOST, USER, REMOTE_ROOT, KEY_FILE, 'ed25519', record.destination]) expect(text.includes(leak), leak).toBe(false);
  });

  it('the manifest sent off-site holds no secret', () => {
    const text = readFileSync(onServer(run.manifestRef!), 'utf8');
    const database = new URL(env.DATABASE_URL);
    for (const secret of [BACKUP_KEY, Buffer.from(BACKUP_KEY, 'base64').toString('hex'), env.DATA_ENCRYPTION_KEY, env.DATABASE_URL, decodeURIComponent(database.password), KEY_BODY, KEY_FILE, HOST_KEY, USER, 'contract.pdf', DIRECTOR]) {
      if (secret) expect(text.includes(secret), secret.slice(0, 6)).toBe(false);
    }
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(['audit', 'counts', 'createdAt', 'database', 'day', 'encryption', 'files', 'format', 'keyId', 'keyLabel', 'kind', 'runRef', 'trigger']);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 2. failures

describe('a failure on the second server never touches the local backup, and is recorded, shown, audited and told once', () => {
  let run: BackupRun;

  it('a checksum mismatch: the temporary file is removed, nothing gets a final name, the local copy is whole', async () => {
    setServer({ scp: 'corrupt' });
    const before = serverFiles();
    t.mailer.clear();
    run = await manualBackup();
    expect(run.status).toBe('succeeded');
    for (const key of objectsOf(run)) expect(existsSync(onDisk(key))).toBe(true);
    expect(sha(onDisk(run.dbRef!))).toBe(run.dbSha256);
    expect(sha(onDisk(run.filesRef!))).toBe(run.filesSha256);
    expect(serverFiles()).toEqual(before);
    expect(await records(run.id)).toEqual([expect.objectContaining({ verified: false, error: OFFSITE_REASONS.checksum })]);
    expect(await auditRows('backup.offsite.failed', run.id)).toEqual([expect.objectContaining({ actorId: null, details: { problem: 'checksum', text: OFFSITE_REASONS.checksum } })]);
  });

  it('the CTO and the Director get one bell notice and one email each', async () => {
    // before the delivery worker runs: queued, once each, and nothing sent yet
    expect((await notices(run.id)).flatMap((n) => n.deliveries.map((d) => d.status))).toEqual(['pending', 'pending']);
    expect(failureMails()).toHaveLength(0);
    await sendQueuedMails();
    const rows = await notices(run.id);
    const people = await prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.recipientId) } }, select: { empId: true } });
    expect(people.map((p) => p.empId).sort()).toEqual([DIRECTOR, CTO]);
    for (const row of rows) {
      expect(row).toMatchObject({ type: 'security_alert', title: NOTICE_TITLE, link: '/settings?section=backups' });
      expect(row.body).toContain(OFFSITE_REASONS.checksum);
      expect(row.body).toContain('The copy on this server is safe');
      expect(row.essential).toBe(true);
      expect(row.deliveries.map((l) => l.status)).toEqual(['sent']);
    }
    expect(failureMails()).toHaveLength(2);
    expect(failureMails().map((m) => m.subject)).toEqual([`[Aceva] ${NOTICE_TITLE}`, `[Aceva] ${NOTICE_TITLE}`]);
  });

  it('the status says the copy failed and why', async () => {
    expect(await statusView()).toMatchObject({ offsite: false, offsiteConfigured: true, offsiteCopiedAt: null, offsiteError: OFFSITE_REASONS.checksum, ok: true });
  });

  it('retrying while it still fails adds a record but no second notice, no second email and no second audit row', async () => {
    setServer({ scp: 'corrupt' });
    expect(await offsite.retry()).toMatchObject({ copied: 0, failed: 1 });
    expect(await records(run.id)).toHaveLength(2);
    expect(await auditRows('backup.offsite.failed', run.id)).toHaveLength(1);
    expect(await notices(run.id)).toHaveLength(2);
    await sendQueuedMails();
    expect(failureMails()).toHaveLength(2);
  });

  it('a different reason is audited again, still with no second notice', async () => {
    setServer({ scp: 'diskfull' });
    expect(await offsite.retry()).toMatchObject({ failed: 1 });
    expect((await records(run.id)).at(-1)!.error).toBe(OFFSITE_REASONS.remote_write);
    expect(await auditRows('backup.offsite.failed', run.id)).toHaveLength(2);
    expect(serverFiles().filter((f) => f.includes('.partial-'))).toEqual([]); // the half-sent file was removed
    expect(await notices(run.id)).toHaveLength(2);
  });

  it('when the server works again the retry sends it: verified, and the status turns to off-site', async () => {
    expect(await offsite.retry()).toEqual({ copied: 1, failed: 0, removed: 0, removeFailed: 0 });
    for (const key of objectsOf(run)) expect(sha(onServer(key))).toBe(sha(onDisk(key)));
    expect((await records(run.id)).map((r) => r.verified)).toEqual([false, false, false, true]);
    expect(await statusView()).toMatchObject({ offsite: true, offsiteError: null });
    expect(await offsite.hasPendingWork()).toBe(false);
    clearCalls();
    expect(await offsite.retry()).toEqual({ copied: 0, failed: 0, removed: 0, removeFailed: 0 });
    expect(calls()).toEqual([]); // nothing to do: no connection at all
  });

  it('a connection failure: the retry stops after the first run (the others would fail the same way); each new run is told once', async () => {
    setServer({ ssh: 'refused' });
    const first = await manualBackup();
    const second = await manualBackup();
    for (const r of [first, second]) {
      expect((await records(r.id)).map((x) => x.error)).toEqual([OFFSITE_REASONS.connect]);
      expect(await notices(r.id)).toHaveLength(2);
    }
    clearCalls();
    expect(await offsite.retry()).toEqual({ copied: 0, failed: 1, removed: 0, removeFailed: 0 });
    expect(calls().filter((c) => c.program === 'ssh')).toHaveLength(1);
    expect(await records(second.id)).toHaveLength(2); // the newest is tried first
    expect(await records(first.id)).toHaveLength(1);
    expect(await notices(second.id)).toHaveLength(2);
    setServer();
    expect(await offsite.retry()).toMatchObject({ copied: 2, failed: 0 });
  });

  it('a transfer that hangs is killed after its time limit and recorded as a timeout', async () => {
    setServer({ scp: 'hang' });
    Object.assign(timeouts, { uploadBaseMs: 3_000, uploadMinBytesPerSecond: Number.MAX_SAFE_INTEGER, uploadMaxMs: 3_000 });
    try {
      const started = Date.now();
      const hung = await manualBackup();
      expect(Date.now() - started).toBeLessThan(30_000);
      expect((await records(hung.id)).map((r) => r.error)).toEqual([OFFSITE_REASONS.timeout]);
      const pid = Number(readFileSync(PID_FILE, 'utf8'));
      const alive = (): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
      expect(alive()).toBe(false);
      expect(hung.status).toBe('succeeded');
    } finally {
      Object.assign(timeouts, { ...DEFAULT_OFFSITE_TIMEOUTS, commandTimeoutMs: 60_000, uploadBaseMs: 60_000 });
    }
    setServer({ ssh: 'hang' });
    timeouts.commandTimeoutMs = 3_000;
    try {
      const hung = await manualBackup();
      expect((await records(hung.id)).map((r) => r.error)).toEqual([OFFSITE_REASONS.timeout]);
    } finally {
      timeouts.commandTimeoutMs = 60_000;
    }
    setServer();
    expect(await offsite.retry()).toMatchObject({ copied: 2 });
  }, 90_000);

  it('another file under the final name on the server is never replaced', async () => {
    setServer({ ssh: 'refused' });
    const blocked = await manualBackup();
    mkdirSync(join(SERVER, 'srv', 'aceva-backups', 'db'), { recursive: true });
    writeFileSync(onServer(blocked.dbRef!), 'a different file');
    setServer();
    expect(await offsite.copyRun(blocked.id)).toEqual({ status: 'failed', problem: 'exists_different' });
    expect(readFileSync(onServer(blocked.dbRef!), 'utf8')).toBe('a different file');
    expect(calls().filter((c) => c.program === 'scp')).toEqual([]);
    rmSync(onServer(blocked.dbRef!));
    expect(await offsite.copyRun(blocked.id)).toEqual({ status: 'verified' });
  });

  it('a damaged local copy is not sent at all', async () => {
    setServer({ ssh: 'refused' });
    const damaged = await manualBackup();
    const bytes = readFileSync(onDisk(damaged.filesRef!));
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(onDisk(damaged.filesRef!), bytes);
    setServer();
    clearCalls();
    expect(await offsite.copyRun(damaged.id)).toEqual({ status: 'failed', problem: 'local_damaged' });
    expect(calls()).toEqual([]);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(onDisk(damaged.filesRef!), bytes);
    const manifest = readFileSync(onDisk(damaged.manifestRef!), 'utf8');
    writeFileSync(onDisk(damaged.manifestRef!), manifest.replace('"format": 1,', '"format": 1,\n  "note": "something else",'));
    expect(await offsite.copyRun(damaged.id)).toEqual({ status: 'failed', problem: 'manifest_invalid' });
    expect(calls()).toEqual([]);
    writeFileSync(onDisk(damaged.manifestRef!), manifest);
    expect(await offsite.copyRun(damaged.id)).toEqual({ status: 'verified' });
  });
});

// ---------------------------------------------------------------------------------------------------------------- 3. no secrets

describe('nothing ssh prints, and no secret, is ever stored, audited, told or logged', () => {
  it('host key, login and key-file errors become fixed sentences', async () => {
    const run = await (async () => {
      setServer({ ssh: 'refused' });
      return manualBackup();
    })();
    const expected = [
      ['hostkey', OFFSITE_REASONS.host_key],
      ['auth', OFFSITE_REASONS.auth],
      ['keyfile', OFFSITE_REASONS.key_file],
    ] as const;
    for (const [mode, sentence] of expected) {
      setServer({ ssh: mode });
      expect(await offsite.copyRun(run.id)).toMatchObject({ status: 'failed' });
      expect((await records(run.id)).at(-1)!.error).toBe(sentence);
    }
    setServer();
    expect(await offsite.copyRun(run.id)).toEqual({ status: 'verified' });
  });

  it('none of the secrets appears in the records, the audit log, the notices, the mails, the events, the status or the server log', async () => {
    const database = new URL(env.DATABASE_URL);
    const secrets = [
      KEY_BODY,
      'BEGIN OPENSSH PRIVATE KEY',
      KEY_FILE,
      KEY_FILE.replace(/\\/g, '/'),
      JSON.stringify(KEY_FILE).slice(1, -1),
      'aceva_backup_ed25519',
      HOSTS_FILE,
      'aceva_backup_known_hosts',
      HOST_KEY,
      FINGERPRINT,
      'SHA256:',
      BACKUP_KEY,
      Buffer.from(BACKUP_KEY, 'base64').toString('hex'),
      env.DATA_ENCRYPTION_KEY,
      env.DATABASE_URL,
      decodeURIComponent(database.password),
    ].filter((s) => s.length >= 6);
    await sendQueuedMails(); // the queued notice mails are part of what must hold no secret
    const dumps: Record<string, string> = {
      records: JSON.stringify(await prisma.backupOffsiteCopy.findMany()),
      audit: JSON.stringify(await prisma.auditLog.findMany()),
      notices: JSON.stringify(await prisma.notification.findMany()),
      deliveries: JSON.stringify(await prisma.notificationDelivery.findMany()),
      events: JSON.stringify(await prisma.outboxEvent.findMany()),
      mails: JSON.stringify(t.mailer.sent),
      status: JSON.stringify(await statusView()),
      serverLog: logged.join('\n'),
    };
    expect(dumps.serverLog).toContain('Off-site copy of backup');
    for (const [where, text] of Object.entries(dumps)) {
      for (const secret of secrets) expect(text.includes(secret), `${where}: ${secret.slice(0, 12)}`).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- 4. retention

describe('retention removes from the second server exactly the files of the runs it removed here', () => {
  /** A backup made on an old day (through the service, never with a session), so retention can later remove it. */
  async function oldBackup(day: string, service: BackupService = backups): Promise<BackupRun> {
    t.clock.set(pkInstant(day, 600));
    try {
      return await manualBackup(service);
    } finally {
      t.clock.reset();
    }
  }

  it('prunes a daily copy remotely by its own names only, keeps the monthly one and every other file', async () => {
    const monthly = await oldBackup('2026-03-03'); // the first good one of March: kept as the monthly copy
    const daily = await oldBackup('2026-03-05');
    const neverSent = await oldBackup('2026-03-07', handMade({ BACKUP_OFFSITE_SSH_HOST: undefined, BACKUP_OFFSITE_SSH_USER: undefined, BACKUP_OFFSITE_SSH_PATH: undefined, BACKUP_OFFSITE_SSH_KEY_FILE: undefined, BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: undefined }).backups);
    expect(monthly.isMonthly).toBe(true);
    expect(daily.isMonthly).toBe(false);
    expect(serverFiles()).toEqual(expect.arrayContaining([...objectsOf(monthly), ...objectsOf(daily)]));
    expect(await records(neverSent.id)).toEqual([]);
    // files that are not this backup's: they must stay
    const foreign = ['db/other-tool.bak', `${daily.dbRef}.keep`, 'notes.txt'];
    for (const key of foreign) writeFileSync(onServer(key), 'not ours');

    clearCalls();
    const newest = await manualBackup(); // today: retention removes what is older than 30 days and not monthly

    for (const r of [daily, neverSent]) expect((await runRow(r.id)).prunedAt, r.id).not.toBeNull();
    expect((await runRow(monthly.id)).prunedAt).toBeNull();
    for (const key of objectsOf(daily)) {
      expect(existsSync(onDisk(key)), key).toBe(false);
      expect(existsSync(onServer(key)), key).toBe(false);
    }
    expect(serverFiles()).toEqual(expect.arrayContaining([...objectsOf(monthly), ...objectsOf(newest), ...foreign]));
    const removals = calls().filter((c) => c.program === 'ssh' && remoteCommand(c).startsWith('rm -f'));
    expect(removals.map(remoteCommand)).toEqual([`rm -f -- '${REMOTE_ROOT}/${daily.manifestRef}' '${REMOTE_ROOT}/${daily.filesRef}' '${REMOTE_ROOT}/${daily.dbRef}'`]);
    expect((await records(daily.id)).map((r) => [r.action, r.verified])).toEqual([['copy', true], ['remove', true]]);
    expect(await auditRows('backup.offsite.removed', daily.id)).toHaveLength(1);
    expect(await records(neverSent.id)).toEqual([]); // nothing was ever sent: nothing is asked of the server
  });

  it('a removal that fails is not fatal: the local backup is fine, it is recorded, audited once, and tried again until it works', async () => {
    await oldBackup('2026-04-02'); // April's monthly copy
    const old = await oldBackup('2026-04-10');
    const second = await oldBackup('2026-04-12');
    setServer({ failRemove: true });
    clearCalls();
    const newest = await manualBackup();
    expect(newest.status).toBe('succeeded');
    for (const r of [old, second]) {
      expect((await runRow(r.id)).prunedAt).not.toBeNull();
      expect((await records(r.id)).at(-1)).toMatchObject({ action: 'remove', verified: false, error: OFFSITE_REASONS.remote_command });
    }
    expect(serverFiles()).toEqual(expect.arrayContaining(objectsOf(old)));
    expect(await offsite.retry()).toMatchObject({ removed: 0, removeFailed: 2 });
    expect(await auditRows('backup.offsite.remove_failed', old.id)).toHaveLength(1);
    expect(await notices(old.id)).toEqual([]); // a removal is retried quietly
    setServer();
    expect(await offsite.hasPendingWork()).toBe(true);
    expect(await offsite.retry()).toMatchObject({ removed: 2, removeFailed: 0 });
    for (const key of [...objectsOf(old), ...objectsOf(second)]) expect(existsSync(onServer(key)), key).toBe(false);
    expect(await offsite.hasPendingWork()).toBe(false);
  });

  /** What a person with write access to the database alone can do: mark a run as removed, without touching one file. */
  const markPrunedInDatabase = (runId: string) => prisma.$executeRaw`UPDATE backup_runs SET pruned_at = now() WHERE id = ${runId}::uuid`;
  const removalCalls = () => calls().filter((c) => c.program === 'ssh' && remoteCommand(c).startsWith('rm -f'));

  it('security review M3: "removed" in the database alone deletes nothing off-site; only when every local file is really gone', async () => {
    await oldBackup('2026-05-02'); // May's monthly copy
    const run = await oldBackup('2026-05-04');
    expect(serverFiles()).toEqual(expect.arrayContaining(objectsOf(run)));
    await markPrunedInDatabase(run.id);
    const keptWhileAnyFileIsThere = async () => {
      clearCalls();
      expect(await offsite.retry()).toEqual({ copied: 0, failed: 0, removed: 0, removeFailed: 0 });
      expect(await offsite.removePruned()).toEqual({ removed: 0, failed: 0, unreachable: false });
      expect(removalCalls()).toEqual([]);
      expect(serverFiles()).toEqual(expect.arrayContaining(objectsOf(run)));
      expect((await records(run.id)).map((r) => r.action)).toEqual(['copy']); // nothing is recorded
      expect(await auditRows('backup.offsite.removed', run.id)).toEqual([]);
      expect(await auditRows('backup.offsite.remove_failed', run.id)).toEqual([]);
    };
    await keptWhileAnyFileIsThere();
    expect(logged.join('\n')).toContain(`Backup ${runRef(run.id)} is marked as removed here, but a local file of it is still there`);
    unlinkSync(onDisk(run.dbRef!)); // two of the three files are still there
    await keptWhileAnyFileIsThere();
    unlinkSync(onDisk(run.filesRef!));
    await keptWhileAnyFileIsThere();

    // such a run does not stand in the way of a later one, even with room for only one removal in the pass
    const gone = await oldBackup('2026-05-06');
    await markPrunedInDatabase(gone.id);
    for (const key of objectsOf(gone)) unlinkSync(onDisk(key));
    expect(await offsite.removePruned(1)).toEqual({ removed: 1, failed: 0, unreachable: false });
    for (const key of objectsOf(gone)) expect(existsSync(onServer(key)), key).toBe(false);
    expect(serverFiles()).toEqual(expect.arrayContaining(objectsOf(run)));

    unlinkSync(onDisk(run.manifestRef!)); // now the local copy is really gone
    expect(await offsite.retry()).toMatchObject({ removed: 1, removeFailed: 0 });
    for (const key of objectsOf(run)) expect(existsSync(onServer(key)), key).toBe(false);
    expect((await records(run.id)).map((r) => [r.action, r.verified])).toEqual([['copy', true], ['remove', true]]);
    expect(await offsite.hasPendingWork()).toBe(false);
  });

  it('security review L5: the half-sent files of a copy that never got verified are removed with it', async () => {
    await oldBackup('2026-06-01'); // June's monthly copy
    setServer({ ssh: 'refused' });
    const never = await oldBackup('2026-06-03');
    setServer();
    const halfSent = objectsOf(never).map((key) => `${key}.partial-${partialToken(`${REMOTE_ROOT}/${key}`)}`);
    for (const key of halfSent) {
      mkdirSync(join(onServer(key), '..'), { recursive: true });
      writeFileSync(onServer(key), 'half sent');
    }
    for (const key of objectsOf(never)) unlinkSync(onDisk(key));
    await markPrunedInDatabase(never.id);
    expect(await offsite.removePruned()).toEqual({ removed: 1, failed: 0, unreachable: false });
    for (const key of halfSent) expect(existsSync(onServer(key)), key).toBe(false);
  });

  it('security review L5: after a transfer that ran out of time, old copies are still removed (in the retry too)', async () => {
    await oldBackup('2026-07-01'); // July's monthly copy
    const old = await oldBackup('2026-07-03');
    const short = (): void => void Object.assign(timeouts, { uploadBaseMs: 3_000, uploadMinBytesPerSecond: Number.MAX_SAFE_INTEGER, uploadMaxMs: 3_000 });
    const usual = (): void => void Object.assign(timeouts, { ...DEFAULT_OFFSITE_TIMEOUTS, commandTimeoutMs: 60_000, uploadBaseMs: 60_000 });
    try {
      // after a backup: retention removes the old local copy, the new copy times out, and the old one still goes
      setServer({ scp: 'hang' });
      short();
      const hung = await manualBackup();
      expect((await records(hung.id)).map((r) => r.error)).toEqual([OFFSITE_REASONS.timeout]);
      expect((await runRow(old.id)).prunedAt).not.toBeNull();
      for (const key of objectsOf(old)) expect(existsSync(onServer(key)), key).toBe(false);
      expect((await records(old.id)).map((r) => [r.action, r.verified])).toEqual([['copy', true], ['remove', true]]);

      // in the hourly retry: a removal that waits is done although the copy tried first times out
      usual();
      setServer();
      const waiting = await oldBackup('2026-07-05');
      await markPrunedInDatabase(waiting.id);
      for (const key of objectsOf(waiting)) if (existsSync(onDisk(key))) unlinkSync(onDisk(key));
      await prisma.backupOffsiteCopy.findFirstOrThrow({ where: { runId: waiting.id, action: 'copy', verified: true } });
      setServer({ scp: 'hang' });
      short();
      expect(await offsite.retry()).toEqual({ copied: 0, failed: 1, removed: 1, removeFailed: 0 });
      for (const key of objectsOf(waiting)) expect(existsSync(onServer(key)), key).toBe(false);
    } finally {
      usual();
      setServer();
    }
    expect(await offsite.retry()).toMatchObject({ failed: 0 });
    expect(await offsite.hasPendingWork()).toBe(false);
  }, 90_000);

  it('the database keeps the history: no change, no removal, no copy of a run that did not succeed, no removal of a copy still kept', async () => {
    const [any] = await prisma.backupOffsiteCopy.findMany({ take: 1 });
    await expect(prisma.backupOffsiteCopy.update({ where: { id: any.id }, data: { verified: !any.verified } })).rejects.toThrow(/insert-only/);
    await expect(prisma.backupOffsiteCopy.delete({ where: { id: any.id } })).rejects.toThrow(/insert-only/);
    const kept = await prisma.backupRun.findFirstOrThrow({ where: { target: 'local', status: 'succeeded', prunedAt: null } });
    await expect(prisma.backupOffsiteCopy.create({ data: { runId: kept.id, action: 'remove', verified: true, destination: 'a'.repeat(16) } })).rejects.toThrow(/offsite_run_not_pruned/);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 5. honest status

describe('the status is honest about the off-site copy', () => {
  it('not set up: offsite false, offsiteConfigured false', async () => {
    const off = handMade({ BACKUP_OFFSITE_SSH_HOST: undefined, BACKUP_OFFSITE_SSH_USER: undefined, BACKUP_OFFSITE_SSH_PATH: undefined, BACKUP_OFFSITE_SSH_KEY_FILE: undefined, BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: undefined });
    expect(await off.backups.status()).toMatchObject({ offsite: false, offsiteConfigured: false, offsiteCopiedAt: null, offsiteError: null });
    expect(off.offsite.isConfigured()).toBe(false);
    expect(await off.offsite.hasPendingWork()).toBe(false);
    expect(await off.offsite.retry()).toBeNull();
  });

  it('another second server: nothing is off-site there yet; the retry finds the same files there and checks them without sending', async () => {
    const other = handMade({ BACKUP_OFFSITE_SSH_HOST: 'new-vps.vps.test' });
    expect(await other.backups.status()).toMatchObject({ offsite: false, offsiteConfigured: true, offsiteCopiedAt: null, offsiteError: null });
    const newest = await prisma.backupRun.findFirstOrThrow({ where: { target: 'local', status: 'succeeded', prunedAt: null }, orderBy: { startedAt: 'desc' } });
    setServer({ host: 'new-vps.vps.test' });
    clearCalls();
    expect(await other.offsite.copyRun(newest.id)).toEqual({ status: 'verified' });
    expect(calls().filter((c) => c.program === 'scp')).toEqual([]);
    expect(await other.backups.status()).toMatchObject({ offsite: true });
    expect((await records(newest.id)).filter((r) => r.verified)).toHaveLength(2); // one per server
  });

  it('security review L4: a newly pinned host key makes the newest copy "not off-site yet" until it is checked again on that server', async () => {
    const pinned = readFileSync(HOSTS_FILE, 'utf8');
    const newest = await prisma.backupRun.findFirstOrThrow({ where: { target: 'local', status: 'succeeded', prunedAt: null }, orderBy: { startedAt: 'desc' } });
    expect(await offsite.state(newest.id)).toMatchObject({ verifiedAt: expect.any(Date) });
    try {
      // the server was reinstalled: its new key is pinned, and the copy that was "verified" there is gone
      writeFileSync(HOSTS_FILE, `[${HOST}]:${PORT} ssh-ed25519 ${randomBytes(36).toString('base64')}\n`);
      for (const key of objectsOf(newest)) rmSync(onServer(key));
      expect(await offsite.state(newest.id)).toEqual({ configured: true, verifiedAt: null, error: null });
      expect(await offsite.hasPendingWork()).toBe(true);
      clearCalls();
      expect(await offsite.copyRun(newest.id)).toEqual({ status: 'verified' });
      expect(calls().filter((c) => c.program === 'scp')).toHaveLength(3); // sent again, not taken on trust
      for (const key of objectsOf(newest)) expect(sha(onServer(key))).toBe(sha(onDisk(key)));
      expect(await offsite.state(newest.id)).toMatchObject({ verifiedAt: expect.any(Date) });
    } finally {
      writeFileSync(HOSTS_FILE, pinned);
    }
  });

  it('backups switched off: not off-site, and nothing is sent', async () => {
    const stopped = handMade({ BACKUP_ENABLED: false });
    expect(await stopped.backups.status()).toMatchObject({ configured: false, offsite: false, offsiteConfigured: true, offsiteCopiedAt: null, offsiteError: null });
    expect(await stopped.offsite.retry()).toBeNull();
  });

  it('a newer successful backup without a checked copy is "not off-site yet", even though older ones are there', async () => {
    const quiet = handMade({ BACKUP_OFFSITE_SSH_HOST: undefined, BACKUP_OFFSITE_SSH_USER: undefined, BACKUP_OFFSITE_SSH_PATH: undefined, BACKUP_OFFSITE_SSH_KEY_FILE: undefined, BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: undefined });
    await manualBackup(quiet.backups); // made without the off-site step
    expect(await statusView()).toMatchObject({ offsite: false, offsiteConfigured: true, offsiteCopiedAt: null, offsiteError: null });
    expect(await offsite.hasPendingWork()).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 6. the hourly job

describe('the hourly job backup.offsite_retry, on the one JobRunner', () => {
  const jobsOf = () => prisma.scheduledJob.findMany({ where: { type: 'backup.offsite_retry' } });

  it('is created once an hour while something waits and the timers could be armed, and sends what is waiting', async () => {
    const backupJobs = t.app.get(BackupJobs);
    const runner = t.app.get(JobRunner);
    expect(await offsite.hasPendingWork()).toBe(true);
    await backupJobs.ensureScheduled();
    await backupJobs.ensureScheduled();
    const made = await jobsOf();
    expect(made).toHaveLength(1);
    expect(made[0].dedupeKey).toMatch(/^backup\.offsite_retry:\d{4}-\d{2}-\d{2}T\d{2}$/);
    expect(backupJobs.armed).toBe(false); // background work is off in the tests: no timer runs
    // run only the retry job now: park every other waiting job
    await prisma.scheduledJob.updateMany({ where: { type: { not: 'backup.offsite_retry' }, status: 'pending' }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
    await runner.tick();
    // (if the runner's own tick took it first, wait for that one to finish)
    for (let i = 0; i < 300 && (await jobsOf())[0].status !== 'succeeded'; i++) await new Promise((r) => setTimeout(r, 200));
    expect((await jobsOf())[0].status).toBe('succeeded');
    expect(await offsite.hasPendingWork()).toBe(false);
    expect(await statusView()).toMatchObject({ offsite: true });
    await prisma.scheduledJob.deleteMany({ where: { type: 'backup.offsite_retry' } });
    await backupJobs.ensureScheduled(); // nothing waits: no job
    expect(await jobsOf()).toEqual([]);
  });

  it('is not created when the off-site copy is not set up', async () => {
    const quiet = handMade({ BACKUP_OFFSITE_SSH_HOST: undefined, BACKUP_OFFSITE_SSH_USER: undefined, BACKUP_OFFSITE_SSH_PATH: undefined, BACKUP_OFFSITE_SSH_KEY_FILE: undefined, BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: undefined });
    await manualBackup(quiet.backups);
    const scheduled: string[] = [];
    const fake = { register: () => undefined, scheduleOnce: async (type: string) => (scheduled.push(type), true) } as unknown as JobRunner;
    await new BackupJobs(fake, t.clock as Clock, quiet.env, quiet.backups, { hasCopy: async () => false } as never, quiet.offsite).ensureScheduled();
    expect(scheduled).not.toContain('backup.offsite_retry');
  });
});

describe('a long transfer never holds up the one job runner', () => {
  it('with background work on, the backup (and the retry job) return at once; the copy arrives and is checked in the background', async () => {
    const live = handMade({ OUTBOX_DISPATCH_INTERVAL_MS: 5000 });
    setServer({ delayMs: 1500 });
    const run = await manualBackup(live.backups); // returns without waiting for three slow files
    expect((await records(run.id)).filter((r) => r.verified)).toEqual([]);
    await live.offsite.idle();
    expect(await records(run.id)).toEqual([expect.objectContaining({ action: 'copy', verified: true })]);
    for (const key of objectsOf(run)) expect(sha(onServer(key))).toBe(sha(onDisk(key)));

    setServer({ ssh: 'refused' });
    const waiting = await manualBackup(handMade({ BACKUP_OFFSITE_SSH_HOST: undefined, BACKUP_OFFSITE_SSH_USER: undefined, BACKUP_OFFSITE_SSH_PATH: undefined, BACKUP_OFFSITE_SSH_KEY_FILE: undefined, BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE: undefined }).backups);
    setServer({ delayMs: 1500 });
    const started = Date.now();
    await live.offsite.startRetry();
    await live.offsite.startRetry(); // a second ask while one waits or runs adds nothing
    expect(Date.now() - started).toBeLessThan(1500);
    await live.offsite.idle();
    expect(await records(waiting.id)).toEqual([expect.objectContaining({ verified: true })]);
  }, 60_000);

  it('one off-site step at a time: two backups in a row are sent one after the other', async () => {
    const live = handMade({ OUTBOX_DISPATCH_INTERVAL_MS: 5000 });
    setServer({ delayMs: 300 });
    const first = await manualBackup(live.backups);
    const second = await manualBackup(live.backups);
    await live.offsite.idle();
    for (const r of [first, second]) expect((await records(r.id)).filter((x) => x.verified)).toHaveLength(1);
    // the scp calls of the first copy all come before those of the second
    const sent = calls().filter((c) => c.program === 'scp').map((c) => c.args!.at(-1)!);
    const lastOfFirst = sent.map((s) => s.includes(runRef(first.id))).lastIndexOf(true);
    const firstOfSecond = sent.findIndex((s) => s.includes(runRef(second.id)));
    expect(lastOfFirst).toBeLessThan(firstOfSecond);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------------------------- 7. the check command

describe('scripts/backup-offsite-check.ts', () => {
  const run = async (values: Record<string, string | undefined> = {}) => {
    const lines: string[] = [];
    const code = await runOffsiteCheck({ out: (line) => lines.push(line), env: { ...OFFSITE_ENV, ...values } }, { tempDir: BASE });
    return { code, text: lines.join('\n') };
  };

  it('all good: sends a small test file, checks it, removes only that file; exit 0', async () => {
    const before = serverFiles();
    const { code, text } = await run();
    expect(code).toBe(0);
    for (const step of ['OK      1.', 'OK      3.', 'OK      4.', 'OK      5.', 'OK      6.']) expect(text).toContain(step);
    expect(serverFiles()).toEqual(before);
    const removals = calls().filter((c) => c.program === 'ssh' && remoteCommand(c).startsWith('rm -f'));
    expect(removals.map(remoteCommand)).toEqual([expect.stringMatching(/^rm -f -- '\/srv\/aceva-backups\/aceva-offsite-check-[0-9a-f]{12}\.tmp'$/)]);
    expect(offsiteSettingsFrom(OFFSITE_ENV).BACKUP_OFFSITE_SSH_PORT).toBe(PORT);
  });

  it('a failure: exit 1 with what to check, and never the key, a path of it or a fingerprint', async () => {
    for (const mode of ['hostkey', 'keyfile', 'refused'] as const) {
      setServer({ ssh: mode });
      const { code, text } = await run();
      expect(code).toBe(1);
      expect(text).toMatch(/FAILED {2}3\./);
      expect(text).toContain('What to check:');
      for (const secret of [KEY_BODY, KEY_FILE, 'aceva_backup_ed25519', 'aceva_backup_known_hosts', FINGERPRINT, HOST_KEY]) expect(text.includes(secret), `${mode}: ${secret.slice(0, 10)}`).toBe(false);
    }
    setServer({ scp: 'corrupt' });
    expect((await run()).text).toContain(OFFSITE_REASONS.checksum);
    expect(serverFiles().filter((f) => f.startsWith('aceva-offsite-check'))).toEqual([]);
  });

  it('not set up or partly set up: exit 2 and which lines to fill', async () => {
    const empty = await run(Object.fromEntries(Object.keys(OFFSITE_ENV).filter((k) => k.startsWith('BACKUP_OFFSITE')).map((k) => [k, undefined])));
    expect(empty.code).toBe(2);
    expect(empty.text).toContain('BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE');
    const partly = await run({ BACKUP_OFFSITE_SSH_USER: '' });
    expect(partly.code).toBe(2);
    expect(partly.text).toContain('Missing: BACKUP_OFFSITE_SSH_USER');
    const injected = await run({ BACKUP_OFFSITE_SSH_HOST: '-oProxyCommand=calc' });
    expect(injected.code).toBe(2);
    expect(calls()).toEqual([]);
  });

  it('the random run id never appears: only its short reference', async () => {
    const id = randomUUID();
    expect(runRef(id)).toHaveLength(8);
    const rows = await prisma.backupOffsiteCopy.findMany({ select: { runId: true } });
    const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { action: { startsWith: 'backup.offsite.' } } }));
    for (const row of rows) expect(audit.includes(row.runId)).toBe(false);
  });
});
