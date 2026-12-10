import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { backupRestoreTestViewSchema, backupRunAcceptedViewSchema, backupStatusViewSchema, backupVerifyAcceptedViewSchema } from '@aceva/contracts';
import type { Actor } from '../src/access/access.types';
import { AuditService } from '../src/access/audit.service';
import { Clock } from '../src/common/clock';
import { pkInstant } from '../src/common/pakistan-time';
import { ENV } from '../src/config/config.module';
import type { Env } from '../src/config/env';
import { OutboxService } from '../src/events/outbox.service';
import type { BackupRun, PrismaClient } from '../src/generated/prisma/client';
import { JobRunner } from '../src/jobs/job-runner.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { unpackFiles } from '../src/backup/backup-archive';
import { BackupController } from '../src/backup/backup.controller';
import { decryptChunks, encryptChunks, keyIdOf } from '../src/backup/backup-crypto';
import { BackupJobs } from '../src/backup/backup-jobs.service';
import { BackupService, ownObjectsOf } from '../src/backup/backup.service';
import { AUDIT_ANCHOR_PROVIDER, BACKUP_TARGET_TOKEN, DUMP_SOURCE, RESTORE_LISTER, type AuditAnchorProvider, type DumpSource, type RestoreLister } from '../src/backup/backup.tokens';
import { BackupTargetError, type BackupObjectInfo, type BackupTarget } from '../src/backup/backup-target';
import { PgToolError, parseDatabaseUrl, type PgDumpRun } from '../src/backup/pg-dump.runner';
import { PgToolsRunner, findPgTool } from '../src/backup/pg-tools.service';
import { RestoreTesterService } from '../src/backup/restore-tester.service';
import { backupJobsArmed } from '../src/backup/rules/backup-config';
import { compareManifestToRun, parseManifest } from '../src/backup/rules/backup-manifest';
import { backupObjectKey, manualJobKey } from '../src/backup/rules/backup-rules';
import { CORE_TABLES } from '../src/backup/rules/restore-core-tables';
import { NOT_RECORDED } from '../src/activity/activity.decorators';
import { SESSION_ACTIVITY } from '../src/access/decorators';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12, part B: encrypted backups, the retention, the restore tests and the Backups routes (design 5.2, 6.5, 7, 9.2; RECONCILIATION
 * A.1, A.9, B2, B12 to B14).
 *
 * What is real: the application (all modules), the database (aceva_test), the sessions and the permission rules, the encryption, the
 * files archive, the manifest, the local target (a folder under the temporary folder, which is on drive D: when TMP is set as the brief
 * says; the test refuses drive C:) and, in the last block, the real `pg_dump` and `pg_restore` of this computer.
 * What is injected: the dump (a small random stream, so no PostgreSQL program is needed) and `pg_restore --list` (a canned listing that
 * reads the whole stream, so a changed chunk is still found). Pruning is tested on an in-memory target because the drive of the
 * worktree cannot delete files (a Windows permission): the target records every delete, so "only its own objects" is exact.
 *
 * Order matters: the HTTP checks run at real time first; the checks that move the clock into the PAST use the service directly (never a
 * session); the idle rule is last (it moves the clock forward and ends sessions).
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';
const API = '/api/v1';
/** The PostgreSQL 17 programs of this computer (the real-dump block is skipped, with a message, when they are not there). */
const PG_BIN = 'D:/PostgreSQL/17/bin';

const KEY = randomBytes(32);
const KEY_B64 = KEY.toString('base64');
const KEY_HEX = KEY.toString('hex');
const KEY_LABEL = 't1';
const NOTE = 'Restored the copy on the test server and opened the main screens';

let t: TestApp;
let prisma: PrismaClient;
let env: Env;
let backups: BackupService;
let tester: RestoreTesterService;
let localTarget: BackupTarget;
let outbox: OutboxService;
let audit: AuditService;
let jobs: JobRunner;
let appPrisma: PrismaService;
let ROOT = '';
let STORAGE = '';
const savedEnv: Record<string, string | undefined> = {};

// ---------------------------------------------------------------------------------------------------------------- the fakes

/** Collects a stream of bytes. */
async function collect(source: AsyncIterable<Uint8Array | string>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const piece of source) parts.push(typeof piece === 'string' ? Buffer.from(piece) : Buffer.from(piece));
  return Buffer.concat(parts);
}

/** A stand-in for pg_dump: a stream of random bytes, with the outcome the test asks for. Like the real runner it fails when its reader gives up. */
class FakeDump implements DumpSource {
  payload: Buffer = randomBytes(200_000);
  mode: 'ok' | 'fail' = 'ok';
  delayMs = 0;
  error: Error | null = null;
  versionText: string | null = '17.99';
  readonly urls: string[] = [];

  start(databaseUrl: string): PgDumpRun {
    this.urls.push(databaseUrl);
    const stream = new PassThrough();
    stream.on('error', () => undefined);
    let finished = false;
    let resolveDone!: (value: { exitCode: 0; stderr: string; durationMs: number }) => void;
    let rejectDone!: (error: Error) => void;
    const done = new Promise<{ exitCode: 0; stderr: string; durationMs: number }>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    done.catch(() => undefined);
    stream.once('close', () => {
      if (!finished) {
        finished = true;
        rejectDone(new PgToolError('aborted', 'The backup stopped reading the dump, so pg_dump was stopped'));
      }
    });
    const { mode, payload } = this;
    const error = this.error;
    setTimeout(() => {
      if (finished) return;
      if (mode === 'fail') {
        finished = true;
        const failure = error ?? new PgToolError('failed', 'pg_dump failed with exit code 1');
        stream.write(payload.subarray(0, 1000));
        stream.destroy(failure);
        rejectDone(failure);
      } else {
        finished = true;
        stream.end(payload);
        resolveDone({ exitCode: 0, stderr: '', durationMs: 1 });
      }
    }, this.delayMs);
    return { stream, done };
  }

  async version(): Promise<string | null> {
    return this.versionText;
  }
}

function tocText(tables: readonly string[]): string {
  const lines = [';', '; Archive created at 2026-11-25 10:00:00', ';     dbname: aceva_test', `;     TOC Entries: ${tables.length * 2 + 2}`, ';     Format: CUSTOM', ';', '; Selected TOC Entries:', ';'];
  lines.push('5; 2615 3080486 SCHEMA - public aceva_app', '1022; 1247 3081113 TYPE public activity_action aceva_app');
  tables.forEach((name, i) => lines.push(`${200 + i}; 1259 31${i} TABLE public ${name} aceva_app`));
  tables.forEach((name, i) => lines.push(`${5000 + i}; 0 31${i} TABLE DATA public ${name} aceva_app`));
  return lines.join('\n');
}

/** A stand-in for `pg_restore --list`: reads the WHOLE decrypted dump (so a changed chunk is found), then answers with a listing. */
class FakeLister implements RestoreLister {
  tables: string[] = [...CORE_TABLES, 'tasks'];
  failWith: Error | null = null;
  bytesRead = 0;
  calls = 0;

  async list(plain: AsyncIterable<Uint8Array>): Promise<string> {
    this.calls += 1;
    this.bytesRead = 0;
    for await (const piece of plain) this.bytesRead += piece.length;
    if (this.failWith) throw this.failWith;
    return tocText(this.tables);
  }
}

/** A target in memory that records every delete (the drive of the worktree cannot delete files, so pruning is proved here). */
class MemoryTarget implements BackupTarget {
  readonly objects = new Map<string, Buffer>();
  readonly deleted: string[] = [];
  failPut: ((key: string) => boolean) | null = null;
  failDelete: ((key: string) => boolean) | null = null;

  constructor(
    readonly name: string,
    private readonly offsite = false,
  ) {}

  describe() {
    return { name: this.name, location: `memory/${this.name}`, offsite: this.offsite };
  }

