// src/app/api/private/generate/route.ts
import { NextRequest, NextResponse } from "next/server";
import { callBackend } from "@/src/lib/callBackend";
import { verifySession } from "../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { getAuthoritativeUserTier } from "../../_lib/userTier";
import { captureAuditEvent, captureCriticalEvent } from "@/lib/observability";
import { captureUrlScanSuccess } from "./scanAlerts";
import type { UserTier } from "@/src/lib/credits";
import { getPublicHttpUrlRejectionReason, validateAndNormalizePublicHttpUrl } from "@/src/lib/publicHttpUrl";
import {
    peekUserCredit,
    consumeUserCredit,
} from "../../_lib/credits-server";
import { shouldRequireEarlyGenerationPaywall } from "../../_lib/earlyGenerationGate";
import { reserveFreeFirstScan, releaseFreeFirstScan, getRequestIp, freeScanFailureResponse } from "../../_lib/freeFirstScan";
import { trackFunnelEventServer } from "../../_lib/funnelEvents";
import { accountEventRequestContext } from "../../_lib/accountEvents";
import { hasAnalyticsConsent } from "@/app/api/_lib/analyticsConsent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const GENERIC_SCAN_FAILURE_MESSAGE = "We couldn’t reach this website right now. Check that it opens publicly, then try again in a moment.";
const POLICY_BLOCKED_USER_MESSAGE = "This content is prohibited by our acceptable-use policy. Continued attempts to scan prohibited content may result in account suspension.";
const BLOCKED_SITE_SCAN_MESSAGE = "could not open the page, some sites block tools like ours, and your free scan was not used";

/** The target site refused our scan (bot protection / upstream 403), as
 * opposed to our own policy block or a plain backend failure. */
function isBlockedSiteScanFailure(downstream: { code?: string | null; reason?: string; message?: string | null }, payload: any): boolean {
    const code = String(downstream.code || "").toLowerCase();
    const reason = String(payload?.reason || "").toLowerCase();
    const upstreamStatus = Number(payload?.upstreamStatus) || 0;
    const text = `${downstream.reason || ""} ${downstream.message || ""}`.toLowerCase();
    if (code === "homepage_inspection_unavailable" || code === "homepage_inspection_timeout") {
        return upstreamStatus === 403 || upstreamStatus === 429 || reason === "upstream_http_403" || reason === "upstream_http_429";
    }
    return (
        code.includes("blocked") ||
        text.includes("blocked the snapshot request") ||
        text.includes("site blocked") ||
        text.includes("bot protection blocked")
    );
}

async function captureUrlScanFailure(params: {
    uid?: string;
    targetUrl: string;
    reason: string;
    statusCode: number;
    requestId?: string;
    downstream?: {
        status?: number | null;
        statusText?: string | null;
        code?: string | null;
        requestId?: string | null;
        source?: string | null;
        message?: string | null;
        raw?: string | null;
        body?: unknown;
    };
    extra?: Record<string, unknown>;
}) {
    const host = (() => {
        try { return new URL(params.targetUrl).hostname; } catch { return "this website"; }
    })();
    await captureCriticalEvent({
        source: "internal",
        severity: params.statusCode >= 500 ? "critical" : "error",
        slackColor: "#D83A4E",
        statusCode: params.statusCode,
        route: "/api/private/generate",
        method: "POST",
        action: "url_scan_failed",
        userId: params.uid,
        requestId: params.requestId,
        service: "url-generate-proxy",
        message: `A user couldn't scan ${host}.`,
        url: params.targetUrl,
        tags: ["url-scan", "generate", "backend-failure"],
        extra: {
            ...(params.extra || {}),
            result: "failed",
            failureReason: params.reason,
            downstream: params.downstream || null,
        },
    });
}

async function captureUrlScanStart(params: { uid?: string; targetUrl: string; requestId?: string }) {
    const host = (() => {
        try { return new URL(params.targetUrl).hostname; } catch { return "this website"; }
    })();
    if (typeof captureAuditEvent !== "function") return;
    void captureAuditEvent({
        source: "internal",
        severity: "info",
        slackColor: "#3A86D8",
        route: "/api/private/generate",
        method: "POST",
        action: "url_scan_started",
        userId: params.uid,
        requestId: params.requestId,
        service: "url-generate-proxy",
        message: `A user started a scan of ${host}.`,
        url: params.targetUrl,
        tags: ["url-scan", "generate"],
        extra: { result: "started" },
    });
}

