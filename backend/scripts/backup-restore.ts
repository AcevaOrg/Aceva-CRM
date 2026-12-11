/**
 * The restore script (Module 12). Works WITHOUT the running application: it needs only this folder, Node, the backup key and the
 * PostgreSQL programs. See docs/RESTORE.md for the plain-English procedure.
 *
 *   npx tsx scripts/backup-restore.ts <command> --dir <backup folder> [options]
 *
 * Commands
 *   list      Show the copies found in the folder (newest first). Reads the plain manifests only; needs no key.
 *   verify    Check a copy completely (checksums, every encrypted chunk, the table list of the dump, every file of the files copy).
 *             Writes nothing anywhere.
 *   extract   Verify, then write the decrypted dump (aceva.pgdump) and the uploaded files to --out. The output is NOT encrypted.
 *   restore   Verify, then restore the dump with pg_restore into the database named by --database (a scratch database by default).
 *
 * Options
 *   --dir <folder>        the backup folder (BACKUP_LOCAL_DIR of the server). Read only.
 *   --run <ref>           the copy to use: the 8 characters in its file names (shown by "list"). Default: the newest copy.
 *   --out <folder>        extract: an empty (or new) folder for the decrypted output. Never on drive C: unless --allow-system-drive.
 *   --database <name>     restore: the database to restore into. Must be named like a scratch database (it contains "restore", "scratch"
 *                         or "test") and must NOT be the configured database (DATABASE_URL), unless --i-know is given.
 *   --create              restore: create the database first, as UTF8 (needs the CREATEDB right; uses the createdb program)
 *   --host --port --user  restore: where the database is (default: taken from DATABASE_URL)
 *   --pg-bin <folder>     the PostgreSQL bin folder (default: BACKUP_PG_RESTORE_PATH, then the PATH)
 *   --i-know              allow restoring into the CONFIGURED database, or into a database that already has tables (a real disaster
 *                         recovery: the old objects are dropped and replaced, all in one transaction)
 *   --allow-system-drive  allow --out on drive C:
 *
 * The key is read from the environment variable BACKUP_ENCRYPTION_KEY and never from the command line. The database password comes from
 * PGPASSWORD or DATABASE_URL and goes to the child program's environment only. Nothing secret is ever printed.
 */
import { createWriteStream, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Client } from 'pg';
import { ArchiveError, unpackFiles, type ArchiveSink } from '../src/backup/backup-archive';
import { BackupCryptoError, decryptChunks, keyIdOf, parseBackupKey } from '../src/backup/backup-crypto';
import { BackupTargetError, type BackupTarget } from '../src/backup/backup-target';
import { LocalBackupTarget } from '../src/backup/local-backup-target';
import { feedProgram } from '../src/backup/pg-feed';
import { PgToolError, parseDatabaseUrl, scrubSecrets } from '../src/backup/pg-dump.runner';
import { findPgTool } from '../src/backup/pg-tool-path';
import { checkCopy } from '../src/backup/restore-check';
import type { RestoreLister } from '../src/backup/backup.tokens';
import { ManifestError, parseManifest, type BackupManifest, type RunRecord } from '../src/backup/rules/backup-manifest';
import { FAILURE_WORDS } from '../src/backup/rules/restore-verification';
import { pkDate } from '../src/common/pakistan-time';

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

const COMMANDS = ['list', 'verify', 'extract', 'restore', 'help'] as const;
type Command = (typeof COMMANDS)[number];
const VALUE_OPTIONS = ['dir', 'run', 'out', 'database', 'host', 'port', 'user', 'pg-bin'];
const FLAG_OPTIONS = ['create', 'i-know', 'allow-system-drive', 'help'];

export interface ParsedArgs {
  command: Command;
  values: Map<string, string>;
  flags: Set<string>;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const [first, ...rest] = argv;
  if (!first || first === '--help' || first === '-h') return { command: 'help', values: new Map(), flags: new Set() };
  if (!(COMMANDS as readonly string[]).includes(first)) throw new UsageError(`Unknown command "${first.slice(0, 40)}". Use list, verify, extract or restore (or --help).`);
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new UsageError(`Unexpected "${arg.slice(0, 40)}". Options start with two dashes.`);
    const name = arg.slice(2);
    if (FLAG_OPTIONS.includes(name)) {
      flags.add(name);
    } else if (VALUE_OPTIONS.includes(name)) {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`--${name} needs a value.`);
      values.set(name, value);
    } else {
      throw new UsageError(`Unknown option --${name.slice(0, 40)}.`);
    }
  }
  return { command: first as Command, values, flags };
}

