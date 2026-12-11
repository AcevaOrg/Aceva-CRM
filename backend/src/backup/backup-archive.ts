/**
 * A small archive format for the uploaded files folder (Module 12, design 4.2). No tar package. The archive is written INSIDE the same
 * encrypted stream as everything else, so it needs no compression, no random access and no files on disk.
 *
 * Format (numbers big-endian):
 *
 *   "ACVAR" + version 1                                        6 bytes
 *   for every file:   0x01
 *                     path length (2 bytes, 1 to 1024) + path (UTF-8, relative, "/" separators)
 *                     data in frames: [length (4 bytes, 1 to 64 KiB) + bytes]..., then a frame of length 0
 *                     SHA-256 of the file's bytes (32 bytes)
 *   at the end:       0x00
 *                     manifest length (4 bytes) + manifest (JSON: format, count, totalBytes, files [path, size, sha256])
 *                     SHA-256 of the manifest bytes (32 bytes)
 *
 * The hash follows the bytes, so a file is read once and a file that changes while it is copied still gives a consistent entry.
 * Reading an archive checks every file's hash, every path (no "..", no absolute path, no drive letter, no backslash), the manifest
 * against what was read, and that nothing follows the manifest. A file's bytes are handed to the sink as they arrive, so the sink
 * must treat them as unverified until `close()`; `abort()` is called when the entry fails.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { ByteReader, toBuffer } from './backup-stream';

export const ARCHIVE_MAGIC = Buffer.from('ACVAR', 'ascii');
export const ARCHIVE_VERSION = 1;
export const MAX_PATH_BYTES = 1024;
export const FRAME_BYTES = 64 * 1024;
export const MAX_ARCHIVE_FILES = 1_000_000;
/** The manifest holds a line per file, so it is far larger than a header; this only stops a damaged length from asking for gigabytes. */
const MAX_MANIFEST_BYTES = 512 * 1024 * 1024;
const SHA256_BYTES = 32;

export type ArchiveErrorCode =
  | 'bad_magic'
  | 'unsupported_version'
  | 'truncated'
  | 'bad_entry'
  | 'unsafe_path'
  | 'duplicate_path'
  | 'bad_frame'
  | 'hash_mismatch'
  | 'manifest_mismatch'
  | 'trailing_data'
  | 'too_many_files';

/** What is wrong with an archive. The path is shown quoted and cut, so a hostile name cannot add lines to a log. */
export class ArchiveError extends Error {
  constructor(
    readonly code: ArchiveErrorCode,
    message: string,
    readonly path?: string,
  ) {
    super(path === undefined ? message : `${message} (${describePath(path)})`);
    this.name = 'ArchiveError';
  }
}

function describePath(path: string): string {
  const shown = JSON.stringify(path.length > 120 ? `${path.slice(0, 117)}...` : path);
  return shown.slice(0, 160);
}

// ---------- paths ----------

/** A control character (C0, DEL, C1), a line or paragraph separator, or an invisible or bidirectional mark. */
function isHiddenCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2069) ||
    code === 0xfeff
  );
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const FORBIDDEN_CHARACTERS = /[\\:<>"|?*]/;

/**
 * Why a path may not be written into a folder, or null when it is fine. A path is relative, uses "/" only, has no empty, "." or ".."
 * segment (also when written with look-alike full-width dots), no backslash, no colon (a drive letter or an alternate data stream),
 * no control, invisible or bidirectional character, no Windows device name, no segment that ends in a dot or a space, and at most
 * 1024 bytes.
 */
export function unsafeArchivePathReason(path: string): string | null {
  if (typeof path !== 'string' || path.length === 0) return 'the path is empty';
  if (Buffer.byteLength(path, 'utf8') > MAX_PATH_BYTES) return 'the path is too long';
  for (const char of path) if (isHiddenCode(char.codePointAt(0) ?? 0)) return 'the path has a control or invisible character';
  if (path.startsWith('/')) return 'the path is absolute';
  if (FORBIDDEN_CHARACTERS.test(path)) return 'the path has a character that is not allowed (a backslash, a colon or a wildcard)';
  for (const segment of path.split('/')) {
    if (segment.length === 0) return 'the path has an empty part';
    const flat = segment.normalize('NFKC');
    if (/^[. ]+$/.test(flat)) return 'the path has a "." or ".." part';
    if (/[. ]$/.test(flat)) return 'a part of the path ends in a dot or a space';
    if (WINDOWS_RESERVED.test(flat.split('.')[0].trim())) return 'a part of the path is a reserved device name';
  }
  return null;
}

/** Throws an `ArchiveError` ('unsafe_path') for a path that may not be written into a folder. */
export function assertSafeArchivePath(path: string): void {
  const reason = unsafeArchivePathReason(path);
  if (reason !== null) throw new ArchiveError('unsafe_path', `Refused an unsafe path in the files archive: ${reason}`, typeof path === 'string' ? path : '');
}

// ---------- manifest ----------

export interface ArchiveManifestFile {
  path: string;
  size: number;
  sha256: string;
}

export interface ArchiveManifest {
  format: 1;
  count: number;
  totalBytes: number;
  files: ArchiveManifestFile[];
}

function manifestOf(files: ArchiveManifestFile[]): ArchiveManifest {
  return { format: 1, count: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0), files };
}

