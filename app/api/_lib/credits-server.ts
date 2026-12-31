// src/app/_lib/credits-server.ts
import admin from "firebase-admin";
import { recordAccountEvent } from "./accountEvents";
import {
    combinedScanPool,
    deductFromCombinedScanPool,
    monthlyLimitFor,
    scanMonthlyLimitFor,
    type UserTier,
} from "@/src/lib/credits";

type ServerCreditKind = "preview" | "snapshot";

type PeekResult = {
    ok: boolean;
    remaining: number | null;
    monthlyLimit: number | null;
};

function toDateFromFirestoreTimestampLike(v: any): Date | null {
    if (!v) return null;
    if (v instanceof Date) return v;
    if (typeof v?.toDate === "function") {
        try {
            return v.toDate();
        } catch {
            return null;
        }
    }
    return null;
}

function toFirestoreTsOrDate(date: Date): any {
    const ts = (admin as any)?.firestore?.Timestamp;
    if (ts && typeof ts.fromDate === "function") return ts.fromDate(date);
    return date;
}

function getActiveCreditsOverride(data: any, now: Date): { tier: UserTier; until: Date } | null {
    if (!data || typeof data !== "object") return null;
    const rawTier = typeof data.creditsOverrideTier === "string" ? data.creditsOverrideTier : null;
    const until = toDateFromFirestoreTimestampLike(data.creditsOverrideUntil);

    if (!rawTier || !until) return null;
    if (!(now < until)) return null;

    const t = rawTier.toLowerCase();
    const tier: UserTier =
        t === "free" || t === "pro" || t === "agency" || t === "enterprise" || t === "unknown"
            ? (t as UserTier)
            : "free";

    return { tier, until };
}

/**
 * Cost per operation in credits.
 *  - preview:  15 credits
 *  - snapshot: 10 credits
 */
function creditCost(kind: ServerCreditKind): number {
    return kind === "preview" ? 15 : 10;
}

/**
 * End of current calendar month (UTC).
 */
function currentPeriodEnd(): Date {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth(); // 0-based
    const firstNextMonth = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
    return new Date(firstNextMonth.getTime() - 1);
}

/**
 * Dumb-simple helper to read the correct bucket.
 * Works whether the doc is:
 *   { "credits.preview": {...}, "credits.snapshot": {...} }
 * or:
 *   { credits: { preview: {...}, snapshot: {...} } }
 */
function getCreditsBucket(
    snap: admin.firestore.DocumentSnapshot,
    kind: ServerCreditKind
): any {
    if (!snap.exists) return {};

    const data = (snap.data() as any) || {};
    let bucket: any;

    if (kind === "preview") {
        bucket =
            data["credits.preview"] ||
            (data.credits && data.credits.preview) ||
            {};
    } else {
        bucket =
            data["credits.snapshot"] ||
            (data.credits && data.credits.snapshot) ||
            {};
    }

    return bucket || {};
}

/**
 * Combined scan pool limits for the effective tier. Snapshot and preview
 * are one pool: the monthly limit is the sum of both bucket limits, and
 * the pool is unlimited (0) when either bucket limit is 0.
 */
function scanPoolLimits(effectiveTier: UserTier, trialing: boolean) {
    return {
        snapshotLimit: monthlyLimitFor(effectiveTier, "screenshot", trialing),
        previewLimit: monthlyLimitFor(effectiveTier, "preview", trialing),
        combinedLimit: scanMonthlyLimitFor(effectiveTier, trialing),
    };
}

/**
 * Read-only check of a user's combined scan credits (snapshot + preview
 * buckets summed, each capped at its own limit, expired buckets counting
 * as full). `kind` only sets the cost the balance must cover:
 * snapshot 10, preview 15. Source of truth is the nested map:
 *
 *   credits.preview
 *   credits.snapshot
 */
