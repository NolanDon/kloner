// app/api/stripe/webhook/route.ts
import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import admin from "firebase-admin";
import { Resend } from "resend";
import {
  effectiveTierFromStripeSubscription,
  hasCustomerEverPaid,
  getUidForStripeCustomer,
  linkCustomerToUid,
  mapPriceToTier,
  setUserTierFromStripe,
} from "../../_lib/billing";
import { captureCriticalEvent, captureException } from "@/lib/observability";
import { markFreeTrialUsed } from "@/app/api/_lib/freeTrial";
import {
  makeRecoveryCheckoutUrl,
  makeUnsubUrl,
} from "@/app/api/private/email-links";
import {
  canSendRecoveryOfferEmail,
  hasActiveOrTrialingStripeSubscription,
  hasSentRecoveryOfferEmail,
  hasAbandonedSubscriptionCheckout,
  hasLikelyActivePaidAccess,
  hasUserScannedSite,
} from "@/app/api/_lib/recoveryOffer";
import { deliverRecoveryOfferEmail } from "@/app/api/_lib/recoveryOfferDelivery";
import { buildRecoveryOfferEmail } from "@/app/api/_lib/recoveryOfferEmail";
import { checkStripeCheckoutAbuse } from "@/app/api/_lib/stripeCheckoutAbuse";
import { trackFunnelEventServer } from "@/app/api/_lib/funnelEvents";
import { hasStoredAnalyticsConsent } from "@/app/api/_lib/analyticsConsent";
import { recordAccountEvent } from "@/app/api/_lib/accountEvents";
import { recordPaymentFailure } from "@/app/api/_lib/paymentFailureObservability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const WELCOME_SENDER = "Nolan From Kloner <hello@kloner.app>";
const RECOVERY_SENDER = "Kloner Team <hello@kloner.app>";

// ------------------------
// Stripe clients (support test + live safely)
// ------------------------
const STRIPE_API_VERSION: Stripe.LatestApiVersion = "2025-10-29.clover";

const STRIPE_LIVE_KEY =
  process.env.STRIPE_SECRET_KEY_LIVE ||
  process.env.STRIPE_SECRET_KEY_PROD ||
  process.env.STRIPE_SECRET_KEY ||
  "";
const STRIPE_TEST_KEY =
  process.env.STRIPE_SECRET_KEY_TEST || process.env.STRIPE_SECRET_KEY || "";

const stripeLive = STRIPE_LIVE_KEY
  ? new Stripe(STRIPE_LIVE_KEY, { apiVersion: STRIPE_API_VERSION })
  : null;

const stripeTest = STRIPE_TEST_KEY
  ? new Stripe(STRIPE_TEST_KEY, { apiVersion: STRIPE_API_VERSION })
  : null;

function stripeForMode(livemode: boolean): Stripe {
  const s = livemode ? stripeLive : stripeTest;
  if (!s) {
    const k = process.env.STRIPE_SECRET_KEY || "";
    if (!k) throw new Error("Stripe API key missing");
    return new Stripe(k, { apiVersion: STRIPE_API_VERSION });
  }
  return s;
}

// Webhook secrets (support test + live; verify against both)
const WH_LIVE =
  process.env.STRIPE_WEBHOOK_SECRET_LIVE ||
  process.env.STRIPE_WEBHOOK_SECRET_PROD ||
  process.env.STRIPE_WEBHOOK_SECRET ||
  "";
const WH_TEST =
  process.env.STRIPE_WEBHOOK_SECRET_TEST ||
  process.env.STRIPE_WEBHOOK_SECRET ||
  "";

// ------------------------
// Firebase Admin init
// ------------------------
if (!admin.apps.length) {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT missing for webhook");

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

async function sendTrialStartedSlackAlert(uid: string, subscriptionId: string): Promise<void> {
  const webhookUrl = (process.env.SLACK_ERROR_WEBHOOK_URL || process.env.SLACK_WEBHOOK_URL || "").trim();
  if (!webhookUrl) return;

  const alertRef = db.collection("kloner_slack_event_dedupe").doc(`trial_started_${subscriptionId}`);
  const claimed = await db.runTransaction(async (tx) => {
    const existing = await tx.get(alertRef);
    if (existing.exists) return false;
    tx.create(alertRef, { event: "trial_started", uid, status: "sending", createdAt: Date.now() });
    return true;
  });
  if (!claimed) return;

  try {
    const authUser = await admin.auth().getUser(uid);
    const email = authUser.email?.trim() || uid;
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: `:tada: *Free trial started* · ${email}`,
        username: "Kloner",
        icon_emoji: ":large_orange_circle:",
        unfurl_links: false,
        unfurl_media: false,
      }),
    });
    if (!response.ok) throw new Error(`Slack returned ${response.status}`);
    await alertRef.set({ status: "sent", sentAt: Date.now() }, { merge: true });
  } catch (error) {
    await alertRef.delete().catch(() => undefined);
    console.error("[stripe-webhook] trial-start Slack alert failed", { uid, subscriptionId, error });
  }
}

async function sendCheckoutActivitySlackAlert(
  outcome: "succeeded" | "abandoned",
  session: Stripe.Checkout.Session,
  uid: string,
): Promise<void> {
  if (cleanStr(session.metadata?.plan, 32) !== "pro") return;
  const webhookUrl = (process.env.SLACK_ERROR_WEBHOOK_URL || process.env.SLACK_WEBHOOK_URL || "").trim();
  if (!webhookUrl) return;

  const alertRef = db.collection("kloner_slack_event_dedupe").doc(`checkout_${outcome}_${session.id}`);
  const claimed = await db.runTransaction(async (tx) => {
    const existing = await tx.get(alertRef);
    if (existing.exists) return false;
    tx.create(alertRef, { event: `checkout_${outcome}`, uid, sessionId: session.id, status: "sending", createdAt: Date.now() });
    return true;
  });
  if (!claimed) return;

  try {
    const authUser = await admin.auth().getUser(uid);
    const email = authUser.email?.trim() || uid;
    const checkoutContext = cleanStr(session.metadata?.checkoutContext, 40);
    const contextLabel = checkoutContext === "editor_deploy"
      ? "Editor · Deploy"
      : checkoutContext === "editor_download"
        ? "Editor · Code download"
        : checkoutContext === "dashboard_deploy"
          ? "Dashboard · App deploy"
        : "Dashboard · Scan";
    const trial = session.metadata?.trialWelcomeEmail === "1";
    const label = outcome === "succeeded" ? "Stripe checkout successful" : "Stripe checkout abandoned";
    const emoji = outcome === "succeeded" ? ":white_check_mark:" : ":hourglass:";
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: `${emoji} *${label}* · ${email} · ${contextLabel} · ${trial ? "7-day free trial" : "Paid plan"}`,
        username: "Kloner",
        icon_emoji: ":large_orange_circle:",
        unfurl_links: false,
        unfurl_media: false,
      }),
    });
    if (!response.ok) throw new Error(`Slack returned ${response.status}`);
    await alertRef.set({ status: "sent", sentAt: Date.now() }, { merge: true });
  } catch (error) {
    await alertRef.delete().catch(() => undefined);
    console.error("[stripe-webhook] checkout activity Slack alert failed", { uid, sessionId: session.id, outcome, error });
  }
}

// ------------------------
// Affiliate constants
// ------------------------
const AFF_RATE = 0.3;
const AFF_CAP_MONTHS = 12;
const AFF_PENDING_DAYS = 14;

function getResend() {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY env not set");
  return new Resend(key);
}

function appOrigin() {
  return (
    process.env.FRONTEND_BASE_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "https://kloner.app"
  ).replace(/\/$/, "");
}