function manifestBytes(manifest: ArchiveManifest): Buffer {
  return Buffer.from(JSON.stringify(manifest), 'utf8');
}

/** The SHA-256 (hex) of an archive manifest: one short value that stands for every file name, size and hash. */
export function archiveManifestSha256(manifest: ArchiveManifest): string {
  return createHash('sha256').update(manifestBytes(manifest)).digest('hex');
}

// ---------- writing ----------

export interface ArchiveSourceFile {
  /** The path inside the archive: relative, with "/" separators. */
  path: string;
  /** Opens the file's bytes. Called once, when the archive reaches this file. */
  open(): AsyncIterable<Uint8Array>;
}

export interface PackedArchive {
  /** The archive bytes. Read it to the end; the files are opened one after another. */
  chunks: AsyncGenerator<Buffer>;
  /** The manifest of what was written. Throws until `chunks` has been read to the end. */
  manifest(): ArchiveManifest;
}

/**
 * Packs files into an archive stream. A path that is unsafe or repeated stops the archive before that file's bytes are written. The
 * sources are read one at a time, so memory use is one frame.
 */
export function packFiles(files: Iterable<ArchiveSourceFile> | AsyncIterable<ArchiveSourceFile>): PackedArchive {
  let done: ArchiveManifest | null = null;

  async function* generate(): AsyncGenerator<Buffer> {
    yield Buffer.concat([ARCHIVE_MAGIC, Buffer.from([ARCHIVE_VERSION])]);
    const entries: ArchiveManifestFile[] = [];
    const seen = new Set<string>();
    for await (const file of files) {
      assertSafeArchivePath(file.path);
      if (seen.has(file.path)) throw new ArchiveError('duplicate_path', 'The same path is in the files archive twice', file.path);
      if (entries.length >= MAX_ARCHIVE_FILES) throw new ArchiveError('too_many_files', 'The files archive has too many files');
      seen.add(file.path);
      const path = Buffer.from(file.path, 'utf8');
      const head = Buffer.alloc(3);
      head[0] = 0x01;
      head.writeUInt16BE(path.length, 1);
      yield head;
      yield path;
      const hash = createHash('sha256');
      let size = 0;
      // Whatever size the source pieces are, the frames are 64 KiB (the last one smaller), so the same files give the same archive.
      let waiting: Buffer[] = [];
      let waitingBytes = 0;
      const frameOf = (frame: Buffer): Buffer[] => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(frame.length, 0);
        hash.update(frame);
        size += frame.length;
        return [length, frame];
      };
      for await (const piece of file.open()) {
        const buffer = toBuffer(piece);
        if (buffer.length === 0) continue;
        waiting.push(buffer);
        waitingBytes += buffer.length;
        if (waitingBytes >= FRAME_BYTES) {
          const all = waiting.length === 1 ? waiting[0] : Buffer.concat(waiting, waitingBytes);
          let offset = 0;
          for (; all.length - offset >= FRAME_BYTES; offset += FRAME_BYTES) yield* frameOf(all.subarray(offset, offset + FRAME_BYTES));
          const rest = Buffer.from(all.subarray(offset));
          waiting = rest.length > 0 ? [rest] : [];
          waitingBytes = rest.length;
        }
      }
      if (waitingBytes > 0) yield* frameOf(waiting.length === 1 ? waiting[0] : Buffer.concat(waiting, waitingBytes));
      const digest = hash.digest();
      yield Buffer.alloc(4);
      yield digest;
      entries.push({ path: file.path, size, sha256: digest.toString('hex') });
    }
    const manifest = manifestOf(entries);
    const json = manifestBytes(manifest);
    const head = Buffer.alloc(5);
    head[0] = 0x00;
    head.writeUInt32BE(json.length, 1);
    yield head;
    yield json;
    yield createHash('sha256').update(json).digest();
    done = manifest;
  }

  return {
    chunks: generate(),
    manifest: () => {
      if (!done) throw new Error('The archive has not been read to the end yet');
      return done;
    },
  };
}

// ---------- reading ----------

export interface ArchiveFileWriter {
  /** Called for each piece of the file, in order. The bytes are not verified until `close`. */
  write(chunk: Buffer): void | Promise<void>;
  /** The whole file arrived and its SHA-256 matches: make it final. */
  close(): void | Promise<void>;
  /** The entry failed (a bad hash, a cut-off stream): throw the partial file away. */
  abort(error: Error): void | Promise<void>;
}

export interface ArchiveSink {
  /** Called once per file, after its path was checked, before its bytes. */
  open(path: string): ArchiveFileWriter | Promise<ArchiveFileWriter>;
}

