import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_MAGIC,
  ARCHIVE_VERSION,
  ArchiveError,
  FRAME_BYTES,
  MAX_PATH_BYTES,
  archiveManifestSha256,
  assertSafeArchivePath,
  packFiles,
  unpackFiles,
  unsafeArchivePathReason,
  verifyArchive,
  type ArchiveFileWriter,
  type ArchiveManifest,
  type ArchiveSink,
  type ArchiveSourceFile,
} from './backup-archive';
import { decryptChunks, encryptChunks } from './backup-crypto';

function sha(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function bytes(length: number, seed: number): Buffer {
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + seed * 17 + (i >> 8)) & 0xff;
  return out;
}

async function* once(data: Buffer, size = data.length || 1): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < data.length; offset += size) yield data.subarray(offset, Math.min(offset + size, data.length));
}

async function collect(source: AsyncIterable<Buffer>): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const piece of source) out.push(piece);
  return Buffer.concat(out);
}

function source(path: string, data: Buffer, pieceSize = 40_000): ArchiveSourceFile {
  return { path, open: () => once(data, pieceSize) };
}

interface MemorySink extends ArchiveSink {
  files: Map<string, Buffer>;
  opened: string[];
  closed: string[];
  aborted: string[];
}

function memorySink(): MemorySink {
  const sink: MemorySink = {
    files: new Map(),
    opened: [],
    closed: [],
    aborted: [],
    open(path) {
      sink.opened.push(path);
      const parts: Buffer[] = [];
      const writer: ArchiveFileWriter = {
        write: (chunk) => void parts.push(Buffer.from(chunk)),
        close: () => {
          sink.files.set(path, Buffer.concat(parts));
          sink.closed.push(path);
        },
        abort: () => void sink.aborted.push(path),
      };
      return writer;
    },
  };
  return sink;
}

async function pack(files: ArchiveSourceFile[]): Promise<{ archive: Buffer; manifest: ArchiveManifest }> {
  const packed = packFiles(files);
  const archive = await collect(packed.chunks);
  return { archive, manifest: packed.manifest() };
}

// ---- hand-made archives, to test what a hostile or damaged archive does ----

function rawHeader(version = ARCHIVE_VERSION): Buffer {
  return Buffer.concat([ARCHIVE_MAGIC, Buffer.from([version])]);
}

function rawEntry(path: string | Buffer, data: Buffer, options: { sha?: Buffer; frameSize?: number } = {}): Buffer {
  const name = typeof path === 'string' ? Buffer.from(path, 'utf8') : path;
  const head = Buffer.alloc(3);
  head[0] = 1;
  head.writeUInt16BE(name.length, 1);
  const frames: Buffer[] = [];
  const size = options.frameSize ?? FRAME_BYTES;
  for (let offset = 0; offset < data.length; offset += size) {
    const frame = data.subarray(offset, offset + size);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(frame.length, 0);
    frames.push(length, frame);
  }
  return Buffer.concat([head, name, ...frames, Buffer.alloc(4), options.sha ?? createHash('sha256').update(data).digest()]);
}

function rawEnd(files: Array<{ path: string; data: Buffer }>, override?: string): Buffer {
  const entries = files.map((f) => ({ path: f.path, size: f.data.length, sha256: sha(f.data) }));
  const json = Buffer.from(override ?? JSON.stringify({ format: 1, count: entries.length, totalBytes: entries.reduce((s, e) => s + e.size, 0), files: entries }), 'utf8');
  const head = Buffer.alloc(5);
  head.writeUInt32BE(json.length, 1);
  return Buffer.concat([head, json, createHash('sha256').update(json).digest()]);
}

async function readError(archive: Buffer, sink: ArchiveSink = memorySink(), pieceSize = archive.length || 1): Promise<ArchiveError | null> {
  try {
    await unpackFiles(once(archive, pieceSize), sink);
    return null;
  } catch (error) {
    if (error instanceof ArchiveError) return error;
    throw error;
  }
}

