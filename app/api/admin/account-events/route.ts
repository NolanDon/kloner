import { NextRequest, NextResponse } from "next/server";
import { getAdminDb, requireAdmin } from "../../_lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Admin-only dispute evidence export. Never exposed in user UI. */
export async function GET(req: NextRequest) {
    const gate = await requireAdmin(req);
    if (!gate.ok) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    const uid = (req.nextUrl.searchParams.get("uid") || "").trim();
    if (!uid) return NextResponse.json({ ok: false, error: "uid required" }, { status: 400 });
    const limit = Math.min(1000, Math.max(1, Number(req.nextUrl.searchParams.get("limit") || 500) || 500));
    const snap = await getAdminDb().collection("account_events")
        .where("uid", "==", uid).orderBy("occurredAtMs", "asc").limit(limit).get();
    const events = snap.docs.map((doc) => ({ id: doc.id, ...doc.data(), occurredAt: undefined }));
    if (req.nextUrl.searchParams.get("format") === "csv") {
        const cols = ["id","uid","event","occurredAtMs","source","plan","trigger","outcome","appId","jobId","requestId","creditKind","creditsConsumed","creditsRemaining","creditsLimit","amountMinor","currency","stripeCustomerId","stripeSubscriptionId","stripeInvoiceId","stripePaymentIntentId","stripeChargeId","ip","country","userAgent","termsVersion","privacyVersion","schemaVersion"];
        const esc = (v: unknown) => `"${String(v ?? "").replaceAll('"', '""')}"`;
        const csv = [cols.join(","), ...events.map((e: any) => cols.map((c) => esc(e[c])).join(","))].join("\n");
        return new NextResponse(csv, { headers: { "content-type": "text/csv", "content-disposition": `attachment; filename="account-events-${uid}.csv"` } });
    }
    return NextResponse.json({ ok: true, uid, count: events.length, events });
}