function buildTrialWelcomeHtml(args: {
  name?: string | null;
  dashboardUrl: string;
}) {
  const safeName = (args.name || "there").trim() || "there";

  return `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8" />
    <title>Your Kloner trial is live</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
        <tr>
            <td align="center" style="padding:40px 16px;">
                <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:560px;">
                    <tr>
                        <td style="font-size:15px;line-height:1.65;">
                            <p style="margin:0 0 16px 0;">Hey ${safeName},</p>

                            <p style="margin:0 0 16px 0;">
                                Your Kloner trial is live. Visit the dashboard and enter a URL in the top field to start building.
                            </p>

                            <div style="margin:0 0 16px 0;padding:12px;border:1px solid #e5e7eb;border-radius:10px;background:#f9fafb;">
                                <p style="margin:0;font-weight:700;color:#374151;">
                                    The dashboard is where everything starts.
                                </p>
                            </div>

                            <p style="margin:0 0 24px 0;">
                                <a href="${args.dashboardUrl}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#111827;color:#ffffff;text-decoration:none;font-weight:600;">
                                    Open your dashboard
                                </a>
                            </p>

                            <p style="margin:0 0 24px 0;color:#6b7280;">— The Kloner team</p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>`;
}

function buildTrialWelcomeText(args: {
  name?: string | null;
  dashboardUrl: string;
}) {
  const safeName = (args.name || "there").trim() || "there";

  return `Hey ${safeName},

Your Kloner trial is live. Visit the dashboard and enter a URL in the top field to start building.

The dashboard is where everything starts.

Open your dashboard:
${args.dashboardUrl}

— The Kloner team`;
}

