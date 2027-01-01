// app/api/billing/create-checkout-session/route.ts
import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getStripe } from "@/lib/stripe";
import { STRIPE_TRIAL_DAYS } from "@/src/lib/billingAccess";
import admin from "firebase-admin";
import { linkCustomerToUid, refreshTierFromStripeForUid } from "../../_lib/billing";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { captureCriticalEvent, captureException } from "@/lib/observability";
import { resolveMonthlyPriceId } from "@/app/api/_lib/monthlyPrice";
import { getRequestCountry, shouldRequireEarlyGenerationPaywall } from "@/app/api/_lib/earlyGenerationGate";
import { hasAnalyticsConsent, surfaceTriggerForCheckoutContext } from "@/app/api/_lib/analyticsConsent";
import { trackFunnelEventServer } from "@/app/api/_lib/funnelEvents";
import { accountEventRequestContext, recordAccountEvent } from "@/app/api/_lib/accountEvents";
import { recordPaymentFailure, stripeErrorDetails } from "@/app/api/_lib/paymentFailureObservability";
import { hasPriorSubscriptionHistoryForAccount } from "@/app/api/_lib/freeTrial";
import { parseFirstTouch, attributionToStripeMeta } from "@/lib/attribution";
import {
    filterBillableSubscriptions,
    pickSurvivorSubscription,
    resolveSubscriptionPaymentAction,
} from "@/app/api/_lib/billingSubscriptionGuard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const stripe = getStripe();
const db = admin.firestore();

// Exit-offer rules
const EXIT_OFFER_MS = 15 * 60 * 1000;
const EXIT_OFFER_SKEW_MS = 30 * 1000; // client clock tolerance
// Exit offer is intentionally disabled here so the 40% discount can only be
// applied through the signed recovery email link.
const EXIT_OFFER_DISABLED = true;

async function notifyStripeSubscriptionError(params: {
    action: string;
    uid: string;
    error: any;
    extra?: Record<string, unknown>;
}) {
    const { action, uid, error, extra } = params;
    const status =
        typeof error?.statusCode === "number"
            ? error.statusCode
            : typeof error?.status === "number"
              ? error.status
              : 500;

    if (status >= 500) {
        await captureException({
            source: "vercel",
            error,
            route: "/api/billing/create-checkout-session",
            method: "POST",
            action,
            statusCode: status,
            service: "billing-subscription",
            userId: uid,
            extra,
        });
        return;
    }

    await captureCriticalEvent({
        source: "vercel",
        severity: "critical",
        statusCode: status,
        route: "/api/billing/create-checkout-session",
        method: "POST",
        action,
        service: "billing-subscription",
        userId: uid,
        message: typeof error?.message === "string" ? error.message : "Stripe subscription flow error",
        errorName: typeof error?.type === "string" ? error.type : undefined,
        stack: typeof error?.stack === "string" ? error.stack : undefined,
        extra,
    });
}

function pickExitPromoId(isProd: boolean) {
    const promo = isProd
        ? process.env.STRIPE_EXIT40_PROMO_PROD
        : process.env.STRIPE_EXIT40_PROMO_TEST;

    const coupon = isProd
        ? process.env.STRIPE_EXIT40_COUPON_PROD
        : process.env.STRIPE_EXIT40_COUPON_TEST;

    return { promo, coupon };
}

function resolveCheckoutPriceId(plan: string, isProd: boolean): string | null {
    const normalizedPlan = String(plan || "").trim().toLowerCase();
    if (normalizedPlan === "agency") {
        return isProd
            ? process.env.STRIPE_PRICE_AGENCY_PROD || process.env.STRIPE_PRICE_PRO_AGENCY || null
            : process.env.STRIPE_PRICE_AGENCY_TEST || null;
    }

    if (normalizedPlan === "pro" || normalizedPlan === "basic") {
        return resolveMonthlyPriceId(isProd);
    }

    return null;
}