function firstNonEmptyString(...values: unknown[]): string {
    for (const value of values) {
        if (typeof value !== "string") continue;
        const trimmed = value.trim();
        if (trimmed) return trimmed;
    }
    return "";
}

function buildDomainVerificationMessage(targetUrl: string): {
    error: string;
    userMessage: string;
    code: string;
    verificationUrl: string;
    verificationDomain: string;
} | null {
    try {
        const parsed = new URL(targetUrl);
        const verificationDomain = parsed.hostname.replace(/^www\./i, "").trim();
        if (!verificationDomain) return null;

        const verificationUrl = parsed.origin;
        const accessibilityMessage =
            `We couldn't access ${verificationDomain} to scan it. Make sure the site is publicly accessible without a login, CAPTCHA, or network restriction, then try again.`;

        return {
            error: accessibilityMessage,
            userMessage: accessibilityMessage,
            code: "DOMAIN_VERIFICATION_REQUIRED",
            verificationUrl,
            verificationDomain,
        };
    } catch {
        return null;
    }
}

function extractDownstreamFailureDetails(
    r: { status: number; reqId: string; upstream: { statusText?: string | null }; raw?: string },
    payload: any
) {
    const objectPayload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    const nestedError = (objectPayload as any).error;
    const nestedErrorMessage =
        typeof nestedError === "string"
            ? nestedError
            : nestedError && typeof nestedError === "object"
                ? firstNonEmptyString((nestedError as any).message, (nestedError as any).error, (nestedError as any).reason)
                : "";
    const message = firstNonEmptyString(
        nestedErrorMessage,
        (objectPayload as any).message,
        (objectPayload as any).reason,
        (objectPayload as any).detail,
        (objectPayload as any).errorMessage,
    );
    const code = firstNonEmptyString(
        (objectPayload as any).code,
        (objectPayload as any).errorCode,
        (objectPayload as any).failureCode,
        (objectPayload as any).reasonCode,
    );
    const source = firstNonEmptyString(
        (objectPayload as any).source,
        (objectPayload as any).service,
        (objectPayload as any).origin,
    );
    const requestId = firstNonEmptyString(
        (objectPayload as any).requestId,
        (objectPayload as any).reqId,
        (objectPayload as any).request_id,
        r.reqId,
    );
    const statusText = firstNonEmptyString(
        r.upstream?.statusText,
        (objectPayload as any).statusText,
        (objectPayload as any).statusMessage,
    );
    const raw = typeof r.raw === "string" ? r.raw.trim() : "";

    const reason = firstNonEmptyString(
        message,
        code,
        statusText,
        raw,
        `Backend responded with status ${r.status}`,
    ) || "Backend error";

    return {
        reason,
        code: code || null,
        requestId: requestId || null,
        source: source || null,
        message: message || null,
        statusText: statusText || null,
        raw: raw || null,
        body: objectPayload && Object.keys(objectPayload).length ? objectPayload : null,
    };
}

