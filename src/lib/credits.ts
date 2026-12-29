import { FREE_EDIT_MONTHLY_CREDITS, FREE_PREVIEW_MONTHLY_CREDITS } from "./billingAccess";
import { AI_EDIT_CREDIT_COST } from "./aiEditCredits";

export type CreditKind = "screenshot" | "preview" | "edit";

export type UserTier = "free" | "pro" | "agency" | "enterprise" | "unknown";

// Trial quotas stay below the paid Pro allowance. Snapshot credits cost 10 per scan.
export const TRIAL_CREDIT_LIMITS = {
    screenshotMonthly: 30,
    // Three preview operations at the fixed server-side cost of 15 credits each.
    previewMonthly: 45,
    // Five edits at the fixed server-side cost of 3 credits each.
    editMonthly: 15,
} as const;
export const TRIAL_AI_EDIT_CHANGE_LIMIT = 5;

/** Single source for the out-of-credits banner. Trial users are gated only
 * by trial changes remaining, never by the aiEdits bucket, which can be
 * minted under another tier and read 0 while trial changes remain. */
export function shouldShowAiCreditsBanner(isTrialing: boolean, trialChangesRemaining: number | null, aiCreditsRemaining: number | null): boolean {
    if (isTrialing) return trialChangesRemaining === 0;
    return typeof aiCreditsRemaining === "number" && aiCreditsRemaining <= 0;
}

/**
 * Monthly credit limits per tier, tuned for cost-efficiency:
 *
 *  - free:    tiny sandbox usage (just enough to feel the product)
 *  - pro:     serious individual / small team usage, but not “abuse”
 *  - agency:  high-volume teams, still bounded
 *  - enterprise: 0 = unlimited / contract, handled outside this file
 *
 * `editMonthly` is the max number of *credits* for AI edits.
 * AI edit charge is usage-based and scaled from request size, so this cap limits the monthly pool of credits available for AI requests.
 */
export const CREDIT_LIMITS: Record<
    UserTier,
    { screenshotMonthly: number; previewMonthly: number; editMonthly: number }
> = {
    free: {
        screenshotMonthly: 100,
        previewMonthly: FREE_PREVIEW_MONTHLY_CREDITS,
        editMonthly: FREE_EDIT_MONTHLY_CREDITS, // small starter pool for usage-based AI edits
    },
    pro: {
        screenshotMonthly: 100,
        previewMonthly: 450,
        editMonthly: 300, // standard pool for usage-based AI edits
    },
    agency: {
        screenshotMonthly: 400,
        previewMonthly: 1500,
        editMonthly: 1200, // larger pool for usage-based AI edits
    },
    // 0 = unlimited / contract; enforce via Stripe + custom terms.
    enterprise: {
        screenshotMonthly: 0,
        previewMonthly: 0,
        editMonthly: 0, // unlimited / contract; enforce via Stripe + custom terms.
    },
    // Unknown should NOT be unlimited. Treat as free-tier safety net.
    unknown: {
        screenshotMonthly: 5,
        previewMonthly: 10,
        editMonthly: 10, // small safety-net pool for usage-based AI edits
    },
};

type Claims = { userTier?: unknown } | null | undefined;

export function tierFromClaims(claims: Claims): UserTier {
    if (!claims || typeof claims.userTier !== "string") return "free";

    const raw = claims.userTier.toLowerCase();

    if (raw === "free") return "free";
    if (raw === "pro") return "pro";
    if (raw === "agency") return "agency";
    if (raw === "enterprise") return "enterprise";

    return "unknown";
}

/**
 * Single source of truth for monthly limits.
 * 0 => unlimited for that tier+kind.
 *
 * `kind === "edit"` is in *credits*, not events.
 */
export function monthlyLimitFor(
    tier: UserTier,
    kind: CreditKind,
    trialing = false,
): number {
    if (trialing && kind === "preview") return TRIAL_CREDIT_LIMITS.previewMonthly;
    if (trialing && kind === "screenshot") return TRIAL_CREDIT_LIMITS.screenshotMonthly;
    if (trialing && kind === "edit") return TRIAL_CREDIT_LIMITS.editMonthly;
    const t = tier || "free";
    const limits = CREDIT_LIMITS[t] ?? CREDIT_LIMITS.free;

    if (kind === "screenshot") return limits.screenshotMonthly;
    if (kind === "preview") return limits.previewMonthly;
    return limits.editMonthly;
}

