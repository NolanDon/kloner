// app/api/_lib/tierFreshness.test.ts
import { isStoredTierStale, TIER_REFRESH_STALENESS_MS } from "./tierFreshness";

describe("isStoredTierStale", () => {
    const now = Date.now();

    function freshDoc(over: Record<string, any> = {}): Record<string, any> {
        return {
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_123",
            stripeCancelAtPeriodEnd: false,
            tierRefreshedAt: new Date(now - 60_000),
            ...over,
        };
    }

    it("a fresh, Stripe-sourced, consistent mirror is not stale", () => {
        expect(isStoredTierStale(freshDoc(), now)).toBe(false);
    });

    it("a missing tierRefreshedAt is stale", () => {
        const doc = freshDoc();
        delete doc.tierRefreshedAt;
        expect(isStoredTierStale(doc, now)).toBe(true);
    });

    it("a mirror older than 15 minutes is stale", () => {
        expect(
            isStoredTierStale(
                freshDoc({ tierRefreshedAt: new Date(now - TIER_REFRESH_STALENESS_MS - 1_000) }),
                now,
            ),
        ).toBe(true);
    });

    it("a mirror just inside 15 minutes is not stale", () => {
        expect(
            isStoredTierStale(
                freshDoc({ tierRefreshedAt: new Date(now - TIER_REFRESH_STALENESS_MS + 60_000) }),
                now,
            ),
        ).toBe(false);
    });

    it("a non-Stripe tierSource is stale", () => {
        expect(isStoredTierStale(freshDoc({ tierSource: "override" }), now)).toBe(true);
        expect(isStoredTierStale(freshDoc({ tierSource: "abuse_blocklist_pending" }), now)).toBe(true);
        const doc = freshDoc();
        delete doc.tierSource;
        expect(isStoredTierStale(doc, now)).toBe(true);
    });

    it("a paid cancellation inside the paid period is not stale", () => {
        expect(isStoredTierStale(freshDoc({
            stripeCancelAtPeriodEnd: true,
            stripeCurrentPeriodEnd: Math.floor(now / 1000) + 10 * 24 * 3600,
        }), now)).toBe(false);
    });

    it("a paid cancellation after the paid period is stale", () => {
        expect(isStoredTierStale(freshDoc({
            stripeCancelAtPeriodEnd: true,
            stripeCurrentPeriodEnd: Math.floor(now / 1000) - 60,
        }), now)).toBe(true);
    });

    it("a trial cancellation mirror is stale", () => {
        expect(isStoredTierStale(freshDoc({
            stripeStatus: "trialing",
            stripeCancelAtPeriodEnd: true,
            stripeCurrentPeriodEnd: Math.floor(now / 1000) + 86400,
        }), now)).toBe(true);
    });

    it.each(["canceled", "incomplete_expired", "paused", "past_due", "unpaid", "incomplete"])(
        "a paid mirror with status %s is stale",
        (status) => {
            expect(isStoredTierStale(freshDoc({ stripeStatus: status }), now)).toBe(true);
        },
    );

    it("a paid mirror with no subscription id is stale", () => {
        expect(isStoredTierStale(freshDoc({ stripeSubscriptionId: "" }), now)).toBe(true);
        const doc = freshDoc();
        delete doc.stripeSubscriptionId;
        expect(isStoredTierStale(doc, now)).toBe(true);
    });

    it("a free mirror with an active subscription is stale (upgrade contradiction)", () => {
        expect(isStoredTierStale(freshDoc({ tier: "free", stripeStatus: "active" }), now)).toBe(true);
        expect(isStoredTierStale(freshDoc({ tier: "free", stripeStatus: "trialing" }), now)).toBe(true);
    });

    it("a free mirror with a canceled subscription is not stale", () => {
        expect(
            isStoredTierStale(freshDoc({ tier: "free", stripeStatus: "canceled" }), now),
        ).toBe(false);
    });

    it("null or undefined data is stale", () => {
        expect(isStoredTierStale(null, now)).toBe(true);
        expect(isStoredTierStale(undefined, now)).toBe(true);
    });

    it("accepts a Firestore Timestamp-like tierRefreshedAt", () => {
        const seconds = Math.floor((now - 60_000) / 1000);
        expect(
            isStoredTierStale(
                freshDoc({ tierRefreshedAt: { seconds, nanoseconds: 0 } }),
                now,
            ),
        ).toBe(false);
        expect(
            isStoredTierStale(
                freshDoc({ tierRefreshedAt: { toMillis: () => now - 60_000 } }),
                now,
            ),
        ).toBe(false);
    });

    it("accepts an epoch-ms number tierRefreshedAt", () => {
        expect(isStoredTierStale(freshDoc({ tierRefreshedAt: now - 60_000 }), now)).toBe(false);
        expect(isStoredTierStale(freshDoc({ tierRefreshedAt: now - 16 * 60_000 }), now)).toBe(true);
    });
});
