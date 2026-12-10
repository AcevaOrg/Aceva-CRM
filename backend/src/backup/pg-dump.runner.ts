/**
 * Runs `pg_dump` (and `pg_restore --list`) for the backup (Module 12, design 5.2). No shell, no password on a command line, no secret in
 * an error message.
 *
 *  - The arguments are built from the database address WITHOUT the password. The password goes to the child process only, in its
 *    environment variable PGPASSWORD. The child gets a short list of environment variables, never the server's own environment (which
 *    holds the database address, the field key and the backup key).
 *  - A part of the address that could be read as an option or as a connection string (a name that starts with "-" or holds "=") is
 *    refused, so a database name cannot add pg_dump options.
 *  - The dump is a stream. It ends normally only when pg_dump exited with code 0: after a failure, a timeout or a kill the stream is
 *    DESTROYED with an error, so a cut-off dump can never be sealed as a complete encrypted backup.
 *  - Everything pg_dump says on its error output goes through `scrubSecrets` (the password in plain and URL-encoded form, an address
 *    with a password, `password=...`) before it reaches an error, a log or the database.
 * Unit tests run these functions with a fake process; a real pg_dump is never started by a unit test.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { posix, win32 } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';

export type PgToolErrorCode = 'invalid_database_url' | 'invalid_argument' | 'binary_not_found' | 'spawn_failed' | 'timeout' | 'stderr_overflow' | 'output_overflow' | 'failed' | 'aborted';

/** What went wrong with a PostgreSQL tool. `stderr` is already scrubbed. */
export class PgToolError extends Error {
  constructor(
    readonly code: PgToolErrorCode,
    message: string,
    readonly details: { exitCode?: number | null; stderr?: string } = {},
  ) {
    super(message);
    this.name = 'PgToolError';
  }
}

// ---------- the database address ----------

export interface ParsedDatabaseUrl {
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  /** The `sslmode` of the address, when it is one pg_dump knows. */
  sslmode: string | null;
}

const SSL_MODES = new Set(['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']);

function invalidUrl(): PgToolError {
  // Never repeats the address: it holds the password.
  return new PgToolError('invalid_database_url', 'The database address is not a usable postgresql:// address');
}

/** Splits a postgresql:// address into its parts and decodes the percent-escapes of the user and the password. */
export function parseDatabaseUrl(databaseUrl: string): ParsedDatabaseUrl {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw invalidUrl();
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') throw invalidUrl();
  let user: string;
  let password: string;
  let database: string;
  try {
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
    database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  } catch {
    throw invalidUrl();
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port || '5432';
  if (!host || !database) throw invalidUrl();
  const sslmode = url.searchParams.get('sslmode');
  return { host, port, database, user, password, sslmode: sslmode && SSL_MODES.has(sslmode) ? sslmode : null };
}

/** A value that is safe to give pg_dump as the value of an option: not an option itself, not a connection string, one line. */
function safeArgumentValue(value: string): boolean {
  if (value.length === 0 || value.startsWith('-') || /[=\s\\/]/.test(value)) return false;
  for (const char of value) if (isControlCode(char.codePointAt(0) ?? 0)) return false;
  return true;
}

/** A control character (C0 or DEL). */
function isControlCode(code: number): boolean {
  return code <= 0x1f || code === 0x7f;
}

export interface PgDumpCommand {
  args: string[];
  /** Only what the child needs from us: the password, and the ssl mode when the address names one. */
  env: Record<string, string>;
}

/**
 * The pg_dump command for a database address: custom format, no owner, no privileges, never ask for a password. The password is NOT in
 * `args`; it is `env.PGPASSWORD`.
 */
export function pgDumpArgs(databaseUrl: string): PgDumpCommand {
  const parsed = parseDatabaseUrl(databaseUrl);
  for (const [name, value] of [['host', parsed.host], ['user', parsed.user], ['database', parsed.database]] as const) {
    // an empty user is allowed (the operating system user is used); the host and the database must be present
    if (name === 'user' && value === '') continue;
    if (!safeArgumentValue(value)) throw new PgToolError('invalid_argument', `The database ${name} in the address cannot be passed to pg_dump safely`);
  }
  const args = ['--format=custom', '--no-owner', '--no-privileges', '--no-password', `--host=${parsed.host}`, `--port=${parsed.port}`];
  if (parsed.user !== '') args.push(`--username=${parsed.user}`);
  args.push(`--dbname=${parsed.database}`);
  const env: Record<string, string> = {};
  if (parsed.password !== '') env.PGPASSWORD = parsed.password;
  if (parsed.sslmode) env.PGSSLMODE = parsed.sslmode;
  return { args, env };
}

/** The environment variables a child process may inherit. Everything else (database address, keys, tokens) stays out. */
const INHERITED_ENV = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'TZ'];