async function sendTrialWelcomeEmail(params: {
  uid: string;
  sessionId: string;
  email: string;
  name?: string | null;
}) {
  const userRef = db.collection("kloner_users").doc(params.uid);
  const snap = await userRef.get();
  const data = snap.exists ? (snap.data() as any) : {};
  if (data?.trialWelcomeEmailSessionId === params.sessionId) return;

  const from = process.env.WELCOME_EMAIL_FROM || WELCOME_SENDER;
  if (!from) throw new Error("WELCOME_EMAIL_FROM env not set");

  const dashboardUrl = `${appOrigin()}/dashboard/view`;
  const resend = getResend();
  const result = await resend.emails.send({
    from,
    to: params.email,
    subject: "Welcome to your Kloner trial",
    text: buildTrialWelcomeText({ name: params.name, dashboardUrl }),
    html: buildTrialWelcomeHtml({ name: params.name, dashboardUrl }),
  });

  if (
    result &&
    typeof result === "object" &&
    "error" in result &&
    (result as any).error
  ) {
    throw new Error(
      ((result as any).error?.message as string) || "Email send failed",
    );
  }

  await userRef.set(
    {
      trialWelcomeEmailSessionId: params.sessionId,
      trialWelcomeEmailSentAt: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

async function sendRecoveryOfferEmail(params: {
  uid: string;
  sessionId: string;
  email: string;
  name?: string | null;
  stripe: Stripe;
  customerId?: string | null;
  eventId: string;
  failedSessionId?: string;
}) {
  const userRef = db.collection("kloner_users").doc(params.uid);
  const snap = await userRef.get();
  const data = snap.exists ? (snap.data() as any) : {};
  const logSkip = (reason: string) => console.info("[stripe-webhook] recovery email skipped", {
    eventId: params.eventId,
    sessionId: params.sessionId,
    uid: params.uid,
    reason,
  });

  // Stripe's event confirms an abandoned session, while recent app activity may
  // mean the customer is actively retrying. The inactivity and live-session
  // checks below keep the recovery email from interrupting that retry.
  if (data?.notificationPrefs?.journeyEmails === false) {
    logSkip("unsubscribed");
    return;
  }
  if (hasSentRecoveryOfferEmail(data)) {
    logSkip("already_sent_or_legacy_marker");
    return;
  }

  const activityGate = canSendRecoveryOfferEmail(data);
  if (!activityGate.ok) {
    logSkip(activityGate.reason || "recent_activity");
    return;
  }

  if (hasLikelyActivePaidAccess(data)) {
    logSkip("active_paid_access");
    return;
  }

  const customerId =
    typeof params.customerId === "string" && params.customerId.trim()
      ? params.customerId.trim()
      : typeof data?.stripeCustomerId === "string" &&
          data.stripeCustomerId.trim()
        ? data.stripeCustomerId.trim()
        : "";
  if (customerId) {
    const activeSub = await hasActiveOrTrialingStripeSubscription(
      params.stripe,
      customerId,
    );
    if (activeSub) {
      logSkip("active_or_trialing_stripe_subscription");
      return;
    }

    const stillAbandoned = await hasAbandonedSubscriptionCheckout(
      params.stripe,
      customerId,
      Date.now(),
      params.failedSessionId,
    );
    if (!stillAbandoned) {
      logSkip("newer_open_or_no_current_abandoned_checkout");
      return;
    }
  } else {
    logSkip("missing_stripe_customer");
    return;
  }

  const from = process.env.WELCOME_EMAIL_FROM || RECOVERY_SENDER;
  const linkUrl = makeRecoveryCheckoutUrl({ uid: params.uid, kind: "exit40" });
  const unsubUrl = makeUnsubUrl({ uid: params.uid, kind: "journey" });
  const offer = buildRecoveryOfferEmail({
    name: params.name,
    seed: params.uid,
    linkUrl,
    unsubUrl,
    variant: "checkout",
  });
  const resend = getResend();
  const delivered = await deliverRecoveryOfferEmail({
    db,
    userRef,
    variant: "checkout",
    payload: {
      from,
      replyTo: "support@kloner.app",
      to: params.email,
      subject: offer.subject,
      text: offer.text,
      html: offer.html,
    },
    send: (payload, options) => resend.emails.send(payload!, options),
  });
  if (!delivered) logSkip("delivery_not_claimed_or_already_recorded");
}

async function sendPaymentRecoveryEmail(params: {
  uid: string;
  email: string;
  name?: string | null;
  stripe: Stripe;
  customerId?: string | null;
  subscriptionId?: string | null;
  linkUrl?: string | null;
  dedupeKey: string;
  eventId: string;
}) {
  const userRef = db.collection("kloner_users").doc(params.uid);
  const snap = await userRef.get();
  const data = snap.exists ? (snap.data() as any) : {};
  const logSkip = (reason: string) => console.info("[stripe-webhook] payment recovery email skipped", {
    eventId: params.eventId,
    uid: params.uid,
    dedupeKey: params.dedupeKey,
    reason,
  });
  if (data?.notificationPrefs?.journeyEmails === false) { logSkip("unsubscribed"); return false; }
  if (!(await hasUserScannedSite(db, params.uid, data))) { logSkip("no_scanned_site"); return false; }
  if (params.subscriptionId) {
    try {
      const sub = await params.stripe.subscriptions.retrieve(params.subscriptionId);
      if (sub.status === "active") { logSkip("subscription_active_paid"); return false; }
    } catch {
      // Delivery transaction still blocks a mirrored active subscription.
    }
  }
  const linkUrl = params.linkUrl || makeRecoveryCheckoutUrl({ uid: params.uid, kind: "exit40" });
  const offer = buildRecoveryOfferEmail({
    name: params.name,
    seed: params.uid,
    linkUrl,
    unsubUrl: makeUnsubUrl({ uid: params.uid, kind: "journey" }),
    variant: "payment",
  });
  const resend = getResend();
  const delivered = await deliverRecoveryOfferEmail({
    db,
    userRef,
    variant: "payment",
    dedupeKey: params.dedupeKey,
    cooldownMs: 72 * 60 * 60 * 1000,
    payload: {
      from: process.env.WELCOME_EMAIL_FROM || RECOVERY_SENDER,
      replyTo: "support@kloner.app",
      to: params.email,
      subject: offer.subject,
      text: offer.text,
      html: offer.html,
    },
    send: (payload, options) => resend.emails.send(payload!, options),
  });
  if (!delivered) logSkip("dedupe_cooldown_or_active");
  return delivered;
}

// ------------------------
// Helpers
// ------------------------
function cleanStr(v: unknown, max = 128): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function cleanInt(v: unknown): number | null {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string"
        ? Number.parseInt(v, 10)
        : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.floor(n));
}

async function applyAiCreditTopupFromCheckoutSession(
  session: Stripe.Checkout.Session,
) {
  const meta = (session.metadata || {}) as Record<string, any>;
  if (cleanStr(meta.type) !== "ai_credit_topup") return;

  // Only credit after Stripe confirms payment.
  // For async methods, use checkout.session.async_payment_succeeded.
  const paymentStatus =
    typeof (session as any).payment_status === "string"
      ? (session as any).payment_status
      : "";
  if (
    paymentStatus &&
    paymentStatus !== "paid" &&
    paymentStatus !== "no_payment_required"
  ) {
    return;
  }

  const uid = cleanStr(meta.firebaseUid || meta.uid, 256);
  const credits = cleanInt(meta.aiEditCredits);

  if (!uid || !credits) {
    console.warn("[stripe-webhook] topup missing uid/credits", {
      sessionId: session.id,
      uid,
      credits,
    });
    return;
  }

  const topupRef = db.collection("stripe_credit_topups").doc(session.id);
  const userRef = db.collection("kloner_users").doc(uid);

  await db.runTransaction(async (tx: any) => {
    const topupSnap = await tx.get(topupRef);
    if (topupSnap.exists) return;

    const userSnap = await tx.get(userRef);
    const data = userSnap.exists ? (userSnap.data() as any) : {};
    const bucket =
      data["credits.aiEdits"] || (data.credits && data.credits.aiEdits) || {};

    // If remaining is null, treat as unlimited and skip crediting.
    const remainingRaw = bucket?.remaining;
    if (remainingRaw === null) {
      tx.set(
        topupRef,
        {
          uid,
          credits,
          skipped: true,
          reason: "unlimited_remaining_null",
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          livemode: !!session.livemode,
          customerId:
            typeof session.customer === "string"
              ? session.customer
              : session.customer?.id || null,
          paymentIntentId:
            typeof session.payment_intent === "string"
              ? session.payment_intent
              : session.payment_intent?.id || null,
        },
        { merge: true },
      );
      return;
    }

    const remaining =
      typeof remainingRaw === "number" &&
      Number.isFinite(remainingRaw) &&
      remainingRaw >= 0
        ? remainingRaw
        : 0;

    const monthlyLimitRaw = bucket?.monthlyLimit;
    const monthlyLimit =
      typeof monthlyLimitRaw === "number" &&
      Number.isFinite(monthlyLimitRaw) &&
      monthlyLimitRaw >= 0
        ? monthlyLimitRaw
        : null;

    const bonusRaw = (bucket as any)?.bonusRemaining;
    const existingBonus =
      typeof bonusRaw === "number" && Number.isFinite(bonusRaw) && bonusRaw >= 0
        ? Math.floor(bonusRaw)
        : monthlyLimit !== null
          ? Math.max(0, remaining - monthlyLimit)
          : 0;

    const newRemaining = remaining + credits;
    const newBonusRemaining = existingBonus + credits;

    const nextBucket: Record<string, any> = {
      ...(bucket && typeof bucket === "object" ? bucket : {}),
      remaining: newRemaining,
      bonusRemaining: newBonusRemaining,
      lastTopUpAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    // Avoid writing undefined fields.
    for (const k of Object.keys(nextBucket)) {
      if (nextBucket[k] === undefined) delete nextBucket[k];
    }

    tx.set(userRef, { "credits.aiEdits": nextBucket }, { merge: true });

    tx.set(
      topupRef,
      {
        uid,
        credits,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        livemode: !!session.livemode,
        customerId:
          typeof session.customer === "string"
            ? session.customer
            : session.customer?.id || null,
        paymentIntentId:
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : session.payment_intent?.id || null,
        paymentStatus: paymentStatus || null,
      },
      { merge: true },
    );
  });
}

function monthKeyFromUnix(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

function getInvoicePaidAtSec(invoice: Stripe.Invoice): number {
  const anyInv = invoice as any;
  const paidAtSec =
    typeof anyInv.status_transitions?.paid_at === "number"
      ? anyInv.status_transitions.paid_at
      : typeof anyInv.created === "number"
        ? anyInv.created
        : Math.floor(Date.now() / 1000);
  return paidAtSec;
}

function getInvoicePaidAtDate(invoice: Stripe.Invoice): Date {
  return new Date(getInvoicePaidAtSec(invoice) * 1000);
}

function getInvoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const anyInv = invoice as any;

  const direct =
    typeof anyInv.subscription === "string"
      ? anyInv.subscription
      : typeof anyInv.subscription?.id === "string"
        ? anyInv.subscription.id
        : null;
  if (direct) return direct;

  const line0 = anyInv.lines?.data?.[0];
  const fromLine =
    typeof line0?.subscription === "string"
      ? line0.subscription
      : typeof line0?.subscription?.id === "string"
        ? line0.subscription.id
        : null;

  const parentSub =
    typeof anyInv?.parent?.subscription_details?.subscription === "string"
      ? anyInv.parent.subscription_details.subscription
      : typeof anyInv?.parent?.subscription_details?.subscription?.id ===
          "string"
        ? anyInv.parent.subscription_details.subscription.id
        : null;

  return fromLine || parentSub || null;
}

/** Fallback: find uid by stripeCustomerId field if mapping doc is missing */
async function findUidByCustomerId(customerId: string): Promise<string | null> {
  // `users` is the canonical collection for current accounts. Keep the
  // legacy collection as a fallback while older records are migrated.
  for (const collection of ["users", "kloner_users"]) {
    const snap = await db
      .collection(collection)
      .where("stripeCustomerId", "==", customerId)
      .limit(1)
      .get();

    if (!snap.empty) return snap.docs[0]!.id;
  }

  return null;
}

/** Resolve uid from mapping table or fallback query */
async function resolveUidForCustomerId(
  customerId: string,
): Promise<string | null> {
  let uid = await getUidForStripeCustomer(customerId);

  if (!uid) {
    uid = await findUidByCustomerId(customerId);
    if (uid) await linkCustomerToUid(customerId, uid);
  }

  return uid;
}

async function reportMissingStripeUid(params: {
  customerId: string;
  eventType: string;
  eventId: string;
}): Promise<void> {
  await captureCriticalEvent({
    source: "vercel",
    severity: "critical",
    alwaysNotifySlack: true,
    statusCode: 500,
    route: "/api/stripe/webhook",
    method: "POST",
    action: "billing.stripe.uid_resolution_failed",
    service: "billing-subscription",
    message: `Stripe webhook ${params.eventId} could not resolve a Firebase UID for customer ${params.customerId}; live-site enforcement was not run.`,
    extra: {
      eventType: params.eventType,
      stripeEventId: params.eventId,
      stripeCustomerId: params.customerId,
      searchedCollections: ["users", "kloner_users"],
    },
  });
}

/**
 * Prefer metadata from invoice payload, then subscription metadata, then customer metadata.
 */
async function resolveAffiliateRefForInvoice(params: {
  stripe: Stripe;
  invoice: Stripe.Invoice;
}): Promise<{ affiliateRef: string; affiliateSource: string }> {
  const { stripe, invoice } = params;
  const anyInv = invoice as any;

  const parentMeta = anyInv?.parent?.subscription_details?.metadata;
  const pRef = cleanStr(parentMeta?.affiliateRef);
  const pSrc = cleanStr(parentMeta?.affiliateSource);
  if (pRef) return { affiliateRef: pRef, affiliateSource: pSrc };

  const lineMeta = anyInv?.lines?.data?.[0]?.metadata;
  const lRef = cleanStr(lineMeta?.affiliateRef);
  const lSrc = cleanStr(lineMeta?.affiliateSource);
  if (lRef) return { affiliateRef: lRef, affiliateSource: lSrc };

  try {
    const subId = getInvoiceSubscriptionId(invoice);
    if (subId) {
      const sub = await stripe.subscriptions.retrieve(subId);
      const affiliateRef = cleanStr((sub.metadata as any)?.affiliateRef);
      const affiliateSource = cleanStr((sub.metadata as any)?.affiliateSource);
      if (affiliateRef) return { affiliateRef, affiliateSource };
    }
  } catch {}

  try {
    const custId =
      typeof invoice.customer === "string"
        ? invoice.customer
        : invoice.customer?.id;
    if (custId) {
      const cust = await stripe.customers.retrieve(custId);
      const meta = (cust as any)?.metadata || {};
      const affiliateRef = cleanStr(meta?.affiliateRef);
      const affiliateSource = cleanStr(meta?.affiliateSource);
      if (affiliateRef) return { affiliateRef, affiliateSource };
    }
  } catch {}

  return { affiliateRef: "", affiliateSource: "" };
}

/**
 * Hard rule: lock affiliateRef on first paid.
 */
async function ensureAffiliateLockOnFirstPaid(params: {
  uid: string;
  stripe: Stripe;
  invoice: Stripe.Invoice;
  paidAtDate: Date;
}): Promise<{
  affiliateRefLocked: string;
  affiliateSourceLocked: string;
} | null> {
  const { uid, stripe, invoice, paidAtDate } = params;

  const userRef = db.collection("kloner_users").doc(uid);
  const snap = await userRef.get();
  const data = snap.exists ? (snap.data() as any) : {};

  const lockedAtExists = !!data?.affiliateRefLockedAt;
  const lockedRefExisting = cleanStr(data?.affiliateRefLocked || "");
  const lockedSrcExisting = cleanStr(data?.affiliateSourceLocked || "");

  if (lockedAtExists && lockedRefExisting) {
    await userRef.set(
      { affiliateLastSeenAt: admin.firestore.FieldValue.serverTimestamp() },
      { merge: true },
    );
    return {
      affiliateRefLocked: lockedRefExisting,
      affiliateSourceLocked:
        lockedSrcExisting || cleanStr(data?.affiliateSource || "") || "unknown",
    };
  }

  const resolved = await resolveAffiliateRefForInvoice({ stripe, invoice });
  const affiliateRef = resolved.affiliateRef;
  const affiliateSource =
    resolved.affiliateSource ||
    cleanStr(data?.affiliateSource || "") ||
    "unknown";

  if (!affiliateRef) return null;

  const existingFirstPaid =
    data?.affiliateFirstPaidAt instanceof admin.firestore.Timestamp
      ? (data.affiliateFirstPaidAt as admin.firestore.Timestamp)
      : null;

  await userRef.set(
    {
      affiliateRefLockedAt: admin.firestore.FieldValue.serverTimestamp(),
      affiliateRefLocked: affiliateRef,
      affiliateSourceLocked: affiliateSource || "unknown",
      affiliateLastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      affiliateFirstPaidAt: existingFirstPaid
        ? existingFirstPaid
        : admin.firestore.Timestamp.fromDate(paidAtDate),
    },
    { merge: true },
  );

  return {
    affiliateRefLocked: affiliateRef,
    affiliateSourceLocked: affiliateSource || "unknown",
  };
}

function statusForReason(reason: "refund" | "dispute" | "voided" | "failed") {
  if (reason === "refund") return "refunded";
  if (reason === "dispute") return "disputed";
  return "reversed";
}

async function reverseEntryDirect(params: {
  affiliateRef: string;
  entryId: string;
  reason: "refund" | "dispute" | "voided" | "failed";
}): Promise<void> {
  const { affiliateRef, entryId, reason } = params;

  const ref = db
    .collection("affiliate_ledger")
    .doc(affiliateRef)
    .collection("entries")
    .doc(entryId);

  const snap = await ref.get();
  if (!snap.exists) return;

  const cur = snap.data() as any;
  if (
    cur?.status === "refunded" ||
    cur?.status === "disputed" ||
    cur?.status === "reversed"
  )
    return;

  const now = admin.firestore.FieldValue.serverTimestamp();

  await ref.set(
    {
      status: statusForReason(reason),
      reversedAt: now,
      reversalReason: reason,
      updatedAt: now,
    },
    { merge: true },
  );
}

async function reverseByLookupId(params: {
  lookupId: string;
  reason: "refund" | "dispute" | "voided" | "failed";
}): Promise<void> {
  const { lookupId, reason } = params;

  const snap = await db
    .collection("affiliate_reverse_invoice")
    .doc(lookupId)
    .get();
  if (!snap.exists) return;

  const data = snap.data() as any;
  const affiliateRef = cleanStr(data?.affiliateRef || "");
  const entryId = cleanStr(data?.entryId || "");
  if (!affiliateRef || !entryId) return;

  await reverseEntryDirect({ affiliateRef, entryId, reason });
}

/**
 * Find the subscription invoice for a PaymentIntent.
 * This is the core join that fixes your “invoice.paid has no pi/ch” problem.
 */
async function findInvoiceIdForPaymentIntent(
  stripe: Stripe,
  piId: string,
): Promise<string> {
  if (!piId) return "";
  try {
    const res = await stripe.invoices.search({
      query: `payment_intent:"${piId}"`,
      limit: 1,
    });
    return res.data?.[0]?.id || "";
  } catch (e) {
    console.error(
      "[stripe] invoices.search payment_intent failed",
      { piId },
      e,
    );
    return "";
  }
}

async function writeAffiliateLedgerForInvoicePaid(params: {
  stripe: Stripe;
  invoice: Stripe.Invoice;
  overrides?: {
    chargeId?: string | null;
    paymentIntentId?: string | null;
  };
}): Promise<void> {
  const { stripe, invoice, overrides } = params;

  const customerId =
    typeof invoice.customer === "string"
      ? invoice.customer
      : invoice.customer?.id;
  if (!customerId) return;

  const uid = await resolveUidForCustomerId(customerId);
  if (!uid) return;

  const netCollectedCents = Number((invoice as any).amount_paid ?? 0);
  if (!Number.isFinite(netCollectedCents) || netCollectedCents <= 0) return;

  const paidAtSec = getInvoicePaidAtSec(invoice);
  const paidAtDate = getInvoicePaidAtDate(invoice);

  const locked = await ensureAffiliateLockOnFirstPaid({
    uid,
    stripe,
    invoice,
    paidAtDate,
  });
  if (!locked?.affiliateRefLocked) return;

  const affiliateRefUsed = locked.affiliateRefLocked;
  const affiliateSourceUsed = locked.affiliateSourceLocked || "unknown";

  const userRef = db.collection("kloner_users").doc(uid);
  const userSnap = await userRef.get();
  const userData = userSnap.exists ? (userSnap.data() as any) : {};
  const firstPaidAt =
    userData?.affiliateFirstPaidAt instanceof admin.firestore.Timestamp
      ? (userData.affiliateFirstPaidAt as admin.firestore.Timestamp)
      : null;

  if (firstPaidAt) {
    const capEnd = addMonths(firstPaidAt.toDate(), AFF_CAP_MONTHS);
    if (paidAtDate.getTime() > capEnd.getTime()) return;
  }

  const entryRef = db
    .collection("affiliate_ledger")
    .doc(affiliateRefUsed)
    .collection("entries")
    .doc(invoice.id);

  const chargeId = cleanStr(overrides?.chargeId || "") || null;
  const paymentIntentId = cleanStr(overrides?.paymentIntentId || "") || null;

  const subscriptionId = getInvoiceSubscriptionId(invoice);
  const commissionCents = Math.round(netCollectedCents * AFF_RATE);
  const periodKey = monthKeyFromUnix(paidAtSec);

  const eligibleAt = admin.firestore.Timestamp.fromDate(
    new Date(paidAtDate.getTime() + AFF_PENDING_DAYS * 24 * 60 * 60 * 1000),
  );

  const now = admin.firestore.FieldValue.serverTimestamp();

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(entryRef);

    if (!snap.exists) {
      tx.set(
        entryRef,
        {
          affiliateRef: affiliateRefUsed,
          affiliateSource: affiliateSourceUsed,

          uid,
          customerId,
          subscriptionId: subscriptionId || null,

          invoiceId: invoice.id,
          invoiceNumber: (invoice as any).number || null,

          chargeId,
          paymentIntentId,

          netCollectedCents,
          commissionRate: AFF_RATE,
          commissionCents,

          currency: (invoice as any).currency || "usd",
          periodKey,

          paidAt: admin.firestore.Timestamp.fromDate(paidAtDate),
          eligibleAt,

          status: "pending",
          createdAt: now,
          updatedAt: now,
        },
        { merge: false },
      );
    } else {
      const cur = snap.data() as any;

      // Patch only missing ids, never overwrite non-null ids
      const patch: any = { updatedAt: now };

      if (!cur?.chargeId && chargeId) patch.chargeId = chargeId;
      if (!cur?.paymentIntentId && paymentIntentId)
        patch.paymentIntentId = paymentIntentId;

      // If nothing to patch, do nothing.
      if (Object.keys(patch).length > 1) {
        tx.set(entryRef, patch, { merge: true });
      }
    }
  });
}

/**
 * Create the affiliate ledger entry from charge.succeeded (the event that reliably has pi + ch).
 * It finds the invoice via payment_intent and then calls the same writer.
 */
async function handleChargeSucceededForAffiliate(params: {
  stripe: Stripe;
  charge: Stripe.Charge;
}): Promise<void> {
  const { stripe, charge } = params;

  const chId = typeof charge.id === "string" ? charge.id : "";
  const piId =
    typeof (charge as any).payment_intent === "string"
      ? (charge as any).payment_intent
      : typeof (charge as any).payment_intent?.id === "string"
        ? (charge as any).payment_intent.id
        : "";

  if (!chId || !piId) return;

  const invoiceId = await findInvoiceIdForPaymentIntent(stripe, piId);
  if (!invoiceId) return;

  try {
    const invFull = await stripe.invoices.retrieve(invoiceId, {
      expand: ["subscription"],
    });
    await writeAffiliateLedgerForInvoicePaid({
      stripe,
      invoice: invFull,
      overrides: { chargeId: chId, paymentIntentId: piId },
    });
  } catch (e) {
    console.error(
      "[stripe] charge.succeeded -> invoice.retrieve failed",
      { invoiceId, chId, piId },
      e,
    );
  }
}

/**
 * Refund reversal driven by refund.created (refund object has pi + charge).
 * This is the second half of the “same payment_intent join” approach.
 */
async function handleRefundCreatedForAffiliate(params: {
  stripe: Stripe;
  refund: Stripe.Refund;
}): Promise<void> {
  const { stripe, refund } = params;

  const piId =
    typeof refund.payment_intent === "string"
      ? refund.payment_intent
      : (refund.payment_intent as any)?.id;

  const chId =
    typeof refund.charge === "string"
      ? refund.charge
      : (refund.charge as any)?.id;

  // Prefer PI join (most reliable), fallback to charge join
  const invoiceId = piId
    ? await findInvoiceIdForPaymentIntent(stripe, piId)
    : "";
  if (invoiceId) {
    await reverseByLookupId({ lookupId: `inv_${invoiceId}`, reason: "refund" });
    return;
  }

  if (piId)
    await reverseByLookupId({ lookupId: `pi_${piId}`, reason: "refund" });
  if (chId)
    await reverseByLookupId({ lookupId: `ch_${chId}`, reason: "refund" });
}

// ------------------------
// Webhook handler
// ------------------------
export async function POST(req: NextRequest) {
  const sig = req.headers.get("stripe-signature");
  if (!sig) {
    await captureCriticalEvent({
      source: "vercel",
      severity: "error",
      statusCode: 400,
      route: req.nextUrl?.pathname,
      method: "POST",
      action: "stripe.webhook.signature",
      message: "Missing stripe-signature",
      service: "stripe-webhook",
      url: req.url,
    });
    return NextResponse.json(
      { error: "Missing stripe-signature" },
      { status: 400 },
    );
  }

  const body = await req.text();

  // Verify against live then test
  let event: Stripe.Event | null = null;
  let usedSecret: string | null = null;

  if (WH_LIVE) {
    try {
      event = stripeForMode(true).webhooks.constructEvent(body, sig, WH_LIVE);
      usedSecret = WH_LIVE;
    } catch {}
  }

  if (!event && WH_TEST) {
    try {
      event = stripeForMode(false).webhooks.constructEvent(body, sig, WH_TEST);
      usedSecret = WH_TEST;
    } catch {}
  }

  if (!event || !usedSecret) {
    await captureCriticalEvent({
      source: "vercel",
      severity: "error",
      statusCode: 400,
      route: req.nextUrl?.pathname,
      method: "POST",
      action: "stripe.webhook.signature",
      message: "Invalid signature",
      service: "stripe-webhook",
      url: req.url,
    });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  const stripe = stripeForMode(!!event.livemode);

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;

        const customerId =
          typeof session.customer === "string"
            ? session.customer
            : session.customer?.id;
        const firebaseUid = (session.metadata?.firebaseUid as string | undefined) ||
          (customerId ? await resolveUidForCustomerId(customerId) || undefined : undefined);

        if (firebaseUid && customerId) {
          await linkCustomerToUid(customerId, firebaseUid);
        }

        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id;
        if (firebaseUid && cleanStr(session.metadata?.plan, 32) === "pro") {
          if (!subscriptionId) throw new Error("Completed Pro Checkout session has no subscription ID");
          const abuseCheck = await checkStripeCheckoutAbuse({
            uid: firebaseUid,
            subscriptionId,
            stripe,
            eventId: event.id,
            sessionId: session.id,
            signupEmail: session.customer_details?.email || session.customer_email,
          });
          if (abuseCheck.outcome === "blocked") break;
        }

        if (firebaseUid && session.metadata?.trialWelcomeEmail === "1") {
          await markFreeTrialUsed({ uid: firebaseUid, subscriptionId });
        }

        await applyAiCreditTopupFromCheckoutSession(session);

        if (firebaseUid && session.mode === "subscription" && session.payment_status === "unpaid") {
          const authUser = await admin.auth().getUser(firebaseUid).catch(() => null);
          const email = authUser?.email?.trim() || session.customer_details?.email || session.customer_email || "";
          if (email) {
            await sendPaymentRecoveryEmail({
              uid: firebaseUid,
              email,
              name: authUser?.displayName || null,
              stripe,
              customerId: customerId || null,
              subscriptionId: subscriptionId || null,
              dedupeKey: `checkout:${session.id}`,
              eventId: event.id,
            }).catch((err) => console.error("[stripe-webhook] payment recovery email failed", err));
          }
        }

        const checkoutFlow = cleanStr(
          (session.metadata as any)?.checkoutFlow,
          64,
        );
        const trialWelcomeEmail = cleanStr(
          (session.metadata as any)?.trialWelcomeEmail,
          16,
        );
        const shouldSendTrialWelcome =
          !!firebaseUid &&
          (checkoutFlow === "app_deploy_trial" || trialWelcomeEmail === "1");

        if (shouldSendTrialWelcome && firebaseUid) {
          try {
            const authUser = await admin.auth().getUser(firebaseUid);
            const email = authUser.email?.trim() || "";
            if (email) {
              await sendTrialWelcomeEmail({
                uid: firebaseUid,
                sessionId: session.id,
                email,
                name: authUser.displayName || null,
              });
            }
          } catch (err) {
            console.error("[stripe-webhook] trial welcome email failed", err);
          }
        }
        if (firebaseUid) {
          await recordAccountEvent({
            uid: firebaseUid,
            event: "checkout_completed",
            source: "stripe_webhook",
            plan: cleanStr(session.metadata?.plan, 32),
            stripeCustomerId: customerId || null,
            stripeSubscriptionId: subscriptionId || null,
            stripeCheckoutSessionId: session.id,
            stripeEventId: event.id,
            amountMinor: typeof session.amount_total === "number" ? session.amount_total : null,
            currency: session.currency || null,
            country: cleanStr(session.metadata?.analyticsCountry, 2),
            dedupeKey: `checkout-completed:${session.id}`,
          });
          await sendCheckoutActivitySlackAlert("succeeded", session, firebaseUid).catch((error) => {
            console.warn("[stripe-webhook] checkout success Slack alert failed", { uid: firebaseUid, sessionId: session.id, error });
          });
        }
        break;
      }

      case "checkout.session.async_payment_failed":
      case "checkout.session.expired": {
        const session = event.data.object as Stripe.Checkout.Session;
        const firebaseUid = session.metadata?.firebaseUid as string | undefined;
        const plan = cleanStr((session.metadata as any)?.plan, 64);

        if (event.type === "checkout.session.expired" && firebaseUid && plan === "pro") {
          await sendCheckoutActivitySlackAlert("abandoned", session, firebaseUid).catch((error) => {
            console.warn("[stripe-webhook] checkout abandonment Slack alert failed", { uid: firebaseUid, sessionId: session.id, error });
          });
        }

        if (firebaseUid && (plan === "pro" || plan === "agency" || plan === "basic")) {
          try {
            if (event.type === "checkout.session.async_payment_failed") {
              await db.collection("kloner_users").doc(firebaseUid).set({ offers: {
                recoveryCheckoutFailedSessionId: session.id,
                recoveryCheckoutFailedAt: Date.now(),
              } }, { merge: true });
            }
            const authUser = await admin.auth().getUser(firebaseUid);
            const email = authUser.email?.trim() || "";
            if (email) {
              const userSnap = await db.collection("kloner_users").doc(firebaseUid).get();
              const scanned = await hasUserScannedSite(db, firebaseUid, userSnap.exists ? userSnap.data() as any : {});
              if (scanned) {
                await sendPaymentRecoveryEmail({
                  uid: firebaseUid,
                  email,
                  name: authUser.displayName || null,
                  stripe,
                  customerId: typeof session.customer === "string" ? session.customer : null,
                  subscriptionId: typeof session.subscription === "string" ? session.subscription : session.subscription?.id || null,
                  dedupeKey: `checkout:${session.id}`,
                  eventId: event.id,
                });
              } else if (plan === "pro") await sendRecoveryOfferEmail({
                uid: firebaseUid,
                sessionId: session.id,
                email,
                name: authUser.displayName || null,
                stripe,
                eventId: event.id,
                failedSessionId: event.type === "checkout.session.async_payment_failed" ? session.id : undefined,
                customerId:
                  typeof session.customer === "string"
                    ? session.customer
                    : null,
              });
            } else {
              console.info("[stripe-webhook] recovery email skipped", {
                eventId: event.id,
                sessionId: session.id,
                uid: firebaseUid,
                reason: "missing_auth_email",
              });
            }
          } catch (err) {
            console.error("[stripe-webhook] recovery email failed", err);
            return NextResponse.json({ error: "Recovery email failed" }, { status: 500 });
          }
        } else {
          console.info("[stripe-webhook] recovery email event did not qualify", {
            eventId: event.id,
            sessionId: session.id,
            hasFirebaseUid: Boolean(firebaseUid),
            plan,
          });
        }
        break;
      }

      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object as Stripe.Checkout.Session;
        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id;
        const uid = (session.metadata?.firebaseUid as string | undefined) || "";
        if (uid && subscriptionId && cleanStr(session.metadata?.plan, 32) === "pro") {
          const abuseCheck = await checkStripeCheckoutAbuse({
            uid,
            subscriptionId,
            stripe,
            eventId: event.id,
            sessionId: session.id,
            signupEmail: session.customer_details?.email || session.customer_email,
          });
          if (abuseCheck.outcome === "blocked") break;
        }
        await applyAiCreditTopupFromCheckoutSession(session);
        break;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "customer.subscription.trial_will_end":
      case "customer.subscription.pending_update_applied":
      case "customer.subscription.pending_update_expired": {
        const sub = event.data.object as Stripe.Subscription;

        const customerId =
          typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
        if (!customerId) break;

        const uid = await resolveUidForCustomerId(customerId) || cleanStr(sub.metadata?.firebaseUid, 128) || null;
        if (!uid) {
          await reportMissingStripeUid({ customerId, eventType: event.type, eventId: event.id });
          break;
        }

        const firstItem = sub.items?.data?.[0];
        const priceId =
          typeof firstItem?.price?.id === "string" ? firstItem.price.id : null;

        const tier = mapPriceToTier(priceId);
        const status = sub.status;

        const userRef = db.collection("kloner_users").doc(uid);
        const userSnapshot = await userRef.get();
        const userData = userSnapshot.exists ? userSnapshot.data() as Record<string, any> : {};
        const checkSnapshot = await db.collection("abuseBlocklistChecks").doc(sub.id).get();
        const recentSubscription = typeof (sub as any).created === "number" &&
          Date.now() - Number((sub as any).created) * 1000 < 24 * 60 * 60 * 1000;
        const shouldCheckAbuse = userData.abuseBlocklistBlocked === true ||
          checkSnapshot.exists ||
          (tier === "pro" && cleanStr(sub.metadata?.abuseBlocklistCheck, 8) === "1") ||
          (tier === "pro" && event.type === "customer.subscription.created" && recentSubscription);

        if (shouldCheckAbuse) {
          const abuseCheck = await checkStripeCheckoutAbuse({
            uid,
            subscriptionId: sub.id,
            stripe,
            eventId: event.id,
          });
          if (abuseCheck.outcome === "blocked") break;
        }

        if (typeof (sub as any).trial_start === "number" || status === "trialing") {
          await markFreeTrialUsed({ uid, subscriptionId: sub.id });
        }
        const hasEverPaid = status === "past_due" || status === "unpaid"
          ? await hasCustomerEverPaid(customerId)
          : null;
        const effectiveTier = effectiveTierFromStripeSubscription({
          mappedTier: tier,
          status,
          hasEverPaid,
          currentPeriodStart: (sub as any).current_period_start ?? (sub as any).items?.data?.[0]?.current_period_start ?? null,
          currentPeriodEnd: (sub as any).current_period_end ?? (sub as any).items?.data?.[0]?.current_period_end ?? null,
          trialEnd: (sub as any).trial_end ?? null,
          cancelAtPeriodEnd: (sub as any).cancel_at_period_end ?? null,
          created:
            typeof (sub as any).created === "number"
              ? (sub as any).created
              : null,
        });

        await setUserTierFromStripe(uid, effectiveTier, {
          customerId,
          subscriptionId: sub.id,
          priceId,
          status,
          currentPeriodEnd: (sub as any).current_period_end ?? (sub as any).items?.data?.[0]?.current_period_end ?? undefined,
          trialEnd: (sub as any).trial_end ?? undefined,
          cancelAtPeriodEnd: (sub as any).cancel_at_period_end ?? undefined,
        });

        // Essential account records, independent of analytics consent.
        if (event.type === "customer.subscription.created" && status === "trialing") {
          await recordAccountEvent({
            uid, event: "trial_started", source: "stripe_webhook", plan: tier,
            stripeCustomerId: customerId, stripeSubscriptionId: sub.id,
            stripeEventId: event.id,
            country: cleanStr(sub.metadata?.analyticsCountry, 2),
            dedupeKey: `trial:${sub.id}`,
          });
        }
        if (event.type === "customer.subscription.updated" && (sub as any).cancel_at_period_end === true) {
          await recordAccountEvent({
            uid, event: "subscription_cancel_scheduled", source: "stripe_webhook", plan: tier,
            stripeCustomerId: customerId, stripeSubscriptionId: sub.id,
            stripeEventId: event.id, dedupeKey: `cancel-scheduled:${event.id}`,
          });
        }
        if (event.type === "customer.subscription.deleted") {
          await recordAccountEvent({
            uid, event: "subscription_cancelled", source: "stripe_webhook", plan: tier,
            stripeCustomerId: customerId, stripeSubscriptionId: sub.id,
            stripeEventId: event.id, dedupeKey: `cancelled:${sub.id}`,
          });
        }

        // Funnel events obey stored consent: unknown/rejected = no tracking.
        const funnelConsent = hasStoredAnalyticsConsent(userData);
        const funnelCountry =
          cleanStr(sub.metadata?.analyticsCountry, 2) ||
          cleanStr(userData.analyticsCountry, 2) ||
          null;
        const funnelSurface = cleanStr(sub.metadata?.analyticsSurface, 32) || "webhook";
        const funnelTrigger = cleanStr(sub.metadata?.analyticsTrigger, 64) || "unknown";

        if (event.type === "customer.subscription.created" && status === "trialing") {
          trackFunnelEventServer("trial_started", uid, {
            analytics_consent: funnelConsent,
            surface: funnelSurface,
            trigger: funnelTrigger,
            country: funnelCountry,
            plan: tier,
            tier,
            dedupe_key: `trial_started:${sub.id}`,
            route: "/api/stripe/webhook",
          });
          await sendTrialStartedSlackAlert(uid, sub.id);
        }

        if (event.type === "customer.subscription.deleted") {
          trackFunnelEventServer("subscription_cancelled", uid, {
            analytics_consent: funnelConsent,
            surface: funnelSurface,
            trigger: funnelTrigger,
            country: funnelCountry,
            plan: tier,
            tier,
            dedupe_key: `subscription_cancelled:${sub.id}`,
            route: "/api/stripe/webhook",
          });
        }

        break;
      }

      // PRIMARY: capture pi + ch reliably, then create affiliate entry via invoice lookup
      case "charge.succeeded": {
        const charge = event.data.object as Stripe.Charge;
        await handleChargeSucceededForAffiliate({ stripe, charge });
        break;
      }

      // Safety net: keep invoice.paid so you still create entries even if you miss charge.succeeded
      case "invoice.paid":
      case "invoice.payment_succeeded": {
        const inv = event.data.object as Stripe.Invoice;

        // These often exist on the invoice; if not, retrieve the invoice to fill them.
        let piId =
          typeof (inv as any).payment_intent === "string"
            ? (inv as any).payment_intent
            : typeof (inv as any).payment_intent?.id === "string"
              ? (inv as any).payment_intent.id
              : "";

        let chId =
          typeof (inv as any).charge === "string"
            ? (inv as any).charge
            : typeof (inv as any).charge?.id === "string"
              ? (inv as any).charge.id
              : "";

        let invFull: Stripe.Invoice | null = null;

        if (!piId || !chId) {
          try {
            invFull = await stripe.invoices.retrieve(inv.id, {
              expand: ["payment_intent", "charge"],
            });

            piId =
              typeof (invFull as any).payment_intent === "string"
                ? (invFull as any).payment_intent
                : typeof (invFull as any).payment_intent?.id === "string"
                  ? (invFull as any).payment_intent.id
                  : piId;

            chId =
              typeof (invFull as any).charge === "string"
                ? (invFull as any).charge
                : typeof (invFull as any).charge?.id === "string"
                  ? (invFull as any).charge.id
                  : chId;
          } catch (e) {
            console.error(
              "[stripe] invoice.retrieve for ids failed",
              { invoiceId: inv.id },
              e,
            );
          }
        }

        await writeAffiliateLedgerForInvoicePaid({
          stripe,
          invoice: invFull || inv,
          overrides: {
            chargeId: chId || null,
            paymentIntentId: piId || null,
          },
        });

        // subscription_paid, once per invoice (invoice.paid and
        // invoice.payment_succeeded both fire; dedupe_key collapses them).
        // Amount > 0 only, so $0 trial invoices never count as paid.
        if ((inv.amount_paid ?? 0) > 0) {
          const paidCustomerId =
            typeof inv.customer === "string" ? inv.customer : inv.customer?.id;
          const paidUid = paidCustomerId
            ? await resolveUidForCustomerId(paidCustomerId)
            : null;
          if (paidUid) {
            const paidUserSnap = await db.collection("kloner_users").doc(paidUid).get();
            const paidUserData = paidUserSnap.exists
              ? (paidUserSnap.data() as Record<string, any>)
              : {};
            const paidMeta =
              ((inv as any).subscription_details?.metadata as Record<string, string> | undefined) ||
              {};
            const paidPriceId =
              (inv.lines?.data?.[0] as any)?.price?.id ||
              (inv.lines?.data?.[0] as any)?.pricing?.price_details?.price ||
              null;
            const paidTier = mapPriceToTier(
              typeof paidPriceId === "string" ? paidPriceId : null,
            );
            // A paid invoice must upgrade the mirror on its own. Tier was
            // previously synced only by customer.subscription.updated, so
            // one missed or failed delivery left a paying customer showing
            // Free/past_due (2026-12-30). Sync from the live subscription
            // here too; both events firing is idempotent.
            const paidSubscriptionId = getInvoiceSubscriptionId(invFull || inv);
            if (paidSubscriptionId) {
              const paidSub = await stripe.subscriptions.retrieve(paidSubscriptionId);
              const paidSubPriceId =
                typeof paidSub.items?.data?.[0]?.price?.id === "string"
                  ? paidSub.items.data[0].price.id
                  : paidPriceId;
              const paidMappedTier = mapPriceToTier(
                typeof paidSubPriceId === "string" ? paidSubPriceId : null,
              );
              const paidEffectiveTier = effectiveTierFromStripeSubscription({
                mappedTier: paidMappedTier,
                status: paidSub.status,
                hasEverPaid: typeof (invFull || inv)?.amount_paid === "number" && (invFull || inv).amount_paid > 0,
                currentPeriodStart:
                  (paidSub as any).current_period_start ??
                  paidSub.items?.data?.[0]?.current_period_start ??
                  null,
                currentPeriodEnd:
                  (paidSub as any).current_period_end ??
                  paidSub.items?.data?.[0]?.current_period_end ??
                  null,
                trialEnd: (paidSub as any).trial_end ?? null,
                cancelAtPeriodEnd: (paidSub as any).cancel_at_period_end ?? null,
                created:
                  typeof (paidSub as any).created === "number"
                    ? (paidSub as any).created
                    : null,
              });
              await setUserTierFromStripe(paidUid, paidEffectiveTier, {
                customerId: paidCustomerId,
                subscriptionId: paidSub.id,
                priceId: typeof paidSubPriceId === "string" ? paidSubPriceId : null,
                status: paidSub.status,
                currentPeriodEnd:
                  (paidSub as any).current_period_end ??
                  paidSub.items?.data?.[0]?.current_period_end ??
                  undefined,
                trialEnd: (paidSub as any).trial_end ?? undefined,
                cancelAtPeriodEnd: (paidSub as any).cancel_at_period_end ?? undefined,
              });
            }
            await recordAccountEvent({
              uid: paidUid,
              event: "invoice_paid",
              source: "stripe_webhook",
              plan: paidTier,
              stripeCustomerId: paidCustomerId || null,
              stripeSubscriptionId: paidSubscriptionId || null,
              stripeInvoiceId: inv.id,
              stripePaymentIntentId: piId || null,
              stripeChargeId: chId || null,
              stripeEventId: event.id,
              amountMinor: inv.amount_paid,
              currency: inv.currency,
              country: cleanStr(paidMeta.analyticsCountry, 2) || cleanStr(paidUserData.analyticsCountry, 2),
              dedupeKey: `invoice-paid:${inv.id}`,
            });
            trackFunnelEventServer("subscription_paid", paidUid, {
              analytics_consent: hasStoredAnalyticsConsent(paidUserData),
              surface: cleanStr(paidMeta.analyticsSurface, 32) || "webhook",
              trigger: cleanStr(paidMeta.analyticsTrigger, 64) || "renewal",
              country:
                cleanStr(paidMeta.analyticsCountry, 2) ||
                cleanStr(paidUserData.analyticsCountry, 2) ||
                null,
              plan: paidTier,
              tier: paidTier,
              amount_paid: inv.amount_paid,
              currency: inv.currency,
              dedupe_key: `subscription_paid:${inv.id}`,
              route: "/api/stripe/webhook",
            });
          }
        }

        break;
      }

      case "invoice.voided": {
        const inv = event.data.object as Stripe.Invoice;
        await reverseByLookupId({
          lookupId: `inv_${inv.id}`,
          reason: "voided",
        });
        break;
      }

      case "invoice.payment_failed":
      case "invoice.payment_action_required": {
        const inv = event.data.object as Stripe.Invoice;
        const failedCustomerId = typeof inv.customer === "string" ? inv.customer : inv.customer?.id;
        const failedUid = failedCustomerId ? await resolveUidForCustomerId(failedCustomerId) : null;
        if (failedUid) {
          let paymentIntent: any = null;
          let fullInvoice: any = null;
          try {
            fullInvoice = await stripe.invoices.retrieve(inv.id, { expand: ["payments"] });
            const ref = fullInvoice?.payments?.data?.[0]?.payment?.payment_intent;
            if (ref && typeof ref === "object") paymentIntent = ref;
            else if (typeof ref === "string") paymentIntent = await stripe.paymentIntents.retrieve(ref);
          } catch {
            // Alert below still carries invoice/subscription IDs.
          }
          const priceId = (inv.lines?.data?.[0] as any)?.price?.id || (inv.lines?.data?.[0] as any)?.pricing?.price_details?.price || null;
          await recordPaymentFailure({
            uid: failedUid,
            route: "/api/stripe/webhook",
            action: `stripe.${event.type}`,
            plan: mapPriceToTier(typeof priceId === "string" ? priceId : null),
            trigger: inv.billing_reason || event.type,
            customerId: failedCustomerId || null,
            subscriptionId: getInvoiceSubscriptionId(inv),
            invoiceId: inv.id,
            paymentIntentId: paymentIntent?.id || null,
            stripeEventId: event.id,
            amountMinor: inv.amount_remaining ?? inv.amount_due ?? null,
            currency: inv.currency || null,
            invoiceStatus: inv.status || null,
            paymentIntentStatus: paymentIntent?.status || null,
            nextActionType: paymentIntent?.next_action?.type || null,
            stripeErrorCode: paymentIntent?.last_payment_error?.code || null,
            declineCode: paymentIntent?.last_payment_error?.decline_code || null,
            reason: event.type === "invoice.payment_action_required" ? "authentication_required" : null,
            dedupeKey: `payment-failure:${event.type}:${inv.id}`,
          });
          const amountRemaining = fullInvoice?.amount_remaining ?? inv.amount_remaining ?? inv.amount_due ?? 0;
          const failedSubscriptionId = getInvoiceSubscriptionId(fullInvoice || inv);
          if (amountRemaining > 0 && failedSubscriptionId) {
            const authUser = await admin.auth().getUser(failedUid).catch(() => null);
            const email = authUser?.email?.trim() || "";
            if (email) {
              await sendPaymentRecoveryEmail({
                uid: failedUid,
                email,
                name: authUser?.displayName || null,
                stripe,
                customerId: failedCustomerId || null,
                subscriptionId: failedSubscriptionId,
                linkUrl: typeof fullInvoice?.hosted_invoice_url === "string" ? fullInvoice.hosted_invoice_url : typeof (inv as any).hosted_invoice_url === "string" ? (inv as any).hosted_invoice_url : null,
                dedupeKey: `invoice:${inv.id}`,
                eventId: event.id,
              });
            }
          }
        }
        await reverseByLookupId({ lookupId: `inv_${inv.id}`, reason: "failed" });
        break;
      }

      // PRIMARY: refund object has pi + ch (same join key as charge.succeeded)
      case "refund.created": {
        const refund = event.data.object as Stripe.Refund;
        await handleRefundCreatedForAffiliate({ stripe, refund });
        break;
      }

      // Fallbacks you might still receive
      case "charge.refunded": {
        const obj: any = event.data.object as any;

        // Some Stripe setups send charge.refunded with a Charge, not a Refund
        if (obj?.object === "charge") {
          const charge = obj as Stripe.Charge;
          const chId = typeof charge.id === "string" ? charge.id : "";
          const piId =
            typeof (charge as any).payment_intent === "string"
              ? (charge as any).payment_intent
              : typeof (charge as any).payment_intent?.id === "string"
                ? (charge as any).payment_intent.id
                : "";

          const invoiceId = piId
            ? await findInvoiceIdForPaymentIntent(stripe, piId)
            : "";
          if (invoiceId) {
            await reverseByLookupId({
              lookupId: `inv_${invoiceId}`,
              reason: "refund",
            });
          } else {
            if (piId)
              await reverseByLookupId({
                lookupId: `pi_${piId}`,
                reason: "refund",
              });
            if (chId)
              await reverseByLookupId({
                lookupId: `ch_${chId}`,
                reason: "refund",
              });
          }
        } else if (obj?.object === "refund") {
          await handleRefundCreatedForAffiliate({
            stripe,
            refund: obj as Stripe.Refund,
          });
        }
        break;
      }

      case "charge.dispute.created": {
        const dispute = event.data.object as Stripe.Dispute;

        const chId =
          typeof (dispute as any).charge === "string"
            ? (dispute as any).charge
            : typeof (dispute as any).charge?.id === "string"
              ? (dispute as any).charge.id
              : null;

        if (chId) {
          // Link the dispute to the account while the charge is fresh;
          // the account_events timeline is the evidence bundle source.
          try {
            const disputeCharge = await stripe.charges.retrieve(chId);
            const disputeCustomerId =
              typeof disputeCharge.customer === "string"
                ? disputeCharge.customer
                : disputeCharge.customer?.id;
            const disputeUid = disputeCustomerId
              ? await resolveUidForCustomerId(disputeCustomerId)
              : null;
            if (disputeUid) {
              await recordAccountEvent({
                uid: disputeUid,
                event: "dispute_created",
                source: "stripe_webhook",
                trigger: cleanStr((dispute as any).reason, 64),
                stripeCustomerId: disputeCustomerId || null,
                stripeChargeId: chId,
                stripePaymentIntentId:
                  typeof disputeCharge.payment_intent === "string"
                    ? disputeCharge.payment_intent
                    : disputeCharge.payment_intent?.id || null,
                stripeEventId: event.id,
                amountMinor: typeof dispute.amount === "number" ? dispute.amount : null,
                currency: dispute.currency,
                dedupeKey: `dispute:${dispute.id}`,
              });
            }
          } catch (e) {
            console.error("[stripe] dispute account-event link failed", { chId }, e);
          }
          await reverseByLookupId({
            lookupId: `ch_${chId}`,
            reason: "dispute",
          });
        }
        break;
      }

      default:
        break;
    }

    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error("Stripe webhook handler error", err);
    await captureException({
      source: "vercel",
      error: err,
      route: req.nextUrl?.pathname,
      method: "POST",
      action: "stripe.webhook.handle",
      statusCode: 500,
      service: "stripe-webhook",
      url: req.url,
      extra: {
        eventType: event?.type || null,
        livemode: typeof event?.livemode === "boolean" ? event.livemode : null,
      },
    });
    return NextResponse.json(
      { error: "Webhook handler error" },
      { status: 500 },
    );
  }
}