export interface CliIo {
  out: (line: string) => void;
  env: NodeJS.ProcessEnv;
}

interface Copy {
  manifestRef: string;
  manifest: BackupManifest;
}

function recordFromManifest(m: BackupManifest): RunRecord {
  return {
    dbRef: m.database.objectKey,
    dbSha256: m.database.sha256,
    dbBytes: m.database.bytes,
    filesRef: m.files?.objectKey ?? null,
    filesSha256: m.files?.sha256 ?? null,
    filesBytes: m.files?.bytes ?? null,
    filesCount: m.counts.files,
    keyId: m.keyId,
    auditHeadSeq: m.audit.headSeq,
    auditHeadHash: m.audit.headHash,
  };
}

async function readManifestText(target: BackupTarget, key: string): Promise<string> {
  const parts: Buffer[] = [];
  for await (const piece of await target.get(key)) parts.push(Buffer.from(piece as Uint8Array));
  return Buffer.concat(parts).toString('utf8');
}

/** Every readable manifest in the folder, newest first. A file that is not a manifest is counted and left out. */
async function findCopies(target: BackupTarget): Promise<{ copies: Copy[]; unreadable: number }> {
  const items = await target.list('manifest/');
  const copies: Copy[] = [];
  let unreadable = 0;
  for (const item of items) {
    try {
      copies.push({ manifestRef: item.key, manifest: parseManifest(await readManifestText(target, item.key)) });
    } catch {
      unreadable += 1;
    }
  }
  copies.sort((a, b) => (a.manifest.createdAt < b.manifest.createdAt ? 1 : a.manifest.createdAt > b.manifest.createdAt ? -1 : 0));
  return { copies, unreadable };
}

