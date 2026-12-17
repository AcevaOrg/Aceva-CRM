import { describe, expect, it } from 'vitest';
import { acceptAttachment } from './attachment-upload';
import { CSV_MIME, detectAttachment, detectFileType, detectZipFile, DOCX_MIME, inspectZip, XLS_MIME, XLSX_MIME, ZIP_MIME, zipFileName } from './file-type';
import type { MalwareScanner, ScanResult } from './malware-scanner';

// Real archives, made by real tools (Python's zipfile and Windows' own Compress-Archive), so the check is proven against
// what people actually send, not only against hand-made bytes.
const REAL: Record<string, string> = {
  'python, deflated, a folder and a comment': 'UEsDBBQAAAAIAAWzjl0oKWZFDwAAAA0AAAAKAAAAcmVwb3J0LnR4dMtIzcnJVyhKLcgvKuECAFBLAwQUAAAACAAFs45dglKUIg4AAAAMAAAADQAAAHN1Yi9ub3Rlcy50eHTLSy0uSU1RSMvMSeUCAFBLAQIUABQAAAAIAAWzjl0oKWZFDwAAAA0AAAAKAAAAAAAAAAAAAAC2gQAAAAByZXBvcnQudHh0UEsBAhQAFAAAAAgABbOOXYJSlCIOAAAADAAAAA0AAAAAAAAAAAAAALaBNwAAAHN1Yi9ub3Rlcy50eHRQSwUGAAAAAAIAAgBzAAAAcAAAAA4AbWFkZSBieSBweXRob24=',
  'python, stored, with a folder entry': 'UEsDBBQAAAAAAAWzjl0tcwfwAwAAAAMAAAAFAAAAYS50eHRhYWFQSwMEFAAAAAAABbOOXQAAAAAAAAAAAAAAAAIAAABiL1BLAQIUABQAAAAAAAWzjl0tcwfwAwAAAAMAAAAFAAAAAAAAAAAAAACAAQAAAABhLnR4dFBLAQIUABQAAAAAAAWzjl0AAAAAAAAAAAAAAAACAAAAAAAAAAAAEAD9QSYAAABiL1BLBQYAAAAAAgACAGMAAABGAAAAAAA=',
  'python, ZIP64 headers': 'UEsDBC0AAAAIAAAAIQDmyUE7//////////8HABQAYmlnLnR4dAEAEADoAwAAAAAAAAwAAAAAAAAAq6gYBaNgFFQMcwAAUEsBAi0ALQAAAAgAAAAhAObJQTsMAAAA6AMAAAcAAAAAAAAAAAAAAIABAAAAAGJpZy50eHRQSwUGAAAAAAEAAQA1AAAARQAAAAAA',
  'python, empty archive': 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==',
  'Windows Compress-Archive': 'UEsDBBQAAAAIAAWzjl2CUpQiDgAAAAwAAAANAAAAc3ViXG5vdGVzLnR4dMtLLS5JTVFIy8xJ5QIAUEsDBBQAAAAIAAWzjl0oKWZFDwAAAA0AAAAKAAAAcmVwb3J0LnR4dMtIzcnJVyhKLcgvKuECAFBLAQIUABQAAAAIAAWzjl2CUpQiDgAAAAwAAAANAAAAAAAAAAAAAAAAAAAAAABzdWJcbm90ZXMudHh0UEsBAhQAFAAAAAgABbOOXSgpZkUPAAAADQAAAAoAAAAAAAAAAAAAAAAAOQAAAHJlcG9ydC50eHRQSwUGAAAAAAIAAgBzAAAAcAAAAAAA',
};
const real = (name: string) => Buffer.from(REAL[name], 'base64');

/** Every place a record with this signature starts (the fixtures are small and known). */
function starts(buf: Buffer, sig: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 4 <= buf.length; i++) if (buf.readUInt32LE(i) === sig) out.push(i);
  return out;
}
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** A copy with the given bits set in the flags (local header +6, central entry +8) or the method changed, like a tool that encrypts. */
function patched(buf: Buffer, opts: { local?: number; central?: number; centralMethod?: number }): Buffer {
  const copy = Buffer.from(buf);
  if (opts.local) for (const at of starts(copy, LOCAL)) copy.writeUInt16LE(copy.readUInt16LE(at + 6) | opts.local, at + 6);
  if (opts.central) for (const at of starts(copy, CENTRAL)) copy.writeUInt16LE(copy.readUInt16LE(at + 8) | opts.central, at + 8);
  if (opts.centralMethod !== undefined) for (const at of starts(copy, CENTRAL)) copy.writeUInt16LE(opts.centralMethod, at + 10);
  return copy;
}

