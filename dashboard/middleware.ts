import { NextRequest, NextResponse } from "next/server.js";

function basicToken(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

export function middleware(request: NextRequest) {
  // Agent endpoints authenticate with per-agent keys instead of dashboard Basic Auth.
  if (request.nextUrl.pathname === "/api/heartbeat" || request.nextUrl.pathname === "/api/endpoint-inventory") {
    return NextResponse.next();
  }

  const username = process.env.ADMIN_USERNAME || "";
  const password = process.env.ADMIN_PASSWORD || "";
  if (!username || !password || username.includes(":") || username === "change-this-admin" || password.length < 20 || password === "replace-with-a-long-random-password") {
    return new NextResponse("Network Monitor admin credentials are missing or too weak. Set a unique username and a password with at least 20 characters.", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
    });
  }

  // Reject cross-origin browser writes to avoid Basic-Auth CSRF.
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const origin = request.headers.get("origin");

    if (origin) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        const requestHost = (request.headers.get("host") || "").toLowerCase();

        if (!requestHost || originHost !== requestHost) {
          return new NextResponse("Cross-origin request blocked.", {
            status: 403
          });
        }
      } catch {
        return new NextResponse("Invalid request origin.", {
          status: 403
        });
      }
    }
  }

  const expected = basicToken(username, password);
  const supplied = request.headers.get("authorization") || "";
  if (supplied !== expected) {
    return new NextResponse("Authentication required.", {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Basic realm="Network Monitor", charset="UTF-8"',
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8"
      }
    });
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt).*)"]
};
