import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";

/**
 * Refuses a mistyped NEXT_PUBLIC_API_MODE, and a production build that is not the real system. Without
 * NEXT_PUBLIC_API_MODE=live the website is the open demo (one-click persona login, any password, "View as"), and
 * NEXT_PUBLIC_ values are fixed into it when it is built. ALLOW_DEMO_BUILD=true builds a demo on purpose.
 * `next dev` and the tests need none of this.
 */
export function checkApiMode(env: Record<string, string | undefined>, phase: string): void {
  const mode = env.NEXT_PUBLIC_API_MODE;
  if (mode && mode !== "live" && mode !== "mock") {
    throw new Error(`NEXT_PUBLIC_API_MODE is "${mode}". It must be exactly "live" or "mock" (lower case, no spaces).`);
  }
  if (phase !== PHASE_PRODUCTION_BUILD || mode === "live" || env.ALLOW_DEMO_BUILD === "true") return;
  throw new Error(
    'Build refused: NEXT_PUBLIC_API_MODE is not "live", so this website would be the open demo (one-click persona login, any password). ' +
      "For the real system set NEXT_PUBLIC_API_MODE=live (for example in frontend/.env.production) and build again. " +
      "To build a demo on purpose, set ALLOW_DEMO_BUILD=true.",
  );
}

/** The API's origin when NEXT_PUBLIC_API_URL names another one; nothing when it is a path on the website itself. */
function apiOriginOf(apiUrl: string | undefined): string | null {
  const own = "https://own-origin.invalid";
  try {
    const url = new URL(apiUrl || "/", own);
    return url.origin !== own && /^https?:$/.test(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * What the browser may load. Scripts and styles need 'unsafe-inline': Next.js and the theme switch write inline scripts
 * into the pages (a nonce would make every page render on request), and AG Grid and ECharts add styles while running.
 * No eval. The API (if on another origin) is allowed for requests, images and its WebSocket (Socket.IO).
 */
function contentSecurityPolicy(apiUrl: string | undefined): string {
  const api = apiOriginOf(apiUrl);
  const socket = api?.replace(/^http/, "ws");
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    ["img-src 'self' data: blob:", api],
    "font-src 'self' data:",
    ["connect-src 'self'", api, socket],
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ]
    .map((directive) => (Array.isArray(directive) ? directive.filter(Boolean).join(" ") : directive))
    .join("; ");
}

export function securityHeaders(apiUrl: string | undefined, development: boolean): Array<{ key: string; value: string }> {
  return [
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // The password reset link carries its token in the address: the address is never passed on.
    { key: "Referrer-Policy", value: "no-referrer" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
    // Development needs eval and a hot-reload socket, so it gets neither of these two.
    ...(development
      ? []
      : [
          { key: "Content-Security-Policy", value: contentSecurityPolicy(apiUrl) },
          // Browsers act on it only over HTTPS. No includeSubDomains: other sites may share the domain.
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
        ]),
  ];
}

const baseConfig: NextConfig = {
  reactStrictMode: true,
  // Next.js adds "X-Powered-By: Next.js" to every page by default. It tells an attacker which framework to look up
  // known weaknesses for, and nothing needs it. (The API switches its own off in app.setup.ts.)
  poweredByHeader: false,
  devIndicators: false,
  // AG Grid and ECharts ship large ESM bundles; let Next optimise their imports.
  experimental: {
    optimizePackageImports: ["lucide-react", "date-fns", "echarts"],
    // The persistent Turbopack dev cache grew past 1 GB and filled drive C:. Off on this machine.
    turbopackFileSystemCacheForDev: false,
  },
};

export default function nextConfig(phase: string): NextConfig {
  checkApiMode(process.env, phase);
  const headers = securityHeaders(process.env.NEXT_PUBLIC_API_URL, phase === PHASE_DEVELOPMENT_SERVER);
  return { ...baseConfig, headers: async () => [{ source: "/:path*", headers }] };
}
