// src/lib/credits.test.ts

import {
    tierFromClaims,
    UserTier,
    CREDIT_LIMITS,
    canConsumeCredit,
    resolveEffectiveTier,
    deriveAiEditCreditsRemaining,
    repairAiEditCreditsRemaining,
    sumCommittedAiEditUsage,
    isEffectiveTrialing,
    monthlyLimitFor,
    scanMonthlyLimitFor,
    combinedScanPool,
    deductFromCombinedScanPool,
} from "./credits";

describe("tierFromClaims", () => {
    it("defaults to free if no tier present", () => {
        expect(tierFromClaims({})).toBe("free");
    });

    it("normalizes known tiers", () => {
        const tiers: UserTier[] = ["free", "pro", "agency", "enterprise", "unknown"];
        for (const t of tiers) {
            if (t === "unknown") continue;
            expect(tierFromClaims({ userTier: t })).toBe(t === "free" ? "free" : t);
        }
    });
});

describe("CREDIT_LIMITS", () => {
    it("defines limits for each tier", () => {
        expect(CREDIT_LIMITS.free.screenshotMonthly).toBeGreaterThan(0);
        expect(CREDIT_LIMITS.pro.previewMonthly).toBeGreaterThan(CREDIT_LIMITS.free.previewMonthly);
    });
});

describe("canConsumeCredit", () => {
    it("allows consumption below limit", () => {
        expect(canConsumeCredit("free", "screenshot", 0)).toBe(true);
    });

    it("blocks consumption at limit", () => {
        const limit = CREDIT_LIMITS.free.screenshotMonthly;
        expect(canConsumeCredit("free", "screenshot", limit)).toBe(false);
    });

    it("treats enterprise as unlimited", () => {
        expect(canConsumeCredit("enterprise", "preview", 10_000)).toBe(true);
    });
});

describe("resolveEffectiveTier", () => {
    const now = new Date("2026-12-20T00:00:00Z");

    it("lets an unexpired override win over the stored tier", () => {
        expect(resolveEffectiveTier({
            tier: "free",
            tierOverrideTier: "pro",
            tierOverrideUntil: new Date("2026-12-31T00:00:00Z"),
        }, "free", now)).toBe("pro");
    });

    it("accepts Firestore timestamp-like override expiry", () => {
        expect(resolveEffectiveTier({
            tier: "free",
            tierOverrideTier: "agency",
            tierOverrideUntil: { seconds: Math.floor(Date.parse("2027-01-01T00:00:00Z") / 1000) },
        }, null, now)).toBe("agency");
    });

    it("lets an unexpired credits override cap a Pro tier to free", () => {
        expect(resolveEffectiveTier({
            tier: "pro",
            creditsOverrideTier: "free",
            creditsOverrideUntil: new Date("2027-01-01T00:00:00Z"),
        }, null, now)).toBe("free");
    });

    it("ignores an expired override", () => {
        expect(resolveEffectiveTier({
            tier: "free",
            tierOverrideTier: "pro",
            tierOverrideUntil: new Date("2026-12-01T00:00:00Z"),
        }, null, now)).toBe("free");
    });

    it("falls back to stored tier, then fallback, then null", () => {
        expect(resolveEffectiveTier({ tier: "pro" }, "free", now)).toBe("pro");
        expect(resolveEffectiveTier({}, "agency", now)).toBe("agency");
        expect(resolveEffectiveTier(null, null, now)).toBeNull();
        expect(resolveEffectiveTier({ tier: "basic" }, "unknown", now)).toBeNull();
    });
});

describe("deriveAiEditCreditsRemaining", () => {
    it("derives the Pro pool from a free bucket minted before an override", () => {
        // Free bucket: limit 2, both credits spent. Pro limit is 300.
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 0 }, "pro"))
            .toBe(CREDIT_LIMITS.pro.editMonthly - 2);
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 2 }, "pro"))
            .toBe(CREDIT_LIMITS.pro.editMonthly);
    });

    it("returns the stored remaining when the bucket matches the tier", () => {
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 42 }, "pro")).toBe(42);
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 0 }, "free")).toBe(0);
    });

    it("preserves purchased bonus credits across a tier mismatch", () => {
        expect(deriveAiEditCreditsRemaining(
            { monthlyLimit: 2, remaining: 502, bonusRemaining: 500 },
            "pro",
        )).toBe(CREDIT_LIMITS.pro.editMonthly + 500);
        // Bonus inferred from remaining above the stored limit.
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 102 }, "pro"))
            .toBe(CREDIT_LIMITS.pro.editMonthly + 100);
    });

    it("never grants more than the effective limit on downgrade", () => {
        // Used 50 of a Pro bucket; the free pool is already exhausted.
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 250 }, "free")).toBe(0);
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 300 }, "free"))
            .toBe(CREDIT_LIMITS.free.editMonthly);
    });

    it("uses the trial limit while trialing", () => {
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 300 }, "pro", true)).toBe(15);
    });

    it("returns null for unknown balance and unlimited tier", () => {
        expect(deriveAiEditCreditsRemaining(null, "pro")).toBeNull();
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: null }, "pro")).toBeNull();
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 0 }, "enterprise")).toBeNull();
    });

    it("trusts the stored bucket when tier or stored limit is unknown", () => {
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 1 }, null)).toBe(1);
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 1 }, "unknown")).toBe(1);
        expect(deriveAiEditCreditsRemaining({ remaining: 1 }, "pro")).toBe(1);
    });
});

