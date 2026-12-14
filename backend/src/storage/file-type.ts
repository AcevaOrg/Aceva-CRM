export interface DetectedFile {
  mime: string;
  ext: string;
}

/**
 * What the file REALLY is, from its first bytes (never from the name or the type the browser claims).
 * Only formats employees legitimately need are allowed: PDF, PNG, JPEG and Word (.docx).
 */
export function detectFileType(buffer: Buffer): DetectedFile | null {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: '.pdf' };
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png' };
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  // .docx is a zip file that contains word/ entries
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) && buffer.includes(Buffer.from('word/'))) {
    return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: '.docx' };
  }
  return null;
}

/**
 * A .zip archive, from its first bytes: "PK\x03\x04" (an archive with files) or "PK\x05\x06" (an empty archive). Only the
 * chat accepts these (detectFileType stays as it is for every other upload); a .docx is still recognised as Word first.
 */
export function detectZipFile(buffer: Buffer): DetectedFile | null {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) return null;
  if ((buffer[2] === 0x03 && buffer[3] === 0x04) || (buffer[2] === 0x05 && buffer[3] === 0x06)) return { mime: 'application/zip', ext: '.zip' };
  return null;
}

/**
 * Whether a zip can be shared: "ok", "encrypted" (a file inside has a password: the virus check cannot look inside it, so
 * it is refused) or "invalid" (its list of files cannot be read, so it cannot be checked either, and is refused too).
 * Reads the archive's own list of files (the central directory, and the header each entry points to); nothing is unpacked.
 */
export function inspectZip(buffer: Buffer): 'ok' | 'encrypted' | 'invalid' {
  const u16 = (at: number) => buffer.readUInt16LE(at);
  const u32 = (at: number) => buffer.readUInt32LE(at);
  // the end record: 22 bytes, after it at most a 65,535-byte comment
  let end = -1;
  for (let at = buffer.length - 22; at >= 0 && at >= buffer.length - 22 - 0xffff; at--) {
    if (u32(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) return 'invalid';
  let count = u16(end + 10);
  let dirSize = u32(end + 12);
  let dirStart = u32(end + 16);
  if (count === 0xffff || dirSize === 0xffffffff || dirStart === 0xffffffff) {
    // ZIP64: the real numbers are in the ZIP64 end record, found through the locator just before the end record
    const locator = end - 20;
    if (locator < 0 || u32(locator) !== 0x07064b50) return 'invalid';
    const end64 = Number(buffer.readBigUInt64LE(locator + 8));
    if (!Number.isSafeInteger(end64) || end64 < 0 || end64 + 56 > locator || u32(end64) !== 0x06064b50) return 'invalid';
    count = Number(buffer.readBigUInt64LE(end64 + 32));
    dirSize = Number(buffer.readBigUInt64LE(end64 + 40));
    dirStart = Number(buffer.readBigUInt64LE(end64 + 48));
    end = end64;
  }
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(dirStart) || !Number.isSafeInteger(dirSize) || dirStart + dirSize > end) return 'invalid';
  const encrypted = (flags: number, method: number) => (flags & 0x0001) !== 0 || (flags & 0x0040) !== 0 || method === 99;
  let at = dirStart;
  for (let i = 0; i < count; i++) {
    if (at + 46 > dirStart + dirSize || u32(at) !== 0x02014b50) return 'invalid';
    if (encrypted(u16(at + 8), u16(at + 10))) return 'encrypted';
    const local = u32(at + 42);
    if (local === 0xffffffff || local + 30 > dirStart || u32(local) !== 0x04034b50) return 'invalid';
    if (encrypted(u16(local + 6), u16(local + 8))) return 'encrypted';
    at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32);
  }
  return at === dirStart + dirSize ? 'ok' : 'invalid';
}

/**
 * The name a zip is kept under: always ending in ".zip". Programs and macro files are zips inside (.jar, .xlsm, .apk), so a
 * zip shared as "invoice.jar" is kept as "invoice.zip" and has to be unzipped first, never opened with one click.
 */
export function zipFileName(name: string): string {
  if (/\.zip$/i.test(name)) return name;
  const base = name.replace(/\.[^.]*$/, '') || 'file';
  return `${base.slice(0, 116)}.zip`;
}

/** A file name that is safe to show and to put in a download header (no folders, no control characters). */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being removed
  const cleaned = base.replace(/[\u0000-\u001f"<>|:*?\\/]/g, '_').trim().slice(0, 120);
  return cleaned || 'file';
}