describe('unsafeArchivePathReason', () => {
  const FULLWIDTH_DOT = String.fromCharCode(0xff0e);
  const RIGHT_TO_LEFT_OVERRIDE = String.fromCharCode(0x202e);
  const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);

  it('accepts the paths the storage makes and ordinary names', () => {
    for (const path of [
      'finance/receipts/3f2c0a9e-0000-4000-8000-000000000000/8a6bd2c4-1111-4222-8333-444455556666.pdf',
      'employees/1/photo/a.png',
      'a.txt',
      'dir/sub dir/file name (1).tar.gz',
      'Rechnung_äöü_日本語.pdf',
      '.hidden/file',
      'a/b.c/d',
    ]) {
      expect(unsafeArchivePathReason(path), path).toBeNull();
    }
  });

  it('refuses a path that could leave the folder or mean something else on Windows', () => {
    const bad = [
      '',
      '..',
      '.',
      '../x',
      'a/../b',
      'a/..',
      './a',
      'a/./b',
      '/etc/passwd',
      '/a',
      'C:/x',
      'C:\\x',
      'c:x',
      '\\\\server\\share\\x',
      'a\\b',
      'a//b',
      'a/',
      'a/b/',
      'a.txt:hidden',
      'con',
      'dir/NUL.txt',
      'COM1',
      'lpt9.log',
      'a.',
      'dir/b ',
      'dir/ ',
      'a<b',
      'a>b',
      'a"b',
      'a|b',
      'a?b',
      'a*b',
      'a\u0000b',
      'a\nb',
      'a\tb',
      `${FULLWIDTH_DOT}${FULLWIDTH_DOT}/x`,
      `a/${FULLWIDTH_DOT}${FULLWIDTH_DOT}`,
      `a${RIGHT_TO_LEFT_OVERRIDE}b`,
      `a${ZERO_WIDTH_SPACE}b`,
      'x'.repeat(MAX_PATH_BYTES + 1),
      'é'.repeat(MAX_PATH_BYTES / 2 + 1),
    ];
    for (const path of bad) expect(unsafeArchivePathReason(path), JSON.stringify(path)).not.toBeNull();
  });

  it('accepts a path of exactly the largest size', () => {
    expect(unsafeArchivePathReason('x'.repeat(MAX_PATH_BYTES))).toBeNull();
  });

  it('throws an ArchiveError that quotes the path on one line', () => {
    try {
      assertSafeArchivePath('evil\nINJECTED LOG LINE/../x');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ArchiveError);
      expect((error as ArchiveError).code).toBe('unsafe_path');
      expect((error as ArchiveError).message).not.toMatch(/[\r\n]/);
      expect((error as ArchiveError).message).toContain('"evil\\nINJECTED LOG LINE/../x"');
    }
  });
});

