export interface DetectedFile {
  mime: string;
  ext: string;
}

/**
 * What the file REALLY is, from its first bytes (never from the name or the type the browser claims).
 * Knows PDF, PNG, JPEG and Word (.docx) (profile photos use it); detectAttachment below adds Excel and ZIP.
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
  return readZip(buffer).state;
}

/** The archive's verdict (above) and, when it is "ok", the names of the files inside it. */
function readZip(buffer: Buffer): { state: 'ok' | 'encrypted' | 'invalid'; names: string[] } {
  const no = (state: 'encrypted' | 'invalid') => ({ state, names: [] });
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
  if (end < 0) return no('invalid');
  let count = u16(end + 10);
  let dirSize = u32(end + 12);
  let dirStart = u32(end + 16);
  if (count === 0xffff || dirSize === 0xffffffff || dirStart === 0xffffffff) {
    // ZIP64: the real numbers are in the ZIP64 end record, found through the locator just before the end record
    const locator = end - 20;
    if (locator < 0 || u32(locator) !== 0x07064b50) return no('invalid');
    const end64 = Number(buffer.readBigUInt64LE(locator + 8));
    if (!Number.isSafeInteger(end64) || end64 < 0 || end64 + 56 > locator || u32(end64) !== 0x06064b50) return no('invalid');
    count = Number(buffer.readBigUInt64LE(end64 + 32));
    dirSize = Number(buffer.readBigUInt64LE(end64 + 40));
    dirStart = Number(buffer.readBigUInt64LE(end64 + 48));
    end = end64;
  }
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(dirStart) || !Number.isSafeInteger(dirSize) || dirStart + dirSize > end) return no('invalid');
  const encrypted = (flags: number, method: number) => (flags & 0x0001) !== 0 || (flags & 0x0040) !== 0 || method === 99;
  const names: string[] = [];
  let at = dirStart;
  for (let i = 0; i < count; i++) {
    if (at + 46 > dirStart + dirSize || u32(at) !== 0x02014b50) return no('invalid');
    if (encrypted(u16(at + 8), u16(at + 10))) return no('encrypted');
    const local = u32(at + 42);
    if (local === 0xffffffff || local + 30 > dirStart || u32(local) !== 0x04034b50) return no('invalid');
    if (encrypted(u16(local + 6), u16(local + 8))) return no('encrypted');
    names.push(buffer.toString('utf8', at + 46, at + 46 + u16(at + 28)));
    at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32);
  }
  return at === dirStart + dirSize ? { state: 'ok', names } : no('invalid');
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

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const XLS_MIME = 'application/vnd.ms-excel';
export const CSV_MIME = 'text/csv';
export const ZIP_MIME = 'application/zip';

/** The kinds that can carry something harmful inside: checked for viruses wherever they are uploaded. */
export const SCANNED_MIMES: ReadonlySet<string> = new Set([ZIP_MIME, XLSX_MIME, XLS_MIME, CSV_MIME]);

export interface Attachment extends DetectedFile {
  /** The name it is kept and downloaded under. */
  fileName: string;
}

export type RefusedAttachment = { refused: 'zip_encrypted' | 'zip_invalid' | 'excel_protected' | 'excel_macros'; message: string };

const REFUSALS: Record<RefusedAttachment['refused'], string> = {
  zip_encrypted: 'Password-protected ZIP files cannot be uploaded: the virus check cannot look inside them. Add it without a password.',
  zip_invalid: 'This ZIP file is damaged or in a format that cannot be checked',
  excel_protected: 'Password-protected Excel files cannot be uploaded: the virus check cannot look inside them. Save it without a password and try again.',
  excel_macros: 'Excel files with macros cannot be uploaded. Save it as .xlsx (which removes the macros) and try again.',
};
const refuse = (refused: RefusedAttachment['refused']): RefusedAttachment => ({ refused, message: REFUSALS[refused] });

/** The first bytes of the older Office formats (.xls, .doc) and of a password-protected .xlsx. */
const OLE2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function withExtension(name: string, ext: string): string {
  if (name.toLowerCase().endsWith(ext)) return name;
  const base = name.replace(/\.[^.]*$/, '') || 'file';
  return `${base.slice(0, 120 - ext.length)}${ext}`;
}

/** Text a spreadsheet can open: no zero bytes or other control characters (tab, line breaks and the old end mark are fine). */
function isPlainText(buffer: Buffer): boolean {
  if (!buffer.length) return false;
  for (const byte of buffer) if (byte < 0x20 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13 && byte !== 26) return false;
  return true;
}

/**
 * What an attachment (in a message, a meeting, a task, a finance record or a personal file) REALLY is: PDF, PNG, JPEG, Word
 * (.docx), Excel (.xlsx, .xls, .csv) or a ZIP archive. Decided by the content; the name only tells apart the kinds that look
 * alike inside (a .xlsx is a zip, and a .csv is plain text). null = not a kind that can be uploaded.
 */
export function detectAttachment(buffer: Buffer, originalName: string): Attachment | RefusedAttachment | null {
  const ext = /\.([^./\\]*)$/.exec(originalName)?.[1]?.toLowerCase() ?? '';
  const name = safeFileName(originalName);
  if (detectZipFile(buffer)) return zipAttachment(buffer, name, ext);
  const known = detectFileType(buffer);
  if (known) return { ...known, fileName: name };
  if (buffer.length >= OLE2.length && buffer.subarray(0, OLE2.length).equals(OLE2)) return oldOfficeAttachment(buffer, name, ext);
  if (ext === 'csv' && isPlainText(buffer)) return { mime: CSV_MIME, ext: '.csv', fileName: withExtension(name, '.csv') };
  return null;
}

/** A zip inside: a Word or Excel file, or an archive. Anything else built this way (programs, macro files) is kept as ".zip". */
function zipAttachment(buffer: Buffer, name: string, ext: string): Attachment | RefusedAttachment {
  const { state, names } = readZip(buffer);
  if (state === 'encrypted') return refuse('zip_encrypted');
  if (ext !== 'zip') {
    // Word first: by its folder, or (when the list of files cannot be read) by the check every Word upload always had.
    const word = state === 'ok' ? names.some((n) => n.startsWith('word/')) : detectFileType(buffer) !== null;
    if (word && ext !== 'xlsx') return { mime: DOCX_MIME, ext: '.docx', fileName: name };
    const workbook = names.includes('xl/workbook.xml') && !names.some((n) => /(^|\/)vbaProject\.bin$/i.test(n));
    if (workbook && (ext === 'xlsx' || ext === 'xls' || ext === '')) return { mime: XLSX_MIME, ext: '.xlsx', fileName: withExtension(name, '.xlsx') };
  }
  if (state === 'invalid') return refuse('zip_invalid');
  return { mime: ZIP_MIME, ext: '.zip', fileName: zipFileName(name) };
}

/** The older Office container: only an Excel workbook without macros is taken. */
function oldOfficeAttachment(buffer: Buffer, name: string, ext: string): Attachment | RefusedAttachment | null {
  const has = (entry: string) => buffer.includes(Buffer.from(entry, 'utf16le'));
  if (ext !== 'xls' && ext !== 'xlsx' && ext !== '') return null;
  if (has('EncryptedPackage')) return refuse('excel_protected');
  if (!has('Workbook') && !has('Book\0')) return null;
  if (has('_VBA_PROJECT')) return refuse('excel_macros');
  return { mime: XLS_MIME, ext: '.xls', fileName: withExtension(name, '.xls') };
}
