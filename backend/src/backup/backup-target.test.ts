import { describe, expect, it } from 'vitest';
import { BackupTargetError, MAX_OBJECT_KEY_CHARS, assertSafeKeyPrefix, assertSafeObjectKey, unsafeObjectKeyReason } from './backup-target';

describe('object keys', () => {
  it('accept the keys the program makes', () => {
    for (const key of [
      'db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc',
      'files/aceva-files-20261120T210000Z-0b1c3a52.acvarc.enc',
      'manifest/aceva-manifest-20261120T210000Z-0b1c3a52.json',
      'a',
      'a/b/c',
      'Name_with-dash.and.dots',
    ]) {
      expect(unsafeObjectKeyReason(key), key).toBeNull();
      expect(() => assertSafeObjectKey(key), key).not.toThrow();
    }
  });

  it('refuse a path that could leave the folder', () => {
    for (const key of ['../x', 'a/../x', '..', '.', './a', 'a/./b', '/abs', '/etc/passwd', 'C:/x', 'C:\\x', 'c:x', '\\\\server\\share', 'a\\b', 'a//b', 'a/', '/a/', 'a/..', '%2e%2e/x']) {
      expect(unsafeObjectKeyReason(key), key).not.toBeNull();
      expect(() => assertSafeObjectKey(key), key).toThrow(BackupTargetError);
    }
  });

  it('refuse empty, hidden, odd and Windows-special names', () => {
    for (const key of ['', '.hidden', 'a/.hidden', 'has space', 'tab\tname', 'new\nline', 'nul\0byte', 'a:b', 'a*b', 'a?b', 'a|b', 'a<b', 'a"b', 'é', 'con', 'db/NUL', 'db/com1.enc', 'lpt3.x', 'name.']) {
      expect(unsafeObjectKeyReason(key), JSON.stringify(key)).not.toBeNull();
    }
  });

  it('refuse a half-written name, too many parts and a key that is too long', () => {
    expect(unsafeObjectKeyReason('db/file.enc.partial-abc123')).not.toBeNull();
    expect(unsafeObjectKeyReason('a/b/c/d/e/f')).toBeNull();
    expect(unsafeObjectKeyReason('a/b/c/d/e/f/g')).not.toBeNull();
    expect(unsafeObjectKeyReason('a'.repeat(MAX_OBJECT_KEY_CHARS))).toBeNull();
    expect(unsafeObjectKeyReason('a'.repeat(MAX_OBJECT_KEY_CHARS + 1))).not.toBeNull();
  });

  it('refuse a value that is not text', () => {
    for (const key of [null, undefined, 42, {}, ['a']]) expect(unsafeObjectKeyReason(key)).not.toBeNull();
  });

  it('throw an error with the code invalid_key that does not repeat the key', () => {
    try {
      assertSafeObjectKey('../../etc/passwd');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BackupTargetError);
      expect((error as BackupTargetError).code).toBe('invalid_key');
      expect((error as Error).message).not.toContain('passwd');
    }
  });
});

describe('listing prefixes', () => {
  it('accept an empty prefix and the start of a key', () => {
    for (const prefix of ['', 'db', 'db/', 'db/aceva-db-2026', 'manifest/aceva-manifest-20261120']) expect(() => assertSafeKeyPrefix(prefix), prefix).not.toThrow();
  });

  it('refuse anything that could point outside', () => {
    for (const prefix of ['..', '../', 'a/../b', '/', '/db', 'a//b', './', 'C:', 'a\\b', 'a b', 'db/*', '%2e%2e']) {
      expect(() => assertSafeKeyPrefix(prefix), prefix).toThrow(BackupTargetError);
    }
    expect(() => assertSafeKeyPrefix(5 as unknown as string)).toThrow(BackupTargetError);
  });
});
