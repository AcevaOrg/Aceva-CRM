import { describe, expect, it } from 'vitest';
import { archiveManifestSha256, type ArchiveManifest } from '../backup-archive';
import { keyIdOf } from '../backup-crypto';
import { buildManifest, type BackupManifest, type RunRecord } from './backup-manifest';
import {
  FAILURE_WORDS,
  NOTE_MAX_CHARS,
  NOTE_MIN_CHARS,
  RestoreCheckError,
  clipNote,
  evaluateRestoreVerification,
  parsePgRestoreList,
  type PgRestoreList,
  type RestoreFailureCode,
  type RestoreVerificationInput,
} from './restore-verification';

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 40));
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_D = 'd'.repeat(64);

const LISTING = [
  ';',
  '; Archive created at 2026-11-20 21:00:05 UTC',
  ';     dbname: aceva',
  ';     TOC Entries: 6',
  ';     Compression: gzip',
  ';     Dump Version: 1.15-0',
  ';     Format: CUSTOM',
  ';     Integer: 4 bytes',
  ';     Dumped from database version: 17.2',
  ';     Dumped by pg_dump version: 17.2',
  ';',
  ';',
  '; Selected TOC Entries:',
  ';',
  '3849; 1262 16384 DATABASE - aceva postgres',
  '219; 1259 16401 TABLE public employees postgres',
  '220; 1259 16410 TABLE public audit_log postgres',
  '3401; 0 16401 TABLE DATA public employees postgres',
  '3402; 0 16410 TABLE DATA public audit_log postgres',
  '3500; 2606 16420 CONSTRAINT public employees employees_pkey postgres',
  '',
].join('\n');

const ARCHIVE: ArchiveManifest = {
  format: 1,
  count: 2,
  totalBytes: 30,
  files: [
    { path: 'a.txt', size: 10, sha256: HASH_A },
    { path: 'b/c.bin', size: 20, sha256: HASH_B },
  ],
};

function manifestWith(files: boolean): BackupManifest {
  return buildManifest({
    runId: '0b1c3a52-77f4-4a6e-9c0d-1f5e8d2a4b66',
    kind: 'daily',
    trigger: 'scheduled',
    createdAt: new Date('2026-11-20T21:00:00.000Z'),
    keyId: keyIdOf(KEY),
    chunkBytes: 65_536,
    database: { objectKey: 'db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc', bytes: 1_048_576, plainBytes: 1_000_000, sha256: HASH_A, pgDumpVersion: '17.2', schemaMigration: '20261218120200_m12_backups' },
    files: files ? { objectKey: 'files/aceva-files-20261120T210000Z-0b1c3a52.acvarc.enc', bytes: 4096, plainBytes: 3000, sha256: HASH_B, count: 2, archiveSha256: archiveManifestSha256(ARCHIVE) } : null,
    audit: { headSeq: 120, headHash: HASH_D },
    tableCounts: { employees: 14, audit_log: 120 },
  });
}

function runFor(manifest: BackupManifest): RunRecord {
  return {
    dbRef: manifest.database.objectKey,
    dbSha256: manifest.database.sha256,
    dbBytes: manifest.database.bytes,
    filesRef: manifest.files?.objectKey ?? null,
    filesSha256: manifest.files?.sha256 ?? null,
    filesBytes: manifest.files?.bytes ?? null,
    filesCount: manifest.counts.files,
    keyId: manifest.keyId,
    auditHeadSeq: manifest.audit.headSeq,
    auditHeadHash: manifest.audit.headHash,
  };
}

const TOC: PgRestoreList = parsePgRestoreList(LISTING);

function good(withFiles = true, withScratch = false): RestoreVerificationInput {
  const manifest = manifestWith(withFiles);
  return {
    manifest,
    run: runFor(manifest),
    database: { actualSha256: HASH_A, decrypted: true, plainBytes: 1_000_000, toc: TOC },
    files: withFiles ? { actualSha256: HASH_B, decrypted: true, plainBytes: 3000, archive: ARCHIVE } : null,
    scratch: withScratch ? { restored: true, tableCounts: { employees: 14, audit_log: 120 }, auditChainOk: true } : null,
  };
}

