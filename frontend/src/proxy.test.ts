import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { guardApplies, LOGIN_PATH, SESSION_COOKIE } from "@/lib/route-guard";
import { config, proxy } from "./proxy";

const request = (path: string, cookie?: string) => new NextRequest(`https://flow.example.com${path}`, cookie ? { headers: { cookie } } : undefined);
const redirectedToLogin = (res: Response) => res.status === 307 && res.headers.get("location") === `https://flow.example.com${LOGIN_PATH}`;
const passedThrough = (res: Response) => res.headers.get("x-middleware-next") === "1" && !res.headers.has("location");

afterEach(() => vi.unstubAllEnvs());

describe("which setups use the sign-in check", () => {
  it("runs for the real system with the API on the website's own address", () => {
    expect(guardApplies("live", undefined)).toBe(true);
    expect(guardApplies("live", "")).toBe(true);
    expect(guardApplies("live", "/api/v1")).toBe(true);
  });
  it("does not run for the demo, whose sign-in has no cookie", () => {
    expect(guardApplies("mock", undefined)).toBe(false);
    expect(guardApplies(undefined, "/api/v1")).toBe(false);
  });
  it("does not run when the API is on another address: its cookie never reaches the website, so everyone would be sent away", () => {
    expect(guardApplies("live", "http://localhost:4000/api/v1")).toBe(false);
    expect(guardApplies("live", "https://api.example.com/api/v1")).toBe(false);
  });
});

describe("a visitor with no sign-in cookie (the real system)", () => {
  it("is sent to the sign-in page from every signed-in screen, without seeing the page", () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    for (const path of ["/", "/settings", "/settings/anything", "/tasks/abc", "/finance/ledger/new", "/people/ACV-0003", "/payroll/payslips"]) {
      expect(redirectedToLogin(proxy(request(path))), path).toBe(true);
    }
  });
  it("is also sent away when the cookie is empty of the right name (another cookie does not count)", () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    expect(redirectedToLogin(proxy(request("/settings", "theme=dark; other=1")))).toBe(true);
  });
  it("gets the page when the session cookie is there (the API still judges it)", () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    expect(passedThrough(proxy(request("/settings", `${SESSION_COOKIE}=abc123`)))).toBe(true);
    expect(passedThrough(proxy(request("/", `theme=dark; ${SESSION_COOKIE}=abc123`)))).toBe(true);
  });
  it("gets everything in the demo and with the API on another address", () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "mock");
    expect(passedThrough(proxy(request("/settings")))).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "live");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:4000/api/v1");
    expect(passedThrough(proxy(request("/settings")))).toBe(true);
  });
});

describe("the list of guarded screens", () => {
  const folders = readdirSync(fileURLToPath(new URL("./app/(app)", import.meta.url)), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  const matcher = config.matcher as string[];

  it("names every folder of the signed-in screens and the Home page, so a new screen cannot be forgotten", () => {
    expect(folders.length).toBeGreaterThan(15);
    for (const folder of folders) expect(matcher, `/${folder} is not guarded`).toContain(`/${folder}/:path*`);
    expect(matcher).toContain("/");
  });
  it("names nothing else: no sign-in page, no static file, no address that is not a screen", () => {
    const expected = ["/", ...folders.map((f) => `/${f}/:path*`)].sort();
    expect([...matcher].sort()).toEqual(expected);
    for (const open of ["/login", "/forgot-password", "/reset-password", "/first-login", "/_next", "/brand", "/api"]) {
      expect(matcher.some((m) => m === open || m.startsWith(`${open}/`)), open).toBe(false);
    }
  });
});
