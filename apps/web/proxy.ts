import { NextResponse, type NextRequest } from "next/server";

import { SESSION_COOKIE, verifySessionToken } from "@/lib/session";

/**
 * /dashboard needs a PROVIDER token and /my-bookings a CLIENT one, on every request
 * (pages, RSC navigations and Server Action POSTs). Dashboard pages read the database
 * directly; Server Actions still authorize on their own: the API checks the token they forward.
 */
export async function proxy(request: NextRequest) {
  const requiredRole = request.nextUrl.pathname.startsWith("/my-bookings") ? "CLIENT" : "PROVIDER";
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (session?.role !== requiredRole) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*", "/my-bookings/:path*"],
};