  async put(key: string, source: Readable | AsyncIterable<Uint8Array>): Promise<{ bytes: number; sha256: string }> {
    if (this.failPut?.(key)) throw new BackupTargetError('write_failed', `Could not store the backup object ${key}: ENOSPC`);
    const bytes = await collect(source);
    if (this.objects.has(key)) throw new BackupTargetError('exists', `A backup object with the key ${key} already exists and is never replaced`);
    this.objects.set(key, bytes);
    return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  async get(key: string): Promise<Readable> {
    const bytes = this.objects.get(key);
    if (!bytes) throw new BackupTargetError('not_found', `There is no backup object with the key ${key}`);
    return Readable.from([bytes], { objectMode: false });
  }

  async head(key: string) {
    const bytes = this.objects.get(key);
    return bytes ? { bytes: bytes.length, modifiedAt: new Date() } : null;
  }

  async list(prefix: string): Promise<BackupObjectInfo[]> {
    return [...this.objects].filter(([key]) => key.startsWith(prefix)).map(([key, bytes]) => ({ key, bytes: bytes.length, modifiedAt: new Date() }));
  }

  async delete(key: string): Promise<void> {
    if (this.failDelete?.(key)) throw new BackupTargetError('write_failed', `Could not remove the backup object ${key}: EPERM`);
    this.deleted.push(key);
    this.objects.delete(key);
  }
}

const fakeDump = new FakeDump();
const fakeLister = new FakeLister();

// ---------------------------------------------------------------------------------------------------------------- helpers

const pathOf = (key: string): string => join(ROOT, ...key.split('/'));
const sha256File = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const decryptFile = (path: string): Promise<Buffer> => collect(decryptChunks(createReadStream(path), KEY));

async function actorOf(empId: string): Promise<Actor> {
  const person = await prisma.employee.findUniqueOrThrow({ where: { empId }, include: { role: true, level: true } });
  return { id: person.id, empId: person.empId, fullName: person.fullName, levelNumber: person.level.number, roleKey: person.role.key };
}

const client = { ip: '10.9.8.7', userAgent: 'm12-backup-test' };

function makeService(
  options: { env?: Partial<Env>; target?: BackupTarget | null; dump?: DumpSource; anchor?: AuditAnchorProvider | null; prisma?: PrismaService; outbox?: OutboxService } = {},
): BackupService {
  const useEnv = { ...env, ...options.env } as Env;
  return new BackupService(
    options.prisma ?? appPrisma,
    options.outbox ?? outbox,
    audit,
    jobs,
    t.clock as Clock,
    useEnv,
    options.target === undefined ? localTarget : options.target,
    options.dump ?? fakeDump,
    options.anchor,
  );
}

function makeTester(options: { env?: Partial<Env>; target?: BackupTarget | null; lister?: RestoreLister } = {}): RestoreTesterService {
  const useEnv = { ...env, ...options.env } as Env;
  return new RestoreTesterService(appPrisma, outbox, audit, jobs, t.clock as Clock, useEnv, options.target === undefined ? localTarget : options.target, options.lister ?? fakeLister);
}

/** Waits until a run has left "running" (the job runner may have picked up a manual job by itself). */
async function waitForRun(id: string, ms = 30_000): Promise<BackupRun> {
  const until = Date.now() + ms;
  for (;;) {
    const row = await prisma.backupRun.findUniqueOrThrow({ where: { id } });
    if (row.status !== 'running') return row;
    if (Date.now() > until) throw new Error('The run did not finish');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * The route made a job `backup.manual:<id>` that is due now. The job runner would pick it up within 30 seconds; the tests call the
 * handler themselves, so the job is moved far into the future (a job that was already picked up is not harmed: the handler ignores a
 * run that is not running any more, and one that is being made by this process).
 */
async function parkJob(runId: string): Promise<void> {
  await prisma.scheduledJob.updateMany({ where: { dedupeKey: `backup.manual:${runId}` }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
}

/** One finished run of the real (local) target, made by the service. Returns the row. */
async function localRun(trigger: 'manual' | 'scheduled' = 'manual'): Promise<BackupRun> {
  const outcome = await backups.run('daily', trigger, trigger === 'manual' ? await actorOf(DIRECTOR) : null);
  return prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
}

function flipByte(path: string, at = 0.5): void {
  const bytes = readFileSync(path);
  bytes[Math.floor(bytes.length * at)] ^= 0xff;
  writeFileSync(path, bytes);
}

/** Every text this test must never find in a row, an event, an answer or a log line. */
function secretTexts(): string[] {
  const url = env.DATABASE_URL;
  const password = parseDatabaseUrl(url).password;
  return [KEY_B64, KEY_HEX, KEY.toString('base64url'), url, password];
}

function expectNoSecret(label: string, value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item));
  for (const secret of secretTexts()) expect(text.includes(secret), `${label} must not contain a secret`).toBe(false);
}

function captureLogs() {
  const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((method) => vi.spyOn(Logger.prototype, method).mockImplementation(() => undefined));
  return {
    lines: () => spies.flatMap((spy) => spy.mock.calls.map((call) => String(call[0]))),
    restore: () => spies.forEach((spy) => spy.mockRestore()),
  };
}

const pkMarker = () => new Date(Date.now() - 1);

/** Everything a test needs to know about the runs of one target. */
async function runsOf(target: string) {
  return prisma.backupRun.findMany({ where: { target }, orderBy: { startedAt: 'asc' } });
}

// ---------------------------------------------------------------------------------------------------------------- setup

beforeAll(async () => {
  prisma = createTestPrisma();
  ROOT = mkdtempSync(join(tmpdir(), 'aceva-backup-m12-'));
  if (/^[cC]:/.test(resolve(ROOT))) throw new Error('The backup tests write only under drive D:. Run them with TMP and TEMP set to D:/aceva-work/scratch/tmp');
  for (const name of ['BACKUP_ENABLED', 'BACKUP_TARGET', 'BACKUP_LOCAL_DIR', 'BACKUP_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY_ID', 'BACKUP_PG_DUMP_PATH', 'BACKUP_PG_RESTORE_PATH']) savedEnv[name] = process.env[name];
  process.env.BACKUP_ENABLED = 'true';
  process.env.BACKUP_TARGET = 'local';
  process.env.BACKUP_LOCAL_DIR = ROOT;
  process.env.BACKUP_ENCRYPTION_KEY = KEY_B64;
  process.env.BACKUP_ENCRYPTION_KEY_ID = KEY_LABEL;
  if (existsSync(PG_BIN)) {
    process.env.BACKUP_PG_DUMP_PATH = PG_BIN;
    process.env.BACKUP_PG_RESTORE_PATH = PG_BIN;
  }
  t = await createTestApp({ overrides: [{ provide: DUMP_SOURCE, useValue: fakeDump }, { provide: RESTORE_LISTER, useValue: fakeLister }] });
  await t.signInAll();
  env = t.app.get<Env>(ENV);
  appPrisma = t.app.get(PrismaService);
  backups = t.app.get(BackupService);
  tester = t.app.get(RestoreTesterService);
  localTarget = t.app.get<BackupTarget>(BACKUP_TARGET_TOKEN);
  outbox = t.app.get(OutboxService);
  audit = t.app.get(AuditService);
  jobs = t.app.get(JobRunner);
  STORAGE = t.storageRoot;
  // the uploaded files the backup must carry
  mkdirSync(join(STORAGE, 'documents'), { recursive: true });
  writeFileSync(join(STORAGE, 'documents', 'contract.pdf'), randomBytes(150_000));
  writeFileSync(join(STORAGE, 'photo.jpg'), randomBytes(2_000));
  writeFileSync(join(STORAGE, 'notes.txt'), 'a few words');
}, 180_000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await resetTestDatabase();
}, 120_000);

// ---------------------------------------------------------------------------------------------------------------- 1. a full run

describe('M12 backup: a full run through POST /backups/run (injected dump, real local folder)', () => {
  let runId = '';
  let row: BackupRun;
  const marker = pkMarker();

  it('answers 202 with the run id at once; the row is running with its audit row and its job', async () => {
    const res = await t.as(DIRECTOR).post(`${API}/backups/run`).send({}).expect(202);
    expect(Object.keys(res.body)).toEqual(['runId']);
    runId = backupRunAcceptedViewSchema.parse(res.body).runId;
    await parkJob(runId);
    const running = await prisma.backupRun.findUniqueOrThrow({ where: { id: runId } });
    expect(running).toMatchObject({ status: 'running', trigger: 'manual', target: 'local', finishedAt: null, dbRef: null, dedupeKey: `backup.manual:${runId}` });
    expect(running.triggeredBy).toBe((await actorOf(DIRECTOR)).id);
    const job = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: `backup.manual:${runId}` } });
    expect(job.type).toBe('backup.manual');
    expect(job.payload).toEqual({ runId });
    expect(job.createdBy).toBe(running.triggeredBy);
    const rows = await prisma.auditLog.findMany({ where: { action: 'backup.run.requested' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: running.triggeredBy, targetType: 'backup_run', targetId: runId.replace(/-/g, '').slice(0, 8), outcome: 'success' });
    expect(rows[0].details).toEqual({ trigger: 'manual' });
    expect((await t.as(OWNER).get(`${API}/backups/status`).expect(200)).body.running).toBe(true);
  });

  it('the job handler does the work: three encrypted objects, the row says succeeded with the checksums', async () => {
    await backups.handleManualJob({ runId });
    row = await waitForRun(runId);
    expect(row.status).toBe('succeeded');
    expect(row.error).toBeNull();
    expect(row.isMonthly).toBe(true); // the first good backup of the month is the monthly copy
    expect(row.keyId).toBe(keyIdOf(KEY));
    expect(row.pgDumpVersion).toBe('17.99');
    expect(row.schemaMigration).toMatch(/^\d{14}_/);
    // the outside anchor: the newest audit chain row at backup time (the sign-ins of this test wrote audit rows, so the chain is not empty)
    expect(row.auditHeadSeq).toBeGreaterThanOrEqual(1);
    const [anchored] = await prisma.$queryRaw<Array<{ hash: string }>>`SELECT hash FROM audit_chain WHERE seq = ${row.auditHeadSeq}::int`;
    expect(anchored.hash).toBe(row.auditHeadHash);
    expect(row.dbRef).toBe(backupObjectKey('db', runId, row.startedAt));
    expect(row.filesRef).toBe(backupObjectKey('files', runId, row.startedAt));
    expect(row.manifestRef).toBe(backupObjectKey('manifest', runId, row.startedAt));
    expect(row.filesCount).toBe(3);
    // the checksums are those of the files on the disk, and the sizes too
    expect(row.dbSha256).toBe(sha256File(pathOf(row.dbRef!)));
    expect(row.filesSha256).toBe(sha256File(pathOf(row.filesRef!)));
    expect(Number(row.dbBytes)).toBe(readFileSync(pathOf(row.dbRef!)).length);
    expect(Number(row.filesBytes)).toBe(readFileSync(pathOf(row.filesRef!)).length);
    // the dump was asked for the configured database, nothing else
    expect(fakeDump.urls.at(-1)).toBe(env.DATABASE_URL);
  });

  it('the stored database copy is encrypted (no plain bytes on the disk) and decrypts to exactly the dump', async () => {
    const stored = readFileSync(pathOf(row.dbRef!));
    expect(stored.subarray(0, 5).toString('ascii')).toBe('ACVBK');
    expect(stored.includes(fakeDump.payload.subarray(100, 164))).toBe(false);
    expect((await decryptFile(pathOf(row.dbRef!))).equals(fakeDump.payload)).toBe(true);
    // another key opens nothing
    await expect(collect(decryptChunks(createReadStream(pathOf(row.dbRef!)), randomBytes(32)))).rejects.toMatchObject({ code: 'wrong_key' });
  });

  it('the files archive holds every uploaded file with its own SHA-256, and is encrypted too', async () => {
    const stored = readFileSync(pathOf(row.filesRef!));
    expect(stored.subarray(0, 5).toString('ascii')).toBe('ACVBK');
    expect(stored.includes(readFileSync(join(STORAGE, 'notes.txt')))).toBe(false);
    const written = new Map<string, Buffer>();
    const manifest = await unpackFiles(decryptChunks(createReadStream(pathOf(row.filesRef!)), KEY), {
      open: (path) => {
        const parts: Buffer[] = [];
        return { write: (chunk) => void parts.push(Buffer.from(chunk)), close: () => void written.set(path, Buffer.concat(parts)), abort: () => undefined };
      },
    });
    expect(manifest.files.map((f) => f.path)).toEqual(['documents/contract.pdf', 'notes.txt', 'photo.jpg']);
    for (const file of manifest.files) {
      expect(file.sha256).toBe(createHash('sha256').update(readFileSync(join(STORAGE, ...file.path.split('/')))).digest('hex'));
      expect(written.get(file.path)!.equals(readFileSync(join(STORAGE, ...file.path.split('/'))))).toBe(true);
    }
  });

  it('the manifest holds the checksums, the sizes, the counts and the key fingerprint, and agrees with the row', () => {
    const text = readFileSync(pathOf(row.manifestRef!), 'utf8');
    const manifest = parseManifest(text);
    expect(manifest).toMatchObject({
      kind: 'monthly',
      trigger: 'manual',
      keyId: keyIdOf(KEY),
      keyLabel: KEY_LABEL,
      database: { objectKey: row.dbRef, sha256: row.dbSha256, bytes: Number(row.dbBytes), plainBytes: fakeDump.payload.length, pgDumpVersion: '17.99', schemaMigration: row.schemaMigration },
      files: { objectKey: row.filesRef, sha256: row.filesSha256, bytes: Number(row.filesBytes), count: 3 },
      audit: { headSeq: row.auditHeadSeq, headHash: row.auditHeadHash },
      counts: { files: 3 },
    });
    expect(compareManifestToRun(manifest, { dbRef: row.dbRef, dbSha256: row.dbSha256, dbBytes: Number(row.dbBytes), filesRef: row.filesRef, filesSha256: row.filesSha256, filesBytes: Number(row.filesBytes), filesCount: row.filesCount, keyId: row.keyId, auditHeadSeq: row.auditHeadSeq, auditHeadHash: row.auditHeadHash })).toEqual([]);
    // the manifest is public text: no key, no password, no address
    expectNoSecret('the manifest', text);
  });

  it('emits backup.completed with only kind, ok and copiesKept, by the person who started it; no path, no checksum', async () => {
    const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.completed', createdAt: { gt: marker } } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ version: 1, actor: DIRECTOR, payload: { kind: 'monthly', ok: true, copiesKept: 1 } });
    expect(Object.keys(events[0].payload as object).sort()).toEqual(['copiesKept', 'kind', 'ok']);
    const text = JSON.stringify(events[0]);
    for (const leak of [row.dbRef!, row.dbSha256!, ROOT.replace(/\\/g, '/'), 'aceva-db']) expect(text.includes(leak)).toBe(false);
  });

  it('GET /backups/status is honest and shows no path of a file, no checksum and no key id', async () => {
    const res = await t.as(OWNER).get(`${API}/backups/status`).expect(200);
    const view = backupStatusViewSchema.parse(res.body);
    expect(view).toMatchObject({ configured: true, offsite: false, ok: true, running: false, encrypted: true, dailyCopies: 1, monthlyCopies: 1, dailyKept: 30, monthlyKept: 12, lastRestoreTest: null });
    expect(view.lastBackupAt).toBe(row.startedAt.toISOString());
    expect(new Date(view.nextBackupAt!).getTime()).toBeGreaterThan(Date.now());
    expect(view.location).toBe(ROOT.replace(/\\/g, '/'));
    expect(view.recent[0]).toMatchObject({ id: runId, kind: 'monthly', trigger: 'manual', status: 'succeeded', ok: true });
    expect(Object.keys(view.recent[0]).sort()).toEqual(['at', 'durationMin', 'id', 'kind', 'ok', 'sizeMb', 'status', 'trigger']);
    const text = JSON.stringify(res.body);
    for (const leak of [row.dbRef!, row.filesRef!, row.manifestRef!, row.dbSha256!, row.filesSha256!, keyIdOf(KEY), KEY_LABEL, 'pgdump', 'aceva-db']) expect(text.includes(leak), leak).toBe(false);
    expectNoSecret('the status', text);
    expect(res.headers['cache-control']).toContain('no-store');
  });
});

