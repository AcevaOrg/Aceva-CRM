/**
 * The objects of a backup run that this program may remove or send (Module 12). Pure.
 */
import { backupObjectKey, parseBackupObjectKey } from './backup-rules';

/** What is needed of a run row. */
export interface OwnObjectsRow {
  id: string;
  startedAt: Date;
  dbRef: string | null;
  filesRef: string | null;
  manifestRef: string | null;
}

/**
 * The objects of a run, but only when every recorded name is exactly the name this program gives to that kind of object for that run.
 * A run with any other name (a foreign file, a name made by hand, a demo row) gives null: retention never deletes it, and the off-site
 * copy never sends or removes it.
 */
export function ownObjectsOf(row: OwnObjectsRow): string[] | null {
  const objects: string[] = [];
  for (const [kind, ref] of [['db', row.dbRef], ['files', row.filesRef], ['manifest', row.manifestRef]] as const) {
    if (ref === null) continue;
    const parsed = parseBackupObjectKey(ref);
    if (!parsed || parsed.kind !== kind || ref !== backupObjectKey(kind, row.id, row.startedAt)) return null;
    objects.push(ref);
  }
  return objects;
}
