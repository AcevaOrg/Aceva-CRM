import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageError, parseArgs, restoreArgs, runCli } from '../scripts/backup-restore';
import { archiveManifestSha256, packFiles } from '../src/backup/backup-archive';
import { decryptChunks, encryptStream, keyIdOf, newCryptoStats, DEFAULT_CHUNK_BYTES } from '../src/backup/backup-crypto';
import { listStorageFiles } from '../src/backup/backup-files';
import { LocalBackupTarget } from '../src/backup/local-backup-target';
import { feedProgram } from '../src/backup/pg-feed';
import { runPgDump } from '../src/backup/pg-dump.runner';
import { findPgTool } from '../src/backup/pg-tool-path';
import { buildManifest, serializeManifest } from '../src/backup/rules/backup-manifest';
import { backupObjectKey } from '../src/backup/rules/backup-rules';
import { testDatabaseUrl } from './helpers/env';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12: the restore script `scripts/backup-restore.ts` (design 5.2, docs/RESTORE.md), run as a person would run it, against a REAL
 * encrypted copy of `aceva_test` made with the real `pg_dump` (skipped with a message when PostgreSQL's programs are not found).
 *
 * Covered: list, verify (right key, no key, a bad key, another key, a damaged copy), extract (the dump and the files come out byte for byte,
 * an output folder that is not empty or is on drive C: is refused), the restore refusals (never the configured database, never a database
 * that does not look like a scratch database, never a system database), pg_restore reading the decrypted dump from a pipe in restore mode,
 * and REAL restores. The role `aceva_app` may not create databases, so the real restores use the disposable test database itself (it is
 * emptied, restored from the copy, and rebuilt after this file): into an empty database every table, row, trigger and constraint comes back;
 * over a database with tables only with --i-know; and a restore that cannot finish changes nothing (one transaction).
 * No file is deleted: every folder is made under the temporary folder (D:) and left there.
 */
const PG_BIN = 'D:/PostgreSQL/17/bin';
const pgDump = findPgTool(PG_BIN, 'pg_dump');
const pgRestore = findPgTool(PG_BIN, 'pg_restore');
if (!pgDump || !pgRestore) console.warn('SKIPPED: pg_dump / pg_restore were not found; the restore script tests do not run (set PG_BIN in this file to the PostgreSQL bin folder)');

const KEY = randomBytes(32);
const KEY_B64 = KEY.toString('base64');
const OTHER_KEY_B64 = randomBytes(32).toString('base64');
let BASE = '';
let COPY = ''; // the backup folder
let STORAGE = ''; // the files that were backed up
let RUN_REF = '';
let DB_REF = '';
const url = (): string => testDatabaseUrl();

interface Run {
  code: number;
  lines: string[];
  text: string;
}

async function cli(args: string[], env: Record<string, string | undefined> = {}): Promise<Run> {
  const lines: string[] = [];
  const code = await runCli(args, {
    out: (line) => void lines.push(line),
    env: { BACKUP_ENCRYPTION_KEY: KEY_B64, DATABASE_URL: url(), BACKUP_PG_RESTORE_PATH: PG_BIN, ...env } as NodeJS.ProcessEnv,
  });
  return { code, lines, text: lines.join('\n') };
}

function noSecret(run: Run): void {
  for (const secret of [KEY_B64, KEY.toString('hex'), OTHER_KEY_B64, 'local-only-db-password']) expect(run.text.includes(secret), 'the script printed a secret').toBe(false);
}

/** Makes one real copy of aceva_test (database dump and a small files folder) in a backup folder, the way the service does. */
async function makeCopy(root: string, storage: string): Promise<{ runRef: string; dbRef: string; filesRef: string }> {
  const target = new LocalBackupTarget({ rootDir: root });
  const runId = randomUUID();
  const startedAt = new Date();
  const dbRef = backupObjectKey('db', runId, startedAt);
  const filesRef = backupObjectKey('files', runId, startedAt);
  const manifestRef = backupObjectKey('manifest', runId, startedAt);
  const dbStats = newCryptoStats();
  const dump = runPgDump({ databaseUrl: url(), binaryPath: pgDump! });
  const dbPut = await target.put(dbRef, encryptStream(dump.stream, KEY, { stats: dbStats }));
  await dump.done;
  const packed = packFiles(listStorageFiles(storage));
  const filesStats = newCryptoStats();
  const filesPut = await target.put(filesRef, encryptStream(packed.chunks, KEY, { stats: filesStats }));
  const archive = packed.manifest();
  const manifest = buildManifest({
    runId,
    kind: 'daily',
    trigger: 'manual',
    createdAt: startedAt,
    keyId: keyIdOf(KEY),
    keyLabel: 'cli1',
    chunkBytes: DEFAULT_CHUNK_BYTES,
    database: { objectKey: dbRef, bytes: dbPut.bytes, plainBytes: dbStats.plainBytes, sha256: dbPut.sha256, pgDumpVersion: '17.12', schemaMigration: '20261218120200_m12_backups' },
    files: { objectKey: filesRef, bytes: filesPut.bytes, plainBytes: filesStats.plainBytes, sha256: filesPut.sha256, count: archive.count, archiveSha256: archiveManifestSha256(archive) },
    audit: { headSeq: null, headHash: null },
  });
  await target.put(manifestRef, Readable.from([Buffer.from(serializeManifest(manifest), 'utf8')], { objectMode: false }));
  return { runRef: runId.replace(/-/g, '').slice(0, 8), dbRef, filesRef };
}

const pathOf = (root: string, key: string): string => join(root, ...key.split('/'));

beforeAll(async () => {
  BASE = mkdtempSync(join(tmpdir(), 'aceva-backup-cli-'));
  if (/^[cC]:/.test(resolve(BASE))) throw new Error('The backup tests write only under drive D:. Run them with TMP and TEMP set to D:/aceva-work/scratch/tmp');
  COPY = join(BASE, 'copies');
  STORAGE = join(BASE, 'storage');
  mkdirSync(join(STORAGE, 'documents'), { recursive: true });
  writeFileSync(join(STORAGE, 'documents', 'contract.pdf'), randomBytes(90_000));
  writeFileSync(join(STORAGE, 'photo.jpg'), randomBytes(3_000));
  if (pgDump && pgRestore) {
    const made = await makeCopy(COPY, STORAGE);
    RUN_REF = made.runRef;
    DB_REF = made.dbRef;
  }
}, 120_000);

afterAll(async () => {
  await resetTestDatabase();
}, 120_000);

describe('the restore script: reading the command line', () => {
  it('reads a command, values and flags, and refuses anything it does not know', () => {
    const parsed = parseArgs(['restore', '--dir', 'D:/x', '--database', 'aceva_restore_test', '--create', '--i-know']);
    expect(parsed.command).toBe('restore');
    expect(parsed.values.get('dir')).toBe('D:/x');
    expect(parsed.values.get('database')).toBe('aceva_restore_test');
    expect([...parsed.flags].sort()).toEqual(['create', 'i-know']);
    expect(parseArgs([]).command).toBe('help');
    expect(parseArgs(['--help']).command).toBe('help');
    for (const bad of [['explode'], ['verify', '--nope'], ['verify', 'stray'], ['verify', '--dir'], ['verify', '--dir', '--run'], ['verify', '--key', 'abc'], ['verify', '--BACKUP_ENCRYPTION_KEY=x']]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow(UsageError);
    }
  });

  it('the key can NOT be given on the command line (no such option)', () => {
    expect(() => parseArgs(['verify', '--dir', 'D:/x', '--key', KEY_B64])).toThrow(/Unknown option/);
  });
});

describe('the restore script: usage errors never need the copy', () => {
  it('help prints the usage and exits 0; an unknown command or a missing folder exits 2', async () => {
    const help = await cli(['--help']);
    expect([help.code, help.text]).toEqual([0, expect.stringContaining('Usage: npx tsx scripts/backup-restore.ts')]);
    expect((await cli(['explode'])).code).toBe(2);
    expect((await cli(['list'])).text).toMatch(/--dir <backup folder> is needed/);
    expect((await cli(['list', '--dir', join(BASE, 'no-such-folder')])).code).toBe(2);
  });
});

describe.skipIf(!pgDump || !pgRestore)('the restore script with a real copy of aceva_test', () => {
  it('list shows the copy (reference, day, kind) and needs no key', async () => {
    const run = await cli(['list', '--dir', COPY], { BACKUP_ENCRYPTION_KEY: undefined });
    expect(run.code).toBe(0);
    expect(run.text).toContain('Copies in the folder (newest first): 1');
    expect(run.text).toContain(RUN_REF);
    expect(run.text).toMatch(/daily\s+manual/);
    noSecret(run);
  });

  it('verify with the right key passes every check and exits 0; no secret is printed', async () => {
    const run = await cli(['verify', '--dir', COPY]);
    expect(run.code, run.text).toBe(0);
    expect(run.text).toContain(`Copy ${RUN_REF}`);
    expect(run.lines.filter((l) => l.includes('FAILED'))).toEqual([]);
    expect(run.lines.filter((l) => l.startsWith('  OK')).length).toBe(6);
    expect(run.text).toMatch(/the dump can be listed and holds the core tables \(\d{3,} entries\)/);
    expect(run.text).toContain('every uploaded file (2) is in the files copy');
    expect(run.text).toContain('The copy is good');
    noSecret(run);
    // choosing the copy by its reference works, a wrong reference is a usage error
    expect((await cli(['verify', '--dir', COPY, '--run', RUN_REF])).code).toBe(0);
    expect((await cli(['verify', '--dir', COPY, '--run', 'abcdef12'])).code).toBe(2);
    expect((await cli(['verify', '--dir', COPY, '--run', '../../x'])).code).toBe(2);
  });

  it('no key, a key that is not a key, and another key: nothing is checked, nothing is printed about the key', async () => {
    const none = await cli(['verify', '--dir', COPY], { BACKUP_ENCRYPTION_KEY: undefined });
    expect(none.code).toBe(2);
    expect(none.text).toMatch(/key is missing/);
    const bad = await cli(['verify', '--dir', COPY], { BACKUP_ENCRYPTION_KEY: 'not a key' });
    expect(bad.code).toBe(2);
    expect(bad.text).not.toContain('not a key');
    const other = await cli(['verify', '--dir', COPY], { BACKUP_ENCRYPTION_KEY: OTHER_KEY_B64 });
    expect(other.code).toBe(1);
    expect(other.text).toMatch(/made with another key/);
    expect(other.text).toContain(keyIdOf(KEY)); // the fingerprint is public; the key is not
    for (const run of [none, bad, other]) noSecret(run);
  });

  it('extract writes the decrypted dump and the uploaded files exactly, into an empty folder only', async () => {
    const out = join(BASE, 'extracted');
    const run = await cli(['extract', '--dir', COPY, '--out', out]);
    expect(run.code, run.text).toBe(0);
    const dump = readFileSync(join(out, 'aceva.pgdump'));
    expect(dump.subarray(0, 5).toString('ascii')).toBe('PGDMP');
    const chunks: Buffer[] = [];
    for await (const piece of decryptChunks(Readable.from([readFileSync(pathOf(COPY, DB_REF))], { objectMode: false }), KEY)) chunks.push(piece);
    expect(dump.equals(Buffer.concat(chunks))).toBe(true);
    expect(readFileSync(join(out, 'files', 'photo.jpg')).equals(readFileSync(join(STORAGE, 'photo.jpg')))).toBe(true);
    expect(readFileSync(join(out, 'files', 'documents', 'contract.pdf')).equals(readFileSync(join(STORAGE, 'documents', 'contract.pdf')))).toBe(true);
    expect(run.text).toContain('UNENCRYPTED');
    noSecret(run);
    // a second time into the same folder, and into a folder on drive C:, are refused before anything is read
    const again = await cli(['extract', '--dir', COPY, '--out', out]);
    expect([again.code, again.text]).toEqual([2, expect.stringContaining('not empty')]);
    if (process.platform === 'win32') {
      const onC = await cli(['extract', '--dir', COPY, '--out', 'C:/aceva-cli-out-must-not-exist']);
      expect([onC.code, onC.text]).toEqual([2, expect.stringContaining('drive C:')]);
      expect(existsSync('C:/aceva-cli-out-must-not-exist')).toBe(false);
    }
    expect((await cli(['extract', '--dir', COPY])).text).toMatch(/--out <folder> is needed/);
  });

  it('restore refuses the configured database, a name that does not look like a scratch database and a system database, before it reads anything', async () => {
    const configured = new URL(url()).pathname.slice(1);
    const cases: Array<[string[], RegExp]> = [
      [['restore', '--dir', COPY], /--database <name> is needed/],
      [['restore', '--dir', COPY, '--database', configured], /CONFIGURED database/],
      [['restore', '--dir', COPY, '--database', 'customers'], /"restore", "scratch" or "test"/],
      [['restore', '--dir', COPY, '--database', 'postgres', '--i-know'], /system database/],
      [['restore', '--dir', COPY, '--database', 'template1', '--i-know'], /system database/],
      [['restore', '--dir', COPY, '--database', 'Bad-Name; DROP DATABASE x'], /lower-case letters/],
      [['restore', '--dir', COPY, '--database', 'aceva_restore_test', '--host', ''], /Say where the database server is|needs a value/],
    ];
    for (const [args, expected] of cases) {
      const run = await cli(args);
      expect(run.code, args.join(' ')).toBe(2);
      expect(run.text, args.join(' ')).toMatch(expected);
      expect(run.text.includes('Step 1'), 'nothing was read').toBe(false);
      noSecret(run);
    }
    // the configured database is allowed only with --i-know; here the program then stops at "already has tables", not at the name
    const iKnow = await cli(['restore', '--dir', COPY, '--database', configured, '--i-know', '--pg-bin', PG_BIN, '--host', '127.0.0.1', '--port', '1']);
    expect(iKnow.text).not.toMatch(/CONFIGURED database/);
  });

  it('restore into a database that does not exist is a clear message (no secret), not a crash, and writes nothing', async () => {
    const run = await cli(['restore', '--dir', COPY, '--database', 'aceva_restore_test_missing']);
    expect(run.code, run.text).toBe(2);
    expect(run.text).toMatch(/does not exist|Could not connect/);
    expect(run.text).toMatch(/Step 1/); // the copy was checked first
    noSecret(run);
  }, 60_000);

  it('a damaged copy fails verify, extract and restore: exit 1, "did NOT pass", nothing written', async () => {
    const bad = join(BASE, 'damaged');
    const made = await makeCopy(bad, STORAGE);
    const path = pathOf(bad, made.dbRef);
    const bytes = readFileSync(path);
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    writeFileSync(path, bytes);
    const out = join(BASE, 'extracted-damaged');
    for (const args of [['verify', '--dir', bad], ['extract', '--dir', bad, '--out', out], ['restore', '--dir', bad, '--database', 'aceva_restore_test_missing']]) {
      const run = await cli(args);
      expect(run.code, args.join(' ')).toBe(1);
      expect(run.text).toContain('did NOT pass');
      expect(run.lines.some((l) => l.includes('FAILED'))).toBe(true);
      noSecret(run);
    }
    expect(existsSync(out)).toBe(false);
    // the files copy damaged instead
    const bad2 = join(BASE, 'damaged-files');
    const made2 = await makeCopy(bad2, STORAGE);
    const filesPath = pathOf(bad2, made2.filesRef);
    const fileBytes = readFileSync(filesPath);
    fileBytes[Math.floor(fileBytes.length * 0.3)] ^= 0xff;
    writeFileSync(filesPath, fileBytes);
    const run2 = await cli(['verify', '--dir', bad2]);
    expect(run2.code).toBe(1);
    expect(run2.text).toMatch(/FAILED\s+every uploaded file/);
  }, 120_000);

  it('a folder without manifests, and a folder with a file that is not a manifest, are told apart', async () => {
    const empty = join(BASE, 'empty-copies');
    mkdirSync(join(empty, 'manifest'), { recursive: true });
    const none = await cli(['verify', '--dir', empty]);
    expect(none.code).toBe(2);
    expect(none.text).toMatch(/no backup copy in this folder/);
    writeFileSync(join(empty, 'manifest', 'aceva-manifest-20261101T000000Z-deadbeef.json'), '{ "hello": 1 }');
    const junk = await cli(['list', '--dir', empty]);
    expect(junk.code).toBe(0);
    expect(junk.text).toMatch(/1 file\(s\) under manifest\/ are not readable manifests/);
    expect(junk.text).toContain('Copies in the folder (newest first): 0');
  });

  it('pg_restore reads the decrypted dump from a pipe in RESTORE mode too (script on the output, so no database is written)', async () => {
    const result = await feedProgram(decryptChunks(Readable.from([readFileSync(pathOf(COPY, DB_REF))], { objectMode: false }), KEY), {
      binaryPath: pgRestore!,
      args: ['--no-owner', '--no-privileges', '-f', '-'],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/CREATE TABLE public\.employees/);
    expect(result.stdout).toMatch(/CREATE TABLE public\.backup_runs/);
    expect(readdirSync(COPY).sort()).toEqual(['db', 'files', 'manifest']);
  }, 60_000);

  // LAST in this file: it writes into the disposable test database (emptied here, restored by the script, rebuilt after the file).
  describe('a REAL restore: the database is lost, and the script brings it back from the encrypted copy', () => {
    let rowsBefore: Record<string, string>;

    async function sql<T extends Record<string, unknown>>(text: string): Promise<T[]> {
      const client = new Client({ connectionString: url() });
      await client.connect();
      try {
        return (await client.query<T>(text)).rows;
      } finally {
        await client.end();
      }
    }

    /** Row counts of tables that the seed fills and that nothing changes during this file, and the number of tables and triggers. */
    async function picture(): Promise<Record<string, string>> {
      const out: Record<string, string> = {};
      for (const table of ['employees', 'roles', 'permissions', 'role_permissions', 'ledger_accounts', 'audit_log', '_prisma_migrations']) {
        out[table] = (await sql<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`))[0].n;
      }
      out.tables = (await sql<{ n: string }>("SELECT count(*)::text AS n FROM information_schema.tables WHERE table_schema = 'public'"))[0].n;
      out.triggers = (await sql<{ n: string }>("SELECT count(*)::text AS n FROM pg_trigger WHERE NOT tgisinternal"))[0].n;
      out.constraints = (await sql<{ n: string }>("SELECT count(*)::text AS n FROM pg_constraint WHERE connamespace = 'public'::regnamespace"))[0].n;
      return out;
    }

    it('restores into an EMPTY database: every table, row, trigger and constraint comes back', async () => {
      // the copy must be of the database as it is now
      const root = join(BASE, 'for-restore');
      const made = await makeCopy(root, STORAGE);
      rowsBefore = await picture();
      expect(Number(rowsBefore.employees)).toBeGreaterThan(5);
      // the disaster: an empty database, as a freshly created one is (only the empty "public" schema)
      await sql('DROP SCHEMA public CASCADE');
      await sql('CREATE SCHEMA public');
      const configured = new URL(url()).pathname.slice(1);
      const run = await cli(['restore', '--dir', root, '--run', made.runRef, '--database', configured, '--i-know']);
      expect(run.code, run.text).toBe(0);
      expect(run.text).toContain(`employees: ${rowsBefore.employees}, audit log rows: ${rowsBefore.audit_log}`);
      expect(await picture()).toEqual(rowsBefore);
      // the protections are back with the data: a row of the audit log cannot be removed
      await sql("INSERT INTO audit_log (id, action, target_type) VALUES (gen_random_uuid(), 'test.restore.probe', 'probe')");
      await expect(sql("DELETE FROM audit_log WHERE action = 'test.restore.probe'")).rejects.toThrow();
      noSecret(run);
    }, 180_000);

    it('over a database that already has tables: refused without --i-know; with it, everything is replaced', async () => {
      const root = join(BASE, 'for-restore-over');
      const made = await makeCopy(root, STORAGE);
      const before = await picture();
      const configured = new URL(url()).pathname.slice(1);
      const refused = await cli(['restore', '--dir', root, '--run', made.runRef, '--database', configured]);
      expect([refused.code, refused.text]).toEqual([2, expect.stringContaining('CONFIGURED database')]);
      // a change made after the copy is gone after the restore (the database is the copy again)
      await sql("INSERT INTO audit_log (id, action, target_type) VALUES (gen_random_uuid(), 'test.restore.after_copy', 'probe')");
      const run = await cli(['restore', '--dir', root, '--run', made.runRef, '--database', configured, '--i-know']);
      expect(run.code, run.text).toBe(0);
      expect(await picture()).toEqual(before);
      expect((await sql<{ n: string }>("SELECT count(*)::text AS n FROM audit_log WHERE action = 'test.restore.after_copy'"))[0].n).toBe('0');
      noSecret(run);
    }, 180_000);

    it('a restore that cannot be completed changes NOTHING (one transaction): no half-emptied database', async () => {
      const root = join(BASE, 'for-restore-blocked');
      const made = await makeCopy(root, STORAGE);
      const configured = new URL(url()).pathname.slice(1);
      // something the dump does not know and that depends on a table of the dump: the old table cannot be dropped
      await sql('CREATE VIEW restore_blocker AS SELECT id FROM employees');
      const before = await picture();
      const run = await cli(['restore', '--dir', root, '--run', made.runRef, '--database', configured, '--i-know']);
      expect(run.code, run.text).toBe(1);
      expect(run.text).toContain('NOTHING in the database');
      expect(await picture()).toEqual(before);
      expect((await sql<{ n: string }>('SELECT count(*)::text AS n FROM restore_blocker'))[0].n).toBe(before.employees);
      noSecret(run);
      await sql('DROP VIEW restore_blocker');
    }, 180_000);

    it('the pg_restore options: always one transaction; the old objects are dropped only when there are tables', () => {
      expect(restoreArgs(false, ['--dbname=x'])).toEqual(['--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error', '--dbname=x']);
      expect(restoreArgs(true, ['--dbname=x'])).toEqual(['--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error', '--clean', '--if-exists', '--dbname=x']);
    });
  });
});
