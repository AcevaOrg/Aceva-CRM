import { afterEach, describe, expect, it, vi } from "vitest";

// Some parts keep their data in the browser only (no server side yet): Statements, the finance spreadsheet, Insights and
// the audit log among the pages. They must never show that sample data once people sign in for real (M2 live): their
// menu items are hidden, and the switch the Home cards, settings sections and backups read is off.
const DEMO_ONLY = ["/finance/statements", "/finance/sheet", "/finance/insights", "/audit"];

async function menuWith(env: Record<string, string>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const nav = await import("./nav");
  const http = await import("./api/http");
  return { shown: nav.allNavItems().filter(nav.navItemOn).map((i) => i.href), demoParts: http.DEMO_ONLY_PARTS };
}

afterEach(() => vi.unstubAllEnvs());

describe("demo-only parts", () => {
  it.each([
    ["the live website", { NEXT_PUBLIC_API_MODE: "live" }],
    ["a developer PC with the real sign-in", { NEXT_PUBLIC_API_MODE: "mock", NEXT_PUBLIC_LIVE_MODULES: "m1,m2,m9" }],
  ])("are hidden on %s", async (_, env) => {
    const { shown, demoParts } = await menuWith(env);
    expect(demoParts).toBe(false);
    for (const href of DEMO_ONLY) expect(shown).not.toContain(href);
    expect(shown).toContain("/finance/ledger");
    expect(shown).toContain("/settings");
  });

  it("stay in the full demo", async () => {
    const { shown, demoParts } = await menuWith({ NEXT_PUBLIC_API_MODE: "mock", NEXT_PUBLIC_LIVE_MODULES: "" });
    expect(demoParts).toBe(true);
    for (const href of DEMO_ONLY) expect(shown).toContain(href);
  });
});