/** The environment of the child: the short inherited list plus what the command needs. */
export function childEnv(base: NodeJS.ProcessEnv, command: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of INHERITED_ENV) if (base[name] !== undefined) env[name] = base[name];
  return { ...env, ...command };
}

// ---------- finding the program ----------

export interface ResolveBinaryOptions {
  /** BACKUP_PG_DUMP_PATH or BACKUP_PG_RESTORE_PATH: a full path, or just the program name. */
  configured?: string | null;
  /** The program name used when nothing is configured. */
  defaultName: string;
  pathEnv?: string;
  platform?: NodeJS.Platform;
  exists: (path: string) => boolean;
}

/** The full path of the program, or null when it is not there. A configured full path is used as it is (no search on the PATH). */
export function resolveBinary(options: ResolveBinaryOptions): string | null {
  const platform = options.platform ?? process.platform;
  const path = platform === 'win32' ? win32 : posix;
  const configured = (options.configured ?? '').trim().replace(/^"(.*)"$/, '$1') || options.defaultName;
  const extensions = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  const tryPath = (base: string): string | null => {
    for (const extension of extensions) {
      const candidate = `${base}${extension}`;
      if (options.exists(candidate)) return candidate;
    }
    return null;
  };
  if (/[\\/]/.test(configured)) return tryPath(configured);
  for (const rawEntry of (options.pathEnv ?? '').split(platform === 'win32' ? ';' : ':')) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1');
    if (!entry) continue;
    const found = tryPath(path.join(entry, configured));
    if (found) return found;
  }
  return null;
}

/** "pg_dump (PostgreSQL) 17.2" gives "17.2"; anything else gives null. */
export function parsePgToolVersion(output: string): string | null {
  const match = /\(PostgreSQL\)\s+(\d+(?:\.\d+)*)/.exec(output);
  return match ? match[1] : null;
}

// ---------- secrets ----------

/** The password in the forms it can appear in a message: as it is, percent-encoded, and encoded the way URLs encode spaces. */
export function passwordForms(password: string): string[] {
  if (password === '') return [];
  return Array.from(new Set([password, encodeURIComponent(password), encodeURI(password), password.replace(/ /g, '+')])).sort((a, b) => b.length - a.length);
}

/**
 * Removes secrets from a text before it is shown or stored: each given secret (and its encoded forms), a postgresql:// address with a
 * password, and anything written as password=... or PGPASSWORD=...
 */
export function scrubSecrets(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets.flatMap(passwordForms)) out = out.split(secret).join('***');
  out = out.replace(/(postgres(?:ql)?:\/\/[^:/\s@]*:)[^@\s]*@/gi, '$1***@');
  out = out.replace(/\b(password|passwd|pwd|PGPASSWORD)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2***');
  return out;
}

/** The last part of a scrubbed message, on one line, for an error text. Control characters other than line breaks and tabs are dropped. */
function tail(text: string, max = 500): string {
  let kept = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (!isControlCode(code) || code === 0x09 || code === 0x0a || code === 0x0d) kept += char;
  }
  const clean = kept.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `...${clean.slice(clean.length - max)}` : clean;
}

// ---------- running ----------

