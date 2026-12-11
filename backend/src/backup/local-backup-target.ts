/**
 * A backup target that stores objects as files in a folder on this server (Module 12, design 5.2). It reports `offsite: false`.
 *
 *  - It refuses a folder on drive C: unless `allowSystemDrive` is passed (this machine keeps its backups on D:, and drive C: holds the
 *    database and is nearly full).
 *  - It refuses any key that is not a plain object key (no "..", no absolute path, no drive letter, no backslash), and any path that
 *    resolves outside the folder, also through a link or junction inside it.
 *  - It writes to a temporary name in the same folder, flushes it to disk, and only then gives it its final name. It never replaces a
 *    finished object. A half-written file is never listed and is never returned by `get`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, type Dirent } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, rename, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BackupTargetError,
  PARTIAL_MARKER,
  assertSafeKeyPrefix,
  assertSafeObjectKey,
  unsafeObjectKeyReason,
  type BackupObjectInfo,
  type BackupTarget,
  type BackupTargetDescription,
} from './backup-target';

/** The file operations that can differ between disks. Tests replace them to prove the fall-backs. */
export interface LocalFileOps {
  link(existing: string, created: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

const DEFAULT_OPS: LocalFileOps = { link, rename, unlink };

export interface LocalBackupTargetOptions {
  /** The folder the copies go in (created when the first copy is stored). */
  rootDir: string;
  /** Allows a folder on drive C:. Off by default; only for a computer that really has no other drive. */
  allowSystemDrive?: boolean;
  /** Replaces file operations (tests). */
  ops?: Partial<LocalFileOps>;
}

/** A path that starts with the letter C and a colon, in any spelling Windows accepts (also "\\?\C:\"). */
function isDriveC(path: string): boolean {
  return /^(\\\\[?.]\\)?[cC]:([\\/]|$)/.test(path.trim());
}

/** What link failures mean "this disk cannot do hard links": the copy then falls back to a checked rename. */
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EINVAL', 'EMLINK']);

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined;
}

export class LocalBackupTarget implements BackupTarget {
  readonly name = 'local';
  private readonly root: string;
  private readonly ops: LocalFileOps;

  constructor(options: LocalBackupTargetOptions) {
    const given = (options.rootDir ?? '').trim();
    if (given === '') throw new BackupTargetError('invalid_root', 'The backup folder is not set');
    const resolved = resolve(given);
    if (!options.allowSystemDrive && (isDriveC(given) || isDriveC(resolved))) {
      throw new BackupTargetError('root_on_system_drive', 'Backups may not be stored on drive C: (it holds the database and is nearly full). Choose a folder on another drive');
    }
    if (parse(resolved).root === resolved) throw new BackupTargetError('invalid_root', 'The backup folder must be a folder, not the top of a drive');
    this.root = resolved;
    this.ops = { ...DEFAULT_OPS, ...options.ops };
  }

  describe(): BackupTargetDescription {
    return { name: this.name, location: this.root.replace(/\\/g, '/'), offsite: false };
  }

  /** The path of a key, after the key was checked and the result was checked to lie inside the folder. */
  private pathFor(key: string): string {
    assertSafeObjectKey(key);
    const path = resolve(this.root, ...key.split('/'));
    const rel = relative(this.root, path);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new BackupTargetError('outside_root', 'Refused a backup object outside the backup folder');
    return path;
  }

  /** Refuses a folder that, through a link or junction, leads out of the backup folder. */
  private async assertInside(directory: string): Promise<void> {
    const realRoot = await realpath(this.root);
    const realDirectory = await realpath(directory);
    const rel = relative(realRoot, realDirectory);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new BackupTargetError('outside_root', 'Refused a backup object outside the backup folder');
  }

  private async existing(path: string): Promise<'file' | 'link' | null> {
    try {
      const info = await lstat(path);
      return info.isSymbolicLink() ? 'link' : 'file';
    } catch (error) {
      if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return null;
      throw error;
    }
  }

