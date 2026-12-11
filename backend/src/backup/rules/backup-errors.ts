/**
 * What a failed backup says about itself (Module 12). Pure: no Nest, no database, no files.
 *
 * The text is stored in `backup_runs.error` (1 to 1000 characters, no control characters) and logged. It must never hold a secret:
 * not the backup key (in any spelling), not a database password, not a connection string, and not a path on this computer. Errors of
 * the backup's own kinds (the dump tool, the target, the encryption, the archive, the manifest) already write safe messages, which are
 * scrubbed once more here. ANY OTHER error (a library, the operating system) is reduced to its code: its text may hold anything.
 */
import { ArchiveError } from '../backup-archive';
import { BackupCryptoError } from '../backup-crypto';
import { BackupTargetError } from '../backup-target';
import { PgToolError, parseDatabaseUrl, scrubSecrets } from '../pg-dump.runner';
import { ManifestError } from './backup-manifest';

export const MAX_ERROR_CHARS = 400;
export const FALLBACK_ERROR = 'The backup failed';

/** A failure that the backup service raises itself; its message is written to be shown. */
export class BackupServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BackupServiceError';
  }
}

export interface SecretSources {
  /** DATABASE_URL (holds the database password). */
  databaseUrl?: string | null;
  restoreTestDatabaseUrl?: string | null;
  /** BACKUP_ENCRYPTION_KEY as it is written in the environment. */
  backupKeyText?: string | null;
  /** The 32 key bytes, when the key could be read. */
  backupKey?: Buffer | null;
  /** DATA_ENCRYPTION_KEY: not used by the backup, but never to be shown either. */
  dataKeyText?: string | null;
}

/** Every text that must never appear in an error: the keys in every spelling, the database addresses and the passwords inside them. */
export function secretsOf(sources: SecretSources): string[] {
  const secrets = new Set<string>();
  const add = (value: string | null | undefined): void => {
    if (typeof value === 'string' && value.length > 0) secrets.add(value);
  };
  for (const url of [sources.databaseUrl, sources.restoreTestDatabaseUrl]) {
    if (!url) continue;
    add(url);
    try {
      add(parseDatabaseUrl(url).password);
    } catch {
      // an address that cannot be read still has its whole text scrubbed above
    }
  }
  add(sources.backupKeyText);
  add(sources.dataKeyText);
  if (sources.backupKey && sources.backupKey.length > 0) {
    add(sources.backupKey.toString('base64'));
    add(sources.backupKey.toString('base64').replace(/=+$/, ''));
    add(sources.backupKey.toString('base64url'));
    add(sources.backupKey.toString('hex'));
  }
  // longest first, so a whole address goes before the password inside it
  return [...secrets].sort((a, b) => b.length - a.length);
}

/** A short code for an error of a kind this program does not write itself: the operating system code, or the class name. */
function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Za-z0-9_]{2,40}$/.test(code)) return code;
    const name = (error as { name?: unknown }).name;
    if (typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name)) return name;
  }
  return 'error';
}

function isOwnError(error: unknown): error is Error {
  return (
    error instanceof BackupServiceError ||
    error instanceof PgToolError ||
    error instanceof BackupTargetError ||
    error instanceof BackupCryptoError ||
    error instanceof ArchiveError ||
    error instanceof ManifestError
  );
}

/** A Windows path (a drive letter, a colon and a slash) in a message. */
const DRIVE_PATH = /[A-Za-z]:[\\/][^\s'",;)\]]*/g;

/** One line without control characters (a code loop, not a regular expression, so the linter stays quiet). */
function oneLine(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? ' ' : char;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * The text to store and show for a failure. Safe to put in `backup_runs.error`: 1 to 400 characters, one line, with every secret
 * (as listed in `secrets`) replaced by `***` and every drive path by `<path>`.
 */
export function describeFailure(error: unknown, secrets: readonly string[]): string {
  const raw = isOwnError(error) ? error.message : `Unexpected error (${codeOf(error)})`;
  const scrubbed = scrubSecrets(raw, secrets).replace(DRIVE_PATH, '<path>');
  const line = oneLine(scrubbed);
  if (line === '') return FALLBACK_ERROR;
  return line.length > MAX_ERROR_CHARS ? `${line.slice(0, MAX_ERROR_CHARS - 3)}...` : line;
}

/** True when the text contains any of the secrets (used by tests and by the last check before a text is stored). */
export function containsSecret(text: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => secret.length > 0 && text.includes(secret));
}
