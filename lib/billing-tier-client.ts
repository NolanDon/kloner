"use client";

// Shared /api/billing/tier cache. Dashboard layout, price page, app-builder
// shell and settings each used to fetch tier on mount with no sharing, so
// one navigation chain paid for the same lookup 3-4 times. 45s TTL keeps
// billing fresh on mount/focus while deduping remounts and route changes.
// Post-action reads (cancel/renew/checkout return) must pass force, or use
// ?refresh=1 directly and then invalidateBillingTierCache().

export type BillingTierResponse = Record<string, any>;

const TTL_MS = 45_000;
let cached: { data: BillingTierResponse; atMs: number } | null = null;
let inflight: Promise<BillingTierResponse | null> | null = null;

export function invalidateBillingTierCache(): void {
    cached = null;
}

export async function fetchBillingTier(
    opts: { force?: boolean } = {},
): Promise<BillingTierResponse | null> {
    if (!opts.force && cached && Date.now() - cached.atMs < TTL_MS) {
        return cached.data;
    }
    if (inflight) return inflight;
    inflight = (async () => {
        try {
            const res = await fetch("/api/billing/tier", {
                method: "GET",
                credentials: "include",
                cache: "no-store",
            });
            if (!res.ok) return null;
            const data = await res.json().catch(() => null);
            if (!data) return null;
            cached = { data, atMs: Date.now() };
            return data;
        } catch {
            return null;
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}
