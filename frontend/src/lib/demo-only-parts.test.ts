import { afterEach, describe, expect, it, vi } from "vitest";

// Statements, the finance spreadsheet, Insights and the audit log have a server side with its own switch. With the real
// sign-in they show only once that switch is on, so sample data never stands next to real data. Financial statements and
// Insights also have the hand-prepared statements of Module 9 behind them, so they show with m9 as well.
const PAGES = ["/finance/statements", "/finance/sheet", "/finance/insights", "/audit"];
const WITH_M9 = ["/finance/statements", "/finance/insights"];

async function menuWith(env: Record<string, string>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const nav = await import("./nav");
  const http = await import("./api/http");
  return { shown: nav.allNavItems().filter(nav.navItemOn).map((i) => i.href), demoParts: http.DEMO_ONLY_PARTS };
}

const withModules = (modules: string) => menuWith({ NEXT_PUBLIC_API_MODE: "mock", NEXT_PUBLIC_LIVE_MODULES: modules });

afterEach(() => vi.unstubAllEnvs());

describe("pages with their own server part", () => {
  it("are all shown on the live website, where every module is connected", async () => {
    const { shown, demoParts } = await menuWith({ NEXT_PUBLIC_API_MODE: "live" });
    expect(demoParts).toBe(false);
    for (const href of PAGES) expect(shown).toContain(href);
  });

  it("are hidden with the real sign-in while their modules are off", async () => {
    const { shown, demoParts } = await withModules("m1,m2");
    expect(demoParts).toBe(false);
    for (const href of PAGES) expect(shown).not.toContain(href);
    expect(shown).toContain("/finance/ledger");
    expect(shown).toContain("/settings");
  });

  it.each([
    ["m9", WITH_M9],
    ["m10", ["/finance/statements"]],
    ["m11", ["/finance/sheet", "/finance/insights"]],
    ["m12a", ["/audit"]],
    ["m12", ["/audit"]],
  ])("appear when %s is switched on", async (part, expected) => {
    const { shown } = await withModules(`m1,m2,${part}`);
    expect(shown.filter((href) => PAGES.includes(href)).sort()).toEqual([...expected].sort());
  });

  it("stay in the full demo", async () => {
    const { shown, demoParts } = await withModules("");
    expect(demoParts).toBe(true);
    for (const href of PAGES) expect(shown).toContain(href);
  });
});
