/**
 * Essential first-party account event log (dispute evidence, phase 1).
 *
 * Why: Mixpanel, GA, and session replay all stay off until the visitor
 * chooses "Accept all", and server funnel events drop without stored
 * analytics consent. A paying user who rejects optional cookies can
 * therefore have zero Mixpanel events, no profile, and no replay, which
 * leaves a Stripe dispute with no first-party record of signup terms,
 * checkout, trial, payment, cancel, scan, download, or deploy.
 *
 * This log is not analytics. It records only account, billing, and
 * entitlement facts the server already knows, for security, fraud
 * prevention, and dispute resolution (privacy policy sections 2, 4, 8).
 * No page views, no replay, no project content, no email or name.
 * Analytics consent is not required and must never gate this write;
 * equally, this log must never be used for marketing or product
 * analytics. Keep the event list closed and the fields allowlisted.
 *
 * Storage: Firestore collection "account_events", one doc per event,
 * Admin SDK only (firebase.rules: admin read, no client write).
 * Retention: kept while the account is active and for 2 years after account close, then deleted or de-identified (privacy policy). No per-doc expiry is set because the close date is not known when an event is written; a purge job keyed on account close is follow-up.
 */

import { createHash, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "./auth";

export type AccountEventName =
    | "signup_terms_accepted"
    | "checkout_started"
    | "checkout_completed"
    | "trial_started"
    | "invoice_paid"
    | "invoice_payment_failed"
    | "subscription_cancel_requested"
    | "subscription_cancel_scheduled"
    | "subscription_cancelled"
    | "dispute_created"
    | "scan_started"
    | "scan_completed"
    | "paywall_blocked"
    | "download_completed"
    | "deploy_completed"
    | "credit_consumed"
    | "ai_edit_completed"
    | "ai_edit_failed"
    | "scan_failed";

export type AccountEventInput = {
    uid: string;
    event: AccountEventName;
    /** Where the fact was observed: a route path or "stripe_webhook". */
    source: string;
    plan?: string | null;
    trigger?: string | null;
    appId?: string | null;
    method?: string | null;
    termsVersion?: string | null;
    privacyVersion?: string | null;
    stripeCustomerId?: string | null;
    stripeSubscriptionId?: string | null;
    stripeCheckoutSessionId?: string | null;
    stripeInvoiceId?: string | null;
    stripePaymentIntentId?: string | null;
    stripeChargeId?: string | null;
    stripeEventId?: string | null;
    amountMinor?: number | null;
    currency?: string | null;
    /** Request context, browser-originated events only. Null for webhooks. */
    ip?: string | null;
    userAgent?: string | null;
    country?: string | null;
    /**
     * Stable key for exactly-once recording: a retried Stripe webhook or
     * a double-fired route collapses to one doc. Omit for repeatable
     * user actions (each download or deploy is its own fact).
     */
    dedupeKey?: string | null;
    outcome?: string | null;
    paymentFailureReason?: string | null;
    creditKind?: string | null;
    creditsConsumed?: number | null;
    creditsRemaining?: number | null;
    creditsLimit?: number | null;
    jobId?: string | null;
    requestId?: string | null;
    /** Internal AI failure diagnostics (ai_edit_failed). Content-free:
     * reason code/detail, model, turn counts, last mutation tool outcome.
     * Never prompt, file content, or model text. */
    reasonCode?: string | null;
    failureDetail?: string | null;
    model?: string | null;
    turnCount?: number | null;
    maxTurns?: number | null;
    lastMutationTool?: string | null;
    lastMutationCode?: string | null;
};

type HeaderCarrier = {
    headers?: { get?: (name: string) => string | null } | null;
};

/**
 * IP, user agent, and country from a browser-originated request.
 * Vercel sets x-vercel-forwarded-for and x-vercel-ip-country itself, so
 * those win over client-suppliable headers. The IP is evidence of the
 * network the request came from, not proof of a person.
 */
export function accountEventRequestContext(req: HeaderCarrier | null | undefined): {
    ip: string | null;
    userAgent: string | null;
    country: string | null;
} {
    const get = (name: string): string => {
        try {
            return (req?.headers?.get?.(name) || "").trim();
        } catch {
            return "";
        }
    };
    const ip =
        get("x-vercel-forwarded-for").split(",")[0]?.trim() ||
        get("x-forwarded-for").split(",")[0]?.trim() ||
        get("cf-connecting-ip") ||
        get("x-real-ip") ||
        "";
    const countryRaw = get("x-vercel-ip-country") || get("cf-ipcountry");
    return {
        ip: cleanIp(ip),
        userAgent: cleanText(get("user-agent"), 512),
        country: /^[A-Za-z]{2}$/.test(countryRaw) ? countryRaw.toUpperCase() : null,
    };
}

function cleanText(value: unknown, max: number): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : null;
}

