import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ArchiveError } from '../backup-archive';
import { BackupCryptoError, keyIdOf } from '../backup-crypto';
import { BackupTargetError } from '../backup-target';
import { PgToolError } from '../pg-dump.runner';
import { FALLBACK_ERROR, MAX_ERROR_CHARS, BackupServiceError, containsSecret, describeFailure, secretsOf } from './backup-errors';
import { ManifestError } from './backup-manifest';

const KEY = randomBytes(32);
const KEY_B64 = KEY.toString('base64');
const DB_PASSWORD = 'p@ss w0rd/with:odd&chars';
const DB_URL = `postgresql://aceva_app:${encodeURIComponent(DB_PASSWORD)}@127.0.0.1:5432/aceva_prod`;
const DATA_KEY = randomBytes(32).toString('base64');

const secrets = secretsOf({ databaseUrl: DB_URL, backupKeyText: KEY_B64, backupKey: KEY, dataKeyText: DATA_KEY, restoreTestDatabaseUrl: null });

describe('secretsOf', () => {
  it('lists the key in every spelling, both addresses, the passwords inside them and the data key', () => {
    expect(secrets).toContain(KEY_B64);
    expect(secrets).toContain(KEY.toString('hex'));
    expect(secrets).toContain(KEY.toString('base64url'));
    expect(secrets).toContain(KEY_B64.replace(/=+$/, ''));
    expect(secrets).toContain(DB_URL);
    expect(secrets).toContain(DB_PASSWORD);
    expect(secrets).toContain(DATA_KEY);
  });

  it('lists the longest first (a whole address goes before the password inside it) and never an empty text', () => {
    expect(secrets.every((s) => s.length > 0)).toBe(true);
    for (let i = 1; i < secrets.length; i++) expect(secrets[i - 1].length).toBeGreaterThanOrEqual(secrets[i].length);
  });

  it('copes with no sources, a null key and an address that is not a postgresql address', () => {
    expect(secretsOf({})).toEqual([]);
    expect(secretsOf({ databaseUrl: 'not a url', backupKey: null })).toEqual(['not a url']);
  });
});

describe('describeFailure', () => {
  const leaks = [
    `pg_dump failed with the key ${KEY_B64} and ${KEY.toString('hex')} and ${KEY.toString('base64url')}`,
    `could not connect to ${DB_URL}`,
    `password=${DB_PASSWORD} was refused (${encodeURIComponent(DB_PASSWORD)})`,
    `data key ${DATA_KEY}`,
  ];

  for (const text of leaks) {
    it(`removes every secret from the message of the backup's own errors: ${text.slice(0, 40)}...`, () => {
      for (const error of [new PgToolError('failed', text), new BackupTargetError('write_failed', text), new BackupCryptoError('invalid_key', text), new ArchiveError('bad_entry', text), new ManifestError('invalid', text), new BackupServiceError('x', text)]) {
        const out = describeFailure(error, secrets);
        expect(containsSecret(out, secrets), out).toBe(false);
        expect(out).not.toContain(KEY_B64);
        expect(out).not.toContain(KEY.toString('hex'));
        expect(out).not.toContain('local-only');
        expect(out).not.toContain(DB_PASSWORD);
        expect(out).not.toContain(encodeURIComponent(DB_PASSWORD));
      }
    });
  }

  it('reduces an error of any OTHER kind to its code, whatever its message holds', () => {
    const os = Object.assign(new Error(`ENOENT: no such file or directory, open 'D:\\secret\\${KEY_B64}'`), { code: 'ENOENT' });
    expect(describeFailure(os, secrets)).toBe('Unexpected error (ENOENT)');
    expect(describeFailure(new TypeError(`bad ${KEY_B64}`), secrets)).toBe('Unexpected error (TypeError)');
    expect(describeFailure({ message: KEY_B64 }, secrets)).toBe('Unexpected error (error)');
    expect(describeFailure('a string with ' + KEY_B64, secrets)).toBe('Unexpected error (error)');
    expect(describeFailure(null, secrets)).toBe('Unexpected error (error)');
    expect(describeFailure(Object.assign(new Error('x'), { code: 'weird code with spaces ' + KEY_B64 }), secrets)).toBe('Unexpected error (Error)');
  });

  it('replaces a drive path, flattens line breaks and control characters and caps the length', () => {
    const out = describeFailure(new BackupTargetError('write_failed', `Could not write D:\\aceva-backups\\db\\file.enc\nsecond line\t\u0000end`), secrets);
    expect(out).toBe('Could not write <path> second line end');
    expect([...out].some((char) => (char.codePointAt(0) ?? 0) < 0x20)).toBe(false);
    const long = describeFailure(new PgToolError('failed', 'x'.repeat(5000)), secrets);
    expect(long.length).toBe(MAX_ERROR_CHARS);
    expect(long.endsWith('...')).toBe(true);
  });

  it('never returns an empty text (the database column needs at least one character)', () => {
    expect(describeFailure(new PgToolError('failed', '   '), secrets)).toBe(FALLBACK_ERROR);
    expect(describeFailure(new PgToolError('failed', '\n\t'), secrets)).toBe(FALLBACK_ERROR);
  });

  it('keeps an ordinary message as it is', () => {
    expect(describeFailure(new BackupServiceError('x', 'The database copy was not stored'), secrets)).toBe('The database copy was not stored');
    expect(describeFailure(new BackupTargetError('invalid_key', 'Refused a backup object key: the key is empty'), secrets)).toBe('Refused a backup object key: the key is empty');
  });

  it('is consistent with the key fingerprint: the fingerprint is not a secret and is kept', () => {
    const fingerprint = keyIdOf(KEY);
    expect(describeFailure(new BackupServiceError('x', `key ${fingerprint} is unknown`), secrets)).toContain(fingerprint);
  });
});

describe('containsSecret', () => {
  it('finds a secret anywhere in a text and ignores empty secrets', () => {
    expect(containsSecret(`abc ${KEY_B64} def`, secrets)).toBe(true);
    expect(containsSecret('nothing here', secrets)).toBe(false);
    expect(containsSecret('anything', [''])).toBe(false);
  });
});
