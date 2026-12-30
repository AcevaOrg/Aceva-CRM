import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Screens never show references to the build documents ("plan §6", "spec §14", "decision D13"). This test reads the text a
 * screen can show (string literals, template text and JSX text; comments are not text) in every source file and fails with
 * file:line for one that does.
 */

const BUILD_NOTE = /\b(plan|spec)\s*§|\bdecision\s+D\d+|\(D\d+\)/i;

export interface BuildNote {
  line: number;
  text: string;
}

export function buildNotesIn(source: string, fileName = "file.tsx"): BuildNote[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: BuildNote[] = [];
  const check = (node: ts.Node, text: string) => {
    if (BUILD_NOTE.test(text)) found.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: text.trim().slice(0, 80) });
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) check(node, node.text);
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) check(node, node.text);
    else if (ts.isJsxText(node)) check(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [full] : [];
  });
}

describe("no build-document references on screen", () => {
  it("finds them in text, never in comments", () => {
    const source = [
      "// plan §6: comments are fine",
      "/* decision D13 */",
      'const a = "Saved (decision D13).";',
      "const b = <p>See plan §14 for details</p>;",
      "const c = `spec § ${1}`;",
      'const d = "No sales tax is added to invoices.";',
    ].join("\n");
    expect(buildNotesIn(source).map((n) => n.line)).toEqual([3, 4, 5]);
  });

  it("no screen, mock or helper shows one", () => {
    const offenders = sourceFiles(SRC).flatMap((file) =>
      buildNotesIn(fs.readFileSync(file, "utf8"), file).map((n) => `${path.relative(SRC, file).replace(/\\/g, "/")}:${n.line}  ${n.text}`),
    );
    expect(offenders).toEqual([]);
  });
});