function cleanIp(value: unknown): string | null {
    const ip = cleanText(value, 64);
    if (!ip) return null;
    // IPv4 or IPv6 literal only; anything else is header junk, not evidence.
    return /^[0-9a-fA-F.:]+$/.test(ip) && /[0-9]/.test(ip) ? ip : null;
}

function cleanCountry(value: unknown): string | null {
    return typeof value === "string" && /^[A-Za-z]{2}$/.test(value.trim())
        ? value.trim().toUpperCase()
        : null;
}

function cleanNonNegativeInt(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

export function accountEventDocId(input: AccountEventInput): string {
    if (!input.dedupeKey) return randomUUID();
    const hash = createHash("sha256")
        .update(`${input.uid}|${input.event}|${input.dedupeKey}`)
        .digest("hex");
    return `evt_${hash.slice(0, 40)}`;
}

/** Pure doc builder: allowlisted fields only, nulls kept for stable shape. */
export function buildAccountEventDoc(input: AccountEventInput, nowMs: number) {
    return {
        uid: input.uid,
        event: input.event,
        source: cleanText(input.source, 128) || "unknown",
        occurredAtMs: nowMs,
        plan: cleanText(input.plan, 32),
        trigger: cleanText(input.trigger, 64),
        appId: cleanText(input.appId, 128),
        method: cleanText(input.method, 32),
        termsVersion: cleanText(input.termsVersion, 32),
        privacyVersion: cleanText(input.privacyVersion, 32),
        stripeCustomerId: cleanText(input.stripeCustomerId, 128),
        stripeSubscriptionId: cleanText(input.stripeSubscriptionId, 128),
        stripeCheckoutSessionId: cleanText(input.stripeCheckoutSessionId, 128),
        stripeInvoiceId: cleanText(input.stripeInvoiceId, 128),
        stripePaymentIntentId: cleanText(input.stripePaymentIntentId, 128),
        stripeChargeId: cleanText(input.stripeChargeId, 128),
        stripeEventId: cleanText(input.stripeEventId, 128),
        amountMinor:
            typeof input.amountMinor === "number" && Number.isFinite(input.amountMinor)
                ? Math.round(input.amountMinor)
                : null,
        currency: cleanText(input.currency, 8)?.toLowerCase() ?? null,
        ip: cleanIp(input.ip),
        userAgent: cleanText(input.userAgent, 512),
        country: cleanCountry(input.country),
        outcome: cleanText(input.outcome, 32),
        paymentFailureReason: cleanText(input.paymentFailureReason, 64),
        creditKind: cleanText(input.creditKind, 32),
        creditsConsumed: cleanNonNegativeInt(input.creditsConsumed),
        creditsRemaining: cleanNonNegativeInt(input.creditsRemaining),
        creditsLimit: cleanNonNegativeInt(input.creditsLimit),
        jobId: cleanText(input.jobId, 128),
        requestId: cleanText(input.requestId, 128),
        reasonCode: cleanText(input.reasonCode, 96),
        failureDetail: cleanText(input.failureDetail, 400),
        model: cleanText(input.model, 120),
        turnCount: cleanNonNegativeInt(input.turnCount),
        maxTurns: cleanNonNegativeInt(input.maxTurns),
        lastMutationTool: cleanText(input.lastMutationTool, 64),
        lastMutationCode: cleanText(input.lastMutationCode, 80),
        dedupeKey: cleanText(input.dedupeKey, 256),
        schemaVersion: 2,
    };
}

/**
 * Record one account event. Awaited by callers so the evidence write is
 * not lost when the function freezes, but it never throws: a logging
 * failure must not fail checkout, a webhook, or a download. A deduped
 * retry (doc already exists) is success, not an error.
 */
export async function recordAccountEvent(input: AccountEventInput): Promise<boolean> {
    try {
        if (!input.uid || !input.event) return false;
        const db = getAdminDb();
        const ref = db.collection("account_events").doc(accountEventDocId(input));
        await ref.create({
            ...buildAccountEventDoc(input, Date.now()),
            occurredAt: FieldValue.serverTimestamp(),
        });
        return true;
    } catch (err) {
        const code = (err as { code?: unknown })?.code;
        // Firestore ALREADY_EXISTS (6): this exact fact is already recorded.
        if (code === 6 || code === "already-exists") return true;
        console.warn("[account-events] record failed", {
            event: input.event,
            error: err instanceof Error ? err.message : String(err),
        });
        return false;
    }
}
