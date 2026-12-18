import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { getAdminDb, requireAdmin } from "../../_lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getStripe() {
    const key = process.env.STRIPE_SECRET_KEY_PROD;
    if (!key) throw new Error("Stripe not configured");
    return new Stripe(key, { apiVersion: "2025-10-29.clover" });
}

export async function POST(req: NextRequest) {
    try {
        const gate = await requireAdmin(req);
        if (!gate.ok) {
            return NextResponse.json({ ok: false, error: "Admin access required." }, { status: 403 });
        }
        const body = await req.json().catch(() => null);
        const invoiceId = typeof body?.invoiceId === "string" ? body.invoiceId.trim() : "";
        if (!invoiceId || invoiceId.length > 200 || invoiceId.includes("/")) {
            return NextResponse.json({ ok: false, error: "Missing invoiceId" }, { status: 400 });
        }
        const db = getAdminDb();
        const snap = await db.collection("affiliate_invoice_pi_map").doc(invoiceId).get();
        if (!snap.exists) {
            return NextResponse.json({ ok: false, error: "No PI map" }, { status: 400 });
        }
        const { piId, chargeId } = snap.data() as any;
        if (!piId && !chargeId) {
            return NextResponse.json({ ok: false, error: "No PI map" }, { status: 400 });
        }
        const stripe = getStripe();
        let refundable: number | null = null;
        if (chargeId) {
            const charge = await stripe.charges.retrieve(String(chargeId));
            refundable = charge.amount - charge.amount_refunded;
        } else {
            const pi = await stripe.paymentIntents.retrieve(String(piId), { expand: ["latest_charge"] });
            const charge = pi.latest_charge as Stripe.Charge | null;
            if (charge && typeof charge === "object") refundable = charge.amount - charge.amount_refunded;
        }
        if (refundable !== null && refundable <= 0) {
            return NextResponse.json({ ok: false, error: "Already refunded" }, { status: 409 });
        }
        const params: Stripe.RefundCreateParams = piId ? { payment_intent: String(piId) } : { charge: String(chargeId) };
        if (refundable !== null) params.amount = refundable;
        const refund = await stripe.refunds.create(params, { idempotencyKey: `admin-refund-${invoiceId}` });
        await db.collection("admin_audit_logs").add({
            action: "stripe_refund", invoiceId, refundId: refund.id,
            amount: refund.amount, currency: refund.currency, adminUid: gate.uid, createdAt: new Date(),
        }).catch(() => null);
        return NextResponse.json({ ok: true, refund: { id: refund.id, amount: refund.amount, currency: refund.currency, status: refund.status } });
    } catch (err) {
        console.error("[admin/refund] error", err);
        return NextResponse.json({ ok: false, error: "Refund failed" }, { status: 500 });
    }
}
