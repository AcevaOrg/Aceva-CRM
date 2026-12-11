import { createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_FORMAT_VERSION,
  BACKUP_MAGIC,
  BackupCryptoError,
  DEFAULT_CHUNK_BYTES,
  HEADER_BYTES,
  IV_BYTES,
  KEY_BYTES,
  MAX_CHUNK_BYTES,
  TAG_BYTES,
  decryptChunks,
  decryptStream,
  encryptChunks,
  encryptStream,
  keyIdOf,
  newCryptoStats,
  parseBackupKey,
} from './backup-crypto';

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const OTHER_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => 255 - i));
const IV = Buffer.from(Array.from({ length: 12 }, (_, i) => 0xa0 + i));

/** Deterministic pseudo-random bytes (not secure, only a repeatable payload). */
function payload(length: number, seed = 1): Buffer {
  const out = Buffer.alloc(length);
  let state = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    out[i] = state & 0xff;
  }
  return out;
}

async function* pieces(data: Buffer, size: number): AsyncGenerator<Buffer> {
  for (let offset = 0; offset < data.length; offset += size) yield data.subarray(offset, Math.min(offset + size, data.length));
}

async function collect(source: AsyncIterable<Buffer>): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const piece of source) out.push(piece);
  return Buffer.concat(out);
}

async function encryptAll(data: Buffer, options: { chunkBytes?: number; iv?: Buffer; pieceSize?: number; key?: Buffer } = {}): Promise<Buffer> {
  return collect(encryptChunks(pieces(data, options.pieceSize ?? Math.max(1, data.length)), options.key ?? KEY, { chunkBytes: options.chunkBytes, iv: options.iv }));
}

