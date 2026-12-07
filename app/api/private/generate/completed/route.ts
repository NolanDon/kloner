// POST /api/private/generate/completed
//
// Reports the scan "Completed" alert for a scan that was accepted async
// (202 TIMEOUT_ACCEPTED) instead of finishing inside the 60-second sync
// window.
//
// Why this route exists: POST /api/private/generate only emits the
// `url_scan_succeeded` alert on its synchronous success path. On the timeout
// path it returns 202 and the request is over, so nothing ever emits the
// alert when the scan actually finishes. The dashboard polls the Firestore
// URL document until the archive is ready and then calls this route once.
//
// The route re-verifies readiness server-side (the URL document for this user
// and URL must carry this requestId and be finished with status "ready" and a
// zip path) and dedupes by requestId (a `scanSuccessAlertRequestId` marker on
// the same document, claimed inside a transaction), so a Completed alert fires
// exactly once per finished async scan, the same as a sync scan.
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { validateAndNormalizePublicHttpUrl } from "@/src/lib/publicHttpUrl";
import { captureUrlScanSuccess } from "../scanAlerts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

function jsonNoStatusAlert(body: any, init: { status: number; headers?: Record<string, string> }) {
    return NextResponse.json(body, {
        ...init,
        headers: {
            ...(init.headers || {}),
            "x-observability-skip-status-alert": "1",
        },
    });
}

export async function POST(req: NextRequest) {
    return requireSessionAndMaybeCsrf(
        req,
        async ({ uid, req: authedReq }) => {
            const body = (await authedReq.json().catch(() => ({}))) as {
                requestId?: string;
                url?: string;
            };
            const requestId = typeof body?.requestId === "string" ? body.requestId.trim() : "";
            if (!requestId) {
                return jsonNoStatusAlert({ error: "requestId required" }, { status: 400 });
            }
            const normalizedUrl =
                typeof body?.url === "string" ? validateAndNormalizePublicHttpUrl(body.url) : null;
            if (!normalizedUrl) {
                return jsonNoStatusAlert({ error: "Invalid URL" }, { status: 400 });
            }

            const db = getAdminDb();
            const urlsRef = db.collection("kloner_users").doc(uid).collection("kloner_urls");
            const snap = await urlsRef.where("url", "==", normalizedUrl).limit(1).get();
            if (snap.empty) {
                return jsonNoStatusAlert(
                    { ok: false, reported: false, reason: "scan_not_found" },
                    { status: 404 }
                );
            }
            const doc = snap.docs[0];
            const data = (doc.data() || {}) as any;
            const ready =
                data?.requestId === requestId &&
                data?.finished === true &&
                String(data?.status || "").toLowerCase() === "ready" &&
                Boolean(data?.zipPath);
            if (!ready) {
                return jsonNoStatusAlert(
                    { ok: false, reported: false, reason: "scan_not_ready" },
                    { status: 409 }
                );
            }
            if (data?.scanSuccessAlertRequestId === requestId) {
                return NextResponse.json(
                    { ok: true, reported: false, reason: "already_reported" },
                    { status: 200 }
                );
            }

            // Claim the report inside a transaction so two tabs (or a retry)
            // cannot fire the same Completed alert twice.
            const claimed = await db
                .runTransaction(async (tx) => {
                    const fresh = await tx.get(doc.ref);
                    const freshData = (fresh.data() || {}) as any;
                    if (freshData?.scanSuccessAlertRequestId === requestId) return false;
                    tx.set(
                        doc.ref,
                        {
                            scanSuccessAlertRequestId: requestId,
                            scanSuccessAlertSentAt: new Date(),
                        },
                        { merge: true }
                    );
                    return true;
                })
                .catch(() => false);
            if (!claimed) {
                return NextResponse.json(
                    { ok: true, reported: false, reason: "already_reported" },
                    { status: 200 }
                );
            }

            await captureUrlScanSuccess({
                uid,
                targetUrl: normalizedUrl,
                requestId,
                statusCode: 200,
                totalPlanned: typeof data?.totalPlanned === "number" ? data.totalPlanned : null,
                backendCode: null,
                backendSource: null,
            });

            return NextResponse.json({ ok: true, reported: true }, { status: 200 });
        },
        { methods: ["POST"] }
    );
}
