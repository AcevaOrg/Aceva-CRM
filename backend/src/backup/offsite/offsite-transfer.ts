/**
 * The steps of the off-site copy over ssh and scp (Module 12). No Nest and no database; the program runner is given, so the tests use a
 * stand-in and no test touches a network.
 *
 * One file is sent like this: look at the final name (the same bytes there: done; other bytes: refused, nothing is replaced); send it
 * under a temporary name; ask the second server for its SHA-256 and compare it with the local one; only then give it the final name with
 * `ln`, which never replaces a file. A file that fails is removed again (its temporary name only). The manifest is sent last, so a
 * manifest on the second server always belongs to a complete copy.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { OffsiteConfig } from './offsite-config';
import { partialPath, remoteCommands, remoteObjectPath, scpArgs, splitObjectKey, sshArgs, type RemoteFolder } from './offsite-commands';
import { OffsiteError, classifyRemoteFailure, type OffsiteStep } from './offsite-errors';
import type { RemoteRunner, RunResult } from './offsite-runner';

export interface OffsiteTimeouts {
  /** ssh's own limit for reaching the server and logging in. */
  connectTimeoutSec: number;
  /** The whole of one command (a SHA-256 of a large file takes a while). */
  commandTimeoutMs: number;
  /** One file: this much, plus the time its size needs at `uploadMinBytesPerSecond`, never more than `uploadMaxMs`. */
  uploadBaseMs: number;
  uploadMinBytesPerSecond: number;
  uploadMaxMs: number;
}

export const DEFAULT_OFFSITE_TIMEOUTS: OffsiteTimeouts = {
  connectTimeoutSec: 20,
  commandTimeoutMs: 15 * 60 * 1000,
  uploadBaseMs: 10 * 60 * 1000,
  uploadMinBytesPerSecond: 256 * 1024,
  uploadMaxMs: 6 * 60 * 60 * 1000,
};

export function uploadTimeoutMs(timeouts: OffsiteTimeouts, bytes: number): number {
  return Math.min(timeouts.uploadMaxMs, timeouts.uploadBaseMs + Math.ceil((Math.max(0, bytes) / Math.max(1, timeouts.uploadMinBytesPerSecond)) * 1000));
}

export interface LocalFile {
  /** The full path on this computer. */
  file: string;
  bytes: number;
  sha256: string;
}

/** Size, SHA-256 and first bytes of a local file, read once. */
export async function inspectLocalFile(file: string): Promise<{ bytes: number; sha256: string; head: Buffer }> {
  const hash = createHash('sha256');
  let bytes = 0;
  let head = Buffer.alloc(0);
  for await (const piece of createReadStream(file)) {
    const chunk = piece as Buffer;
    if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest('hex'), head };
}

/** The SHA-256 the second server printed for exactly this path ("<64 hex>  <path>"). Other lines (a login banner) are ignored. */
export function hashFromOutput(stdout: string, path: string): string | null {
  for (const line of stdout.split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](.*)$/.exec(line.replace(/\r$/, ''));
    if (match && match[2] === path) return match[1];
  }
  return null;
}

export type ProbeResult = { state: 'missing' } | { state: 'present'; sha256: string };

export interface RemoteSession {
  config: OffsiteConfig;
  runner: RemoteRunner;
  programs: { ssh: string; scp: string };
  timeouts: OffsiteTimeouts;
  /** 12 hexadecimal characters for the temporary name of a file (tests fix it). Default: `partialToken`. */
  token?: (finalPath: string) => string;
}

/**
 * The 12 characters of a file's temporary name, made from where it goes. So every try of the same file uses the same temporary name: a
 * transfer that was cut off is overwritten by the next try instead of leaving one more half-sent file each time (which could fill the
 * disk of the second server), and the removal of an old copy knows which temporary name to remove with it.
 */
export function partialToken(finalPath: string): string {
  return createHash('sha256').update(`aceva-offsite-partial-v1\n${finalPath}`).digest('hex').slice(0, 12);
}

export class OffsiteRemote {
  constructor(private readonly session: RemoteSession) {}

  get config(): OffsiteConfig {
    return this.session.config;
  }

  private token(finalPath: string): string {
    return (this.session.token ?? partialToken)(finalPath);
  }

  /** One fixed command on the second server. Throws `OffsiteError` for anything but exit code 0. */
  private async command(step: OffsiteStep, text: string): Promise<RunResult> {
    const { config, runner, programs, timeouts } = this.session;
    const result = await runner.run({ program: programs.ssh, args: sshArgs(config, text, timeouts.connectTimeoutSec), timeoutMs: timeouts.commandTimeoutMs });
    if (result.startError !== null || result.timedOut || result.code !== 0) throw classifyRemoteFailure(result, step);
    return result;
  }

  private async send(local: LocalFile, remotePath: string): Promise<void> {
    const { config, runner, programs, timeouts } = this.session;
    const result = await runner.run({
      program: programs.scp,
      args: scpArgs(config, basename(local.file), remotePath, timeouts.connectTimeoutSec, programs.ssh),
      cwd: dirname(local.file),
      timeoutMs: uploadTimeoutMs(timeouts, local.bytes),
    });
    if (result.startError !== null || result.timedOut || result.code !== 0) throw classifyRemoteFailure(result, 'upload');
  }

