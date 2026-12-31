// app/api/generate-app-from-url/route.ts
import { NextRequest, NextResponse } from "next/server";
import { requireSessionAndMaybeCsrf } from "../_lib/route-guard";
import { callBackend } from "@/src/lib/callBackend";
import { getAuthoritativeUserTier } from "../_lib/userTier";
import { getAdminDb, verifySession } from "../_lib/auth";
import type { UserTier } from "@/src/lib/credits";
import { peekUserCredit, consumeUserCredit } from "../_lib/credits-server";
import { validateAndNormalizePublicHttpUrl, getPublicHttpUrlRejectionReason } from "@/src/lib/publicHttpUrl";
import { captureCriticalEvent } from "@/lib/observability";
import { shouldRequireEarlyGenerationPaywall } from "../_lib/earlyGenerationGate";
import {
  reserveFreeFirstScan,
  consumeFreeFirstScan,
  releaseFreeFirstScan,
  getRequestIp,
  freeScanFailureResponse,
} from "../_lib/freeFirstScan";
import { trackFunnelEventServer } from "../_lib/funnelEvents";
import { hasAnalyticsConsent } from "@/app/api/_lib/analyticsConsent";
import { accountEventRequestContext, recordAccountEvent } from "../_lib/accountEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const GENERIC_SCAN_FAILURE_MESSAGE = "We couldn’t reach this website right now. Check that it opens publicly, then try again in a moment.";
const POLICY_BLOCKED_USER_MESSAGE = "This content is prohibited by our acceptable-use policy. Continued attempts to scan prohibited content may result in account suspension.";
const BLOCKED_SITE_SCAN_MESSAGE = "could not open the page, some sites block tools like ours, and your free scan was not used";

function isBlockedSiteScanFailure(appData: any): boolean {
  const code = String(appData?.code || "").toLowerCase();
  const reason = String(appData?.reason || "").toLowerCase();
  const upstreamStatus = Number(appData?.upstreamStatus) || 0;
  const text = `${appData?.error || ""} ${appData?.message || ""}`.toLowerCase();
  if (code === "homepage_inspection_unavailable" || code === "homepage_inspection_timeout") {
    return upstreamStatus === 403 || upstreamStatus === 429 || reason === "upstream_http_403" || reason === "upstream_http_429";
  }
  return code.includes("blocked") || text.includes("blocked the snapshot request") || text.includes("site blocked") || text.includes("bot protection blocked");
}

function backendConfigHint() {
  const origin = process.env.BACKEND_ORIGIN || process.env.BACKEND_URL || process.env.PUBLIC_ORIGIN || "";
  const prefix = process.env.BACKEND_PREFIX || "/api/v1";
  const hasInternalKey = Boolean(process.env.INTERNAL_API_KEY);
  return { origin, prefix, hasInternalKey };
}

async function reportBlockedUrlAttempt(args: { uid: string; url: string; reason: string }) {
  const webhookUrl = (process.env.MALICIOUS_ACTIVITY_WEBHOOK_URL || process.env.ABUSE_WEBHOOK_URL || "").trim();
  if (!webhookUrl) return;

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "blocked_url_attempt",
        uid: args.uid,
        url: args.url,
        reason: args.reason,
        route: "/api/generate-app-from-url",
        timestamp: new Date().toISOString(),
      }),
    });
  } catch {
    // Best-effort reporting only.
  }
}

function isBackendFetchFailed(resp: any) {
  return resp?.status === 502 && String(resp?.json?.error || "") === "Backend fetch failed";
}

function detectBrowserName(userAgent: string): string {
  const ua = String(userAgent || "").toLowerCase();
  if (!ua) return "unknown";
  if (ua.includes("edg/")) return "Edge";
  if (ua.includes("opr/") || ua.includes("opera")) return "Opera";
  if (ua.includes("firefox/")) return "Firefox";
  if (ua.includes("chrome/") && !ua.includes("edg/") && !ua.includes("opr/")) return "Chrome";
  if (ua.includes("safari/") && !ua.includes("chrome/") && !ua.includes("chromium/")) return "Safari";
  return "Other";
}