/** The part of a child process the runner uses (a real ChildProcess, or a fake in a test). */
export type ChildLike = Pick<ChildProcess, 'stdout' | 'stderr' | 'kill' | 'on' | 'once'>;
export type SpawnFunction = (command: string, args: readonly string[], options: SpawnOptions) => ChildLike;

const defaultSpawn: SpawnFunction = (command, args, options) => nodeSpawn(command, args, options);

export const DEFAULT_DUMP_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_STDERR_BYTES = 64 * 1024;

export interface RunPgDumpOptions {
  databaseUrl: string;
  /** The full path from `resolveBinary`. */
  binaryPath: string;
  timeoutMs?: number;
  maxStderrBytes?: number;
  /** The environment to take the short inherited list from. Default: this process. */
  baseEnv?: NodeJS.ProcessEnv;
  spawn?: SpawnFunction;
}

export interface PgDumpResult {
  exitCode: 0;
  /** What pg_dump said on its error output, scrubbed. Normally empty. */
  stderr: string;
  durationMs: number;
}

export interface PgDumpRun {
  /** The dump. Read it to the end or destroy it. It ends normally only after exit code 0; otherwise it is destroyed with the error. */
  stream: Readable;
  /** Settles when the process is over: the result for exit code 0, a `PgToolError` for anything else. */
  done: Promise<PgDumpResult>;
}

/** Starts pg_dump and returns its output as a stream together with the outcome. Never starts a shell. */
export function runPgDump(options: RunPgDumpOptions): PgDumpRun {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_DUMP_TIMEOUT_MS;
  const maxStderr = options.maxStderrBytes ?? MAX_STDERR_BYTES;
  const stream = new PassThrough();
  // A failure is reported on the stream; this keeps an unread stream from crashing the process with an unhandled 'error'.
  stream.on('error', () => undefined);
  let finish!: { resolve: (result: PgDumpResult) => void; reject: (error: PgToolError) => void };
  const done = new Promise<PgDumpResult>((resolve, reject) => {
    finish = { resolve, reject };
  });
  done.catch(() => undefined);

  let settled = false;
  let childClosed = false;
  const timers: NodeJS.Timeout[] = [];
  const stopTimers = (): void => {
    for (const handle of timers) clearTimeout(handle);
  };
  let secrets: string[] = [];
  const fail = (error: PgToolError): void => {
    if (settled) return;
    settled = true;
    stopTimers();
    stream.destroy(error);
    finish.reject(error);
  };

  let command: PgDumpCommand;
  try {
    command = pgDumpArgs(options.databaseUrl);
    secrets = [parseDatabaseUrl(options.databaseUrl).password];
  } catch (error) {
    fail(error instanceof PgToolError ? error : invalidUrl());
    return { stream, done };
  }

  let child: ChildLike;
  try {
    child = (options.spawn ?? defaultSpawn)(options.binaryPath, command.args, {
      env: childEnv(options.baseEnv ?? process.env, command.env),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    fail(new PgToolError('spawn_failed', `Could not start pg_dump: ${(error as { code?: string }).code ?? 'error'}`));
    return { stream, done };
  }

  let stderrText = '';
  let stderrBytes = 0;
  let overflow = false;
  let timedOut = false;

  child.stdout?.pipe(stream, { end: false });
  child.stdout?.on('error', () => fail(new PgToolError('failed', 'Reading the output of pg_dump failed')));
  child.stderr?.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    stderrBytes += Buffer.byteLength(text);
    if (overflow) return;
    if (stderrBytes > maxStderr) {
      overflow = true;
      child.kill('SIGKILL');
      return;
    }
    stderrText += text;
  });
  timers.push(
    setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs),
  );

  child.on('error', (error: NodeJS.ErrnoException) => {
    childClosed = true;
    fail(new PgToolError('spawn_failed', `Could not start pg_dump: ${error.code ?? 'error'}`));
  });
  child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
    childClosed = true;
    stopTimers();
    if (settled) return;
    const stderr = scrubSecrets(stderrText, secrets);
    if (timedOut) return fail(new PgToolError('timeout', `pg_dump did not finish within ${Math.round(timeoutMs / 1000)} seconds and was stopped`, { exitCode: code, stderr }));
    if (overflow) return fail(new PgToolError('stderr_overflow', 'pg_dump wrote far more error output than expected and was stopped', { exitCode: code, stderr }));
    if (code !== 0) {
      const how = code === null ? `was stopped (${signal ?? 'signal'})` : `failed with exit code ${code}`;
      return fail(new PgToolError('failed', `pg_dump ${how}${stderr ? `: ${tail(stderr)}` : ''}`, { exitCode: code, stderr }));
    }
    settled = true;
    stream.end();
    finish.resolve({ exitCode: 0, stderr, durationMs: Date.now() - startedAt });
  });
  // The reader gave up (for example the target could not store the copy): stop the dump.
  stream.once('close', () => {
    if (!childClosed && !settled) {
      child.kill('SIGKILL');
      fail(new PgToolError('aborted', 'The backup stopped reading the dump, so pg_dump was stopped'));
    }
  });

  return { stream, done };
}

