import { randomUUID } from "node:crypto";
import { hasLikelyActivePaidAccess, hasSentRecoveryOfferEmail } from "./recoveryOffer";

export type RecoveryEmailPayload = { from: string; to: string; subject: string; text: string; html: string; replyTo?: string };

// Freeze the complete request, including signed URLs, so all triggers can safely
// replay it with the same provider key after a timeout or Firestore write failure.
export async function deliverRecoveryOfferEmail(args: {
    db: FirebaseFirestore.Firestore;
    userRef: FirebaseFirestore.DocumentReference;
    variant: "checkout" | "winback" | "payment";
    dedupeKey?: string;
    cooldownMs?: number;
    nowMs?: number;
    payload?: RecoveryEmailPayload;
    send: (payload?: RecoveryEmailPayload, options?: { idempotencyKey: string }) => Promise<unknown>;
}): Promise<boolean> {
    const token = randomUUID();
    const nowMs = args.nowMs ?? Date.now();
    const paymentCooldownMs = args.cooldownMs ?? 72 * 60 * 60 * 1000;
    const claim = await args.db.runTransaction(async (tx) => {
        const snap = await tx.get(args.userRef);
        const data = snap.data() || {};
        const offers = data.offers || {};
        if (data.notificationPrefs?.journeyEmails === false) return null;
        if (args.variant === "payment") {
            const status = String(data.stripeStatus || data.subscriptionStatus || data.billingStatus || "").trim().toLowerCase();
            const tier = String(data.tier || data.userTier || "").trim().toLowerCase();
            if (status === "active") return null;
            if ((tier === "pro" || tier === "agency") && !["trialing", "past_due", "unpaid", "incomplete"].includes(status)) return null;
            const lastSentAt = Number(offers.paymentRecoveryEmailSentAt || 0);
            if (lastSentAt > 0 && nowMs - lastSentAt < paymentCooldownMs) return null;
            if (args.dedupeKey && offers.paymentRecoveryEmailDedupeKey === args.dedupeKey && lastSentAt > 0 && nowMs - lastSentAt < paymentCooldownMs) return null;
        } else if (hasSentRecoveryOfferEmail(data) || hasLikelyActivePaidAccess(data)) return null;
        if (Number(offers.recoveryEmailLeaseUntil || 0) > nowMs) return null;
        // Provider keys expire after 24h. An unconfirmed request older than the
        // safety window needs reconciliation rather than risking a second email.
        const expiredRequest = offers.recoveryEmailStatus !== "sent" && offers.recoveryEmailRequestStartedAt && nowMs - offers.recoveryEmailRequestStartedAt >= 23 * 60 * 60 * 1000;
        if (expiredRequest && !offers.recoveryEmailConfirmedRejected) {
            tx.set(args.userRef, { offers: { recoveryEmailStatus: "needs_review", recoveryEmailLeaseUntil: 0 } }, { merge: true });
            return null;
        }
        const previousConfirmed = offers.recoveryEmailStatus === "sent";
        const payload = previousConfirmed ? args.payload : offers.recoveryEmailPayload || args.payload;
        const key = (!previousConfirmed && !expiredRequest && offers.recoveryEmailIdempotencyKey) || `recovery-offer/${randomUUID()}`;
        const variant = previousConfirmed ? args.variant : offers.recoveryEmailVariant || args.variant;
        tx.set(args.userRef, { offers: {
            recoveryEmailLeaseToken: token,
            recoveryEmailLeaseUntil: nowMs + 5 * 60 * 1000,
            recoveryEmailStatus: "sending",
            recoveryEmailLastAttemptAt: nowMs,
            recoveryEmailRequestStartedAt: (!previousConfirmed && !expiredRequest && offers.recoveryEmailRequestStartedAt) || nowMs,
            recoveryEmailConfirmedRejected: false,
            recoveryEmailIdempotencyKey: key,
            recoveryEmailVariant: variant,
            ...(payload ? { recoveryEmailSubject: payload.subject, recoveryEmailTemplateVersion: "2026-10-10" } : {}),
            ...(payload ? { recoveryEmailPayload: payload } : {}),
            ...(variant === "payment" && args.dedupeKey ? { paymentRecoveryEmailPendingDedupeKey: args.dedupeKey } : {}),
        } }, { merge: true });
        return { payload, key, variant, mayHaveBeenAccepted: Boolean(!previousConfirmed && offers.recoveryEmailRequestStartedAt && !offers.recoveryEmailConfirmedRejected) && !expiredRequest };
    });
    if (!claim) return false;

    let confirmedRejected = false;
    try {
        const result = await args.send(claim.payload, { idempotencyKey: claim.key }) as { data?: { id?: string }; error?: { name?: string; message?: string } } | undefined;
        if (result?.error) {
            // These explicit API rejections prove no message was accepted. Network
            // failures and idempotency conflicts remain uncertain and need review.
            confirmedRejected = ["rate_limit_exceeded", "daily_quota_exceeded", "monthly_quota_exceeded", "validation_error", "invalid_api_key", "restricted_api_key"].includes(result.error.name || "");
            throw new Error(result.error.message || "Recovery email send failed");
        }
        if (!result?.data?.id) throw new Error("Resend did not return an email ID");
        const prefix = claim.variant === "checkout" ? "exitOffer40" : claim.variant === "payment" ? "payment" : "winback40";
        return await args.db.runTransaction(async tx => {
            const snap = await tx.get(args.userRef);
            if (snap.data()?.offers?.recoveryEmailLeaseToken !== token) return false;
            tx.set(args.userRef, { offers: {
                [`${prefix}RecoveryEmailSentAt`]: nowMs,
                [`${prefix}RecoveryEmailId`]: result.data!.id,
                ...(claim.variant === "payment" ? { paymentRecoveryEmailDedupeKey: snap.data()?.offers?.paymentRecoveryEmailPendingDedupeKey || args.dedupeKey || null } : {}),
                recoveryEmailStatus: "sent",
                recoveryEmailError: null,
                recoveryEmailLeaseUntil: 0,
                recoveryEmailPayload: null,
            } }, { merge: true });
            return true;
        });
    } catch (err) {
        await args.db.runTransaction(async (tx) => {
            const snap = await tx.get(args.userRef);
            if (snap.data()?.offers?.recoveryEmailLeaseToken !== token) return;
            tx.set(args.userRef, { offers: {
                recoveryEmailStatus: "error",
                recoveryEmailConfirmedRejected: confirmedRejected && !claim.mayHaveBeenAccepted,
                recoveryEmailError: err instanceof Error ? err.message : String(err),
                recoveryEmailLeaseUntil: 0,
            } }, { merge: true });
        });
        throw err;
    }
}
