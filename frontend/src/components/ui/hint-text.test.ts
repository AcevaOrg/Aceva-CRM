import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Every field a person types into shows hint text (an example, in grey, while the field is empty). This test reads every
 * screen's source and fails with file:line for a text field that has none, so a new field cannot be added without one.
 */

/** The browser draws its own picker for these (it ignores a placeholder), or the field is not text. */
const NO_TEXT_TYPES = new Set(["date", "month", "week", "time", "datetime-local", "checkbox", "radio", "file", "hidden", "range", "color", "submit", "button", "image"]);

/**
 * Fields built from boxes or steppers that are never empty: OtpInput is a row of digit boxes; NumberInput (settings) and
 * NumInput (targets) show 0 when cleared, so a typed example could never appear in them. They keep a "0" hint in the box.
 */
const NEVER_EMPTY = new Set(["OtpInput", "NumberInput", "NumInput"]);

/** The definitions of the base fields themselves (they pass on the placeholder their caller gives). */
const DEFINITIONS = new Set(["components/ui/input.tsx", "components/shared/otp-input.tsx"]);

export interface FieldWithoutHint {
  line: number;
  tag: string;
}

export function fieldsWithoutHint(source: string, fileName = "file.tsx"): FieldWithoutHint[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: FieldWithoutHint[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(sf);
      const isField = tag === "Input" || tag === "Textarea" || tag === "input" || tag === "textarea" || /Input$/.test(tag);
      if (isField && !NEVER_EMPTY.has(tag)) {
        const attrs = new Map<string, string>();
        for (const a of node.attributes.properties) if (ts.isJsxAttribute(a)) attrs.set(a.name.getText(sf), a.initializer ? a.initializer.getText(sf) : "true");
        const typeAttr = attrs.get("type")?.replace(/^["{]|["}]$/g, "") ?? "text";
        const noText = (tag === "Input" || tag === "input") && NO_TEXT_TYPES.has(typeAttr);
        if (!noText && !attrs.has("placeholder") && !attrs.has("data-no-hint")) found.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, tag });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** The fixed text of every placeholder="…" in a file. */
export function staticPlaceholders(source: string, fileName = "file.tsx"): Array<{ line: number; text: string }> {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: Array<{ line: number; text: string }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "placeholder" && node.initializer && ts.isStringLiteral(node.initializer)) {
      out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.initializer.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const srcRoot = fileURLToPath(new URL("../../", import.meta.url));

function screens(dir = srcRoot, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) screens(p, out);
    else if (e.name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

describe("the checker itself", () => {
  it("finds a text box, a text area and a plain input without hint text", () => {
    const src = `export const A = () => (<><Input id="a" /><Textarea rows={2} /><input value="x" /></>);`;
    expect(fieldsWithoutHint(src).map((f) => f.tag)).toEqual(["Input", "Textarea", "input"]);
  });

  it("accepts a field with hint text, even one that comes from a variable or a spread-in prop", () => {
    const src = `export const A = () => (<><Input placeholder="For example: 5" /><Input placeholder={hint} {...rest} /><textarea placeholder={"x"} /></>);`;
    expect(fieldsWithoutHint(src)).toEqual([]);
  });

  it("ignores pickers and switches the browser draws itself", () => {
    const src = `export const A = () => (<><Input type="date" /><Input type="month" /><Input type="checkbox" /><Input type="file" /><input type="hidden" /><Input type="time" /></>);`;
    expect(fieldsWithoutHint(src)).toEqual([]);
  });

  it("still wants hint text on email, number, password and phone boxes", () => {
    const src = `export const A = () => (<><Input type="email" /><Input type="number" /><Input type="password" /><Input type="tel" /></>);`;
    expect(fieldsWithoutHint(src)).toHaveLength(4);
  });

  it("accepts the explicit opt-out, and the never-empty boxes", () => {
    const src = `export const A = () => (<><Input data-no-hint disabled /><OtpInput /><NumberInput value={1} /></>);`;
    expect(fieldsWithoutHint(src)).toEqual([]);
  });

  it("reports the line of the field", () => {
    expect(fieldsWithoutHint(`export const A = () => (\n<div>\n  <Input id="x" />\n</div>);`)).toEqual([{ line: 3, tag: "Input" }]);
  });
});

describe("every screen's text fields show hint text", () => {
  it("has no text field without hint text", () => {
    const missing: string[] = [];
    for (const file of screens()) {
      const rel = path.relative(srcRoot, file).replace(/\\/g, "/");
      if (DEFINITIONS.has(rel)) continue;
      for (const f of fieldsWithoutHint(fs.readFileSync(file, "utf8"), file)) missing.push(`${rel}:${f.line} <${f.tag}>`);
    }
    expect(missing, "These fields need a placeholder (an example, like placeholder=\"For example: …\"):\n" + missing.join("\n")).toEqual([]);
  });

  it("never writes a time of day as 24-hour clock in a hint (8 PM, not 20:00)", () => {
    const bad: string[] = [];
    for (const file of screens()) {
      for (const p of staticPlaceholders(fs.readFileSync(file, "utf8"), file)) {
        if (/\b(?:[01]?\d|2[0-3]):[0-5]\d\b(?!\s?[AaPp]\.?[Mm])/.test(p.text)) bad.push(`${path.relative(srcRoot, file).replace(/\\/g, "/")}:${p.line} "${p.text}"`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("has no empty hint text", () => {
    const empty: string[] = [];
    for (const file of screens()) {
      for (const p of staticPlaceholders(fs.readFileSync(file, "utf8"), file)) if (!p.text.trim()) empty.push(`${path.relative(srcRoot, file).replace(/\\/g, "/")}:${p.line}`);
    }
    expect(empty).toEqual([]);
  });
});