describe('zip files in the chat', () => {
  it.each(Object.keys(REAL))('a normal zip is accepted: %s', (name) => {
    expect(detectZipFile(real(name))).toEqual({ mime: 'application/zip', ext: '.zip' });
    expect(inspectZip(real(name))).toBe('ok');
  });

  it('a password-protected zip is refused, however the password is marked', () => {
    const zip = real('python, deflated, a folder and a comment');
    expect(inspectZip(patched(zip, { local: 0x0001, central: 0x0001 }))).toBe('encrypted'); // classic ZipCrypto password
    expect(inspectZip(patched(zip, { central: 0x0001 }))).toBe('encrypted'); // marked only in the list of files
    expect(inspectZip(patched(zip, { local: 0x0001 }))).toBe('encrypted'); // marked only in the file's own header
    expect(inspectZip(patched(zip, { central: 0x0040 }))).toBe('encrypted'); // "strong encryption"
    expect(inspectZip(patched(zip, { centralMethod: 99 }))).toBe('encrypted'); // AES (7-Zip, WinZip)
    expect(inspectZip(patched(real('Windows Compress-Archive'), { local: 0x0001, central: 0x0001 }))).toBe('encrypted');
  });

  it('a zip whose list of files cannot be read is refused: it could not be checked', () => {
    const zip = real('python, deflated, a folder and a comment');
    expect(inspectZip(zip.subarray(0, zip.length - 30))).toBe('invalid'); // cut short
    expect(inspectZip(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40, 7)]))).toBe('invalid'); // only a header
    expect(inspectZip(Buffer.from('PK'))).toBe('invalid');
    const end = starts(zip, 0x06054b50)[0];
    const pointsAway = Buffer.from(zip);
    pointsAway.writeUInt32LE(zip.length + 100, end + 16); // the list of files "starts" beyond the end
    expect(inspectZip(pointsAway)).toBe('invalid');
    const moreEntries = Buffer.from(zip);
    moreEntries.writeUInt16LE(zip.readUInt16LE(end + 10) + 1, end + 10); // claims one file more than it lists
    expect(inspectZip(moreEntries)).toBe('invalid');
  });

  it('the check used for profile photos still refuses zips', () => {
    for (const name of Object.keys(REAL)) expect(detectFileType(real(name))).toBeNull();
  });

  it('a zip is always kept under a .zip name', () => {
    expect(['designs.zip', 'BACKUP.ZIP', 'budget.xlsm', 'invoice.jar', 'app', 'a.b.jar'].map(zipFileName)).toEqual(['designs.zip', 'BACKUP.ZIP', 'budget.zip', 'invoice.zip', 'app.zip', 'a.b.zip']);
  });
});

/** A small, well-formed zip with these files in it (stored, not compressed): what Word and Excel files are inside. */
function zipOf(...names: string[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const name of names) {
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, n);
    centrals.push(central, n);
    at += 30 + n.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
}
/** The older Office container, holding these entries (their names are stored two bytes a letter). */
const oldOffice = (...entries: string[]) => Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64, 0), ...entries.map((e) => Buffer.from(e, 'utf16le'))]);
const WORKBOOK = zipOf('[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml');
const CSV = Buffer.from('Name,Amount\r\nRent,85000\r\n');

