// app/api/_lib/billing.ts
import admin from "firebase-admin";
import { getStripe } from "@/lib/stripe";
import { monthlyLimitFor, TRIAL_AI_EDIT_CHANGE_LIMIT, type CreditKind as CoreCreditKind } from "@/src/lib/credits";
import { AI_EDIT_CREDIT_COST } from "@/src/lib/aiEditCredits";
import { captureCriticalEvent, captureException } from "@/lib/observability";
import { checkStripeCheckoutAbuse } from "@/app/api/_lib/stripeCheckoutAbuse";
import { isStoredTierStale } from "./tierFreshness";

export type UserTier = "free" | "pro" | "agency";
export type Tier = UserTier;

const DEFAULT_PAYMENT_FAILURE_GRACE_DAYS = 3;

const stripe = getStripe();

if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT missing");

    let credJson: admin.ServiceAccount;
    try {
        credJson = JSON.parse(raw);
    } catch {
        const decoded = Buffer.from(raw, "base64").toString("utf8");
        credJson = JSON.parse(decoded);
    }

    admin.initializeApp({
        credential: admin.credential.cert(credJson),
    });
}

const db = admin.firestore();
const RECOVERY_OFFER_MIN_INACTIVE_MS = 30 * 60 * 1000;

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

export async function getCustomerIdForUid(uid: string): Promise<string | null> {
    // Primary: your real schema (from your screenshot)
    const userSnap = await db.collection("kloner_users").doc(uid).get();
    if (userSnap.exists) {
        const v = userSnap.get("stripeCustomerId");
        if (typeof v === "string" && v) return v;
    }

    // Fallbacks (older schemas)
    const legacy1 = await db
        .collection("stripe_customers")
        .doc(uid)
        .get()
        .catch(() => null as any);
    if (legacy1?.exists) {
        const v = legacy1.get("customerId") ?? legacy1.get("id");
        if (typeof v === "string" && v) return v;
    }

    const legacy2 = await db
        .collection("users")
        .doc(uid)
        .get()
        .catch(() => null as any);
    if (legacy2?.exists) {
        const v = legacy2.get("stripeCustomerId");
        if (typeof v === "string" && v) return v;
    }

    return null;
}

export async function getSubscriptionIdForUid(uid: string): Promise<string | null> {
    const userSnap = await db.collection("kloner_users").doc(uid).get();
    if (userSnap.exists) {
        const v = userSnap.get("stripeSubscriptionId");
        if (typeof v === "string" && v) return v;
    }
    return null;
}

/** Map Stripe price IDs (test + live) to an internal tier string. */
export function mapPriceToTier(priceId: string | null | undefined): UserTier {
    if (!priceId) return "free";

    const proIds = [
        process.env.STRIPE_PRICE_BASIC_TEST,
        process.env.STRIPE_PRICE_PRO_TEST,
        // Production (live) env var (used by create-checkout-session)
        process.env.STRIPE_PRICE_BASIC_PROD,
        process.env.STRIPE_PRICE_PRO_PROD,
    ].filter(Boolean) as string[];

    const agencyIds = [
        process.env.STRIPE_PRICE_AGENCY_TEST,
        process.env.STRIPE_PRICE_PRO_AGENCY,
        process.env.STRIPE_PRICE_AGENCY_PROD,
    ].filter(Boolean) as string[];

    if (proIds.includes(priceId)) return "pro";
    if (agencyIds.includes(priceId)) return "agency";

    console.warn("mapPriceToTier: unknown price id", priceId);
    return "free";
}

/**
 * Use Stripe currentPeriodEnd if present, else end of current calendar month (UTC).
 */
function computeCreditPeriodEnd(stripeData?: { currentPeriodEnd?: number | null }): Date {
    if (typeof stripeData?.currentPeriodEnd === "number") {
        // Stripe gives seconds since epoch
        return new Date(stripeData.currentPeriodEnd * 1000);
    }

    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth(); // 0-based
    const firstNextMonth = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
    return new Date(firstNextMonth.getTime() - 1);
}

function readAiEditsBucket(data: any): Record<string, any> | null {
    const bucket = data?.["credits.aiEdits"] || (data?.credits && data.credits.aiEdits) || null;
    return bucket && typeof bucket === "object" ? bucket : null;
}

function normalizeNonNegativeInt(value: unknown): number | null {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
    return Math.floor(value);
}

function inferBonusRemaining(bucket: Record<string, any> | null): number {
    if (!bucket) return 0;

    const explicit = normalizeNonNegativeInt((bucket as any).bonusRemaining);
    if (explicit !== null) return explicit;

    const remaining = normalizeNonNegativeInt((bucket as any).remaining);
    const monthlyLimit = normalizeNonNegativeInt((bucket as any).monthlyLimit);
    if (remaining !== null && monthlyLimit !== null) {
        return Math.max(0, remaining - monthlyLimit);
    }

    return 0;
}