function mb(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function describeCopy(copy: Copy): string {
  const m = copy.manifest;
  return `${m.runRef}  ${pkDate(new Date(m.createdAt))}  ${m.kind.padEnd(7)} ${m.trigger.padEnd(9)} database ${mb(m.database.bytes).padStart(9)}  files ${String(m.counts.files).padStart(5)} (${mb(m.files?.bytes ?? 0)})  key ${m.keyId.slice(0, 8)}`;
}

function chooseCopy(copies: Copy[], ref: string | undefined): Copy {
  if (copies.length === 0) throw new UsageError('There is no backup copy in this folder (no manifest found under manifest/). Check --dir.');
  if (ref === undefined) return copies[0];
  if (!/^[0-9a-f]{8}$/.test(ref)) throw new UsageError('--run is the 8 characters shown by "list" (letters a to f and digits).');
  const found = copies.find((copy) => copy.manifest.runRef === ref);
  if (!found) throw new UsageError(`No copy with the reference ${ref} in this folder. Run "list" to see them.`);
  return found;
}

function requireKey(env: NodeJS.ProcessEnv): Buffer {
  const text = env.BACKUP_ENCRYPTION_KEY;
  if (!text) throw new UsageError('The key is missing. Set BACKUP_ENCRYPTION_KEY in this window first (see docs/RESTORE.md). The key is never taken from the command line.');
  try {
    return parseBackupKey(text);
  } catch {
    throw new UsageError('BACKUP_ENCRYPTION_KEY is not a valid key (32 random bytes written as base64, or as 64 hexadecimal characters).');
  }
}

function restoreProgram(env: NodeJS.ProcessEnv, pgBin: string | undefined): string | null {
  return findPgTool(pgBin ?? env.BACKUP_PG_RESTORE_PATH ?? 'pg_restore', 'pg_restore', pgBin ?? null);
}

function listerFor(binary: string | null): RestoreLister {
  return {
    async list(plain) {
      if (!binary) throw new PgToolError('binary_not_found', 'pg_restore was not found');
      const result = await feedProgram(plain, { binaryPath: binary, args: ['--list'] });
      if (result.code !== 0) throw new PgToolError('failed', `pg_restore could not list the dump (exit code ${result.code})`);
      return result.stdout;
    },
  };
}

/** The checks, in plain English, one line each. Returns true when the copy is good. */
async function verifyCopy(io: CliIo, target: BackupTarget, copy: Copy, key: Buffer, pgBin: string | undefined): Promise<boolean> {
  const { out } = io;
  const binary = restoreProgram(io.env, pgBin);
  if (!binary) out('Note: pg_restore was not found, so the table list of the dump cannot be checked. Use --pg-bin <PostgreSQL bin folder>.');
  const result = await checkCopy({ target, key, run: recordFromManifest(copy.manifest), manifestRef: copy.manifestRef, lister: listerFor(binary) });
  const failed = new Set(result.failures);
  const line = (ok: boolean, text: string): void => out(`  ${ok ? 'OK    ' : 'FAILED'}  ${text}`);
  line(!failed.has('manifest_unreadable') && !failed.has('manifest_differs_from_run'), 'the manifest can be read and agrees with the copy');
  line(!failed.has('db_checksum'), 'the database copy has the checksum recorded for it');
  line(!failed.has('db_decrypt') && !failed.has('db_size'), `the database copy decrypts completely with this key (${result.checks.decrypted ? 'every chunk checked' : 'a chunk is damaged'})`);
  line(!failed.has('toc_unreadable') && !failed.has('toc_empty') && result.missingTables.length === 0, `the dump can be listed and holds the core tables (${result.tocEntries} entries)`);
  if (copy.manifest.files) {
    line(!failed.has('files_checksum'), 'the files copy has the checksum recorded for it');
    line(!failed.has('files_decrypt') && !failed.has('files_archive'), `every uploaded file (${copy.manifest.counts.files}) is in the files copy with the right SHA-256`);
  } else {
    out('  --      this copy has no files part');
  }
  if (!result.ok) {
    for (const code of result.failures) out(`  problem: ${FAILURE_WORDS[code]}`);
    if (result.missingTables.length > 0) out(`  problem: the dump does not list the core tables ${result.missingTables.join(', ')}`);
  }
  return result.ok;
}

// ---------- extract ----------

function assertOutFolder(out: string | undefined, allowSystemDrive: boolean): string {
  if (!out) throw new UsageError('--out <folder> is needed: an empty or new folder for the decrypted files.');
  const folder = resolve(out);
  if (process.platform === 'win32' && /^[cC]:/.test(folder) && !allowSystemDrive) {
    throw new UsageError('The output folder is on drive C:. Use another drive (decrypted data is not encrypted), or add --allow-system-drive if you are sure.');
  }
  if (existsSync(folder) && readdirSync(folder).length > 0) throw new UsageError('The output folder is not empty. Use an empty or new folder.');
  return folder;
}

/** Writes each archive entry into a folder, never outside it. The bytes are final only when the entry's SHA-256 matched (`close`). */
function directorySink(root: string): ArchiveSink {
  return {
    open(path) {
      const full = resolve(root, ...path.split('/'));
      const rel = relative(root, full);
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new ArchiveError('unsafe_path', 'Refused a file outside the output folder', path);
      mkdirSync(dirname(full), { recursive: true });
      const stream = createWriteStream(full, { flags: 'wx' });
      return {
        write: (chunk) =>
          new Promise<void>((resolveWrite, rejectWrite) => {
            stream.write(chunk, (error) => (error ? rejectWrite(error) : resolveWrite()));
          }),
        close: () => new Promise<void>((resolveClose) => void stream.end(() => resolveClose())),
        abort: () => {
          stream.destroy();
          try {
            unlinkSync(full);
          } catch {
            // the folder must not be used anyway: the script says so
          }
        },
      };
    },
  };
}

async function extractCopy(io: CliIo, target: BackupTarget, copy: Copy, key: Buffer, folder: string): Promise<void> {
  mkdirSync(folder, { recursive: true });
  const dumpPath = resolve(folder, 'aceva.pgdump');
  io.out(`  writing the decrypted database dump to ${dumpPath}`);
  await pipeline(Readable.from(decryptChunks(await target.get(copy.manifest.database.objectKey), key), { objectMode: false }), createWriteStream(dumpPath, { flags: 'wx' }));
  if (copy.manifest.files) {
    const filesFolder = resolve(folder, 'files');
    mkdirSync(filesFolder, { recursive: true });
    io.out(`  writing the uploaded files to ${filesFolder}`);
    const read = await unpackFiles(decryptChunks(await target.get(copy.manifest.files.objectKey), key), directorySink(filesFolder));
    io.out(`  ${read.count} file(s), ${mb(read.totalBytes)}, every SHA-256 checked`);
  }
}

// ---------- restore ----------

const SYSTEM_DATABASES = new Set(['postgres', 'template0', 'template1']);

interface Connection {
  host: string;
  port: string;
  user: string;
  password: string;
  configuredDatabase: string | null;
}

function connectionFrom(values: Map<string, string>, env: NodeJS.ProcessEnv): Connection {
  let fromUrl: { host: string; port: string; user: string; password: string; database: string } | null = null;
  if (env.DATABASE_URL) {
    try {
      fromUrl = parseDatabaseUrl(env.DATABASE_URL);
    } catch {
      fromUrl = null;
    }
  }
  const host = values.get('host') ?? fromUrl?.host;
  if (!host) throw new UsageError('Say where the database server is: --host <name> (or set DATABASE_URL).');
  return {
    host,
    port: values.get('port') ?? fromUrl?.port ?? '5432',
    user: values.get('user') ?? fromUrl?.user ?? '',
    password: env.PGPASSWORD ?? fromUrl?.password ?? '',
    configuredDatabase: fromUrl?.database ?? null,
  };
}

function assertDatabaseName(name: string | undefined, connection: Connection, iKnow: boolean): string {
  if (!name) throw new UsageError('--database <name> is needed: the database to restore into (a scratch database, for example aceva_restore_test).');
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new UsageError('The database name may use lower-case letters, digits and underscore only, and must start with a letter.');
  if (SYSTEM_DATABASES.has(name)) throw new UsageError(`"${name}" is a PostgreSQL system database. Choose another name.`);
  if (name === connection.configuredDatabase && !iKnow) {
    throw new UsageError(`"${name}" is the CONFIGURED database (DATABASE_URL). Restoring over it replaces the live data. Restore into a scratch database first; add --i-know only for a real disaster recovery.`);
  }
  if (!iKnow && !/restore|scratch|test/.test(name)) {
    throw new UsageError('A scratch database must have "restore", "scratch" or "test" in its name (for example aceva_restore_test). Add --i-know to use another name.');
  }
  return name;
}

/** Runs a query on the named database. A failure (no server, no such database, wrong password) is reported by its code only. */
async function withClient<T>(connection: Connection, database: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ host: connection.host, port: Number(connection.port), user: connection.user || undefined, password: connection.password || undefined, database });
  try {
    await client.connect();
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'error';
    const hint = code === '3D000' ? `The database ${database} does not exist: create it first, or add --create.` : 'Check --host, --port, --user and the password (PGPASSWORD).';
    throw new UsageError(`Could not connect to the database ${database} on ${connection.host} (${code}). ${hint}`);
  }
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * The createdb options of `--create`. The database must be UTF8, whatever the new server's default is (a PostgreSQL set up with a Windows
 * locale and no encoding makes WIN1252 databases, and a copy that holds Urdu text, for example, cannot be restored into one). template0
 * is the template that allows an encoding different from the server's default.
 */
