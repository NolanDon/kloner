// Shared scan alert helpers for the /api/private/generate routes.
//
// captureUrlScanSuccess emits the `url_scan_succeeded` audit event, which the
// observability layer renders as the scan "Completed" alert in #errors. It
// used to live only in ./route.ts, so it only fired on the synchronous success
// path. ./completed/route.ts calls the same helper when an async
// (202-accepted) scan finishes, so both paths produce the same alert.
import { captureAuditEvent } from "@/lib/observability";

export async function captureUrlScanSuccess(params: {
    uid?: string;
    targetUrl: string;
    requestId?: string;
    statusCode: number;
    totalPlanned: number | null;
    backendCode?: string | null;
    backendSource?: string | null;
}) {
    const host = (() => {
        try { return new URL(params.targetUrl).hostname; } catch { return "this website"; }
    })();
    if (typeof captureAuditEvent !== "function") return;
    void captureAuditEvent({
        source: "internal",
        severity: "info",
        slackColor: "#2EAD70",
        statusCode: params.statusCode,
        route: "/api/private/generate",
        method: "POST",
        action: "url_scan_succeeded",
        userId: params.uid,
        requestId: params.requestId,
        service: "url-generate-proxy",
        message: `A user scanned ${host} successfully.`,
        url: params.targetUrl,
        tags: ["url-scan", "generate"],
        extra: {
            result: "succeeded",
            totalPlanned: params.totalPlanned,
            backendStatus: params.statusCode,
            backendCode: params.backendCode || null,
            backendSource: params.backendSource || null,
        },
    });
}
