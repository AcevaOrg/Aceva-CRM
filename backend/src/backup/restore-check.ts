/**
 * Level 1 of the restore check (Module 12, design 5.2): reads ONE backup copy from a target and judges it. Plain Node, no Nest, no database:
 * the restore tester service and the restore script both use it, so the monthly check and the check an operator runs by hand are the same.
 *
 *  - the manifest is read and must agree with what the record says (the `backup_runs` row, or for the script the manifest itself);
 *  - the database copy: its SHA-256 is compared with the recorded one; one pass decrypts EVERY chunk (so a changed, moved or cut-off chunk is
 *    found) and pipes the plain dump to `pg_restore --list` (so the decrypted dump never touches the disk); the table list must hold the core tables;
 *  - the files copy: its SHA-256, a full decryption, and the archive is read (every path, every file's SHA-256, the archive's own manifest).
 * Every step that cannot be done is a FAILED step, never an exception: a missing object is a failed check.
 */
import { createHash } from 'node:crypto';
import { verifyArchive, type ArchiveManifest } from './backup-archive';
import { BackupCryptoError, decryptChunks } from './backup-crypto';
import { toBuffer } from './backup-stream';
import type { BackupTarget } from './backup-target';
import type { RestoreLister } from './backup.tokens';
import { MAX_MANIFEST_TEXT_BYTES, parseManifest, type BackupManifest, type RunRecord } from './rules/backup-manifest';
import { missingCoreTables } from './rules/restore-core-tables';
import { RestoreCheckError, clipNote, evaluateRestoreVerification, parsePgRestoreList, type PgRestoreList, type RestoreChecks, type RestoreFailureCode } from './rules/restore-verification';

