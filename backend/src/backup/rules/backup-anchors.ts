/**
 * Which copies of the audit chain head the backups hold, for the chain check (Module 12; see `audit/audit-anchor.ts`). Pure: no Nest,
 * no database, no disk.
 *
 * The newest successful `backup_runs` row gives one copy, but a database owner can rewrite it. The manifests are files in the backup
 * target, outside the database. EVERY manifest the target still holds is read (at most `MANIFEST_ANCHORS_MAX`, the newest first), not
 * only the newest one: a backup made AFTER somebody rewrote the log carries the rewritten head, and with only the newest copy that
 * single run (even an innocent "Back up now") would hide the rewrite. An older manifest still holds the old hash.
 *
 * The other side of that: after a REAL restore of an older copy, the manifests of the copies made after it describe rows the restored
 * log does not have, so the check reports it (which is true: those rows are gone) until those files are moved out of the backup
 * folder (docs/RESTORE.md).
 */
import type { ChainAnchor } from '../../audit/rules/audit-chain';
import { anchorOf, parseManifest } from './backup-manifest';
import { parseBackupObjectKey } from './backup-rules';

/** Where `backupObjectKey('manifest', ...)` puts the manifests. */
export const MANIFEST_PREFIX = 'manifest/';
/** Retention keeps 30 days of copies and 12 monthly ones (and removes their manifests with them); manual runs add a few. */
export const MANIFEST_ANCHORS_MAX = 100;
/** The `target` of the made-up rows of the development demo data: they are not copies of anything and are never compared. */
export const DEMO_BACKUP_TARGET = 'demo';

/** The keys of the manifests this program wrote (any other file is ignored), newest first by the start time in the name, at most `max`. */
export function newestManifestKeys(objects: readonly { key: string }[], max: number = MANIFEST_ANCHORS_MAX): string[] {
  return objects
    .flatMap((object) => {
      const parsed = parseBackupObjectKey(object.key);
      return parsed?.kind === 'manifest' ? [{ key: object.key, at: parsed.startedAt.getTime() }] : [];
    })
    .sort((a, b) => b.at - a.at || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
    .slice(0, Math.max(0, max))
    .map((entry) => entry.key);
}

/** The chain head a manifest carries, or null when nothing was chained then. Throws `ManifestError` for a text that is not a manifest. */
export function anchorInManifestText(text: string): ChainAnchor | null {
  const { headSeq, headHash } = anchorOf(parseManifest(text));
  return headSeq !== null && headSeq > 0 && headHash !== null ? { headSeq, headHash } : null;
}
