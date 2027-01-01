import type Stripe from "stripe";

const RECOVERY_OFFER_MIN_INACTIVE_MS = 30 * 60 * 1000;
const WINBACK_OFFER_MIN_INACTIVE_MS = (() => {
    const raw = Number.parseInt(process.env.WINBACK_OFFER_MIN_INACTIVE_HOURS || "1", 10);
    const hours = Number.isFinite(raw) && raw > 0 ? raw : 1;
    return hours * 60 * 60 * 1000;
})();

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

export function getUserLastAppActivityMs(userData: Record<string, any> | null | undefined): number | null {
    if (!userData || typeof userData !== "object") return null;

    const candidates = [
        userData.lastAppActivityAt,
        userData.lastActivityAt,
        userData.appActivityAt,
        userData.updatedAt,
        userData.createdAt,
    ];

    for (const value of candidates) {
        const ms = toEpochMs(value);
        if (ms !== null) return ms;
    }

    return null;
}

export function getUserCreatedAtMs(userData: Record<string, any> | null | undefined): number | null {
    if (!userData || typeof userData !== "object") return null;
    return toEpochMs(userData.createdAt);
}

export function hasSentRecoveryOfferEmail(userData: Record<string, any> | null | undefined): boolean {
    if (!userData || typeof userData !== "object") return false;

    const offers = (userData as any)?.offers;
    if (offers && typeof offers === "object" && !Array.isArray(offers)) {
        if ((offers as any).exitOffer40RecoveryEmailSentAt) return true;
        // Legacy markers cannot be resent safely without provider reconciliation.
        if ((offers as any).exitOffer40RecoveryEmailSessionId) return true;
        if ((offers as any).winback40RecoveryEmailSentAt) return true;
    }

    if ((userData as any)["offers.exitOffer40RecoveryEmailSentAt"]) return true;
    if ((userData as any)["offers.winback40RecoveryEmailSentAt"]) return true;
    return false;
}

export function canSendRecoveryOfferEmail(
    userData: Record<string, any> | null | undefined,
    nowMs: number = Date.now(),
): { ok: boolean; reason?: "unsubscribed" | "active_recently"; lastActivityMs: number | null } {
    const prefs = (userData?.notificationPrefs || {}) as any;
    if (prefs?.journeyEmails === false) {
        return { ok: false, reason: "unsubscribed", lastActivityMs: getUserLastAppActivityMs(userData) };
    }

    const lastActivityMs = getUserLastAppActivityMs(userData);
    if (lastActivityMs !== null && nowMs - lastActivityMs < RECOVERY_OFFER_MIN_INACTIVE_MS) {
        return { ok: false, reason: "active_recently", lastActivityMs };
    }

    return { ok: true, lastActivityMs };
}

export function canSendWinbackOfferEmail(
    userData: Record<string, any> | null | undefined,
    nowMs: number = Date.now(),
): { ok: boolean; reason?: "unsubscribed" | "active_recently" | "active_subscription" | "too_new" | "already_sent"; lastActivityMs: number | null } {
    const prefs = (userData?.notificationPrefs || {}) as any;
    if (prefs?.journeyEmails === false) {
        return { ok: false, reason: "unsubscribed", lastActivityMs: getUserLastAppActivityMs(userData) };
    }

    if (hasLikelyActivePaidAccess(userData)) {
        return { ok: false, reason: "active_subscription", lastActivityMs: getUserLastAppActivityMs(userData) };
    }

    const lastActivityMs = getUserLastAppActivityMs(userData);
    const createdAtMs = getUserCreatedAtMs(userData);
    const anchorMs = lastActivityMs ?? createdAtMs;

    if (anchorMs === null) {
        return { ok: false, reason: "too_new", lastActivityMs: null };
    }

    if (nowMs - anchorMs < WINBACK_OFFER_MIN_INACTIVE_MS) {
        return { ok: false, reason: "too_new", lastActivityMs: anchorMs };
    }

    if (hasSentRecoveryOfferEmail(userData)) {
        return { ok: false, reason: "already_sent", lastActivityMs: anchorMs };
    }

    return { ok: true, lastActivityMs: anchorMs };
}

