import { NextRequest, NextResponse } from "next/server";
import { getAdminAuth, getAdminDb } from "@/app/api/_lib/auth";
import { captureAuditEvent } from "@/lib/observability";
import { requireSessionAndMaybeCsrf } from "@/app/api/_lib/route-guard";
import { assertAppBuilderScope } from "@/app/api/_lib/appBuilderScope";
import { refreshTierFromStripeForUid } from "@/app/api/_lib/billing";
import { buildProjectDownload, canDownloadProject, isExportableProjectPath } from "@/app/api/_lib/projectDownload";
import { accountEventRequestContext, recordAccountEvent } from "@/app/api/_lib/accountEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function reportDownloadSuccess(params: {
    uid: string;
    appId: string;
    appName: string;
    zipBytes: number;
    zipFileName: string;
}) {
    void (async () => {
        let email = "";
        try {
            const authUser = await getAdminAuth().getUser(params.uid);
            email = typeof authUser?.email === "string" ? authUser.email.trim() : "";
        } catch {
            // Fall back to the uid alone; the Slack message must never block the download.
        }
        const who = email || params.uid;
        const size =
            params.zipBytes >= 1024 * 1024
                ? `${(params.zipBytes / (1024 * 1024)).toFixed(1)} MB`
                : `${Math.max(1, Math.round(params.zipBytes / 1024))} KB`;
        await captureAuditEvent({
            source: "internal",
            severity: "info",
            alwaysNotifySlack: true,
            statusCode: 200,
            route: "/api/app-builder/[appId]/download",
            method: "POST",
            action: "app_builder_download_succeeded",
            userId: params.uid,
            message: `⬇️ Downloaded code for "${params.appName}" (${params.appId}) by ${who} (${size} ZIP)`,
            extra: {
                appId: params.appId,
                appName: params.appName,
                zipBytes: params.zipBytes,
                zipFileName: params.zipFileName,
            },
        });
    })().catch((err) => {
        console.warn("[project-download] failed to report download success to Slack", err);
    });
}

export async function POST(req: NextRequest, { params }: any) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req: authedReq }) => {
        const { appId } = await params;
        assertAppBuilderScope(authedReq, uid, appId);
        const db = getAdminDb();
        // Refresh from Stripe so a cached paid tier or trial claim cannot grant exports.
        try {
            await refreshTierFromStripeForUid(uid);
        } catch (error: any) {
            const message = String(error?.message || "");
            if (/similar object exists in test mode/i.test(message)) {
                console.error("[project-download] Stripe customer mode mismatch", { uid, appId });
                return NextResponse.json({
                    code: "BILLING_CUSTOMER_MODE_MISMATCH",
                    error: "Your billing record cannot be verified because it belongs to Stripe test mode. Contact support to correct the billing record before downloading code.",
                }, { status: 409 });
            }
            throw error;
        }
        const userRef = db.collection("kloner_users").doc(uid);
        const user = (await userRef.get()).data() || {};
        if (!canDownloadProject(user)) {
            await recordAccountEvent({
                uid, event: "paywall_blocked", source: "/api/app-builder/[appId]/download",
                plan: typeof user.tier === "string" ? user.tier : null,
                trigger: "download", appId, ...accountEventRequestContext(authedReq),
            });
            const response = NextResponse.json({
                code: "PAID_SUBSCRIPTION_REQUIRED", billingState: user.stripeStatus || "free", error: "Upgrade to a paid subscription to download your code.",
            }, { status: 402 });
            response.headers.set("x-observability-skip-status-alert", "1");
            return response;
        }
        const snap = await userRef.collection("kloner_apps").doc(appId).get();
        if (!snap.exists) return NextResponse.json({ error: "App not found" }, { status: 404 });
        const body = await authedReq.json();
        const currentFile = body.currentFile;
        if (currentFile && (typeof currentFile.path !== "string" || !isExportableProjectPath(currentFile.path)
            || typeof currentFile.content !== "string")) {
            return NextResponse.json({ error: "Invalid current editor file" }, { status: 400 });
        }
        const app = snap.data();
        const archive = await buildProjectDownload({ db, uid, appId, app, currentFile });
        const name = String(app?.name || "project").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80) || "project";
        await recordAccountEvent({
            uid, event: "download_completed", source: "/api/app-builder/[appId]/download",
            plan: typeof user.tier === "string" ? user.tier : null,
            trigger: "download", appId, ...accountEventRequestContext(authedReq),
        });
        reportDownloadSuccess({
            uid,
            appId,
            appName: String(app?.name || "project"),
            zipBytes: archive.byteLength,
            zipFileName: `${name}.zip`,
        });
        return new NextResponse(Buffer.from(archive), { headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${name}.zip"`,
            "Cache-Control": "private, no-store",
        } });
    }, { csrf: true, methods: ["POST"] });
}
