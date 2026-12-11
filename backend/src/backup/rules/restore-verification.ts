/**
 * Judging a restore test (Module 12, design 5.2, level 1 and level 2). Pure, no Nest, no database, no files: the service does the work
 * (fetch the copy, decrypt it, hash it, list its contents) and hands the RESULTS to these functions, which decide whether the copy
 * passes and what to record in `backup_restore_tests` (`ok`, `checks`, `note`).
 *
 *  Level 1 (always): the encrypted copy has the checksum the run recorded; it decrypts completely (every chunk's tag checks out, so
 *  it was not changed or cut off); the dump is the size the manifest says; `pg_restore --list` shows a table of contents with entries;
 *  the files archive decrypts and every file's hash and the archive's manifest match.
 *  Level 2 (only when a scratch database is configured): the dump was restored into it, the row counts of the key tables equal the
 *  manifest's, and the audit chain of the restored copy verifies.
 */
import type { ArchiveManifest } from '../backup-archive';
import { archiveManifestSha256 } from '../backup-archive';
import { compareManifestToRun, type BackupManifest, type RunRecord } from './backup-manifest';

export class RestoreCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreCheckError';
  }
}

// ---------- pg_restore --list ----------

/** What `pg_restore --list` told about a dump. */
export interface PgRestoreList {
  /** The lines that list an object (a table, an index, a sequence ...). */
  tocEntries: number;
  /** The "TOC Entries" number of the header, when there is one. */
  declaredEntries: number | null;
  format: string | null;
  dumpVersion: string | null;
  database: string | null;
  /** Entries of type TABLE and of type TABLE DATA. */
  tables: number;
  tableData: number;
}

/**
 * Reads the output of `pg_restore --list`. Header lines start with ";", every other non-empty line is one entry. Throws
 * `RestoreCheckError` when the text has no header and no entry (it is not a listing: an error message, an empty file).
 */
export function parsePgRestoreList(output: string): PgRestoreList {
  const header = new Map<string, string>();
  let tocEntries = 0;
  let tables = 0;
  let tableData = 0;
  let sawHeader = false;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.trim() === '') continue;
    if (line.startsWith(';')) {
      sawHeader = true;
      const match = /^;\s+([A-Za-z][A-Za-z ]*?):\s*(.*)$/.exec(line);
      if (match) header.set(match[1].toLowerCase(), match[2].trim());
      continue;
    }
    if (!/^\d+;\s/.test(line)) continue;
    tocEntries += 1;
    if (/^\d+;\s+\d+\s+\d+\s+TABLE DATA\s/.test(line)) tableData += 1;
    else if (/^\d+;\s+\d+\s+\d+\s+TABLE\s/.test(line)) tables += 1;
  }
  if (!sawHeader && tocEntries === 0) throw new RestoreCheckError('The output of pg_restore --list is not a table of contents');
  const declared = Number(header.get('toc entries'));
  return {
    tocEntries,
    declaredEntries: Number.isInteger(declared) && header.has('toc entries') ? declared : null,
    format: header.get('format') ?? null,
    dumpVersion: header.get('dump version') ?? null,
    database: header.get('dbname') ?? null,
    tables,
    tableData,
  };
}

// ---------- judging ----------

export type RestoreFailureCode =
  | 'manifest_unreadable'
  | 'manifest_differs_from_run'
  | 'db_checksum'
  | 'db_decrypt'
  | 'db_size'
  | 'toc_unreadable'
  | 'toc_empty'
  | 'files_checksum'
  | 'files_decrypt'
  | 'files_archive'
  | 'scratch_restore'
  | 'scratch_counts'
  | 'audit_chain';

export const FAILURE_WORDS: Readonly<Record<RestoreFailureCode, string>> = {
  manifest_unreadable: 'the manifest could not be read',
  manifest_differs_from_run: 'the manifest does not match the backup record',
  db_checksum: 'the database copy does not match its checksum',
  db_decrypt: 'the database copy could not be decrypted completely',
  db_size: 'the decrypted database dump is not the size the manifest records',
  toc_unreadable: 'the database dump could not be listed by pg_restore',
  toc_empty: 'the database dump lists no objects',
  files_checksum: 'the files copy does not match its checksum',
  files_decrypt: 'the files copy could not be decrypted completely',
  files_archive: 'the files archive does not match its manifest',
  scratch_restore: 'the dump could not be restored into the scratch database',
  scratch_counts: 'the restored row counts differ from the manifest',
  audit_chain: 'the audit chain of the restored copy does not verify',
};