/**
 * Combined monthly scan pool: snapshot ("screenshot") + preview limits.
 * Both operations draw from this one pool. 0 => unlimited, which happens
 * when either bucket limit is 0 (enterprise).
 */
export function scanMonthlyLimitFor(tier: UserTier, trialing = false): number {
    const snapshotLimit = monthlyLimitFor(tier, "screenshot", trialing);
    const previewLimit = monthlyLimitFor(tier, "preview", trialing);
    if (snapshotLimit === 0 || previewLimit === 0) return 0;
    return snapshotLimit + previewLimit;
}

export type ScanCreditBucket = {
    remaining?: unknown;
    periodEnd?: unknown;
} | null | undefined;

/**
 * Effective remaining for one scan bucket, capped at its own limit.
 * A missing/expired period or an invalid remaining value means the bucket
 * has logically reset to its full limit.
 */
export function effectiveScanBucketRemaining(
    bucket: ScanCreditBucket,
    limit: number,
    now: Date = new Date(),
): number {
    const periodEndMs = toEpochMs(bucket?.periodEnd);
    const remaining = bucket?.remaining;
    if (
        periodEndMs === null ||
        now.getTime() >= periodEndMs ||
        typeof remaining !== "number" ||
        !Number.isFinite(remaining) ||
        remaining < 0
    ) {
        return limit;
    }
    return Math.min(remaining, limit);
}

export type CombinedScanPool = {
    unlimited: boolean;
    /** Per-bucket effective remaining, each capped at its own limit. */
    snapshotRemaining: number;
    previewRemaining: number;
    /** Combined remaining; null when unlimited. */
    remaining: number | null;
    /** Combined monthly limit (sum of bucket limits); null when unlimited. */
    monthlyLimit: number | null;
};

/**
 * Combined snapshot+preview pool from the two stored buckets. Unlimited
 * when either bucket limit is 0.
 */
export function combinedScanPool(args: {
    snapshotBucket: ScanCreditBucket;
    previewBucket: ScanCreditBucket;
    snapshotLimit: number;
    previewLimit: number;
    now?: Date;
}): CombinedScanPool {
    const { snapshotLimit, previewLimit } = args;
    if (snapshotLimit === 0 || previewLimit === 0) {
        return {
            unlimited: true,
            snapshotRemaining: 0,
            previewRemaining: 0,
            remaining: null,
            monthlyLimit: null,
        };
    }
    const now = args.now ?? new Date();
    const snapshotRemaining = effectiveScanBucketRemaining(args.snapshotBucket, snapshotLimit, now);
    const previewRemaining = effectiveScanBucketRemaining(args.previewBucket, previewLimit, now);
    return {
        unlimited: false,
        snapshotRemaining,
        previewRemaining,
        remaining: snapshotRemaining + previewRemaining,
        monthlyLimit: snapshotLimit + previewLimit,
    };
}

export type CombinedScanDeduction = {
    ok: boolean;
    snapshotRemaining: number;
    previewRemaining: number;
    remaining: number;
};

/**
 * Deduct a scan cost from the combined pool, snapshot bucket first, then
 * preview. On insufficient combined balance nothing is deducted and the
 * bucket balances are returned unchanged (normalized).
 */
export function deductFromCombinedScanPool(
    snapshotRemaining: number,
    previewRemaining: number,
    cost: number,
): CombinedScanDeduction {
    const snapshot = Math.max(0, snapshotRemaining);
    const preview = Math.max(0, previewRemaining);
    const remaining = snapshot + preview;
    if (remaining < cost) {
        return { ok: false, snapshotRemaining: snapshot, previewRemaining: preview, remaining };
    }
    const fromSnapshot = Math.min(snapshot, cost);
    const nextSnapshot = snapshot - fromSnapshot;
    const nextPreview = preview - (cost - fromSnapshot);
    return {
        ok: true,
        snapshotRemaining: nextSnapshot,
        previewRemaining: nextPreview,
        remaining: nextSnapshot + nextPreview,
    };
}

/**
 * Monthly credit check using the shared table.
 *
 * `usedThisMonth` must be the count of *credits* used for the current
 * billing period (calendar month or rolling window) for this user + kind.
 *
 *  - 0 limit => unlimited for that tier / kind (enterprise only).
 *  - otherwise: cannot exceed the per-month cap.
 */