describe("repairAiEditCreditsRemaining", () => {
    it("repairs a bucket poisoned by pre-derivation consume writes", () => {
        // Free pool of 2 counted down to 0, then a consume write stamped
        // the Pro limit 300 onto the bucket: derivation alone infers 300 used.
        expect(deriveAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 0 }, "pro")).toBe(0);
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 0 }, "pro", 2)).toBe(298);
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 1 }, "pro", 1)).toBe(299);
    });
    it("does not invent credits for genuine heavy use", () => {
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 0 }, "pro", 300)).toBe(0);
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 0 }, "pro", 450)).toBe(0);
    });
    it("never lowers a derived balance or strips bonus", () => {
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 30, bonusRemaining: 0 }, "pro", 320)).toBe(30);
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 2, remaining: 102, bonusRemaining: 100 }, "pro", 0)).toBe(400);
    });
    it("leaves unknown tier and missing bucket alone", () => {
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 0 }, null, 0)).toBe(0);
        expect(repairAiEditCreditsRemaining(null, "pro", 0)).toBeNull();
    });
});

describe("sumCommittedAiEditUsage", () => {
    it("counts a committed event with no cost as one standard edit", () => {
        expect(sumCommittedAiEditUsage([undefined, null, 0, "3"])).toBe(12);
        expect(sumCommittedAiEditUsage([3, 6])).toBe(9);
    });
    it("heavy genuine use with cost-less events does not refill", () => {
        const usage = sumCommittedAiEditUsage(Array(100).fill(undefined));
        expect(usage).toBe(300);
        expect(repairAiEditCreditsRemaining({ monthlyLimit: 300, remaining: 0 }, "pro", usage)).toBe(0);
    });
});

describe("shouldShowAiCreditsBanner", () => {
    it("never shows trial banner while trial changes remain, even if bucket is 0", async () => {
        const { shouldShowAiCreditsBanner } = await import("./credits");
        expect(shouldShowAiCreditsBanner(true, 5, 0)).toBe(false);
        expect(shouldShowAiCreditsBanner(true, 0, 15)).toBe(true);
        expect(shouldShowAiCreditsBanner(false, null, 0)).toBe(true);
        expect(shouldShowAiCreditsBanner(false, null, null)).toBe(false);
    });
});

describe("isEffectiveTrialing", () => {
    const now = new Date("2026-12-28T00:00:00Z");
    it("is true for a plain trialing subscription", () => {
        expect(isEffectiveTrialing({ stripeStatus: "trialing" }, now)).toBe(true);
    });
    it("is false when an unexpired paid override supersedes the trial", () => {
        expect(isEffectiveTrialing({
            stripeStatus: "trialing",
            tierOverrideTier: "pro",
            tierOverrideUntil: new Date("2027-01-31T00:00:00Z"),
        }, now)).toBe(false);
    });
    it("is false for the trial-cancelled override and non-trialing states", () => {
        expect(isEffectiveTrialing({
            stripeStatus: "trialing",
            tierOverrideTier: "free",
            tierOverrideReason: "trial_cancelled",
            tierOverrideUntil: new Date("2027-01-31T00:00:00Z"),
        }, now)).toBe(false);
        expect(isEffectiveTrialing({ stripeStatus: "active" }, now)).toBe(false);
        expect(isEffectiveTrialing(null, now)).toBe(false);
    });
    it("keeps the Pro pool for a comped account over a trialing sub", () => {
        const data = {
            stripeStatus: "trialing",
            tier: "free",
            tierOverrideTier: "pro",
            tierOverrideUntil: new Date("2027-01-31T00:00:00Z"),
        };
        const tier = resolveEffectiveTier(data, "free", now);
        expect(deriveAiEditCreditsRemaining(
            { monthlyLimit: 300, remaining: 286 },
            tier,
            isEffectiveTrialing(data, now),
        )).toBe(286);
    });
});

