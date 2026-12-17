/**
 * Reading an attachment so it can be shown before it is downloaded: which kind of preview a file gets, and what is inside an
 * Excel, Word, CSV or ZIP file. Everything comes out as plain text (never as HTML), with limits so a large file cannot freeze
 * the page. No browser page is needed here (see components/shared/file-viewer.tsx for the dialog).
 */

export type PreviewKind = "image" | "pdf" | "csv" | "xlsx" | "docx" | "zip" | "none";

export const PREVIEW_MAX_ROWS = 500;
export const PREVIEW_MAX_COLUMNS = 50;
export const PREVIEW_MAX_SHEETS = 10;
export const PREVIEW_MAX_BLOCKS = 600;
export const PREVIEW_MAX_ENTRIES = 500;
/** The most one part of a zip, Excel or Word file may unpack to. */
const MAX_PART_BYTES = 20 * 1024 * 1024;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const TYPE_KINDS: Record<string, PreviewKind> = {
  "application/pdf": "pdf",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
};
const NAME_KINDS: Record<string, PreviewKind> = { pdf: "pdf", csv: "csv", xlsx: "xlsx", docx: "docx", zip: "zip", png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image" };

export const extensionOf = (fileName: string): string => /\.([^./\\]*)$/.exec(fileName)?.[1]?.toLowerCase() ?? "";

/** What the server says the file is decides; the name is used only when it says nothing. */
export function previewKind(fileName: string, mimeType = ""): PreviewKind {
  const type = mimeType.split(";")[0].trim().toLowerCase();
  const ext = extensionOf(fileName);
  if (IMAGE_TYPES.includes(type)) return NAME_KINDS[ext] === "image" ? "image" : "none";
  if (type in TYPE_KINDS) return TYPE_KINDS[type];
  if (!type || type === "application/octet-stream") return NAME_KINDS[ext] ?? "none";
  return "none";
}

/** The only types a preview link is ever made with: a picture or a PDF, never anything the browser would run. */
export function safeViewType(kind: PreviewKind, mimeType: string): string | null {
  if (kind === "pdf") return "application/pdf";
  if (kind !== "image") return null;
  const type = mimeType.split(";")[0].trim().toLowerCase();
  return IMAGE_TYPES.includes(type) ? type : "image/png";
}

// ---------------------------------------------------------------------------------------------------------------- zip

export interface ZipEntry {
  name: string;
  size: number;
  compressedSize: number;
  method: number;
  offset: number;
  directory: boolean;
}

/** The list of files inside a zip (from its own index), or null when it cannot be read. */
export function zipEntries(bytes: Uint8Array): ZipEntry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => Number(view.getBigUint64(at, true));
  try {
    let end = -1;
    for (let at = bytes.length - 22; at >= 0 && at >= bytes.length - 22 - 0xffff; at--) {
      if (u32(at) === 0x06054b50) {
        end = at;
        break;
      }
    }
    if (end < 0) return null;
    let count = u16(end + 10);
    let at = u32(end + 16);
    if (count === 0xffff || at === 0xffffffff) {
      const end64 = u64(end - 20 + 8);
      count = u64(end64 + 32);
      at = u64(end64 + 48);
    }
    const out: ZipEntry[] = [];
    const decoder = new TextDecoder();
    for (let i = 0; i < count; i++) {
      if (u32(at) !== 0x02014b50) return null;
      const nameLength = u16(at + 28);
      const extraLength = u16(at + 30);
      const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
      let compressedSize = u32(at + 20);
      let size = u32(at + 24);
      let offset = u32(at + 42);
      // Sizes too big for the old fields are in the "extra" part (ZIP64), in this order.
      for (let x = at + 46 + nameLength; x + 4 <= at + 46 + nameLength + extraLength; x += 4 + u16(x + 2)) {
        if (u16(x) !== 0x0001) continue;
        let field = x + 4;
        if (size === 0xffffffff) {
          size = u64(field);
          field += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = u64(field);
          field += 8;
        }
        if (offset === 0xffffffff) offset = u64(field);
      }
      out.push({ name, size, compressedSize, method: u16(at + 10), offset, directory: /[/\\]$/.test(name) });
      at += 46 + nameLength + extraLength + u16(at + 32);
    }
    return out;
  } catch {
    return null; // a damaged index points outside the file
  }
}