// ---------------------------------------------------------------------------------------------------------------- 2. one at a time

describe('M12 backup: one backup runs at a time', () => {
  it('two requests at the same moment: one 202, one clean 409 backup_running, and only one run row is made', async () => {
    const before = await prisma.backupRun.count();
    const [a, b] = await Promise.all([t.as(DIRECTOR).post(`${API}/backups/run`).send({}), t.as(CTO).post(`${API}/backups/run`).send({})]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([202, 409]);
    const refused = a.status === 409 ? a : b;
    const accepted = a.status === 202 ? a : b;
    await parkJob(backupRunAcceptedViewSchema.parse(accepted.body).runId);
    expect(refused.body).toEqual({ statusCode: 409, code: 'backup_running', message: 'A backup is already running' });
    expect(await prisma.backupRun.count()).toBe(before + 1);
    // still refused while the accepted run has not finished, for everybody, also the scheduled one
    const third = await t.as(CTO).post(`${API}/backups/run`).send({});
    expect(third.status).toBe(409);
    await expect(backups.run('daily', 'scheduled')).rejects.toMatchObject({ response: { code: 'backup_running' } });
    const id = backupRunAcceptedViewSchema.parse(accepted.body).runId;
    await backups.handleManualJob({ runId: id });
    expect((await waitForRun(id)).status).toBe('succeeded');
    // and when it is over, the next one starts
    const next = await t.as(CTO).post(`${API}/backups/run`).send({}).expect(202);
    const nextId = backupRunAcceptedViewSchema.parse(next.body).runId;
    await parkJob(nextId);
    await backups.handleManualJob({ runId: nextId });
    expect((await waitForRun(nextId)).status).toBe('succeeded');
  });

  it('the service says the same: Promise.all of two runs with a slow dump gives one result and one 409', async () => {
    const mem = new MemoryTarget('mem-lock');
    const slow = new FakeDump();
    slow.delayMs = 400;
    const service = makeService({ target: mem, dump: slow });
    t.clock.set(new Date('2026-03-05T09:00:00Z'));
    try {
      const director = await actorOf(DIRECTOR);
      const cto = await actorOf(CTO);
      const settled = await Promise.allSettled([service.run('daily', 'manual', director), service.run('daily', 'manual', cto)]);
      expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
      const rejected = settled.find((s) => s.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toMatchObject({ response: { statusCode: 409, code: 'backup_running' } });
      expect(await runsOf('mem-lock')).toHaveLength(1);
    } finally {
      t.clock.reset();
    }
  });

  it('a run that has been "running" for more than two hours was left by a stopped server: it is marked failed and a new one starts', async () => {
    const mem = new MemoryTarget('mem-stale');
    const service = makeService({ target: mem });
    const director = await actorOf(DIRECTOR);
    t.clock.set(new Date('2026-03-06T09:00:00Z'));
    try {
      const { run: stale } = await service.begin('manual', director);
      t.clock.set(new Date('2026-03-06T10:59:00Z')); // 1 h 59 min later: still going
      await expect(service.begin('manual', director)).rejects.toMatchObject({ response: { code: 'backup_running' } });
      t.clock.set(new Date('2026-03-06T11:01:00Z')); // 2 h 01 min later: dead
      const outcome = await service.run('daily', 'manual', director);
      expect(outcome.ok).toBe(true);
      const old = await prisma.backupRun.findUniqueOrThrow({ where: { id: stale.id } });
      expect(old.status).toBe('failed');
      expect(old.error).toMatch(/did not finish/);
      expect(old.finishedAt).not.toBeNull();
    } finally {
      t.clock.reset();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- 3. configuration

describe('M12 backup: it refuses to start without a key or a folder, and the status is honest about it', () => {
  const director = () => actorOf(DIRECTOR);

  it('this server (switched on, valid key, usable folder): configured true, off-site false', async () => {
    expect(backups.configuration()).toEqual({ configured: true, offsite: false, enabled: true });
    const view = await backups.status();
    expect(view).toMatchObject({ configured: true, offsite: false });
  });

  const cases: Array<[string, Partial<Env>, BackupTarget | null | undefined]> = [
    ['backups switched off', { BACKUP_ENABLED: false }, undefined],
    ['no key', { BACKUP_ENCRYPTION_KEY: undefined }, undefined],
    ['a key that is not 32 bytes', { BACKUP_ENCRYPTION_KEY: 'abc' }, undefined],
    ['a key of 32 identical bytes', { BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }, undefined],
    ['no usable folder', {}, null],
  ];
  for (const [label, override, target] of cases) {
    it(`${label}: configured is false, off-site is false, and a run is refused with 409 backup_not_configured that names no secret or path`, async () => {
      const service = makeService({ env: override, target });
      expect(service.configuration()).toMatchObject({ configured: false, offsite: false });
      const view = await service.status();
      expect(view).toMatchObject({ configured: false, offsite: false, nextBackupAt: null });
      const before = await prisma.backupRun.count();
      for (const attempt of [() => service.run('daily', 'manual', undefined as never), async () => service.run('daily', 'manual', await director()), () => service.run('daily', 'scheduled')]) {
        const error = await attempt().then(
          () => null,
          (e: unknown) => e,
        );
        expect(error).toMatchObject({ response: { statusCode: 409, code: 'backup_not_configured' } });
        const text = JSON.stringify((error as { response: unknown }).response);
        expectNoSecret('the refusal', text);
        expect(text.includes(ROOT.replace(/\\/g, '/'))).toBe(false);
      }
      expect(await prisma.backupRun.count()).toBe(before);
      expect(await service.runScheduled()).toBeNull(); // the nightly job does nothing, quietly
    });
  }

  it('a folder on drive C: is refused by the target, so the backup is not configured and never writes there', async () => {
    const { createBackupTarget } = await import('../src/backup/backup.module');
    const warnings: string[] = [];
    const target = createBackupTarget({ ...env, BACKUP_LOCAL_DIR: 'C:/aceva-backups-must-never-exist' } as Env, { warn: (m: unknown) => void warnings.push(String(m)) });
    expect(target).toBeNull();
    expect(warnings.join(' ')).toMatch(/drive C:/);
    expect(existsSync('C:/aceva-backups-must-never-exist')).toBe(false);
    const service = makeService({ target });
    expect(service.configuration().configured).toBe(false);
  });

  it('the restore check also does nothing when backups are not set up', async () => {
    const off = makeTester({ env: { BACKUP_ENABLED: false } });
    expect(await off.verify()).toBeNull();
    const noTarget = makeTester({ target: null });
    expect(await noTarget.verify()).toBeNull();
    await expect(off.requestVerify(await director(), client)).rejects.toMatchObject({ response: { code: 'backup_not_configured' } });
  });
});

// ---------------------------------------------------------------------------------------------------------------- 4. the monthly copy and the anchor

describe('M12 backup: the first good backup of a month is the monthly copy; the audit anchor goes into the manifest', () => {
  it('monthly flag: first success of the Pakistan month, also a catch-up after a failed first night; the nightly run is keyed by the day', async () => {
    const mem = new MemoryTarget('mem-monthly');
    const dump = new FakeDump();
    const service = makeService({ target: mem, dump });
    const kinds: Array<[string, string, boolean]> = [];
    const at = async (iso: string, label: string, trigger: 'scheduled' | 'manual' = 'scheduled') => {
      t.clock.set(new Date(iso));
      const outcome = await service.run('daily', trigger, trigger === 'manual' ? await actorOf(DIRECTOR) : null);
      kinds.push([label, outcome.kind, outcome.ok]);
      return outcome;
    };
    try {
      await at('2026-03-31T12:00:00Z', 'march first run', 'scheduled'); // 31 March 17:00 Pakistan: first of March in this target
      await at('2026-03-31T21:30:00Z', 'april 1st 02:30', 'scheduled'); // 1 April 02:30 Pakistan
      await at('2026-04-02T21:00:00Z', 'april 3rd', 'scheduled');
      await at('2026-04-04T10:00:00Z', 'april 4th by hand', 'manual');
      dump.mode = 'fail';
      await at('2026-04-30T21:30:00Z', 'may 1st fails', 'scheduled');
      dump.mode = 'ok';
      await at('2026-05-02T21:00:00Z', 'may 3rd catch-up', 'scheduled');
      await at('2026-05-03T21:00:00Z', 'may 4th', 'scheduled');
    } finally {
      t.clock.reset();
    }
    expect(kinds).toEqual([
      ['march first run', 'monthly', true],
      ['april 1st 02:30', 'monthly', true],
      ['april 3rd', 'daily', true],
      ['april 4th by hand', 'daily', true],
      ['may 1st fails', 'monthly', false], // the failed run was the monthly one, so the event says monthly
      ['may 3rd catch-up', 'monthly', true],
      ['may 4th', 'daily', true],
    ]);
    const rows = await runsOf('mem-monthly');
    expect(rows.map((r) => [r.dedupeKey.replace(/^backup\.manual:.*/, 'manual'), r.isMonthly, r.status])).toEqual([
      ['backup.nightly:2026-03-31', true, 'succeeded'],
      ['backup.nightly:2026-04-01', true, 'succeeded'],
      ['backup.nightly:2026-04-03', false, 'succeeded'],
      ['manual', false, 'succeeded'],
      ['backup.nightly:2026-05-01', false, 'failed'],
      ['backup.nightly:2026-05-03', true, 'succeeded'],
      ['backup.nightly:2026-05-04', false, 'succeeded'],
    ]);
    expect(rows[0]).toMatchObject({ trigger: 'scheduled', triggeredBy: null });
    // a second attempt on the same day starts nothing (one run per night, even if two servers race)
    t.clock.set(new Date('2026-05-03T22:00:00Z'));
    try {
      const again = await service.runScheduled();
      expect(again).toBeNull();
    } finally {
      t.clock.reset();
    }
    expect(await runsOf('mem-monthly')).toHaveLength(7);
  });

  it('the audit chain head (number and hash) is written into the manifest and the row; a failing or half-answered provider gives an empty anchor', async () => {
    const head = { headSeq: 42, headHash: 'ab'.repeat(32) };
    const mem = new MemoryTarget('mem-anchor');
    t.clock.set(new Date('2026-03-10T09:00:00Z'));
    try {
      const director = await actorOf(DIRECTOR);
      const outcome = await makeService({ target: mem, anchor: { head: async () => head } }).run('daily', 'manual', director);
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      expect([row.auditHeadSeq, row.auditHeadHash]).toEqual([42, head.headHash]);
      const manifest = parseManifest((await collect(await mem.get(row.manifestRef!))).toString('utf8'));
      expect(manifest.audit).toEqual(head);
      // a lookup that fails, and one that answers a number without a hash: the backup still works and says "no anchor"
      t.clock.set(new Date('2026-03-11T09:00:00Z'));
      const failing = await makeService({ target: mem, anchor: { head: async () => Promise.reject(new Error(`broken ${KEY_B64}`)) } }).run('daily', 'manual', director);
      const failedRow = await prisma.backupRun.findUniqueOrThrow({ where: { id: failing.runId } });
      expect([failing.ok, failedRow.auditHeadSeq, failedRow.auditHeadHash]).toEqual([true, null, null]);
      t.clock.set(new Date('2026-03-12T09:00:00Z'));
      const half = await makeService({ target: mem, anchor: { head: async () => ({ headSeq: 5, headHash: null }) } }).run('daily', 'manual', director);
      const halfRow = await prisma.backupRun.findUniqueOrThrow({ where: { id: half.runId } });
      expect([half.ok, halfRow.auditHeadSeq, halfRow.auditHeadHash]).toEqual([true, null, null]);
    } finally {
      t.clock.reset();
    }
  });

  it('the app wires the real audit chain as the anchor: rows written before the backup are linked first and are inside the anchored head', async () => {
    expect(t.app.get<AuditAnchorProvider>(AUDIT_ANCHOR_PROVIDER)).toBeDefined();
    const probe = `probe-${randomUUID().slice(0, 8)}`;
    await audit.record({ actorId: null, action: 'test.anchor.probe', targetType: 'probe', targetId: probe });
    const written = await prisma.auditLog.findFirstOrThrow({ where: { targetType: 'probe', targetId: probe } });
    const [before] = await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM audit_chain WHERE audit_id = ${written.id}::uuid`;
    expect(before.n).toBe(0); // not chained yet: the chain service links rows in the background
    const row = await localRun();
    const [after] = await prisma.$queryRaw<Array<{ seq: number }>>`SELECT seq FROM audit_chain WHERE audit_id = ${written.id}::uuid`;
    expect(after.seq).toBeLessThanOrEqual(row.auditHeadSeq!);
    const [head] = await prisma.$queryRaw<Array<{ hash: string }>>`SELECT hash FROM audit_chain WHERE seq = ${row.auditHeadSeq}::int`;
    expect(head.hash).toBe(row.auditHeadHash);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 5. failures

describe('M12 backup: a failed run is recorded with a scrubbed error, leaves nothing behind and never shows a secret', () => {
  it('through the route: the dump fails with a message that holds the key and the database address', async () => {
    const dump = new FakeDump();
    const leak = `pg_dump: error: connection to ${env.DATABASE_URL} failed; key ${KEY_B64} hex ${KEY_HEX} password=${parseDatabaseUrl(env.DATABASE_URL).password}`;
    dump.mode = 'fail';
    dump.error = new PgToolError('failed', leak);
    const failing = makeService({ dump });
    const logs = captureLogs();
    const marker = pkMarker();
    try {
      const res = await t.as(DIRECTOR).post(`${API}/backups/run`).send({}).expect(202);
      const runId = backupRunAcceptedViewSchema.parse(res.body).runId;
      await parkJob(runId);
      // the job runs through a service whose dump fails: same row, same code path as the job handler
      const row0 = await prisma.backupRun.findUniqueOrThrow({ where: { id: runId } });
      const outcome = await failing.execute(row0, 'daily', DIRECTOR);
      expect(outcome).toMatchObject({ status: 'failed', ok: false, runId });
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: runId } });
      expect(row).toMatchObject({ status: 'failed', dbRef: null, filesRef: null, manifestRef: null, dbSha256: null, keyId: null });
      expect(row.finishedAt).not.toBeNull();
      expect(row.error).toMatch(/connection to/);
      expect(row.error!.length).toBeLessThanOrEqual(400);
      expectNoSecret('the run row', row);
      // the event: ok false, nothing else
      const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.completed', createdAt: { gt: marker } } });
      expect(events).toHaveLength(1);
      expect(events[0].payload).toMatchObject({ ok: false });
      expect(Object.keys(events[0].payload as object).sort()).toEqual(['copiesKept', 'kind', 'ok']);
      expectNoSecret('the event', events[0]);
      // the audit rows of this test and the answers of the API
      expectNoSecret('the audit log', await prisma.auditLog.findMany({ where: { action: { startsWith: 'backup.' } } }));
      const status = await t.as(OWNER).get(`${API}/backups/status`).expect(200);
      expectNoSecret('the status answer', status.body);
      expect(status.body).toMatchObject({ ok: false });
      expect(status.body.recent[0]).toMatchObject({ id: runId, status: 'failed', ok: false });
      expect(JSON.stringify(status.body)).not.toMatch(/connection to|pg_dump/);
      // nothing in a log line
      for (const line of logs.lines()) for (const secret of secretTexts()) expect(line.includes(secret), line).toBe(false);
      expect(logs.lines().some((line) => line.includes('failed'))).toBe(true);
      // nothing is stored for the run
      expect(readdirSync(ROOT, { recursive: true }).filter((p) => String(p).includes(runId.replace(/-/g, '').slice(0, 8)) && !String(p).includes('.partial-'))).toEqual([]);
    } finally {
      logs.restore();
    }
    // a failed run is not a copy: it does not count and the next night still runs
    const view = await backups.status();
    expect(view.ok).toBe(false);
    const recovered = await localRun();
    expect(recovered.status).toBe('succeeded');
    expect((await backups.status()).ok).toBe(true);
  });

  it('an error of any other kind (an operating system error with a path and the key in its text) is reduced to its code', async () => {
    const dump = new FakeDump();
    dump.mode = 'fail';
    dump.error = Object.assign(new Error(`EACCES: permission denied, open 'D:\\somewhere\\${KEY_B64}' ${env.DATABASE_URL}`), { code: 'EACCES' });
    const mem = new MemoryTarget('mem-oserror');
    t.clock.set(new Date('2026-03-15T09:00:00Z'));
    try {
      const outcome = await makeService({ target: mem, dump }).run('daily', 'manual', await actorOf(DIRECTOR));
      expect(outcome.ok).toBe(false);
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      expect(row.error).toBe('Unexpected error (EACCES)');
      expectNoSecret('the row', row);
    } finally {
      t.clock.reset();
    }
  });

  it('when the files step fails after the database copy was stored, the stored objects are removed again', async () => {
    const mem = new MemoryTarget('mem-partial');
    mem.failPut = (key) => key.startsWith('files/');
    t.clock.set(new Date('2026-03-16T09:00:00Z'));
    try {
      const outcome = await makeService({ target: mem }).run('daily', 'manual', await actorOf(DIRECTOR));
      expect(outcome.ok).toBe(false);
      expect(mem.objects.size).toBe(0);
      expect(mem.deleted.map((key) => key.split('/')[0])).toEqual(['db']);
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      expect(row).toMatchObject({ status: 'failed', dbRef: null });
      expect(row.error).toMatch(/Could not store/);
    } finally {
      t.clock.reset();
    }
  });

  it('when the target gives up on the database copy, the dump is stopped and the target\'s own error is the cause that is recorded', async () => {
    const mem = new MemoryTarget('mem-target-down');
    mem.failPut = () => true;
    const slow = new FakeDump();
    slow.delayMs = 200;
    t.clock.set(new Date('2026-03-17T09:00:00Z'));
    try {
      const outcome = await makeService({ target: mem, dump: slow }).run('daily', 'manual', await actorOf(DIRECTOR));
      expect(outcome.ok).toBe(false);
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      expect(row.error).toMatch(/ENOSPC/);
      expect(row.error).not.toMatch(/stopped reading/);
    } finally {
      t.clock.reset();
    }
  });

  it('once the row says "succeeded", a problem afterwards never removes the copy: the event cannot be written, the three files stay', async () => {
    const mem = new MemoryTarget('mem-event-down');
    const broken = {
      emit: async () => {
        throw new Error(`the database dropped the connection ${KEY_B64}`);
      },
    } as unknown as OutboxService;
    const logs = captureLogs();
    t.clock.set(new Date('2026-03-25T09:00:00Z'));
    try {
      const outcome = await makeService({ target: mem, outbox: broken }).run('daily', 'manual', await actorOf(DIRECTOR));
      expect(outcome).toMatchObject({ ok: true, status: 'succeeded', copiesKept: 1 });
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      expect(row).toMatchObject({ status: 'succeeded', error: null });
      expect(mem.deleted).toEqual([]);
      expect([row.dbRef!, row.filesRef!, row.manifestRef!].map((ref) => mem.objects.has(ref))).toEqual([true, true, true]);
      expect(logs.lines().some((line) => line.includes('could not be written'))).toBe(true);
      for (const line of logs.lines()) for (const secret of secretTexts()) expect(line.includes(secret), line).toBe(false);
      expect(await makeTester({ target: mem }).verify({ runId: row.id })).toMatchObject({ ok: true });
    } finally {
      logs.restore();
      t.clock.reset();
    }
  });

  it('when saving the result reports an error AFTER it was saved, the row is believed: the copy is kept and reported as succeeded', async () => {
    const mem = new MemoryTarget('mem-commit-then-error');
    const real = appPrisma.backupRun;
    const flaky = Object.create(appPrisma) as PrismaService;
    Object.defineProperty(flaky, 'backupRun', {
      value: {
        findUnique: (args: Parameters<typeof real.findUnique>[0]) => real.findUnique(args),
        findMany: (args: Parameters<typeof real.findMany>[0]) => real.findMany(args),
        update: async (args: Parameters<typeof real.update>[0]) => {
          const saved = await real.update(args);
          if ((args.data as { status?: string }).status === 'succeeded') throw new Error('connection reset after the commit');
          return saved;
        },
      },
    });
    t.clock.set(new Date('2026-03-27T09:00:00Z'));
    try {
      const outcome = await makeService({ target: mem, prisma: flaky }).run('daily', 'manual', await actorOf(DIRECTOR));
      expect(outcome).toMatchObject({ ok: true, status: 'succeeded', copiesKept: 1 });
      expect(mem.deleted).toEqual([]);
      expect(mem.objects.size).toBe(3);
      expect((await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } })).status).toBe('succeeded');
    } finally {
      t.clock.reset();
    }
  });

  it('a run that was given up as dead while it was still working does not become a success: its objects go, the first reason stays, the notice says failed', async () => {
    const mem = new MemoryTarget('mem-given-up');
    const slow = new FakeDump();
    slow.delayMs = 700;
    const marker = pkMarker();
    t.clock.set(new Date('2026-03-26T09:00:00Z'));
    try {
      const service = makeService({ target: mem, dump: slow });
      const { run } = await service.begin('manual', await actorOf(DIRECTOR));
      const working = service.execute(run, 'daily', DIRECTOR);
      await new Promise((r) => setTimeout(r, 150));
      // what `begin` does when it finds a run that has been "running" for more than two hours
      await prisma.backupRun.update({ where: { id: run.id }, data: { status: 'failed', finishedAt: new Date('2026-03-26T11:00:00Z'), error: 'given up as dead' } });
      expect(await working).toMatchObject({ ok: false, status: 'failed' });
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(row).toMatchObject({ status: 'failed', error: 'given up as dead', dbRef: null });
      expect(mem.objects.size).toBe(0);
      const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.completed', createdAt: { gt: marker } } });
      expect(events.map((e) => (e.payload as { ok: boolean }).ok)).toEqual([false]);
    } finally {
      t.clock.reset();
    }
  });

  it('a failed run that was the only copy leaves the previous copies alone', async () => {
    const mem = new MemoryTarget('mem-keep');
    const dump = new FakeDump();
    t.clock.set(new Date('2026-03-18T09:00:00Z'));
    try {
      const good = await makeService({ target: mem, dump }).run('daily', 'manual', await actorOf(DIRECTOR));
      const stored = new Set(mem.objects.keys());
      dump.mode = 'fail';
      t.clock.set(new Date('2026-03-19T09:00:00Z'));
      const bad = await makeService({ target: mem, dump }).run('daily', 'manual', await actorOf(DIRECTOR));
      expect([good.ok, bad.ok]).toEqual([true, false]);
      expect(new Set(mem.objects.keys())).toEqual(stored);
      expect(bad.copiesKept).toBe(1);
    } finally {
      t.clock.reset();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- 6. retention

describe('M12 backup: retention keeps 30 daily and 12 monthly copies and removes only the objects this service named', () => {
  async function seedRun(mem: MemoryTarget, target: string, day: string, options: { monthly?: boolean; dbRef?: string; filesRef?: string | null; manifestRef?: string | null; withObjects?: boolean } = {}) {
    const id = randomUUID();
    const startedAt = pkInstant(day, 120); // 02:00 Pakistan time
    const refs = {
      dbRef: options.dbRef ?? backupObjectKey('db', id, startedAt),
      filesRef: options.filesRef === undefined ? backupObjectKey('files', id, startedAt) : options.filesRef,
      manifestRef: options.manifestRef === undefined ? backupObjectKey('manifest', id, startedAt) : options.manifestRef,
    };
    if (options.withObjects !== false) for (const ref of [refs.dbRef, refs.filesRef, refs.manifestRef]) if (ref) mem.objects.set(ref, Buffer.from(`object ${ref}`));
    // a "manual" run: its key is unique by id, so the same day can be used by several scenarios
    await prisma.backupRun.create({
      data: {
        id,
        trigger: 'manual',
        triggeredBy: (await actorOf(DIRECTOR)).id,
        isMonthly: options.monthly === true,
        status: 'succeeded',
        target,
        startedAt,
        finishedAt: new Date(startedAt.getTime() + 60_000),
        ...refs,
        dbBytes: 10n,
        filesBytes: refs.filesRef ? 5n : null,
        dbSha256: 'a'.repeat(64),
        filesSha256: refs.filesRef ? 'b'.repeat(64) : null,
        filesCount: refs.filesRef ? 0 : null,
        keyId: 'k1',
        dedupeKey: manualJobKey(id),
      },
    });
    return { id, startedAt, ...refs };
  }

  it('40 nightly runs (1 January to 9 February) with monthly copies on 1 January and 1 February: on 9 February the 30 days and both monthly copies stay, 9 old runs go', async () => {
    const mem = new MemoryTarget('mem-ret');
    const seeded: Array<{ id: string; startedAt: Date; dbRef: string; filesRef: string | null; manifestRef: string | null; day: string }> = [];
    for (let i = 0; i < 40; i++) {
      const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      seeded.push({ ...(await seedRun(mem, 'mem-ret', day, { monthly: day === '2026-01-01' || day === '2026-02-01' })), day });
    }
    expect(seeded.at(-1)!.day).toBe('2026-02-09');
    const service = makeService({ target: mem });
    t.clock.set(pkInstant('2026-02-09', 600));
    try {
      const result = await service.prune();
      expect(result).toEqual({ pruned: 9, failed: 0, skipped: 0, copiesKept: 31 });
    } finally {
      t.clock.reset();
    }
    const gone = seeded.filter((s) => s.day >= '2026-01-02' && s.day <= '2026-01-10');
    expect(gone).toHaveLength(9);
    // exactly the objects of the nine runs were deleted, three each, nothing else
    expect([...mem.deleted].sort()).toEqual(gone.flatMap((s) => [s.dbRef, s.filesRef!, s.manifestRef!]).sort());
    expect(mem.objects.size).toBe(31 * 3);
    const rows = await runsOf('mem-ret');
    expect(rows.filter((r) => r.prunedAt !== null).map((r) => r.id).sort()).toEqual(gone.map((s) => s.id).sort());
    expect(rows.find((r) => r.id === seeded[0].id)!.prunedAt).toBeNull(); // 1 January is a monthly copy
    expect(rows.find((r) => r.id === seeded.at(-1)!.id)!.prunedAt).toBeNull(); // the newest copy
    // a second pass has nothing more to do
    t.clock.set(pkInstant('2026-02-09', 700));
    try {
      expect(await service.prune()).toEqual({ pruned: 0, failed: 0, skipped: 0, copiesKept: 31 });
    } finally {
      t.clock.reset();
    }
    expect(mem.deleted).toHaveLength(27);
  });

  it('14 monthly copies: the 12 newest stay, the 2 oldest go', async () => {
    const mem = new MemoryTarget('mem-ret2');
    const seeded = [];
    for (let i = 0; i < 14; i++) seeded.push(await seedRun(mem, 'mem-ret2', new Date(Date.UTC(2024, 9 + i, 1)).toISOString().slice(0, 10), { monthly: true }));
    t.clock.set(pkInstant('2025-11-20', 600));
    try {
      const result = await makeService({ target: mem }).prune();
      expect(result).toMatchObject({ pruned: 2, copiesKept: 12 });
    } finally {
      t.clock.reset();
    }
    expect(mem.deleted.sort()).toEqual([...seeded.slice(0, 2).flatMap((s) => [s.dbRef, s.filesRef!, s.manifestRef!])].sort());
  });

  it('NEVER deletes a file this service did not name: a foreign name, another run\'s name, an unreferenced file', async () => {
    const mem = new MemoryTarget('mem-ret3');
    const other = await seedRun(mem, 'mem-ret3', '2025-05-01', { monthly: false });
    const foreign = await seedRun(mem, 'mem-ret3', '2025-06-02', { dbRef: 'db/important-notes.txt', filesRef: null, manifestRef: null, withObjects: false });
    const borrowed = await seedRun(mem, 'mem-ret3', '2025-06-03', { dbRef: other.dbRef, filesRef: null, manifestRef: null, withObjects: false });
    const wrongKind = await seedRun(mem, 'mem-ret3', '2025-06-04', { dbRef: backupObjectKey('files', randomUUID(), pkInstant('2025-06-04', 120)), filesRef: null, manifestRef: null, withObjects: false });
    const newest = await seedRun(mem, 'mem-ret3', '2026-02-09');
    mem.objects.set('db/important-notes.txt', Buffer.from('the owner\'s notes'));
    mem.objects.set('db/some-other-tool.bak', Buffer.from('another tool'));
    mem.objects.set(wrongKind.dbRef, Buffer.from('a files object under a db name'));
    t.clock.set(pkInstant('2026-02-09', 600));
    try {
      const result = await makeService({ target: mem }).prune();
      // `other` is an old daily copy of its own: it is pruned with its own three objects; the three odd runs are left alone
      expect(result).toMatchObject({ pruned: 1, failed: 0, skipped: 3 });
    } finally {
      t.clock.reset();
    }
    expect([...mem.deleted].sort()).toEqual([other.dbRef, other.filesRef!, other.manifestRef!].sort());
    expect(mem.objects.has('db/important-notes.txt')).toBe(true);
    expect(mem.objects.has('db/some-other-tool.bak')).toBe(true);
    expect(mem.objects.has(wrongKind.dbRef)).toBe(true);
    for (const id of [foreign.id, borrowed.id, wrongKind.id, newest.id]) expect((await prisma.backupRun.findUniqueOrThrow({ where: { id } })).prunedAt).toBeNull();
    expect((await prisma.backupRun.findUniqueOrThrow({ where: { id: other.id } })).prunedAt).not.toBeNull();
  });

  it('ownObjectsOf accepts only the exact names this program gives', () => {
    const id = randomUUID();
    const startedAt = new Date('2026-01-01T21:00:00Z');
    const good = { id, startedAt, dbRef: backupObjectKey('db', id, startedAt), filesRef: backupObjectKey('files', id, startedAt), manifestRef: backupObjectKey('manifest', id, startedAt) };
    expect(ownObjectsOf(good)).toEqual([good.dbRef, good.filesRef, good.manifestRef]);
    expect(ownObjectsOf({ ...good, filesRef: null, manifestRef: null })).toEqual([good.dbRef]);
    expect(ownObjectsOf({ ...good, dbRef: 'db/other.txt' })).toBeNull();
    expect(ownObjectsOf({ ...good, dbRef: good.dbRef.replace('.pgdump.enc', '.pgdump.enc.bak') })).toBeNull();
    expect(ownObjectsOf({ ...good, startedAt: new Date('2026-01-02T21:00:00Z') })).toBeNull();
    expect(ownObjectsOf({ ...good, id: randomUUID() })).toBeNull();
    expect(ownObjectsOf({ ...good, filesRef: good.dbRef })).toBeNull();
  });

  it('a copy that cannot be removed keeps its row and is tried again; it still counts as a copy', async () => {
    const mem = new MemoryTarget('mem-ret4');
    const old = await seedRun(mem, 'mem-ret4', '2025-03-03');
    await seedRun(mem, 'mem-ret4', '2026-02-09');
    mem.failDelete = (key) => key === old.manifestRef;
    t.clock.set(pkInstant('2026-02-09', 600));
    try {
      const service = makeService({ target: mem });
      expect(await service.prune()).toMatchObject({ pruned: 0, failed: 1, copiesKept: 2 });
      expect((await prisma.backupRun.findUniqueOrThrow({ where: { id: old.id } })).prunedAt).toBeNull();
      mem.failDelete = null;
      expect(await service.prune()).toMatchObject({ pruned: 1, failed: 0, copiesKept: 1 });
    } finally {
      t.clock.reset();
    }
  });

  it('runs of another target (a demo row, an old target) are not touched', async () => {
    const mem = new MemoryTarget('mem-ret5');
    await seedRun(mem, 'mem-ret5', '2026-02-09');
    const demo = await seedRun(new MemoryTarget('demo'), 'demo', '2025-02-02', { withObjects: false });
    t.clock.set(pkInstant('2026-02-09', 600));
    try {
      expect(await makeService({ target: mem }).prune()).toMatchObject({ pruned: 0, skipped: 0 });
    } finally {
      t.clock.reset();
    }
    expect((await prisma.backupRun.findUniqueOrThrow({ where: { id: demo.id } })).prunedAt).toBeNull();
    expect(mem.deleted).toEqual([]);
  });

  it('a run prunes after itself: the 31st copy of a night pushes the oldest daily copy out (event copiesKept is what is left)', async () => {
    const mem = new MemoryTarget('mem-ret6');
    for (let i = 0; i < 30; i++) await seedRun(mem, 'mem-ret6', new Date(Date.UTC(2025, 6, 1 + i)).toISOString().slice(0, 10)); // 1 to 30 July
    const marker = pkMarker();
    t.clock.set(pkInstant('2025-07-31', 150)); // 31 July 02:30: 30 days are 2 July to 31 July, so 1 July goes (it is not a monthly copy: none is flagged)
    try {
      const outcome = await makeService({ target: mem }).run('daily', 'scheduled');
      expect(outcome).toMatchObject({ ok: true, kind: 'daily', copiesKept: 30 });
      const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.completed', createdAt: { gt: marker } } });
      expect(events.map((e) => e.payload)).toEqual([{ kind: 'daily', ok: true, copiesKept: 30 }]);
      expect(events[0].actor).toBe('system');
    } finally {
      t.clock.reset();
    }
    expect(mem.deleted.filter((k) => k.startsWith('db/')).length).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 7. the restore check

describe('M12 restore check: decrypt every object, compare the checksums, list the dump, read the files archive', () => {
  let good: BackupRun;

  it('a good copy passes: the row is automatic, by nobody, with the checks; the event says ok; the dump was read to its end and never written to disk', async () => {
    good = await localRun();
    const marker = pkMarker();
    fakeLister.tables = [...CORE_TABLES, 'tasks'];
    const outcome = await tester.verify({ runId: good.id });
    expect(outcome).toMatchObject({ ok: true, runId: good.id, failures: [], missingTables: [] });
    expect(fakeLister.bytesRead).toBe(fakeDump.payload.length); // every decrypted byte went through the listing
    const row = await prisma.backupRestoreTest.findFirstOrThrow({ where: { runId: good.id }, orderBy: { testedAt: 'desc' } });
    expect(row).toMatchObject({ kind: 'automatic', testedBy: null, ok: true });
    expect(row.note).toMatch(/^Automatic check passed/);
    expect(row.checks).toEqual({ decrypted: true, sha256: true, tocEntries: CORE_TABLES.length * 2 + 4, filesOk: true, restoredToScratch: false, auditChainOk: null });
    expect(row.durationMin).toBeGreaterThanOrEqual(0);
    const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.restore_tested', createdAt: { gt: marker } } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor: 'system', payload: { ok: true, byEmpId: null } });
  });

  it('by default it checks the NEWEST copy and the status shows the result as "system"', async () => {
    const newest = await prisma.backupRun.findFirstOrThrow({ where: { target: 'local', status: 'succeeded', prunedAt: null }, orderBy: { startedAt: 'desc' } });
    const outcome = await tester.verify();
    expect(outcome?.runId).toBe(newest.id);
    const view = backupStatusViewSchema.parse((await t.as(CTO).get(`${API}/backups/status`).expect(200)).body);
    expect(view.lastRestoreTest).toMatchObject({ ok: true, by: 'system', kind: 'automatic' });
    expect(view.lastRestoreTest!.checks).toMatchObject({ decrypted: true, sha256: true, restoredToScratch: false });
    expect(view.restoreTests.length).toBeGreaterThanOrEqual(2);
  });

  it('a flipped byte in the database copy fails the check (checksum and decryption)', async () => {
    const run = await localRun();
    flipByte(pathOf(run.dbRef!));
    const outcome = (await tester.verify({ runId: run.id }))!;
    expect(outcome.ok).toBe(false);
    expect(outcome.failures).toEqual(expect.arrayContaining(['db_checksum', 'db_decrypt']));
    const row = await prisma.backupRestoreTest.findFirstOrThrow({ where: { runId: run.id } });
    expect(row).toMatchObject({ ok: false, kind: 'automatic', testedBy: null });
    expect(row.note).toMatch(/^Automatic check failed/);
    expect((row.checks as { sha256: boolean; decrypted: boolean }).sha256).toBe(false);
    expect((row.checks as { sha256: boolean; decrypted: boolean }).decrypted).toBe(false);
    const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.restore_tested' }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(events[0].payload).toEqual({ ok: false, byEmpId: null });
  });

  it('a truncated database copy fails the check', async () => {
    const run = await localRun();
    const path = pathOf(run.dbRef!);
    const bytes = readFileSync(path);
    writeFileSync(path, bytes.subarray(0, bytes.length - 100));
    const outcome = (await tester.verify({ runId: run.id }))!;
    expect(outcome.ok).toBe(false);
    expect(outcome.failures).toEqual(expect.arrayContaining(['db_checksum', 'db_decrypt']));
  });

  it('a copy that is swapped for ANOTHER valid encrypted file of the same size decrypts fine but fails the checksum (only the comparison with the recorded SHA-256 catches it)', async () => {
    const run = await localRun();
    const swapped = await collect(
      encryptChunks(
        (async function* () {
          yield randomBytes(fakeDump.payload.length);
        })(),
        KEY,
      ),
    );
    writeFileSync(pathOf(run.dbRef!), swapped);
    const outcome = (await tester.verify({ runId: run.id }))!;
    expect(outcome.ok).toBe(false);
    expect(outcome.failures).toContain('db_checksum');
    expect(outcome.failures).not.toContain('db_decrypt');
    expect(outcome.failures).not.toContain('db_size');
    expect(outcome.checks).toMatchObject({ decrypted: true, sha256: false });
  });

  it('a changed files archive fails the check', async () => {
    const run = await localRun();
    flipByte(pathOf(run.filesRef!), 0.4);
    const outcome = (await tester.verify({ runId: run.id }))!;
    expect(outcome.ok).toBe(false);
    expect(outcome.failures).toEqual(expect.arrayContaining(['files_checksum', 'files_decrypt']));
    expect(outcome.checks.filesVerified).toBe(false);
  });

  it('a manifest that does not match the run, or is not a manifest at all, fails the check', async () => {
    const changed = await localRun();
    const manifestPath = pathOf(changed.manifestRef!);
    writeFileSync(manifestPath, readFileSync(manifestPath, 'utf8').replace(changed.dbSha256!, 'c'.repeat(64)));
    expect((await tester.verify({ runId: changed.id }))!.failures).toContain('manifest_differs_from_run');
    const broken = await localRun();
    writeFileSync(pathOf(broken.manifestRef!), '{ not json');
    expect((await tester.verify({ runId: broken.id }))!.failures).toContain('manifest_unreadable');
  });

  it('a dump that lacks a core table is not a backup of Aceva, however many entries it lists', async () => {
    const run = await localRun();
    fakeLister.tables = CORE_TABLES.filter((name) => name !== 'employees');
    try {
      const outcome = (await tester.verify({ runId: run.id }))!;
      expect(outcome).toMatchObject({ ok: false, missingTables: ['employees'], failures: [] });
      const row = await prisma.backupRestoreTest.findFirstOrThrow({ where: { runId: run.id } });
      expect(row.ok).toBe(false);
      expect(row.note).toMatch(/employees/);
    } finally {
      fakeLister.tables = [...CORE_TABLES, 'tasks'];
    }
  });

  it('when pg_restore cannot be run, the table list is "unreadable" but the decryption is still judged on its own', async () => {
    const run = await localRun();
    fakeLister.failWith = new PgToolError('binary_not_found', 'pg_restore was not found');
    try {
      const outcome = (await tester.verify({ runId: run.id }))!;
      expect(outcome.ok).toBe(false);
      expect(outcome.failures).toContain('toc_unreadable');
      expect(outcome.failures).not.toContain('db_decrypt');
      expect(outcome.checks.decrypted).toBe(true);
    } finally {
      fakeLister.failWith = null;
    }
  });

  it('a missing object is a failed check, not an exception', async () => {
    const mem = new MemoryTarget('mem-missing');
    const service = makeService({ target: mem });
    t.clock.set(new Date('2026-03-20T09:00:00Z'));
    try {
      const outcome = await service.run('daily', 'manual', await actorOf(DIRECTOR));
      const run = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      mem.objects.delete(run.dbRef!);
      const result = await makeTester({ target: mem }).verify({ runId: run.id });
      expect(result).toMatchObject({ ok: false });
      expect(result!.failures).toEqual(expect.arrayContaining(['db_checksum', 'db_decrypt']));
      mem.objects.delete(run.filesRef!);
      mem.objects.delete(run.manifestRef!);
      const worse = await makeTester({ target: mem }).verify({ runId: run.id });
      expect(worse!.failures).toEqual(expect.arrayContaining(['manifest_unreadable', 'files_checksum']));
    } finally {
      t.clock.reset();
    }
  });

  it('nothing to check: no copy in the target, a failed run, a pruned run: no row, no event', async () => {
    const empty = makeTester({ target: new MemoryTarget('mem-empty') });
    const before = await prisma.backupRestoreTest.count();
    expect(await empty.verify()).toBeNull();
    const failedRun = await prisma.backupRun.findFirstOrThrow({ where: { status: 'failed', target: 'local' } });
    expect(await tester.verify({ runId: failedRun.id })).toBeNull();
    expect(await tester.verify({ runId: randomUUID() })).toBeNull();
    expect(await prisma.backupRestoreTest.count()).toBe(before);
    expect(await empty.hasCopy()).toBe(false);
    expect(await tester.hasCopy()).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 8. the manual record

describe('M12 restore tests: the Director or the CTO records a real restore', () => {
  let newest: { id: string };

  it('records against the newest good copy by default: 201, the view, the audit row and the event', async () => {
    newest = await prisma.backupRun.findFirstOrThrow({ where: { status: 'succeeded', prunedAt: null }, orderBy: { startedAt: 'desc' } });
    const marker = pkMarker();
    const res = await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).send({ ok: true, durationMin: 42, note: NOTE }).expect(201);
    const view = backupRestoreTestViewSchema.parse(res.body);
    expect(view).toMatchObject({ ok: true, by: DIRECTOR, kind: 'manual', durationMin: 42, note: NOTE, checks: null });
    const row = await prisma.backupRestoreTest.findFirstOrThrow({ where: { kind: 'manual' }, orderBy: { testedAt: 'desc' } });
    expect(row).toMatchObject({ runId: newest.id, ok: true, durationMin: 42, note: NOTE, checks: null });
    expect(row.testedBy).toBe((await actorOf(DIRECTOR)).id);
    const audits = await prisma.auditLog.findMany({ where: { action: 'backup.restore_test.recorded' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: row.testedBy, targetType: 'backup_run', targetId: newest.id.replace(/-/g, '').slice(0, 8), reason: NOTE });
    expect(audits[0].details).toEqual({ ok: true, durationMin: 42, kind: 'manual' });
    const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.restore_tested', createdAt: { gt: marker } } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor: DIRECTOR, payload: { ok: true, byEmpId: DIRECTOR } });
    const status = backupStatusViewSchema.parse((await t.as(OWNER).get(`${API}/backups/status`).expect(200)).body);
    expect(status.lastRestoreTest).toMatchObject({ by: DIRECTOR, kind: 'manual', ok: true });
  });

  it('the CTO records too, a failed restore included, against a named run', async () => {
    const res = await t.as(CTO).post(`${API}/backups/restore-tests`).send({ runId: newest.id, ok: false, durationMin: 0, note: 'The restore stopped at the files step' }).expect(201);
    expect(res.body).toMatchObject({ ok: false, by: CTO, kind: 'manual' });
    expect((await backups.status()).lastRestoreTest).toMatchObject({ ok: false, by: CTO });
  });

  it('404 for a run that does not exist; 409 run_not_restorable for a failed run and for a pruned one', async () => {
    const unknown = await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).send({ runId: randomUUID(), ok: true, durationMin: 1, note: NOTE });
    expect(unknown.status).toBe(404);
    const failedRun = await prisma.backupRun.findFirstOrThrow({ where: { status: 'failed' } });
    const failed = await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).send({ runId: failedRun.id, ok: true, durationMin: 1, note: NOTE });
    expect(failed.status).toBe(409);
    expect(failed.body.code).toBe('run_not_restorable');
    const pruned = await prisma.backupRun.findFirstOrThrow({ where: { prunedAt: { not: null } } });
    const gone = await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).send({ runId: pruned.id, ok: true, durationMin: 1, note: NOTE });
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe('run_not_restorable');
    // and a run that is still running (the database also refuses it)
    const running = await backups.begin('manual', await actorOf(DIRECTOR));
    const still = await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).send({ runId: running.run.id, ok: true, durationMin: 1, note: NOTE });
    expect(still.status).toBe(409);
    await backups.execute(running.run, 'daily', DIRECTOR);
  });

  it('POST /backups/restore-tests/verify answers 202 { jobId } and schedules the automatic check; it is audited', async () => {
    const res = await t.as(DIRECTOR).post(`${API}/backups/restore-tests/verify`).send({}).expect(202);
    const { jobId } = backupVerifyAcceptedViewSchema.parse(res.body);
    expect(jobId).toMatch(/^backup\.restore_test\.manual:[0-9a-f-]{36}$/);
    const job = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: jobId } });
    expect(job.type).toBe('backup.restore_test');
    const rows = await prisma.auditLog.findMany({ where: { action: 'backup.restore_test.requested' } });
    expect(rows).toHaveLength(1);
    expect(rows[0].details).toEqual({ kind: 'automatic' });
    // park the job so the job runner does not run it by itself while the tests go on
    await prisma.scheduledJob.update({ where: { id: job.id }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
    const before = await prisma.backupRestoreTest.count();
    expect(await tester.handleJob()).toMatchObject({ ok: true });
    expect(await prisma.backupRestoreTest.count()).toBe(before + 1);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 9. access

describe('M12 backup routes: who may do what (backups are not a finance screen: a normal 403)', () => {
  const ROUTES: Array<[string, string, unknown]> = [
    ['get', '/backups/status', undefined],
    ['post', '/backups/run', {}],
    ['post', '/backups/restore-tests', { ok: true, durationMin: 1, note: NOTE }],
    ['post', '/backups/restore-tests/verify', {}],
  ];
  const call = (who: string | null, [method, url, body]: (typeof ROUTES)[number]) => {
    const c = t.as(who);
    return method === 'get' ? c.get(`${API}${url}`) : c.post(`${API}${url}`).send(body as object);
  };

  it('the Owner only views: status 200, every other route 403 (nothing is created)', async () => {
    const before = await prisma.backupRun.count();
    const results = await Promise.all(ROUTES.map((route) => call(OWNER, route)));
    expect(results.map((r) => r.status)).toEqual([200, 403, 403, 403]);
    expect(results[1].body).toEqual({ statusCode: 403, code: 'forbidden', message: 'You do not have access to this' });
    expect(await prisma.backupRun.count()).toBe(before);
  });

  it('the Director and the CTO view and run (a run needs no confirm-again: nothing leaves the server)', async () => {
    for (const who of [DIRECTOR, CTO]) {
      expect((await call(who, ROUTES[0])).status).toBe(200);
      const run = await call(who, ROUTES[1]);
      expect(run.status).toBe(202);
      const id = backupRunAcceptedViewSchema.parse(run.body).runId;
      await backups.handleManualJob({ runId: id });
      expect((await waitForRun(id)).status).toBe('succeeded');
      expect((await call(who, ROUTES[2])).status).toBe(201);
    }
  });

  for (const [label, who] of [['Finance', FINANCE], ['Sales', SALES], ['a developer', DEV]] as const) {
    it(`${label} gets 403 on every route, and the refusals are audited as denied`, async () => {
      const before = await prisma.backupRun.count();
      for (const route of ROUTES) {
        const res = await call(who, route);
        expect(res.status, `${route[0]} ${route[1]}`).toBe(403);
        expect(res.body).toMatchObject({ statusCode: 403, code: 'forbidden' });
      }
      expect(await prisma.backupRun.count()).toBe(before);
      const denied = await prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: who }, targetId: { contains: '/backups' } } });
      expect(denied).toBeGreaterThanOrEqual(ROUTES.length);
    });
  }

  it('the HR officer (a test fixture with no backup permission) is refused too', async () => {
    expect((await call(t.fixtures.HR, ROUTES[0])).status).toBe(403);
    expect((await call(t.fixtures.HR, ROUTES[1])).status).toBe(403);
  });

  it('nobody signed in gets 401 on every route', async () => {
    for (const route of ROUTES) {
      const res = await call(null, route);
      expect(res.status, `${route[0]} ${route[1]}`).toBe(401);
      expect(res.body).toMatchObject({ statusCode: 401, code: 'unauthenticated' });
    }
  });

  it('no route can download a backup, show the key or list a file: the controller has exactly the four routes above', () => {
    const routes = Reflect.ownKeys(BackupController.prototype).filter((name) => name !== 'constructor');
    expect(routes.sort()).toEqual(['record', 'run', 'status', 'verify']);
  });

  it('GET on a route that does not exist is 404 for a person who may see the status (no download, no key, no list)', async () => {
    for (const url of ['/backups', '/backups/key', '/backups/download', '/backups/files', '/backups/runs', '/backups/restore-tests', '/backups/status/extra', '/backups/%2e%2e', '/backups/..%2f..%2fetc']) {
      const res = await t.as(DIRECTOR).get(`${API}${url}`);
      expect([404, 403, 400], url).toContain(res.status);
      expect(res.status, url).not.toBe(200);
      expectNoSecret(url, res.text);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- 10. hostile input

describe('M12 backup routes: hostile input is a 400 (or 404/413), never a 500', () => {
  it('POST /backups/restore-tests refuses a bad body with 400 and writes nothing', async () => {
    const before = await prisma.backupRestoreTest.count();
    const good = { ok: true, durationMin: 5, note: NOTE };
    const bodies: Array<[string, unknown]> = [
      ['empty', {}],
      ['no note', { ok: true, durationMin: 5 }],
      ['note too short', { ...good, note: 'ab' }],
      ['note of spaces', { ...good, note: '     ' }],
      ['note too long', { ...good, note: 'x'.repeat(501) }],
      ['note with a line break', { ...good, note: 'first line\nsecond line' }],
      ['note with a control character', { ...good, note: `bad${String.fromCharCode(7)}bell` }],
      ['note with a bidirectional mark', { ...good, note: `abc${String.fromCharCode(0x202e)}def` }],
      ['note is a number', { ...good, note: 12345 }],
      ['note is an object', { ...good, note: { $gt: '' } }],
      ['ok as text', { ...good, ok: 'true' }],
      ['ok missing', { durationMin: 5, note: NOTE }],
      ['negative minutes', { ...good, durationMin: -1 }],
      ['601 minutes', { ...good, durationMin: 601 }],
      ['fractional minutes', { ...good, durationMin: 1.5 }],
      ['minutes as text', { ...good, durationMin: '5' }],
      ['minutes null', { ...good, durationMin: null }],
      ['runId not a uuid', { ...good, runId: 'x' }],
      ['runId an injection', { ...good, runId: "'; DROP TABLE backup_runs;--" }],
      ['runId a number', { ...good, runId: 7 }],
      ['stray checks field', { ...good, checks: { decrypted: true } }],
      ['stray path field', { ...good, path: 'D:/x' }],
      ['an array', [good]],
      ['a string', 'just text'],
      ['null', null],
      ['a number', 42],
    ];
    for (const [label, body] of bodies) {
      const res = await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).set('Content-Type', 'application/json').send(JSON.stringify(body));
      expect(res.status, label).toBeLessThan(500);
      expect([400, 404, 413], `${label} gave ${res.status}`).toContain(res.status);
    }
    expect(await prisma.backupRestoreTest.count()).toBe(before);
  });

  it('POST /backups/run and /verify take no body: a field, an array or a string is a 400 and starts nothing', async () => {
    const before = await prisma.backupRun.count();
    for (const body of [{ force: true }, { kind: 'monthly' }, [1], 'x', { path: 'C:/x' }]) {
      for (const url of ['/backups/run', '/backups/restore-tests/verify']) {
        const res = await t.as(DIRECTOR).post(`${API}${url}`).set('Content-Type', 'application/json').send(JSON.stringify(body));
        expect(res.status, `${url} ${JSON.stringify(body)}`).toBe(400);
      }
    }
    expect(await prisma.backupRun.count()).toBe(before);
  });

  it('malformed JSON, a huge body, odd query strings and odd methods never give a 500', async () => {
    const odd = await Promise.all([
      t.as(DIRECTOR).post(`${API}/backups/restore-tests`).set('Content-Type', 'application/json').send('{ "ok": tru'),
      t.as(DIRECTOR).post(`${API}/backups/restore-tests`).set('Content-Type', 'application/json').send(JSON.stringify({ ok: true, durationMin: 1, note: 'y'.repeat(2_000_000) })),
      t.as(DIRECTOR).get(`${API}/backups/status?x[]=1&x[y]=2&__proto__[a]=b&limit=-1`),
      t.as(DIRECTOR).get(`${API}/backups/status?${'a=1&'.repeat(500)}`),
      t.as(DIRECTOR).delete(`${API}/backups/status`),
      t.as(DIRECTOR).put(`${API}/backups/run`).send({}),
      t.as(DIRECTOR).patch(`${API}/backups/restore-tests`).send({}),
      t.as(DIRECTOR).get(`${API}/backups/status`).set('Accept', 'text/html'),
    ]);
    for (const res of odd) expect(res.status).toBeLessThan(500);
    expect(odd[2].status).toBe(200);
    expect(odd[0].status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 11. jobs

describe('M12 backup jobs: on the one JobRunner, armed only with background work and BACKUP_ENABLED', () => {
  it('registers the three job types and arms nothing when background work is off (as in every test)', () => {
    const registered: string[] = [];
    const scheduled: Array<{ type: string; key: string }> = [];
    const fake = {
      register: (type: string) => void registered.push(type),
      scheduleOnce: async (type: string, key: string) => {
        scheduled.push({ type, key });
        return true;
      },
    } as unknown as JobRunner;
    const quiet = new BackupJobs(fake, t.clock as Clock, env, backups, tester);
    quiet.onModuleInit();
    quiet.onApplicationBootstrap();
    expect(registered).toEqual(['backup.nightly', 'backup.manual', 'backup.restore_test']);
    expect(env.OUTBOX_DISPATCH_INTERVAL_MS).toBe(0);
    expect([quiet.armed, scheduled.length]).toEqual([false, 0]);
    quiet.onModuleDestroy();
  });

  for (const [label, override, expected] of [
    ['background work on, backups on', { OUTBOX_DISPATCH_INTERVAL_MS: 5000, BACKUP_ENABLED: true }, true],
    ['background work on, backups OFF', { OUTBOX_DISPATCH_INTERVAL_MS: 5000, BACKUP_ENABLED: false }, false],
    ['background work off, backups on', { OUTBOX_DISPATCH_INTERVAL_MS: 0, BACKUP_ENABLED: true }, false],
  ] as const) {
    it(`${label}: the hourly timer ${expected ? 'is armed and creates the jobs' : 'is NOT armed and creates nothing'}`, async () => {
      const scheduled: string[] = [];
      const fake = {
        register: () => undefined,
        scheduleOnce: async (type: string) => {
          scheduled.push(type);
          return true;
        },
      } as unknown as JobRunner;
      const useEnv = { ...env, ...override } as Env;
      expect(backupJobsArmed(useEnv)).toBe(expected);
      const jobsService = new BackupJobs(fake, t.clock as Clock, useEnv, makeService({ env: override }), makeTester({ env: override }));
      jobsService.onApplicationBootstrap();
      await new Promise((r) => setTimeout(r, 300));
      expect(jobsService.armed).toBe(expected);
      expect(scheduled.includes('backup.nightly')).toBe(expected);
      jobsService.onModuleDestroy();
      expect(jobsService.armed).toBe(false);
    });
  }

  it('ensureScheduled makes today\'s nightly job (02:00 Pakistan time) and this month\'s restore check once, on the real runner', async () => {
    const real = new BackupJobs(jobs, t.clock as Clock, env, backups, tester);
    expect(await real.ensureScheduled()).toBe(2);
    expect(await real.ensureScheduled()).toBe(0);
    const rows = await prisma.scheduledJob.findMany({ where: { type: { in: ['backup.nightly', 'backup.restore_test'] }, dedupeKey: { not: { contains: 'manual' } } } });
    const nightly = rows.find((r) => r.type === 'backup.nightly')!;
    const month = rows.find((r) => r.type === 'backup.restore_test')!;
    expect(nightly.dedupeKey).toMatch(/^backup\.nightly:\d{4}-\d{2}-\d{2}$/);
    expect(nightly.runAt.getUTCMinutes()).toBe(0);
    expect((nightly.runAt.getUTCHours() + 5) % 24).toBe(2); // 02:00 Pakistan time
    expect(month.dedupeKey).toMatch(/^backup\.restore_test:\d{4}-\d{2}$/);
    expect((month.runAt.getUTCHours() + 5) % 24).toBe(3);
    // park both so the job runner does not run them while the tests go on (the handlers are called directly below)
    await prisma.scheduledJob.updateMany({ where: { id: { in: [nightly.id, month.id] } }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
    // backups off: nothing is created
    const off = new BackupJobs(jobs, t.clock as Clock, { ...env, BACKUP_ENABLED: false } as Env, makeService({ env: { BACKUP_ENABLED: false } }), makeTester({ env: { BACKUP_ENABLED: false } }));
    expect(await off.ensureScheduled()).toBe(0);
  });

  it('the nightly handler makes one scheduled run for the day (no person behind it), a second call the same day starts nothing', async () => {
    const outcome = await backups.runScheduled();
    expect(outcome).toMatchObject({ ok: true });
    const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome!.runId } });
    expect(row).toMatchObject({ trigger: 'scheduled', triggeredBy: null, status: 'succeeded' });
    expect(row.dedupeKey).toMatch(/^backup\.nightly:\d{4}-\d{2}-\d{2}$/);
    expect(await backups.runScheduled()).toBeNull();
    const events = await prisma.outboxEvent.findMany({ where: { type: 'backup.completed' }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(events[0].actor).toBe('system');
  });

  it('the nightly job asks the runner to try again (it throws) while another backup is running, and does not throw for a backup that fails', async () => {
    // a backup is going; on a day that has no nightly run yet the nightly job is refused with 409, which makes the job runner try again
    const running = await backups.begin('manual', await actorOf(DIRECTOR));
    t.clock.set(new Date('2026-03-24T09:00:00Z'));
    try {
      await expect(backups.runScheduled()).rejects.toMatchObject({ response: { statusCode: 409, code: 'backup_running' } });
    } finally {
      t.clock.reset();
    }
    await backups.execute(running.run, 'daily', DIRECTOR);
    const mem = new MemoryTarget('mem-nightly-fail');
    const dump = new FakeDump();
    dump.mode = 'fail';
    t.clock.set(new Date('2026-03-22T21:00:00Z'));
    try {
      const service = makeService({ target: mem, dump });
      const result = await service.runScheduled();
      expect(result).toMatchObject({ ok: false, status: 'failed' });
    } finally {
      t.clock.reset();
    }
  });

  it('a manual job whose row is not running any more (or is not a manual run) is left alone', async () => {
    expect(await backups.handleManualJob({ runId: randomUUID() })).toBeNull();
    expect(await backups.handleManualJob({ runId: 'not a uuid' })).toBeNull();
    expect(await backups.handleManualJob({})).toBeNull();
    expect(await backups.handleManualJob({ runId: { $gt: '' } })).toBeNull();
    const done = await prisma.backupRun.findFirstOrThrow({ where: { status: 'succeeded', trigger: 'manual', target: 'local' } });
    expect(await backups.handleManualJob({ runId: done.id })).toBeNull();
    const nightly = await prisma.backupRun.findFirstOrThrow({ where: { trigger: 'scheduled', target: 'local' } });
    expect(await backups.handleManualJob({ runId: nightly.id })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------- 12. polled route

describe('M12 backup status is polled: it is not recorded and never keeps a session alive (RECONCILIATION A.9, B12)', () => {
  it('the route is marked: not recorded, and it counts as activity never', () => {
    const handler = BackupController.prototype.status;
    expect(Reflect.getMetadata(NOT_RECORDED, handler)).toBe(true);
    const when = Reflect.getMetadata(SESSION_ACTIVITY, handler) as (request: unknown) => boolean;
    expect(typeof when).toBe('function');
    expect(when({})).toBe(false);
    for (const other of ['run', 'record', 'verify'] as const) expect(Reflect.getMetadata(SESSION_ACTIVITY, BackupController.prototype[other])).toBeUndefined();
  });

  it('a poll writes no activity record', async () => {
    const me = await actorOf(DIRECTOR);
    await new Promise((resolve) => setTimeout(resolve, 500)); // records of the requests before are written a moment after the answer
    const before = await prisma.activityEvent.count({ where: { employeeId: me.id } });
    for (let i = 0; i < 3; i++) await t.as(DIRECTOR).get(`${API}/backups/status`).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await prisma.activityEvent.count({ where: { employeeId: me.id } })).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------------------------- 13. the real programs

const realTools = findPgTool(PG_BIN, 'pg_dump');
const realRestore = realTools ? findPgTool(PG_BIN, 'pg_restore', dirname(realTools)) : null;
if (!realTools || !realRestore) console.warn('SKIPPED: the real pg_dump / pg_restore were not found (set BACKUP_PG_DUMP_PATH to the PostgreSQL bin folder, for example D:/PostgreSQL/17/bin); the integration test with the real dump does not run');

describe.skipIf(!realTools || !realRestore)('M12 backup with the REAL pg_dump and pg_restore (aceva_test dumped into the encrypted folder)', () => {
  let tools: PgToolsRunner;
  let run: BackupRun;

  it('the real dump of the configured database is stored encrypted, and the database password never leaves the child process', async () => {
    tools = new PgToolsRunner(env);
    const service = makeService({ dump: tools });
    const logs = captureLogs();
    try {
      const outcome = await service.run('daily', 'manual', await actorOf(DIRECTOR));
      expect(outcome.ok, 'the real backup should succeed').toBe(true);
      run = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      expect(run.status).toBe('succeeded');
      expect(run.pgDumpVersion).toMatch(/^17\./);
      const newestMigration = readdirSync(resolve(__dirname, '..', 'prisma', 'migrations')).filter((name) => /^\d{14}_/.test(name)).sort().at(-1);
      expect(run.schemaMigration).toBe(newestMigration);
      expect(Number(run.dbBytes)).toBeGreaterThan(20_000);
      // the stored copy is a real PostgreSQL custom-format dump once decrypted
      const plain = await decryptFile(pathOf(run.dbRef!));
      expect(plain.subarray(0, 5).toString('ascii')).toBe('PGDMP');
      expect(readFileSync(pathOf(run.dbRef!)).subarray(0, 5).toString('ascii')).toBe('ACVBK');
      expect(sha256File(pathOf(run.dbRef!))).toBe(run.dbSha256);
      // no secret in the row, the manifest, any log line or the events
      expectNoSecret('the run row', run);
      expectNoSecret('the manifest', readFileSync(pathOf(run.manifestRef!), 'utf8'));
      for (const line of logs.lines()) for (const secret of secretTexts()) expect(line.includes(secret)).toBe(false);
    } finally {
      logs.restore();
    }
  }, 120_000);

  it('the real pg_restore --list reads the decrypted dump from a pipe: the table list has the core tables and the check passes', async () => {
    const real = makeTester({ lister: tools });
    const outcome = (await real.verify({ runId: run.id }))!;
    expect(outcome, 'the real restore check').toMatchObject({ ok: true, failures: [], missingTables: [] });
    expect(outcome.checks.tocEntries).toBeGreaterThan(200);
    expect(outcome.checks).toMatchObject({ decrypted: true, sha256: true, filesVerified: true });
    const row = await prisma.backupRestoreTest.findFirstOrThrow({ where: { runId: run.id } });
    expect((row.checks as { tocEntries: number }).tocEntries).toBe(outcome.checks.tocEntries);
  }, 120_000);

  it('one flipped byte in the real dump is found by the real check (the whole stream is read even when pg_restore stops early)', async () => {
    flipByte(pathOf(run.dbRef!), 0.9);
    const real = makeTester({ lister: tools });
    const outcome = (await real.verify({ runId: run.id }))!;
    expect(outcome.ok).toBe(false);
    expect(outcome.failures).toEqual(expect.arrayContaining(['db_checksum', 'db_decrypt']));
  }, 120_000);

  it('a program that is not there is a clean failure of the backup, with no secret in it', async () => {
    const missing = new PgToolsRunner({ ...env, BACKUP_PG_DUMP_PATH: 'D:/no-such-folder/pg_dump.exe', BACKUP_PG_RESTORE_PATH: 'D:/no-such-folder/pg_restore.exe' } as Env);
    const mem = new MemoryTarget('mem-nobinary');
    t.clock.set(new Date('2026-03-23T09:00:00Z'));
    try {
      const outcome = await makeService({ target: mem, dump: missing }).run('daily', 'manual', await actorOf(DIRECTOR));
      expect(outcome.ok).toBe(false);
      const row = await prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
      expect(row.error).toMatch(/pg_dump was not found/);
      expectNoSecret('the row', row);
      await expect(missing.list((async function* () { yield Buffer.from('x'); })())).rejects.toMatchObject({ code: 'binary_not_found' });
    } finally {
      t.clock.reset();
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- 14. the idle rule (LAST: it moves the clock and ends sessions)

describe('M12 backup status never keeps a session alive: a session that only polls is ended after 30 minutes', () => {
  const MINUTE = 60_000;

  // Start at 9 AM Pakistan time: everyone is signed out at 2 AM, so a run just before that must not cross it.
  beforeEach(() => {
    const nine = new Date(t.clock.now());
    nine.setUTCHours(28, 0, 0, 0);
    t.clock.set(nine);
  });

  it('only polling: 31 minutes after the last real use the session is over; a session that really used the app 11 minutes ago is not', async () => {
    const poller = await t.signIn(DIRECTOR);
    const user = await t.signIn(CTO);
    t.clock.advance(20 * MINUTE);
    expect((await poller.get(`${API}/backups/status`)).status).toBe(200); // polled: does not count as use
    expect((await user.get(`${API}/auth/me`)).status).toBe(200); // a real request: counts
    t.clock.advance(11 * MINUTE);
    expect((await poller.get(`${API}/auth/me`)).status).toBe(401);
    expect((await user.get(`${API}/auth/me`)).status).toBe(200);
  });

  it('a Backups screen that polls every minute for 40 minutes still times out', async () => {
    const poller = await t.signIn(DIRECTOR);
    let status = 200;
    for (let minute = 1; minute <= 40 && status === 200; minute++) {
      t.clock.advance(MINUTE);
      status = (await poller.get(`${API}/backups/status`)).status;
    }
    expect(status).toBe(401);
  });
});
