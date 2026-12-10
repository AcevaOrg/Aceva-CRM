import { describe, expect, it } from 'vitest';
import { keyIdOf } from '../backup-crypto';
import {
  ManifestError,
  MAX_MANIFEST_TEXT_BYTES,
  anchorOf,
  buildManifest,
  compareManifestToRun,
  manifestTextSha256,
  parseManifest,
  serializeManifest,
  type ManifestInput,
  type RunRecord,
} from './backup-manifest';

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 3 + 1));
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const HASH_D = 'd'.repeat(64);

function input(extra: Partial<ManifestInput> = {}): ManifestInput {
  return {
    runId: '0b1c3a52-77f4-4a6e-9c0d-1f5e8d2a4b66',
    kind: 'daily',
    trigger: 'scheduled',
    createdAt: new Date('2026-11-20T21:00:00.000Z'),
    keyId: keyIdOf(KEY),
    keyLabel: 'b1',
    chunkBytes: 65_536,
    database: {
      objectKey: 'db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc',
      bytes: 1_048_576,
      plainBytes: 1_000_000,
      sha256: HASH_A,
      pgDumpVersion: '17.2',
      schemaMigration: '20261218120200_m12_backups',
    },
    files: {
      objectKey: 'files/aceva-files-20261120T210000Z-0b1c3a52.acvarc.enc',
      bytes: 204_800,
      plainBytes: 200_000,
      sha256: HASH_B,
      count: 42,
      archiveSha256: HASH_C,
    },
    audit: { headSeq: 120, headHash: HASH_D },
    tableCounts: { employees: 14, audit_log: 120, journal_entries: 310 },
    ...extra,
  };
}

function runRecord(extra: Partial<RunRecord> = {}): RunRecord {
  return {
    dbRef: 'db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc',
    dbSha256: HASH_A,
    dbBytes: 1_048_576,
    filesRef: 'files/aceva-files-20261120T210000Z-0b1c3a52.acvarc.enc',
    filesSha256: HASH_B,
    filesBytes: 204_800,
    filesCount: 42,
    keyId: keyIdOf(KEY),
    auditHeadSeq: 120,
    auditHeadHash: HASH_D,
    ...extra,
  };
}

function expectInvalid(build: () => unknown, secret?: string): void {
  let caught: unknown;
  try {
    build();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ManifestError);
  expect((caught as ManifestError).code).toMatch(/invalid|too_large/);
  if (secret) expect((caught as Error).message).not.toContain(secret);
}

