import { createHash } from 'node:crypto';
import { copyFileSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { BackupTargetError } from './backup-target';
import { LocalBackupTarget, type LocalFileOps } from './local-backup-target';

/**
 * These tests write real files. They use a folder made under the system temporary folder, which the run scripts point at drive D:
 * (TMP=D:/aceva-work/scratch/tmp). On a computer where it is still on drive C: the target is told it may use drive C:, only so the
 * tests can run there; the root check itself is tested with paths that are never created.
 * Files made on D:\aceva-work cannot be deleted or renamed (a Windows permission), so the tests leave their small folders behind and
 * the tests that need a real delete or rename are skipped when a probe shows the folder does not allow them.
 */
const BASE = mkdtempSync(join(tmpdir(), 'aceva-backup-target-'));
const ON_SYSTEM_DRIVE = /^[cC]:/.test(BASE);
let folderCounter = 0;

function newRoot(): string {
  folderCounter += 1;
  const root = join(BASE, `t${folderCounter}`);
  mkdirSync(root, { recursive: true });
  return root;
}

function target(root = newRoot(), ops?: Partial<LocalFileOps>): LocalBackupTarget {
  return new LocalBackupTarget({ rootDir: root, allowSystemDrive: ON_SYSTEM_DRIVE, ops });
}

/** Can this folder delete and rename files? (not on D:\aceva-work) */
function folderAllowsDelete(): boolean {
  const probe = join(BASE, 'probe-delete');
  try {
    writeFileSync(probe, 'x');
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}
const CAN_DELETE = folderAllowsDelete();

async function bytesOf(readable: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of readable) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

function sha(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

async function* generated(total: number, pieceSize = 50_000): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < total; offset += pieceSize) yield Buffer.alloc(Math.min(pieceSize, total - offset), (offset / pieceSize) % 251);
}

const KEY = 'db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc';

describe('the backup folder', () => {
  it('is refused on drive C: in every spelling, unless the override is given', () => {
    for (const root of ['C:\\aceva-backups', 'c:/aceva-backups', 'C:', 'C:\\', '\\\\?\\C:\\aceva-backups', ' C:\\aceva-backups ']) {
      let caught: unknown;
      try {
        new LocalBackupTarget({ rootDir: root });
      } catch (error) {
        caught = error;
      }
      expect(caught, root).toBeInstanceOf(BackupTargetError);
      expect((caught as BackupTargetError).code, root).toBe('root_on_system_drive');
    }
    expect(() => new LocalBackupTarget({ rootDir: 'C:\\aceva-backups', allowSystemDrive: true })).not.toThrow();
  });

  it('is accepted on another drive without touching the disk', () => {
    const made = new LocalBackupTarget({ rootDir: 'D:\\aceva-backups' });
    expect(made.describe()).toEqual({ name: 'local', location: expect.stringMatching(/aceva-backups$/), offsite: false });
    expect(existsSync('D:\\aceva-backups')).toBe(false);
  });

  it('is refused when it is empty or the top of a drive', () => {
    for (const root of ['', '   ']) {
      let caught: unknown;
      try {
        new LocalBackupTarget({ rootDir: root });
      } catch (error) {
        caught = error;
      }
      expect(caught, JSON.stringify(root)).toBeInstanceOf(BackupTargetError);
      expect((caught as BackupTargetError).code).toBe('invalid_root');
    }
    expect(() => new LocalBackupTarget({ rootDir: '/', allowSystemDrive: true })).toThrow(BackupTargetError);
  });

  it('describes itself as not off-site, with forward slashes', () => {
    const description = target().describe();
    expect(description.name).toBe('local');
    expect(description.offsite).toBe(false);
    expect(description.location).not.toContain('\\');
  });
});

describe('put, get, head and list', () => {
  it('stores bytes, returns their size and SHA-256, and gives them back', async () => {
    const local = target();
    const data = Buffer.from('encrypted bytes, as far as the target knows');
    const result = await local.put(KEY, Readable.from([data]));
    expect(result).toEqual({ bytes: data.length, sha256: sha(data) });
    expect((await bytesOf(await local.get(KEY))).equals(data)).toBe(true);
    const head = await local.head(KEY);
    expect(head?.bytes).toBe(data.length);
    expect(head?.modifiedAt).toBeInstanceOf(Date);
  });

  it('stores a stream of several hundred kilobytes without holding it in memory, and reports the right hash', async () => {
    const local = target();
    const total = 700_000;
    const all = Buffer.concat(await (async () => { const out: Buffer[] = []; for await (const p of generated(total)) out.push(p); return out; })());
    const result = await local.put('files/big.bin', generated(total));
    expect(result).toEqual({ bytes: total, sha256: sha(all) });
    expect((await bytesOf(await local.get('files/big.bin'))).equals(all)).toBe(true);
  });

  it('stores an empty object', async () => {
    const local = target();
    expect(await local.put('manifest/empty.json', Readable.from([]))).toEqual({ bytes: 0, sha256: sha(Buffer.alloc(0)) });
    expect((await local.head('manifest/empty.json'))?.bytes).toBe(0);
  });

  it('never replaces a finished object: the second put fails and the first copy stays as it was', async () => {
    const local = target();
    await local.put(KEY, Readable.from([Buffer.from('first copy')]));
    await expect(local.put(KEY, Readable.from([Buffer.from('second, different copy')]))).rejects.toMatchObject({ code: 'exists' });
    expect((await bytesOf(await local.get(KEY))).toString()).toBe('first copy');
    expect((await local.list('')).map((o) => o.key)).toEqual([KEY]);
  });

  it('writes under a temporary name first: no final object exists while the stream is still being written', async () => {
    const root = newRoot();
    const local = target(root);
    let sawFinal: boolean | null = null;
    let sawTemp: boolean | null = null;
    async function* slow(): AsyncGenerator<Buffer> {
      yield Buffer.from('part one');
      const hasTemp = () => existsSync(join(root, 'db')) && readdirSync(join(root, 'db')).some((name) => name.includes('.partial-'));
      for (let attempt = 0; attempt < 100 && !hasTemp(); attempt++) await new Promise((done) => setTimeout(done, 20));
      sawFinal = (await local.head(KEY)) !== null;
      sawTemp = hasTemp();
      yield Buffer.from(' part two');
    }
    await local.put(KEY, slow());
    expect(sawFinal).toBe(false);
    expect(sawTemp).toBe(true);
    expect((await bytesOf(await local.get(KEY))).toString()).toBe('part one part two');
  });

  it('leaves nothing under the final name when the source fails half way', async () => {
    const local = target();
    async function* failing(): AsyncGenerator<Buffer> {
      yield Buffer.from('some of the bytes');
      throw new Error('pg_dump stopped');
    }
    await expect(local.put(KEY, failing())).rejects.toMatchObject({ code: 'write_failed' });
    expect(await local.head(KEY)).toBeNull();
    expect(await local.list('')).toEqual([]);
    await expect(local.get(KEY)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('reports a missing object: get fails with not_found, head gives null, delete is quiet', async () => {
    const local = target();
    await expect(local.get('db/missing.enc')).rejects.toMatchObject({ code: 'not_found' });
    expect(await local.head('db/missing.enc')).toBeNull();
    await expect(local.delete('db/missing.enc')).resolves.toBeUndefined();
  });

  it('lists finished objects only, by key, filtered by prefix, and skips half-written and odd files', async () => {
    const root = newRoot();
    const local = target(root);
    await local.put('db/b.enc', Readable.from([Buffer.from('bb')]));
    await local.put('db/a.enc', Readable.from([Buffer.from('a')]));
    await local.put('files/c.enc', Readable.from([Buffer.from('ccc')]));
    await local.put('manifest/d.json', Readable.from([Buffer.from('dddd')]));
    writeFileSync(join(root, 'db', 'x.enc.partial-abc123'), 'half');
    writeFileSync(join(root, 'db', '.hidden'), 'odd');
    writeFileSync(join(root, 'db', 'has space.enc'), 'odd');
    expect((await local.list('')).map((o) => [o.key, o.bytes])).toEqual([['db/a.enc', 1], ['db/b.enc', 2], ['files/c.enc', 3], ['manifest/d.json', 4]]);
    expect((await local.list('db/')).map((o) => o.key)).toEqual(['db/a.enc', 'db/b.enc']);
    expect((await local.list('db/a')).map((o) => o.key)).toEqual(['db/a.enc']);
    expect(await local.list('nothing/')).toEqual([]);
  });

  it('lists nothing when the folder does not exist yet', async () => {
    const local = new LocalBackupTarget({ rootDir: join(BASE, 'not-made-yet'), allowSystemDrive: ON_SYSTEM_DRIVE });
    expect(await local.list('')).toEqual([]);
    expect(await local.head(KEY)).toBeNull();
  });
});

describe('keys that try to leave the folder', () => {
  const bad = ['../outside.enc', 'db/../../outside.enc', '/etc/passwd', 'C:/Windows/x', 'C:\\x', 'db\\x.enc', 'a//b', '', '.', '..', 'db/', '.hidden', 'con', 'db/x.enc.partial-1'];

  it('are refused by every operation, and nothing is created', async () => {
    const root = newRoot();
    const local = target(root);
    for (const key of bad) {
      await expect(local.put(key, Readable.from([Buffer.from('x')])), `put ${key}`).rejects.toMatchObject({ code: 'invalid_key' });
      await expect(local.get(key), `get ${key}`).rejects.toMatchObject({ code: 'invalid_key' });
      await expect(local.head(key), `head ${key}`).rejects.toMatchObject({ code: 'invalid_key' });
      await expect(local.delete(key), `delete ${key}`).rejects.toMatchObject({ code: 'invalid_key' });
    }
    expect(readdirSync(root)).toEqual([]);
    expect(existsSync(join(root, '..', 'outside.enc'))).toBe(false);
  });

  it('refuse a listing prefix that points outside', async () => {
    const local = target();
    for (const prefix of ['..', '../', '/', 'C:', 'a\\b', 'db/../..']) await expect(local.list(prefix), prefix).rejects.toMatchObject({ code: 'invalid_key' });
  });

  it('cannot get out through a link or junction inside the folder', async () => {
    const root = newRoot();
    const outside = newRoot();
    writeFileSync(join(outside, 'secret.enc'), 'outside data');
    try {
      symlinkSync(outside, join(root, 'db'), 'junction');
    } catch {
      return; // this computer does not allow links for this account: nothing to test
    }
    const local = target(root);
    await expect(local.put('db/new.enc', Readable.from([Buffer.from('x')]))).rejects.toMatchObject({ code: 'outside_root' });
    expect(existsSync(join(outside, 'new.enc'))).toBe(false);
    await expect(local.get('db/secret.enc')).rejects.toMatchObject({ code: 'outside_root' });
    await expect(local.head('db/secret.enc')).rejects.toMatchObject({ code: 'outside_root' });
    await expect(local.delete('db/secret.enc')).rejects.toMatchObject({ code: 'outside_root' });
    expect(readFileSync(join(outside, 'secret.enc'), 'utf8')).toBe('outside data');
  });
});

describe('the final name', () => {
  it('falls back to a checked rename when the disk cannot make hard links', async () => {
    const calls: string[] = [];
    const local = target(newRoot(), {
      link: async () => {
        calls.push('link');
        throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' });
      },
      // a stand-in for rename that copies (this folder may not allow renames) and refuses to replace
      rename: async (from, to) => {
        calls.push('rename');
        copyFileSync(from, to, constants.COPYFILE_EXCL);
      },
      unlink: async () => {
        calls.push('unlink');
      },
    });
    const data = Buffer.from('copy through the fall-back');
    expect(await local.put(KEY, Readable.from([data]))).toEqual({ bytes: data.length, sha256: sha(data) });
    expect(calls).toEqual(['link', 'rename']);
    expect((await bytesOf(await local.get(KEY))).equals(data)).toBe(true);
  });

  it('still refuses to replace an object when the fall-back is used', async () => {
    const root = newRoot();
    const plain = target(root);
    await plain.put(KEY, Readable.from([Buffer.from('first')]));
    let renamed = false;
    const fallback = target(root, {
      link: async () => {
        throw Object.assign(new Error('not supported'), { code: 'EPERM' });
      },
      rename: async () => {
        renamed = true;
      },
    });
    await expect(fallback.put(KEY, Readable.from([Buffer.from('second')]))).rejects.toMatchObject({ code: 'exists' });
    expect(renamed).toBe(false);
    expect((await bytesOf(await plain.get(KEY))).toString()).toBe('first');
  });

  it('treats a link that finds the name taken as "exists", whatever the first check saw', async () => {
    const local = target(newRoot(), {
      link: async () => {
        throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      },
    });
    await expect(local.put(KEY, Readable.from([Buffer.from('x')]))).rejects.toMatchObject({ code: 'exists' });
  });

  it('succeeds when the second name of the finished file cannot be removed (it is never listed)', async () => {
    const local = target(newRoot(), {
      unlink: async () => {
        throw Object.assign(new Error('not allowed'), { code: 'EPERM' });
      },
    });
    const data = Buffer.from('finished object');
    await expect(local.put(KEY, Readable.from([data]))).resolves.toEqual({ bytes: data.length, sha256: sha(data) });
    expect((await local.list('')).map((o) => o.key)).toEqual([KEY]);
    expect((await bytesOf(await local.get(KEY))).equals(data)).toBe(true);
  });

  it('passes on a link failure that is not about hard links', async () => {
    const local = target(newRoot(), {
      link: async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
    });
    await expect(local.put(KEY, Readable.from([Buffer.from('x')]))).rejects.toMatchObject({ code: 'write_failed' });
    expect(await local.head(KEY)).toBeNull();
  });
});

describe('delete', () => {
  it.skipIf(!CAN_DELETE)('removes an object (needs a folder that allows deleting files)', async () => {
    const local = target();
    await local.put(KEY, Readable.from([Buffer.from('x')]));
    await local.delete(KEY);
    expect(await local.head(KEY)).toBeNull();
    expect(await local.list('')).toEqual([]);
  });

  it('asks the file system to remove exactly the object file', async () => {
    const removed: string[] = [];
    const root = newRoot();
    const local = target(root, {
      unlink: async (path) => {
        removed.push(path);
      },
    });
    await local.put(KEY, Readable.from([Buffer.from('x')]));
    removed.length = 0;
    await local.delete(KEY);
    expect(removed).toHaveLength(1);
    expect(removed[0].replace(/\\/g, '/')).toBe(`${root.replace(/\\/g, '/')}/${KEY}`);
  });

  it('reports a failure to remove without the path of the file', async () => {
    const local = target(newRoot(), {
      unlink: async () => {
        throw Object.assign(new Error('locked: D:\\secret\\folder\\file'), { code: 'EBUSY' });
      },
    });
    await local.put(KEY, Readable.from([Buffer.from('x')]));
    const error = await local.delete(KEY).catch((caught: unknown) => caught as BackupTargetError);
    expect(error).toBeInstanceOf(BackupTargetError);
    expect((error as BackupTargetError).code).toBe('write_failed');
    expect((error as BackupTargetError).message).not.toContain('secret');
  });
});

describe('sweepPartials', () => {
  it('removes old half-written files and never a finished object or a young half-written file', async () => {
    const root = newRoot();
    const removed: string[] = [];
    const local = target(root, {
      unlink: async (path) => {
        if (path.includes('.partial-')) removed.push(path);
      },
    });
    await local.put(KEY, Readable.from([Buffer.from('finished')]));
    const old = join(root, 'db', 'old.enc.partial-aaaaaa');
    const young = join(root, 'db', 'young.enc.partial-bbbbbb');
    writeFileSync(old, 'x');
    writeFileSync(young, 'y');
    const now = new Date();
    utimesSync(old, new Date(now.getTime() - 3 * 86_400_000), new Date(now.getTime() - 3 * 86_400_000));
    removed.length = 0;
    expect(await local.sweepPartials(now, 86_400_000)).toBe(1);
    expect(removed).toEqual([old]);
    expect((await local.list('')).map((o) => o.key)).toEqual([KEY]);
  });
});
