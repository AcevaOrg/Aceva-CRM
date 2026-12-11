/**
 * The manifest of a backup copy (Module 12, design 5.2): a small plain JSON file stored next to the encrypted objects. Pure, no Nest and
 * no database.
 *
 * It says what the copy holds and how to check it: the object keys, the size and SHA-256 of each encrypted object, the id of the key
 * that encrypted them (a fingerprint, never the key), the row counts, and the audit chain's newest row number and hash at the time of the
 * backup (the outside anchor: a log rewritten later no longer matches the anchor in an old backup).
 *
 * The manifest is not secret and not encrypted, so it holds no key, no password, no connection string and no person. It is read with a
 * strict schema: a field that is not listed is refused, so nothing sensitive can be added by accident or by an attacker's edit.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_CHUNK_BYTES } from '../backup-crypto';
import { unsafeObjectKeyReason } from '../backup-target';
import { pkDate } from '../../common/pakistan-time';

export const MANIFEST_FORMAT = 1;
export const MAX_MANIFEST_TEXT_BYTES = 1024 * 1024;

export class ManifestError extends Error {
  constructor(
    readonly code: 'invalid' | 'too_large',
    message: string,
  ) {
    super(message);
    this.name = 'ManifestError';
  }
}

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'a SHA-256 in lower-case hexadecimal');
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const objectKey = z.string().refine((key) => unsafeObjectKeyReason(key) === null, 'an object key');

const databaseSchema = z.strictObject({
  objectKey,
  /** Size of the encrypted object. */
  bytes: count,
  /** Size of the dump before encryption. */
  plainBytes: count,
  /** SHA-256 of the encrypted object. */
  sha256,
  dumpFormat: z.literal('custom'),
  pgDumpVersion: z.string().min(1).max(40).nullable(),
  /** The newest applied migration, so a restore knows which schema it is getting. */
  schemaMigration: z.string().min(1).max(120).nullable(),
});

const filesSchema = z.strictObject({
  objectKey,
  bytes: count,
  plainBytes: count,
  sha256,
  count,
  /** SHA-256 of the archive's own manifest (every file name, size and hash). */
  archiveSha256: sha256,
});

export const backupManifestSchema = z
  .strictObject({
    format: z.literal(MANIFEST_FORMAT),
    /** The first 8 characters of the run id, as in the object keys. */
    runRef: z.string().regex(/^[0-9a-f]{8}$/),
    kind: z.enum(['daily', 'monthly']),
    trigger: z.enum(['scheduled', 'manual']),
    /** UTC, ISO. */
    createdAt: z.iso.datetime(),
    /** The Pakistan day of the backup. */
    day: z.iso.date(),
    /** A fingerprint of the key (`keyIdOf`): 16 hexadecimal characters. Never the key. */
    keyId: z.string().regex(/^[0-9a-f]{16}$/),
    /** The name the owner gave the key (BACKUP_ENCRYPTION_KEY_ID), for rotation. */
    keyLabel: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/).optional(),
    encryption: z.strictObject({ algorithm: z.literal('aes-256-gcm-chunked'), formatVersion: z.literal(1), chunkBytes: z.number().int().min(1).max(MAX_CHUNK_BYTES) }),
    database: databaseSchema,
    files: filesSchema.nullable(),
    /** The audit chain at the time of the backup. Both null while nothing is chained. */
    audit: z.strictObject({ headSeq: count.nullable(), headHash: sha256.nullable() }).refine((a) => (a.headSeq === null) === (a.headHash === null), 'the audit head number and hash go together'),
    counts: z.strictObject({
      files: count,
      /** Row counts of key tables, compared with a scratch restore. */
      tables: z.record(z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/), count),
    }),
  })
  .refine((m) => m.counts.files === (m.files?.count ?? 0), { message: 'counts.files must equal files.count', path: ['counts', 'files'] });

export type BackupManifest = z.infer<typeof backupManifestSchema>;

// ---------- building ----------

export interface ManifestInput {
  /** The run id (a UUID); only its first 8 characters are written. */
  runId: string;
  kind: 'daily' | 'monthly';
  trigger: 'scheduled' | 'manual';
  createdAt: Date;
  keyId: string;
  keyLabel?: string | null;
  chunkBytes: number;
  database: {
    objectKey: string;
    bytes: number;
    plainBytes: number;
    sha256: string;
    pgDumpVersion: string | null;
    schemaMigration: string | null;
  };
  files: { objectKey: string; bytes: number; plainBytes: number; sha256: string; count: number; archiveSha256: string } | null;
  audit: { headSeq: number | null; headHash: string | null };
  tableCounts?: Readonly<Record<string, number>>;
}