export async function peekUserCredit(
    uid: string,
    tier: UserTier,
    kind: ServerCreditKind
): Promise<PeekResult> {
    const db = admin.firestore();
    const userRef = db.collection("kloner_users").doc(uid);
    const snap = await userRef.get();

    const now = new Date();
    const data = snap.exists ? ((snap.data() as any) || {}) : {};
    const override = getActiveCreditsOverride(data, now);
    const effectiveTier = override?.tier || tier;
    const trialing = !override && data.stripeStatus === "trialing";
    const { snapshotLimit, previewLimit, combinedLimit } = scanPoolLimits(effectiveTier, trialing);
    const cost = creditCost(kind);

    // Unlimited when either bucket limit is 0.
    if (combinedLimit === 0) {
        return { ok: true, remaining: null, monthlyLimit: null };
    }

    const pool = combinedScanPool({
        snapshotBucket: getCreditsBucket(snap, "snapshot"),
        previewBucket: getCreditsBucket(snap, "preview"),
        snapshotLimit,
        previewLimit,
        now,
    });

    console.log("[credits] peekUserCredit combined pool", {
        uid,
        kind,
        snapshotRemaining: pool.snapshotRemaining,
        previewRemaining: pool.previewRemaining,
        remaining: pool.remaining,
        monthlyLimit: pool.monthlyLimit,
    });

    return {
        ok: (pool.remaining ?? 0) >= cost,
        remaining: pool.remaining,
        monthlyLimit: pool.monthlyLimit,
    };
}

/**
 * Atomic decrement from the combined scan pool, with per-bucket period
 * reset. Both snapshot (cost 10) and preview (cost 15) deduct from the
 * combined balance, snapshot bucket first, then preview, and both buckets
 * are written back with their own monthly limits. Only consumes when the
 * combined balance covers the full cost.
 */
export async function consumeUserCredit(
    uid: string,
    tier: UserTier,
    kind: ServerCreditKind,
    context?: { source?: string; appId?: string | null; jobId?: string | null; trigger?: string | null; ip?: string | null; userAgent?: string | null; country?: string | null }
): Promise<PeekResult> {
    const db = admin.firestore();
    const userRef = db.collection("kloner_users").doc(uid);
    const cost = creditCost(kind);
    const now = new Date();
    const periodEnd = currentPeriodEnd();

    let finalRemaining: number | null = 0;
    let success = false;
    let finalMonthlyLimit: number | null = null;

    await db.runTransaction(async (tx) => {
        const snap = await tx.get(userRef);
        const data = snap.exists ? ((snap.data() as any) || {}) : {};
        const override = getActiveCreditsOverride(data, now);
        const effectiveTier = override?.tier || tier;
        const trialing = !override && data.stripeStatus === "trialing";
        const { snapshotLimit, previewLimit, combinedLimit } = scanPoolLimits(effectiveTier, trialing);

        // Unlimited when either bucket limit is 0: no writes, always ok.
        if (combinedLimit === 0) {
            finalRemaining = null;
            finalMonthlyLimit = null;
            success = true;
            return;
        }
        finalMonthlyLimit = combinedLimit;

        const effectivePeriodEndDate = override?.until && override.until < periodEnd ? override.until : periodEnd;
        const periodEndTs = toFirestoreTsOrDate(effectivePeriodEndDate);

        const pool = combinedScanPool({
            snapshotBucket: getCreditsBucket(snap, "snapshot"),
            previewBucket: getCreditsBucket(snap, "preview"),
            snapshotLimit,
            previewLimit,
            now,
        });
        const deduction = deductFromCombinedScanPool(
            pool.snapshotRemaining,
            pool.previewRemaining,
            cost,
        );

        console.log("[credits] consumeUserCredit combined pool", {
            uid,
            kind,
            cost,
            ok: deduction.ok,
            snapshotRemaining: deduction.snapshotRemaining,
            previewRemaining: deduction.previewRemaining,
            remaining: deduction.remaining,
        });

        // Persist both buckets either way: on success with the deduction
        // applied, on insufficient balance with the normalized balances
        // (expired buckets reset, over-limit balances capped).
        tx.set(
            userRef,
            {
                "credits.snapshot": {
                    remaining: deduction.snapshotRemaining,
                    monthlyLimit: snapshotLimit,
                    periodEnd: periodEndTs,
                },
                "credits.preview": {
                    remaining: deduction.previewRemaining,
                    monthlyLimit: previewLimit,
                    periodEnd: periodEndTs,
                },
            },
            { merge: true }
        );

        finalRemaining = deduction.remaining;
        success = deduction.ok;
    });

    if (success) {
        await recordAccountEvent({
            uid, event: "credit_consumed", source: context?.source || "credits-server",
            plan: tier, trigger: context?.trigger || kind, appId: context?.appId || null,
            jobId: context?.jobId || null, outcome: "committed", creditKind: kind,
            creditsConsumed: cost, creditsRemaining: finalRemaining, creditsLimit: finalMonthlyLimit,
            ip: context?.ip || null, userAgent: context?.userAgent || null, country: context?.country || null,
        });
    }
    return {
        ok: success,
        remaining: finalRemaining,
        monthlyLimit: finalMonthlyLimit,
    };
}