export function hasLikelyActivePaidAccess(userData: Record<string, any> | null | undefined): boolean {
    if (!userData || typeof userData !== "object") return false;

    const status = String(
        userData.stripeStatus ||
        userData.subscriptionStatus ||
        userData.billingStatus ||
        "",
    ).trim().toLowerCase();
    if (status === "active" || status === "trialing") return true;

    const tier = String(userData.tier || userData.userTier || "").trim().toLowerCase();
    return tier === "pro" || tier === "agency";
}

export async function hasActiveOrTrialingStripeSubscription(
    stripe: Stripe,
    customerId: string,
): Promise<boolean> {
    const id = String(customerId || "").trim();
    if (!id) return false;

    const subs = await stripe.subscriptions.list({
        customer: id,
        status: "all",
        limit: 100,
    });

    return subs.data.some((sub) => {
        return sub.status === "active" || sub.status === "trialing";
    });
}

// Customer creation alone is not evidence of an abandoned subscription checkout
// (customers also buy topups). Avoid interrupting a newer, still-open checkout.
export async function hasAbandonedSubscriptionCheckout(stripe: Stripe, customerId: string, nowMs = Date.now(), failedSessionId?: string): Promise<boolean> {
    const sessions = await stripe.checkout.sessions.list({ customer: customerId, limit: 100 });
    const subscriptions = sessions.data.filter(s => s.mode === "subscription");
    // A customer may retry checkout before Stripe expires an older session. Never
    // send a recovery email while any subscription checkout remains open.
    if (subscriptions.some(s => s.status === "open")) return false;

    const failedSession = failedSessionId
        ? subscriptions.find(s => s.id === failedSessionId && s.payment_status === "unpaid")
        : null;
    const expiredSession = subscriptions
        .filter(s => s.status === "expired" && s.payment_status === "unpaid" && s.expires_at * 1000 <= nowMs)
        .sort((a, b) => b.created - a.created)[0] || null;
    const abandonedSession = failedSession || expiredSession;
    if (!abandonedSession) return false;

    // A newer completed session can still be processing an asynchronous payment.
    // Wait for Stripe to confirm success or failure before treating the older
    // expired session as the customer's current checkout outcome.
    const hasNewerPendingSession = subscriptions.some(s =>
        s.created > abandonedSession.created &&
        s.status === "complete" &&
        s.payment_status === "unpaid" &&
        s.id !== failedSessionId
    );
    if (hasNewerPendingSession) return false;

    return true;
}

export function hasScannedSiteEvidence(userData: Record<string, any> | null | undefined): boolean {
    if (!userData || typeof userData !== "object") return false;
    if (toEpochMs((userData as any).freeFirstScanUsedAt) !== null) return true;
    if (toEpochMs((userData as any).lastScanCompletedAt) !== null) return true;
    if (toEpochMs((userData as any).scanCompletedAt) !== null) return true;
    const snapshot = (userData as any)?.credits?.snapshot || (userData as any)?.["credits.snapshot"];
    if (snapshot && typeof snapshot === "object") {
        const limit = Number(snapshot.monthlyLimit);
        const remaining = Number(snapshot.remaining);
        if (Number.isFinite(limit) && Number.isFinite(remaining) && limit > 0 && remaining < limit) return true;
    }
    return false;
}

export async function hasUserScannedSite(
    db: FirebaseFirestore.Firestore,
    uid: string,
    userData?: Record<string, any> | null,
): Promise<boolean> {
    if (hasScannedSiteEvidence(userData)) return true;
    try {
        const apps = await db.collection("kloner_users").doc(uid).collection("kloner_apps").limit(1).get();
        if (!apps.empty) return true;
    } catch {
        // Fall through to account events.
    }
    try {
        const events = await db.collection("account_events").where("uid", "==", uid).limit(100).get();
        return events.docs.some((doc: any) => doc.data()?.event === "scan_completed");
    } catch {
        return false;
    }
}
