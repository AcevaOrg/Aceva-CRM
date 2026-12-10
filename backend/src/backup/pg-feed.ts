/**
 * Runs a PostgreSQL program that READS its input from standard input (`pg_restore --list`, `pg_restore` into a database) and feeds it
 * a stream (Module 12). No shell, a short environment (the password only in the child's own PGPASSWORD), output and time limits.
 *
 * The program may stop reading early (`pg_restore --list` has what it needs after the table of contents): a closed pipe is not an error,
 * and the stream is still read to its END, so that a decryption failure in a later chunk is always found.
 */
import { spawn } from 'node:child_process';
import { PgToolError, childEnv, scrubSecrets } from './pg-dump.runner';

export interface FeedOptions {
  binaryPath: string;
  args: readonly string[];
  /** Added to the child's (short) environment: PGPASSWORD, PGSSLMODE. */
  env?: Record<string, string>;
  /** Texts to remove from anything reported (the password). */
  secrets?: readonly string[];
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface FeedResult {
  code: number | null;
  stdout: string;
  /** Scrubbed, at most 64 KiB. */
  stderr: string;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/**
 * Starts the program, writes every piece of `input` to its standard input, and returns what it printed once it ended. Throws what the input
 * stream threw (after stopping the program), `spawn_failed`, `timeout` or `output_overflow`. A non-zero exit code is RETURNED (the caller
 * decides what it means).
 */
export async function feedProgram(input: AsyncIterable<Uint8Array>, options: FeedOptions): Promise<FeedResult> {
  const secrets = options.secrets ?? [];
  const child = spawn(options.binaryPath, [...options.args], { env: childEnv(process.env, options.env ?? {}), shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

  let stdout = '';
  let stdoutBytes = 0;
  let stderr = '';
  let overflow = false;
  let timedOut = false;
  let stdinOpen = true;
  const maxOutput = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  child.stdout.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    stdoutBytes += Buffer.byteLength(text);
    if (stdoutBytes > maxOutput) {
      overflow = true;
      child.kill('SIGKILL');
    } else {
      stdout += text;
    }
  });
  child.stderr.on('data', (chunk: Buffer | string) => {
    if (stderr.length < 64 * 1024) stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
  });
  child.stdin.on('error', () => {
    stdinOpen = false;
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', (error: NodeJS.ErrnoException) => reject(new PgToolError('spawn_failed', `Could not start the program: ${error.code ?? 'error'}`)));
    child.on('close', (code) => {
      stdinOpen = false;
      resolve(code);
    });
  });
  exited.catch(() => undefined);
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  let streamError: unknown = null;
  try {
    for await (const piece of input) {
      if (!stdinOpen) continue; // keep reading: every chunk of the input must be checked, whatever the program does
      if (!child.stdin.write(piece)) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            child.stdin.off('drain', done);
            child.stdin.off('close', done);
            resolve();
          };
          child.stdin.once('drain', done);
          child.stdin.once('close', done);
        });
      }
    }
  } catch (error) {
    streamError = error;
    child.kill('SIGKILL');
  } finally {
    if (stdinOpen) child.stdin.end();
  }
  let code: number | null;
  try {
    code = await exited;
  } finally {
    clearTimeout(timer);
  }
  if (streamError !== null) throw streamError;
  if (timedOut) throw new PgToolError('timeout', 'The program did not finish in time and was stopped');
  if (overflow) throw new PgToolError('output_overflow', 'The program printed far more than expected and was stopped');
  return { code, stdout: scrubSecrets(stdout, secrets), stderr: scrubSecrets(stderr, secrets) };
}