describe("scanMonthlyLimitFor (combined snapshot+preview pool)", () => {
    it("sums the snapshot and preview limits", () => {
        expect(scanMonthlyLimitFor("pro")).toBe(
            monthlyLimitFor("pro", "screenshot") + monthlyLimitFor("pro", "preview"),
        );
        expect(scanMonthlyLimitFor("pro")).toBe(550);
        expect(scanMonthlyLimitFor("agency")).toBe(1900);
    });

    it("sums the trial limits when trialing", () => {
        expect(scanMonthlyLimitFor("pro", true)).toBe(75);
    });

    it("is 0 (unlimited) when either bucket limit is 0", () => {
        expect(scanMonthlyLimitFor("enterprise")).toBe(0);
    });
});

describe("combinedScanPool", () => {
    const now = new Date("2026-12-15T00:00:00Z");
    const future = new Date("2026-12-31T00:00:00Z");
    const past = new Date("2026-11-30T00:00:00Z");

    it("sums effective remaining, each bucket capped at its own limit", () => {
        const pool = combinedScanPool({
            snapshotBucket: { remaining: 999, periodEnd: future },
            previewBucket: { remaining: 40, periodEnd: future },
            snapshotLimit: 100,
            previewLimit: 450,
            now,
        });
        expect(pool).toEqual({
            unlimited: false,
            snapshotRemaining: 100,
            previewRemaining: 40,
            remaining: 140,
            monthlyLimit: 550,
        });
    });

    it("counts an expired bucket as full and a live bucket as stored", () => {
        const pool = combinedScanPool({
            snapshotBucket: { remaining: 0, periodEnd: past },
            previewBucket: { remaining: 5, periodEnd: future },
            snapshotLimit: 100,
            previewLimit: 450,
            now,
        });
        expect(pool.snapshotRemaining).toBe(100);
        expect(pool.previewRemaining).toBe(5);
        expect(pool.remaining).toBe(105);
    });

    it("counts missing/invalid buckets as full", () => {
        const pool = combinedScanPool({
            snapshotBucket: null,
            previewBucket: { remaining: -3, periodEnd: future },
            snapshotLimit: 100,
            previewLimit: 450,
            now,
        });
        expect(pool.remaining).toBe(550);
    });

    it("accepts Firestore timestamp-like periodEnd", () => {
        const pool = combinedScanPool({
            snapshotBucket: { remaining: 10, periodEnd: { toDate: () => future } },
            previewBucket: { remaining: 20, periodEnd: { seconds: Math.floor(future.getTime() / 1000) } },
            snapshotLimit: 100,
            previewLimit: 450,
            now,
        });
        expect(pool.remaining).toBe(30);
    });

    it("is unlimited when either limit is 0", () => {
        for (const [snapshotLimit, previewLimit] of [[0, 450], [100, 0], [0, 0]] as const) {
            const pool = combinedScanPool({
                snapshotBucket: { remaining: 0, periodEnd: future },
                previewBucket: { remaining: 0, periodEnd: future },
                snapshotLimit,
                previewLimit,
                now,
            });
            expect(pool.unlimited).toBe(true);
            expect(pool.remaining).toBeNull();
            expect(pool.monthlyLimit).toBeNull();
        }
    });
});

describe("deductFromCombinedScanPool", () => {
    it("deducts a snapshot cost (10) from the snapshot bucket first", () => {
        expect(deductFromCombinedScanPool(100, 450, 10)).toEqual({
            ok: true, snapshotRemaining: 90, previewRemaining: 450, remaining: 540,
        });
    });

    it("deducts a preview cost (15) from the snapshot bucket first", () => {
        expect(deductFromCombinedScanPool(100, 450, 15)).toEqual({
            ok: true, snapshotRemaining: 85, previewRemaining: 450, remaining: 535,
        });
    });

    it("spills into the preview bucket when snapshot runs out mid-cost", () => {
        expect(deductFromCombinedScanPool(5, 450, 15)).toEqual({
            ok: true, snapshotRemaining: 0, previewRemaining: 440, remaining: 440,
        });
    });

    it("lets preview spend snapshot credits and snapshot spend preview credits", () => {
        // Preview empty, snapshot covers a 15-credit preview op.
        expect(deductFromCombinedScanPool(20, 0, 15).ok).toBe(true);
        // Snapshot empty, preview covers a 10-credit snapshot op.
        expect(deductFromCombinedScanPool(0, 20, 10)).toEqual({
            ok: true, snapshotRemaining: 0, previewRemaining: 10, remaining: 10,
        });
    });

    it("deducts nothing when the combined balance is below the cost", () => {
        expect(deductFromCombinedScanPool(5, 9, 15)).toEqual({
            ok: false, snapshotRemaining: 5, previewRemaining: 9, remaining: 14,
        });
        expect(deductFromCombinedScanPool(0, 0, 10).ok).toBe(false);
    });

    it("allows spending the exact combined balance", () => {
        expect(deductFromCombinedScanPool(5, 10, 15)).toEqual({
            ok: true, snapshotRemaining: 0, previewRemaining: 0, remaining: 0,
        });
    });
});