  /** The backup folder exists and can be written; makes db/, files/ and manifest/ in it. */
  async prepare(): Promise<void> {
    await this.command('prepare', remoteCommands.prepare(this.config.path));
  }

  /** The backup folder exists and can be written. */
  async checkRoot(): Promise<void> {
    await this.command('check', remoteCommands.checkRoot(this.config.path));
  }

  /** Free space of the backup folder's disk in kilobytes, or null when the answer cannot be read. */
  async freeKilobytes(): Promise<number | null> {
    const result = await this.command('probe', remoteCommands.freeSpace(this.config.path));
    const lines = result.stdout.trim().split('\n');
    const columns = (lines[lines.length - 1] ?? '').trim().split(/\s+/);
    return columns.length >= 6 && /^\d+$/.test(columns[3]) ? Number(columns[3]) : null;
  }

  async probe(path: string): Promise<ProbeResult> {
    const result = await this.command('probe', remoteCommands.probe(path));
    if (result.stdout.split('\n').some((line) => line.replace(/\r$/, '') === 'missing')) return { state: 'missing' };
    const sha256 = hashFromOutput(result.stdout, path);
    if (sha256 === null) throw new OffsiteError('remote_command', result.stderr);
    return { state: 'present', sha256 };
  }

  private async hash(path: string): Promise<string> {
    const result = await this.command('verify', remoteCommands.hash(path));
    const sha256 = hashFromOutput(result.stdout, path);
    if (sha256 === null) throw new OffsiteError('remote_command', result.stderr);
    return sha256;
  }

  /** Removes exactly these files (a file that is not there is not an error). */
  async remove(paths: readonly string[]): Promise<void> {
    await this.command('remove', remoteCommands.remove(paths));
  }

  /**
   * Sends one local file to `finalPath` and checks it there. 'present' when the same bytes were already there (nothing is sent), 'sent'
   * when this call sent them. Never replaces a file: other bytes under the final name give `exists_different`.
   */
  async sendVerified(local: LocalFile, finalPath: string): Promise<'sent' | 'present'> {
    const existing = await this.probe(finalPath);
    if (existing.state === 'present') {
      if (existing.sha256 === local.sha256) return 'present';
      throw new OffsiteError('exists_different');
    }
    const partial = partialPath(finalPath, this.token(finalPath));
    try {
      await this.send(local, partial);
      if ((await this.hash(partial)) !== local.sha256) throw new OffsiteError('checksum');
      try {
        await this.command('commit', remoteCommands.commit(partial, finalPath));
      } catch (error) {
        // somebody else may have put the same copy there in the meantime: then this one is not needed
        const now = error instanceof OffsiteError && error.connectionProblem ? null : await this.probe(finalPath);
        if (!now || now.state !== 'present') throw error;
        if (now.sha256 !== local.sha256) throw new OffsiteError('exists_different');
        await this.discard(partial);
        return 'present';
      }
      return 'sent';
    } catch (error) {
      // a server that cannot be reached would only make us wait again; its temporary file is left (it is never used, and the next try of
      // this file writes over it)
      if (!(error instanceof OffsiteError && error.connectionProblem)) await this.discard(partial);
      throw error;
    }
  }

  /** Best effort removal of this program's own temporary file. */
  private async discard(partial: string): Promise<void> {
    try {
      await this.remove([partial]);
    } catch {
      // the first problem is the one to report
    }
  }
}

// ---------- a whole backup copy ----------

/** One object of a backup copy: its key in the backup folder and the local file that holds it. */
export interface CopyObject extends LocalFile {
  key: string;
}

const SEND_ORDER: Record<RemoteFolder, number> = { db: 0, files: 1, manifest: 2 };

/** Sends the objects of one backup, the database and files first and the manifest last. Returns the total size. */
export async function copyBackupObjects(remote: OffsiteRemote, objects: readonly CopyObject[]): Promise<{ objects: number; bytes: number }> {
  const ordered = [...objects].sort((a, b) => SEND_ORDER[splitObjectKey(a.key).folder] - SEND_ORDER[splitObjectKey(b.key).folder]);
  await remote.prepare();
  let bytes = 0;
  for (const object of ordered) {
    await remote.sendVerified(object, remoteObjectPath(remote.config.path, object.key));
    bytes += object.bytes;
  }
  return { objects: ordered.length, bytes };
}

/**
 * Removes the objects of one backup from the second server: exactly these names, the manifest first. With `partials` (a copy that was
 * never finished and verified) the temporary name of each object goes too, in the same command.
 */
export async function removeBackupObjects(remote: OffsiteRemote, keys: readonly string[], options: { partials?: boolean } = {}): Promise<void> {
  const paths = [...keys].sort((a, b) => SEND_ORDER[splitObjectKey(b).folder] - SEND_ORDER[splitObjectKey(a).folder]).map((key) => remoteObjectPath(remote.config.path, key));
  await remote.remove(options.partials ? [...paths, ...paths.map((path) => partialPath(path, partialToken(path)))] : paths);
}