async function reportZipGenerationFailure(args: {
  req: NextRequest;
  uid: string;
  url: string;
  name: string;
  reason: string;
  statusCode: number;
  reqId?: string;
  backendUrl?: string;
  backendStatus?: number;
  backendMessage?: string;
  appId?: string | null;
}) {
  const userAgent = args.req.headers.get("user-agent") || "";
  const origin = args.req.headers.get("origin") || "";
  const referer = args.req.headers.get("referer") || "";
  const ip =
    args.req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    args.req.headers.get("x-real-ip") ||
    "";

  await captureCriticalEvent({
    source: "internal",
    severity: args.statusCode < 500 ? "warning" : "error",
    route: "/api/generate-app-from-url",
    method: args.req.method,
    statusCode: args.statusCode,
    userId: args.uid,
    requestId: args.reqId,
    url: args.url,
    message: `App generation ${args.reason === "backend_rejected_generation" ? "rejected" : "failed"}: ${args.reason}`,
    errorName: "AppGenerationFailure",
    action: args.reason === "backend_rejected_generation" ? "app_generation_rejected" : "app_generation_failed",
    service: "generate-app-from-url",
    extra: {
      requestContext: {
        userAgent,
        browser: detectBrowserName(userAgent),
        origin,
        referer,
        ip,
      },
      appName: args.name,
      appId: args.appId || null,
      backend: {
        url: args.backendUrl || null,
        statusCode: args.backendStatus ?? null,
        message: args.backendMessage || null,
      },
      reason: args.reason,
    },
  });
}