function describeIssues(error: z.ZodError): string {
  // Only where the problem is and what was expected: never the value (a bad value may be a secret or hostile text).
  return error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || 'manifest'}: ${issue.message}`)
    .join('; ');
}

/** Builds and checks the manifest of a run. Throws `ManifestError` when a part is not valid (a bad hash, a bad key). */
export function buildManifest(input: ManifestInput): BackupManifest {
  const candidate = {
    format: MANIFEST_FORMAT,
    runRef: input.runId.toLowerCase().replace(/-/g, '').slice(0, 8),
    kind: input.kind,
    trigger: input.trigger,
    createdAt: Number.isNaN(input.createdAt.getTime()) ? 'invalid' : input.createdAt.toISOString(),
    day: Number.isNaN(input.createdAt.getTime()) ? 'invalid' : pkDate(input.createdAt),
    keyId: input.keyId,
    ...(input.keyLabel ? { keyLabel: input.keyLabel } : {}),
    encryption: { algorithm: 'aes-256-gcm-chunked', formatVersion: 1, chunkBytes: input.chunkBytes },
    database: { objectKey: input.database.objectKey, bytes: input.database.bytes, plainBytes: input.database.plainBytes, sha256: input.database.sha256, dumpFormat: 'custom', pgDumpVersion: input.database.pgDumpVersion, schemaMigration: input.database.schemaMigration },
    files: input.files
      ? { objectKey: input.files.objectKey, bytes: input.files.bytes, plainBytes: input.files.plainBytes, sha256: input.files.sha256, count: input.files.count, archiveSha256: input.files.archiveSha256 }
      : null,
    audit: { headSeq: input.audit.headSeq, headHash: input.audit.headHash },
    counts: { files: input.files?.count ?? 0, tables: { ...(input.tableCounts ?? {}) } },
  };
  const parsed = backupManifestSchema.safeParse(candidate);
  if (!parsed.success) throw new ManifestError('invalid', `The backup manifest is not valid (${describeIssues(parsed.error)})`);
  return parsed.data;
}

/** The manifest as the text stored next to the copy: fixed key order, two-space indent, a final line break. */
export function serializeManifest(manifest: BackupManifest): string {
  const ordered = {
    format: manifest.format,
    runRef: manifest.runRef,
    kind: manifest.kind,
    trigger: manifest.trigger,
    createdAt: manifest.createdAt,
    day: manifest.day,
    keyId: manifest.keyId,
    ...(manifest.keyLabel ? { keyLabel: manifest.keyLabel } : {}),
    encryption: { algorithm: manifest.encryption.algorithm, formatVersion: manifest.encryption.formatVersion, chunkBytes: manifest.encryption.chunkBytes },
    database: {
      objectKey: manifest.database.objectKey,
      bytes: manifest.database.bytes,
      plainBytes: manifest.database.plainBytes,
      sha256: manifest.database.sha256,
      dumpFormat: manifest.database.dumpFormat,
      pgDumpVersion: manifest.database.pgDumpVersion,
      schemaMigration: manifest.database.schemaMigration,
    },
    files: manifest.files
      ? {
          objectKey: manifest.files.objectKey,
          bytes: manifest.files.bytes,
          plainBytes: manifest.files.plainBytes,
          sha256: manifest.files.sha256,
          count: manifest.files.count,
          archiveSha256: manifest.files.archiveSha256,
        }
      : null,
    audit: { headSeq: manifest.audit.headSeq, headHash: manifest.audit.headHash },
    counts: { files: manifest.counts.files, tables: Object.fromEntries(Object.entries(manifest.counts.tables).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) },
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** The SHA-256 (hex) of the manifest text, for reports and for noticing that a stored manifest was changed. */
export function manifestTextSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ---------- reading ----------

/** Reads a manifest text with the strict schema. Throws `ManifestError` for anything that is not a valid manifest. */
export function parseManifest(text: string): BackupManifest {
  if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_TEXT_BYTES) throw new ManifestError('too_large', 'The backup manifest is far larger than expected');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ManifestError('invalid', 'The backup manifest is not valid JSON');
  }
  const parsed = backupManifestSchema.safeParse(json);
  if (!parsed.success) throw new ManifestError('invalid', `The backup manifest is not valid (${describeIssues(parsed.error)})`);
  return parsed.data;
}

/** The audit chain anchor of a manifest: the newest row number and its hash, or nulls. */
export function anchorOf(manifest: BackupManifest): { headSeq: number | null; headHash: string | null } {
  return { headSeq: manifest.audit.headSeq, headHash: manifest.audit.headHash };
}

/** What the `backup_runs` row says about the same copy (the values the manifest must agree with). */
export interface RunRecord {
  dbRef: string | null;
  dbSha256: string | null;
  dbBytes: number | null;
  filesRef: string | null;
  filesSha256: string | null;
  filesBytes: number | null;
  filesCount: number | null;
  keyId: string | null;
  auditHeadSeq: number | null;
  auditHeadHash: string | null;
}

/**
 * Compares a manifest with the run row and returns the names of the fields that differ (empty when they agree). A copy whose manifest and
 * database row disagree is not trusted for a restore.
 */
export function compareManifestToRun(manifest: BackupManifest, run: RunRecord): string[] {
  const different: string[] = [];
  if (manifest.keyId !== run.keyId) different.push('keyId');
  if (manifest.database.objectKey !== run.dbRef) different.push('database.objectKey');
  if (manifest.database.sha256 !== run.dbSha256) different.push('database.sha256');
  if (run.dbBytes !== null && manifest.database.bytes !== run.dbBytes) different.push('database.bytes');
  if ((manifest.files?.objectKey ?? null) !== run.filesRef) different.push('files.objectKey');
  if ((manifest.files?.sha256 ?? null) !== run.filesSha256) different.push('files.sha256');
  if (run.filesBytes !== null && (manifest.files?.bytes ?? null) !== run.filesBytes) different.push('files.bytes');
  if (run.filesCount !== null && manifest.counts.files !== run.filesCount) different.push('counts.files');
  if (manifest.audit.headSeq !== run.auditHeadSeq) different.push('audit.headSeq');
  if (manifest.audit.headHash !== run.auditHeadHash) different.push('audit.headHash');
  return different;
}