export function createdbArgs(connection: readonly string[], database: string): string[] {
  return [...connection, '--encoding=UTF8', '--template=template0', database];
}

/**
 * Why a database with this encoding cannot take a copy, or null when it can. Refused even when the restore would succeed (a copy with
 * only Latin letters restores into WIN1252), because the application would then fail on the first text in another script.
 */
export function encodingProblem(database: string, encoding: string): string | null {
  if (encoding === 'UTF8') return null;
  return `The database ${database} uses the encoding ${encoding}, but the application needs UTF8 (text in any language). Nothing was restored. Create a new database with: createdb --encoding=UTF8 --template=template0 --owner=<application role> <name> (see docs/RESTORE.md).`;
}

/** What to do about the outside anchor after a restore. The audit screen is NOT the check: it shows the checks that were copied with the data. */
export function anchorHint(headSeq: number): string {
  return `the audit log must still contain row ${headSeq} with the hash recorded in the manifest (the outside anchor): check it with the psql query in docs/RESTORE.md, section 4 (until a new check runs, the audit screen only shows checks copied with the data)`;
}

/**
 * The pg_restore options. Always ONE transaction (`--single-transaction`): the restore happens completely or not at all, so a failure
 * never leaves a half-restored or half-emptied database. When the database already has tables (only possible with --i-know) the old
 * objects of the dump are dropped first, inside the same transaction (`--clean --if-exists`); something in that database that the dump
 * does not know and that depends on them makes the whole restore fail, and the database stays as it was.
 */
