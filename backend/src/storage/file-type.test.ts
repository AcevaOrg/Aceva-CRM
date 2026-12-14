import { describe, expect, it } from 'vitest';
import { detectFileType, detectZipFile, inspectZip, zipFileName } from './file-type';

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

  it('only the chat takes zips: the check every other upload uses still refuses them', () => {
    for (const name of Object.keys(REAL)) expect(detectFileType(real(name))).toBeNull();
  });

  it('a zip is always kept under a .zip name', () => {
    expect(['designs.zip', 'BACKUP.ZIP', 'budget.xlsm', 'invoice.jar', 'app', 'a.b.jar'].map(zipFileName)).toEqual(['designs.zip', 'BACKUP.ZIP', 'budget.zip', 'invoice.zip', 'app.zip', 'a.b.zip']);
  });
});
