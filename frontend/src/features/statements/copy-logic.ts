/**
 * The arithmetic of an edited copy (a statement changed by hand). Pure: only type imports, so it is tested on its own.
 *
 * Amounts stay decimal strings with two decimals and are added in paisa (whole numbers), never as floating point.
 * With "add up totals automatically" on, the total lines of each statement are worked out from the lines above them, by the same
 * rules the server uses to build the statement (backend/src/statements/rules). The line keys say which total is which.
 */
import type { StatementLine, StatementSection, StatementType } from "./types";

/** "1,250.5", "(300)" or "-300" become "1250.50" or "-300.00". Null when the text is not an amount. */
export function parseAmount(text: string): string | null {
  let v = text.replace(/[,\s]/g, "");
  let negative = false;
  if (/^\(.*\)$/.test(v)) {
    negative = true;
    v = v.slice(1, -1);
  }
  if (v.startsWith("-")) {
    negative = !negative;
    v = v.slice(1);
  }
  const match = /^(\d{0,15})(?:\.(\d{0,2}))?$/.exec(v);
  if (!match || (!match[1] && !match[2])) return null;
  const whole = (match[1] || "0").replace(/^0+(?=\d)/, "");
  const cents = (match[2] ?? "").padEnd(2, "0");
  const zero = /^0+$/.test(whole) && cents === "00";
  return `${negative && !zero ? "-" : ""}${whole}.${cents}`;
}

const toPaisa = (amount: string | undefined): bigint => {
  const parsed = amount ? parseAmount(amount) : null;
  return parsed === null ? BigInt(0) : BigInt(parsed.replace(".", ""));
};

const fromPaisa = (value: bigint): string => {
  const negative = value < BigInt(0);
  const digits = (negative ? -value : value).toString().padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
};

/** An ordinary line: it has an amount and is not a total. */
const isPlain = (l: StatementLine) => l.amount !== "" && !l.isTotal && !l.isSubtotal;

/** The total lines each statement works out itself. ("Equity at the start" is typed: nothing in the statement adds up to it.) */
const COMPUTED: Partial<Record<StatementType, readonly string[]>> = {
  "balance-sheet": ["total:assets", "total:liabilities", "total:equity", "total:le"],
  income: ["sub:revenue", "sub:opex", "total:operating", "total:net"],
  "cash-flow": ["sub:operating", "sub:investing", "sub:financing", "cf:change", "cf:close"],
  equity: ["eq:tci", "eq:close"],
  comprehensive: ["ci:profit", "ci:total"],
};

/** The heading this "Total <name>" line closes, when the chart has heading accounts (`sub:<id>` closes `hdr:<id>`). */
function headingOf(lines: readonly StatementLine[], line: StatementLine): number {
  if (!line.key.startsWith("sub:")) return -1;
  const heading = `hdr:${line.key.slice(4)}`;
  return lines.findIndex((l) => l.key === heading);
}

export function isComputed(type: StatementType, lines: readonly StatementLine[], line: StatementLine): boolean {
  return (COMPUTED[type] ?? []).includes(line.key) || headingOf(lines, line) >= 0;
}

type Column = "amount" | "compareAmount";

/** The sum of the ordinary lines from position `from` up to (not including) position `to`. */
function sum(lines: readonly StatementLine[], column: Column, from = 0, to = lines.length): bigint {
  let total = BigInt(0);
  for (let i = from; i < to; i++) if (isPlain(lines[i])) total += toPaisa(lines[i][column]);
  return total;
}

function columnTotals(type: StatementType, sections: readonly StatementSection[], column: Column): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  const sectionWith = (key: string) => sections.find((s) => s.lines.some((l) => l.key === key))?.lines;
  const whole = (key: string) => sum(sectionWith(key) ?? [], column);
  const at = (lines: readonly StatementLine[], key: string) => lines.findIndex((l) => l.key === key);
  const value = (key: string) => {
    const line = sectionWith(key)?.find((l) => l.key === key);
    return totals.get(key) ?? toPaisa(line?.[column]);
  };

  for (const { lines } of sections) {
    lines.forEach((line, i) => {
      const heading = headingOf(lines, line);
      if (heading >= 0) totals.set(line.key, sum(lines, column, heading + 1, i));
    });
  }

  if (type === "balance-sheet") {
    totals.set("total:assets", whole("total:assets"));
    totals.set("total:liabilities", whole("total:liabilities"));
    totals.set("total:equity", whole("total:equity"));
    totals.set("total:le", whole("total:liabilities") + whole("total:equity"));
  } else if (type === "income") {
    totals.set("sub:revenue", whole("sub:revenue"));
    totals.set("sub:opex", whole("sub:opex"));
    totals.set("total:operating", value("sub:revenue") + value("sub:opex"));
    totals.set("total:net", value("total:operating") + whole("total:net"));
  } else if (type === "cash-flow") {
    for (const key of ["sub:operating", "sub:investing", "sub:financing"]) totals.set(key, whole(key));
    const position = sectionWith("cf:close") ?? [];
    const change = at(position, "cf:change");
    totals.set("cf:change", value("sub:operating") + value("sub:investing") + value("sub:financing") + sum(position, column, 0, Math.max(change, 0)));
    totals.set("cf:close", value("cf:change") + sum(position, column, change + 1));
  } else if (type === "equity") {
    const lines = sectionWith("eq:close") ?? [];
    const open = at(lines, "eq:open");
    const tci = at(lines, "eq:tci");
    totals.set("eq:tci", sum(lines, column, open + 1, Math.max(tci, 0)));
    totals.set("eq:close", value("eq:open") + value("eq:tci") + sum(lines, column, tci + 1));
  } else if (type === "comprehensive") {
    const profit = sectionWith("ci:profit") ?? [];
    totals.set("ci:profit", sum(profit, column, 0, Math.max(at(profit, "ci:profit"), 0)));
    const other = sectionWith("ci:total");
    totals.set("ci:total", value("ci:profit") + (other && other !== profit ? sum(other, column) : BigInt(0)));
  }
  return totals;
}