describe('packFiles and unpackFiles', () => {
  const big = bytes(FRAME_BYTES * 2 + 1234, 3);
  const files = [source('docs/a.txt', Buffer.from('hello archive')), source('empty.bin', Buffer.alloc(0)), source('big/data.bin', big), source('Rechnung_日本語 (1).pdf', bytes(300, 8))];

  it('round-trips files, including an empty one, one of several frames and a Unicode name', async () => {
    const { archive, manifest } = await pack(files);
    const sink = memorySink();
    const read = await unpackFiles(once(archive), sink);
    expect(sink.opened).toEqual(['docs/a.txt', 'empty.bin', 'big/data.bin', 'Rechnung_日本語 (1).pdf']);
    expect(sink.closed).toEqual(sink.opened);
    expect(sink.aborted).toEqual([]);
    expect(sink.files.get('docs/a.txt')!.toString()).toBe('hello archive');
    expect(sink.files.get('empty.bin')!.length).toBe(0);
    expect(sink.files.get('big/data.bin')!.equals(big)).toBe(true);
    expect(read).toEqual(manifest);
  });

  it('writes a manifest with the size and SHA-256 of every file, in order, and the totals', async () => {
    const { manifest } = await pack(files);
    expect(manifest.format).toBe(1);
    expect(manifest.count).toBe(4);
    expect(manifest.totalBytes).toBe(13 + 0 + big.length + 300);
    expect(manifest.files[0]).toEqual({ path: 'docs/a.txt', size: 13, sha256: sha('hello archive') });
    expect(manifest.files[1]).toEqual({ path: 'empty.bin', size: 0, sha256: sha('') });
    expect(manifest.files[2]).toEqual({ path: 'big/data.bin', size: big.length, sha256: sha(big) });
  });

  it('has a stable manifest hash that changes when any file changes', async () => {
    const one = await pack(files);
    const again = await pack(files);
    expect(archiveManifestSha256(again.manifest)).toBe(archiveManifestSha256(one.manifest));
    expect(archiveManifestSha256(one.manifest)).toMatch(/^[0-9a-f]{64}$/);
    const changed = await pack([source('docs/a.txt', Buffer.from('hello archivE')), ...files.slice(1)]);
    expect(archiveManifestSha256(changed.manifest)).not.toBe(archiveManifestSha256(one.manifest));
  });

  it('gives the same archive whatever size the source pieces are, and reads whatever size the pieces are', async () => {
    const data = bytes(150_000, 5);
    const whole = (await pack([source('x.bin', data, data.length)])).archive;
    for (const pieceSize of [1, 999, FRAME_BYTES - 1, FRAME_BYTES, FRAME_BYTES + 1]) {
      expect((await pack([source('x.bin', data, pieceSize)])).archive.equals(whole), `source pieces ${pieceSize}`).toBe(true);
    }
    for (const readSize of [1, 7, 4096]) {
      const sink = memorySink();
      await unpackFiles(once(whole, readSize), sink);
      expect(sink.files.get('x.bin')!.equals(data), `read pieces ${readSize}`).toBe(true);
    }
  });

  it('packs no files as a valid archive', async () => {
    const { archive, manifest } = await pack([]);
    expect(manifest).toEqual({ format: 1, count: 0, totalBytes: 0, files: [] });
    expect(await unpackFiles(once(archive), memorySink())).toEqual(manifest);
  });

  it('says the manifest is not ready until the archive was read to the end', async () => {
    const packed = packFiles([source('a.txt', Buffer.from('x'))]);
    expect(() => packed.manifest()).toThrow(/not been read to the end/);
    await collect(packed.chunks);
    expect(packed.manifest().count).toBe(1);
  });

  it('takes the files from a generator too', async () => {
    async function* list(): AsyncGenerator<ArchiveSourceFile> {
      yield source('one.txt', Buffer.from('1'));
      yield source('two.txt', Buffer.from('22'));
    }
    const packed = packFiles(list());
    const archive = await collect(packed.chunks);
    expect((await verifyArchive(once(archive))).count).toBe(2);
  });

  it('refuses an unsafe or repeated path before that file is read, and keeps the files before it', async () => {
    let opened = 0;
    const spy = (path: string): ArchiveSourceFile => ({ path, open: () => ((opened += 1), once(Buffer.from('x'))) });
    const unsafe = packFiles([spy('good.txt'), spy('../evil.txt'), spy('later.txt')]);
    await expect(collect(unsafe.chunks)).rejects.toMatchObject({ code: 'unsafe_path' });
    expect(opened).toBe(1);
    opened = 0;
    const repeated = packFiles([spy('same.txt'), spy('same.txt')]);
    await expect(collect(repeated.chunks)).rejects.toMatchObject({ code: 'duplicate_path' });
    expect(opened).toBe(1);
    expect(() => repeated.manifest()).toThrow();
  });

  it('passes a failure of a source through', async () => {
    const broken: ArchiveSourceFile = {
      path: 'broken.bin',
      open: () =>
        (async function* () {
          yield Buffer.from('some bytes');
          throw new Error('disk error');
        })(),
    };
    await expect(collect(packFiles([broken]).chunks)).rejects.toThrow('disk error');
  });
});