export async function POST(req: NextRequest) {
  return requireSessionAndMaybeCsrf(req, async ({ req }) => {
    let decoded: any;
    try {
      decoded = await verifySession(req);
    } catch (e: any) {
      return NextResponse.json(
        { error: e?.message || "Unauthorized" },
        { status: 401 }
      );
    }

    const body = await req.json();
    const { url, name } = body;
    const requestedAppId = typeof body?.appId === "string" && body.appId.trim() ? body.appId.trim() : "";
    const generationType =
      body?.generationType === "html" || body?.generationFormat === "html"
        ? "html"
        : "nextjs";

    if (!url || typeof url !== "string") {
      await reportZipGenerationFailure({
        req,
        uid: decoded.uid,
        url: typeof url === "string" ? url : "",
        name: typeof name === "string" ? name : "",
        reason: "missing_url",
        statusCode: 400,
      }).catch(() => null);
      return NextResponse.json({ error: "URL required" }, { status: 400 });
    }

    if (!name || typeof name !== "string") {
      await reportZipGenerationFailure({
        req,
        uid: decoded.uid,
        url,
        name: typeof name === "string" ? name : "",
        reason: "missing_name",
        statusCode: 400,
      }).catch(() => null);
      return NextResponse.json({ error: "Name required" }, { status: 400 });
    }

    const normalizedUrl = validateAndNormalizePublicHttpUrl(url);
    if (!normalizedUrl) {
      const reason = getPublicHttpUrlRejectionReason(url) || "Invalid URL";
      void reportBlockedUrlAttempt({ uid: decoded.uid, url, reason });
      await reportZipGenerationFailure({
        req,
        uid: decoded.uid,
        url,
        name,
        reason: "blocked_url",
        statusCode: 400,
      }).catch(() => null);
      return NextResponse.json(
        {
          error: reason,
          code: "BLOCKED_URL",
        },
        { status: 400 }
      );
    }

    let tier: UserTier;
    try {
      tier = await getAuthoritativeUserTier(decoded.uid);
    } catch (e: any) {
      await reportZipGenerationFailure({
        req,
        uid: decoded.uid,
        url: normalizedUrl,
        name,
        reason: "tier_lookup_failed",
        statusCode: 500,
        backendMessage: e?.message || "Unable to determine subscription tier. Try again shortly.",
      }).catch(() => null);
      return NextResponse.json(
        {
          error: e?.message || "Unable to determine subscription tier. Try again shortly.",
        },
        { status: 500 }
      );
    }

    // Option A: a free account in a Stripe-paid country gets one preview scan before any card or
    // trial ask. The reservation is atomic, consumed only when the scan job
    // is accepted, and released on failure so a failed scan never burns it.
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
            route: "/api/generate-app-from-url",
          });
          await recordAccountEvent({
            uid: decoded.uid,
            event: "paywall_blocked",
            source: "/api/generate-app-from-url",
            plan: tier,
            trigger: reservation.reason,
            ...accountEventRequestContext(req),
          });
        }
        return NextResponse.json(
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
      stage: "generation",
      // One user scan spans snapshot + generation routes; dedupe so
      // scan_started counts scans, not route steps.
      ...(freeScanReservationId ? { dedupe_key: `scan_started:${freeScanReservationId}` } : {}),
      route: "/api/generate-app-from-url",
    });
    await recordAccountEvent({
      uid: decoded.uid, event: "scan_started", source: "/api/generate-app-from-url",
      plan: tier, trigger: isFreeFirstScan ? "free_first_scan" : "paid_scan",
      ...accountEventRequestContext(req),
      dedupeKey: freeScanReservationId ? `scan-started:${freeScanReservationId}` : null,
    });

    // Hard gate: app generation with createPreview consumes preview credits.
    try {
      const peek = await peekUserCredit(decoded.uid, tier, "preview");
      if (!isFreeFirstScan && (!peek.ok || (peek.remaining !== null && peek.remaining <= 0))) {
        trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "preview_credits_exhausted", route: "/api/generate-app-from-url" });
        await releaseFreeScan();
        await reportZipGenerationFailure({
          req,
          uid: decoded.uid,
          url: normalizedUrl,
          name,
          reason: "preview_credits_exhausted",
          statusCode: 429,
          backendMessage: `Remaining scan credits: ${peek.remaining ?? "unknown"}`,
        }).catch(() => null);
        return NextResponse.json(
          {
            error: "Monthly scan limit reached for your plan.",
            code: "PREVIEW_CREDITS_EXHAUSTED",
            reason: "preview_credits_exhausted",
            remaining: peek.remaining,
            kind: "preview",
          },
          { status: 429 }
        );
      }
    } catch {
      trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "credit_check_failed", route: "/api/generate-app-from-url" });
      await releaseFreeScan();
      await reportZipGenerationFailure({
        req,
        uid: decoded.uid,
        url: normalizedUrl,
        name,
        reason: "preview_credit_check_failed",
        statusCode: 503,
      }).catch(() => null);
      return NextResponse.json(
        { error: "Unable to check scan credits. Try again shortly." },
        { status: 503 }
      );
    }

    try {
      const appResponse = await callBackend(req, {
        path: "/generate-app-from-url",
        method: "POST",
        body: {
          url: normalizedUrl,
          name,
            appId: requestedAppId || undefined,
          createPreview: true,
          generationType,
          generationFormat: generationType,
        },
        userCtx: { uid: decoded.uid, email: decoded?.email || "", tier, country: earlyPaywall.country },
        timeoutMs: 300000, // 5 minutes
        acceptOnTimeout: true,
      });

      if (isBackendFetchFailed(appResponse)) {
        await releaseFreeScan();
        trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "backend_unreachable", route: "/api/generate-app-from-url" });
        const hint = backendConfigHint();
        await reportZipGenerationFailure({
          req,
          uid: decoded.uid,
          url: normalizedUrl,
          name,
          reason: "backend_unreachable",
          statusCode: 502,
          reqId: appResponse.reqId,
          backendUrl: appResponse.url,
          backendStatus: appResponse.status,
          backendMessage: "Backend fetch failed",
        }).catch(() => null);
        return NextResponse.json(
          {
            error:
              process.env.NODE_ENV !== "production"
                ? `Failed to reach the backend generation service at ${appResponse.url}. Check BACKEND_URL/BACKEND_ORIGIN and INTERNAL_API_KEY. Also try /api/internal/env-check.`
                : "Failed to reach the backend generation service.",
            code: "BACKEND_UNREACHABLE",
            reqId: appResponse.reqId,
            ...(process.env.NODE_ENV !== "production"
              ? {
                  debug: {
                    attemptedUrl: appResponse.url,
                    env: {
                      BACKEND_ORIGIN: hint.origin || null,
                      BACKEND_PREFIX: hint.prefix,
                      INTERNAL_API_KEY_SET: hint.hasInternalKey,
                    },
                  },
                }
              : {}),
          },
          { status: 502 },
        );
      }

      // Treat any 2xx as a successful "job accepted".
      if (appResponse.status >= 200 && appResponse.status < 300) {
        const appData = (appResponse.json || {}) as any;
        const acceptedAppId = typeof appData.appId === "string" ? appData.appId.trim() : requestedAppId;
        const acceptedJobId =
          typeof appData.jobId === "string" && appData.jobId.trim()
            ? appData.jobId.trim()
            : appResponse.reqId || requestedAppId;
        const isTerminalFailure =
          appData?.accepted === false ||
          appData?.code === "ARCHIVE_ZIP_MISSING" ||
          appData?.code === "gemini_input_too_large" ||
          appData?.details?.stage === "archive_preflight";

        if (isTerminalFailure || !acceptedAppId || !acceptedJobId) {
          await releaseFreeScan();
          trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "backend_terminal_failure", route: "/api/generate-app-from-url" });
          const message =
            typeof appData?.error === "string" && appData.error.trim()
              ? appData.error.trim()
              : typeof appData?.message === "string" && appData.message.trim()
                ? appData.message.trim()
                : !acceptedJobId
                  ? "App generation started without a job id."
                  : "App generation could not be started.";

          await reportZipGenerationFailure({
            req,
            uid: decoded.uid,
            url: normalizedUrl,
            name,
            reason: isTerminalFailure ? "backend_terminal_failure" : "missing_job_id",
            statusCode: isTerminalFailure ? 409 : 502,
            reqId: appResponse.reqId,
            backendUrl: appResponse.url,
            backendStatus: appResponse.status,
            backendMessage: message,
            appId: acceptedAppId || null,
          }).catch(() => null);

          const siteBlocked = isBlockedSiteScanFailure(appData);
          return NextResponse.json(
            {
              error: siteBlocked ? BLOCKED_SITE_SCAN_MESSAGE : message,
              code: siteBlocked ? "SITE_BLOCKED" : appData?.code || (isTerminalFailure ? "ARCHIVE_ZIP_MISSING" : "INVALID_ACCEPTED_RESPONSE"),
              reqId: appResponse.reqId,
              upstreamStatus: appResponse.status,
              ...(typeof appData?.details === "object" && appData.details ? { details: appData.details } : {}),
            },
            { status: appData?.code === "gemini_input_too_large" ? 413 : isTerminalFailure ? 409 : 502 },
          );
        }

        const scanReservationIdForEvent = freeScanReservationId;
        // Scan accepted: the free first scan is now used, exactly once.
        if (freeScanReservationId) {
          await consumeFreeFirstScan({ uid: decoded.uid, reservationId: freeScanReservationId });
          freeScanReservationId = null;
        }
        trackFunnelEventServer("scan_completed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier,
          tier,
          country: earlyPaywall.country,
          is_free_first_scan: isFreeFirstScan,
          stage: "accepted",
          ...(scanReservationIdForEvent ? { dedupe_key: `scan_completed:${scanReservationIdForEvent}` } : {}),
          route: "/api/generate-app-from-url",
        });
        await recordAccountEvent({
          uid: decoded.uid, event: "scan_completed", source: "/api/generate-app-from-url",
          plan: tier, appId: acceptedAppId || null,
          trigger: isFreeFirstScan ? "free_first_scan" : "paid_scan",
          ...accountEventRequestContext(req),
          dedupeKey: acceptedJobId ? `scan-completed:${acceptedJobId}` : null,
        });

        // Charge one preview credit when generation is accepted with an appId.
        if (acceptedAppId && acceptedJobId) {
          try {
            await consumeUserCredit(decoded.uid, tier, "preview", { source: "/api/generate-app-from-url", appId: acceptedAppId || null, jobId: acceptedJobId || null, trigger: "generation", ...accountEventRequestContext(req) });
          } catch (err: any) {
            console.warn("consumeUserCredit failed (preview, generate-app-from-url)", {
              uid: decoded.uid,
              err: err?.message || String(err),
            });
          }
        }

        try {
          const db = getAdminDb();
          const appRef = db.collection("kloner_users").doc(decoded.uid).collection("kloner_apps").doc(acceptedAppId);
          await db.runTransaction(async (transaction) => {
            const existingApp = await transaction.get(appRef);
            const now = new Date();
            const existingData = existingApp.exists ? (existingApp.data() || {}) as any : null;

            const initialState = {
              status: "processing",
              generationStatus: "processing",
              files: {},
              pendingCompleted: false,
            };
            transaction.set(appRef, {
              id: acceptedAppId,
              userId: decoded.uid,
              name,
              url: normalizedUrl,
              sourceUrl: normalizedUrl,
              createdAt: existingData?.createdAt || now,
              updatedAt: now,
              // The backend owns progress. Never regress a state it has already
              // written while this request was waiting for acceptance/credits.
              ...(!existingApp.exists ? { ...initialState, generation: {
                status: "processing",
                stage: "queued",
                progress: 0,
                title: "Adding finishing touches",
                jobId: acceptedJobId,
                requestId: appResponse.reqId || null,
                archiveZipPath: typeof appData.archiveZipPath === "string" ? appData.archiveZipPath : null,
                archiveZipUrl: typeof appData.archiveZipUrl === "string" ? appData.archiveZipUrl : null,
                archiveZipBytes: typeof appData.archiveZipBytes === "number" && Number.isFinite(appData.archiveZipBytes)
                  ? appData.archiveZipBytes
                  : null,
                errorCode: null,
                details: null,
                retryable: Boolean(appData.rescanRecommended),
                needsRescan: appData.rescanRecommended === true,
                nextAction: appData.rescanRecommended ? "rescan_url" : null,
              },
              warnings: Array.isArray(appData.warnings) ? appData.warnings : [],
              rescanRecommended: appData.rescanRecommended === true,
              archiveZipPath: typeof appData.archiveZipPath === "string" ? appData.archiveZipPath : null,
              archiveZipUrl: typeof appData.archiveZipUrl === "string" ? appData.archiveZipUrl : null,
              archiveZipBytes: typeof appData.archiveZipBytes === "number" && Number.isFinite(appData.archiveZipBytes)
                ? appData.archiveZipBytes
                : null,
              generationFormat: appData.generationFormat === "html" ? "html" : "nextjs",
              } : {}),
            }, { merge: true });
          });
        } catch (err: any) {
          await reportZipGenerationFailure({
            req,
            uid: decoded.uid,
            url: normalizedUrl,
            name,
            reason: "app_doc_write_failed",
            statusCode: 502,
            reqId: appResponse.reqId,
            backendMessage: err?.message || String(err) || "Failed to write app document",
            appId: acceptedAppId,
          }).catch(() => null);

          return NextResponse.json(
            {
              error: "We accepted the generation job, but failed to save the website record.",
              code: "APP_DOC_WRITE_FAILED",
              reqId: appResponse.reqId,
              appId: acceptedAppId,
              jobId: acceptedJobId,
            },
            { status: 502 },
          );
        }

        return NextResponse.json(
          {
            message: appData.message || "App generation started. Check back later.",
            status: appData.status || "processing",
            appId: acceptedAppId || appData.appId,
            jobId: acceptedJobId,
            accepted: true,
            reqId: appResponse.reqId,
            warnings: Array.isArray(appData.warnings) ? appData.warnings : [],
            rescanRecommended: appData.rescanRecommended === true,
            archiveZipPath: typeof appData.archiveZipPath === "string" ? appData.archiveZipPath : null,
            archiveZipUrl: typeof appData.archiveZipUrl === "string" ? appData.archiveZipUrl : null,
            archiveZipBytes: typeof appData.archiveZipBytes === "number" && Number.isFinite(appData.archiveZipBytes)
              ? appData.archiveZipBytes
              : null,
            generationFormat: appData.generationFormat === "html" ? "html" : "nextjs",
          },
          { status: 202 },
        );
      }

      const appData = (appResponse.json || {}) as any;
      const upstreamStatus = appResponse.status || 502;

      if (appData?.code === "SCAN_POLICY_BLOCKED") {
        await releaseFreeScan();
        trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "policy_blocked", route: "/api/generate-app-from-url" });
        await reportZipGenerationFailure({
          req,
          uid: decoded.uid,
          url: normalizedUrl,
          name,
          reason: "site_scan_unavailable",
          statusCode: upstreamStatus,
          reqId: appResponse.reqId,
          backendUrl: appResponse.url,
          backendStatus: upstreamStatus,
          backendMessage: POLICY_BLOCKED_USER_MESSAGE,
        }).catch(() => null);

        return NextResponse.json(
          {
            error: POLICY_BLOCKED_USER_MESSAGE,
            userMessage: POLICY_BLOCKED_USER_MESSAGE,
            code: "SCAN_POLICY_BLOCKED",
            reqId: appResponse.reqId,
          },
          { status: upstreamStatus >= 400 ? upstreamStatus : 403 },
        );
      }

      if (
        upstreamStatus === 402 &&
        appData?.paywallRequired === true &&
        appData?.code === "ARCHIVE_SIZE_LIMIT_REACHED"
      ) {
        await releaseFreeScan();
        trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "archive_size_limit", route: "/api/generate-app-from-url" });
        await reportZipGenerationFailure({
          req,
          uid: decoded.uid,
          url: normalizedUrl,
          name,
          reason: "archive_size_limit_reached",
          statusCode: 402,
          reqId: appResponse.reqId,
          backendUrl: appResponse.url,
          backendStatus: upstreamStatus,
          backendMessage: appData.error || "This website is too large for the Free plan.",
        }).catch(() => null);

        return NextResponse.json(
          {
            ...appData,
            error: appData.error || "This website is too large for the Free plan.",
            upstreamStatus,
            reqId: appResponse.reqId,
          },
          { status: 402 },
        );
      }

      if (upstreamStatus === 404) {
        await releaseFreeScan();
        trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "backend_route_not_found", route: "/api/generate-app-from-url" });
        const routePath = typeof appData?.path === "string" && appData.path.trim() ? appData.path.trim() : null;
        const routeScope = typeof appData?.scope === "string" && appData.scope.trim() ? appData.scope.trim() : null;
        const backendMessage = appData.error || appData.message || "Not found";

        await reportZipGenerationFailure({
          req,
          uid: decoded.uid,
          url: normalizedUrl,
          name,
          reason: "backend_route_not_found",
          statusCode: 404,
          reqId: appResponse.reqId,
          backendUrl: appResponse.url,
          backendStatus: appResponse.status,
          backendMessage,
        }).catch(() => null);

        return NextResponse.json(
          {
            error: "The generation service is temporarily unavailable. Please try again in a bit.",
            code: "BACKEND_ROUTE_NOT_FOUND",
            reqId: appResponse.reqId,
            upstreamStatus,
            scope: routeScope,
            path: routePath,
            details: {
              backendError: backendMessage,
              scope: routeScope,
              path: routePath,
            },
          },
          { status: 404 },
        );
      }

      await releaseFreeScan();
      trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "backend_rejected", route: "/api/generate-app-from-url" });
      await reportZipGenerationFailure({
        req,
        uid: decoded.uid,
        url: normalizedUrl,
        name,
        reason: "backend_rejected_generation",
        statusCode: upstreamStatus >= 400 ? upstreamStatus : 502,
        reqId: appResponse.reqId,
        backendUrl: appResponse.url,
        backendStatus: appResponse.status,
        backendMessage: appData.error || appData.message || `Backend refused app generation (HTTP ${upstreamStatus})`,
        appId: typeof appData?.appId === "string" ? appData.appId.trim() : null,
      }).catch(() => null);
      const siteBlocked = isBlockedSiteScanFailure(appData);
      return NextResponse.json(
        {
          // releaseFreeScan() above already freed the reservation.
          error: siteBlocked
            ? BLOCKED_SITE_SCAN_MESSAGE
            : appData.error ||
              appData.message ||
              `Backend refused app generation (HTTP ${upstreamStatus})`,
          userMessage: siteBlocked ? BLOCKED_SITE_SCAN_MESSAGE : undefined,
          upstreamStatus,
          reqId: appResponse.reqId,
          code: siteBlocked ? "SITE_BLOCKED" : typeof appData.code === "string" ? appData.code : null,
          retryable: appData.retryable === true,
          rescanRecommended: appData.rescanRecommended === true,
          nextAction: appData.rescanRecommended === true ? "rescan_url" : null,
        },
        { status: upstreamStatus >= 400 ? upstreamStatus : 502, headers: appData.code === "ARCHIVE_RESCAN_REQUIRED" ? { "x-observability-skip-status-alert": "1" } : undefined },
      );

    } catch (e: any) {
      await releaseFreeScan();
      trackFunnelEventServer("scan_failed", decoded.uid, { analytics_consent: hasAnalyticsConsent(req), surface: "dashboard", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "request_failed", route: "/api/generate-app-from-url" });
      await reportZipGenerationFailure({
        req,
        uid: decoded.uid,
        url: normalizedUrl,
        name,
        reason: "request_failed",
        statusCode: 502,
        backendMessage: e?.message || "Request failed",
      }).catch(() => null);
      return NextResponse.json(
        { error: e?.message || "Request failed" },
        { status: 502 }
      );
    }
  });
}
