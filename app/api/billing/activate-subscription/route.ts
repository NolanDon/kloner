import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/app/api/_lib/auth";
import { requireSessionAndMaybeCsrf } from "@/app/api/_lib/route-guard";
import { refreshTierFromStripeForUid } from "@/app/api/_lib/billing";
import { getStripe } from "@/lib/stripe";
import { randomUUID } from "node:crypto";
import { resolveSubscriptionPaymentAction } from "@/app/api/_lib/billingSubscriptionGuard";
import { recordPaymentFailure, stripeErrorDetails } from "@/app/api/_lib/paymentFailureObservability";
import { accountEventRequestContext } from "@/app/api/_lib/accountEvents";
export const runtime = "nodejs";
export async function POST(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid }) => {
        const body = await req.json().catch(() => ({} as any));
        const returnAppId = typeof body?.returnAppId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(body.returnAppId.trim()) ? body.returnAppId.trim() : null;
        const returnUrl = returnAppId
            ? `https://kloner.app/dashboard/view?billing=success&wizard=1&step=3&appId=${encodeURIComponent(returnAppId)}`
            : "https://kloner.app/dashboard/view?billing=success";
        const user = (await getAdminDb().collection("kloner_users").doc(uid).get()).data() || {};
        if (!user.stripeSubscriptionId || !user.stripeCustomerId) return NextResponse.json({ error: "No subscription found. Please subscribe first." }, { status: 409 });
        const stripe = getStripe();
        const subscription = await stripe.subscriptions.retrieve(user.stripeSubscriptionId);
        const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
        if (customerId !== user.stripeCustomerId) return NextResponse.json({ error: "Subscription does not match this account." }, { status: 403 });
        if (subscription.status !== "active" && subscription.status !== "trialing") return NextResponse.json({ error: "Please update your subscription and payment method in account settings." }, { status: 409 });
        if (subscription.status === "trialing") {
            try {
                const updated = await stripe.subscriptions.update(subscription.id, {
                    trial_end: "now", payment_behavior: "pending_if_incomplete", proration_behavior: "none",
                    expand: ["latest_invoice.payments"],
                }, { idempotencyKey: `activate-paid:${uid}:${subscription.id}:${randomUUID()}` });
                if (updated.status !== "active") {
                    const action = await resolveSubscriptionPaymentAction({ stripe: stripe as any, subscription: updated, returnUrl });
                    // Pending update: trial/caps stay intact until invoice paid.
                    await refreshTierFromStripeForUid(uid).catch(() => undefined);
                    if (action.subscriptionStatus === "active") return NextResponse.json({ ok: true, url: returnUrl });
                    if (action.actionUrl) return NextResponse.json({ ok: false, url: action.actionUrl, requiresAction: true, code: "PAYMENT_ACTION_REQUIRED", reason: action.reason, subscriptionId: action.subscriptionId, invoiceId: action.invoiceId, paymentIntentId: action.paymentIntentId });
                    const reason = await recordPaymentFailure({ uid, route: "/api/billing/activate-subscription", action: "billing.activateSubscription", trigger: "code_download", customerId, subscriptionId: action.subscriptionId, invoiceId: action.invoiceId, paymentIntentId: action.paymentIntentId, amountMinor: action.amountMinor, currency: action.currency, subscriptionStatus: action.subscriptionStatus, invoiceStatus: action.invoiceStatus, paymentIntentStatus: action.paymentIntentStatus, nextActionType: action.nextActionType, stripeErrorCode: action.stripeErrorCode, declineCode: action.declineCode, reason: action.reason, ...accountEventRequestContext(req) });
                    return NextResponse.json({ error: "Your payment could not be completed. Update your payment method in account settings, then retry.", code: "PAYMENT_NOT_COMPLETED", reason, subscriptionId: action.subscriptionId, invoiceId: action.invoiceId, paymentIntentId: action.paymentIntentId }, { status: 402 });
                }
            } catch (err: any) {
                const stripeErr = stripeErrorDetails(err);
                const reason = await recordPaymentFailure({ uid, route: "/api/billing/activate-subscription", action: "billing.activateSubscription", trigger: "code_download", customerId, subscriptionId: subscription.id, paymentIntentId: stripeErr.paymentIntentId, stripeErrorCode: stripeErr.code, declineCode: stripeErr.declineCode, ...accountEventRequestContext(req) });
                return NextResponse.json({ error: "Your payment could not be completed. Update your payment method in account settings, then retry.", code: "PAYMENT_NOT_COMPLETED", reason }, { status: 402 });
            }
        }
        await refreshTierFromStripeForUid(uid);
        return NextResponse.json({ ok: true });
    }, { csrf: true, methods: ["POST"] });
}
