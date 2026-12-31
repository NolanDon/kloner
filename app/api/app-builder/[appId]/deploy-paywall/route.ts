import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { assertAppBuilderScope } from "../../../_lib/appBuilderScope";
import { refreshTierFromStripeForUid } from "../../../_lib/billing";
import { canDeployProject } from "@/src/lib/billingAccess";
import { accountEventRequestContext, recordAccountEvent } from "../../../_lib/accountEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Authoritative deploy entitlement check for the editor deploy click.
 *
 * The editor's deployLocked prop comes from a cached /api/billing/tier
 * response, which can lag the stored doc (5-minute client cache,
 * 15-minute Stripe mirror, override shapes the tier route did not
 * recognise). A comped Pro test account stayed paywalled on deploy
 * after reload while code download, which refreshes from Stripe and
 * then checks canDownloadProject on the re-read doc, passed. This
 * route now runs that exact same sequence for deploy: refresh, re-read,
 * canDeployProject. 200 means deploy may proceed; 402 means show the
 * paywall. Raw stripeStatus alone never decides: trialing with an
 * unexpired paid override passes, trialing alone stays locked.
 */
export async function POST(req: NextRequest, { params }: any) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req: authedReq }) => {
        const { appId } = await params;
        assertAppBuilderScope(authedReq, uid, appId);

        try {
            await refreshTierFromStripeForUid(uid);
        } catch (error) {
            // Best-effort like the tier route: a Stripe outage must not
            // hard-fail the click; the stored doc check below still runs.
            console.error("[deploy-paywall] Stripe refresh failed", error);
        }

        const db = getAdminDb();
        const userSnap = await db.doc(`kloner_users/${uid}`).get();
        const userData = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : {};
        const billingState = String(userData.stripeStatus || "free").trim().toLowerCase();

        if (!canDeployProject(userData)) {
            // The editor may call this check twice per click; one fact per hour.
            await recordAccountEvent({
                uid, event: "paywall_blocked", source: "/api/app-builder/[appId]/deploy-paywall",
                plan: typeof userData.tier === "string" ? userData.tier : null,
                trigger: "deploy", appId, ...accountEventRequestContext(authedReq),
                dedupeKey: `deploy-paywall:${appId}:${new Date().toISOString().slice(0, 13)}`,
            });
            const response = NextResponse.json(
                {
                    code: "PAID_SUBSCRIPTION_REQUIRED",
                    billingState,
                    canDeployProject: false,
                    error: "A paid subscription is required to deploy.",
                },
                { status: 402 },
            );
            response.headers.set("x-observability-skip-status-alert", "1");
            return response;
        }

        return NextResponse.json({ ok: true, canDeployProject: true, billingState }, { status: 200 });
    }, { csrf: true, methods: ["POST"] });
}
