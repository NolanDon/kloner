import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../_lib/route-guard";
import { getRequestCountry } from "../_lib/earlyGenerationGate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sync the visitor's cookie choice onto the user doc so server-side funnel
 * events with no request cookie (Stripe webhook trial/paid/cancel) can obey
 * it. Only "accepted" enables tracking; anything else disables it and
 * clears the stored analytics country.
 */
export async function POST(request: NextRequest) {
    return requireSessionAndMaybeCsrf(request, async ({ uid }) => {
        const body = await request.json().catch(() => ({}));
        const status = body?.status === "accepted" ? "accepted" : "necessary";
        const country = status === "accepted" ? getRequestCountry(request) : null;

        const db = getAdminDb();
        await db.collection("kloner_users").doc(uid).set(
            {
                analyticsConsent: status,
                analyticsConsentUpdatedAt: FieldValue.serverTimestamp(),
                analyticsCountry: country,
            },
            { merge: true },
        );

        return NextResponse.json({ ok: true, status });
    }, { csrf: true, methods: ["POST"] });
}
