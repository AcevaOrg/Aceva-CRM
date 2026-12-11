import { describe, expect, it } from 'vitest';
import { keyIdOf } from '../backup-crypto';
import { MANIFEST_ANCHORS_MAX, MANIFEST_PREFIX, anchorInManifestText, newestManifestKeys } from './backup-anchors';
import { ManifestError, buildManifest, serializeManifest, type ManifestInput } from './backup-manifest';
import { backupObjectKey } from './backup-rules';

const RUN = '0b1c3a52-77f4-4a6e-9c0d-1f5e8d2a4b66';
const at = (day: number) => new Date(Date.UTC(2026, 10, day, 21, 0, 0));
const key = (day: number, run = RUN) => backupObjectKey('manifest', run, at(day));

function manifest(audit: ManifestInput['audit']): string {
  return serializeManifest(
    buildManifest({
      runId: RUN,
      kind: 'daily',
      trigger: 'scheduled',
      createdAt: at(20),
      keyId: keyIdOf(Buffer.alloc(32, 7)),
      chunkBytes: 65_536,
      database: { objectKey: backupObjectKey('db', RUN, at(20)), bytes: 10, plainBytes: 8, sha256: 'a'.repeat(64), pgDumpVersion: '17.12', schemaMigration: '20261218120200_m12_backups' },
      files: null,
      audit,
    }),
  );
}

describe('newestManifestKeys', () => {
  it('reads every manifest this program wrote, the newest first, and nothing else', () => {
    const objects = [
      { key: key(3) },
      { key: key(20) },
      { key: backupObjectKey('db', RUN, at(25)) },
      { key: backupObjectKey('files', RUN, at(25)) },
      { key: `${MANIFEST_PREFIX}notes.json` },
      { key: `${MANIFEST_PREFIX}aceva-manifest-20261130T210000Z-0b1c3a52.json.bak` },
      { key: key(11, 'ffffffff-0000-4000-8000-000000000000') },
      { key: key(11) },
    ];
    expect(newestManifestKeys(objects)).toEqual([key(20), key(11, 'ffffffff-0000-4000-8000-000000000000'), key(11), key(3)]);
    expect(newestManifestKeys([])).toEqual([]);
  });

  it('is capped, and keeps the newest', () => {
    expect(MANIFEST_ANCHORS_MAX).toBeGreaterThanOrEqual(30 + 12);
    const many = Array.from({ length: 130 }, (_, i) => ({ key: backupObjectKey('manifest', RUN, new Date(Date.UTC(2026, 0, 1) + i * 86_400_000)) }));
    const chosen = newestManifestKeys(many);
    expect(chosen).toHaveLength(MANIFEST_ANCHORS_MAX);
    expect(chosen[0]).toBe(many[129].key);
    expect(newestManifestKeys(many, 2)).toEqual([many[129].key, many[128].key]);
    expect(newestManifestKeys(many, -1)).toEqual([]);
  });
});

describe('anchorInManifestText', () => {
  it('gives the audit head of a manifest, or null when nothing was chained then', () => {
    expect(anchorInManifestText(manifest({ headSeq: 1204, headHash: 'c'.repeat(64) }))).toEqual({ headSeq: 1204, headHash: 'c'.repeat(64) });
    expect(anchorInManifestText(manifest({ headSeq: null, headHash: null }))).toBeNull();
  });

  it('refuses a text that is not a manifest', () => {
    for (const text of ['', '{', '[]', JSON.stringify({ audit: { headSeq: 1, headHash: 'c'.repeat(64) } }), manifest({ headSeq: 5, headHash: 'c'.repeat(64) }).replace('"headSeq": 5', '"headSeq": -5')]) {
      expect(() => anchorInManifestText(text), text.slice(0, 40)).toThrow(ManifestError);
    }
  });
});