export async function setUserTierFromStripe(
    uid: string,
    tier: Tier,
    stripeData?: {
        customerId?: string | null;
        subscriptionId?: string | null;
        priceId?: string | null;
        status?: string | null;
        currentPeriodEnd?: number | null; // unix seconds
        trialEnd?: number | null; // unix seconds
        cancelAtPeriodEnd?: boolean | null;
    },
): Promise<void> {
    const userRef = db.collection("kloner_users").doc(uid);

    // Read existing to decide whether to reset credits
    const existingSnap = await userRef.get();
    const existingData = existingSnap.exists ? (existingSnap.data() as any) : {};

    const previousTier: Tier | undefined = existingData.tier;
    const previousStripeStatus = typeof existingData.stripeStatus === "string" ? existingData.stripeStatus : null;
    const nextStripeStatus = typeof stripeData?.status === "string" ? stripeData.status : previousStripeStatus;
    const trialStatusChanged = (previousStripeStatus === "trialing") !== (nextStripeStatus === "trialing");
    const isTrialing = nextStripeStatus === "trialing";
    const previousStripePeriodEnd: number | undefined =
        typeof existingData.stripeCurrentPeriodEnd === "number"
            ? existingData.stripeCurrentPeriodEnd
            : undefined;

    const newStripePeriodEnd: number | undefined =
        stripeData && typeof stripeData.currentPeriodEnd === "number"
            ? stripeData.currentPeriodEnd
            : undefined;

    // Restoring a paid user who cancelled inside the same paid period
    // (for example a mirror downgraded by the old immediate-revoke rule)
    // must not refill credits. Their remaining allocated balance is
    // preserved and only the limits are healed back to the paid tier.
    const restoringSamePaidPeriod =
        existingSnap.exists &&
        previousTier === "free" &&
        tier !== "free" &&
        previousStripeStatus === "active" &&
        nextStripeStatus === "active" &&
        stripeData?.cancelAtPeriodEnd === true &&
        typeof newStripePeriodEnd === "number" &&
        newStripePeriodEnd === previousStripePeriodEnd &&
        newStripePeriodEnd * 1000 > Date.now();

    // Only reset credits when:
    //  - first time (no doc), OR
    //  - tier changed, OR
    //  - Stripe period boundary changed (new billing cycle)
    const shouldResetCredits =
        !restoringSamePaidPeriod &&
        (!existingSnap.exists ||
            previousTier !== tier ||
            trialStatusChanged ||
            (newStripePeriodEnd && newStripePeriodEnd !== previousStripePeriodEnd));

    const update: Record<string, unknown> = {
        tier,
        tierSource: "stripe",
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        // Stamp every mirror write so read paths can tell a fresh mirror
        // from a stale one without a Stripe round-trip (see tierFreshness.ts).
        // The Stripe webhook writes through here too, so it keeps the
        // stamp current.
        tierRefreshedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    if (isTrialing && (previousStripeStatus !== "trialing" || typeof existingData.trialAiChangesUsed !== "number")) {
        const priorAiBucket = readAiEditsBucket(existingData);
        const priorMonthlyLimit = typeof priorAiBucket?.monthlyLimit === "number" ? priorAiBucket.monthlyLimit : 0;
        const priorRemaining = typeof priorAiBucket?.remaining === "number" ? priorAiBucket.remaining : priorMonthlyLimit;
        const priorBonus = inferBonusRemaining(priorAiBucket);
        const priorMonthlyRemaining = Math.max(0, Math.min(priorMonthlyLimit, priorRemaining - priorBonus));
        const inferredUsed = previousStripeStatus === "trialing"
            ? Math.min(TRIAL_AI_EDIT_CHANGE_LIMIT, Math.floor(Math.max(0, priorMonthlyLimit - priorMonthlyRemaining) / AI_EDIT_CREDIT_COST))
            : 0;
        update.trialAiChangesUsed = inferredUsed;
        update.trialAiChangesLimit = TRIAL_AI_EDIT_CHANGE_LIMIT;
    }

    // Mirror Stripe fields onto kloner_users, including nulls to clear stale state
    if (stripeData) {
        if ("customerId" in stripeData) update.stripeCustomerId = stripeData.customerId ?? null;
        if ("subscriptionId" in stripeData)
            update.stripeSubscriptionId = stripeData.subscriptionId ?? null;
        if ("priceId" in stripeData) update.stripePriceId = stripeData.priceId ?? null;
        if ("status" in stripeData) update.stripeStatus = stripeData.status ?? null;
        if ("currentPeriodEnd" in stripeData)
            update.stripeCurrentPeriodEnd =
                typeof stripeData.currentPeriodEnd === "number" ? stripeData.currentPeriodEnd : null;
        if ("trialEnd" in stripeData)
            update.stripeTrialEnd = typeof stripeData.trialEnd === "number" ? stripeData.trialEnd : null;
        if ("cancelAtPeriodEnd" in stripeData)
            update.stripeCancelAtPeriodEnd =
                typeof stripeData.cancelAtPeriodEnd === "boolean" ? stripeData.cancelAtPeriodEnd : null;
    }

    if (shouldResetCredits) {
        // Compute new limits for this tier from central credit config
        const previewLimit = monthlyLimitFor(tier, "preview" as CoreCreditKind, isTrialing);
        const screenshotLimit = monthlyLimitFor(tier, "screenshot" as CoreCreditKind, isTrialing);
        const editLimit = monthlyLimitFor(tier, "edit" as CoreCreditKind, isTrialing);

        // Decide what period end to attach to reset credits
        const periodEndDate = computeCreditPeriodEnd(stripeData);
        const periodEndTs = admin.firestore.Timestamp.fromDate(periodEndDate);

        if (previewLimit !== undefined && previewLimit !== null) {
            update["credits.preview"] =
                previewLimit === 0
                    ? { monthlyLimit: 0, remaining: null, periodEnd: periodEndTs }
                    : { monthlyLimit: previewLimit, remaining: previewLimit, periodEnd: periodEndTs };
        }

        if (screenshotLimit !== undefined && screenshotLimit !== null) {
            update["credits.snapshot"] =
                screenshotLimit === 0
                    ? { monthlyLimit: 0, remaining: null, periodEnd: periodEndTs }
                    : { monthlyLimit: screenshotLimit, remaining: screenshotLimit, periodEnd: periodEndTs };
        }

        if (editLimit !== undefined && editLimit !== null) {
            const existingAiBucket = readAiEditsBucket(existingData);
            const existingBonus = inferBonusRemaining(existingAiBucket);
            update["credits.aiEdits"] =
                editLimit === 0
                    ? {
                          monthlyLimit: 0,
                          remaining: null,
                          periodEnd: periodEndTs,
                          ...(existingBonus > 0 ? { bonusRemaining: existingBonus } : {}),
                      }
                    : {
                          monthlyLimit: editLimit,
                          remaining: editLimit + existingBonus,
                          periodEnd: periodEndTs,
                          ...(existingBonus > 0 ? { bonusRemaining: existingBonus } : {}),
                      };
        }
    } else {
        // Self-heal: if aiEdits bucket is out of sync with the tier, fix it without forcing
        // a full credit reset for other buckets.
        const editLimit = monthlyLimitFor(tier, "edit" as CoreCreditKind, isTrialing);
        if (editLimit !== undefined && editLimit !== null) {
            const rawBucket = readAiEditsBucket(existingData);

            const currentMonthly =
                rawBucket && typeof rawBucket.monthlyLimit === "number" && rawBucket.monthlyLimit >= 0
                    ? rawBucket.monthlyLimit
                    : null;

            if (currentMonthly !== editLimit) {
                const periodEndDate = computeCreditPeriodEnd(stripeData);
                const periodEndTs = admin.firestore.Timestamp.fromDate(periodEndDate);
                const existingBonus = inferBonusRemaining(rawBucket);
                const existingRemaining =
                    rawBucket && typeof rawBucket.remaining === "number" && rawBucket.remaining >= 0
                        ? rawBucket.remaining
                        : null;
                update["credits.aiEdits"] =
                    editLimit === 0
                        ? {
                              monthlyLimit: 0,
                              remaining: null,
                              periodEnd: periodEndTs,
                              ...(existingBonus > 0 ? { bonusRemaining: existingBonus } : {}),
                          }
                        : {
                              monthlyLimit: editLimit,
                              // Same-period restoration keeps the balance
                              // that was left, capped at the paid limit
                              // plus bonus. Other self-heals keep the
                              // existing refill behavior.
                              remaining: restoringSamePaidPeriod && existingRemaining !== null
                                  ? Math.max(0, Math.min(existingRemaining, editLimit + existingBonus))
                                  : editLimit + existingBonus,
                              periodEnd: periodEndTs,
                              ...(existingBonus > 0 ? { bonusRemaining: existingBonus } : {}),
                          };
            }
        }

        const screenshotLimit = monthlyLimitFor(tier, "screenshot" as CoreCreditKind, isTrialing);
        const snapshotBucket = existingData?.["credits.snapshot"] || existingData?.credits?.snapshot || {};
        const currentSnapshotLimit = typeof snapshotBucket.monthlyLimit === "number" ? snapshotBucket.monthlyLimit : null;
        if (currentSnapshotLimit !== screenshotLimit) {
            const periodEndTs = admin.firestore.Timestamp.fromDate(computeCreditPeriodEnd(stripeData));
            const currentRemaining = typeof snapshotBucket.remaining === "number" ? snapshotBucket.remaining : screenshotLimit;
            update["credits.snapshot"] = {
                monthlyLimit: screenshotLimit,
                remaining: screenshotLimit === 0 ? null : Math.max(0, Math.min(currentRemaining, screenshotLimit)),
                periodEnd: periodEndTs,
            };
        }

        if (restoringSamePaidPeriod) {
            const previewLimit = monthlyLimitFor(tier, "preview" as CoreCreditKind, isTrialing);
            const previewBucket = existingData?.["credits.preview"] || existingData?.credits?.preview || {};
            const currentPreviewLimit = typeof previewBucket.monthlyLimit === "number" ? previewBucket.monthlyLimit : null;
            if (currentPreviewLimit !== previewLimit) {
                const periodEndTs = admin.firestore.Timestamp.fromDate(computeCreditPeriodEnd(stripeData));
                const currentRemaining = typeof previewBucket.remaining === "number" ? previewBucket.remaining : previewLimit;
                update["credits.preview"] = {
                    monthlyLimit: previewLimit,
                    remaining: previewLimit === 0 ? null : Math.max(0, Math.min(currentRemaining, previewLimit)),
                    periodEnd: periodEndTs,
                };
            }
        }
    }

    // Apply tier metadata (and optional credit reset) in one write
    await userRef.set(update, { merge: true });

    // Update custom claims without clearing existing ones
    const user = await admin.auth().getUser(uid);
    const existingClaims = user.customClaims || {};

    const newClaims = {
        ...existingClaims,
        tier,
        userTier: tier,
    };

    await admin.auth().setCustomUserClaims(uid, newClaims);
}

/** Helper: lookup uid for a Stripe customer */
export async function getUidForStripeCustomer(customerId: string): Promise<string | null> {
    const ref = db.collection("stripe_customers").doc(customerId);
    const snap = await ref.get();
    if (!snap.exists) return null;
    const data = snap.data() as { uid?: string };
    return data?.uid ?? null;
}

/** Helper: store mapping of Stripe customer to uid */
export async function linkCustomerToUid(customerId: string, uid: string) {
    const ref = db.collection("stripe_customers").doc(customerId);
    await ref.set(
        {
            uid,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true },
    );
}

function pickBestSubscription(subs: any[]): any | null {
    if (!subs?.length) return null;

    const priority = new Map<string, number>([
        ["active", 1],
        ["trialing", 2],
        ["past_due", 3],
        ["unpaid", 4],
        ["incomplete", 5],
        ["incomplete_expired", 6],
        ["paused", 7],
        ["canceled", 99],
    ]);

    const scored = subs
        .map((s) => {
            const st = typeof s?.status === "string" ? s.status : "canceled";
            const score = priority.get(st) ?? 50;
            const created = typeof s?.created === "number" ? s.created : 0;
            return { s, score, created };
        })
        .sort((a, b) => a.score - b.score || b.created - a.created);

    return scored[0]?.s ?? subs[0];
}

/**
 * Mirror Stripe subscription fields onto kloner_users without touching
 * tier, tierSource, or credits. A comp/override grant wins for access,
 * but it must not mask a real Stripe subscription: settings needs the
 * subscription id, status, cancel_at_period_end, and period end to show
 * the sunset instead of "comp plan, no Stripe subscription". Best
 * effort: returns false when no customer/subscription can be resolved.
 *
 * The diagnostic variant exists because three sunset fixes in a row
 * could not be proven from outside: every resolution branch swallowed
 * its error and the tier route returned the same comp shape whether
 * the mirror never ran, Stripe resolution failed, or the Firestore
 * write failed. Attempts record stage, count, and Stripe error code
 * only, never secrets or payment details.
 */
export type StripeMirrorAttempt = {
    stage: string;
    ok: boolean;
    count: number;
    errorCode: string | null;
};

export type StripeMirrorDiagnostic = {
    attempted: boolean;
    mirrored: boolean;
    stage: string;
    attempts: StripeMirrorAttempt[];
    hadStoredCustomerId: boolean;
    hadStoredSubscriptionId: boolean;
    resolvedStatus: string | null;
};

function stripeErrorCode(error: any): string | null {
    const code = error?.code || error?.raw?.code || error?.type || error?.rawType;
    return typeof code === "string" && code ? code.slice(0, 80) : "unknown_error";
}

function subscriptionIsLive(sub: any): boolean {
    const status = typeof sub?.status === "string" ? sub.status.trim().toLowerCase() : "";
    return ["active", "trialing", "past_due", "unpaid", "incomplete"].includes(status);
}

export async function mirrorStripeSubscriptionFieldsWithDiagnostic(
    uid: string,
    data?: any,
): Promise<StripeMirrorDiagnostic> {
    const attempts: StripeMirrorAttempt[] = [];
    const userRef = db.collection("kloner_users").doc(uid);
    let userData = data;
    if (!userData || typeof userData !== "object") {
        const snap = await userRef.get();
        userData = snap.exists ? (snap.data() as any) : {};
    }

    const storedCustomerId: string | undefined =
        typeof userData.stripeCustomerId === "string" && userData.stripeCustomerId
            ? userData.stripeCustomerId
            : undefined;
    const storedSubscriptionId: string | undefined =
        typeof userData.stripeSubscriptionId === "string" && userData.stripeSubscriptionId
            ? userData.stripeSubscriptionId
            : undefined;
    let customerId = storedCustomerId;

    const listForCustomer = async (id: string) =>
        stripe.subscriptions.list({ customer: id, status: "all", limit: 10 });

    // A stale customer with only a canceled subscription must not stop
    // resolution: keep it as a fallback, but keep searching for a live
    // subscription on another customer for the same uid.
    let fallback: { customerId: string; subs: any } | null = null;
    let subs: any = null;

    const consider = async (stage: string, id: string): Promise<boolean> => {
        try {
            const candidate = await listForCustomer(id);
            const count = candidate?.data?.length ?? 0;
            attempts.push({ stage, ok: count > 0, count, errorCode: null });
            if (!count) return false;
            if (candidate.data.some(subscriptionIsLive)) {
                customerId = id;
                subs = candidate;
                return true;
            }
            if (!fallback) fallback = { customerId: id, subs: candidate };
            return false;
        } catch (error) {
            attempts.push({ stage, ok: false, count: 0, errorCode: stripeErrorCode(error) });
            return false;
        }
    };

    if (customerId) {
        await consider("stored_customer", customerId);
    }
    if (!subs?.data?.length) {
        try {
            const mappings = await db.collection("stripe_customers").where("uid", "==", uid).get();
            attempts.push({
                stage: "customer_mapping_query",
                ok: mappings.docs.length > 0,
                count: mappings.docs.length,
                errorCode: null,
            });
            for (const mapping of mappings.docs) {
                if (!mapping.id) continue;
                // Do not skip the stored customer here: if its first
                // list failed or came back empty, this is the retry.
                if (await consider("customer_mapping", mapping.id)) break;
            }
        } catch (error) {
            attempts.push({
                stage: "customer_mapping_query",
                ok: false,
                count: 0,
                errorCode: stripeErrorCode(error),
            });
        }
    }
    if (!subs?.data?.length) {
        // A subscription created outside checkout (support/test tooling)
        // may have no stripeCustomerId on the user doc and no
        // stripe_customers mapping, so the lookups above resolve nothing
        // and settings keeps showing a bare comp plan. Stripe customers
        // created by Kloner carry firebaseUid metadata; search that as
        // the last resolution path and link the mapping on success.
        try {
            const safeUid = uid.replace(/[^A-Za-z0-9_-]/g, "");
            const found = safeUid
                ? await stripe.customers.search({
                      query: `metadata['firebaseUid']:'${safeUid}'`,
                      limit: 10,
                  })
                : null;
            attempts.push({
                stage: "customers_search",
                ok: (found?.data?.length ?? 0) > 0,
                count: found?.data?.length ?? 0,
                errorCode: null,
            });
            for (const candidateCustomer of found?.data ?? []) {
                if (!candidateCustomer?.id) continue;
                if (await consider("customers_search_customer", candidateCustomer.id)) {
                    await linkCustomerToUid(candidateCustomer.id, uid).catch(() => undefined);
                    break;
                }
            }
        } catch (error) {
            attempts.push({
                stage: "customers_search",
                ok: false,
                count: 0,
                errorCode: stripeErrorCode(error),
            });
        }
    }
    if (!subs?.data?.length) {
        // Subscription itself may carry firebaseUid metadata even when
        // customer metadata search misses (created outside checkout).
        try {
            const safeUid = uid.replace(/[^A-Za-z0-9_-]/g, "");
            const found = safeUid && typeof (stripe.subscriptions as any).search === "function"
                ? await (stripe.subscriptions as any).search({
                      query: `metadata['firebaseUid']:'${safeUid}'`,
                      limit: 10,
                  })
                : null;
            attempts.push({
                stage: "subscriptions_search",
                ok: (found?.data?.length ?? 0) > 0,
                count: found?.data?.length ?? 0,
                errorCode: null,
            });
            if (found?.data?.length) {
                const best = pickBestSubscription(found.data as any[]);
                const owner = typeof best?.customer === "string" ? best.customer : best?.customer?.id;
                if (owner) {
                    customerId = owner;
                    subs = found;
                    await linkCustomerToUid(owner, uid).catch(() => undefined);
                }
            }
        } catch (error) {
            attempts.push({
                stage: "subscriptions_search",
                ok: false,
                count: 0,
                errorCode: stripeErrorCode(error),
            });
        }
    }
    if (!subs?.data?.length && storedSubscriptionId && typeof (stripe.subscriptions as any).retrieve === "function") {
        try {
            const sub = await (stripe.subscriptions as any).retrieve(storedSubscriptionId);
            attempts.push({ stage: "stored_subscription_retrieve", ok: Boolean(sub?.id), count: sub?.id ? 1 : 0, errorCode: null });
            const owner = typeof sub?.customer === "string" ? sub.customer : sub?.customer?.id;
            if (sub?.id && owner) {
                customerId = owner;
                subs = { data: [sub] };
            }
        } catch (error) {
            attempts.push({
                stage: "stored_subscription_retrieve",
                ok: false,
                count: 0,
                errorCode: stripeErrorCode(error),
            });
        }
    }
    const fallbackSnapshot = fallback as { customerId: string; subs: any } | null;
    if (!subs?.data?.length && fallbackSnapshot) {
        customerId = fallbackSnapshot.customerId;
        subs = fallbackSnapshot.subs;
        attempts.push({ stage: "stale_fallback", ok: true, count: subs.data.length, errorCode: null });
    }

    const finish = (mirrored: boolean, stage: string, resolvedStatus: string | null): StripeMirrorDiagnostic => {
        const diagnostic: StripeMirrorDiagnostic = {
            attempted: true,
            mirrored,
            stage,
            attempts,
            hadStoredCustomerId: Boolean(storedCustomerId),
            hadStoredSubscriptionId: Boolean(storedSubscriptionId),
            resolvedStatus,
        };
        console.error("[kloner] stripe_mirror_diagnostic", JSON.stringify({ uid, ...diagnostic }));
        return diagnostic;
    };

    if (!customerId || !subs?.data?.length) {
        return finish(false, "unresolved", null);
    }

    const sub: any = pickBestSubscription(subs.data as any[]);
    if (!sub) return finish(false, "no_subscription_picked", null);
    const item = sub.items?.data?.[0];
    const periodEnd =
        typeof sub.current_period_end === "number"
            ? sub.current_period_end
            : typeof item?.current_period_end === "number"
              ? item.current_period_end
              : null;

    try {
        await userRef.set(
            {
                stripeCustomerId: customerId,
                stripeSubscriptionId: typeof sub.id === "string" ? sub.id : null,
                stripePriceId: typeof item?.price?.id === "string" ? item.price.id : null,
                stripeStatus: typeof sub.status === "string" ? sub.status : null,
                stripeCurrentPeriodEnd: periodEnd,
                stripeTrialEnd: typeof sub.trial_end === "number" ? sub.trial_end : null,
                stripeCancelAtPeriodEnd:
                    typeof sub.cancel_at_period_end === "boolean" ? sub.cancel_at_period_end : null,
                tierRefreshedAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true },
        );
    } catch (error) {
        attempts.push({ stage: "firestore_write", ok: false, count: 0, errorCode: stripeErrorCode(error) });
        return finish(false, "firestore_write_failed", typeof sub.status === "string" ? sub.status : null);
    }
    attempts.push({ stage: "firestore_write", ok: true, count: 1, errorCode: null });
    return finish(true, "mirrored", typeof sub.status === "string" ? sub.status : null);
}

export async function mirrorStripeSubscriptionFieldsForUid(uid: string, data?: any): Promise<boolean> {
    const diagnostic = await mirrorStripeSubscriptionFieldsWithDiagnostic(uid, data);
    return diagnostic.mirrored;
}

function readPaymentFailureGraceSeconds(): number {
    const raw = process.env.STRIPE_SUBSCRIPTION_PAYMENT_GRACE_DAYS;
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    const days = Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_PAYMENT_FAILURE_GRACE_DAYS;
    return days * 24 * 60 * 60;
}

/**
 * True only when Stripe shows a paid invoice with money actually paid.
 * A $0 trial invoice is status paid but proves no payment. Null means
 * the lookup could not prove either way; callers keep the short,
 * correctly anchored grace instead of cutting a paying customer off on
 * a transient Stripe read failure.
 */
export async function hasCustomerEverPaid(customerId: string | null | undefined): Promise<boolean | null> {
    if (!customerId) return false;
    try {
        const invoices = await stripe.invoices.list({ customer: customerId, status: "paid", limit: 100 });
        return (invoices.data as any[]).some(
            (invoice) => typeof invoice?.amount_paid === "number" && invoice.amount_paid > 0,
        );
    } catch {
        return null;
    }
}

export function effectiveTierFromStripeSubscription(params: {
    mappedTier: Tier;
    status?: string | null;
    currentPeriodStart?: number | null;
    currentPeriodEnd?: number | null;
    trialEnd?: number | null;
    cancelAtPeriodEnd?: boolean | null;
    created?: number | null;
    hasEverPaid?: boolean | null;
    nowMs?: number;
}): Tier {
    const {
        mappedTier,
        status,
        currentPeriodStart,
        currentPeriodEnd,
        trialEnd,
        cancelAtPeriodEnd,
        created,
        hasEverPaid,
        nowMs = Date.now(),
    } = params;

    const normalized = typeof status === "string" ? status.trim().toLowerCase() : "";
    const nowSecForCancel = Math.floor(nowMs / 1000);
    // Trial cancellation pauses immediately. Paid cancellation is
    // different: Stripe keeps status `active` with
    // cancel_at_period_end=true until current_period_end, and the user
    // has already paid for those remaining days, so the mapped tier
    // stays until that date and drops to free after it.
    if (cancelAtPeriodEnd === true && normalized === "trialing") return "free";
    if (normalized === "active") {
        if (
            cancelAtPeriodEnd === true &&
            typeof currentPeriodEnd === "number" &&
            Number.isFinite(currentPeriodEnd) &&
            currentPeriodEnd <= nowSecForCancel
        ) {
            return "free";
        }
        return mappedTier;
    }
    if (normalized === "trialing") return mappedTier;

    // Payment failed after the customer already paid once: keep paid access
    // for a short grace window so a retrying card does not cut them off at
    // once. "incomplete" is NOT a grace state: the first payment never
    // completed (for example a 3D Secure check that is still open), so there
    // is no paid access until the payment actually completes.
    // A trial ended early for deploy also becomes past_due, not incomplete,
    // when its first invoice needs authentication. That customer has never
    // paid, so past_due/unpaid must not grant grace either.
    if (normalized === "incomplete" || normalized === "incomplete_expired") return "free";

    const graceStatuses = new Set(["past_due", "unpaid"]);
    if (!graceStatuses.has(normalized)) return "free";
    if (hasEverPaid !== true) return "free"; // fail closed: unknown payment history never grants Pro

    const nowSec = Math.floor(nowMs / 1000);
    const graceSec = readPaymentFailureGraceSeconds();
    // Anchor grace to when the unpaid period began, never its future end.
    // Anchoring to currentPeriodEnd gave a failed trial conversion the
    // whole unpaid month plus grace. Legacy shapes without a period start
    // may use a past period end, then trial end / creation.
    const anchorSec =
        typeof currentPeriodStart === "number" && Number.isFinite(currentPeriodStart) && currentPeriodStart > 0
            ? currentPeriodStart
            : typeof trialEnd === "number" && Number.isFinite(trialEnd) && trialEnd > 0 && trialEnd <= nowSec
              ? trialEnd
              : typeof currentPeriodEnd === "number" && Number.isFinite(currentPeriodEnd) && currentPeriodEnd > 0 && currentPeriodEnd <= nowSec
                ? currentPeriodEnd
                : typeof created === "number" && Number.isFinite(created) && created > 0
                  ? created
                  : nowSec;

    if (nowSec <= anchorSec + graceSec) {
        return mappedTier;
    }

    return "free";
}

export interface RefreshTierOptions {
    /**
     * Bypass the staleness window and always re-check Stripe. Use at
     * paywall / decision points and after subscription updates.
     */
    force?: boolean;
    /**
     * Serve the Firestore-mirrored tier without a Stripe round-trip when
     * the mirror is fresh (see tierFreshness.ts). Only for cheap read
     * paths (the tier endpoint, the ai-edit tier lookup). Default false:
     * with neither flag set the helper always re-checks Stripe, which is
     * the behavior every pre-existing caller relies on.
     */
    allowCached?: boolean;
}

/**
 * Refresh the user's tier from Stripe and mirror it to Firestore.
 *
 * Default (no options): always re-checks Stripe, exactly as before.
 * With allowCached, a recent, Stripe-sourced, self-consistent mirror is
 * served without any Stripe call; a stale or contradictory mirror still
 * refreshes. force always re-checks Stripe.
 */
export async function refreshTierFromStripeForUid(uid: string, options?: RefreshTierOptions): Promise<Tier> {
    const userRef = db.collection("kloner_users").doc(uid);
    const snap = await userRef.get();
    const data = snap.exists ? (snap.data() as any) : {};

    // Manual overrides (fraud/support/admin) can win over Stripe status.
    // Trial cancellation should revoke paid access immediately.
    let hasTrialCancelledOverride = false;
    try {
        const rawTier = typeof data?.tierOverrideTier === "string" ? data.tierOverrideTier : "";
        const rawReason = typeof data?.tierOverrideReason === "string" ? data.tierOverrideReason : "";
        const reason = rawReason.trim().toLowerCase();
        const until = data?.tierOverrideUntil;
        const untilDate: Date | null =
            until && typeof until.toDate === "function"
                ? (until.toDate() as Date)
                : until instanceof Date
                    ? until
                    : null;
        if (rawTier && untilDate && new Date() < untilDate) {
            if (reason === "trial_cancelled") {
                hasTrialCancelledOverride = true;
            } else {
                const t = rawTier.toLowerCase();
                const overrideTier: Tier = t === "pro" || t === "agency" ? (t as Tier) : "free";
                // Override wins for access, but keep the Stripe mirror
                // current so settings can show a real subscription and
                // its cancellation sunset instead of a bare comp plan.
                await mirrorStripeSubscriptionFieldsForUid(uid, data).catch(() => false);
                return overrideTier;
            }
        }
    } catch {
        // ignore
    }

    // Local development uses Stripe test mode and may point at the same
    // Firestore project as production. Mirror test entitlements separately.
    if (process.env.NODE_ENV !== "production") {
        const testCustomerId = typeof data.stripeCustomerIdTest === "string" ? data.stripeCustomerIdTest : "";
        if (!testCustomerId) {
            await userRef.set({ devStripeBilling: { tier: "free", status: null, subscriptionId: null } }, { merge: true });
            return "free";
        }
        const testSubs = await stripe.subscriptions.list({ customer: testCustomerId, status: "all", limit: 10 });
        const testSub = pickBestSubscription(testSubs.data as any[]);
        const item = testSub?.items?.data?.[0];
        const testPriceId = typeof item?.price?.id === "string" ? item.price.id : null;
        const mappedTier = mapPriceToTier(testPriceId);
        const status = typeof testSub?.status === "string" ? testSub.status : null;
        const hasEverPaid = status === "past_due" || status === "unpaid"
            ? await hasCustomerEverPaid(testCustomerId)
            : null;
        const tier = testSub
            ? effectiveTierFromStripeSubscription({
                  mappedTier,
                  status,
                  hasEverPaid,
                  currentPeriodStart: typeof testSub.current_period_start === "number" ? testSub.current_period_start : typeof testSub.items?.data?.[0]?.current_period_start === "number" ? testSub.items.data[0].current_period_start : null,
                  currentPeriodEnd: typeof testSub.current_period_end === "number" ? testSub.current_period_end : typeof testSub.items?.data?.[0]?.current_period_end === "number" ? testSub.items.data[0].current_period_end : null,
                  trialEnd: typeof testSub.trial_end === "number" ? testSub.trial_end : null,
                  cancelAtPeriodEnd: typeof testSub.cancel_at_period_end === "boolean" ? testSub.cancel_at_period_end : null,
                  created: typeof testSub.created === "number" ? testSub.created : null,
              })
            : "free";
        await userRef.set({
            devStripeBilling: {
                tier,
                status,
                subscriptionId: typeof testSub?.id === "string" ? testSub.id : null,
                currentPeriodEnd: typeof testSub?.current_period_end === "number" ? testSub.current_period_end : typeof testSub?.items?.data?.[0]?.current_period_end === "number" ? testSub.items.data[0].current_period_end : null,
                cancelAtPeriodEnd: typeof testSub?.cancel_at_period_end === "boolean" ? testSub.cancel_at_period_end : false,
            },
        }, { merge: true });
        return tier;
    }

    // Cheap read paths (tier endpoint, ai-edit lookup) may serve the
    // Firestore mirror when it is fresh. This sits after the dev branch on
    // purpose: in development the test-mode mirror above is authoritative,
    // and the production mirror must not short-circuit it. The override
    // check above already ran, so an active override still wins.
    if (options?.allowCached && !options?.force && !isStoredTierStale(data)) {
        const storedTier = typeof data.tier === "string" ? data.tier.trim().toLowerCase() : "";
        return storedTier === "pro" || storedTier === "agency" ? (storedTier as Tier) : "free";
    }

    let customerId: string | undefined = data.stripeCustomerId;

    const findMappedCustomerWithSubscriptions = async (excludeCustomerId?: string) => {
        const mappings = await db.collection("stripe_customers").where("uid", "==", uid).get();
        for (const mapping of mappings.docs) {
            const candidateId = mapping.id;
            if (!candidateId || candidateId === excludeCustomerId) continue;
            try {
                const candidateSubscriptions = await stripe.subscriptions.list({
                    customer: candidateId,
                    status: "all",
                    limit: 10,
                });
                if (candidateSubscriptions.data.length) {
                    return { customerId: candidateId, subscriptions: candidateSubscriptions };
                }
            } catch {
                // Mappings can contain test-mode customers. A live Stripe key
                // cannot retrieve those; continue until a live customer matches.
            }
        }
        return null;
    };

    if (!customerId) {
        const mappedCustomer = await findMappedCustomerWithSubscriptions();
        if (mappedCustomer) {
            customerId = mappedCustomer.customerId;
            await userRef.set({ stripeCustomerId: customerId }, { merge: true });
        }
    }

    if (!customerId) {
        await setUserTierFromStripe(uid, "free", {
            customerId: null,
            subscriptionId: null,
            priceId: null,
            status: null,
            currentPeriodEnd: null,
            trialEnd: null,
            cancelAtPeriodEnd: null,
        });
        return "free";
    }

    let subs;
    try {
        subs = await stripe.subscriptions.list({
            customer: customerId,
            status: "all",
            // don’t assume the first one is the right one; Stripe returns most-recent, not “best”
            limit: 10,
        });
    } catch (error: any) {
        const status =
            typeof error?.statusCode === "number"
                ? error.statusCode
                : typeof error?.status === "number"
                  ? error.status
                  : 500;

        const stripeCode = String(error?.code || error?.raw?.code || "").toLowerCase();
        const isMissingCustomer = status === 404 || stripeCode === "resource_missing";
        if (isMissingCustomer) {
            const mappedCustomer = await findMappedCustomerWithSubscriptions(customerId).catch(() => null);
            if (mappedCustomer) {
                customerId = mappedCustomer.customerId;
                subs = mappedCustomer.subscriptions;
                await userRef.set({ stripeCustomerId: customerId }, { merge: true });
            }
        }

        if (!subs) {
            if (status >= 500) {
                await captureException({
                    source: "vercel",
                    error,
                    action: "billing.refreshTier.listSubscriptions",
                    statusCode: status,
                    service: "billing-subscription",
                    userId: uid,
                    extra: { customerId },
                });
            } else {
                await captureCriticalEvent({
                    source: "vercel",
                    severity: "critical",
                    statusCode: status,
                    action: "billing.refreshTier.listSubscriptions",
                    service: "billing-subscription",
                    userId: uid,
                    message: typeof error?.message === "string" ? error.message : "Stripe subscription list failed",
                    errorName: typeof error?.type === "string" ? error.type : undefined,
                    stack: typeof error?.stack === "string" ? error.stack : undefined,
                    extra: { customerId },
                });
            }

            throw error;
        }
    }

    if (!subs.data.length) {
        await setUserTierFromStripe(uid, "free", {
            customerId,
            subscriptionId: null,
            priceId: null,
            status: null,
            currentPeriodEnd: null,
            trialEnd: null,
            cancelAtPeriodEnd: null,
        });
        return "free";
    }

    const subAny = pickBestSubscription(subs.data as any[]) as any;

    const subscriptionId = typeof subAny.id === "string" ? subAny.id : "";
    const recentSubscription = typeof subAny.created === "number" &&
        Date.now() - subAny.created * 1000 < 24 * 60 * 60 * 1000;
    const needsAbuseCheck = data.abuseBlocklistBlocked === true ||
        subAny.metadata?.abuseBlocklistCheck === "1" ||
        recentSubscription;
    if (needsAbuseCheck) {
        try {
            const abuseCheck = await checkStripeCheckoutAbuse({
                uid,
                subscriptionId,
                stripe,
            });
            if (abuseCheck.outcome === "blocked") return "free";
        } catch (error) {
            // The success-page tier refresh is also an entitlement grant path.
            // Fail closed while the blocklist decision is unavailable so a
            // disabled Stripe webhook cannot allow Pro access around the check.
            await userRef.set({ tier: "free", tierSource: "abuse_blocklist_pending" }, { merge: true }).catch(() => undefined);
            throw Object.assign(new Error("Checkout abuse screening is temporarily unavailable"), {
                code: "STRIPE_CHECKOUT_ABUSE_CHECK_FAILED",
                cause: error,
            });
        }
    }

    const firstItem = subAny.items?.data?.[0];
    const priceId = typeof firstItem?.price?.id === "string" ? firstItem.price.id : null;

    const tier = mapPriceToTier(priceId);

    const currentPeriodStart =
        typeof subAny.current_period_start === "number"
            ? (subAny.current_period_start as number)
            : typeof firstItem?.current_period_start === "number"
              ? (firstItem.current_period_start as number)
              : null;

    const currentPeriodEnd =
        typeof subAny.current_period_end === "number"
            ? (subAny.current_period_end as number)
            : typeof firstItem?.current_period_end === "number"
              ? (firstItem.current_period_end as number)
              : null;

    const trialEnd = typeof subAny.trial_end === "number" ? (subAny.trial_end as number) : null;

    const cancelAtPeriodEnd =
        typeof subAny.cancel_at_period_end === "boolean"
            ? (subAny.cancel_at_period_end as boolean)
            : null;

    const status = typeof subAny.status === "string" ? (subAny.status as string) : null;

    // IMPORTANT: during trial, user has paid access; treat as the tier they selected.
    // Otherwise (canceled/unpaid/etc) downgrade to free.
    const hasEverPaid = status === "past_due" || status === "unpaid"
        ? await hasCustomerEverPaid(customerId)
        : null;
    const effectiveTier: Tier = effectiveTierFromStripeSubscription({
        mappedTier: tier,
        status,
        hasEverPaid,
        currentPeriodStart,
        currentPeriodEnd,
        trialEnd,
        cancelAtPeriodEnd,
        created: typeof subAny.created === "number" ? subAny.created : null,
    });

    if (hasTrialCancelledOverride && status === "active") {
        await userRef.set(
            {
                tierOverrideTier: admin.firestore.FieldValue.delete(),
                tierOverrideUntil: admin.firestore.FieldValue.delete(),
                tierOverrideReason: admin.firestore.FieldValue.delete(),
                tierOverrideSetAt: admin.firestore.FieldValue.delete(),
                creditsOverrideTier: admin.firestore.FieldValue.delete(),
                creditsOverrideUntil: admin.firestore.FieldValue.delete(),
                creditsOverrideReason: admin.firestore.FieldValue.delete(),
                creditsOverrideSetAt: admin.firestore.FieldValue.delete(),
            },
            { merge: true },
        );
    }

    await setUserTierFromStripe(uid, effectiveTier, {
        customerId,
        subscriptionId: typeof subAny.id === "string" ? subAny.id : null,
        priceId,
        status,
        currentPeriodEnd,
        trialEnd,
        cancelAtPeriodEnd,
    });

    return effectiveTier;
}
