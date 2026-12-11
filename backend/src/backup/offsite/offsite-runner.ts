/**
 * Starts ssh and scp for the off-site copy (Module 12). No shell on this computer: the program gets an argument array. The child gets a
 * short list of environment variables (never the server's own environment, which holds the database address and the keys), its output is
 * kept up to a limit, and it is KILLED when it runs longer than its time limit.
 *
 * `scp` starts `ssh` itself. When a stuck program is killed, a helper process it started can keep the output pipes open, so after the kill
 * the pipes are closed after a short wait instead of waiting for them for ever.
 *
 * A "program" whose name ends in .js, .cjs or .mjs is run with this Node: the tests use small stand-in programs that way, and it works
 * for a wrapper script too.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import { childEnv, resolveBinary } from '../pg-dump.runner';

export interface RunRequest {
  /** The full path of the program. */
  program: string;
  args: readonly string[];
  cwd?: string;
  timeoutMs: number;
}

export interface RunResult {
  /** The exit code; null when the program was killed or never started. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** The operating system's code when the program could not be started ("ENOENT"). */
  startError: string | null;
}

export interface RemoteRunner {
  run(request: RunRequest): Promise<RunResult>;
}

export type SpawnLike = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export const MAX_OUTPUT_BYTES = 64 * 1024;
/** How long after a kill (or after the exit) the output pipes may stay open before they are closed by force. */
export const KILL_GRACE_MS = 2000;

/** Besides the short list every child program gets (see pg-dump.runner), what the Windows OpenSSH client needs to start. */
const WINDOWS_EXTRA = ['ProgramData', 'ALLUSERSPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN'];

export function offsiteChildEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = childEnv(base, {});
  for (const name of WINDOWS_EXTRA) if (base[name] !== undefined) env[name] = base[name];
  return env;
}

const SCRIPT = /\.(c|m)?js$/i;

/** What is really started for a program: a script runs with this Node, everything else runs as it is. */
export function startCommand(program: string, args: readonly string[]): { file: string; args: string[] } {
  return SCRIPT.test(program) ? { file: process.execPath, args: [program, ...args] } : { file: program, args: [...args] };
}

export function createProcessRunner(spawn: SpawnLike = (command, args, options) => nodeSpawn(command, args, options), graceMs = KILL_GRACE_MS): RemoteRunner {
  return {
    run(request: RunRequest): Promise<RunResult> {
      return new Promise<RunResult>((resolve) => {
        const command = startCommand(request.program, request.args);
        let child: ChildProcess;
        try {
          child = spawn(command.file, command.args, {
            cwd: request.cwd,
            env: offsiteChildEnv(process.env),
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });
        } catch (error) {
          resolve({ code: null, stdout: '', stderr: '', timedOut: false, startError: (error as NodeJS.ErrnoException).code ?? 'error' });
          return;
        }
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;
        let exitCode: number | null = null;
        let graceTimer: NodeJS.Timeout | null = null;
        const settle = (startError: string | null = null): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (graceTimer) clearTimeout(graceTimer);
          resolve({ code: timedOut ? null : exitCode, stdout, stderr, timedOut, startError });
        };
        const closePipes = (): void => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle();
        };
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
          // the 'exit' event arms the grace timer; this one covers a kill that never reports an exit
          graceTimer ??= setTimeout(closePipes, graceMs * 2);
        }, request.timeoutMs);
        const keep = (current: string, chunk: Buffer): string => (current.length >= MAX_OUTPUT_BYTES ? current : (current + chunk.toString('utf8')).slice(0, MAX_OUTPUT_BYTES));
        child.stdout?.on('data', (chunk: Buffer) => void (stdout = keep(stdout, chunk)));
        child.stderr?.on('data', (chunk: Buffer) => void (stderr = keep(stderr, chunk)));
        child.stdout?.on('error', () => undefined);
        child.stderr?.on('error', () => undefined);
        child.once('error', (error: NodeJS.ErrnoException) => settle(error.code ?? 'error'));
        child.once('exit', (code) => {
          exitCode = code;
          if (graceTimer) clearTimeout(graceTimer);
          graceTimer = setTimeout(closePipes, graceMs);
        });
        child.once('close', (code) => {
          exitCode = code;
          settle();
        });
      });
    },
  };
}

export type ProgramName = 'ssh' | 'scp';

export interface ProgramLookup {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

/**
 * The full path of ssh or scp, or null: the configured path when given (and nothing else), otherwise on Windows the OpenSSH client that
 * comes with Windows (System32\OpenSSH), otherwise the first one on the PATH. The Windows one is preferred over another ssh on the PATH
 * (such as the one of Git), because it reads Windows paths as they are.
 */
export function resolveOffsiteProgram(name: ProgramName, configured: string | null, lookup: ProgramLookup = {}): string | null {
  const platform = lookup.platform ?? process.platform;
  const env = lookup.env ?? process.env;
  const exists = lookup.exists ?? existsSync;
  if (configured) return exists(configured) ? configured : null;
  if (platform === 'win32') {
    const system = `${(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows').replace(/[\\/]+$/, '')}\\System32\\OpenSSH\\${name}.exe`;
    if (exists(system)) return system;
  }
  return resolveBinary({ configured: name, defaultName: name, pathEnv: env.PATH ?? env.Path ?? '', platform, exists });
}