describe('buildManifest', () => {
  it('holds what a restore needs: the objects, their checksums, the key id, the anchor and the counts', () => {
    const manifest = buildManifest(input());
    expect(manifest).toEqual({
      format: 1,
      runRef: '0b1c3a52',
      kind: 'daily',
      trigger: 'scheduled',
      createdAt: '2026-11-20T21:00:00.000Z',
      day: '2026-11-21',
      keyId: keyIdOf(KEY),
      keyLabel: 'b1',
      encryption: { algorithm: 'aes-256-gcm-chunked', formatVersion: 1, chunkBytes: 65_536 },
      database: {
        objectKey: 'db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc',
        bytes: 1_048_576,
        plainBytes: 1_000_000,
        sha256: HASH_A,
        dumpFormat: 'custom',
        pgDumpVersion: '17.2',
        schemaMigration: '20261218120200_m12_backups',
      },
      files: { objectKey: 'files/aceva-files-20261120T210000Z-0b1c3a52.acvarc.enc', bytes: 204_800, plainBytes: 200_000, sha256: HASH_B, count: 42, archiveSha256: HASH_C },
      audit: { headSeq: 120, headHash: HASH_D },
      counts: { files: 42, tables: { employees: 14, audit_log: 120, journal_entries: 310 } },
    });
  });

  it('writes the Pakistan day (a run at 02:00 on the 21st is 21:00 UTC on the 20th)', () => {
    expect(buildManifest(input()).day).toBe('2026-11-21');
    expect(buildManifest(input({ createdAt: new Date('2026-11-20T18:59:00.000Z') })).day).toBe('2026-11-20');
  });

  it('allows a copy with no files part, no key label, and an empty audit chain', () => {
    const manifest = buildManifest(input({ files: null, keyLabel: null, audit: { headSeq: null, headHash: null }, tableCounts: undefined }));
    expect(manifest.files).toBeNull();
    expect(manifest.keyLabel).toBeUndefined();
    expect(manifest.audit).toEqual({ headSeq: null, headHash: null });
    expect(manifest.counts).toEqual({ files: 0, tables: {} });
  });

  it('refuses parts that are not valid, without repeating the bad value', () => {
    expectInvalid(() => buildManifest(input({ database: { ...input().database, sha256: 'NOT-A-HASH-secret-xyz' } })), 'secret-xyz');
    expectInvalid(() => buildManifest(input({ database: { ...input().database, objectKey: '../../etc/passwd' } })), 'passwd');
    expectInvalid(() => buildManifest(input({ keyId: KEY.toString('hex') })), KEY.toString('hex'));
    expectInvalid(() => buildManifest(input({ keyId: KEY.toString('base64') })), KEY.toString('base64'));
    expectInvalid(() => buildManifest(input({ keyLabel: 'has space' })));
    expectInvalid(() => buildManifest(input({ runId: 'not hex at all' })));
    expectInvalid(() => buildManifest(input({ chunkBytes: 0 })));
    expectInvalid(() => buildManifest(input({ createdAt: new Date('nope') })));
    expectInvalid(() => buildManifest(input({ database: { ...input().database, bytes: -1 } })));
    expectInvalid(() => buildManifest(input({ database: { ...input().database, plainBytes: 1.5 } })));
    expectInvalid(() => buildManifest(input({ tableCounts: { 'bad name; drop table x': 1 } })));
    expectInvalid(() => buildManifest(input({ tableCounts: { employees: -3 } })));
  });

  it('refuses an anchor with a number and no hash, or a hash and no number', () => {
    expectInvalid(() => buildManifest(input({ audit: { headSeq: 5, headHash: null } })));
    expectInvalid(() => buildManifest(input({ audit: { headSeq: null, headHash: HASH_D } })));
  });
});

describe('serializeManifest and parseManifest', () => {
  it('write the same text every time, in a fixed order, and read it back unchanged', () => {
    const manifest = buildManifest(input());
    const text = serializeManifest(manifest);
    expect(serializeManifest(buildManifest(input()))).toBe(text);
    expect(text.endsWith('\n')).toBe(true);
    expect(text.startsWith('{\n  "format": 1,\n  "runRef": "0b1c3a52",')).toBe(true);
    expect(parseManifest(text)).toEqual(manifest);
    expect(serializeManifest(parseManifest(text))).toBe(text);
  });

  it('list the table counts in name order whatever order they came in', () => {
    const a = serializeManifest(buildManifest(input({ tableCounts: { b_table: 2, a_table: 1, c_table: 3 } })));
    const b = serializeManifest(buildManifest(input({ tableCounts: { c_table: 3, a_table: 1, b_table: 2 } })));
    expect(a).toBe(b);
    expect(a.indexOf('a_table')).toBeLessThan(a.indexOf('b_table'));
    expect(a.indexOf('b_table')).toBeLessThan(a.indexOf('c_table'));
  });

  it('give a text hash that changes with any change', () => {
    const text = serializeManifest(buildManifest(input()));
    expect(manifestTextSha256(text)).toMatch(/^[0-9a-f]{64}$/);
    expect(manifestTextSha256(text)).toBe(manifestTextSha256(text));
    expect(manifestTextSha256(text)).not.toBe(manifestTextSha256(text.replace('"daily"', '"monthly"')));
  });

  it('never hold the key, only its fingerprint', () => {
    const text = serializeManifest(buildManifest(input()));
    expect(text).not.toContain(KEY.toString('hex'));
    expect(text).not.toContain(KEY.toString('base64'));
    expect(text).toContain(`"keyId": "${keyIdOf(KEY)}"`);
    expect(keyIdOf(KEY)).toHaveLength(16);
  });

  it('refuse a manifest with a field that is not in the format, so nothing secret can be added', () => {
    const base = JSON.parse(serializeManifest(buildManifest(input()))) as Record<string, unknown>;
    for (const extra of [{ password: 'x' }, { encryptionKey: KEY.toString('base64') }, { databaseUrl: 'postgresql://u:p@h/db' }]) {
      expectInvalid(() => parseManifest(JSON.stringify({ ...base, ...extra })), 'postgresql://');
    }
    expectInvalid(() => parseManifest(JSON.stringify({ ...base, database: { ...(base.database as object), secret: 'x' } })));
  });

  it('refuse text that is not a manifest', () => {
    expectInvalid(() => parseManifest(''));
    expectInvalid(() => parseManifest('not json'));
    expectInvalid(() => parseManifest('[]'));
    expectInvalid(() => parseManifest('{}'));
    expectInvalid(() => parseManifest(JSON.stringify({ ...JSON.parse(serializeManifest(buildManifest(input()))), format: 2 })));
    expectInvalid(() => parseManifest('x'.repeat(MAX_MANIFEST_TEXT_BYTES + 1)));
  });

  it('refuse counts that disagree with the files part', () => {
    const base = JSON.parse(serializeManifest(buildManifest(input()))) as { counts: { files: number } };
    expectInvalid(() => parseManifest(JSON.stringify({ ...base, counts: { ...base.counts, files: 7 } })));
  });
});