function isValidExitOfferPayload(payload: { offer?: unknown; offerEndsAt?: unknown }) {
    if (EXIT_OFFER_DISABLED) return false;
    if (payload.offer !== "exit40") return false;

    const endsAt = typeof payload.offerEndsAt === "number" ? payload.offerEndsAt : NaN;
    if (!Number.isFinite(endsAt) || endsAt <= 0) return false;

    const now = Date.now();

    // Must not be expired
    if (now > endsAt) return false;

    // Must be a near-future deadline, not some far future cheated value
    const maxFuture = now + EXIT_OFFER_MS + EXIT_OFFER_SKEW_MS;
    if (endsAt > maxFuture) return false;

    return true;
}

function hasClaimedExitOffer(userData: Record<string, any> | null | undefined): boolean {
    if (!userData || typeof userData !== "object") return false;
    const nested = (userData as any)?.offers;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
        if ((nested as any).exitOffer40Claimed === true) return true;
    }
    if ((userData as any)["offers.exitOffer40Claimed"] === true) return true;
    return false;
}

async function claimExitOfferOnce(userRef: FirebaseFirestore.DocumentReference): Promise<boolean> {
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(userRef);
        const data = snap.exists ? ((snap.data() as Record<string, any>) || {}) : {};
        if (hasClaimedExitOffer(data)) {
            return false;
        }

        const serverTimestampValue =
            (admin.firestore as any)?.FieldValue?.serverTimestamp?.() ?? new Date();

        const prevOffers =
            data?.offers && typeof data.offers === "object" && !Array.isArray(data.offers)
                ? data.offers
                : {};

        tx.set(
            userRef,
            {
                offers: {
                    ...prevOffers,
                    exitOffer40Claimed: true,
                    exitOffer40ClaimedAt: serverTimestampValue,
                },
            },
            { merge: true },
        );

        return true;
    });
}

async function resolvePromotionCodeIdFromCode(code?: unknown) {
    const c = typeof code === "string" ? code.trim() : "";
    if (!c) return null;

    const list = await stripe.promotionCodes.list({
        code: c,
        active: true,
        limit: 1,
    });

    return list.data?.[0]?.id || null; // promo_...
}

function assertValidDiscountId(promo?: string | null, coupon?: string | null) {
    if (promo && !promo.startsWith("promo_")) {
        throw new Error(
            `STRIPE_EXIT40_PROMO_* must be a Promotion Code id starting with "promo_". Got: "${promo}"`,
        );
    }
    if (coupon && typeof coupon !== "string") {
        throw new Error(
            `STRIPE_EXIT40_COUPON_* must be a valid Stripe Coupon id. Got: "${coupon}"`,
        );
    }
}

function isMissingStripeCustomerError(err: any): boolean {
    const code = typeof err?.code === "string" ? err.code : "";
    const param = typeof err?.param === "string" ? err.param : "";
    const message = typeof err?.message === "string" ? err.message : "";
    return (
        (code === "resource_missing" && (param === "customer" || /no such customer/i.test(message))) ||
        /similar object exists in live mode.*test mode key/i.test(message) ||
        /similar object exists in test mode.*live mode key/i.test(message)
    );
}