describe('parsePgRestoreList', () => {
  it('counts the entries and reads the header of a listing', () => {
    expect(TOC).toEqual({ tocEntries: 6, declaredEntries: 6, format: 'CUSTOM', dumpVersion: '1.15-0', database: 'aceva', tables: 2, tableData: 2 });
  });

  it('reads a listing with Windows line breaks and no final line break', () => {
    expect(parsePgRestoreList(LISTING.replace(/\n/g, '\r\n').trimEnd())).toEqual(TOC);
  });

  it('counts a listing with entries but no header', () => {
    const parsed = parsePgRestoreList('219; 1259 16401 TABLE public employees postgres\n220; 1259 16410 SEQUENCE public x_seq postgres\n');
    expect(parsed).toMatchObject({ tocEntries: 2, declaredEntries: null, format: null, tables: 1, tableData: 0 });
  });

  it('reads the listing of an empty dump as zero entries', () => {
    expect(parsePgRestoreList(';\n; Archive created at 2026-11-20\n;     TOC Entries: 0\n;     Format: CUSTOM\n').tocEntries).toBe(0);
  });

  it('refuses text that is not a listing (an error message, an empty output)', () => {
    for (const bad of ['', '   \n', 'pg_restore: error: could not open input file: No such file or directory\n', 'FATAL: password authentication failed']) {
      expect(() => parsePgRestoreList(bad), bad).toThrow(RestoreCheckError);
    }
  });
});