describe('anchorOf', () => {
  it('is the audit chain head at the time of the backup', () => {
    expect(anchorOf(buildManifest(input()))).toEqual({ headSeq: 120, headHash: HASH_D });
    expect(anchorOf(buildManifest(input({ audit: { headSeq: null, headHash: null } })))).toEqual({ headSeq: null, headHash: null });
  });
});

describe('compareManifestToRun', () => {
  const manifest = buildManifest(input());

  it('finds nothing when the manifest and the run agree', () => {
    expect(compareManifestToRun(manifest, runRecord())).toEqual([]);
    expect(compareManifestToRun(manifest, runRecord({ dbBytes: null, filesBytes: null, filesCount: null }))).toEqual([]);
  });

  it('names every field that differs', () => {
    expect(compareManifestToRun(manifest, runRecord({ keyId: '0000000000000000' }))).toEqual(['keyId']);
    expect(compareManifestToRun(manifest, runRecord({ dbSha256: HASH_B }))).toEqual(['database.sha256']);
    expect(compareManifestToRun(manifest, runRecord({ dbRef: 'db/other.enc' }))).toEqual(['database.objectKey']);
    expect(compareManifestToRun(manifest, runRecord({ dbBytes: 5 }))).toEqual(['database.bytes']);
    expect(compareManifestToRun(manifest, runRecord({ filesSha256: HASH_A }))).toEqual(['files.sha256']);
    expect(compareManifestToRun(manifest, runRecord({ filesRef: null }))).toEqual(['files.objectKey']);
    expect(compareManifestToRun(manifest, runRecord({ filesCount: 41 }))).toEqual(['counts.files']);
    expect(compareManifestToRun(manifest, runRecord({ auditHeadSeq: 119 }))).toEqual(['audit.headSeq']);
    expect(compareManifestToRun(manifest, runRecord({ auditHeadHash: HASH_A }))).toEqual(['audit.headHash']);
    expect(compareManifestToRun(manifest, runRecord({ dbSha256: HASH_B, keyId: null }))).toEqual(['keyId', 'database.sha256']);
  });

  it('agrees for a copy without files', () => {
    const noFiles = buildManifest(input({ files: null }));
    expect(compareManifestToRun(noFiles, runRecord({ filesRef: null, filesSha256: null, filesBytes: null, filesCount: 0 }))).toEqual([]);
    expect(compareManifestToRun(noFiles, runRecord())).toEqual(expect.arrayContaining(['files.objectKey', 'files.sha256']));
  });
});