export function restoreArgs(hasTables: boolean, connection: readonly string[]): string[] {
  return ['--no-owner', '--no-privileges', '--single-transaction', '--exit-on-error', ...(hasTables ? ['--clean', '--if-exists'] : []), ...connection];
}

async function restoreCopy(io: CliIo, target: BackupTarget, copy: Copy, key: Buffer, args: ParsedArgs): Promise<void> {
  const { out } = io;
  const connection = connectionFrom(args.values, io.env);
  const iKnow = args.flags.has('i-know');
  const database = assertDatabaseName(args.values.get('database'), connection, iKnow);
  const binary = restoreProgram(io.env, args.values.get('pg-bin'));
  if (!binary) throw new UsageError('pg_restore was not found. Use --pg-bin <PostgreSQL bin folder> or set BACKUP_PG_RESTORE_PATH.');
  const env: Record<string, string> = connection.password ? { PGPASSWORD: connection.password } : {};
  const common = ['--no-password', `--host=${connection.host}`, `--port=${connection.port}`, ...(connection.user ? [`--username=${connection.user}`] : [])];
  const secrets = connection.password ? [connection.password] : [];

  if (args.flags.has('create')) {
    const createdb = findPgTool(args.values.get('pg-bin') ?? 'createdb', 'createdb', dirname(binary));
    if (!createdb) throw new UsageError('createdb was not found next to pg_restore. Create the database yourself and run again without --create.');
    out(`  creating the database ${database}`);
    const made = await feedProgram((async function* () { /* no input */ })(), { binaryPath: createdb, args: createdbArgs(common, database), env, secrets });
    if (made.code !== 0) throw new PgToolError('failed', `createdb failed: ${made.stderr.replace(/\s+/g, ' ').trim().slice(0, 300)}`);
  }

  out(`  checking that ${database} exists, is UTF8 and is empty`);
  const { encoding, tables } = await withClient(connection, database, async (client) => {
    const res = await client.query<{ encoding: string; n: string }>("SELECT current_setting('server_encoding') AS encoding, count(*)::text AS n FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')");
    return { encoding: res.rows[0].encoding, tables: Number(res.rows[0].n) };
  });
  const wrongEncoding = encodingProblem(database, encoding);
  if (wrongEncoding) throw new UsageError(wrongEncoding);
  if (tables > 0 && !iKnow) throw new UsageError(`The database ${database} already has ${tables} tables. Restore into an empty database, or add --i-know to replace what is in it.`);

  out(`  restoring (this can take a while; pg_restore reads the decrypted dump from a pipe, nothing is written to disk)`);
  const result = await feedProgram(decryptChunks(await target.get(copy.manifest.database.objectKey), key), {
    binaryPath: binary,
    args: restoreArgs(tables > 0, [...common, `--dbname=${database}`]),
    env,
    secrets,
    timeoutMs: 6 * 60 * 60 * 1000,
  });
  if (result.code !== 0) {
    const tail = result.stderr.split(/\r?\n/).filter(Boolean).slice(-8).join('\n    ');
    throw new PgToolError('failed', `pg_restore stopped with exit code ${result.code}. NOTHING in the database ${database} was changed (the restore runs as one transaction).\n    ${tail}`);
  }

  out('  checking the restored database');
  const summary = await withClient(connection, database, async (client) => {
    const count = async (table: string): Promise<string> => {
      try {
        return (await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0].n;
      } catch {
        return 'not found';
      }
    };
    const migration = await client.query<{ name: string }>('SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1').then(
      (res) => res.rows[0]?.name ?? null,
      () => null,
    );
    return { employees: await count('employees'), audit: await count('audit_log'), migration };
  });
  out(`  employees: ${summary.employees}, audit log rows: ${summary.audit}`);
  const expected = copy.manifest.database.schemaMigration;
  if (expected && summary.migration && summary.migration !== expected) out(`  note: the newest migration in the copy is ${summary.migration}, the manifest says ${expected}`);
  if (copy.manifest.audit.headSeq !== null) out(`  ${anchorHint(copy.manifest.audit.headSeq)}`);
}

// ---------- main ----------

