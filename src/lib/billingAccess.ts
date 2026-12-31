function readIntEnv(raw: string | undefined, fallback: number): number {
    if (typeof raw !== "string" || !raw.trim()) return fallback;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function readFloatEnv(raw: string | undefined, fallback: number): number {
    if (typeof raw !== "string" || !raw.trim()) return fallback;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Reversible billing knobs shared by client and server.
 *
 * `NEXT_PUBLIC_STRIPE_TRIAL_DAYS=0` disables the free trial without
 * changing the checkout architecture.
 * `NEXT_PUBLIC_FREE_PREVIEW_CREDITS` and `NEXT_PUBLIC_FREE_EDIT_CREDITS`
 * keep the free allowance small and easy to tune.
 */
export const STRIPE_TRIAL_DAYS = Math.max(0, readIntEnv(process.env.NEXT_PUBLIC_STRIPE_TRIAL_DAYS, 7));

/** Enables the early-generation paywall for free accounts, independent of country. */
export const EARLY_GENERATION_PAYWALL_ENABLED =
    process.env.NEXT_PUBLIC_EARLY_GENERATION_PAYWALL_ENABLED === "true";

export const TRIAL_CTA_LABEL =
    STRIPE_TRIAL_DAYS > 0 ? "Start for free today" : "Subscribe now";

/** CTA label used whenever the viewer is billed the moment they upgrade. */
export const BILLING_STARTS_TODAY_CTA = "Upgrade now — billing starts today";

/** Small-print line paired with BILLING_STARTS_TODAY_CTA. */
export const BILLING_STARTS_TODAY_NOTE =
    "Upgrading starts your paid plan right away and bills you today. Cancel anytime.";

/**
 * True when a checkout started by this viewer bills immediately instead of
 * starting a free trial: they are on a trial now, their trial is set to end,
 * or they have any earlier subscription history. The checkout server only
 * grants a trial to accounts with no subscription history at all, so every
 * other viewer must be told billing starts today.
 */
export function viewerBillsImmediately(billingState: unknown, hasSubscriptionHistory: unknown): boolean {
    const state = typeof billingState === "string" ? billingState.trim().toLowerCase() : "";
    if (state === "trialing" || state === "trial_cancelled") return true;
    return state === "free" && hasSubscriptionHistory === true;
}

/**
 * Exact deploy/download entitlement: paid tier (pro or agency only, not
 * enterprise or basic), stripeStatus "active", and a subscription id on
 * the stored user doc. Moved here verbatim from
 * app/api/_lib/projectDownload.ts (which re-exports it) so the billing
 * tier route and the app-builder shell can use it without importing the
 * zip and storage code. Trialing never passes on Stripe state alone, even
 * on a pro tier; an unexpired manual paid override (comp) does pass, so
 * entitlement matches the Pro label and credit pools that honour it.
 */
export function overrideUntilMs(value: unknown): number | null {
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number" && Number.isFinite(value)) {
        // Admin grants have been written both as epoch ms and epoch
        // seconds. A seconds value read as ms lands in 1970 and silently
        // expires a live comp, so normalize by magnitude.
        return value > 0 && value < 100_000_000_000 ? value * 1000 : value;
    }
    if (typeof value === "string" && value.trim()) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    if (value && typeof value === "object") {
        const candidate = value as { toDate?: unknown; toMillis?: unknown; seconds?: unknown; _seconds?: unknown };
        if (typeof candidate.toMillis === "function") {
            try {
                const ms = (candidate.toMillis as () => unknown).call(value);
                return typeof ms === "number" && Number.isFinite(ms) ? ms : null;
            } catch {
                return null;
            }
        }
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
 * Unexpired manual paid-tier override (comp/admin grant). The plan label,
 * credit pools, and billing state already honour it, so download/deploy
 * must too; otherwise a comped Pro account is labelled Pro and then
 * paywalled as free. The trial-cancelled free override never counts.
 */
export function hasActivePaidTierOverride(user: Record<string, any>, now: Date = new Date()): boolean {
    if (!user || typeof user !== "object") return false;
    for (const [tierField, untilField, reasonField] of [
        ["tierOverrideTier", "tierOverrideUntil", "tierOverrideReason"],
        ["creditsOverrideTier", "creditsOverrideUntil", "creditsOverrideReason"],
    ] as const) {
        const reason = typeof user[reasonField] === "string" ? user[reasonField].trim().toLowerCase() : "";
        if (reason === "trial_cancelled") continue;
        const tier = typeof user[tierField] === "string" ? user[tierField].trim().toLowerCase() : "";
        if (tier !== "pro" && tier !== "agency") continue;
        const untilMs = overrideUntilMs(user[untilField]);
        if (untilMs !== null && now.getTime() < untilMs) return true;
    }
    return false;
}

/**
 * Paid cancellation grace: Stripe status stays "active" with
 * cancel_at_period_end=true until the paid period ends. That user has
 * already paid for the remaining days, so tier, credits, projects, and
 * live sites stay available until stripeCurrentPeriodEnd. Trialing
 * cancellations never qualify; they pause immediately.
 */
export function hasPaidCancellationPeriodAccess(
    user: Record<string, any>,
    now: Date = new Date(),
): boolean {
    if (!user || typeof user !== "object") return false;
    if (user.stripeCancelAtPeriodEnd !== true) return false;
    if (String(user.stripeStatus || "").trim().toLowerCase() !== "active") return false;
    if (!["pro", "agency"].includes(String(user.tier || "").trim().toLowerCase())) return false;
    if (!user.stripeSubscriptionId) return false;
    const periodEndSec = typeof user.stripeCurrentPeriodEnd === "number"
        ? user.stripeCurrentPeriodEnd
        : null;
    return periodEndSec !== null && periodEndSec * 1000 > now.getTime();
}

export function canDownloadProject(user: Record<string, any>): boolean {
    if (hasActivePaidTierOverride(user)) return true;
    const activePaid = ["pro", "agency"].includes(String(user.tier || "").toLowerCase())
        && String(user.stripeStatus || "").toLowerCase() === "active"
        && Boolean(user.stripeSubscriptionId);
    if (!activePaid) return false;
    // A scheduled cancellation keeps download/deploy only through the
    // paid period. Once that date passes, a stale active mirror must not
    // keep granting paid access before the webhook or refresh lands.
    if (user.stripeCancelAtPeriodEnd === true) {
        return hasPaidCancellationPeriodAccess(user);
    }
    return true;
}

/**
 * Deploy uses the exact same effective paid entitlement as download:
 * active paid Stripe plan or unexpired paid override (comped Pro/Agency).
 * Trialing alone, expired overrides, and trial-cancelled overrides stay
 * locked. Every deploy gate must call this, never raw tier/billingState.
 */
export function canDeployProject(user: Record<string, any>): boolean {
    return canDownloadProject(user);
}

/** The canonical subscription entitlement used by dashboard and editor gates. */
export function hasSubscriptionAccess(billingState: unknown): boolean {
    const state = typeof billingState === "string" ? billingState.trim().toLowerCase() : "";
    return state === "active" || state === "trialing";
}

export const BASIC_MONTHLY_PRICE_USD = Math.max(
    1,
    readFloatEnv(
        process.env.NEXT_PUBLIC_BASIC_MONTHLY_PRICE_USD,
        readFloatEnv(process.env.NEXT_PUBLIC_PRO_MONTHLY_PRICE_USD, 29),
    ),
);

export const FREE_PREVIEW_MONTHLY_CREDITS = Math.max(
    0,
    readIntEnv(process.env.NEXT_PUBLIC_FREE_PREVIEW_CREDITS, 90),
);

export const FREE_EDIT_MONTHLY_CREDITS = Math.max(
    0,
    readIntEnv(process.env.NEXT_PUBLIC_FREE_EDIT_CREDITS, 2),
);

/**
 * Statement for one-click upgrade paywalls: the click itself charges the
 * card on file and upgrades the account, with the amount spelled out.
 */
export const ONE_CLICK_UPGRADE_CHARGE_NOTE = `Clicking upgrade charges $${BASIC_MONTHLY_PRICE_USD.toFixed(2)} to your card on file right away and upgrades your account immediately. Cancel anytime.`;
