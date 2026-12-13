import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { checkRateLimit, clientIp, ruleForPath } from './src/lib/ipRateLimit';

// Card 307: 429 + Retry-After on the unauthenticated webhook/cron/admin/
// contact paths, which previously took unlimited requests. Next 16 file
// convention is proxy.ts (middleware renamed). Limits live in
// src/lib/ipRateLimit.ts; the Stripe webhook ceiling is deliberately high
// so payment bursts from Stripe's small IP pool are never throttled.
export function proxy(request: NextRequest) {
  const rule = ruleForPath(request.nextUrl.pathname);
  if (!rule) return NextResponse.next();
  const { allowed, retryAfterSeconds } = checkRateLimit(
    `${request.nextUrl.pathname}:${clientIp(request.headers)}`,
    rule,
  );
  if (allowed) return NextResponse.next();
  return NextResponse.json(
    { error: 'Too many requests. Please retry shortly.' },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
  );
}

export const config = {
  matcher: [
    '/api/stripe/webhook',
    '/api/admin/:path*',
    '/api/contact',
    '/api/cron/:path*',
    '/api/webhooks/:path*',
  ],
};
