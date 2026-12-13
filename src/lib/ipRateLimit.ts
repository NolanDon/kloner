// Card 307 (SEC-2026-12-05-16): IP-level rate limiting for the
// unauthenticated API paths. Fixed-window counter, in memory per server
// instance. That is a speed bump, not a hard guarantee: Vercel runs many
// instances, so a distributed flood still gets through at a multiple of
// the limit. It does stop a single-source credential spray or flood from
// hammering one instance, which is what the live probes showed (no 429
// anywhere). A shared store (Upstash/Vercel KV) is the upgrade path if
// don wants a hard limit; that is a paid add-on call, not made here.

export type RateLimitRule = { limit: number; windowMs: number };

const MINUTE = 60_000;

// Generous on purpose. The Stripe webhook gets a high ceiling because
// Stripe sends from a small IP pool and retries bursts; throttling it at
// 10/min (the original card suggestion) would drop real payment events.
export function ruleForPath(pathname: string): RateLimitRule | null {
  if (pathname.startsWith('/api/stripe/webhook')) return { limit: 300, windowMs: MINUTE };
  if (pathname.startsWith('/api/admin/')) return { limit: 60, windowMs: MINUTE };
  if (pathname.startsWith('/api/contact')) return { limit: 20, windowMs: MINUTE };
  if (pathname.startsWith('/api/cron/')) return { limit: 60, windowMs: MINUTE };
  if (pathname.startsWith('/api/webhooks/')) return { limit: 300, windowMs: MINUTE };
  return null;
}

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

export function checkRateLimit(
  key: string,
  rule: RateLimitRule,
  now: number = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const bucket = buckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    if (buckets.size >= MAX_BUCKETS) {
      for (const [k, b] of buckets) if (now >= b.resetAt) buckets.delete(k);
      if (buckets.size >= MAX_BUCKETS) buckets.clear();
    }
    buckets.set(key, { count: 1, resetAt: now + rule.windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  bucket.count += 1;
  if (bucket.count <= rule.limit) return { allowed: true, retryAfterSeconds: 0 };
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

export function clientIp(headers: Headers): string {
  // Vercel sets x-forwarded-for with the real client first; cf-connecting-ip
  // covers the Cloudflare-fronted case. Fall back to a shared bucket rather
  // than no limit when neither is present.
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers.get('cf-connecting-ip')?.trim() || 'unknown';
}
