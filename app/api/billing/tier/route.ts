// app/api/billing/tier/route.ts
import { NextRequest, NextResponse } from "next/server";
import admin from "firebase-admin";
import {
    mirrorStripeSubscriptionFieldsWithDiagnostic,
    refreshTierFromStripeForUid,
    type StripeMirrorDiagnostic,
    type UserTier,
} from "../../_lib/billing";
import { isStoredTierStale } from "../../_lib/tierFreshness";
import { isEffectiveTrialing, monthlyLimitFor } from "@/src/lib/credits";
import { canDownloadProject, hasPaidCancellationPeriodAccess, overrideUntilMs } from "@/src/lib/billingAccess";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { getAdminDb } from "../../_lib/auth";
import { getRequestCountry } from "../../_lib/earlyGenerationGate";
import { freeFirstScanStateForClient } from "../../_lib/freeFirstScan";
import {
    sendSiteAccessSuspendedEmail,
    shouldEnforceLiveSiteAccess,
    suspendUserLiveSites,
} from "@/app/api/_lib/subscriptionSiteAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const TIER_ROUTE_VERSION = "tier-route-v2-sunset-marker";
function notAttemptedMirror(userData:any): StripeMirrorDiagnostic { return { attempted:false, mirrored:false, stage:"not_attempted", attempts:[], hadStoredCustomerId:Boolean(userData?.stripeCustomerId), hadStoredSubscriptionId:Boolean(userData?.stripeSubscriptionId), resolvedStatus: typeof userData?.stripeStatus==="string"?userData.stripeStatus:null }; }

function toFirestoreTsOrDate(date: Date): any {
    const ts = (admin as any)?.firestore?.Timestamp;
    if (ts && typeof ts.fromDate === "function") return ts.fromDate(date);
    return date;
}

function endOfCurrentMonthUtc(): Date {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    const firstNextMonth = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
    return new Date(firstNextMonth.getTime() - 1);
}

function aiEditsBucketFromUserData(data: any): any {
    if (!data || typeof data !== "object") return {};
    return data["credits.aiEdits"] || (data.credits && data.credits.aiEdits) || {};
}

function serializeAiEditsCredits(data: any): {
    remaining: number | null;
    monthlyLimit: number | null;
    bonusRemaining: number | null;
    periodEndMs: number | null;
} {
    const bucket = aiEditsBucketFromUserData(data);
    const remaining = typeof bucket?.remaining === "number" && Number.isFinite(bucket.remaining) ? bucket.remaining : null;
    const monthlyLimit =
        typeof bucket?.monthlyLimit === "number" && Number.isFinite(bucket.monthlyLimit) ? bucket.monthlyLimit : null;
    const bonusRemaining =
        typeof bucket?.bonusRemaining === "number" && Number.isFinite(bucket.bonusRemaining)
            ? bucket.bonusRemaining
            : null;

    const end = toDateFromFirestoreTimestampLike(bucket?.periodEnd);
    const periodEndMs = end ? end.getTime() : null;

    return {
        remaining,
        monthlyLimit,
        bonusRemaining,
        periodEndMs,
    };
}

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

type BillingState = "free" | "active" | "trialing" | "trial_cancelled";

function getBillingState(data: any, tier: UserTier): BillingState {
    if (!data || typeof data !== "object") return tier === "free" ? "free" : "active";

    const rawReason = typeof data.tierOverrideReason === "string" ? data.tierOverrideReason : "";
    const reason = rawReason.trim().toLowerCase();
    const stripeStatus = typeof data.stripeStatus === "string" ? data.stripeStatus.trim().toLowerCase() : "";
    const cancelAtPeriodEnd = data.stripeCancelAtPeriodEnd === true;

    if (reason === "trial_cancelled" && cancelAtPeriodEnd) return "trial_cancelled";
    if (isEffectiveTrialing(data)) return "trialing";
    if (tier !== "free") return "active";
    return "free";
}

/**
 * Read-only history signal for paywall copy: true when this account has ever
 * had a subscription or used a free trial. Checkout grants a trial only to
 * accounts with no subscription history, so clients use this to avoid
 * promising a trial (or "start for free") to viewers who would be billed
 * immediately.
 */
