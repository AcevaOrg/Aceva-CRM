/**
 * Streaming encryption of backup files (Module 12, design 4.2). node:crypto only, no packages. Never logs, prints or returns a key.
 *
 * AES-256-GCM over a stream, in CHUNKS, so that a stream of any size is checked as it is read and a cut-off or changed file is
 * found at the chunk where it went wrong, before any bytes of that chunk are released.
 *
 * File format (all numbers big-endian):
 *
 *   header, 30 bytes:   "ACVBK"            5 bytes   magic
 *                       version            1 byte    1
 *                       key id             8 bytes   a fingerprint of the key (SHA-256 of a label and the key, first 8 bytes). Never the key.
 *                       iv                 12 bytes  random per file
 *                       chunk size         4 bytes   plain bytes per chunk (1 to 16 MiB)
 *   chunk 0, 1, 2, ... : ciphertext of up to `chunk size` plain bytes, then the 16-byte GCM tag
 *
 * Every chunk but the last holds exactly `chunk size` plain bytes; the last holds 0 to `chunk size` (an empty file is one empty last
 * chunk: just a tag). The last chunk is the one with no bytes after it.
 *
 *  - File key: HKDF-SHA256 of the backup key with the file IV as salt and the label "aceva-backup-file-key-v1". Two files never share
 *    a key, so a nonce can never repeat under one key.
 *  - Nonce of chunk i: the IV with its last 4 bytes XORed with i (a counter, so no chunk can be moved, repeated or dropped).
 *  - Additional authenticated data of every chunk: the whole header, and one byte that is 1 for the last chunk and 0 otherwise. A
 *    changed header, a file cut at a chunk boundary (the new last chunk was not sealed as last) and appended bytes all fail.
 *  - Decryption releases the plain bytes of a chunk only after its tag has been checked.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { ByteReader, toBuffer } from './backup-stream';

export const BACKUP_MAGIC = Buffer.from('ACVBK', 'ascii');
export const BACKUP_FORMAT_VERSION = 1;
export const KEY_BYTES = 32;
export const KEY_ID_BYTES = 8;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
export const HEADER_BYTES = BACKUP_MAGIC.length + 1 + KEY_ID_BYTES + IV_BYTES + 4;
export const DEFAULT_CHUNK_BYTES = 64 * 1024;
export const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const MAX_CHUNKS = 0xffffffff;

export type BackupCryptoErrorCode =
  | 'invalid_key'
  | 'invalid_options'
  | 'bad_magic'
  | 'unsupported_version'
  | 'bad_header'
  | 'wrong_key'
  | 'truncated'
  | 'authentication_failed'
  | 'too_large';

/** What went wrong with a backup file. The message never contains a key, a key fragment or any of the data. */
export class BackupCryptoError extends Error {
  constructor(
    readonly code: BackupCryptoErrorCode,
    message: string,
    /** The chunk where it was found (0 is the first chunk after the header), when it is about a chunk. */
    readonly chunk?: number,
  ) {
    super(message);
    this.name = 'BackupCryptoError';
  }
}

// ---------- keys ----------

/**
 * Reads the backup key: 32 bytes written as base64 (what BACKUP_ENCRYPTION_KEY holds) or as 64 hexadecimal characters. The error never
 * repeats what was given. A key whose 32 bytes are all the same (a placeholder such as all zeros) is refused.
 */
export function parseBackupKey(text: string): Buffer {
  const fail = (): never => {
    throw new BackupCryptoError('invalid_key', 'The backup key must be 32 bytes, written as base64 or as 64 hexadecimal characters');
  };
  if (typeof text !== 'string') return fail();
  const value = text.trim();
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex');
  } else if (/^[A-Za-z0-9+/]{43}=?$/.test(value)) {
    key = Buffer.from(value, 'base64');
  } else {
    return fail();
  }
  if (key.length !== KEY_BYTES || key.every((byte) => byte === key[0])) return fail();
  return key;
}

function assertKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new BackupCryptoError('invalid_key', 'The backup key must be 32 bytes');
}

/** The key id written in every file: 16 hexadecimal characters, a one-way fingerprint that tells keys apart and reveals nothing of the key. */
export function keyIdOf(key: Buffer): string {
  assertKey(key);
  return createHash('sha256').update('aceva-backup-key-id-v1').update(key).digest().subarray(0, KEY_ID_BYTES).toString('hex');
}

function deriveFileKey(key: Buffer, iv: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', key, iv, 'aceva-backup-file-key-v1', KEY_BYTES));
}

// ---------- header, nonce, associated data ----------

