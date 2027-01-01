import { captureCriticalEvent } from "@/lib/observability";
import { recordAccountEvent } from "./accountEvents";
import { paymentFailureReason } from "./billingSubscriptionGuard";

export type PaymentFailureInput = {
    uid: string;
    route: string;
    action: string;
    plan?: string | null;
    trigger?: string | null;
    appId?: string | null;
    customerId?: string | null;
    subscriptionId?: string | null;
    invoiceId?: string | null;
    paymentIntentId?: string | null;
    stripeEventId?: string | null;
    amountMinor?: number | null;
    currency?: string | null;
    subscriptionStatus?: string | null;
    invoiceStatus?: string | null;
    paymentIntentStatus?: string | null;
    nextActionType?: string | null;
    stripeErrorCode?: string | null;
    declineCode?: string | null;
    reason?: string | null;
    dedupeKey?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    country?: string | null;
};

function safeCode(value: unknown): string | null {
    return typeof value === "string" && /^[a-z0-9_.-]+$/i.test(value.trim())
        ? value.trim().slice(0, 64)
        : null;
}

export function stripeErrorDetails(error: any): { code: string | null; declineCode: string | null; paymentIntentId: string | null } {
    return {
        code: safeCode(error?.code || error?.raw?.code),
        declineCode: safeCode(error?.decline_code || error?.raw?.decline_code),
        paymentIntentId:
            typeof error?.payment_intent?.id === "string"
                ? error.payment_intent.id
                : typeof error?.raw?.payment_intent?.id === "string"
                  ? error.raw.payment_intent.id
                  : null,
    };
}

/**
 * Payment failures are revenue incidents, not generic frontend 402s.
 * One critical Slack alert plus one essential account_events row, with
 * structured Stripe IDs/reason and no email, card, hosted URL, or secret.
 */
export async function recordPaymentFailure(input: PaymentFailureInput): Promise<string> {
    const stripeErrorCode = safeCode(input.stripeErrorCode);
    const declineCode = safeCode(input.declineCode);
    const reason =
        safeCode(input.reason) ||
        paymentFailureReason({
            paymentIntentStatus: input.paymentIntentStatus,
            nextActionType: input.nextActionType,
            stripeErrorCode,
            declineCode,
            invoiceStatus: input.invoiceStatus,
            subscriptionStatus: input.subscriptionStatus,
        });
    const amount =
        typeof input.amountMinor === "number" && input.currency
            ? `${(input.amountMinor / 100).toFixed(2)} ${input.currency.toUpperCase()}`
            : "amount unknown";
    const message =
        `PAYMENT FAILURE ${reason} ${amount} action=${input.action} ` +
        `uid=${input.uid} customer=${input.customerId || "unknown"} ` +
        `subscription=${input.subscriptionId || "unknown"} invoice=${input.invoiceId || "unknown"} ` +
        `paymentIntent=${input.paymentIntentId || "unknown"} ` +
        `subscriptionStatus=${input.subscriptionStatus || "unknown"} ` +
        `invoiceStatus=${input.invoiceStatus || "unknown"} ` +
        `paymentIntentStatus=${input.paymentIntentStatus || "unknown"} ` +
        `nextAction=${input.nextActionType || "none"} stripeCode=${stripeErrorCode || "none"} ` +
        `declineCode=${declineCode || "none"}`;

    await Promise.allSettled([
        captureCriticalEvent({
            source: "vercel",
            severity: "critical",
            statusCode: 402,
            route: input.route,
            method: "POST",
            action: input.action,
            service: "billing-payment-failure",
            userId: input.uid,
            message,
            errorName: reason,
            extra: {
                paymentFailure: true,
                reason,
                plan: input.plan || null,
                trigger: input.trigger || null,
                appId: input.appId || null,
                customerId: input.customerId || null,
                subscriptionId: input.subscriptionId || null,
                invoiceId: input.invoiceId || null,
                paymentIntentId: input.paymentIntentId || null,
                stripeEventId: input.stripeEventId || null,
                amountMinor: input.amountMinor ?? null,
                currency: input.currency || null,
                subscriptionStatus: input.subscriptionStatus || null,
                invoiceStatus: input.invoiceStatus || null,
                paymentIntentStatus: input.paymentIntentStatus || null,
                nextActionType: input.nextActionType || null,
                stripeErrorCode,
                declineCode,
            },
        }),
        recordAccountEvent({
            uid: input.uid,
            event: "invoice_payment_failed",
            source: input.route,
            plan: input.plan || null,
            trigger: input.trigger || input.action,
            appId: input.appId || null,
            stripeCustomerId: input.customerId || null,
            stripeSubscriptionId: input.subscriptionId || null,
            stripeInvoiceId: input.invoiceId || null,
            stripePaymentIntentId: input.paymentIntentId || null,
            stripeEventId: input.stripeEventId || null,
            amountMinor: input.amountMinor ?? null,
            currency: input.currency || null,
            outcome: reason.slice(0, 32),
            paymentFailureReason: reason,
            ip: input.ip || null,
            userAgent: input.userAgent || null,
            country: input.country || null,
            dedupeKey:
                input.dedupeKey ||
                `payment-failure:${input.action}:${input.invoiceId || input.paymentIntentId || input.subscriptionId || input.uid}:${reason}`,
        }),
    ]);
    return reason;
}