/** Decrypts as far as it can: the bytes released before a failure, and the failure. */
async function decryptOutcome(cipher: Buffer, key: Buffer = KEY, pieceSize = Math.max(1, cipher.length)): Promise<{ plain: Buffer; error: BackupCryptoError | null }> {
  const released: Buffer[] = [];
  try {
    for await (const piece of decryptChunks(pieces(cipher, pieceSize), key)) released.push(piece);
    return { plain: Buffer.concat(released), error: null };
  } catch (error) {
    if (!(error instanceof BackupCryptoError)) throw error;
    return { plain: Buffer.concat(released), error };
  }
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

describe('parseBackupKey', () => {
  const base64 = KEY.toString('base64');
  const hex = KEY.toString('hex');

  it('reads 32 bytes written as base64 (with or without the padding) or as 64 hexadecimal characters', () => {
    expect(parseBackupKey(base64).equals(KEY)).toBe(true);
    expect(parseBackupKey(base64.replace(/=+$/, '')).equals(KEY)).toBe(true);
    expect(parseBackupKey(hex).equals(KEY)).toBe(true);
    expect(parseBackupKey(hex.toUpperCase()).equals(KEY)).toBe(true);
    expect(parseBackupKey(`  ${base64}\n`).equals(KEY)).toBe(true);
    const random = randomBytes(KEY_BYTES);
    expect(parseBackupKey(random.toString('base64')).equals(random)).toBe(true);
  });

  it('refuses anything that is not 32 bytes, and a placeholder key, without repeating what was given', () => {
    const bad = [
      '',
      'short',
      Buffer.alloc(31, 7).toString('base64'),
      Buffer.alloc(33, 7).toString('base64'),
      `${hex}00`,
      hex.slice(2),
      'g'.repeat(64),
      Buffer.alloc(32, 0).toString('hex'),
      Buffer.alloc(32, 0).toString('base64'),
      Buffer.alloc(32, 0xff).toString('hex'),
      `${base64}!`,
    ];
    for (const value of bad) {
      let caught: unknown;
      try {
        parseBackupKey(value);
      } catch (error) {
        caught = error;
      }
      expect(caught, JSON.stringify(value)).toBeInstanceOf(BackupCryptoError);
      expect((caught as BackupCryptoError).code).toBe('invalid_key');
      if (value.length >= 6) expect((caught as Error).message).not.toContain(value);
    }
  });
});

describe('keyIdOf', () => {
  it('is 16 hexadecimal characters, the same for the same key, different for another, and not the key', () => {
    const id = keyIdOf(KEY);
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(keyIdOf(Buffer.from(KEY))).toBe(id);
    expect(keyIdOf(OTHER_KEY)).not.toBe(id);
    expect(KEY.toString('hex')).not.toContain(id);
    expect(id).toBe(createHash('sha256').update('aceva-backup-key-id-v1').update(KEY).digest('hex').slice(0, 16));
  });

  it('refuses a key of the wrong size', () => {
    expect(() => keyIdOf(Buffer.alloc(16, 1))).toThrow(BackupCryptoError);
  });
});

describe('the file format (a fixed key and IV give a fixed file)', () => {
  const plain = Buffer.from('Aceva backup test vector: employees, ledger and audit log.', 'utf8');

  it('starts with the header: magic, version, key id, IV and chunk size', async () => {
    const file = await encryptAll(plain, { iv: IV });
    expect(file.subarray(0, 5).toString('ascii')).toBe('ACVBK');
    expect(file[5]).toBe(BACKUP_FORMAT_VERSION);
    expect(file.subarray(6, 14).toString('hex')).toBe(keyIdOf(KEY));
    expect(file.subarray(14, 26).equals(IV)).toBe(true);
    expect(file.readUInt32BE(26)).toBe(DEFAULT_CHUNK_BYTES);
    expect(HEADER_BYTES).toBe(30);
    // "ACVBK", version 1, the key id of the bytes 0..31, the IV a0..ab, 65536
    expect(keyIdOf(KEY)).toBe('8f05ffd1031c5114');
    expect(file.subarray(0, HEADER_BYTES).toString('hex')).toBe('414356424b018f05ffd1031c5114a0a1a2a3a4a5a6a7a8a9aaab00010000');
  });

  it('is one chunk of ciphertext and a 16-byte tag after the header, and the same bytes every time', async () => {
    const first = await encryptAll(plain, { iv: IV });
    const second = await encryptAll(plain, { iv: IV });
    expect(first.length).toBe(HEADER_BYTES + plain.length + TAG_BYTES);
    expect(second.equals(first)).toBe(true);
    expect(sha256(first)).toBe(sha256(second));
    // a regression pin: the format is documented in backup-crypto.ts and read independently by the next test
    expect(sha256(first)).toBe('1888cc1f1064225bca1efe45113bcc74f396b64ac653fa38c252d24cbf104f41');
  });

  it('can be opened with plain node:crypto following the documented format (an independent reading)', async () => {
    const file = await encryptAll(plain, { iv: IV });
    const header = file.subarray(0, HEADER_BYTES);
    const fileKey = Buffer.from(hkdfSync('sha256', KEY, IV, 'aceva-backup-file-key-v1', 32));
    const record = file.subarray(HEADER_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', fileKey, IV, { authTagLength: 16 });
    decipher.setAAD(Buffer.concat([header, Buffer.from([1])])); // the only chunk is the last one
    decipher.setAuthTag(record.subarray(record.length - 16));
    const opened = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
    expect(opened.equals(plain)).toBe(true);
  });

  it('seals the second chunk with the IV counted up by one, and every chunk but the last as "not last"', async () => {
    const data = payload(250, 3);
    const file = await encryptAll(data, { iv: IV, chunkBytes: 100 });
    const header = file.subarray(0, HEADER_BYTES);
    const fileKey = Buffer.from(hkdfSync('sha256', KEY, IV, 'aceva-backup-file-key-v1', 32));
    const nonce1 = Buffer.from(IV);
    nonce1[11] ^= 1;
    const record1 = file.subarray(HEADER_BYTES + 116, HEADER_BYTES + 232);
    const decipher = createDecipheriv('aes-256-gcm', fileKey, nonce1, { authTagLength: 16 });
    decipher.setAAD(Buffer.concat([header, Buffer.from([0])]));
    decipher.setAuthTag(record1.subarray(100));
    expect(Buffer.concat([decipher.update(record1.subarray(0, 100)), decipher.final()]).equals(data.subarray(100, 200))).toBe(true);
  });

  it('draws a new IV for every file, so the same data never gives the same file', async () => {
    const a = await encryptAll(plain);
    const b = await encryptAll(plain);
    expect(a.subarray(14, 26).equals(b.subarray(14, 26))).toBe(false);
    expect(a.equals(b)).toBe(false);
    expect((await decryptOutcome(a)).plain.equals(plain)).toBe(true);
    expect((await decryptOutcome(b)).plain.equals(plain)).toBe(true);
  });

  it('never contains the key, and its header holds only a one-way key id', async () => {
    const file = await encryptAll(plain, { iv: IV });
    expect(file.includes(KEY)).toBe(false);
    expect(file.toString('latin1')).not.toContain(KEY.toString('hex'));
    expect(file.includes(plain)).toBe(false);
  });
});

describe('round trips', () => {
  const sizes: Array<[string, number]> = [
    ['empty', 0],
    ['one byte', 1],
    ['small', 1000],
    ['exactly one chunk', 64],
    ['one chunk and a byte', 65],
    ['several chunks', 640],
    ['exactly several chunks', 128],
  ];
  for (const [name, size] of sizes) {
    it(`${name} (${size} bytes, 64-byte chunks)`, async () => {
      const data = payload(size, size + 1);
      const file = await encryptAll(data, { chunkBytes: 64 });
      const { plain, error } = await decryptOutcome(file);
      expect(error).toBeNull();
      expect(plain.equals(data)).toBe(true);
    });
  }

  it('gives an empty file one empty last chunk: the header and one tag', async () => {
    const file = await encryptAll(Buffer.alloc(0), { chunkBytes: 64 });
    expect(file.length).toBe(HEADER_BYTES + TAG_BYTES);
    expect((await decryptOutcome(file)).plain.length).toBe(0);
  });

  it('works whatever size the source pieces and the reading pieces are (1, 7 and 65536 bytes)', async () => {
    const data = payload(20_000, 9);
    for (const pieceSize of [1, 7, 65_536]) {
      const file = await encryptAll(data, { chunkBytes: 1024, pieceSize });
      for (const readSize of [1, 7, 65_536]) {
        const { plain, error } = await decryptOutcome(file, KEY, readSize);
        expect(error, `pieces ${pieceSize}, reads ${readSize}`).toBeNull();
        expect(plain.equals(data), `pieces ${pieceSize}, reads ${readSize}`).toBe(true);
      }
    }
  });

  it('gives the same file whatever size the source pieces are', async () => {
    const data = payload(5000, 4);
    const whole = await encryptAll(data, { chunkBytes: 512, iv: IV, pieceSize: 5000 });
    for (const pieceSize of [1, 13, 511, 512, 513, 4999]) {
      expect((await encryptAll(data, { chunkBytes: 512, iv: IV, pieceSize })).equals(whole), `pieces of ${pieceSize}`).toBe(true);
    }
  });

  it('handles a stream of several megabytes without holding it in memory (5 MB generated on the fly)', async () => {
    const total = 5 * 1024 * 1024 + 123;
    const hashIn = createHash('sha256');
    async function* generated(): AsyncGenerator<Buffer> {
      for (let offset = 0, n = 0; offset < total; n++) {
        const piece = payload(Math.min(100_000, total - offset), n + 1);
        hashIn.update(piece);
        offset += piece.length;
        yield piece;
      }
    }
    const encStats = newCryptoStats();
    const decStats = newCryptoStats();
    const hashOut = createHash('sha256');
    let plainBytes = 0;
    let encryptedBytes = 0;
    const encrypted = encryptChunks(generated(), KEY, { stats: encStats });
    async function* counted(): AsyncGenerator<Buffer> {
      for await (const piece of encrypted) {
        encryptedBytes += piece.length;
        yield piece;
      }
    }
    for await (const piece of decryptChunks(counted(), KEY, { stats: decStats })) {
      hashOut.update(piece);
      plainBytes += piece.length;
    }
    expect(plainBytes).toBe(total);
    expect(hashOut.digest('hex')).toBe(hashIn.digest('hex'));
    const chunks = Math.ceil(total / DEFAULT_CHUNK_BYTES);
    expect(encryptedBytes).toBe(HEADER_BYTES + total + chunks * TAG_BYTES);
    expect(encStats).toEqual({ plainBytes: total, encryptedBytes, chunks });
    expect(decStats).toEqual({ plainBytes: total, encryptedBytes, chunks });
  });

  it('works through Node streams, and a failing source destroys the stream with its own error', async () => {
    const data = payload(30_000, 6);
    const encrypted = encryptStream(Readable.from([data.subarray(0, 10_000), data.subarray(10_000)]), KEY, { chunkBytes: 4096 });
    const decrypted = decryptStream(encrypted, KEY);
    expect((await collect(decrypted)).equals(data)).toBe(true);

    async function* failing(): AsyncGenerator<Buffer> {
      yield Buffer.from('some data');
      throw new Error('disk went away');
    }
    await expect(collect(encryptStream(failing(), KEY))).rejects.toThrow('disk went away');
  });
});

describe('the wrong key', () => {
  it('is refused before any byte is released', async () => {
    const file = await encryptAll(payload(500, 2), { chunkBytes: 100 });
    const { plain, error } = await decryptOutcome(file, OTHER_KEY);
    expect(error?.code).toBe('wrong_key');
    expect(plain.length).toBe(0);
  });

  it('is refused even when someone writes the right key id into the header (the chunks do not open)', async () => {
    const file = Buffer.from(await encryptAll(payload(500, 2), { chunkBytes: 100 }));
    Buffer.from(keyIdOf(OTHER_KEY), 'hex').copy(file, 6);
    const { plain, error } = await decryptOutcome(file, OTHER_KEY);
    expect(error?.code).toBe('authentication_failed');
    expect(error?.chunk).toBe(0);
    expect(plain.length).toBe(0);
  });

  it('refuses a key of the wrong size', async () => {
    await expect(collect(encryptChunks(pieces(Buffer.from('x'), 1), Buffer.alloc(16, 1)))).rejects.toMatchObject({ code: 'invalid_key' });
    await expect(collect(decryptChunks(pieces(Buffer.from('x'), 1), Buffer.alloc(31, 1)))).rejects.toMatchObject({ code: 'invalid_key' });
  });

  it('never puts the key, a part of it or the key id into an error message', async () => {
    const data = payload(450, 5);
    const file = await encryptAll(data, { chunkBytes: 100 });
    const failures: BackupCryptoError[] = [];
    const record = (outcome: { error: BackupCryptoError | null }): void => {
      if (outcome.error) failures.push(outcome.error);
    };
    record(await decryptOutcome(file, OTHER_KEY));
    for (const position of [0, 5, 7, 20, 27, HEADER_BYTES + 3, file.length - 1]) {
      const bad = Buffer.from(file);
      bad[position] ^= 0x01;
      record(await decryptOutcome(bad));
    }
    record(await decryptOutcome(file.subarray(0, 12)));
    record(await decryptOutcome(file.subarray(0, HEADER_BYTES + 116 * 2)));
    expect(failures.length).toBeGreaterThanOrEqual(8);
    const secrets = [KEY.toString('hex'), KEY.toString('base64'), keyIdOf(KEY), keyIdOf(OTHER_KEY), OTHER_KEY.toString('hex'), OTHER_KEY.toString('base64')];
    for (const failure of failures) {
      const shown = `${failure.message} ${failure.name} ${JSON.stringify(failure)} ${failure.stack ?? ''}`;
      for (const secret of secrets) expect(shown).not.toContain(secret);
    }
  });
});

describe('a damaged file is found at the right chunk', () => {
  // 450 plain bytes in chunks of 100 give chunks 0 to 4 (100, 100, 100, 100, 50 bytes), records of 116, 116, 116, 116 and 66 bytes.
  const data = payload(450, 11);
  const CHUNK = 100;
  const RECORD = CHUNK + TAG_BYTES;
  let file: Buffer;
  const recordStart = (index: number): number => HEADER_BYTES + index * RECORD;

  async function fresh(): Promise<Buffer> {
    file = await encryptAll(data, { chunkBytes: CHUNK, iv: IV });
    expect(file.length).toBe(HEADER_BYTES + 4 * RECORD + 50 + TAG_BYTES);
    return Buffer.from(file);
  }

  it('releases only chunks that passed: a changed byte in chunk k stops it at chunk k', async () => {
    for (let k = 0; k < 5; k++) {
      const bad = await fresh();
      bad[recordStart(k) + 7] ^= 0x01;
      const { plain, error } = await decryptOutcome(bad);
      expect(error?.code, `chunk ${k}`).toBe('authentication_failed');
      expect(error?.chunk, `chunk ${k}`).toBe(k);
      expect(plain.equals(data.subarray(0, k * CHUNK)), `chunk ${k}`).toBe(true);
    }
  });

  it('finds a changed tag byte at its chunk', async () => {
    for (let k = 0; k < 5; k++) {
      const bad = await fresh();
      const end = k < 4 ? recordStart(k) + RECORD : bad.length;
      bad[end - 1] ^= 0x80;
      const { plain, error } = await decryptOutcome(bad);
      expect(error?.chunk, `chunk ${k}`).toBe(k);
      expect(plain.length, `chunk ${k}`).toBe(k * CHUNK);
    }
  });

  it('finds every single flipped byte of the whole file (no position goes unnoticed)', async () => {
    const original = await fresh();
    for (let position = 0; position < original.length; position++) {
      const bad = Buffer.from(original);
      bad[position] ^= 0x01;
      const { plain, error } = await decryptOutcome(bad);
      expect(error, `byte ${position}`).not.toBeNull();
      expect(plain.length <= data.length, `byte ${position}`).toBe(true);
      expect(data.subarray(0, plain.length).equals(plain), `byte ${position}: released bytes must be the real ones`).toBe(true);
    }
  });

  it('names the problem for each field of the header', async () => {
    const codeAt = async (position: number) => {
      const bad = await fresh();
      bad[position] ^= 0x01;
      return (await decryptOutcome(bad)).error?.code;
    };
    for (const position of [0, 1, 2, 3, 4]) expect(await codeAt(position), `magic ${position}`).toBe('bad_magic');
    expect(await codeAt(5)).toBe('unsupported_version');
    for (const position of [6, 9, 13]) expect(await codeAt(position), `key id ${position}`).toBe('wrong_key');
    for (const position of [14, 20, 25]) expect(await codeAt(position), `iv ${position}`).toBe('authentication_failed');
  });

  it('refuses a chunk size in the header that is zero or larger than 16 MiB', async () => {
    const zero = await fresh();
    zero.writeUInt32BE(0, 26);
    expect((await decryptOutcome(zero)).error?.code).toBe('bad_header');
    const huge = await fresh();
    huge.writeUInt32BE(MAX_CHUNK_BYTES + 1, 26);
    expect((await decryptOutcome(huge)).error?.code).toBe('bad_header');
    const other = await fresh();
    other.writeUInt32BE(CHUNK + 1, 26);
    expect((await decryptOutcome(other)).error?.code).toBe('authentication_failed');
  });

  it('says "truncated" for a file cut right after a whole chunk, at that chunk', async () => {
    for (const keep of [1, 2, 3, 4]) {
      const cut = (await fresh()).subarray(0, recordStart(keep));
      const { plain, error } = await decryptOutcome(Buffer.from(cut));
      expect(error?.code, `${keep} chunks kept`).toBe('truncated');
      expect(error?.chunk, `${keep} chunks kept`).toBe(keep - 1);
      expect(plain.length, `${keep} chunks kept`).toBe((keep - 1) * CHUNK);
    }
  });

  it('refuses a file that is only a header, or less', async () => {
    const original = await fresh();
    expect((await decryptOutcome(Buffer.from(original.subarray(0, HEADER_BYTES)))).error).toMatchObject({ code: 'truncated', chunk: 0 });
    expect((await decryptOutcome(Buffer.from(original.subarray(0, 12)))).error?.code).toBe('truncated');
    expect((await decryptOutcome(Buffer.from(original.subarray(0, 3)))).error?.code).toBe('truncated');
    expect((await decryptOutcome(Buffer.alloc(0))).error?.code).toBe('truncated');
    expect((await decryptOutcome(Buffer.from('not a backup file at all, just text'))).error?.code).toBe('bad_magic');
    expect((await decryptOutcome(Buffer.from('XYZ'))).error?.code).toBe('bad_magic');
  });

  it('notices a cut at every one of the last 40 bytes, and one at each byte of the last two chunks', async () => {
    const original = await fresh();
    for (let cut = original.length - 40; cut < original.length; cut++) {
      const { plain, error } = await decryptOutcome(Buffer.from(original.subarray(0, cut)));
      expect(error, `cut at ${cut}`).not.toBeNull();
      expect(plain.length, `cut at ${cut}`).toBeLessThan(data.length);
    }
    for (let cut = recordStart(3); cut < original.length; cut++) {
      const { error } = await decryptOutcome(Buffer.from(original.subarray(0, cut)));
      expect(error, `cut at ${cut}`).not.toBeNull();
    }
  });

  it('notices bytes added at the end', async () => {
    const original = await fresh();
    for (const extra of [Buffer.from([0]), Buffer.alloc(15, 1), Buffer.alloc(16, 2), payload(RECORD, 8), payload(3 * RECORD, 9)]) {
      const { error } = await decryptOutcome(Buffer.concat([original, extra]));
      expect(error, `${extra.length} bytes added`).not.toBeNull();
      expect(error?.chunk, `${extra.length} bytes added`).toBe(4);
    }
  });

  it('notices chunks that are swapped, repeated or removed', async () => {
    const original = await fresh();
    const record = (index: number) => original.subarray(recordStart(index), recordStart(index) + RECORD);
    const head = original.subarray(0, HEADER_BYTES);
    const last = original.subarray(recordStart(4));
    const swapped = Buffer.concat([head, record(0), record(2), record(1), record(3), last]);
    expect((await decryptOutcome(swapped)).error).toMatchObject({ code: 'authentication_failed', chunk: 1 });
    const repeated = Buffer.concat([head, record(0), record(1), record(1), record(2), record(3), last]);
    expect((await decryptOutcome(repeated)).error).toMatchObject({ code: 'authentication_failed', chunk: 2 });
    const removed = Buffer.concat([head, record(0), record(2), record(3), last]);
    expect((await decryptOutcome(removed)).error).toMatchObject({ code: 'authentication_failed', chunk: 1 });
    const lastMovedUp = Buffer.concat([head, record(0), record(1), record(2), last]);
    expect((await decryptOutcome(lastMovedUp)).error).toMatchObject({ code: 'authentication_failed', chunk: 3 });
  });

  it('does not accept a chunk from one file inside another, even with the same key', async () => {
    const a = await fresh();
    const b = await encryptAll(payload(450, 99), { chunkBytes: CHUNK });
    const mixed = Buffer.concat([a.subarray(0, recordStart(2)), b.subarray(recordStart(2))]);
    expect((await decryptOutcome(mixed)).error).toMatchObject({ code: 'authentication_failed', chunk: 2 });
  });
});

describe('options', () => {
  it('refuse a chunk size outside 1 byte to 16 MiB and an IV that is not 12 bytes', async () => {
    const run = (options: Parameters<typeof encryptChunks>[2]) => collect(encryptChunks(pieces(Buffer.from('x'), 1), KEY, options));
    await expect(run({ chunkBytes: 0 })).rejects.toMatchObject({ code: 'invalid_options' });
    await expect(run({ chunkBytes: -5 })).rejects.toMatchObject({ code: 'invalid_options' });
    await expect(run({ chunkBytes: 1.5 })).rejects.toMatchObject({ code: 'invalid_options' });
    await expect(run({ chunkBytes: MAX_CHUNK_BYTES + 1 })).rejects.toMatchObject({ code: 'invalid_options' });
    await expect(run({ iv: Buffer.alloc(8) })).rejects.toMatchObject({ code: 'invalid_options' });
    await expect(run({ chunkBytes: MAX_CHUNK_BYTES })).resolves.toBeInstanceOf(Buffer);
    expect(IV_BYTES).toBe(12);
    expect(BACKUP_MAGIC.toString('ascii')).toBe('ACVBK');
  });

  it('accepts strings from the source (encoded as UTF-8)', async () => {
    async function* text(): AsyncGenerator<string> {
      yield 'héllo ';
      yield 'wörld';
    }
    const file = await collect(encryptChunks(text(), KEY));
    expect((await decryptOutcome(file)).plain.toString('utf8')).toBe('héllo wörld');
  });
});
