/**
 * Lists the uploaded files for the files archive (Module 12). The folder is FILE_STORAGE_ROOT (documents, photos, payslips). Read only.
 *
 *  - Files are listed in name order, so the same folder gives the same archive.
 *  - Links and junctions are never followed (a link could lead out of the folder).
 *  - A file whose name cannot be written safely into an archive is skipped and counted (the archive refuses such names; one odd file
 *    must not stop the whole backup).
 *  - A folder inside the one being backed up can be left out (the backup folder itself, when it was put there by mistake), so a backup
 *    never contains its own earlier backups.
 *  - A missing folder is an empty folder: the archive then holds no files, which is true.
 */
import { createReadStream, type Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { unsafeArchivePathReason, type ArchiveSourceFile } from './backup-archive';

const MAX_DEPTH = 24;

export interface ListOptions {
  /** A folder to leave out (absolute or relative; compared after resolving). */
  exclude?: string | null;
  /** Called once for each file that was left out because its name is not safe to archive. */
  onSkipped?: () => void;
}

function sameOrInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel));
}

function normalize(path: string): string {
  const resolved = resolve(path);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when `candidate` is the folder `parent` or lies inside it. */
export function isInsideFolder(parent: string, candidate: string): boolean {
  return sameOrInside(normalize(parent), normalize(candidate));
}

export async function* listStorageFiles(root: string, options: ListOptions = {}): AsyncGenerator<ArchiveSourceFile> {
  const base = resolve(root);
  const exclude = options.exclude ? normalize(options.exclude) : null;

  async function* walk(directory: string, depth: number): AsyncGenerator<ArchiveSourceFile> {
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return;
      throw error;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (exclude !== null && sameOrInside(exclude, normalize(absolute))) continue;
        if (depth < MAX_DEPTH) yield* walk(absolute, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const path = relative(base, absolute).split(sep).join('/');
      if (unsafeArchivePathReason(path) !== null) {
        options.onSkipped?.();
        continue;
      }
      try {
        const info = await lstat(absolute);
        if (!info.isFile()) continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; // removed while we walked
        throw error;
      }
      yield { path, open: () => createReadStream(absolute) };
    }
  }

  yield* walk(base, 0);
}