/** A sink that keeps nothing: reading with it only checks the archive. */
export const DISCARD_SINK: ArchiveSink = {
  open: () => ({ write: () => undefined, close: () => undefined, abort: () => undefined }),
};

function same(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

async function need(reader: ByteReader, n: number, what: string): Promise<Buffer> {
  const bytes = await reader.read(n);
  if (bytes.length < n) throw new ArchiveError('truncated', `The files archive ends too early (${what})`);
  return bytes;
}

/**
 * Reads an archive and hands each file to the sink. Checks the magic and version, every path before it is opened, every file's
 * SHA-256, the manifest against what was read, and that nothing follows it. Returns the manifest that was read.
 */
export async function unpackFiles(source: AsyncIterable<Uint8Array | string>, sink: ArchiveSink): Promise<ArchiveManifest> {
  const reader = new ByteReader(source);
  try {
    const start = await reader.read(ARCHIVE_MAGIC.length + 1);
    const present = Math.min(start.length, ARCHIVE_MAGIC.length);
    if (!start.subarray(0, present).equals(ARCHIVE_MAGIC.subarray(0, present))) throw new ArchiveError('bad_magic', 'This is not a files archive');
    if (start.length < ARCHIVE_MAGIC.length + 1) throw new ArchiveError('truncated', 'The files archive ends inside its header');
    if (start[ARCHIVE_MAGIC.length] !== ARCHIVE_VERSION) throw new ArchiveError('unsupported_version', 'This files archive has a format version this program cannot read');

    const entries: ArchiveManifestFile[] = [];
    const seen = new Set<string>();
    for (;;) {
      const tag = (await need(reader, 1, 'no end marker'))[0];
      if (tag === 0x00) break;
      if (tag !== 0x01) throw new ArchiveError('bad_entry', 'The files archive has an entry this program does not know');
      if (entries.length >= MAX_ARCHIVE_FILES) throw new ArchiveError('too_many_files', 'The files archive has too many files');

      const pathLength = (await need(reader, 2, 'path length')).readUInt16BE(0);
      if (pathLength < 1 || pathLength > MAX_PATH_BYTES) throw new ArchiveError('bad_entry', 'The files archive has a path of an impossible length');
      const rawPath = await need(reader, pathLength, 'path');
      let path: string;
      try {
        path = new TextDecoder('utf-8', { fatal: true }).decode(rawPath);
      } catch {
        throw new ArchiveError('unsafe_path', 'Refused a path that is not valid text in the files archive');
      }
      assertSafeArchivePath(path);
      if (seen.has(path)) throw new ArchiveError('duplicate_path', 'The same path is in the files archive twice', path);
      seen.add(path);

      const writer = await sink.open(path);
      try {
        const hash = createHash('sha256');
        let size = 0;
        for (;;) {
          const length = (await need(reader, 4, 'frame length')).readUInt32BE(0);
          if (length === 0) break;
          if (length > FRAME_BYTES) throw new ArchiveError('bad_frame', 'The files archive has a frame that is too large', path);
          const frame = await need(reader, length, 'file bytes');
          hash.update(frame);
          size += frame.length;
          await writer.write(frame);
        }
        const stored = await need(reader, SHA256_BYTES, 'file hash');
        const actual = hash.digest();
        if (!same(stored, actual)) throw new ArchiveError('hash_mismatch', 'A file in the archive does not match its checksum', path);
        await writer.close();
        entries.push({ path, size, sha256: actual.toString('hex') });
      } catch (error) {
        try {
          await writer.abort(error instanceof Error ? error : new Error(String(error)));
        } catch {
          // the original failure is what matters
        }
        throw error;
      }
    }

    const manifestLength = (await need(reader, 4, 'manifest length')).readUInt32BE(0);
    if (manifestLength > MAX_MANIFEST_BYTES) throw new ArchiveError('bad_entry', 'The files archive has a manifest of an impossible length');
    const json = await need(reader, manifestLength, 'manifest');
    const storedHash = await need(reader, SHA256_BYTES, 'manifest hash');
    if (!same(storedHash, createHash('sha256').update(json).digest())) throw new ArchiveError('manifest_mismatch', 'The manifest of the files archive does not match its checksum');
    const expected = manifestBytes(manifestOf(entries));
    if (!same(json, expected)) throw new ArchiveError('manifest_mismatch', 'The manifest of the files archive does not list the files that were read');
    if ((await reader.read(1)).length > 0) throw new ArchiveError('trailing_data', 'The files archive has bytes after its manifest');
    return JSON.parse(json.toString('utf8')) as ArchiveManifest;
  } finally {
    await reader.close();
  }
}

/** Reads an archive only to check it (every path, hash and the manifest) and returns its manifest. Nothing is written anywhere. */
export function verifyArchive(source: AsyncIterable<Uint8Array | string>): Promise<ArchiveManifest> {
  return unpackFiles(source, DISCARD_SINK);
}