function getUnexpectedBinaryScanResponse(r: { upstream?: any; raw?: string }): {
    contentType: string;
    reason: string;
    rawSummary: string;
} | null {
    const contentType = String(r.upstream?.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
    const raw = typeof r.raw === "string" ? r.raw : "";
    const isWebp = raw.length >= 12 && raw.slice(0, 4) === "RIFF" && raw.slice(8, 12) === "WEBP";
    const isBinaryMedia = /^(?:image|audio|video)\//.test(contentType) || contentType === "application/octet-stream";

    if (!isWebp && !isBinaryMedia) return null;

    const detectedType = contentType || (isWebp ? "image/webp" : "application/octet-stream");
    return {
        contentType: detectedType,
        reason: `Scan backend returned ${detectedType} instead of scan results.`,
        // Keep binary response contents out of logs, Slack alerts, and user-facing errors.
        rawSummary: `[binary response omitted; content-type=${detectedType}${isWebp ? "; signature=RIFF/WEBP" : ""}]`,
    };
}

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
        async ({ req }) => {
            let decoded: any;
            try {
                decoded = await verifySession(req);
            } catch (e: any) {
                return jsonNoStatusAlert(
                    { error: e?.message || "Unauthorized" },
                    { status: 401 }
                );
            }

            const body = (await req.json().catch(() => ({}))) as { url?: string };
            const { url } = body;

            const normalizedUrl = typeof url === "string" ? validateAndNormalizePublicHttpUrl(url) : null;
            if (!normalizedUrl) {
                return jsonNoStatusAlert(
                    { error: getPublicHttpUrlRejectionReason(typeof url === "string" ? url : "") || "Invalid URL" },
                    { status: 400 }
                );
            }

            let tier: UserTier;
            try {
                tier = await getAuthoritativeUserTier(decoded.uid);
            } catch (e: any) {
                return jsonNoStatusAlert(
                    {
                        error:
                            e?.message ||
                            "Unable to determine subscription tier. Try again shortly.",
                    },
                    { status: 500 }
                );
            }

            // Option A: free account in a Stripe-paid country, one preview scan before any card ask.
            // This snapshot step reserves the free scan; generation consumes
            // it. Failure here releases it, so a failed scan never burns it.
            const earlyPaywall = shouldRequireEarlyGenerationPaywall(req);
            let freeScanReservationId: string | null = null;
            if (tier === "free") {
                const reservation = await reserveFreeFirstScan({
                    uid: decoded.uid,
                    country: earlyPaywall.country,
                    ip: getRequestIp(req),
                    url: normalizedUrl,
                });
                if (!reservation.ok) {
                    const failure = freeScanFailureResponse(reservation.reason);
                    if (failure.paywall) {
                        trackFunnelEventServer("paywall_viewed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier,
                            tier,
                            country: earlyPaywall.country,
                            trigger: reservation.reason === "already_used" ? "second_scan" : "first_scan_gate",
                            reason_class: reservation.reason,
                            route: "/api/private/generate",
                        });
                    }
                    return jsonNoStatusAlert(
                        {
                            error: failure.error,
                            code: failure.code,
                            paywallRequired: failure.paywall,
                            paywallReason: earlyPaywall.reason || "trial_required",
                            ...(failure.paywall ? { upgrade: { requiredPlan: "pro", action: "upgrade" } } : {}),
                        },
                        { status: failure.status, headers: { "Cache-Control": "private, no-store" } },
                    );
                }
                freeScanReservationId = reservation.reservationId;
            }
            const isFreeFirstScan = freeScanReservationId !== null;
            const releaseFreeScan = async () => {
                if (freeScanReservationId) {
                    await releaseFreeFirstScan({ uid: decoded.uid, reservationId: freeScanReservationId });
                    freeScanReservationId = null;
                }
            };
            trackFunnelEventServer("scan_started", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier,
                tier,
                country: earlyPaywall.country,
                is_free_first_scan: isFreeFirstScan,
                stage: "snapshot",
                ...(freeScanReservationId ? { dedupe_key: `scan_started:${freeScanReservationId}` } : {}),
                route: "/api/private/generate",
            });

            // Hard gate: do not even hit Fly if out of snapshot
            try {
                const peek = await peekUserCredit(decoded.uid, tier, "snapshot");
                if (!isFreeFirstScan && (!peek.ok || (peek.remaining !== null && peek.remaining <= 0))) {
                    trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "snapshot_credits_exhausted", route: "/api/private/generate" });
                    await releaseFreeScan();
                    return jsonNoStatusAlert(
                        {
                            error: "Monthly scan limit reached for your plan.",
                            code: "SNAPSHOT_CREDITS_EXHAUSTED",
                            remaining: peek.remaining,
                        },
                        { status: 429 }
                    );
                }
            } catch {
                trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "credit_check_failed", route: "/api/private/generate" });
                await releaseFreeScan();
                return jsonNoStatusAlert(
                    { error: "Unable to check credits. Try again shortly." },
                    { status: 503 }
                );
            }

            await captureUrlScanStart({
                uid: decoded.uid,
                targetUrl: normalizedUrl,
                requestId: req.headers?.get?.("x-request-id") || undefined,
            });

            try {
                const r = await callBackend(req, {
                    path: "/generate-screenshots",
                    method: "POST",
                    body: { url: normalizedUrl },
                    timeoutMs: 60_000,
                    acceptOnTimeout: true,
                    userCtx: {
                        uid: decoded.uid,
                        email: decoded?.email || "",
                        tier,
                    },
                });

                // Normalize payload
                const payload =
                    r.json && Object.keys(r.json).length
                        ? r.json
                        : {
                            ok: true,
                            queued: r.status === 202 || r.status === 204,
                        };

                const timedOutBeforeAck =
                    r.status === 202 && (payload as any)?.code === "TIMEOUT_ACCEPTED";

                if (timedOutBeforeAck) {
                    if (typeof captureAuditEvent === "function") void captureAuditEvent({
                        source: "internal",
                        severity: "info",
                        slackColor: "#3A86D8",
                        statusCode: 202,
                        route: "/api/private/generate",
                        method: "POST",
                        action: "url_scan_accepted",
                        userId: decoded.uid,
                        requestId: r.reqId,
                        service: "url-generate-proxy",
                        message: `The scan of ${new URL(normalizedUrl).hostname} is still running; the backend accepted it for processing.`,
                        url: normalizedUrl,
                        tags: ["url-scan", "generate"],
                        extra: { result: "accepted", backendStatus: r.status, backendCode: (payload as any)?.code || null },
                    });
                    return NextResponse.json(
                        {
                            ok: true,
                            queued: true,
                            accepted: true,
                            code: "TIMEOUT_ACCEPTED",
                        },
                        {
                            status: 202,
                            headers: {
                                "x-request-id": r.reqId,
                                "cache-control": "no-store",
                            },
                        }
                    );
                }

                // Decide if this run actually "succeeded" in a way that should burn a credit.
                //
                // Conditions for success:
                //  - HTTP status is 2xx (r.upstream.ok === true)
                //  - payload.error is falsy
                //  - payload.ok is not explicitly false
                //  - if payload.totalPlanned exists, it must be > 0 (we actually captured something)
                const hasErrorFlag = Boolean((payload as any).error);
                const okField = (payload as any).ok;
                const unexpectedBinaryResponse = getUnexpectedBinaryScanResponse(r);
                const totalPlanned =
                    typeof (payload as any).totalPlanned === "number"
                        ? (payload as any).totalPlanned
                        : null;

                const logicalOk =
                    r.upstream.ok &&
                    !unexpectedBinaryResponse &&
                    !hasErrorFlag &&
                    okField !== false &&
                    (totalPlanned === null || totalPlanned > 0);

                // Backend failed or produced no captures: no credit burn, and
                // the free first scan is released for a retry.
                if (!logicalOk) {
                    await releaseFreeScan();
                    trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "snapshot_failed", route: "/api/private/generate" });
                    const status =
                        r.status && r.status >= 400
                            ? r.status
                            : 502;

                    const downstream = unexpectedBinaryResponse
                        ? {
                            reason: unexpectedBinaryResponse.reason,
                            code: "UNEXPECTED_BINARY_SCAN_RESPONSE",
                            requestId: r.reqId || null,
                            source: "generate-screenshots",
                            message: unexpectedBinaryResponse.reason,
                            statusText: r.upstream?.statusText || null,
                            raw: unexpectedBinaryResponse.rawSummary,
                            body: null,
                        }
                        : extractDownstreamFailureDetails(r, payload);
                    const policyBlocked = downstream.code === "SCAN_POLICY_BLOCKED";
                    const siteBlocked = !policyBlocked && !unexpectedBinaryResponse && isBlockedSiteScanFailure(downstream, payload);
                    const domainVerification = status >= 500 && !unexpectedBinaryResponse && !siteBlocked
                        ? buildDomainVerificationMessage(normalizedUrl)
                        : null;
                    // releaseFreeScan() above already freed the reservation,
                    // so the free scan really was not used on this path.
                    const userError = unexpectedBinaryResponse
                        ? "The scan service returned an image instead of scan results. Please try again."
                        : policyBlocked
                            ? POLICY_BLOCKED_USER_MESSAGE
                        : siteBlocked
                            ? BLOCKED_SITE_SCAN_MESSAGE
                        : domainVerification?.userMessage || downstream.reason;

                    await captureUrlScanFailure({
                        uid: decoded.uid,
                        targetUrl: normalizedUrl,
                        reason: policyBlocked ? "site_scan_unavailable" : downstream.reason,
                        statusCode: status,
                        requestId: r.reqId,
                        downstream: policyBlocked ? {
                            status: r.status,
                            code: "SCAN_POLICY_BLOCKED",
                            requestId: downstream.requestId,
                        } : {
                            status: r.status,
                            statusText: downstream.statusText,
                            code: downstream.code,
                            requestId: downstream.requestId,
                            source: downstream.source,
                            message: downstream.message,
                            raw: downstream.raw,
                            body: downstream.body,
                        },
                        extra: {
                            backendStatus: r.status,
                            backendStatusText: downstream.statusText,
                            backendRequestId: downstream.requestId,
                            backendSource: downstream.source,
                            backendMessage: downstream.message,
                            upstreamOk: r.upstream.ok,
                            payloadOk: okField,
                            backendCode: downstream.code,
                            totalPlanned,
                            backendRaw: downstream.raw,
                        },
                    });

                    if (policyBlocked) {
                        return jsonNoStatusAlert(
                            {
                                error: userError,
                                userMessage: userError,
                                code: "SCAN_POLICY_BLOCKED",
                            },
                            {
                                status,
                                headers: {
                                    "x-request-id": r.reqId,
                                    "cache-control": "no-store",
                                    "x-observability-skip-status-alert": "1",
                                },
                            },
                        );
                    }

                    return jsonNoStatusAlert(
                        {
                            error: userError,
                            userMessage: userError,
                            code: siteBlocked ? "SITE_BLOCKED" : domainVerification?.code || downstream.code || (status >= 500 ? "DOWNSTREAM_FAILURE" : "URL_SCAN_FAILED"),
                            upstreamStatus: r.status,
                            upstreamStatusText: downstream.statusText,
                            upstreamContentType: unexpectedBinaryResponse?.contentType || null,
                            upstreamCode: downstream.code,
                            upstreamRequestId: downstream.requestId,
                            upstreamSource: downstream.source,
                            upstreamMessage: downstream.message,
                            upstreamBody: downstream.body,
                            verificationUrl: domainVerification?.verificationUrl,
                            verificationDomain: domainVerification?.verificationDomain,
                            ...(totalPlanned === 0
                                ? { reason: "no_captures" }
                                : {}),
                        },
                        {
                            status,
                            headers: {
                                "x-request-id": r.reqId,
                                "cache-control": "no-store",
                                "x-observability-skip-status-alert": "1",
                            },
                        }
                    );
                }

                // Heavy work succeeded → burn one credit
                try {
                    // NOTE: currently charging "snapshot" credits for this endpoint.
                    await consumeUserCredit(decoded.uid, tier, "snapshot", { source: "/api/private/generate", trigger: "snapshot_scan", ...accountEventRequestContext(req) });
                } catch {
                    // If this fails you effectively gave a free run; acceptable.
                }

                await captureUrlScanSuccess({
                    uid: decoded.uid,
                    targetUrl: normalizedUrl,
                    requestId: r.reqId,
                    statusCode: r.status,
                    totalPlanned,
                    backendCode: (payload as any)?.code || null,
                    backendSource: (payload as any)?.source || null,
                });

                trackFunnelEventServer("scan_completed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier,
                    tier,
                    country: earlyPaywall.country,
                    is_free_first_scan: isFreeFirstScan,
                    stage: "snapshot",
                    ...(freeScanReservationId ? { dedupe_key: `scan_completed:${freeScanReservationId}` } : {}),
                    route: "/api/private/generate",
                });

                return NextResponse.json(payload, {
                    status: 200,
                    headers: {
                        "x-request-id": r.reqId,
                        "cache-control": "no-store",
                    },
                });
            } catch (e: any) {
                await releaseFreeScan();
                trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "snapshot_proxy_failed", route: "/api/private/generate" });
                await captureUrlScanFailure({
                    uid: decoded.uid,
                    targetUrl: normalizedUrl,
                    requestId: e?.requestId || e?.reqId || req.headers?.get?.("x-request-id") || undefined,
                    reason: e?.message || "Proxy failed",
                    statusCode: 502,
                    downstream: {
                        status: 502,
                        statusText: "Proxy failed",
                        code: e?.code || e?.name || "PROXY_FAILURE",
                        requestId: e?.requestId || e?.reqId || null,
                        source: "proxy",
                        message: e?.message || "Proxy failed",
                    },
                    extra: {
                        errorName: e?.name || "Error",
                        proxyFailure: true,
                        proxyErrorCode: e?.code || null,
                    },
                });

                return jsonNoStatusAlert(
                    {
                        error: e?.message || "Proxy failed",
                        code: e?.code || e?.name || "PROXY_FAILURE",
                        upstreamStatus: 502,
                        upstreamSource: "proxy",
                        upstreamMessage: e?.message || "Proxy failed",
                    },
                    {
                        status: 502,
                        headers: {
                            "x-observability-skip-status-alert": "1",
                        },
                    }
                );
            }
        },
        { methods: ["POST"] }
    );
}