function buildHeader(keyId: string, iv: Buffer, chunkBytes: number): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  let offset = BACKUP_MAGIC.copy(header, 0);
  header[offset++] = BACKUP_FORMAT_VERSION;
  offset += Buffer.from(keyId, 'hex').copy(header, offset);
  offset += iv.copy(header, offset);
  header.writeUInt32BE(chunkBytes, offset);
  return header;
}

function chunkNonce(iv: Buffer, index: number): Buffer {
  const nonce = Buffer.from(iv);
  nonce.writeUInt32BE((nonce.readUInt32BE(IV_BYTES - 4) ^ index) >>> 0, IV_BYTES - 4);
  return nonce;
}

function chunkAad(header: Buffer, last: boolean): Buffer {
  return Buffer.concat([header, Buffer.from([last ? 1 : 0])]);
}

function sealChunk(fileKey: Buffer, iv: Buffer, header: Buffer, index: number, plain: Buffer, last: boolean): Buffer {
  const cipher = createCipheriv('aes-256-gcm', fileKey, chunkNonce(iv, index), { authTagLength: TAG_BYTES });
  cipher.setAAD(chunkAad(header, last));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([body, cipher.getAuthTag()]);
}

/** Opens one chunk; returns null when the tag does not match. */
function openChunk(fileKey: Buffer, iv: Buffer, header: Buffer, index: number, record: Buffer, last: boolean): Buffer | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', fileKey, chunkNonce(iv, index), { authTagLength: TAG_BYTES });
    decipher.setAAD(chunkAad(header, last));
    decipher.setAuthTag(record.subarray(record.length - TAG_BYTES));
    return Buffer.concat([decipher.update(record.subarray(0, record.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}

// ---------- encryption ----------

export interface EncryptOptions {
  /** Plain bytes per chunk (1 to 16 MiB). Default 64 KiB. */
  chunkBytes?: number;
  /** Fixed IV (12 bytes). Only for tests that pin a known ciphertext. Production always draws a random IV. */
  iv?: Buffer;
  /** Filled in while the stream runs: plain bytes read, encrypted bytes written, chunks written. */
  stats?: CryptoStats;
}

export interface CryptoStats {
  plainBytes: number;
  encryptedBytes: number;
  chunks: number;
}

export function newCryptoStats(): CryptoStats {
  return { plainBytes: 0, encryptedBytes: 0, chunks: 0 };
}

/** Encrypts a stream of bytes. Yields the header, then one buffer per chunk. Reads the source once and holds at most two chunks in memory. */
export async function* encryptChunks(source: AsyncIterable<Uint8Array | string>, key: Buffer, options: EncryptOptions = {}): AsyncGenerator<Buffer> {
  assertKey(key);
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) throw new BackupCryptoError('invalid_options', 'The chunk size must be a whole number from 1 byte to 16 MiB');
  const iv = options.iv ?? randomBytes(IV_BYTES);
  if (!Buffer.isBuffer(iv) || iv.length !== IV_BYTES) throw new BackupCryptoError('invalid_options', 'The IV must be 12 bytes');
  const stats = options.stats;
  const header = buildHeader(keyIdOf(key), iv, chunkBytes);
  const fileKey = deriveFileKey(key, iv);
  let index = 0;

  const emit = (plain: Buffer, last: boolean): Buffer => {
    if (index >= MAX_CHUNKS) throw new BackupCryptoError('too_large', 'The stream has too many chunks');
    const sealed = sealChunk(fileKey, iv, header, index, plain, last);
    index += 1;
    if (stats) {
      stats.plainBytes += plain.length;
      stats.encryptedBytes += sealed.length;
      stats.chunks += 1;
    }
    return sealed;
  };

  if (stats) stats.encryptedBytes += header.length;
  yield header;

  let parts: Buffer[] = [];
  let bytes = 0;
  for await (const piece of source) {
    const buffer = toBuffer(piece);
    if (buffer.length === 0) continue;
    parts.push(buffer);
    bytes += buffer.length;
    if (bytes > chunkBytes) {
      // More than one chunk is waiting, so the first one is certainly not the last.
      const all = parts.length === 1 ? parts[0] : Buffer.concat(parts, bytes);
      let offset = 0;
      while (all.length - offset > chunkBytes) {
        yield emit(all.subarray(offset, offset + chunkBytes), false);
        offset += chunkBytes;
      }
      const rest = Buffer.from(all.subarray(offset));
      parts = [rest];
      bytes = rest.length;
    }
  }
  yield emit(bytes === 0 ? Buffer.alloc(0) : Buffer.concat(parts, bytes), true);
}

// ---------- decryption ----------

export interface DecryptOptions {
  /** Filled in while the stream runs: plain bytes released, encrypted bytes read, chunks opened. */
  stats?: CryptoStats;
}

/**
 * Decrypts a stream made by `encryptChunks`. Yields the plain bytes of each chunk after that chunk's tag was checked. Throws a
 * `BackupCryptoError` with the chunk number for a changed, moved, repeated, appended or cut-off chunk, and `wrong_key` before any
 * decryption when the file was made with another key. Chunks before the failing one have already been released.
 */
export async function* decryptChunks(source: AsyncIterable<Uint8Array | string>, key: Buffer, options: DecryptOptions = {}): AsyncGenerator<Buffer> {
  assertKey(key);
  const stats = options.stats;
  const reader = new ByteReader(source);
  try {
    const header = await reader.read(HEADER_BYTES);
    if (header.length < HEADER_BYTES) {
      const present = Math.min(header.length, BACKUP_MAGIC.length);
      const startsRight = header.subarray(0, present).equals(BACKUP_MAGIC.subarray(0, present));
      throw new BackupCryptoError(startsRight ? 'truncated' : 'bad_magic', startsRight ? 'The backup file ends inside its header' : 'This is not a backup file');
    }
    if (!header.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) throw new BackupCryptoError('bad_magic', 'This is not a backup file');
    if (header[BACKUP_MAGIC.length] !== BACKUP_FORMAT_VERSION) throw new BackupCryptoError('unsupported_version', 'This backup file has a format version this program cannot read');
    let offset = BACKUP_MAGIC.length + 1;
    const fileKeyId = header.subarray(offset, offset + KEY_ID_BYTES);
    offset += KEY_ID_BYTES;
    const iv = Buffer.from(header.subarray(offset, offset + IV_BYTES));
    offset += IV_BYTES;
    const chunkBytes = header.readUInt32BE(offset);
    if (chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) throw new BackupCryptoError('bad_header', 'The backup file header is damaged');
    const expectedKeyId = Buffer.from(keyIdOf(key), 'hex');
    if (fileKeyId.length !== expectedKeyId.length || !timingSafeEqual(fileKeyId, expectedKeyId)) {
      throw new BackupCryptoError('wrong_key', 'This backup file was made with a different key');
    }
    if (stats) stats.encryptedBytes += header.length;

    const fileKey = deriveFileKey(key, iv);
    const recordBytes = chunkBytes + TAG_BYTES;
    let current = await reader.read(recordBytes);
    if (current.length === 0) throw new BackupCryptoError('truncated', 'The backup file ends before its first chunk', 0);
    for (let index = 0; ; index++) {
      // Only a full-size chunk can be followed by another; anything shorter is the last one.
      const next = current.length === recordBytes ? await reader.read(recordBytes) : Buffer.alloc(0);
      const last = next.length === 0;
      if (current.length < TAG_BYTES) throw new BackupCryptoError('truncated', `The backup file ends in the middle of chunk ${index}`, index);
      const plain = openChunk(fileKey, iv, header, index, current, last);
      if (plain === null) {
        // A genuine chunk that was merely not the last one means the file was cut off right after it.
        if (last && current.length === recordBytes && openChunk(fileKey, iv, header, index, current, false) !== null) {
          throw new BackupCryptoError('truncated', `The backup file ends after chunk ${index}: the rest is missing`, index);
        }
        throw new BackupCryptoError('authentication_failed', `Chunk ${index} of the backup file does not match its checksum: the file was changed or is damaged`, index);
      }
      if (stats) {
        stats.plainBytes += plain.length;
        stats.encryptedBytes += current.length;
        stats.chunks += 1;
      }
      if (plain.length > 0) yield plain;
      if (last) return;
      current = next;
    }
  } finally {
    await reader.close();
  }
}

// ---------- Node streams ----------

/** `encryptChunks` as a Node readable stream. A failure of the source destroys the stream with that error. */
export function encryptStream(source: AsyncIterable<Uint8Array | string>, key: Buffer, options: EncryptOptions = {}): Readable {
  return Readable.from(encryptChunks(source, key, options), { objectMode: false });
}

/** `decryptChunks` as a Node readable stream. A bad chunk destroys the stream with a `BackupCryptoError`. */
export function decryptStream(source: AsyncIterable<Uint8Array | string>, key: Buffer, options: DecryptOptions = {}): Readable {
  return Readable.from(decryptChunks(source, key, options), { objectMode: false });
}