/** The sections with every total line worked out again (both columns). */
export function withTotals(type: StatementType, sections: readonly StatementSection[]): StatementSection[] {
  const amounts = columnTotals(type, sections, "amount");
  const compares = columnTotals(type, sections, "compareAmount");
  return sections.map((section) => ({
    ...section,
    lines: section.lines.map((line) => {
      if (!isComputed(type, section.lines, line)) return line;
      const amount = amounts.get(line.key);
      const compare = compares.get(line.key);
      return {
        ...line,
        ...(amount === undefined ? {} : { amount: fromPaisa(amount) }),
        ...(line.compareAmount === undefined || compare === undefined ? {} : { compareAmount: fromPaisa(compare) }),
      };
    }),
  }));
}

/** The line a new line goes above: the section's first total, so the new line is counted in it. */
const ADD_ABOVE: Partial<Record<StatementType, readonly string[]>> = {
  "balance-sheet": ["total:assets", "total:liabilities", "total:equity"],
  income: ["sub:revenue", "sub:opex", "total:net"],
  "cash-flow": ["sub:operating", "sub:investing", "sub:financing", "cf:change"],
  equity: ["eq:close"],
  comprehensive: ["ci:profit", "ci:total"],
};

export function addLine(type: StatementType, sections: readonly StatementSection[], index: number, key: string, compare: boolean): StatementSection[] {
  const anchors = ADD_ABOVE[type] ?? [];
  const line: StatementLine = { key, label: "New line", depth: 1, amount: "0.00", ...(compare ? { compareAmount: "0.00" } : {}) };
  return sections.map((section, i) => {
    if (i !== index) return section;
    const found = section.lines.findIndex((l) => anchors.includes(l.key));
    const at = found < 0 ? section.lines.length : found;
    return { ...section, lines: [...section.lines.slice(0, at), line, ...section.lines.slice(at)] };
  });
}

export function removeLine(sections: readonly StatementSection[], index: number, key: string): StatementSection[] {
  return sections.map((section, i) => (i === index ? { ...section, lines: section.lines.filter((l) => l.key !== key) } : section));
}

/** The first thing that stops a copy from being saved, in words; null when it can be saved. */
export function copyProblem(title: string, sections: readonly StatementSection[]): string | null {
  if (!title.trim()) return "Give the copy a name.";
  for (const section of sections) {
    if (!section.title.trim()) return "Every section needs a name.";
    for (const line of section.lines) {
      if (!line.label.trim()) return `Every line needs a name (see "${section.title}").`;
      if (line.amount !== "" && parseAmount(line.amount) === null) return `"${line.label}": write the amount as a number, for example 1250.00.`;
      if (line.compareAmount && parseAmount(line.compareAmount) === null) return `"${line.label}": the earlier period's amount is not a number.`;
    }
  }
  return null;
}

/** The sections as they are saved: trimmed names, two-decimal amounts, no link to a ledger account. */
export function cleanSections(sections: readonly StatementSection[]): StatementSection[] {
  return sections.map((section) => ({
    title: section.title.trim(),
    lines: section.lines.map((l) => ({
      key: l.key,
      ...(l.code === undefined ? {} : { code: l.code }),
      label: l.label.trim(),
      depth: l.depth,
      amount: l.amount === "" ? "" : (parseAmount(l.amount) ?? "0.00"),
      ...(l.compareAmount === undefined ? {} : { compareAmount: l.compareAmount === "" ? "" : (parseAmount(l.compareAmount) ?? "0.00") }),
      ...(l.isTotal ? { isTotal: true } : {}),
      ...(l.isSubtotal ? { isSubtotal: true } : {}),
      ...(l.note === undefined ? {} : { note: l.note }),
    })),
  }));
}

/** For a balance sheet: assets minus (liabilities plus equity) when the two do not match, else null. */
export function balanceGap(sections: readonly StatementSection[]): string | null {
  const amountOf = (key: string) => sections.flatMap((s) => s.lines).find((l) => l.key === key)?.amount;
  const assets = amountOf("total:assets");
  const rest = amountOf("total:le");
  if (assets === undefined || rest === undefined) return null;
  const gap = toPaisa(assets) - toPaisa(rest);
  return gap === BigInt(0) ? null : fromPaisa(gap);
}

/** A person may remove any line except a section's own totals. */
export const canRemove = (type: StatementType, line: StatementLine) => !line.isTotal && !(COMPUTED[type] ?? []).includes(line.key);
