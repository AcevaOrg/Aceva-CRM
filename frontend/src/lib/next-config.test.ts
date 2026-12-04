import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import { describe, expect, it } from "vitest";
import nextConfig, { checkApiMode, securityHeaders } from "../../next.config";

describe("checkApiMode", () => {
  it("lets a live build through", () => {
    expect(() => checkApiMode({ NEXT_PUBLIC_API_MODE: "live" }, PHASE_PRODUCTION_BUILD)).not.toThrow();
  });

  it("refuses a production build that is not live, even with every module listed", () => {
    for (const env of [{}, { NEXT_PUBLIC_API_MODE: "" }, { NEXT_PUBLIC_API_MODE: "mock" }, { NEXT_PUBLIC_LIVE_MODULES: "m1,m2,m3" }, { ALLOW_DEMO_BUILD: "1" }]) {
      expect(() => checkApiMode(env, PHASE_PRODUCTION_BUILD)).toThrow(/open demo/);
    }
  });

  it("builds a demo only when asked to on purpose", () => {
    expect(() => checkApiMode({ NEXT_PUBLIC_API_MODE: "mock", ALLOW_DEMO_BUILD: "true" }, PHASE_PRODUCTION_BUILD)).not.toThrow();
  });

  it("rejects a mistyped mode everywhere, also for a demo build", () => {
    for (const mode of ["Live", "LIVE", "live ", "production"]) {
      expect(() => checkApiMode({ NEXT_PUBLIC_API_MODE: mode, ALLOW_DEMO_BUILD: "true" }, PHASE_PRODUCTION_BUILD)).toThrow(/exactly/);
      expect(() => checkApiMode({ NEXT_PUBLIC_API_MODE: mode }, PHASE_DEVELOPMENT_SERVER)).toThrow(/exactly/);
    }
  });

  it("leaves next dev and next start alone", () => {
    expect(() => checkApiMode({}, PHASE_DEVELOPMENT_SERVER)).not.toThrow();
    expect(() => checkApiMode({}, PHASE_PRODUCTION_SERVER)).not.toThrow();
  });
});

describe("securityHeaders", () => {
  const value = (headers: Array<{ key: string; value: string }>, key: string) => headers.find((h) => h.key === key)?.value;
  const directive = (csp: string | undefined, name: string) => csp?.split("; ").find((d) => d.startsWith(`${name} `));

  it("forbids framing and sniffing and never passes the address on", () => {
    for (const development of [true, false]) {
      const headers = securityHeaders("/api/v1", development);
      expect(value(headers, "X-Frame-Options")).toBe("DENY");
      expect(value(headers, "X-Content-Type-Options")).toBe("nosniff");
      expect(value(headers, "Referrer-Policy")).toBe("no-referrer");
      expect(value(headers, "Permissions-Policy")).toContain("camera=()");
    }
  });

  it("adds no other origin for an API path on the website itself", () => {
    for (const apiUrl of [undefined, "", "/api/v1"]) {
      const csp = value(securityHeaders(apiUrl, false), "Content-Security-Policy");
      expect(directive(csp, "connect-src")).toBe("connect-src 'self'");
      expect(directive(csp, "img-src")).toBe("img-src 'self' data: blob:");
      expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-eval");
    }
  });

  it("allows an API on another origin, with its WebSocket", () => {
    const csp = value(securityHeaders("https://api.example.com/api/v1", false), "Content-Security-Policy");
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https://api.example.com wss://api.example.com");
    expect(directive(csp, "img-src")).toBe("img-src 'self' data: blob: https://api.example.com");
    const local = value(securityHeaders("http://localhost:4100/api/v1", false), "Content-Security-Policy");
    expect(directive(local, "connect-src")).toBe("connect-src 'self' http://localhost:4100 ws://localhost:4100");
  });

  it("sends HSTS and the content policy in production only", () => {
    expect(value(securityHeaders("/api/v1", false), "Strict-Transport-Security")).toBe("max-age=31536000");
    expect(value(securityHeaders("/api/v1", true), "Strict-Transport-Security")).toBeUndefined();
    expect(value(securityHeaders("/api/v1", true), "Content-Security-Policy")).toBeUndefined();
  });
});

describe("the framework is not announced", () => {
  it("sends no X-Powered-By header, in development and in production", () => {
    for (const phase of [PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER]) {
      expect(nextConfig(phase).poweredByHeader, `phase ${phase}`).toBe(false);
    }
  });
});