async function handler({ req, uid }: { req: NextRequest; uid: string }) {
    const body = await req.json().catch(() => ({}));

    const {
        plan,
        returnRenderId,
        returnAppId,
        returnStep,
        checkoutContext: requestedCheckoutContext,

        // exit-offer inputs
        offer, // "exit40"
        offerEndsAt, // number (ms)
        offerReason, // optional
        offerPromoCode, // optional: "DEPLOY40" (human code)
    } = body as any;
    const checkoutContext = requestedCheckoutContext === "editor_deploy" || requestedCheckoutContext === "editor_download" || requestedCheckoutContext === "dashboard_deploy" || requestedCheckoutContext === "dashboard_scan" || requestedCheckoutContext === "pricing_page"
        ? requestedCheckoutContext
        : "dashboard_scan";

    if (!plan) {
        return NextResponse.json({ error: "Missing plan" }, { status: 400 });
    }

    // Trial is configurable and defaults to 7 days.
    const trialCandidate = plan === "pro" && STRIPE_TRIAL_DAYS > 0 && body.purchaseIntent !== "code_download" && body.purchaseIntent !== "paid_only";
    const earlyPaywallCountry = shouldRequireEarlyGenerationPaywall(req).required;

    const isProd = process.env.NODE_ENV === "production";

    const priceId = resolveCheckoutPriceId(plan, isProd);

    if (!priceId) {
        return NextResponse.json(
            { error: "Stripe price not configured for current environment" },
            { status: 500 },
        );
    }

    const userRef = db.collection("kloner_users").doc(uid);
    const snap = await userRef.get();
    const userData = snap.exists ? (snap.data() as any) : {};

    const affiliateRef: string =
        typeof userData?.affiliateRef === "string" ? userData.affiliateRef.trim() : "";
    const affiliateSource: string =
        typeof userData?.affiliateSource === "string" ? userData.affiliateSource.trim() : "";

    // First-touch acquisition attribution, attached to the user doc at
    // signup/login by the client (consent-gated). Forwarded to Stripe so
    // payers can be tied back to the landing page / campaign that brought them.
    const acqMeta: Record<string, string> = attributionToStripeMeta(
        parseFirstTouch(userData?.acquisition),
    );

    let authUser: admin.auth.UserRecord | null = null;
    const getAuthUser = async () => {
        if (!authUser) authUser = await admin.auth().getUser(uid);
        return authUser;
    };

    // Local Stripe test mode may share Firestore with production. Keep test
    // customers in a separate field so a test checkout cannot replace the live
    // customer ID used by production billing refreshes and webhooks.
    const customerIdField = isProd ? "stripeCustomerId" : "stripeCustomerIdTest";
    let customerId: string | undefined = userData[customerIdField];

    const createAndPersistCustomer = async (): Promise<string> => {
        const user = await getAuthUser();
        const email = user.email ?? undefined;

        let customer;
        try {
            customer = await stripe.customers.create({
                email,
                metadata: {
                    firebaseUid: uid,
                    ...(affiliateRef ? { affiliateRef } : {}),
                    ...(affiliateSource ? { affiliateSource } : {}),
                    ...acqMeta,
                },
            });
        } catch (err: any) {
            await notifyStripeSubscriptionError({
                action: "billing.createCheckoutSession.createCustomer",
                uid,
                error: err,
                extra: { plan, email: email || null },
            });
            throw err;
        }

        const nextCustomerId = customer.id;
        await userRef.set({ [customerIdField]: nextCustomerId }, { merge: true });
        await linkCustomerToUid(nextCustomerId, uid);
        return nextCustomerId;
    };

    if (!customerId) {
        customerId = await createAndPersistCustomer();
    } else {
        if (affiliateRef || affiliateSource || Object.keys(acqMeta).length > 0) {
            try {
                await stripe.customers.update(customerId, {
                    metadata: {
                        firebaseUid: uid,
                        ...(affiliateRef ? { affiliateRef } : {}),
                        ...(affiliateSource ? { affiliateSource } : {}),
                        ...acqMeta,
                    },
                });
            } catch (err: any) {
                if (isMissingStripeCustomerError(err)) {
                    customerId = await createAndPersistCustomer();
                }
                // ignore
            }
        }
    }

    let existingSubs;
    try {
        existingSubs = await stripe.subscriptions.list({
            customer: customerId,
            status: "all",
            limit: 100,
        });
    } catch (err: any) {
        if (customerId && isMissingStripeCustomerError(err)) {
            customerId = await createAndPersistCustomer();
            existingSubs = await stripe.subscriptions.list({
                customer: customerId,
                status: "all",
                limit: 100,
            });
        } else {
            await notifyStripeSubscriptionError({
                action: "billing.createCheckoutSession.listSubscriptions",
                uid,
                error: err,
                extra: { plan, customerId },
            });
            throw err;
        }
    }

    const activeSubscription = existingSubs.data.find((sub) => sub.status === "active");
    if (activeSubscription) {
        return NextResponse.json(
            {
                error: "You already have an active subscription. Please manage your existing subscription instead.",
                existingSubscription: true,
            },
            { status: 400 }
        );
    }

    // A trial already has a subscription in Stripe, so creating another Checkout
    // subscription fails. Convert the existing trial to the selected paid plan
    // instead, starting billing immediately after the user explicitly chose a plan.
    const trialSubscription = existingSubs.data.find(
        (sub) => sub.status === "trialing" && sub.cancel_at_period_end !== true,
    );

    // Anti-abuse: one free trial per customer lifecycle.
    // If this customer has any prior subscription history (including canceled),
    // do not attach a new trial.
    let hasAnySubscriptionHistory =
        existingSubs.data.length > 0 ||
        !!userData.freeTrialUsedAt ||
        userData.freeTrialUsed === true;
    let trialEligibilityCheckFailed = false;
    if (trialCandidate && !hasAnySubscriptionHistory) {
        try {
            const user = await getAuthUser();
            hasAnySubscriptionHistory = await hasPriorSubscriptionHistoryForAccount({
                uid,
                email: user.email,
                stripe,
            });
        } catch (error) {
            // If eligibility cannot be verified, allow checkout but never grant a trial.
            hasAnySubscriptionHistory = true;
            trialEligibilityCheckFailed = true;
            console.error("[billing] trial eligibility check failed; trial withheld", {
                uid,
                error,
            });
        }
    }
    const includeTrial = trialCandidate && !hasAnySubscriptionHistory && !earlyPaywallCountry;
    const trialReason = includeTrial
        ? null
        : body.purchaseIntent === "paid_only" || body.purchaseIntent === "code_download"
            ? "paid_option_selected"
            : STRIPE_TRIAL_DAYS <= 0
                ? "trials_disabled"
                : earlyPaywallCountry
                    ? "country_restricted"
                    : trialEligibilityCheckFailed
                        ? "eligibility_check_failed"
                        : hasAnySubscriptionHistory
                            ? "prior_subscription"
                            : null;
    const isAppDeployTrialSuccess = !!(returnAppId && includeTrial);

    const appOrigin = isProd
        ? process.env.NEXT_PUBLIC_APP_ORIGIN || "https://kloner.app"
        : process.env.NEXT_PUBLIC_APP_ORIGIN || "http://localhost:3000";

    const safeReturnAppId = typeof returnAppId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(returnAppId.trim()) ? returnAppId.trim() : null;
    const safeReturnRenderId = typeof returnRenderId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(returnRenderId.trim()) ? returnRenderId.trim() : null;
    const successUrl =
        safeReturnRenderId && returnStep
            ? `${appOrigin}/dashboard/view?wizard=1&step=${returnStep || 2}&render=${encodeURIComponent(safeReturnRenderId)}&billing=success`
            : safeReturnAppId && returnStep
                ? isAppDeployTrialSuccess
                    ? `${appOrigin}/dashboard/view?billing=success&trial=1&wizard=1&step=3&appId=${encodeURIComponent(safeReturnAppId)}`
                    : `${appOrigin}/dashboard/view?wizard=1&step=${returnStep || 3}&appId=${encodeURIComponent(safeReturnAppId)}&billing=success`
            : `${appOrigin}/dashboard/view?billing=success`;

    const cancelUrl = `${appOrigin}/dashboard/view?billing=cancelled&recovery=1&checkoutContext=${encodeURIComponent(checkoutContext)}`;

    if (trialSubscription) {
        const subscriptionItem = trialSubscription.items?.data?.[0];
        if (!subscriptionItem?.id) {
            return NextResponse.json(
                { error: "We couldn’t update your trial subscription. Please manage it in account settings." },
                { status: 409 },
            );
        }

        const currentPriceId =
            typeof subscriptionItem.price === "string"
                ? subscriptionItem.price
                : subscriptionItem.price?.id;
        const update: any = {
            trial_end: "now",
            cancel_at_period_end: false,
            // Pending update: trial_end/price/cancel changes apply only
            // when the invoice is paid. 3DS/decline leaves trialing status,
            // trial caps, and deploy/download locks intact. Paid access and
            // Pro credits start only after payment succeeds.
            payment_behavior: "pending_if_incomplete",
            proration_behavior: "none",
            expand: ["latest_invoice.payments"],
        };
        if (currentPriceId !== priceId) {
            update.items = [{ id: subscriptionItem.id, price: priceId }];
        }

        try {
            // Unique per request: Stripe caches idempotency keys for 24h, so a
            // deterministic key replays a failed first attempt instead of
            // executing the retry (SEC-2026-12-11-01, same fix as 2c18802).
            const updatedSubscription = await stripe.subscriptions.update(
                trialSubscription.id,
                update,
                { idempotencyKey: `trial-upgrade:${uid}:${trialSubscription.id}:${plan}:${randomUUID()}` },
            );
            if (updatedSubscription.status === "active") {
                await refreshTierFromStripeForUid(uid);
                return NextResponse.json({ url: successUrl, upgradedTrial: true, trial: false }, { status: 200 });
            }
            // Not active yet: either the card needs its extra verification
            // step, or the payment failed outright. Send the user to the
            // verification page when Stripe has one; otherwise report the
            // failed payment as before.
            const action = await resolveSubscriptionPaymentAction({
                stripe: stripe as any,
                subscription: updatedSubscription,
                returnUrl: successUrl,
            });
            if (action.subscriptionStatus === "active") {
                await refreshTierFromStripeForUid(uid);
                return NextResponse.json({ url: successUrl, upgradedTrial: true, trial: false }, { status: 200 });
            }
            await refreshTierFromStripeForUid(uid).catch(() => undefined);
            if (action.actionUrl) {
                return NextResponse.json(
                    { url: action.actionUrl, upgradedTrial: true, trial: false, requiresAction: true },
                    { status: 200 },
                );
            }
            const reason = await recordPaymentFailure({
                uid, route: "/api/billing/create-checkout-session", action: "billing.createCheckoutSession.upgradeTrial",
                plan, trigger: checkoutContext, appId: returnAppId || null, customerId,
                subscriptionId: action.subscriptionId, invoiceId: action.invoiceId,
                paymentIntentId: action.paymentIntentId, amountMinor: action.amountMinor,
                currency: action.currency, subscriptionStatus: action.subscriptionStatus,
                invoiceStatus: action.invoiceStatus, paymentIntentStatus: action.paymentIntentStatus,
                nextActionType: action.nextActionType, stripeErrorCode: action.stripeErrorCode,
                declineCode: action.declineCode, reason: action.reason,
                ...accountEventRequestContext(req),
            });
            return NextResponse.json(
                {
                    error: "We couldn’t charge your saved payment method to start the paid plan. Update your payment method in account settings, then try again.",
                    code: "PAYMENT_NOT_COMPLETED", reason, paymentActionRequired: true,
                    subscriptionId: action.subscriptionId, invoiceId: action.invoiceId,
                    paymentIntentId: action.paymentIntentId,
                },
                { status: 402 },
            );
        } catch (err: any) {
            const stripeErr = stripeErrorDetails(err);
            const reason = await recordPaymentFailure({
                uid, route: "/api/billing/create-checkout-session", action: "billing.createCheckoutSession.upgradeTrial",
                plan, trigger: checkoutContext, appId: returnAppId || null, customerId,
                subscriptionId: trialSubscription.id, paymentIntentId: stripeErr.paymentIntentId,
                stripeErrorCode: stripeErr.code, declineCode: stripeErr.declineCode,
                ...accountEventRequestContext(req),
            });
            return NextResponse.json(
                {
                    error: "We couldn’t charge your saved payment method to start the paid plan. Update your payment method in account settings, then try again.",
                    code: "PAYMENT_NOT_COMPLETED", reason, paymentActionRequired: true,
                },
                { status: 402 },
            );
        }
    }

    // A past_due / unpaid / incomplete subscription is still the customer's
    // one live subscription. Convert it in place to the selected plan,
    // exactly like the trial upgrade above, instead of falling through to
    // Checkout, which used to stack a SECOND subscription on top of it.
    // If several such subscriptions somehow exist, the survivor (past_due
    // first, else the newest) is converted and the rest are left untouched.
    const existingBillableSubscription = pickSurvivorSubscription(
        filterBillableSubscriptions(existingSubs.data as any[]).filter(
            (sub: any) =>
                sub.status === "past_due" || sub.status === "unpaid" || sub.status === "incomplete",
        ),
    );

    if (existingBillableSubscription) {
        if (existingBillableSubscription.cancel_at_period_end === true) {
            // The subscription is already set to cancel: a checkout must not
            // silently reverse that, and it must not stack a new subscription
            // either. Same response as the active-subscription case above.
            return NextResponse.json(
                {
                    error: "You already have an active subscription. Please manage your existing subscription instead.",
                    existingSubscription: true,
                },
                { status: 400 }
            );
        }

        const subscriptionItem = existingBillableSubscription.items?.data?.[0];
        if (!subscriptionItem?.id) {
            return NextResponse.json(
                { error: "We couldn’t update your existing subscription. Please manage it in account settings." },
                { status: 409 },
            );
        }

        const currentPriceId =
            typeof subscriptionItem.price === "string"
                ? subscriptionItem.price
                : subscriptionItem.price?.id;
        const update: any = {
            cancel_at_period_end: false,
            // Pending update: plan/cancel changes apply only when paid.
            // Failure/action leaves prior status/entitlement unchanged.
            payment_behavior: "pending_if_incomplete",
            proration_behavior: "none",
            expand: ["latest_invoice.payments"],
        };
        if (currentPriceId !== priceId) {
            update.items = [{ id: subscriptionItem.id, price: priceId }];
        }

        try {
            // Unique per request: Stripe caches idempotency keys for 24h, so a
            // deterministic key replays a failed first attempt instead of
            // executing the retry (SEC-2026-12-11-01, same fix as 2c18802).
            const updatedSubscription = await stripe.subscriptions.update(
                existingBillableSubscription.id,
                update,
                { idempotencyKey: `existing-upgrade:${uid}:${existingBillableSubscription.id}:${plan}:${randomUUID()}` },
            );
            if (updatedSubscription.status === "active") {
                await refreshTierFromStripeForUid(uid);
                return NextResponse.json({ url: successUrl, upgradedExisting: true, trial: false }, { status: 200 });
            }
            // Not active yet: either the card needs its extra verification
            // step, or the payment failed outright.
            const action = await resolveSubscriptionPaymentAction({
                stripe: stripe as any,
                subscription: updatedSubscription,
                returnUrl: successUrl,
            });
            if (action.subscriptionStatus === "active") {
                await refreshTierFromStripeForUid(uid);
                return NextResponse.json({ url: successUrl, upgradedExisting: true, trial: false }, { status: 200 });
            }
            await refreshTierFromStripeForUid(uid).catch(() => undefined);
            if (action.actionUrl) {
                return NextResponse.json(
                    { url: action.actionUrl, upgradedExisting: true, trial: false, requiresAction: true },
                    { status: 200 },
                );
            }
            const reason = await recordPaymentFailure({
                uid, route: "/api/billing/create-checkout-session", action: "billing.createCheckoutSession.upgradeExisting",
                plan, trigger: checkoutContext, appId: returnAppId || null, customerId,
                subscriptionId: action.subscriptionId, invoiceId: action.invoiceId,
                paymentIntentId: action.paymentIntentId, amountMinor: action.amountMinor,
                currency: action.currency, subscriptionStatus: action.subscriptionStatus,
                invoiceStatus: action.invoiceStatus, paymentIntentStatus: action.paymentIntentStatus,
                nextActionType: action.nextActionType, stripeErrorCode: action.stripeErrorCode,
                declineCode: action.declineCode, reason: action.reason,
                ...accountEventRequestContext(req),
            });
            return NextResponse.json(
                {
                    error: "We couldn’t charge your saved payment method to restart the paid plan. Update your payment method in account settings, then try again.",
                    code: "PAYMENT_NOT_COMPLETED", reason, paymentActionRequired: true,
                    subscriptionId: action.subscriptionId, invoiceId: action.invoiceId,
                    paymentIntentId: action.paymentIntentId,
                },
                { status: 402 },
            );
        } catch (err: any) {
            const stripeErr = stripeErrorDetails(err);
            const reason = await recordPaymentFailure({
                uid, route: "/api/billing/create-checkout-session", action: "billing.createCheckoutSession.upgradeExisting",
                plan, trigger: checkoutContext, appId: returnAppId || null, customerId,
                subscriptionId: existingBillableSubscription.id, paymentIntentId: stripeErr.paymentIntentId,
                stripeErrorCode: stripeErr.code, declineCode: stripeErr.declineCode,
                ...accountEventRequestContext(req),
            });
            return NextResponse.json(
                {
                    error: "We couldn’t charge your saved payment method to restart the paid plan. Update your payment method in account settings, then try again.",
                    code: "PAYMENT_NOT_COMPLETED", reason, paymentActionRequired: true,
                },
                { status: 402 },
            );
        }
    }

    // Expire abandoned sessions promptly so close-the-tab abandonments reach the
    // recovery-email webhook instead of waiting for Stripe's default 24 hours.
    const checkoutExpiresAt = Math.floor(Date.now() / 1000) + 31 * 60;

    // ---- exit-offer discount resolution ----
    const exitOfferRequested = isValidExitOfferPayload({ offer, offerEndsAt });
    const exitOfferGranted = exitOfferRequested ? await claimExitOfferOnce(userRef) : false;

    const baseMeta: Record<string, string> = {
        firebaseUid: uid,
        plan,
        ...(plan === "pro" ? { abuseBlocklistCheck: "1" } : {}),
        ...(affiliateRef ? { affiliateRef } : {}),
        ...(affiliateSource ? { affiliateSource } : {}),
        ...acqMeta,
        ...(returnAppId ? { returnAppId: String(returnAppId) } : {}),
        ...(returnRenderId ? { returnRenderId: String(returnRenderId) } : {}),
        ...(returnStep ? { returnStep: String(returnStep) } : {}),
        checkoutContext,
        // Funnel attribution for the webhook (trial/paid/cancel carry the
        // paywall surface + trigger + country). Only stored with consent.
        ...(hasAnalyticsConsent(req)
            ? {
                  analyticsSurface: surfaceTriggerForCheckoutContext(checkoutContext).surface,
                  analyticsTrigger: surfaceTriggerForCheckoutContext(checkoutContext).trigger,
                  ...(getRequestCountry(req) ? { analyticsCountry: getRequestCountry(req) as string } : {}),
              }
            : {}),
        ...(includeTrial ? { trialWelcomeEmail: "1" } : {}),
        ...(exitOfferRequested ? { checkoutFlow: "recovery_exit40" } : {}),
        ...(isAppDeployTrialSuccess ? { checkoutFlow: "app_deploy_trial" } : {}),
    };

    let discounts:
        | Array<{ promotion_code?: string; coupon?: string }>
        | undefined = undefined;

    if (exitOfferRequested && exitOfferGranted) {
        // 1) Prefer env ids (fast, deterministic)
        const { promo, coupon } = pickExitPromoId(isProd);

        try {
            assertValidDiscountId(promo || null, coupon || null);
        } catch (e: any) {
            return NextResponse.json({ error: e?.message || "Invalid discount env id" }, { status: 500 });
        }

        if (promo) {
            discounts = [{ promotion_code: promo }];
        } else if (coupon) {
            discounts = [{ coupon }];
        } else {
            // 2) Fallback: resolve human code -> promo_...
            const resolvedPromoId = await resolvePromotionCodeIdFromCode(offerPromoCode);
            if (!resolvedPromoId) {
                return NextResponse.json(
                    {
                        error:
                            "Exit offer requested but no STRIPE_EXIT40_PROMO_* / STRIPE_EXIT40_COUPON_* configured and offerPromoCode could not be resolved.",
                    },
                    { status: 500 },
                );
            }
            discounts = [{ promotion_code: resolvedPromoId }];
        }

        baseMeta.exitOffer = "exit40";
        if (typeof offerReason === "string" && offerReason.trim()) {
            baseMeta.exitOfferReason = offerReason.trim().slice(0, 32);
        }
        if (typeof offerPromoCode === "string" && offerPromoCode.trim()) {
            baseMeta.exitOfferPromoCode = offerPromoCode.trim().slice(0, 64);
        }
    } else if (exitOfferRequested && !exitOfferGranted) {
        baseMeta.exitOffer = "exit40_blocked_already_claimed";
    }

    // Stripe constraint: cannot send allow_promotion_codes with discounts.
    const createSession = (resolvedCustomerId: string) =>
        stripe.checkout.sessions.create({
            mode: "subscription",
            customer: resolvedCustomerId,
            client_reference_id: uid,
            line_items: [{ price: priceId, quantity: 1 }],
            success_url: successUrl,
            cancel_url: cancelUrl,
            expires_at: checkoutExpiresAt,
            metadata: baseMeta,
            // Collect and save a payment method during trials so future invoices
            // can be attempted off-session. Leave 3DS decisions to Stripe/Radar
            // instead of forcing authentication on every subscription checkout.
            payment_method_collection: "always",
            payment_method_options: { card: { request_three_d_secure: "automatic" } },

            ...(discounts?.length ? { discounts } : { allow_promotion_codes: true }),

            subscription_data: {
                ...(includeTrial ? { trial_period_days: STRIPE_TRIAL_DAYS } : {}),
                metadata: baseMeta,
                payment_settings: { payment_method_options: { card: { request_three_d_secure: "automatic" } } },
            },
        });

    let session;
    try {
        session = await createSession(customerId);
    } catch (err: any) {
        if (customerId && isMissingStripeCustomerError(err)) {
            customerId = await createAndPersistCustomer();
            session = await createSession(customerId);
        } else {
            await notifyStripeSubscriptionError({
                action: "billing.createCheckoutSession.createSession",
                uid,
                error: err,
                extra: { plan, customerId, priceId, includeTrial, hasDiscounts: Boolean(discounts?.length) },
            });
            throw err;
        }
    }

    await recordAccountEvent({
        uid,
        event: "checkout_started",
        source: "/api/billing/create-checkout-session",
        plan,
        trigger: checkoutContext,
        stripeCustomerId: customerId,
        stripeCheckoutSessionId: session.id,
        ...accountEventRequestContext(req),
        dedupeKey: `checkout:${session.id}`,
    });
    trackFunnelEventServer("checkout_started", uid, {
        analytics_consent: hasAnalyticsConsent(req),
        surface: surfaceTriggerForCheckoutContext(checkoutContext).surface,
        trigger: surfaceTriggerForCheckoutContext(checkoutContext).trigger,
        country: getRequestCountry(req),
        plan,
        tier: plan,
        include_trial: includeTrial,
        dedupe_key: `checkout_started:${session.id}`,
        route: "/api/billing/create-checkout-session",
    });
    return NextResponse.json({ url: session.url, trial: includeTrial, trialReason }, { status: 200 });
}

export async function POST(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, handler, {
        csrf: true,
        methods: ["POST"],
    });
}
