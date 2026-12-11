import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The working day changes at 2:00 AM Pakistan time, not at midnight (docs/PLAN.md, slice 10). Screens must ask
// lib/dates.ts for "today" (companyToday, companyTodayDate, companyDayIso and friends). This test fails when new code
// works out today from the browser's midnight instead.
//
// It catches the common forms only (isoDay(new Date()), new Date().toISOString().slice(0, 10), date-fns isToday and
// friends); format(new Date(), "yyyy-MM-dd") or setHours(0, 0, 0, 0) still need a reviewer's eye.
//
// Allowed: the sample-data (mock) parts below, which only run in the offline demo and already counted this way.
// Each entry gives the file and how many times the old pattern may appear there, so a new use still fails.

const SRC = join(__dirname, "..");

const OLD_TODAY: { name: string; pattern: RegExp }[] = [
  { name: "isoDay(new Date())", pattern: /isoDay\(\s*new Date\(\)\s*\)/g },
  { name: "new Date().toISOString().slice(0, 10)", pattern: /new Date\(\)\.toISOString\(\)\.slice\(\s*0\s*,\s*10\s*\)/g },
  {
    name: "date-fns isToday / isYesterday / isSameDay",
    pattern: /import\s*\{[^}]*\b(?:isToday|isYesterday|isSameDay)\b[^}]*\}\s*from\s*["']date-fns["']/g,
  },
];

const MOCK_ONLY: Record<string, number> = {
  "features/activity/api.ts": 1,
  "features/attendance/api.ts": 5,
  "features/attendance/check-in-state.ts": 1,
  "features/sales/api.ts": 2,
  "lib/auth/session.ts": 2,
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "mocks" || entry.name === "node_modules" ? [] : sourceFiles(path);
    if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) return [];
    return [path];
  });
}

function oldTodayUses() {
  const found: Record<string, { count: number; patterns: string[] }> = {};
  for (const file of sourceFiles(SRC)) {
    const name = relative(SRC, file).replace(/\\/g, "/");
    if (name === "lib/dates.ts") continue;
    const text = readFileSync(file, "utf8");
    for (const { name: patternName, pattern } of OLD_TODAY) {
      const hits = text.match(pattern)?.length ?? 0;
      if (!hits) continue;
      found[name] ??= { count: 0, patterns: [] };
      found[name].count += hits;
      found[name].patterns.push(patternName);
    }
  }
  return found;
}

describe("company day guard", () => {
  const found = oldTodayUses();

  it("finds the source files", () => {
    expect(sourceFiles(SRC).length).toBeGreaterThan(100);
  });

  it("no screen works out today from midnight", () => {
    const outside = Object.entries(found)
      .filter(([file]) => !(file in MOCK_ONLY))
      .map(([file, { patterns }]) => `${file}: ${patterns.join(", ")}`);
    expect(outside, "use companyToday() / companyTodayDate() / companyDayIso() from lib/dates.ts").toEqual([]);
  });

  it.each(Object.entries(MOCK_ONLY))("%s keeps only its %i sample-data use(s)", (file, allowed) => {
    expect(found[file]?.count ?? 0).toBeLessThanOrEqual(allowed);
  });

  it("catches the old pattern", () => {
    const sample = 'import { isToday } from "date-fns";\nconst t = isoDay(new Date());\nnew Date().toISOString().slice(0, 10);';
    for (const { pattern } of OLD_TODAY) expect(sample.match(pattern)?.length).toBe(1);
  });
});