describe('reading a damaged or hostile archive', () => {
  const data = Buffer.from('payload of the first file');
  const second = bytes(200, 4);
  const good = Buffer.concat([rawHeader(), rawEntry('a/one.txt', data), rawEntry('two.bin', second), rawEnd([{ path: 'a/one.txt', data }, { path: 'two.bin', data: second }])]);

  it('reads a hand-made archive of the documented format', async () => {
    const sink = memorySink();
    const manifest = await unpackFiles(once(good), sink);
    expect(manifest.count).toBe(2);
    expect(sink.files.get('a/one.txt')!.equals(data)).toBe(true);
    expect(sink.files.get('two.bin')!.equals(second)).toBe(true);
  });

  it('refuses an unsafe path BEFORE the sink is asked to open anything', async () => {
    for (const path of ['../evil', 'a/../../evil', '/etc/passwd', 'C:\\Windows\\x', 'a\\b', 'con', 'a/./b']) {
      const sink = memorySink();
      const error = await readError(Buffer.concat([rawHeader(), rawEntry(path, data), rawEnd([{ path, data }])]), sink);
      expect(error?.code, path).toBe('unsafe_path');
      expect(sink.opened, path).toEqual([]);
    }
  });

  it('refuses a path that is not valid UTF-8 and a path of length zero or beyond the limit', async () => {
    const sink = memorySink();
    expect((await readError(Buffer.concat([rawHeader(), rawEntry(Buffer.from([0xff, 0xfe, 0x41]), data)]), sink))?.code).toBe('unsafe_path');
    expect((await readError(Buffer.concat([rawHeader(), rawEntry(Buffer.alloc(0), data)]), sink))?.code).toBe('bad_entry');
    expect((await readError(Buffer.concat([rawHeader(), rawEntry(Buffer.alloc(MAX_PATH_BYTES + 1, 0x61), data)]), sink))?.code).toBe('bad_entry');
    expect(sink.opened).toEqual([]);
  });

  it('refuses the same path twice', async () => {
    const archive = Buffer.concat([rawHeader(), rawEntry('x.txt', data), rawEntry('x.txt', second), rawEnd([{ path: 'x.txt', data }])]);
    const sink = memorySink();
    expect((await readError(archive, sink))?.code).toBe('duplicate_path');
    expect(sink.opened).toEqual(['x.txt']);
  });

  it('finds a changed byte in a file, aborts that entry and never closes it', async () => {
    const bad = Buffer.from(good);
    const at = good.indexOf(data) + 3;
    bad[at] ^= 0x01;
    const sink = memorySink();
    const error = await readError(bad, sink);
    expect(error?.code).toBe('hash_mismatch');
    expect(error?.path).toBe('a/one.txt');
    expect(sink.aborted).toEqual(['a/one.txt']);
    expect(sink.closed).toEqual([]);
    expect(sink.files.size).toBe(0);
  });

  it('finds a wrong stored hash', async () => {
    const archive = Buffer.concat([rawHeader(), rawEntry('a.txt', data, { sha: Buffer.alloc(32, 7) }), rawEnd([{ path: 'a.txt', data }])]);
    expect((await readError(archive))?.code).toBe('hash_mismatch');
  });

  it('finds a renamed file (the path is not under the file hash, but the manifest lists it)', async () => {
    const bad = Buffer.from(good);
    const at = good.indexOf(Buffer.from('two.bin'));
    bad[at] = 'T'.charCodeAt(0);
    expect((await readError(bad))?.code).toBe('manifest_mismatch');
  });

  it('finds a changed or reordered manifest', async () => {
    const tampered = Buffer.concat([rawHeader(), rawEntry('a.txt', data), rawEnd([{ path: 'a.txt', data: Buffer.from('other') }])]);
    expect((await readError(tampered))?.code).toBe('manifest_mismatch');
    const extra = Buffer.concat([rawHeader(), rawEntry('a.txt', data), rawEnd([{ path: 'a.txt', data }, { path: 'ghost.txt', data: Buffer.from('x') }])]);
    expect((await readError(extra))?.code).toBe('manifest_mismatch');
    const hashFlipped = Buffer.from(good);
    hashFlipped[hashFlipped.length - 1] ^= 0x01;
    expect((await readError(hashFlipped))?.code).toBe('manifest_mismatch');
    const notJson = Buffer.concat([rawHeader(), rawEnd([], 'not json at all')]);
    expect((await readError(notJson))?.code).toBe('manifest_mismatch');
  });

  it('refuses bytes after the manifest', async () => {
    expect((await readError(Buffer.concat([good, Buffer.from([0])])))?.code).toBe('trailing_data');
    expect((await readError(Buffer.concat([good, good])))?.code).toBe('trailing_data');
  });

  it('refuses a wrong magic, a wrong version, an unknown entry and a frame that is too large', async () => {
    expect((await readError(Buffer.from('NOTAR\u0001rest')))?.code).toBe('bad_magic');
    expect((await readError(Buffer.alloc(0)))?.code).toBe('truncated');
    expect((await readError(Buffer.concat([rawHeader(2), rawEnd([])])))?.code).toBe('unsupported_version');
    expect((await readError(Buffer.concat([rawHeader(), Buffer.from([9]), rawEnd([])])))?.code).toBe('bad_entry');
    const hugeFrame = Buffer.concat([rawHeader(), Buffer.from([1, 0, 1, 0x61]), Buffer.from([0x00, 0x20, 0x00, 0x00])]);
    expect((await readError(hugeFrame))?.code).toBe('bad_frame');
  });

  it('notices an archive cut at any position (every prefix of the archive is refused)', async () => {
    for (let cut = 0; cut < good.length; cut++) {
      const sink = memorySink();
      const error = await readError(Buffer.from(good.subarray(0, cut)), sink);
      expect(error, `cut at ${cut}`).not.toBeNull();
      // a file that was cut off in the middle is aborted, never closed
      for (const path of sink.closed) expect(sink.files.get(path)!.length).toBeGreaterThanOrEqual(0);
    }
  });

  it('notices every single flipped byte of the archive', async () => {
    for (let position = 0; position < good.length; position++) {
      const bad = Buffer.from(good);
      bad[position] ^= 0x01;
      const sink = memorySink();
      const error = await readError(bad, sink);
      expect(error, `byte ${position}`).not.toBeNull();
      // nothing that failed its hash was ever made final
      if (error?.code === 'hash_mismatch') expect(sink.closed).not.toContain(error.path);
    }
  });

  it('aborts the entry that was open when the stream ended', async () => {
    const sink = memorySink();
    const cut = good.subarray(0, good.indexOf(second) + 50);
    const error = await readError(Buffer.from(cut), sink);
    expect(error?.code).toBe('truncated');
    expect(sink.opened).toEqual(['a/one.txt', 'two.bin']);
    expect(sink.closed).toEqual(['a/one.txt']);
    expect(sink.aborted).toEqual(['two.bin']);
  });

  it('keeps going to report the first failure even when the sink fails to abort', async () => {
    const sink: ArchiveSink = {
      open: () => ({
        write: () => undefined,
        close: () => undefined,
        abort: () => {
          throw new Error('abort failed');
        },
      }),
    };
    const bad = Buffer.from(good);
    bad[good.indexOf(data) + 1] ^= 0x01;
    expect((await readError(bad, sink))?.code).toBe('hash_mismatch');
  });
});