function hasSubscriptionHistory(data: any): boolean {
    if (!data || typeof data !== "object") return false;
    if (data.freeTrialUsedAt || data.freeTrialUsed === true) return true;
    if (typeof data.stripeSubscriptionId === "string" && data.stripeSubscriptionId.trim()) return true;
    const status = typeof data.stripeStatus === "string" ? data.stripeStatus.trim().toLowerCase() : "";
    return ["canceled", "cancelled", "past_due", "unpaid", "incomplete", "incomplete_expired"].includes(status);
}

function getActiveTierOverride(data: any, now: Date): UserTier | null {
    if (!data || typeof data !== "object") return null;
    const stripeStatus = typeof data.stripeStatus === "string" ? data.stripeStatus.trim().toLowerCase() : "";

    // Both override pairs count, credits first (same precedence as
    // resolveEffectiveTier), and the expiry may be a Firestore
    // Timestamp, its serialized {_seconds} form, epoch ms, epoch
    // seconds, or an ISO string depending on which admin path wrote
    // the grant. Reading only tierOverrideTier with a toDate() expiry
    // made a credits-override comp fall through to the Stripe mirror,
    // which reported trialing and locked deploy while download passed.
    for (const [tierField, untilField, reasonField] of [
        ["creditsOverrideTier", "creditsOverrideUntil", "creditsOverrideReason"],
        ["tierOverrideTier", "tierOverrideUntil", "tierOverrideReason"],
    ] as const) {
        const rawTier = typeof data[tierField] === "string" ? data[tierField] : "";
        if (!rawTier) continue;
        const rawReason = typeof data[reasonField] === "string" ? data[reasonField] : "";
        const reason = rawReason.trim().toLowerCase();

        if (reason === "trial_cancelled") {
            if (stripeStatus === "active") continue;
            return "free";
        }

        const untilMs = overrideUntilMs(data[untilField]);
        if (untilMs === null || !(now.getTime() < untilMs)) continue;

        const t = rawTier.trim().toLowerCase();
        if (t === "free" || t === "pro" || t === "agency") return t as UserTier;
        return "free";
    }
    return null;
}

function isPaidTier(tier: unknown): boolean {
    return tier === "pro" || tier === "agency";
}

function missingStripeFields(data: any): boolean {
    if (!data || typeof data !== "object") return true;
    return !data.stripeSubscriptionId || !data.stripeStatus
        || data.stripeCurrentPeriodEnd == null || data.stripeCancelAtPeriodEnd == null;
}

/**
 * Download/deploy entitlement for the tier response. canDownloadProject
 * requires mirrored Stripe fields, so a paid tier whose mirror is still
 * empty (comp, or a real subscription the webhook/mirror has not landed
 * yet, nolantest shape: tier pro, source stripe, every Stripe field null)
 * reported canDownloadProject false while the builder enabled download.
 * The stored tier is server-only, so an active paid tier grants it
 * regardless of source/override, except trialing, bad Stripe statuses,
 * and a cancellation whose paid period has already ended.
 */
function downloadEntitlement(data: any, tier: UserTier, billingState: BillingState): boolean {
    if (canDownloadProject(data)) return true;
    if (!isPaidTier(tier) || billingState !== "active") return false;
    const status = typeof data?.stripeStatus === "string" ? data.stripeStatus.trim().toLowerCase() : "";
    if (["trialing", "past_due", "unpaid", "canceled", "cancelled", "incomplete", "incomplete_expired", "paused"].includes(status)) return false;
    if (data?.stripeCancelAtPeriodEnd === true && typeof data?.stripeCurrentPeriodEnd === "number") {
        return data.stripeCurrentPeriodEnd * 1000 > Date.now();
    }
    return true;
}

async function runSunsetMirror(uid: string, userData: any): Promise<StripeMirrorDiagnostic> {
    return mirrorStripeSubscriptionFieldsWithDiagnostic(uid, userData).catch((error) => {
        console.error("billing/tier stripe mirror failed", uid, error);
        return {
            attempted: true,
            mirrored: false,
            stage: "mirror_threw",
            attempts: [],
            hadStoredCustomerId: Boolean(userData?.stripeCustomerId),
            hadStoredSubscriptionId: Boolean(userData?.stripeSubscriptionId),
            resolvedStatus: null,
        } satisfies StripeMirrorDiagnostic;
    });
}

