/**
 * A very small PDF writer: A4 pages with text, lines and filled rectangles in the two built-in fonts (Helvetica and
 * Helvetica-Bold). No dependency, no compression, no embedded fonts, so the file is plain and easy to check.
 *
 * One picture kind is known (RGB pixels, already deflated), for the logo.
 *
 * Used for payslips and payroll reports. Coordinates are in points (1/72 inch) measured from the TOP-LEFT corner of the
 * page, which is how a layout is usually thought about; the writer flips them for PDF.
 *
 * Text is written in WinAnsi (Latin-1). A character outside it is written as "?", so a name is never lost silently in
 * some other way and the file always opens.
 */

export type PdfColor = readonly [number, number, number];

export interface PdfTextOptions {
  size?: number;
  bold?: boolean;
  align?: 'left' | 'right' | 'center';
  color?: PdfColor;
}

export interface PdfLineOptions {
  width?: number;
  color?: PdfColor;
}

export interface PdfRectOptions {
  fill?: PdfColor;
  stroke?: PdfColor;
  strokeWidth?: number;
}

export const A4_WIDTH = 595.28;
export const A4_HEIGHT = 841.89;

// Advance widths of the characters 32 to 126 in thousandths of the font size (Adobe Helvetica metrics).
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278,
  278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722,
  667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556,
  556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333,
  333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722,
  667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611,
  611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** The characters a PDF text string can show: Latin-1; anything else becomes "?". */
export function winAnsi(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const code = ch.codePointAt(0) ?? 63;
    if (code === 0x09 || code === 0x0a || code === 0x0d) out += ' ';
    else if (code >= 32 && code <= 126) out += ch;
    else if (code >= 0xa0 && code <= 0xff) out += ch;
    else if (code === 0x2013 || code === 0x2014) out += '-'; // dashes
    else if (code === 0x2018 || code === 0x2019) out += "'";
    else if (code === 0x201c || code === 0x201d) out += '"';
    else out += '?';
  }
  return out;
}

/** Width of a text in points. Characters above 126 are counted as an average letter. */
export function textWidth(text: string, size: number, bold = false): number {
  const table = bold ? HELVETICA_BOLD : HELVETICA;
  let units = 0;
  for (const ch of winAnsi(text)) {
    const code = ch.codePointAt(0) ?? 63;
    units += code >= 32 && code <= 126 ? table[code - 32]! : 556;
  }
  return (units * size) / 1000;
}

/** Shortens a text with "..." so that it fits the width. */
export function fitText(text: string, maxWidth: number, size: number, bold = false): string {
  if (textWidth(text, size, bold) <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && textWidth(`${cut}...`, size, bold) > maxWidth) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}...`;
}

const num = (n: number): string => (Math.round(n * 100) / 100).toString();
const rgb = (c: PdfColor): string => `${num(c[0])} ${num(c[1])} ${num(c[2])}`;
const escapeText = (s: string): string => winAnsi(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** RGB pixels, 8 bits each, row by row, compressed with zlib. */
export interface PdfImage {
  width: number;
  height: number;
  rgbDeflated: string;
}

export class PdfPage {
  private readonly ops: string[] = [];
  readonly images: PdfImage[] = [];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {}

  /** Writes a text with its baseline at y (from the top). */
  text(x: number, y: number, text: string, options: PdfTextOptions = {}): this {
    const size = options.size ?? 10;
    const bold = options.bold ?? false;
    const w = textWidth(text, size, bold);
    const left = options.align === 'right' ? x - w : options.align === 'center' ? x - w / 2 : x;
    const color = options.color ?? [0, 0, 0];
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(color)} rg ${num(left)} ${num(this.height - y)} Td (${escapeText(text)}) Tj ET`);
    return this;
  }

  line(x1: number, y1: number, x2: number, y2: number, options: PdfLineOptions = {}): this {
    this.ops.push(`${num(options.width ?? 0.5)} w ${rgb(options.color ?? [0.8, 0.8, 0.8])} RG ${num(x1)} ${num(this.height - y1)} m ${num(x2)} ${num(this.height - y2)} l S`);
    return this;
  }

  /** A rectangle with its top-left corner at (x, y). */
  rect(x: number, y: number, w: number, h: number, options: PdfRectOptions = {}): this {
    const parts: string[] = [];
    if (options.fill) parts.push(`${rgb(options.fill)} rg`);
    if (options.stroke) parts.push(`${rgb(options.stroke)} RG ${num(options.strokeWidth ?? 0.5)} w`);
    parts.push(`${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re`);
    parts.push(options.fill && options.stroke ? 'B' : options.fill ? 'f' : 'S');
    this.ops.push(parts.join(' '));
    return this;
  }

  /** A picture with its top-left corner at (x, y), drawn w points wide; the height keeps its shape. */
  image(x: number, y: number, w: number, picture: PdfImage): this {
    const h = (w * picture.height) / picture.width;
    this.images.push(picture);
    this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(this.height - y - h)} cm /Im${this.images.length} Do Q`);
    return this;
  }

  content(): string {
    return this.ops.join('\n');
  }
}

export class PdfDocument {
  private readonly pages: PdfPage[] = [];

  constructor(
    private readonly title = 'Document',
    private readonly width = A4_WIDTH,
    private readonly height = A4_HEIGHT,
  ) {}

  addPage(): PdfPage {
    const page = new PdfPage(this.width, this.height);
    this.pages.push(page);
    return page;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  toBuffer(): Buffer {
    if (!this.pages.length) this.addPage();
    // Object numbers: 1 catalog, 2 page tree, 3 and 4 the fonts, 5 the info, then a page and its content for every page.
    const kids = this.pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ');
    const objects: string[] = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Kids [${kids}] /Count ${this.pages.length} >>`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      `<< /Title (${escapeText(this.title)}) /Producer (Aceva CRM) >>`,
    ];
    // The pictures come after the pages, each written once however many pages show it.
    const pictures = [...new Set(this.pages.flatMap((p) => p.images))];
    const pictureObject = (picture: PdfImage) => 6 + this.pages.length * 2 + pictures.indexOf(picture);
    this.pages.forEach((page, i) => {
      const xobjects = page.images.length ? ` /XObject << ${page.images.map((p, n) => `/Im${n + 1} ${pictureObject(p)} 0 R`).join(' ')} >>` : '';
      const content = page.content();
      objects.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects} >> /Contents ${7 + i * 2} 0 R >>`,
        `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
      );
    });
    for (const picture of pictures) {
      const bytes = Buffer.from(picture.rgbDeflated, 'base64');
      objects.push(
        `<< /Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${bytes.length} >>\nstream\n${bytes.toString('latin1')}\nendstream`,
      );
    }
    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    const offsets: number[] = [];
    let length = chunks[0]!.length;
    objects.forEach((body, i) => {
      offsets.push(length);
      const chunk = Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, 'latin1');
      chunks.push(chunk);
      length += chunk.length;
    });
    const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${length}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(chunks);
  }
}