export function canConsumeCredit(
    tier: UserTier,
    kind: CreditKind,
    usedThisMonth: number
): boolean {
    const monthly = monthlyLimitFor(tier, kind);

    // 0 => unlimited for that tier
    if (!monthly) return true;

    return usedThisMonth < monthly;
}

const KNOWN_TIERS: readonly UserTier[] = ["free", "pro", "agency", "enterprise"];

function asKnownTier(value: unknown): UserTier | null {
    if (typeof value !== "string") return null;
    const raw = value.trim().toLowerCase();
    return (KNOWN_TIERS as readonly string[]).includes(raw) ? (raw as UserTier) : null;
}

/** Accepts a Date, a Firestore Timestamp-like value, epoch ms, or a date string. */
function toEpochMs(value: unknown): number | null {
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    if (value && typeof value === "object") {
        const candidate = value as { toDate?: unknown; seconds?: unknown; _seconds?: unknown };
        if (typeof candidate.toDate === "function") {
            try {
                const date = (candidate.toDate as () => unknown).call(value);
                return date instanceof Date ? date.getTime() : null;
            } catch {
                return null;
            }
        }
        const seconds = typeof candidate.seconds === "number"
            ? candidate.seconds
            : typeof candidate._seconds === "number"
                ? candidate._seconds
                : null;
        if (seconds !== null && Number.isFinite(seconds)) return seconds * 1000;
    }
    return null;
}

/**
 * Effective tier for display/gating from a `kloner_users` doc, mirroring the
 * server rules: an unexpired credits override wins first (the trial-cancelled
 * free cap in the ai-edits consume route), then an unexpired tier override
 * (app/api/_lib/userTier.ts), then the stored tier. An unrecognized override
 * tier counts as free, same as the server. Falls back to `fallbackTier`
 * (e.g. the auth-claims tier, which does not reflect overrides). Returns
 * null when nothing recognizable is known, so callers can use neutral copy
 * instead of claiming a plan.
 */
export function resolveEffectiveTier(
    data: Record<string, unknown> | null | undefined,
    fallbackTier?: unknown,
    now: Date = new Date(),
): UserTier | null {
    if (data && typeof data === "object") {
        for (const [tierField, untilField] of [
            ["creditsOverrideTier", "creditsOverrideUntil"],
            ["tierOverrideTier", "tierOverrideUntil"],
        ] as const) {
            const overrideTier = typeof data[tierField] === "string" ? (data[tierField] as string).trim() : "";
            const overrideUntilMs = toEpochMs(data[untilField]);
            if (overrideTier && overrideUntilMs !== null && now.getTime() < overrideUntilMs) {
                const normalized = overrideTier.toLowerCase();
                return normalized === "pro" || normalized === "agency" || normalized === "free"
                    ? (normalized as UserTier)
                    : "free";
            }
        }
        const storedTier = asKnownTier(data.tier);
        if (storedTier) return storedTier;
    }
    return asKnownTier(fallbackTier);
}

/**
 * True only when the trial credit cap actually applies: Stripe says
 * trialing and no unexpired tier/credits override supersedes it. A comped
 * Pro account over an underlying trialing subscription must keep the Pro
 * pool; keying the cap off raw stripeStatus rebased 286 remaining Pro
 * credits onto the 15-credit trial pool and showed 1. The
 * trial-cancelled free override is not a trial either.
 */
export function isEffectiveTrialing(
    data: Record<string, unknown> | null | undefined,
    now: Date = new Date(),
): boolean {
    if (!data || typeof data !== "object") return false;
    const stripeStatus = typeof data.stripeStatus === "string" ? data.stripeStatus.trim().toLowerCase() : "";
    if (stripeStatus !== "trialing") return false;
    for (const [tierField, untilField, reasonField] of [
        ["creditsOverrideTier", "creditsOverrideUntil", "creditsOverrideReason"],
        ["tierOverrideTier", "tierOverrideUntil", "tierOverrideReason"],
    ] as const) {
        const overrideTier = typeof data[tierField] === "string" ? (data[tierField] as string).trim() : "";
        if (!overrideTier) continue;
        const reason = typeof data[reasonField] === "string" ? (data[reasonField] as string).trim().toLowerCase() : "";
        if (reason === "trial_cancelled") return false;
        const untilMs = toEpochMs(data[untilField]);
        if (untilMs !== null && now.getTime() < untilMs) return false;
    }
    return true;
}