  async put(key: string, source: Readable | AsyncIterable<Uint8Array>): Promise<{ bytes: number; sha256: string }> {
    const finalPath = this.pathFor(key);
    const directory = dirname(finalPath);
    await mkdir(directory, { recursive: true });
    await this.assertInside(directory);
    if ((await this.existing(finalPath)) !== null) throw new BackupTargetError('exists', `A backup object with the key ${key} already exists and is never replaced`);

    const tempPath = `${finalPath}${PARTIAL_MARKER}${randomBytes(6).toString('hex')}`;
    const hash = createHash('sha256');
    let bytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        bytes += chunk.length;
        callback(null, chunk);
      },
    });
    try {
      await pipeline(source, counter, createWriteStream(tempPath, { flags: 'wx' }));
      const handle = await open(tempPath, 'r+');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.finish(tempPath, finalPath, key);
    } catch (error) {
      await this.ops.unlink(tempPath).catch(() => undefined);
      if (error instanceof BackupTargetError) throw error;
      throw new BackupTargetError('write_failed', `Could not store the backup object ${key}: ${errorCode(error) ?? (error instanceof Error ? error.name : 'error')}`);
    }
    return { bytes, sha256: hash.digest('hex') };
  }

  /** Gives the finished temporary file its final name without ever replacing an existing object. */
  private async finish(tempPath: string, finalPath: string, key: string): Promise<void> {
    try {
      await this.ops.link(tempPath, finalPath);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'EEXIST') throw new BackupTargetError('exists', `A backup object with the key ${key} already exists and is never replaced`);
      if (!code || !LINK_UNSUPPORTED.has(code)) throw error;
      // This disk cannot make hard links: check once more that nothing is there, then rename.
      if ((await this.existing(finalPath)) !== null) throw new BackupTargetError('exists', `A backup object with the key ${key} already exists and is never replaced`);
      await this.ops.rename(tempPath, finalPath);
      return;
    }
    // The finished object has its name; the temporary name is only a second name for the same file. Failing to remove it changes nothing
    // for the reader (a temporary name is never listed), so it is not an error.
    await this.ops.unlink(tempPath).catch(() => undefined);
  }

  async get(key: string): Promise<Readable> {
    const path = this.pathFor(key);
    const kind = await this.existing(path);
    if (kind === null) throw new BackupTargetError('not_found', `There is no backup object with the key ${key}`);
    if (kind === 'link') throw new BackupTargetError('outside_root', 'Refused a backup object that is a link');
    await this.assertInside(dirname(path));
    return createReadStream(path);
  }

  /** The path of a finished object on this computer, checked like `get`, for a program that reads the file itself (the off-site copy). */
  async filePathOf(key: string): Promise<string> {
    const path = this.pathFor(key);
    const kind = await this.existing(path);
    if (kind === null) throw new BackupTargetError('not_found', `There is no backup object with the key ${key}`);
    if (kind === 'link') throw new BackupTargetError('outside_root', 'Refused a backup object that is a link');
    await this.assertInside(dirname(path));
    return path;
  }

  async head(key: string): Promise<{ bytes: number; modifiedAt: Date } | null> {
    const path = this.pathFor(key);
    const kind = await this.existing(path);
    if (kind === null) return null;
    if (kind === 'link') throw new BackupTargetError('outside_root', 'Refused a backup object that is a link');
    await this.assertInside(dirname(path));
    const info = await stat(path);
    return info.isFile() ? { bytes: info.size, modifiedAt: info.mtime } : null;
  }

  async list(prefix: string): Promise<BackupObjectInfo[]> {
    assertSafeKeyPrefix(prefix);
    const found: BackupObjectInfo[] = [];
    const walk = async (directory: string, parts: string[]): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        const key = [...parts, entry.name].join('/');
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (parts.length + 1 < 6) await walk(join(directory, entry.name), [...parts, entry.name]);
          continue;
        }
        if (!entry.isFile() || unsafeObjectKeyReason(key) !== null || !key.startsWith(prefix)) continue;
        const info = await stat(join(directory, entry.name));
        found.push({ key, bytes: info.size, modifiedAt: info.mtime });
      }
    };
    await walk(this.root, []);
    return found.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  async delete(key: string): Promise<void> {
    const path = this.pathFor(key);
    const kind = await this.existing(path);
    if (kind === null) return;
    if (kind === 'link') throw new BackupTargetError('outside_root', 'Refused a backup object that is a link');
    await this.assertInside(dirname(path));
    try {
      await this.ops.unlink(path);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return;
      throw new BackupTargetError('write_failed', `Could not remove the backup object ${key}: ${errorCode(error) ?? 'error'}`);
    }
  }

  /**
   * Removes half-written files older than `maxAgeMs` (a run that was killed). Never touches a finished object. Returns how many it removed.
   * Call it before a backup run, never while one is writing.
   */
  async sweepPartials(now: Date, maxAgeMs: number): Promise<number> {
    let removed = 0;
    const walk = async (directory: string, depth: number): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (depth < 6) await walk(path, depth + 1);
        } else if (entry.isFile() && entry.name.includes(PARTIAL_MARKER)) {
          const info = await stat(path);
          if (now.getTime() - info.mtime.getTime() >= maxAgeMs) {
            await this.ops.unlink(path).then(
              () => void (removed += 1),
              () => undefined,
            );
          }
        }
      }
    };
    await walk(this.root, 0);
    return removed;
  }
}
