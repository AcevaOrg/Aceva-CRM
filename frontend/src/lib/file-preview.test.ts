import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseCsv, PREVIEW_MAX_ROWS, previewKind, readPreview, safeViewType, zipEntries } from "./file-preview";

/** A zip with these files, compressed the way Excel and Word do it. */
function zipOf(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name);
    const raw = Buffer.from(content);
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    at += 30 + n.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

describe("which preview a file gets", () => {
  it("goes by the type the server recorded, and by the name only without one", () => {
    expect(previewKind("a.pdf", "application/pdf")).toBe("pdf");
    expect(previewKind("a.png", "image/png")).toBe("image");
    expect(previewKind("a.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("xlsx");
    expect(previewKind("a.csv", "text/csv")).toBe("csv");
    expect(previewKind("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("docx");
    expect(previewKind("a.zip", "application/zip")).toBe("zip");
    expect(previewKind("a.xls", "application/vnd.ms-excel")).toBe("none");
    expect(previewKind("a.csv")).toBe("csv");
    expect(previewKind("a.svg", "image/svg+xml")).toBe("none");
    expect(previewKind("a.html", "text/html")).toBe("none");
    expect(previewKind("page.html", "image/png")).toBe("none");
  });

  it("only ever makes a viewing link for a picture or a PDF", () => {
    expect(safeViewType("pdf", "text/html")).toBe("application/pdf");
    expect(safeViewType("image", "image/jpeg")).toBe("image/jpeg");
    expect(safeViewType("image", "image/svg+xml")).toBe("image/png");
    expect(safeViewType("csv", "text/csv")).toBeNull();
    expect(safeViewType("docx", "")).toBeNull();
  });
});

describe("reading inside a file", () => {
  const workbook = zipOf({
    "xl/workbook.xml":
      '<?xml version="1.0"?><workbook><sheets><sheet name="Costs &amp; fees" sheetId="1" r:id="rId1"/><sheet name="Secret" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": '<sst><si><t>Item</t></si><si><r><t>Re</t></r><r><t xml:space="preserve">nt </t></r></si></sst>',
    "xl/styles.xml":
      '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="9"/><xf numFmtId="20"><alignment/></xf></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Paid on</t></is></c></row>' +
      '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"><v>46086</v></c><c r="D3" s="2"><v>85000</v></c><c r="E3" s="3"><v>0.17</v></c><c r="F3" s="4"><v>0.8333333333333334</v></c><c r="G3" t="b"><v>1</v></c><c r="H3"><f>A1</f><v>0.30000000000000004</v></c><c r="I3" s="1"/></row></sheetData></worksheet>',
    "xl/worksheets/sheet2.xml": "<worksheet><sheetData/></worksheet>",
  });

  it("shows an Excel sheet as it reads: text, dates, money, percent and a 12-hour time; hidden sheets are left out", async () => {
    const preview = await readPreview("xlsx", workbook);
    expect(preview).toEqual({
      kind: "sheets",
      sheets: [
        {
          name: "Costs & fees",
          truncated: false,
          rows: [["Item", "Paid on"], [], ["Rent ", "5 Mar 2026", "", "85,000.00", "17%", "8:00 PM", "TRUE", "0.3"]],
        },
      ],
    });
  });

  it("shows the words and tables of a Word file", async () => {
    const docx = zipOf({
      "word/document.xml":
        '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Offer</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t xml:space="preserve">Dear </w:t></w:r><w:r><w:t>Sara &lt;s&gt;</w:t></w:r><w:r><w:tab/><w:t>end</w:t></w:r></w:p>' +
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Salary</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Rs 90,000</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
        "</w:body></w:document>",
    });
    expect(await readPreview("docx", docx)).toEqual({
      kind: "document",
      truncated: false,
      blocks: [
        { type: "paragraph", text: "Offer", heading: true },
        { type: "paragraph", text: "Dear Sara <s>\tend", heading: false },
        { type: "table", rows: [["Salary", "Rs 90,000"]] },
      ],
    });
  });

  it("lists what a ZIP holds, without folders", async () => {
    const zip = zipOf({ "report.txt": "hello", "photos/": "", "photos/a.png": "xx" });
    expect(await readPreview("zip", zip)).toEqual({ kind: "archive", total: 2, files: [{ name: "report.txt", size: 5 }, { name: "photos/a.png", size: 2 }] });
  });

  it("says when a file cannot be read", async () => {
    expect(zipEntries(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toBeNull();
    await expect(readPreview("xlsx", zipOf({ "a.txt": "x" }))).rejects.toThrow("could not be read");
    await expect(readPreview("docx", new Uint8Array(10))).rejects.toThrow("could not be read");
  });

  it("reads CSV: quotes, semicolons, a byte mark and the older Windows letters", async () => {
    expect(parseCsv('﻿Name,Note\r\n"Ali, A.","said ""yes""\nthen"\r\n').rows).toEqual([["Name", "Note"], ["Ali, A.", 'said "yes"\nthen']]);
    expect(parseCsv("a;b;c\n1;2,5;3").rows).toEqual([["a", "b", "c"], ["1", "2,5", "3"]]);
    const preview = await readPreview("csv", new Uint8Array([0x43, 0x61, 0x66, 0xe9]));
    expect(preview).toMatchObject({ sheets: [{ rows: [["Café"]] }] });
  });

  it("stops at the row limit and says so", () => {
    const long = parseCsv("x\n".repeat(PREVIEW_MAX_ROWS + 5));
    expect(long.rows).toHaveLength(PREVIEW_MAX_ROWS);
    expect(long.truncated).toBe(true);
    expect(parseCsv("x\n".repeat(PREVIEW_MAX_ROWS)).truncated).toBe(false);
  });
});
