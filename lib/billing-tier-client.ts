"use client";

// Shared /api/billing/tier cache. Dashboard layout, price page, app-builder
// shell and settings each used to fetch tier on mount with no sharing, so
// one navigation chain paid for the same lookup 3-4 times. CPU trim
// (Dec 16, 2026): TTL 45s to 5 minutes, Vercel team CPU headroom must last
// to the early January rolloff and mount reads were still paying the route.
// Post-action reads (cancel/renew/checkout return) must pass force, or use
// ?refresh=1 directly and then invalidateBillingTierCache(). Ordinary
// dashboard/settings mounts already use this cache and do not force.
// Wrong-account guard: resetAuthClientCaches() in lib/auth-client.ts calls
// invalidateBillingTierCache() on sign out and account switch, so the
// longer TTL never shows the previous account's tier to the next one.

export type BillingTierResponse = Record<string, any>;

const TTL_MS = 5 * 60_000;
let cached: { data: BillingTierResponse; atMs: number } | null = null;
let inflight: Promise<BillingTierResponse | null> | null = null;
// Bumped on invalidation and on every forced fetch, so a request started
// before an account switch (or before a forced recheck) can neither
// repopulate the cache nor be handed to a forced caller. The old force
// path returned whatever non-forced request happened to be inflight,
// which is how a comped Pro deploy click kept reading a stale locked
// response after reload while the server download gate passed.
let generation = 0;

export function invalidateBillingTierCache(): void {
    cached = null;
    inflight = null;
    generation += 1;
}

export async function fetchBillingTier(
    opts: { force?: boolean } = {},
): Promise<BillingTierResponse | null> {
    if (!opts.force && cached && Date.now() - cached.atMs < TTL_MS) {
        return cached.data;
    }
    if (!opts.force && inflight) return inflight;
    const myGeneration = opts.force ? ++generation : generation;
    const request = (async () => {
        try {
            // Forced reads are entitlement rechecks (deploy click,
            // post-checkout): ask the route to refresh from Stripe
            // instead of serving the 15-minute mirror, matching the
            // download/deploy server gates that always refresh first.
            const res = await fetch(opts.force ? "/api/billing/tier?refresh=1" : "/api/billing/tier", {
                method: "GET",
                credentials: "include",
                cache: "no-store",
            });
            if (!res.ok) return null;
            const data = await res.json().catch(() => null);
            if (!data) return null;
            if (myGeneration === generation) {
                cached = { data, atMs: Date.now() };
            }
            return data;
        } catch {
            return null;
        } finally {
            if (myGeneration === generation) inflight = null;
        }
    })();
    inflight = request;
    return request;
}
