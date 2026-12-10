/**
 * The real PostgreSQL tools behind the backup (Module 12): `pg_dump` for the copy and `pg_restore --list` for the restore check.
 * The defaults of DUMP_SOURCE and RESTORE_LISTER. Everything that matters (no shell, the password only in the child's environment,
 * scrubbed messages, a dump that cannot end normally after a failure) is in `pg-dump.runner.ts` and `pg-feed.ts`; this file finds the
 * programs (`pg-tool-path.ts`) and hands over the streams.
 */
import { dirname } from 'node:path';
import { PassThrough } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import type { DumpSource, RestoreLister } from './backup.tokens';
import { feedProgram } from './pg-feed';
import { PgToolError, captureOutput, parsePgToolVersion, runPgDump, type PgDumpRun } from './pg-dump.runner';
import { findPgTool } from './pg-tool-path';

export { findPgTool } from './pg-tool-path';

const NOT_FOUND = (name: string) => new PgToolError('binary_not_found', `${name} was not found. Set BACKUP_PG_DUMP_PATH and BACKUP_PG_RESTORE_PATH to the PostgreSQL bin folder`);

/** A run that has already failed: the stream is destroyed with the error and `done` rejects with it. */
function failedRun(error: PgToolError): PgDumpRun {
  const stream = new PassThrough();
  stream.on('error', () => undefined);
  stream.destroy(error);
  const done = Promise.reject<never>(error);
  done.catch(() => undefined);
  return { stream, done };
}

@Injectable()
export class PgToolsRunner implements DumpSource, RestoreLister {
  constructor(@Inject(ENV) private readonly env: Env) {}

  private dumpBinary(): string | null {
    return findPgTool(this.env.BACKUP_PG_DUMP_PATH, 'pg_dump');
  }

  private restoreBinary(): string | null {
    const dump = this.dumpBinary();
    return findPgTool(this.env.BACKUP_PG_RESTORE_PATH, 'pg_restore', dump ? dirname(dump) : null);
  }

  start(databaseUrl: string): PgDumpRun {
    const binaryPath = this.dumpBinary();
    if (!binaryPath) return failedRun(NOT_FOUND('pg_dump'));
    return runPgDump({ databaseUrl, binaryPath });
  }

  async version(): Promise<string | null> {
    const binaryPath = this.dumpBinary();
    if (!binaryPath) return null;
    try {
      const out = await captureOutput({ binaryPath, args: ['--version'], timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
      return parsePgToolVersion(out.stdout);
    } catch {
      return null;
    }
  }

  /** `pg_restore --list` with the decrypted dump on its standard input: the plain dump never touches the disk. */
  async list(plain: AsyncIterable<Uint8Array>): Promise<string> {
    const binaryPath = this.restoreBinary();
    if (!binaryPath) throw NOT_FOUND('pg_restore');
    const result = await feedProgram(plain, { binaryPath, args: ['--list'] });
    if (result.code !== 0) {
      const text = result.stderr.replace(/\s+/g, ' ').trim().slice(0, 300);
      throw new PgToolError('failed', `pg_restore could not list the dump (exit code ${result.code})${text ? `: ${text}` : ''}`, { exitCode: result.code, stderr: text });
    }
    return result.stdout;
  }
}