export async function GET(req: NextRequest) {
    return requireSessionAndMaybeCsrf(
        req,
        async ({ uid }) => {
            try {
                const db = getAdminDb();
                const { searchParams } = new URL(req.url);
                const refresh = searchParams.get("refresh") === "1";

                let tier: UserTier = "free";
                let userData: any = {};

                const userRef = db.collection("kloner_users").doc(uid);
                const snap = await userRef.get();
                if (snap.exists) {
                    userData = snap.data();
                }

                const now = new Date();
                const overrideTier = getActiveTierOverride(userData, now);
                if (overrideTier) {
                    // Override wins for access, but a real Stripe
                    // subscription behind it must still show in settings
                    // with its cancellation sunset. Mirror Stripe fields
                    // (tier and credits untouched) when forced or when
                    // the mirror has no subscription behind the comp.
                    let sunsetMirror: StripeMirrorDiagnostic | null = null;
                    if (refresh || (isPaidTier(overrideTier) && missingStripeFields(userData))) {
                        sunsetMirror = await runSunsetMirror(uid, userData);
                        if (sunsetMirror.mirrored) {
                            const freshSnap = await userRef.get();
                            if (freshSnap.exists) userData = freshSnap.data();
                        }
                    }
                    const billingState = getBillingState(userData, overrideTier);
                    return NextResponse.json(
                        {
                            uid,
                            tier: overrideTier,
                            billingState,
                            hasSubscriptionHistory: hasSubscriptionHistory(userData),
                            canDownloadProject: downloadEntitlement(userData, overrideTier, billingState),
                            canDeployProject: downloadEntitlement(userData, overrideTier, billingState),
                        freeFirstScan: freeFirstScanStateForClient({ country: getRequestCountry(req), userData }),
                            stripeStatus: userData.stripeStatus ?? null,
                            stripeSubscriptionId: userData.stripeSubscriptionId ?? null,
                            currentPeriodEnd: userData.stripeCurrentPeriodEnd ?? null,
                            cancelAtPeriodEnd: userData.stripeCancelAtPeriodEnd ?? null,
                            sunsetMirror: sunsetMirror ?? notAttemptedMirror(userData),
                            tierRouteVersion: TIER_ROUTE_VERSION,
                            source: userData.tierSource ?? "override",
                            credits: {
                                aiEdits: serializeAiEditsCredits(userData),
                            },
                        },
                        { status: 200 },
                    );
                }

                // In local development Stripe runs in test mode and may share
                // this Firestore project with production. Report its separate
                // entitlement mirror without self-healing production credits or
                // changing the canonical live tier.
                if (process.env.NODE_ENV !== "production") {
                    try {
                        await refreshTierFromStripeForUid(uid);
                        const freshSnap = await userRef.get();
                        userData = freshSnap.exists ? freshSnap.data() : {};
                    } catch (error) {
                        console.error("billing/tier dev Stripe refresh failed", error);
                    }
                    const devBilling = userData?.devStripeBilling || {};
                    const devTier = (["pro", "agency", "enterprise"].includes(devBilling.tier) ? devBilling.tier : "free") as UserTier;
                    const devStatus = typeof devBilling.status === "string" ? devBilling.status : null;
                    const billingState: BillingState = devStatus === "trialing"
                        ? "trialing"
                        : devStatus === "active" && devTier !== "free"
                            ? "active"
                            : "free";
                    return NextResponse.json({
                        uid,
                        tier: devTier,
                        billingState,
                        hasSubscriptionHistory: hasSubscriptionHistory(userData),
                        canDownloadProject: downloadEntitlement(userData, devTier, billingState),
                            canDeployProject: downloadEntitlement(userData, devTier, billingState),
                        freeFirstScan: freeFirstScanStateForClient({ country: getRequestCountry(req), userData }),
                        stripeStatus: devStatus,
                        stripeSubscriptionId: devBilling.subscriptionId ?? null,
                        currentPeriodEnd: devBilling.currentPeriodEnd ?? null,
                        cancelAtPeriodEnd: devBilling.cancelAtPeriodEnd ?? null,
                        sunsetMirror: refresh ? await runSunsetMirror(uid, userData) : notAttemptedMirror(userData),
                        tierRouteVersion: TIER_ROUTE_VERSION,
                        source: "stripe_test",
                        credits: { aiEdits: serializeAiEditsCredits(userData) },
                    }, { status: 200 });
                }

                const storedTier = (userData.tier as UserTier) || "free";

                let stripeRefreshError: string | null = null;

                // Stripe is the entitlement source of truth, but the webhook
                // mirrors it into Firestore (and stamps tierRefreshedAt on
                // every mirror write), so a fresh mirror is authoritative
                // for a read. Refresh from Stripe only when the caller asks
                // (?refresh=1, forced) or the mirror is stale (older than
                // ~15 min, not Stripe-sourced, or contradicting its own
                // Stripe fields — see tierFreshness.ts). The old code
                // refreshed on every request: a Firestore read, a Stripe
                // subscriptions.list (+ mapping/fallback lists), tier and
                // credits writes, and a live-site reconciliation per call.
                const mirrorStale = isStoredTierStale(userData);
                const shouldRefreshFromStripe = refresh || mirrorStale;
                let refreshRan = false;
                if (shouldRefreshFromStripe) {
                    try {
                        tier = await refreshTierFromStripeForUid(uid, refresh ? { force: true } : { allowCached: true });
                        refreshRan = true;
                        const freshSnap = await userRef.get();
                        userData = freshSnap.exists ? freshSnap.data() : {};
                    } catch (e: any) {
                        // Stripe refresh is best-effort; never hard-fail the UI.
                        const abuseCheckPending = e?.code === "STRIPE_CHECKOUT_ABUSE_CHECK_FAILED";
                        tier = abuseCheckPending ? "free" : storedTier;
                        if (abuseCheckPending) {
                            userData = { ...userData, tier: "free", tierSource: "abuse_blocklist_pending" };
                        }
                        stripeRefreshError =
                            typeof e?.message === "string" && e.message
                                ? e.message
                                : "stripe_refresh_failed";
                    }
                } else {
                    tier = storedTier;
                }

                // Self-heal and live-site reconciliation only run when a
                // refresh actually ran (or the tier changed, e.g. the abuse
                // block above): on a fresh mirror they would re-derive the
                // same state while paying Firestore writes and Vercel
                // lookups on every tier read.
                const tierChanged = tier !== storedTier;
                if (refreshRan || tierChanged) {
                    // Self-heal: keep credits.aiEdits in sync with the tier.
                    // This fixes cases where preview/snapshot look correct (due to usage) but aiEdits stayed at free-tier.
                    try {
                    const expected = monthlyLimitFor(tier, "edit", userData?.stripeStatus === "trialing");
                    const bucket = aiEditsBucketFromUserData(userData);
                    const currentRemaining =
                        bucket && typeof bucket.remaining === "number" && Number.isFinite(bucket.remaining) && bucket.remaining >= 0
                            ? bucket.remaining
                            : null;
                    const currentMonthly =
                        bucket && typeof bucket.monthlyLimit === "number" && bucket.monthlyLimit >= 0
                            ? bucket.monthlyLimit
                            : null;

                    if (currentMonthly !== expected) {
                        const stripePeriodEndSec =
                            typeof userData?.stripeCurrentPeriodEnd === "number" ? userData.stripeCurrentPeriodEnd : null;
                        const periodEndDate =
                            stripePeriodEndSec && stripePeriodEndSec > 0
                                ? new Date(stripePeriodEndSec * 1000)
                                : endOfCurrentMonthUtc();

                        // IMPORTANT: remaining may include paid top-ups.
                        // On tier change, reset the *monthly* portion to the new expected limit,
                        // but preserve any purchased bonus credits.
                        const bonusRaw = (bucket as any)?.bonusRemaining;
                        const bonus =
                            typeof bonusRaw === "number" && Number.isFinite(bonusRaw) && bonusRaw >= 0
                                ? Math.floor(bonusRaw)
                                : currentRemaining !== null && currentMonthly !== null
                                    ? Math.max(0, currentRemaining - currentMonthly)
                                    : 0;

                        const nextBucket: any =
                            expected === 0
                                ? { monthlyLimit: 0, remaining: null, periodEnd: toFirestoreTsOrDate(periodEndDate) }
                                : {
                                    monthlyLimit: expected,
                                    periodEnd: toFirestoreTsOrDate(periodEndDate),
                                    remaining: expected + bonus,
                                    ...(bonus > 0 ? { bonusRemaining: bonus } : {}),
                                };

                        await userRef.set({ "credits.aiEdits": nextBucket }, { merge: true });

                        const after = await userRef.get();
                        userData = after.exists ? after.data() : userData;
                    }
                } catch (e) {
                    console.error("billing/tier aiEdits self-heal failed", e);
                }
                }

                // Reconcile live-site access on reads too. This covers cancellations
                // that happened before the webhook/enforcement deployment and keeps
                // Stripe authoritative even if a webhook was delayed or missed.
                // Gated on a refresh having run (or the tier having changed):
                // a fresh mirror was just verified against Stripe, so there is
                // nothing new to reconcile. Note this means a webhook-driven
                // downgrade waits for the next refresh (at most ~15 min) before
                // its sites are suspended here; the download/deploy gates still
                // enforce immediately.
                const normalizedStripeStatus =
                    typeof userData?.stripeStatus === "string" ? userData.stripeStatus.trim().toLowerCase() : "";
                // Paid cancellation keeps live sites until the paid
                // period ends. Trial cancellation and ended periods
                // suspend as before.
                const paidCancelAccess = hasPaidCancellationPeriodAccess(userData);
                const shouldSuspendSites =
                    !paidCancelAccess &&
                    (userData?.stripeCancelAtPeriodEnd === true ||
                        ["canceled", "unpaid", "past_due", "incomplete", "incomplete_expired", "paused"].includes(normalizedStripeStatus));
                if ((refreshRan || tierChanged) && shouldSuspendSites && shouldEnforceLiveSiteAccess()) {
                    try {
                        const result = await suspendUserLiveSites(
                            uid,
                            userData?.stripeCancelAtPeriodEnd === true ? "subscription_cancelled" : "payment_failed",
                        );
                        if (result.suspended > 0) {
                            const authUser = await admin.auth().getUser(uid).catch(() => null);
                            const email = authUser?.email?.trim() || "";
                            if (email) {
                                await sendSiteAccessSuspendedEmail({
                                    uid,
                                    email,
                                    name: authUser?.displayName || null,
                                    reason: userData?.stripeCancelAtPeriodEnd === true ? "subscription_cancelled" : "payment_failed",
                                });
                            }
                        }
                    } catch (error) {
                        console.error("billing/tier live-site reconciliation failed", error);
                    }
                }

                // Paid tier with no mirrored subscription (comp stored as
                // tier, override shape unrecognized, missed webhook):
                // mirror Stripe fields so settings does not label a real
                // subscription a comp plan with no sunset.
                let sunsetMirror: StripeMirrorDiagnostic | null = null;
                // Always mirror on refresh=1 so the response always
                // carries a sunsetMirror diagnostic, and mirror any paid
                // tier (effective or stored, any source/override shape)
                // whose Stripe fields are incomplete.
                if (refresh || ((isPaidTier(tier) || isPaidTier(storedTier)) && missingStripeFields(userData))) {
                    sunsetMirror = await runSunsetMirror(uid, userData);
                    if (sunsetMirror.mirrored) {
                        const freshSnap = await userRef.get();
                        if (freshSnap.exists) userData = freshSnap.data();
                    }
                }

                const billingState = getBillingState(userData, tier);
                return NextResponse.json(
                    {
                        uid,
                        tier,
                        billingState,
                        hasSubscriptionHistory: hasSubscriptionHistory(userData),
                        canDownloadProject: downloadEntitlement(userData, tier, billingState),
                            canDeployProject: downloadEntitlement(userData, tier, billingState),
                        freeFirstScan: freeFirstScanStateForClient({ country: getRequestCountry(req), userData }),
                        stripeStatus: userData.stripeStatus ?? null,
                        stripeSubscriptionId: userData.stripeSubscriptionId ?? null,
                        currentPeriodEnd: userData.stripeCurrentPeriodEnd ?? null,
                        cancelAtPeriodEnd: userData.stripeCancelAtPeriodEnd ?? null,
                        sunsetMirror: sunsetMirror ?? notAttemptedMirror(userData),
                        tierRouteVersion: TIER_ROUTE_VERSION,
                        source: userData.tierSource ?? "stripe",
                        stripeRefreshError,
                        credits: {
                            aiEdits: serializeAiEditsCredits(userData),
                        },
                    },
                    { status: 200 }
                );
            } catch (err) {
                console.error("billing/tier error", err);
                return NextResponse.json(
                    { error: "Internal error", tierRouteVersion: TIER_ROUTE_VERSION, sunsetMirror: null },
                    { status: 500 }
                );
            }
        },
        { methods: ["GET"] }
    );
}