describe('what an attachment really is', () => {
  const kind = (data: Buffer, name: string) => detectAttachment(data, name);

  it('Excel: .xlsx by what is inside, the older .xls, and .csv', () => {
    expect(kind(WORKBOOK, 'budget.xlsx')).toEqual({ mime: XLSX_MIME, ext: '.xlsx', fileName: 'budget.xlsx' });
    expect(kind(WORKBOOK, 'budget')).toMatchObject({ mime: XLSX_MIME, fileName: 'budget.xlsx' });
    expect(kind(oldOffice('Workbook'), 'old.xls')).toEqual({ mime: XLS_MIME, ext: '.xls', fileName: 'old.xls' });
    expect(kind(CSV, 'rows.CSV')).toEqual({ mime: CSV_MIME, ext: '.csv', fileName: 'rows.CSV' });
    expect(kind(CSV, `${'n'.repeat(140)}.csv`)).toMatchObject({ fileName: `${'n'.repeat(116)}.csv` });
  });

  it('ZIP archives, under a .zip name; a folder called "password" no longer makes one look like Word', () => {
    expect(kind(zipOf('a.txt'), 'designs.zip')).toEqual({ mime: ZIP_MIME, ext: '.zip', fileName: 'designs.zip' });
    expect(kind(zipOf('password/list.txt'), 'x.zip')).toMatchObject({ mime: ZIP_MIME });
    expect(kind(zipOf('word/document.xml'), 'x.zip')).toMatchObject({ mime: ZIP_MIME });
    expect(kind(WORKBOOK, 'backup.zip')).toMatchObject({ mime: ZIP_MIME });
    // programs and macro files are zips inside: kept as .zip, so nobody opens them with one click
    expect(kind(zipOf('META-INF/MANIFEST.MF'), 'invoice.jar')).toMatchObject({ mime: ZIP_MIME, fileName: 'invoice.zip' });
    expect(kind(WORKBOOK, 'budget.xlsm')).toMatchObject({ mime: ZIP_MIME, fileName: 'budget.zip' });
    expect(kind(zipOf('xl/workbook.xml', 'xl/vbaProject.bin'), 'budget.xlsx')).toMatchObject({ mime: ZIP_MIME, fileName: 'budget.zip' });
  });

  it('Word, PDF and pictures are recognised as before', () => {
    expect(kind(zipOf('word/document.xml'), 'letter.docx')).toMatchObject({ mime: DOCX_MIME, fileName: 'letter.docx' });
    expect(kind(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....word/document.xml....')]), 'r.docx')).toMatchObject({ mime: DOCX_MIME });
    expect(kind(Buffer.from('%PDF-1.4\n'), 'a.pdf')).toEqual({ mime: 'application/pdf', ext: '.pdf', fileName: 'a.pdf' });
  });

  it('refuses what cannot be checked or could run: passwords, macros, damage', () => {
    const locked = patched(WORKBOOK, { local: 0x0001, central: 0x0001 });
    expect(kind(locked, 'locked.xlsx')).toMatchObject({ refused: 'zip_encrypted' });
    expect(kind(oldOffice('EncryptedPackage'), 'locked.xlsx')).toMatchObject({ refused: 'excel_protected' });
    expect(kind(oldOffice('Workbook', '_VBA_PROJECT_CUR'), 'macro.xls')).toMatchObject({ refused: 'excel_macros' });
    expect(kind(WORKBOOK.subarray(0, WORKBOOK.length - 30), 'cut.zip')).toMatchObject({ refused: 'zip_invalid' });
  });

  it('is not fooled by a name', () => {
    const program = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(60, 0)]);
    for (const name of ['tool.zip', 'tool.xlsx', 'tool.xls', 'tool.csv', 'tool.pdf']) expect(kind(program, name)).toBeNull();
    expect(kind(oldOffice('WordDocument'), 'letter.xls')).toBeNull(); // an old Word file renamed
    expect(kind(oldOffice('Workbook'), 'setup.msi')).toBeNull();
    expect(kind(Buffer.from('just text'), 'notes.txt')).toBeNull();
    expect(kind(Buffer.alloc(0), 'empty.csv')).toBeNull();
  });
});

describe('an upload outside the chat', () => {
  const scans: string[] = [];
  const scanner = (result: ScanResult): MalwareScanner => ({
    scan: async () => {
      scans.push(result.verdict);
      return result;
    },
  });
  const allowed = new Set(['application/pdf', XLSX_MIME, ZIP_MIME, CSV_MIME]);
  const take = (data: Buffer, name: string, result: ScanResult = { verdict: 'clean' }) => acceptAttachment(data, name, { allowed, notAllowed: 'Not this kind', scanner: scanner(result) });
  const refusal = async (p: Promise<unknown>) => (await p.then(() => null, (e: { getStatus(): number; getResponse(): { code: string } }) => ({ status: e.getStatus(), code: e.getResponse().code })))!;

  it('takes a ZIP or Excel file once the virus check passes it', async () => {
    await expect(take(WORKBOOK, 'a.xlsx')).resolves.toMatchObject({ mime: XLSX_MIME });
    expect(await refusal(take(zipOf('a'), 'a.zip', { verdict: 'infected', signature: 'Eicar' }))).toEqual({ status: 400, code: 'file_infected' });
    expect(await refusal(take(CSV, 'a.csv', { verdict: 'unavailable', reason: 'timeout' }))).toEqual({ status: 503, code: 'scan_unavailable' });
  });

  it('leaves PDFs as they were (no new check), and refuses other kinds', async () => {
    scans.length = 0;
    await expect(take(Buffer.from('%PDF-1.4'), 'a.pdf', { verdict: 'unavailable', reason: 'down' })).resolves.toMatchObject({ mime: 'application/pdf' });
    expect(scans).toEqual([]);
    expect(await refusal(take(oldOffice('Workbook'), 'a.xls'))).toEqual({ status: 400, code: 'file_type_not_allowed' });
    expect(await refusal(take(oldOffice('EncryptedPackage'), 'a.xlsx'))).toEqual({ status: 400, code: 'excel_protected' });
  });
});