export const USAGE = [
  'Usage: npx tsx scripts/backup-restore.ts <command> --dir <backup folder> [options]',
  '  list      show the copies in the folder',
  '  verify    check a copy completely (writes nothing)',
  '  extract   verify, then write the decrypted dump and files to --out',
  '  restore   verify, then restore into --database with pg_restore',
  'Options: --run <ref>  --out <folder>  --database <name>  --create  --host --port --user  --pg-bin <folder>  --i-know  --allow-system-drive',
  'The key is read from BACKUP_ENCRYPTION_KEY. See docs/RESTORE.md.',
].join('\n');

/** Runs the script. Returns the exit code: 0 good, 1 the copy or the restore is not good, 2 wrong use. Never prints a secret. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const secrets = [io.env.BACKUP_ENCRYPTION_KEY, io.env.PGPASSWORD, io.env.DATABASE_URL].filter((s): s is string => typeof s === 'string' && s.length > 0);
  try {
    const args = parseArgs(argv);
    if (args.command === 'help') {
      io.out(USAGE);
      return 0;
    }
    const dir = args.values.get('dir');
    if (!dir) throw new UsageError('--dir <backup folder> is needed.');
    if (!existsSync(dir)) throw new UsageError('The backup folder does not exist.');
    const target = new LocalBackupTarget({ rootDir: dir, allowSystemDrive: true });
    const { copies, unreadable } = await findCopies(target);
    if (unreadable > 0) io.out(`Note: ${unreadable} file(s) under manifest/ are not readable manifests and were left out.`);

    if (args.command === 'list') {
      io.out(`Copies in the folder (newest first): ${copies.length}`);
      io.out('  ref       day (Pakistan)  kind    trigger   ...');
      for (const copy of copies) io.out(`  ${describeCopy(copy)}`);
      return 0;
    }

    const copy = chooseCopy(copies, args.values.get('run'));
    const key = requireKey(io.env);
    io.out(`Copy ${copy.manifest.runRef} of ${pkDate(new Date(copy.manifest.createdAt))} (${copy.manifest.kind}, ${copy.manifest.trigger})`);
    if (copy.manifest.keyId !== keyIdOf(key)) {
      io.out(`This copy was made with another key (copy: ${copy.manifest.keyId}, the key you gave: ${keyIdOf(key)}${copy.manifest.keyLabel ? `; the owner named it "${copy.manifest.keyLabel}"` : ''}). Use that key.`);
      return 1;
    }
    // validate everything that is cheap to validate BEFORE the long steps
    const outFolder = args.command === 'extract' ? assertOutFolder(args.values.get('out'), args.flags.has('allow-system-drive')) : null;
    if (args.command === 'restore') assertDatabaseName(args.values.get('database'), connectionFrom(args.values, io.env), args.flags.has('i-know'));

    io.out('Step 1: checking the copy');
    const good = await verifyCopy(io, target, copy, key, args.values.get('pg-bin'));
    if (!good) {
      io.out('The copy did NOT pass. Nothing was written or restored. Try another copy (run "list") or ask who holds the key.');
      return 1;
    }
    if (args.command === 'verify') {
      io.out('The copy is good: it can be restored with this key.');
      return 0;
    }
    if (args.command === 'extract') {
      io.out('Step 2: writing the decrypted copy');
      await extractCopy(io, target, copy, key, outFolder!);
      io.out('Done. The output folder holds UNENCRYPTED data: protect it, and delete it when you have finished.');
      return 0;
    }
    io.out('Step 2: restoring');
    await restoreCopy(io, target, copy, key, args);
    io.out('Done. Open the application against this database on a test server and check the main screens before you rely on it.');
    return 0;
  } catch (error) {
    const known =
      error instanceof UsageError ||
      error instanceof BackupCryptoError ||
      error instanceof ArchiveError ||
      error instanceof BackupTargetError ||
      error instanceof PgToolError ||
      error instanceof ManifestError;
    const text = known ? (error as Error).message : `Unexpected error (${(error as { code?: string }).code ?? (error as Error).name ?? 'error'})`;
    io.out(`ERROR: ${scrubSecrets(text, secrets)}`);
    if (error instanceof UsageError) io.out('Run with --help for the list of commands and options.');
    return error instanceof UsageError ? 2 : 1;
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2), { out: (line) => console.log(line), env: process.env }).then(
    (code) => process.exit(code),
    () => process.exit(1),
  );
}
