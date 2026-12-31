export function isDashboardProjectAccessLocked({
    billingState,
    stripeStatus,
    cancelAtPeriodEnd,
    currentPeriodEnd,
    nowMs = Date.now(),
    previewMode = false,
}: {
    billingState?: string | null;
    stripeStatus?: string | null;
    cancelAtPeriodEnd?: boolean;
    currentPeriodEnd?: number | null;
    nowMs?: number;
    previewMode?: boolean;
}): boolean {
    const status = String(stripeStatus || "").trim().toLowerCase();
    const state = String(billingState || "").trim().toLowerCase();

    if (previewMode) return true;
    if (state === "trial_cancelled") return true;
    if (status === "canceled" || status === "cancelled") return true;
    if (cancelAtPeriodEnd !== true) return false;

    // Trial cancellation pauses now. Paid cancellation keeps projects
    // until the Stripe period end the user already paid for.
    if (status === "trialing" || state === "trialing") return true;
    if (typeof currentPeriodEnd === "number" && Number.isFinite(currentPeriodEnd)) {
        return currentPeriodEnd * 1000 <= nowMs;
    }
    // No period end on the client payload: trust the server billing
    // state. Active means the paid period is still running; free means
    // it has ended or never paid.
    return state !== "active" && status !== "active";
}

/** Whole sunset days left, rounded up so the final partial day shows 1. */
export function sunsetDaysRemaining(
    currentPeriodEnd: number | null | undefined,
    nowMs: number = Date.now(),
): number | null {
    if (typeof currentPeriodEnd !== "number" || !Number.isFinite(currentPeriodEnd)) return null;
    return Math.max(0, Math.ceil((currentPeriodEnd * 1000 - nowMs) / 86_400_000));
}