export type AiEditCreditBucket = {
    monthlyLimit?: unknown;
    remaining?: unknown;
    bonusRemaining?: unknown;
} | null | undefined;

function nonNegativeFloor(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.floor(value)
        : null;
}

/**
 * Remaining AI edit credits to show/gate on, corrected for a stored bucket
 * that was minted under a different tier than the effective one. The bucket
 * has no `used` field, so usage is inferred as
 * `monthlyLimit - monthlyRemaining` (purchased bonus credits are excluded
 * from usage and preserved). When the stored limit already matches the
 * effective tier, the stored remaining is returned untouched. Returns null
 * when the balance is unknown (no bucket / no numeric remaining) or the
 * effective tier is unlimited (enterprise), which callers treat as
 * "do not block". Never invents credits beyond the effective tier limit
 * plus any purchased bonus.
 */
export function deriveAiEditCreditsRemaining(
    bucket: AiEditCreditBucket,
    effectiveTier: UserTier | null | undefined,
    trialing = false,
): number | null {
    if (!bucket || typeof bucket !== "object") return null;
    const remaining = typeof bucket.remaining === "number" && Number.isFinite(bucket.remaining)
        ? bucket.remaining
        : null;
    if (remaining === null) return null;

    // Unknown tier: trust the stored bucket rather than guessing a limit.
    if (!effectiveTier || effectiveTier === "unknown") return remaining;

    const effectiveLimit = monthlyLimitFor(effectiveTier, "edit", trialing);
    // 0 = unlimited (enterprise); null means "do not block".
    if (!effectiveLimit) return null;

    const storedLimit = nonNegativeFloor(bucket.monthlyLimit);
    // Without a stored limit, usage cannot be inferred; keep the stored value.
    if (storedLimit === null || storedLimit === effectiveLimit) return remaining;

    const explicitBonus = nonNegativeFloor(bucket.bonusRemaining);
    const bonus = explicitBonus ?? Math.max(0, Math.floor(remaining) - storedLimit);
    const monthlyRemaining = Math.min(storedLimit, Math.max(0, Math.floor(remaining) - bonus));
    const used = storedLimit - monthlyRemaining;
    return Math.max(0, effectiveLimit - used) + bonus;
}

/**
 * Repair a bucket poisoned by pre-derivation consume writes: those writes
 * stamped the effective tier limit (e.g. Pro 300) onto a bucket whose
 * remaining had counted down from a smaller pool (e.g. free 2), so plain
 * derivation infers the whole Pro pool was used. Committed credit events
 * are the ground truth for usage this period, so remaining is at least
 * limit + bonus - committed usage, capped at limit + bonus. Never lowers
 * the derived balance, so genuine heavy use and top-ups are untouched.
 */
export function repairAiEditCreditsRemaining(
    bucket: AiEditCreditBucket,
    effectiveTier: UserTier | null | undefined,
    committedUsageThisPeriod: number,
    trialing = false,
): number | null {
    const derived = deriveAiEditCreditsRemaining(bucket, effectiveTier, trialing);
    if (derived === null) return null;
    if (!effectiveTier || effectiveTier === "unknown") return derived;
    const effectiveLimit = monthlyLimitFor(effectiveTier, "edit", trialing);
    if (!effectiveLimit) return derived;
    const used = typeof committedUsageThisPeriod === "number" && Number.isFinite(committedUsageThisPeriod)
        ? Math.max(0, Math.floor(committedUsageThisPeriod))
        : 0;
    const bonus = nonNegativeFloor(bucket?.bonusRemaining) ?? 0;
    const floor = Math.max(0, effectiveLimit + bonus - used);
    return Math.min(effectiveLimit + bonus, Math.max(derived, floor));
}

/**
 * Total committed AI edit usage from credit-event cost fields. An old
 * committed event with no usable cost still spent credits, so it counts
 * as one standard edit. Counting it as zero would let the bucket repair
 * above refill a heavy genuine user up to their tier cap.
 */
export function sumCommittedAiEditUsage(costs: Iterable<unknown>): number {
    let total = 0;
    for (const cost of costs) {
        total += typeof cost === "number" && Number.isFinite(cost) && cost > 0
            ? Math.floor(cost)
            : AI_EDIT_CREDIT_COST;
    }
    return total;
}
