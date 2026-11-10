import { NextResponse, type NextRequest } from "next/server";
import { resolveApiBase } from "./lib/api-base";
import { contentSecurityPolicy } from "./lib/csp";

const API_BASE = resolveApiBase(process.env.NEXT_PUBLIC_API_BASE_URL, process.env.NODE_ENV);

// A nonce per response: Next.js reads it from the request's CSP header and puts it on its own
// scripts; app/layout.tsx puts it on the theme script.
export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce, API_BASE, process.env.NODE_ENV);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  // Pages only: static assets carry no script context.
  matcher: [{ source: "/((?!_next/static|_next/image|fonts/|icon.svg|favicon.ico).*)" }],
};