describe('evaluateRestoreVerification', () => {
  it('passes a good copy with a files part and says what was checked', () => {
    const result = evaluateRestoreVerification(good());
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.checks).toEqual({ decrypted: true, sha256: true, tocEntries: 6, filesVerified: true, restoredToScratch: false, auditChainOk: null });
    expect(result.note).toBe('Automatic check passed: the copy decrypts completely, the checksums match and the dump lists 6 entries, and every file in the files copy checks out.');
  });

  it('passes a copy with no files part', () => {
    const result = evaluateRestoreVerification(good(false));
    expect(result.ok).toBe(true);
    expect(result.checks.filesVerified).toBeNull();
    expect(result.note).not.toContain('files copy');
  });

  it('passes a scratch restore with matching counts and a verified audit chain', () => {
    const result = evaluateRestoreVerification(good(true, true));
    expect(result.ok).toBe(true);
    expect(result.checks).toMatchObject({ restoredToScratch: true, auditChainOk: true });
    expect(result.note).toContain('restored into the scratch database');
  });

  it('accepts a scratch restore that has no audit result (null) and extra tables', () => {
    const input = good(true, true);
    input.scratch = { restored: true, tableCounts: { employees: 14, audit_log: 120, other: 9 }, auditChainOk: null };
    const result = evaluateRestoreVerification(input);
    expect(result.ok).toBe(true);
    expect(result.checks.auditChainOk).toBeNull();
  });

  const failureCases: Array<[RestoreFailureCode, (input: RestoreVerificationInput) => void, Partial<ReturnType<typeof evaluateRestoreVerification>['checks']>]> = [
    ['manifest_unreadable', (i) => void (i.manifest = null), {}],
    ['manifest_differs_from_run', (i) => void (i.run = { ...i.run, keyId: '0000000000000000' }), {}],
    ['db_checksum', (i) => void (i.database.actualSha256 = HASH_B), { sha256: false }],
    ['db_decrypt', (i) => void ((i.database.decrypted = false), (i.database.plainBytes = null)), { decrypted: false }],
    ['db_size', (i) => void (i.database.plainBytes = 999_999), {}],
    ['toc_unreadable', (i) => void (i.database.toc = null), { tocEntries: 0 }],
    ['toc_empty', (i) => void (i.database.toc = { ...TOC, tocEntries: 0 }), { tocEntries: 0 }],
    ['files_checksum', (i) => void (i.files!.actualSha256 = HASH_A), { sha256: false, filesVerified: false }],
    ['files_decrypt', (i) => void ((i.files!.decrypted = false), (i.files!.plainBytes = null)), { decrypted: false, filesVerified: false }],
    ['files_archive', (i) => void (i.files!.archive = null), { filesVerified: false }],
  ];
  for (const [code, change, expectedChecks] of failureCases) {
    it(`fails with ${code}`, () => {
      const input = good();
      change(input);
      const result = evaluateRestoreVerification(input);
      expect(result.ok).toBe(false);
      expect(result.failures).toContain(code);
      expect(result.checks).toMatchObject(expectedChecks);
      expect(result.note).toContain(FAILURE_WORDS[code]);
      expect(result.note.startsWith('Automatic check failed: ')).toBe(true);
    });
  }

  it('fails when the files part is missing although the manifest lists one', () => {
    const input = good();
    input.files = null;
    const result = evaluateRestoreVerification(input);
    expect(result.ok).toBe(false);
    expect(result.failures).toContain('files_checksum');
    expect(result.checks.filesVerified).toBe(false);
  });

  it('fails when the files archive lists other files than the manifest says', () => {
    const input = good();
    input.files!.archive = { ...ARCHIVE, files: [ARCHIVE.files[0], { path: 'b/c.bin', size: 20, sha256: HASH_A }] };
    expect(evaluateRestoreVerification(input).failures).toEqual(['files_archive']);
    const fewer = good();
    fewer.files!.archive = { ...ARCHIVE, count: 1, totalBytes: 10, files: [ARCHIVE.files[0]] };
    expect(evaluateRestoreVerification(fewer).failures).toEqual(['files_archive']);
  });

  it('fails when the decrypted files archive is not the size the manifest says', () => {
    const input = good();
    input.files!.plainBytes = 2999;
    expect(evaluateRestoreVerification(input).failures).toEqual(['files_archive']);
  });

  it('fails a scratch restore that did not restore, that has other row counts, or whose audit chain does not verify', () => {
    const notRestored = good(true, true);
    notRestored.scratch = { restored: false, tableCounts: {}, auditChainOk: null };
    expect(evaluateRestoreVerification(notRestored)).toMatchObject({ ok: false, failures: ['scratch_restore'], checks: { restoredToScratch: false } });

    const counts = good(true, true);
    counts.scratch = { restored: true, tableCounts: { employees: 14, audit_log: 119 }, auditChainOk: true };
    expect(evaluateRestoreVerification(counts).failures).toEqual(['scratch_counts']);

    const missingTable = good(true, true);
    missingTable.scratch = { restored: true, tableCounts: { employees: 14 }, auditChainOk: true };
    expect(evaluateRestoreVerification(missingTable).failures).toEqual(['scratch_counts']);

    const chain = good(true, true);
    chain.scratch = { restored: true, tableCounts: { employees: 14, audit_log: 120 }, auditChainOk: false };
    expect(evaluateRestoreVerification(chain)).toMatchObject({ ok: false, failures: ['audit_chain'], checks: { restoredToScratch: true, auditChainOk: false } });
  });

  it('lists every failure it finds, once each, not only the first', () => {
    const input = good();
    input.database.actualSha256 = HASH_B;
    input.database.decrypted = false;
    input.database.plainBytes = null;
    input.database.toc = null;
    input.files = { ...input.files!, actualSha256: HASH_A, decrypted: false, plainBytes: null, archive: null };
    const result = evaluateRestoreVerification(input);
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(['db_checksum', 'db_decrypt', 'toc_unreadable', 'files_checksum', 'files_decrypt', 'files_archive']);
    expect(new Set(result.failures).size).toBe(result.failures.length);
    expect(result.checks).toMatchObject({ decrypted: false, sha256: false, tocEntries: 0, filesVerified: false });
  });

  it('without a manifest cannot compare sizes or counts but still judges the checksums and the listing', () => {
    const input = good(true, true);
    input.manifest = null;
    const result = evaluateRestoreVerification(input);
    expect(result.failures).toEqual(['manifest_unreadable']);
  });

  it('always writes a note that fits the column and holds no checksum, key or path', () => {
    const inputs = [good(), good(false, true)];
    const broken = good(true, true);
    broken.database.actualSha256 = HASH_B;
    broken.database.decrypted = false;
    broken.database.toc = null;
    broken.files = null;
    broken.scratch = { restored: false, tableCounts: {}, auditChainOk: null };
    inputs.push(broken);
    for (const input of inputs) {
      const { note } = evaluateRestoreVerification(input);
      expect(note.length).toBeGreaterThanOrEqual(NOTE_MIN_CHARS);
      expect(note.length).toBeLessThanOrEqual(NOTE_MAX_CHARS);
      expect(note).not.toMatch(/[0-9a-f]{16}/);
      expect(note).not.toMatch(/[\\/]/);
      expect(note).not.toMatch(/[\r\n]/);
    }
  });
});

describe('clipNote', () => {
  it('keeps a good note, joins lines, and cuts a long one to 500 characters', () => {
    expect(clipNote('All good')).toBe('All good');
    expect(clipNote('first\nsecond\r\n  third')).toBe('first second third');
    const long = clipNote('x'.repeat(900));
    expect(long).toHaveLength(NOTE_MAX_CHARS);
    expect(long.endsWith('...')).toBe(true);
  });

  it('never returns fewer than 3 characters', () => {
    expect(clipNote('')).toBe('No details recorded');
    expect(clipNote('  ')).toBe('No details recorded');
    expect(clipNote('ok')).toBe('No details recorded');
    expect(clipNote('yes')).toBe('yes');
  });
});
