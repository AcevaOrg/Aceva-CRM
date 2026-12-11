/**
 * Where backup copies are stored (Module 12, design 5.2). The encryption happens BEFORE the target, so a target (this server's disk now,
 * a remote store later) only ever sees encrypted bytes. A new target implements this interface and nothing else changes.
 *
 * Object keys are made by the program (`backupObjectKey` in rules/backup-rules.ts), never typed by a person, and every target refuses
 * any other shape of key: letters, digits, dot, dash and underscore, parts separated by "/", no "..", no absolute path, no drive
 * letter, no backslash.
 */
import type { Readable } from 'node:stream';

export interface BackupObjectInfo {
  key: string;
  bytes: number;
  modifiedAt: Date;
}

export interface BackupTargetDescription {
  name: string;
  /** Where the copies are (shown on the screen: "D:/aceva-backups"). Never a key, never the path of one file. */
  location: string;
  /** True only for a store on another machine or site. A folder on this server is not off-site. */
  offsite: boolean;
}

export interface BackupTarget {
  readonly name: string;
  describe(): BackupTargetDescription;
  /** Stores the (already encrypted) bytes under the key. Never replaces an existing object. Returns the size and SHA-256 (hex) of what was stored. */
  put(key: string, source: Readable | AsyncIterable<Uint8Array>): Promise<{ bytes: number; sha256: string }>;
  /** The bytes of an object. Throws `not_found` when there is none. */
  get(key: string): Promise<Readable>;
  /** Size and time of an object, or null when there is none. */
  head(key: string): Promise<{ bytes: number; modifiedAt: Date } | null>;
  /** Every finished object whose key starts with the prefix ("" lists all), by key. Half-written objects are never listed. */
  list(prefix: string): Promise<BackupObjectInfo[]>;
  /** Removes an object. Removing one that is not there is not an error. */
  delete(key: string): Promise<void>;
}

export type BackupTargetErrorCode = 'invalid_key' | 'invalid_root' | 'root_on_system_drive' | 'outside_root' | 'exists' | 'not_found' | 'write_failed';

export class BackupTargetError extends Error {
  constructor(
    readonly code: BackupTargetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BackupTargetError';
  }
}

export const MAX_OBJECT_KEY_CHARS = 200;
export const MAX_OBJECT_KEY_PARTS = 6;
/** The marker a target puts in the name of a half-written file; a key may never contain it. */
export const PARTIAL_MARKER = '.partial-';

const KEY_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Why a key is refused, or null when it is a good object key. */
export function unsafeObjectKeyReason(key: unknown): string | null {
  if (typeof key !== 'string' || key.length === 0) return 'the key is empty';
  if (key.length > MAX_OBJECT_KEY_CHARS) return 'the key is too long';
  if (key.includes(PARTIAL_MARKER)) return 'the key looks like a half-written file';
  const parts = key.split('/');
  if (parts.length > MAX_OBJECT_KEY_PARTS) return 'the key has too many parts';
  for (const part of parts) {
    if (!KEY_PART.test(part)) return 'the key may only use letters, digits, dot, dash and underscore in parts that start with a letter or digit, separated by "/"';
    if (/[.]$/.test(part)) return 'a part of the key ends in a dot';
    if (WINDOWS_DEVICE.test(part.split('.')[0])) return 'a part of the key is a reserved device name';
  }
  return null;
}

/** Throws `BackupTargetError('invalid_key')` for a key that is not a good object key. */
export function assertSafeObjectKey(key: unknown): asserts key is string {
  const reason = unsafeObjectKeyReason(key);
  if (reason !== null) throw new BackupTargetError('invalid_key', `Refused a backup object key: ${reason}`);
}

/** A listing prefix: empty, or key characters with "/" ("db/", "db/aceva-db-2026"), never ".." or a leading slash. */
export function assertSafeKeyPrefix(prefix: unknown): asserts prefix is string {
  if (typeof prefix !== 'string') throw new BackupTargetError('invalid_key', 'Refused a backup listing prefix: it is not text');
  if (prefix === '') return;
  if (prefix.length > MAX_OBJECT_KEY_CHARS || !/^[A-Za-z0-9._/-]+$/.test(prefix) || prefix.startsWith('/') || prefix.includes('//') || prefix.split('/').some((part) => part === '..' || part === '.')) {
    throw new BackupTargetError('invalid_key', 'Refused a backup listing prefix: it may only use letters, digits, dot, dash, underscore and "/"');
  }
}
