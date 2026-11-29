import { NextResponse, type NextRequest } from "next/server";

// First visit to the site → the VoiceOS setup page (/connect). After that, "/" is the Forge viewer as
// usual (the cookie remembers the visit), so the viewer, hand tracking and "Open in…" cards keep working.
// Anyone can still reach the viewer from /connect ("Open Forge"), and /connect stays at its own URL.

const SEEN = "forge_seen_connect";

export function proxy(request: NextRequest) {
  if (request.cookies.has(SEEN)) return NextResponse.next();
  const res = NextResponse.redirect(new URL("/connect", request.url));
  res.cookies.set(SEEN, "1", { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  return res;
}

export const config = {
  matcher: "/",
};