/** One part of the zip as text. Refuses a part that unpacks to more than the limit. */
async function zipText(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  if (entry.size > MAX_PART_BYTES) throw new Error("This file is too large to preview.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
  const data = bytes.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return new TextDecoder().decode(data);
  if (entry.method !== 8) throw new Error("This file is packed in a way that cannot be previewed.");
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.length;
    if (total > MAX_PART_BYTES) {
      await reader.cancel();
      throw new Error("This file is too large to preview.");
    }
    text += decoder.decode(value, { stream: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------- xml

interface XmlTag {
  /** Without the prefix: "w:p" is "p". */
  name: string;
  close: boolean;
  selfClosing: boolean;
  attr: (name: string) => string | undefined;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (all, e: string) => {
    if (e[0] !== "#") return NAMED[e];
    const code = e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** Reads the tags and the text of an XML file in order: all these previews need. */
function walkXml(xml: string, onTag: (tag: XmlTag) => void, onText: (text: string) => void): void {
  const pieces = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)([^\s/>]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
  for (let m = pieces.exec(xml); m; m = pieces.exec(xml)) {
    const [, cdata, slash, rawName, rest = "", text] = m;
    if (cdata !== undefined) onText(cdata);
    else if (text !== undefined) onText(unescapeXml(text));
    else if (rawName !== undefined) {
      onTag({
        name: rawName.slice(rawName.indexOf(":") + 1),
        close: slash === "/",
        selfClosing: rest.endsWith("/"),
        attr: (name) => {
          const found = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(rest);
          return found ? unescapeXml(found[1] ?? found[2]) : undefined;
        },
      });
    }
  }
}

// --------------------------------------------------------------------------------------------------------------- excel

export interface PreviewSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
}

interface CellStyle {
  date: boolean;
  time: boolean;
  percent: boolean;
  grouped: boolean;
  decimals: number | null;
}

const PLAIN: CellStyle = { date: false, time: false, percent: false, grouped: false, decimals: null };

/** How a number is meant to be read, from its format id or format text (dates are stored as plain numbers). */
function styleOf(id: number, code: string | undefined): CellStyle {
  if (!code) {
    if (id >= 14 && id <= 17) return { ...PLAIN, date: true };
    if ((id >= 18 && id <= 21) || (id >= 45 && id <= 47)) return { ...PLAIN, time: true };
    if (id === 22) return { ...PLAIN, date: true, time: true };
    if (id === 9 || id === 10) return { ...PLAIN, percent: true, decimals: id === 10 ? 2 : 0 };
    if (id === 3 || id === 4) return { ...PLAIN, grouped: true, decimals: id === 4 ? 2 : 0 };
    return PLAIN;
  }
  const bare = code.split(";")[0].replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  const time = /[hs]/i.test(bare);
  const date = /[yd]/i.test(bare) || (/m/i.test(bare) && !time);
  if (date || time) return { ...PLAIN, date, time };
  const decimals = /\.([0#]+)/.exec(bare);
  const fixed = /[0#]/.test(bare) ? (decimals ? decimals[1].length : 0) : null;
  return { ...PLAIN, percent: bare.includes("%"), grouped: bare.includes(",") && /[0#],[0#]/.test(bare), decimals: fixed };
}

const SHEET_DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const SHEET_TIME = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit", hour12: true });

function showNumber(raw: string, style: CellStyle, from1904: boolean): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  if ((style.date || style.time) && n >= 0 && n < 2_958_466) {
    const at = new Date(Math.round((n + (from1904 ? 1462 : 0) - 25569) * 1440) * 60_000);
    const time = SHEET_TIME.format(at).replace(/\s/g, " ");
    if (!style.date) return time;
    return style.time ? `${SHEET_DATE.format(at)}, ${time}` : SHEET_DATE.format(at);
  }
  const value = style.percent ? n * 100 : n;
  const digits = style.decimals === null ? undefined : Math.min(style.decimals, 10);
  const text = style.grouped
    ? value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits ?? 10 })
    : digits === undefined
      ? String(Number(value.toPrecision(12)))
      : value.toFixed(digits);
  return style.percent ? `${text}%` : text;
}

/** "B7" is the second column. */
const columnOf = (ref: string): number => [...(/^[A-Z]+/.exec(ref)?.[0] ?? "")].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1;

async function readWorkbook(bytes: Uint8Array, entries: ZipEntry[]): Promise<PreviewSheet[]> {
  const part = async (name: string) => {
    const entry = entries.find((e) => e.name === name);
    return entry ? zipText(bytes, entry) : "";
  };

  const sheets: Array<{ name: string; id: string }> = [];
  let from1904 = false;
  walkXml(await part("xl/workbook.xml"), (t) => {
    if (t.close) return;
    if (t.name === "workbookPr") from1904 = /^(1|true)$/.test(t.attr("date1904") ?? "");
    if (t.name === "sheet" && t.attr("state") !== "hidden" && t.attr("state") !== "veryHidden") sheets.push({ name: t.attr("name") ?? "Sheet", id: t.attr("r:id") ?? "" });
  }, () => undefined);

  const targets = new Map<string, string>();
  walkXml(await part("xl/_rels/workbook.xml.rels"), (t) => {
    const target = t.name === "Relationship" ? t.attr("Target") : undefined;
    if (target) targets.set(t.attr("Id") ?? "", target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }, () => undefined);

  const shared: string[] = [];
  {
    let text: string | null = null;
    let inside = false;
    let phonetic = false;
    walkXml(
      await part("xl/sharedStrings.xml"),
      (t) => {
        if (t.name === "si") {
          if (t.selfClosing) shared.push("");
          else if (t.close) {
            shared.push(text ?? "");
            text = null;
          } else text = "";
        }
        if (t.name === "rPh") phonetic = !t.close && !t.selfClosing;
        if (t.name === "t") inside = !t.close && !t.selfClosing;
      },
      (s) => {
        if (inside && !phonetic && text !== null) text += s;
      },
    );
  }

  const styles: CellStyle[] = [];
  {
    const codes = new Map<number, string>();
    let inCellFormats = false;
    walkXml(await part("xl/styles.xml"), (t) => {
      if (t.name === "numFmt" && !t.close) codes.set(Number(t.attr("numFmtId")), t.attr("formatCode") ?? "");
      if (t.name === "cellXfs") inCellFormats = !t.close && !t.selfClosing;
      if (t.name === "xf" && inCellFormats && !t.close) {
        const id = Number(t.attr("numFmtId") ?? 0);
        styles.push(styleOf(id, codes.get(id)));
      }
    }, () => undefined);
  }

  const out: PreviewSheet[] = [];
  for (const sheet of sheets.slice(0, PREVIEW_MAX_SHEETS)) {
    const rows: string[][] = [];
    let truncated = false;
    let row = -1;
    let column = -1;
    let type = "";
    let style = PLAIN;
    let value = "";
    let reading = false;
    walkXml(
      await part(targets.get(sheet.id) ?? ""),
      (t) => {
        if (t.name === "row" && !t.close) {
          const r = t.attr("r");
          row = r ? Number(r) - 1 : row + 1;
          column = -1;
        } else if (t.name === "c" && !t.close) {
          const ref = t.attr("r");
          column = ref ? columnOf(ref) : column + 1;
          type = t.attr("t") ?? "";
          style = styles[Number(t.attr("s") ?? 0)] ?? PLAIN;
          value = "";
        } else if ((t.name === "v" || t.name === "t") && !t.selfClosing) {
          reading = !t.close;
        } else if (t.name === "c" && t.close) {
          if (!value) return;
          if (row >= PREVIEW_MAX_ROWS || column >= PREVIEW_MAX_COLUMNS || row < 0 || column < 0) {
            truncated = true;
            return;
          }
          const shown =
            type === "s" ? (shared[Number(value)] ?? "") : type === "b" ? (value === "1" ? "TRUE" : "FALSE") : type === "" || type === "n" ? showNumber(value, style, from1904) : value;
          while (rows.length <= row) rows.push([]);
          while (rows[row].length < column) rows[row].push("");
          rows[row][column] = shown;
        }
      },
      (s) => {
        if (reading) value += s;
      },
    );
    out.push({ name: sheet.name, rows, truncated });
  }
  return out;
}

// ----------------------------------------------------------------------------------------------------------------- csv

/** Comma, semicolon or tab separated text, with quoted cells. */
export function parseCsv(text: string): { rows: string[][]; truncated: boolean } {
  const source = text.replace(/^\uFEFF/, "");
  const firstLine = source.slice(0, source.search(/\r|\n|$/));
  const delimiter = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  const endCell = () => {
    if (row.length < PREVIEW_MAX_COLUMNS) row.push(cell);
    else truncated = true;
    cell = "";
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === delimiter) endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && source[i + 1] === "\n") i++;
      endCell();
      rows.push(row);
      row = [];
      if (rows.length >= PREVIEW_MAX_ROWS) return { rows, truncated: truncated || source.slice(i + 1).trim() !== "" };
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    endCell();
    rows.push(row);
  }
  return { rows, truncated };
}

/** UTF-8, or the older Windows encoding Excel still writes. */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

// ---------------------------------------------------------------------------------------------------------------- word

export type DocumentBlock = { type: "paragraph"; text: string; heading: boolean } | { type: "table"; rows: string[][] };

/** The words of a Word document, with its headings and tables (no pictures or styling). */
function readDocument(xml: string): { blocks: DocumentBlock[]; truncated: boolean } {
  const blocks: DocumentBlock[] = [];
  let truncated = false;
  let text = "";
  let heading = false;
  let reading = false;
  let depth = 0; // tables inside tables are written into the outer cell
  let table: string[][] = [];
  const add = (block: DocumentBlock) => {
    if (blocks.length < PREVIEW_MAX_BLOCKS) blocks.push(block);
    else truncated = true;
  };
  walkXml(
    xml,
    (t) => {
      if (t.name === "tbl" && !t.selfClosing) {
        depth += t.close ? -1 : 1;
        if (!t.close && depth === 1) table = [];
        if (t.close && depth === 0) add({ type: "table", rows: table });
      } else if (t.name === "tr" && !t.close && depth === 1) table.push([]);
      else if (t.name === "tc" && !t.close && depth === 1) table[table.length - 1]?.push("");
      else if (t.name === "pStyle") heading = /^(heading|title)/i.test(t.attr("w:val") ?? "");
      else if (t.name === "t" && !t.selfClosing) reading = !t.close;
      else if (t.name === "tab" && t.selfClosing && !t.attr("w:val")) text += "\t";
      else if ((t.name === "br" || t.name === "cr") && !t.close) text += "\n";
      else if (t.name === "p" && (t.close || t.selfClosing)) {
        const cells = table[table.length - 1];
        if (depth > 0 && cells?.length) cells[cells.length - 1] += (cells[cells.length - 1] && text ? "\n" : "") + text;
        else if (depth === 0) add({ type: "paragraph", text, heading });
        text = "";
        heading = false;
      }
    },
    (s) => {
      if (reading) text += s;
    },
  );
  return { blocks, truncated };
}

// ------------------------------------------------------------------------------------------------------------ preview

export type Preview =
  | { kind: "sheets"; sheets: PreviewSheet[] }
  | { kind: "document"; blocks: DocumentBlock[]; truncated: boolean }
  | { kind: "archive"; files: Array<{ name: string; size: number }>; total: number };

/** What is inside a CSV, Excel, Word or ZIP file. Throws a sentence for the person when it cannot be shown. */
export async function readPreview(kind: "csv" | "xlsx" | "docx" | "zip", bytes: Uint8Array): Promise<Preview> {
  if (kind === "csv") return { kind: "sheets", sheets: [{ name: "", ...parseCsv(decodeText(bytes)) }] };
  const entries = zipEntries(bytes);
  if (!entries) throw new Error("This file could not be read for a preview.");
  if (kind === "zip") {
    const files = entries.filter((e) => !e.directory);
    return { kind: "archive", files: files.slice(0, PREVIEW_MAX_ENTRIES).map((e) => ({ name: e.name, size: e.size })), total: files.length };
  }
  if (kind === "xlsx") {
    const sheets = await readWorkbook(bytes, entries);
    if (!sheets.length) throw new Error("This file could not be read for a preview.");
    return { kind: "sheets", sheets };
  }
  const body = entries.find((e) => e.name === "word/document.xml");
  if (!body) throw new Error("This file could not be read for a preview.");
  return { kind: "document", ...readDocument(await zipText(bytes, body)) };
}