/** The SHA-256 (hex) of a stored object read to its end, or null when it cannot be read. */
export async function sha256Of(target: BackupTarget, ref: string | null): Promise<string | null> {
  if (!ref) return null;
  try {
    const hash = createHash('sha256');
    for await (const piece of await target.get(ref)) hash.update(toBuffer(piece as Uint8Array));
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/** Reads a stored plain text object (the manifest), at most 1 MB; null when it cannot be read. */
export async function readText(target: BackupTarget, ref: string | null): Promise<string | null> {
  if (!ref) return null;
  try {
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const piece of await target.get(ref)) {
      const buffer = toBuffer(piece as Uint8Array);
      bytes += buffer.length;
      if (bytes > MAX_MANIFEST_TEXT_BYTES) return null;
      parts.push(buffer);
    }
    return Buffer.concat(parts, bytes).toString('utf8');
  } catch {
    return null;
  }
}

/** Decrypts an object completely, only to see whether every chunk checks out. */
export async function decryptsFully(target: BackupTarget, ref: string, key: Buffer): Promise<{ ok: boolean; plainBytes: number | null }> {
  try {
    let plainBytes = 0;
    for await (const piece of decryptChunks(await target.get(ref), key)) plainBytes += piece.length;
    return { ok: true, plainBytes };
  } catch {
    return { ok: false, plainBytes: null };
  }
}

export interface CheckInput {
  target: BackupTarget;
  key: Buffer;
  /** What the record says about the copy (the `backup_runs` row; the script builds it from the manifest). */
  run: RunRecord;
  /** The key of the manifest object, when the record has one. */
  manifestRef: string | null;
  /** `pg_restore --list` (or a stand-in). */
  lister: RestoreLister;
  /** Told when the table list could not be made for a reason other than a bad chunk (pg_restore missing, crashed). The error is NOT scrubbed: the caller scrubs it. */
  onListError?: (error: unknown) => void;
}

export interface CheckResult {
  ok: boolean;
  checks: RestoreChecks;
  failures: RestoreFailureCode[];
  /** The core tables the dump does not list (empty on a good copy). */
  missingTables: string[];
  /** 3 to 500 characters, no secret, no path. */
  note: string;
  /** True when `pg_restore --list` produced a table list. */
  tocKnown: boolean;
  tocEntries: number;
  manifest: BackupManifest | null;
}

/** Reads the copy and judges it. Never throws for a problem of the copy. */
export async function checkCopy(input: CheckInput): Promise<CheckResult> {
  const { target, key, run, lister } = input;

  let manifest: BackupManifest | null = null;
  const manifestText = await readText(target, input.manifestRef);
  if (manifestText !== null) {
    try {
      manifest = parseManifest(manifestText);
    } catch {
      manifest = null;
    }
  }

  // the database copy: checksum, then one pass that decrypts every chunk and feeds pg_restore --list
  const dbSha256 = await sha256Of(target, run.dbRef);
  let dbDecrypted = false;
  let dbPlainBytes: number | null = null;
  let listing = '';
  let toc: PgRestoreList | null = null;
  if (run.dbRef) {
    const dbRef = run.dbRef;
    let counted = 0;
    let finishedReading = false;
    const plain = async function* (): AsyncGenerator<Buffer> {
      for await (const piece of decryptChunks(await target.get(dbRef), key)) {
        counted += piece.length;
        yield piece;
      }
      finishedReading = true;
    };
    let listError: unknown = null;
    try {
      listing = await lister.list(plain());
    } catch (error) {
      listError = error;
    }
    if (finishedReading) {
      dbDecrypted = true;
      dbPlainBytes = counted;
    } else if (!(listError instanceof BackupCryptoError)) {
      // the table list could not be made at all: look at the decryption on its own, so the two problems are told apart
      const alone = await decryptsFully(target, dbRef, key);
      dbDecrypted = alone.ok;
      dbPlainBytes = alone.plainBytes;
    }
    if (listError === null && listing !== '') {
      try {
        toc = parsePgRestoreList(listing);
      } catch (error) {
        if (!(error instanceof RestoreCheckError)) throw error;
        toc = null;
      }
    }
    if (listError !== null && !(listError instanceof BackupCryptoError)) input.onListError?.(listError);
  }

  // the files copy: checksum, then decrypt and read the archive
  let files: { actualSha256: string; decrypted: boolean; plainBytes: number | null; archive: ArchiveManifest | null } | null = null;
  if (run.filesRef) {
    const filesRef = run.filesRef;
    const actualSha256 = (await sha256Of(target, filesRef)) ?? '';
    let counted = 0;
    let archive: ArchiveManifest | null = null;
    let decrypted = false;
    let plainBytes: number | null = null;
    try {
      const plain = (async function* (): AsyncGenerator<Buffer> {
        for await (const piece of decryptChunks(await target.get(filesRef), key)) {
          counted += piece.length;
          yield piece;
        }
      })();
      archive = await verifyArchive(plain);
      decrypted = true;
      plainBytes = counted;
    } catch (error) {
      if (!(error instanceof BackupCryptoError)) {
        const alone = await decryptsFully(target, filesRef, key);
        decrypted = alone.ok;
        plainBytes = alone.plainBytes;
      }
    }
    files = { actualSha256, decrypted, plainBytes, archive };
  }

  const verification = evaluateRestoreVerification({
    manifest,
    run,
    database: { actualSha256: dbSha256 ?? '', decrypted: dbDecrypted, plainBytes: dbPlainBytes, toc },
    files,
    scratch: null,
  });
  // A dump that lacks the core tables is not a backup of Aceva, however many entries it lists.
  const missingTables = toc !== null && toc.tocEntries > 0 ? missingCoreTables(listing) : [];
  const ok = verification.ok && missingTables.length === 0;
  const note =
    missingTables.length === 0
      ? verification.note
      : clipNote(`${verification.ok ? 'Automatic check failed' : verification.note.replace(/\.$/, '')}: the dump does not list the core tables ${missingTables.join(', ')}.`);
  return { ok, checks: verification.checks, failures: verification.failures, missingTables, note, tocKnown: toc !== null, tocEntries: toc?.tocEntries ?? 0, manifest };
}

/** The `checks` column of `backup_restore_tests`, in the contract's shape. */
export function checksForRow(result: Pick<CheckResult, 'checks' | 'tocKnown'>): {
  decrypted: boolean;
  sha256: boolean;
  tocEntries: number | null;
  filesOk?: boolean;
  restoredToScratch: false;
  auditChainOk: null;
} {
  return {
    decrypted: result.checks.decrypted,
    sha256: result.checks.sha256,
    tocEntries: result.tocKnown ? result.checks.tocEntries : null,
    ...(result.checks.filesVerified === null ? {} : { filesOk: result.checks.filesVerified }),
    restoredToScratch: false,
    auditChainOk: null,
  };
}
