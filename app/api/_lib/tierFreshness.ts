// app/api/_lib/tierFreshness.ts
//
// Freshness rules for the Firestore tier mirror (kloner_users/{uid}).
//
// The Stripe webhook mirrors every subscription change into Firestore via
// setUserTierFromStripe (app/api/_lib/billing.ts), which stamps
// `tierRefreshedAt` on every mirror write. A mirror is therefore fresh
// enough to serve without a Stripe round-trip when ALL of these hold:
//   - it was written by a Stripe refresh (tierSource === "stripe"), and
//   - it was refreshed within TIER_REFRESH_STALENESS_MS, and
//   - the stored tier agrees with the stored Stripe fields.
//
// The last condition is the safety guard: a writer that is not a Stripe
// refresh can leave the doc self-contradictory (for example
// cancel-subscription writes stripeCancelAtPeriodEnd=true without touching
// `tier`. A paid cancellation inside its paid period agrees with a
// stored paid tier; a trial cancellation or an ended paid period does
// not). Any contradiction forces a Stripe refresh, exactly as
// the old always-refresh behavior did. The remaining accepted window is a
// Stripe-side change inside the last ~15 minutes whose webhook has not
// landed yet; the download/deploy/preview gates still force-refresh, so no
// paid grant (code export, deploy, preview) can ride a stale tier.
//
// Pure module: no Firebase/Stripe imports, safe to unit-test standalone.

import { hasPaidCancellationPeriodAccess } from "@/src/lib/billingAccess";

export const TIER_REFRESH_STALENESS_MS = 15 * 60 * 1000;

/** Stripe statuses where a stored paid tier must be re-checked, not served. */
const DOWNGRADE_STATUSES = new Set([
    "canceled",
    "incomplete_expired",
    "paused",
    "past_due",
    "unpaid",
    "incomplete",
]);

function toEpochMs(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value === "string") {
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value === "object") {
        const maybeAny = value as any;
        if (typeof maybeAny.toMillis === "function") {
            const ms = maybeAny.toMillis();
            return typeof ms === "number" && Number.isFinite(ms) ? ms : null;
        }
        if (typeof maybeAny.seconds === "number") {
            const ms = maybeAny.seconds * 1000 + (typeof maybeAny.nanoseconds === "number" ? Math.floor(maybeAny.nanoseconds / 1_000_000) : 0);
            return Number.isFinite(ms) ? ms : null;
        }
        if (typeof maybeAny._seconds === "number") {
            const ms = maybeAny._seconds * 1000 + (typeof maybeAny._nanoseconds === "number" ? Math.floor(maybeAny._nanoseconds / 1_000_000) : 0);
            return Number.isFinite(ms) ? ms : null;
        }
    }
    return null;
}

/**
 * True when the stored tier mirror must be re-checked against Stripe
 * instead of served as-is. False only for a recent, Stripe-sourced,
 * self-consistent mirror.
 */
export function isStoredTierStale(data: any, nowMs: number = Date.now()): boolean {
    if (!data || typeof data !== "object") return true;

    // Only a Stripe refresh writes a trustworthy mirror. Overrides,
    // abuse blocks, and docs that were never refreshed are always stale.
    const source = typeof data.tierSource === "string" ? data.tierSource : "";
    if (source !== "stripe") return true;

    // No timestamp (every doc written before this landed) is stale.
    const refreshedMs = toEpochMs(data.tierRefreshedAt);
    if (refreshedMs === null) return true;
    if (nowMs - refreshedMs > TIER_REFRESH_STALENESS_MS) return true;

    const storedTier = typeof data.tier === "string" ? data.tier.trim().toLowerCase() : "free";
    const status = typeof data.stripeStatus === "string" ? data.stripeStatus.trim().toLowerCase() : "";
    const subId = typeof data.stripeSubscriptionId === "string" ? data.stripeSubscriptionId.trim() : "";
    const cancelAtPeriodEnd = data.stripeCancelAtPeriodEnd === true;

    // Downgrade contradiction: the stored tier says paid but the stored
    // Stripe fields say it should be lower. Same conditions as the
    // needsDowngradeReconcile guards in userTier.ts / preview / deploy.
    // Paid cancellation inside the paid period is consistent with a
    // stored paid tier. Trial cancellation, or a paid period that has
    // already ended, still contradicts it and forces a refresh.
    const paidCancelAccess = hasPaidCancellationPeriodAccess(data, new Date(nowMs));
    if (
        storedTier !== "free" &&
        ((cancelAtPeriodEnd && !paidCancelAccess) || !subId || DOWNGRADE_STATUSES.has(status))
    ) {
        return true;
    }

    // Upgrade contradiction: the stored tier says free but the stored
    // Stripe fields say paid (resume, or a mirror that missed an upgrade).
    // Serving free here is fail-closed, but refreshing restores paid
    // access promptly instead of leaving the user locked out for 15 min.
    if (storedTier === "free" && subId && (status === "active" || status === "trialing")) {
        return true;
    }

    return false;
}
