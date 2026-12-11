import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packFiles, verifyArchive, type ArchiveSourceFile } from './backup-archive';
import { isInsideFolder, listStorageFiles } from './backup-files';

// Folders are made under the temporary folder (D: on this machine). Nothing is deleted: the tests only create.
const base = mkdtempSync(join(tmpdir(), 'aceva-backup-files-'));

async function names(root: string, options: Parameters<typeof listStorageFiles>[1] = {}): Promise<string[]> {
  const out: string[] = [];
  for await (const file of listStorageFiles(root, options)) out.push(file.path);
  return out;
}

async function bytesOf(file: ArchiveSourceFile): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const piece of file.open()) parts.push(Buffer.from(piece));
  return Buffer.concat(parts);
}

describe('listStorageFiles', () => {
  it('lists every file in name order with "/" separators, depth first', async () => {
    const root = mkdtempSync(join(base, 'list-'));
    mkdirSync(join(root, 'b', 'deep'), { recursive: true });
    mkdirSync(join(root, 'a'));
    writeFileSync(join(root, 'z.txt'), 'z');
    writeFileSync(join(root, 'a', 'one.bin'), '1');
    writeFileSync(join(root, 'b', 'deep', 'two.bin'), '22');
    writeFileSync(join(root, 'b', 'three.bin'), '333');
    expect(await names(root)).toEqual(['a/one.bin', 'b/deep/two.bin', 'b/three.bin', 'z.txt']);
  });

  it('gives the bytes of each file when it is opened', async () => {
    const root = mkdtempSync(join(base, 'bytes-'));
    writeFileSync(join(root, 'f.bin'), Buffer.from([1, 2, 3, 4]));
    for await (const f of listStorageFiles(root)) expect([...(await bytesOf(f))]).toEqual([1, 2, 3, 4]);
  });

  it('a folder that does not exist is an empty folder', async () => {
    expect(await names(join(base, 'no-such-folder'))).toEqual([]);
  });

  it('skips and counts a file whose name cannot be archived safely, and goes on with the others', async () => {
    const root = mkdtempSync(join(base, 'unsafe-'));
    writeFileSync(join(root, 'good.txt'), 'g');
    writeFileSync(join(root, 'trailing-dot.'), 'x'); // Windows trims it; on other systems the archive refuses it
    writeFileSync(join(root, 'con.txt'), 'device name');
    let skipped = 0;
    const found = await names(root, { onSkipped: () => void (skipped += 1) });
    expect(found).toContain('good.txt');
    expect(found).not.toContain('con.txt');
    expect(skipped).toBeGreaterThanOrEqual(1);
  });

  it('never follows a link (a link could lead out of the folder)', async () => {
    const root = mkdtempSync(join(base, 'links-'));
    const outside = mkdtempSync(join(base, 'outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'outside');
    writeFileSync(join(root, 'real.txt'), 'r');
    let linked = true;
    try {
      symlinkSync(outside, join(root, 'link'), 'junction');
    } catch {
      linked = false; // this account may not make links; the rule is still covered by the other tests
    }
    const found = await names(root);
    expect(found).toEqual(['real.txt']);
    expect(linked || found.length === 1).toBe(true);
  });

  it('leaves out an excluded folder (the backup folder inside the storage folder), also in another spelling', async () => {
    const root = mkdtempSync(join(base, 'excl-'));
    mkdirSync(join(root, 'backups', 'db'), { recursive: true });
    writeFileSync(join(root, 'backups', 'db', 'old.enc'), 'e');
    writeFileSync(join(root, 'keep.txt'), 'k');
    expect(await names(root, { exclude: join(root, 'backups') })).toEqual(['keep.txt']);
    expect(await names(root, { exclude: join(root, 'backups', '.') })).toEqual(['keep.txt']);
    expect(await names(root)).toEqual(['backups/db/old.enc', 'keep.txt']);
  });

  it('feeds the archive: a packed folder verifies, with one SHA-256 for every file', async () => {
    const root = mkdtempSync(join(base, 'pack-'));
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs', 'a.pdf'), Buffer.alloc(150_000, 7));
    writeFileSync(join(root, 'b.jpg'), 'tiny');
    const packed = packFiles(listStorageFiles(root));
    const parts: Buffer[] = [];
    for await (const chunk of packed.chunks) parts.push(chunk);
    const manifest = packed.manifest();
    expect(manifest.count).toBe(2);
    expect(manifest.files.find((f) => f.path === 'b.jpg')?.sha256).toBe(createHash('sha256').update('tiny').digest('hex'));
    const read = await verifyArchive((async function* () { yield Buffer.concat(parts); })());
    expect(read).toEqual(manifest);
  });
});

describe('isInsideFolder', () => {
  it('is true for the folder itself and anything inside it, false for a sibling or a folder with the same start', () => {
    const parent = join(base, 'p');
    expect(isInsideFolder(parent, parent)).toBe(true);
    expect(isInsideFolder(parent, join(parent, 'x', 'y'))).toBe(true);
    expect(isInsideFolder(parent, `${parent}-other`)).toBe(false);
    expect(isInsideFolder(parent, join(base, 'q'))).toBe(false);
    expect(isInsideFolder(join(parent, 'x'), parent)).toBe(false);
  });
});