// ---------- capturing a short output (--version, pg_restore --list) ----------

export interface CaptureOptions {
  binaryPath: string;
  args: readonly string[];
  timeoutMs?: number;
  maxOutputBytes?: number;
  baseEnv?: NodeJS.ProcessEnv;
  spawn?: SpawnFunction;
  /** Texts to remove from anything that is reported (usually none: these runs carry no password). */
  secrets?: readonly string[];
}

export interface CapturedOutput {
  stdout: string;
  stderr: string;
}

/** Runs a program to the end and returns what it printed. A non-zero exit, a timeout or too much output is a `PgToolError`. */
export function captureOutput(options: CaptureOptions): Promise<CapturedOutput> {
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;
  const maxOutput = options.maxOutputBytes ?? 8 * 1024 * 1024;
  const secrets = options.secrets ?? [];
  return new Promise<CapturedOutput>((resolve, reject) => {
    let child: ChildLike;
    try {
      child = (options.spawn ?? defaultSpawn)(options.binaryPath, options.args, {
        env: childEnv(options.baseEnv ?? process.env, {}),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      reject(new PgToolError('spawn_failed', `Could not start the program: ${(error as { code?: string }).code ?? 'error'}`));
      return;
    }
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let overflow = false;
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      action();
    };
    child.stdout?.on('data', (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      outputBytes += Buffer.byteLength(text);
      if (outputBytes > maxOutput) {
        overflow = true;
        child.kill('SIGKILL');
      } else {
        stdout += text;
      }
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderr.length < 64 * 1024) stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    });
    child.on('error', (error: NodeJS.ErrnoException) => settle(() => reject(new PgToolError('spawn_failed', `Could not start the program: ${error.code ?? 'error'}`))));
    child.on('close', (code: number | null) =>
      settle(() => {
        const scrubbed = scrubSecrets(stderr, secrets);
        if (timedOut) return reject(new PgToolError('timeout', `The program did not finish within ${Math.round(timeoutMs / 1000)} seconds and was stopped`, { stderr: scrubbed }));
        if (overflow) return reject(new PgToolError('output_overflow', 'The program printed far more than expected and was stopped', { stderr: scrubbed }));
        if (code !== 0) return reject(new PgToolError('failed', `The program failed with exit code ${code}${scrubbed ? `: ${tail(scrubbed)}` : ''}`, { exitCode: code, stderr: scrubbed }));
        resolve({ stdout: scrubSecrets(stdout, secrets), stderr: scrubbed });
      }),
    );
  });
}

/** The arguments of `pg_restore --list <file>` (the restore test lists the table of contents of a decrypted dump). */
export function pgRestoreListArgs(filePath: string): string[] {
  if (filePath === '' || filePath.startsWith('-') || Array.from(filePath).some((char) => isControlCode(char.codePointAt(0) ?? 0))) {
    throw new PgToolError('invalid_argument', 'The dump file path cannot be passed to pg_restore safely');
  }
  return ['--list', filePath];
}
