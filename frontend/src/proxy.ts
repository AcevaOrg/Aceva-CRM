import { NextResponse, type NextRequest } from "next/server";
import { guardApplies, LOGIN_PATH, SESSION_COOKIE } from "@/lib/route-guard";

/**
 * Signed-in screens are not handed to a visitor who has no sign-in cookie: they get a redirect to /login instead (see
 * lib/route-guard.ts for what this does and does not promise). The sign-in pages, the static files and the 404 page for an address
 * that is no screen at all are left alone: the matcher below names only the signed-in screens.
 */
export function proxy(request: NextRequest) {
  // NEXT_PUBLIC_ values are fixed into the build, so they are read as plain property names (never process.env[name]).
  if (!guardApplies(process.env.NEXT_PUBLIC_API_MODE, process.env.NEXT_PUBLIC_API_URL)) return NextResponse.next();
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();
  // Next.js wants an absolute address here. It is the address the visitor used (the server's reverse proxy passes the host name on),
  // with only the path changed, so no part of it comes from anywhere but the request itself.
  const login = request.nextUrl.clone();
  login.pathname = LOGIN_PATH;
  login.search = "";
  return NextResponse.redirect(login, 307);
}

/**
 * One entry per folder of src/app/(app), as a plain list because Next.js reads the matcher while building. A test
 * (proxy.test.ts) compares this list with the folders, so a new signed-in screen cannot be forgotten.
 */
export const config = {
  matcher: [
    "/",
    "/account/:path*",
    "/activity/:path*",
    "/announcements/:path*",
    "/approvals/:path*",
    "/attendance/:path*",
    "/audit/:path*",
    "/billing/:path*",
    "/finance/:path*",
    "/integrations/:path*",
    "/leave/:path*",
    "/meetings/:path*",
    "/messages/:path*",
    "/notifications/:path*",
    "/org/:path*",
    "/payroll/:path*",
    "/people/:path*",
    "/performance/:path*",
    "/sales/:path*",
    "/settings/:path*",
    "/tasks/:path*",
  ],
};