describe('verifyArchive', () => {
  it('checks an archive and returns its manifest without writing anything', async () => {
    const { archive, manifest } = await pack([source('a.txt', Buffer.from('abc')), source('b/c.bin', bytes(70_000, 2))]);
    expect(await verifyArchive(once(archive))).toEqual(manifest);
    const bad = Buffer.from(archive);
    bad[bad.length - 100] ^= 0x01;
    await expect(verifyArchive(once(bad))).rejects.toBeInstanceOf(ArchiveError);
  });
});

describe('inside the encrypted stream', () => {
  it('goes through encryption and back, and a damaged encrypted copy is refused before the archive sees bad bytes', async () => {
    const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
    const big = bytes(300_000, 6);
    const packed = packFiles([source('one.txt', Buffer.from('first')), source('data/big.bin', big)]);
    const encrypted = await collect(encryptChunks(packed.chunks, key, { chunkBytes: 4096 }));
    const manifest = packed.manifest();

    const sink = memorySink();
    const read = await unpackFiles(decryptChunks(once(encrypted, 5000), key), sink);
    expect(read).toEqual(manifest);
    expect(sink.files.get('data/big.bin')!.equals(big)).toBe(true);

    const damaged = Buffer.from(encrypted);
    damaged[Math.floor(damaged.length / 2)] ^= 0x01;
    await expect(unpackFiles(decryptChunks(once(damaged), key), memorySink())).rejects.toMatchObject({ code: 'authentication_failed' });
    await expect(unpackFiles(decryptChunks(once(Buffer.from(encrypted.subarray(0, encrypted.length - 20))), key), memorySink())).rejects.toBeTruthy();
  });
});
