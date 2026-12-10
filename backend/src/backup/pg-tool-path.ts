/**
 * Finding the PostgreSQL programs (pg_dump, pg_restore) on this computer (Module 12). Plain Node, no Nest, so the restore script can use
 * it too.
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBinary } from './pg-dump.runner';

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The full path of a PostgreSQL program. `configured` is what the environment says: a full path of the program, the folder that holds it
 * (the PostgreSQL `bin` folder), or just its name (searched on the PATH). When nothing is found and `siblingFolder` is given, the program
 * is looked for next to the one found before (pg_restore sits next to pg_dump).
 */
export function findPgTool(configured: string, name: 'pg_dump' | 'pg_restore' | 'createdb', siblingFolder: string | null = null): string | null {
  const value = configured.trim().replace(/^"(.*)"$/, '$1');
  const pathEnv = process.env.PATH ?? process.env.Path ?? '';
  if (/[\\/]/.test(value) && isDirectory(value)) {
    return resolveBinary({ configured: join(value, name), defaultName: name, pathEnv, exists: isFile });
  }
  const own = resolveBinary({ configured: value, defaultName: name, pathEnv, exists: isFile });
  if (own) return own;
  if (siblingFolder) return resolveBinary({ configured: join(siblingFolder, name), defaultName: name, pathEnv, exists: isFile });
  return null;
}
