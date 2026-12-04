// Makes every logo file the app needs from the master file Logo/aceva_logo.svg.
//
//   node frontend/scripts/build-brand-assets.mjs
//
// The master SVG holds one 1080 x 1080 PNG picture (the AV monogram over "ACEVA TECHNOLOGY" on a near-black square). A
// picture does not shrink well: the small word under the name cannot be read at icon sizes. So the small files show
// the AV monogram alone, centred on a tile of the logo's own background colour, and the full lockup is used only
// where there is room. If a true vector logo (with
// paths) replaces the master later, this script is the one place to change.
//
// Writes (all small, safe to commit):
//   frontend/public/brand/aceva-mark.png        the monogram tile, used in the app next to the name
//   frontend/public/brand/aceva-logo.png        the full lockup
//   frontend/src/app/icon.png, apple-icon.png   browser tab and phone home-screen icons (Next.js picks them up by name)
//   browser-extension/icons/icon{16,32,48,128}  the browser companion's toolbar icons
// Uses sharp, which is installed together with Next.js.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const master = join(root, 'Logo', 'aceva_logo.svg');
const out = {
  brand: join(root, 'frontend', 'public', 'brand'),
  app: join(root, 'frontend', 'src', 'app'),
  extension: join(root, 'browser-extension', 'icons'),
};

// 1. The picture inside the master file.
const svg = readFileSync(master, 'utf8');
const base64 = svg.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)?.[1];
if (!base64) throw new Error('No PNG picture found inside Logo/aceva_logo.svg');
const picture = Buffer.from(base64, 'base64');
const { data, info } = await sharp(picture).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { width, height } = info;
const at = (x, y) => (y * width + x) * 4;

// 2. Where the monogram is: pixels that differ from the background, in the top part (above the ACEVA word).
const bg = [data[at(4, 4)], data[at(4, 4) + 1], data[at(4, 4) + 2]];
let left = width, right = 0, top = height, bottom = 0;
for (let y = 0; y < Math.round(height * 0.62); y++) {
  for (let x = 0; x < width; x++) {
    const i = at(x, y);
    if (Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > 40) {
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
}
if (right <= left) throw new Error('Could not find the monogram in the picture');
const box = { left, top, width: right - left + 1, height: bottom - top + 1 };
console.log(`monogram found at ${box.left},${box.top}, ${box.width} x ${box.height} (background ${bg.join(',')})`);

// The ACEVA word starts a little below the monogram: the cut must stop before it.
let wordTop = height;
for (let y = box.top + box.height; y < height && wordTop === height; y++) {
  for (let x = 0; x < width; x++) {
    const i = at(x, y);
    if (Math.max(Math.abs(data[i] - bg[0]), Math.abs(data[i + 1] - bg[1]), Math.abs(data[i + 2] - bg[2])) > 40) { wordTop = y; break; }
  }
}
const gap = wordTop - (box.top + box.height);
const pad = Math.max(4, Math.min(24, Math.floor(gap / 2) - 2));
console.log(`the word below starts ${gap}px under the monogram; cutting with ${pad}px of space around it`);
const region = { left: box.left - pad, top: box.top - pad, width: box.width + 2 * pad, height: box.height + 2 * pad };

/**
 * A square tile in the logo's own background colour with ONLY the monogram in the middle. `fill` is the share of the
 * tile's width the monogram takes (it is wide, so it is the width that limits it).
 */
const mark = async (size, fill, options = {}) => {
  const w = Math.round((size * fill * region.width) / box.width);
  const h = Math.round((w * region.height) / region.width);
  const inner = await sharp(picture).extract(region).resize(w, h, { kernel: 'lanczos3' }).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background: { r: bg[0], g: bg[1], b: bg[2] } } })
    .composite([{ input: inner, left: Math.round((size - w) / 2), top: Math.round((size - h) / 2) }])
    .png({ compressionLevel: 9, ...options })
    .toBuffer();
};

for (const dir of Object.values(out)) mkdirSync(dir, { recursive: true });
const write = (dir, name, buffer) => {
  writeFileSync(join(dir, name), buffer);
  console.log(`${join(dir.slice(root.length + 1), name).padEnd(52)} ${buffer.length} bytes`);
};

// 3. The files.
write(out.brand, 'aceva-mark.png', await mark(256, 0.7, { palette: true, quality: 95 }));
write(out.brand, 'aceva-logo.png', await sharp(picture).resize(512, 512, { kernel: 'lanczos3' }).png({ compressionLevel: 9, palette: true, quality: 95 }).toBuffer());
write(out.app, 'icon.png', await mark(512, 0.7, { palette: true, quality: 95 }));
write(out.app, 'apple-icon.png', await mark(180, 0.7));
// The toolbar icons are tiny, so the monogram fills more of them.
const fillFor = { 16: 0.9, 32: 0.86, 48: 0.82, 128: 0.76 };
for (const size of [16, 32, 48, 128]) write(out.extension, `icon${size}.png`, await mark(size, fillFor[size]));