export interface RestoreVerificationInput {
  /** The manifest read from the target, or null when it could not be read or parsed. */
  manifest: BackupManifest | null;
  /** What the `backup_runs` row recorded. */
  run: RunRecord;
  database: {
    /** SHA-256 (hex) of the encrypted object as it came from the target. */
    actualSha256: string;
    /** True when decryption reached the last chunk without a failed tag. */
    decrypted: boolean;
    /** Bytes of the decrypted dump (null when it could not be decrypted). */
    plainBytes: number | null;
    /** The parsed `pg_restore --list` (null when it could not be run or read). */
    toc: PgRestoreList | null;
  };
  /** Null when the copy has no files part. */
  files: {
    actualSha256: string;
    decrypted: boolean;
    plainBytes: number | null;
    /** What reading the archive returned (null when it failed: a bad hash, a bad path, a cut-off file). */
    archive: ArchiveManifest | null;
  } | null;
  /** Level 2, only when a scratch database is configured. */
  scratch: { restored: boolean; tableCounts: Readonly<Record<string, number>>; auditChainOk: boolean | null } | null;
}

/** The `checks` column of `backup_restore_tests`. */
export interface RestoreChecks {
  decrypted: boolean;
  sha256: boolean;
  tocEntries: number;
  /** Null when the copy has no files part. */
  filesVerified: boolean | null;
  restoredToScratch: boolean;
  /** Null when the scratch restore was not done. */
  auditChainOk: boolean | null;
}

export interface RestoreVerification {
  ok: boolean;
  checks: RestoreChecks;
  failures: RestoreFailureCode[];
  /** 3 to 500 characters, for `backup_restore_tests.note`. No secret, no path, no name. */
  note: string;
}

export const NOTE_MIN_CHARS = 3;
export const NOTE_MAX_CHARS = 500;

/** A note that fits the column: at least 3 and at most 500 characters. */
export function clipNote(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const note = flat.length > NOTE_MAX_CHARS ? `${flat.slice(0, NOTE_MAX_CHARS - 3).trimEnd()}...` : flat;
  return note.length >= NOTE_MIN_CHARS ? note : 'No details recorded';
}

/** Decides whether a copy passes, and writes the `checks` and the `note` to record. Every failure found is listed, not only the first. */
export function evaluateRestoreVerification(input: RestoreVerificationInput): RestoreVerification {
  const failures: RestoreFailureCode[] = [];
  const fail = (code: RestoreFailureCode): void => {
    if (!failures.includes(code)) failures.push(code);
  };
  const { manifest, run, database, files } = input;

  if (manifest === null) fail('manifest_unreadable');
  else if (compareManifestToRun(manifest, run).length > 0) fail('manifest_differs_from_run');

  // Level 1: the database copy
  const dbChecksumOk = run.dbSha256 !== null && database.actualSha256 === run.dbSha256;
  if (!dbChecksumOk) fail('db_checksum');
  if (!database.decrypted) fail('db_decrypt');
  else if (manifest && database.plainBytes !== manifest.database.plainBytes) fail('db_size');
  const tocEntries = database.toc?.tocEntries ?? 0;
  if (database.toc === null) fail('toc_unreadable');
  else if (tocEntries === 0) fail('toc_empty');

  // Level 1: the files copy
  let filesChecksumOk = true;
  let filesVerified: boolean | null = null;
  const expectsFiles = (manifest?.files ?? null) !== null || run.filesSha256 !== null;
  if (expectsFiles && files === null) {
    filesChecksumOk = false;
    filesVerified = false;
    fail('files_checksum');
  } else if (files !== null) {
    filesChecksumOk = run.filesSha256 !== null && files.actualSha256 === run.filesSha256;
    if (!filesChecksumOk) fail('files_checksum');
    if (!files.decrypted) fail('files_decrypt');
    else if (manifest?.files && files.plainBytes !== manifest.files.plainBytes) fail('files_archive');
    const archiveOk =
      files.archive !== null &&
      (manifest?.files ? files.archive.count === manifest.files.count && archiveManifestSha256(files.archive) === manifest.files.archiveSha256 : true);
    if (!archiveOk) fail('files_archive');
    filesVerified = files.decrypted && archiveOk && filesChecksumOk;
  }

  // Level 2: a scratch restore
  let restoredToScratch = false;
  let auditChainOk: boolean | null = null;
  if (input.scratch) {
    restoredToScratch = input.scratch.restored;
    if (!input.scratch.restored) {
      fail('scratch_restore');
    } else {
      if (manifest) {
        const expected = manifest.counts.tables;
        const different = Object.keys(expected).some((table) => input.scratch!.tableCounts[table] !== expected[table]);
        if (different) fail('scratch_counts');
      }
      auditChainOk = input.scratch.auditChainOk;
      if (auditChainOk === false) fail('audit_chain');
    }
  }

  const checks: RestoreChecks = {
    decrypted: database.decrypted && (files === null ? true : files.decrypted),
    sha256: dbChecksumOk && filesChecksumOk,
    tocEntries,
    filesVerified,
    restoredToScratch,
    auditChainOk,
  };
  const ok = failures.length === 0;
  const note = ok
    ? clipNote(
        `Automatic check passed: the copy decrypts completely, the checksums match and the dump lists ${tocEntries} entries${filesVerified ? ', and every file in the files copy checks out' : ''}${restoredToScratch ? ', and it restored into the scratch database' : ''}.`,
      )
    : clipNote(`Automatic check failed: ${failures.map((code) => FAILURE_WORDS[code]).join('; ')}.`);
  return { ok, checks, failures, note };
}
