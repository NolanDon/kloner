// app/api/extension/scans/route.ts
//
// Create a scan from a Chrome extension capture.
//
// Flow (spec section 5; the guard lives on the server, never in the
// extension):
//   1. The extension captures the rendered page in the user's own browser,
//      zips it, and uploads the zip straight to the user's own Firebase
//      Storage path (kloner_images/<uid>/extension-captures/<id>.zip).
//      Storage rules already allow the owner to write there.
//   2. The extension POSTs here with only the capture metadata. This route
//      verifies the Firebase ID token, checks the tier and the preview
//      credits, then hands the capture to the backend, which builds the
//      archive from the uploaded zip instead of fetching the URL itself
//      (the URL may be behind a login the backend cannot reach).
//   3. Only when the backend accepts the capture job (202 with
//      captureAccepted: true) is one preview credit consumed and the app
//      document written. A retry with the same captureId reuses the job and
//      never charges twice.
//
// Until the backend capture branch is deployed (Fly), the backend answers
// without captureAccepted and this route fails closed with 503, charging
// nothing. Never call this route's backend step live before that deploy.
import { NextRequest, NextResponse } from "next/server";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { callBackend } from "@/src/lib/callBackend";
import { getAuthoritativeUserTier } from "../../_lib/userTier";
import { getAdminAuth, getAdminDb } from "../../_lib/auth";
import type { UserTier } from "@/src/lib/credits";
import { peekUserCredit, consumeUserCredit } from "../../_lib/credits-server";
import { shouldRequireEarlyGenerationPaywall } from "../../_lib/earlyGenerationGate";
import { reserveFreeFirstScan, consumeFreeFirstScan, releaseFreeFirstScan, getRequestIp, freeScanFailureResponse } from "../../_lib/freeFirstScan";
import { trackFunnelEventServer } from "../../_lib/funnelEvents";
import { accountEventRequestContext } from "../../_lib/accountEvents";
import { hasAnalyticsConsent } from "@/app/api/_lib/analyticsConsent";
import { EXTENSION_SCAN_PREVIEW_COST } from "../../_lib/extension-costs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CAPTURE_BYTES = 10 * 1024 * 1024;
const MAX_URL_CHARS = 2048;

/**
 * Hard refusal list (Ethan security findings, spec section 3), mirrored
 * from extension/src/refusal.ts so a modified extension build still
 * cannot start a scan from a banking, webmail, health, password
 * manager, sign-in, Chrome Web Store, or Kloner billing page. Keep the
 * two lists in sync: edit both or neither. The extension's confirm
 * step for sensitive but allowed pages is popup UX only; the server
 * cannot verify a confirm click, so it does not pretend to. The
 * backend never fetches this URL for extension scans, so no
 * public-URL check applies beyond this list.
 */
const REFUSED_PAGE_RULES: { category: string; reason: string; hosts: string[] }[] = [
  {
    category: "banking",
    reason:
      "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
    hosts: [
      "chase.com", "bankofamerica.com", "wellsfargo.com", "capitalone.com",
      "citi.com", "citibank.com", "usbank.com", "pnc.com", "truist.com",
      "td.com", "rbc.com", "scotiabank.com", "bmo.com", "cibc.com",
      "hsbc.com", "barclays.co.uk", "lloydsbank.com", "natwest.com",
      "santander.com", "paypal.com", "venmo.com", "cash.app",
      "coinbase.com", "robinhood.com", "schwab.com", "fidelity.com",
      "vanguard.com", "etrade.com", "interactivebrokers.com", "wise.com",
      "revolut.com", "dashboard.stripe.com", "checkout.stripe.com",
      "billing.stripe.com", "connect.stripe.com",
    ],
  },
  {
    category: "webmail",
    reason:
      "Kloner will not clone webmail. Your inbox should never leave your browser.",
    hosts: [
      "mail.google.com", "outlook.live.com", "outlook.office.com",
      "outlook.office365.com", "mail.yahoo.com", "mail.proton.me",
      "protonmail.com", "app.fastmail.com", "mail.zoho.com", "mail.aol.com",
    ],
  },
  {
    category: "health",
    reason:
      "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    hosts: [
      "mychart.com", "kaiserpermanente.org", "kp.org", "uhc.com",
      "aetna.com", "cigna.com", "bcbs.com", "anthem.com", "humana.com",
    ],
  },
  {
    category: "password-manager",
    reason:
      "Kloner will not clone password manager pages. Your passwords should never leave your browser.",
    hosts: [
      "1password.com", "lastpass.com", "bitwarden.com", "dashlane.com",
      "nordpass.com", "keepersecurity.com", "pass.proton.me",
    ],
  },
  {
    category: "sign-in",
    reason:
      "Kloner will not clone sign-in pages. Sign in first, then clone the page you land on.",
    hosts: ["accounts.google.com", "login.microsoftonline.com", "appleid.apple.com"],
  },
  {
    category: "chrome-web-store",
    reason: "Chrome Web Store pages cannot be cloned.",
    hosts: ["chromewebstore.google.com"],
  },
];

const REFUSED_PATH_SEGMENTS: { category: string; reason: string; segments: string[] }[] = [
  {
    category: "banking",
    reason:
      "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
    segments: ["online-banking", "onlinebanking", "internet-banking"],
  },
  {
    category: "webmail",
    reason:
      "Kloner will not clone webmail. Your inbox should never leave your browser.",
    segments: ["webmail"],
  },
  {
    category: "health",
    reason:
      "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    segments: ["mychart", "patient-portal", "patientportal"],
  },
];

function hostMatchesDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/** Null when the page may be cloned, otherwise the refusal for the user. */
function refusedPageReason(raw: unknown): { category: string; reason: string } | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_URL_CHARS) {
    return { category: "invalid-url", reason: "This page cannot be cloned." };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { category: "invalid-url", reason: "This page cannot be cloned." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { category: "invalid-url", reason: "This page cannot be cloned." };
  }
  const hostname = parsed.hostname.toLowerCase();
  const labels = hostname.split(".");
  const segments = parsed.pathname
    .toLowerCase()
    .split("/")
    .filter((segment) => segment.length > 0);

  if (
    (hostname === "kloner.app" || hostname === "www.kloner.app") &&
    (segments.includes("billing") || segments.includes("checkout"))
  ) {
    return { category: "kloner-billing", reason: "Kloner billing pages cannot be cloned." };
  }
  for (const rule of REFUSED_PAGE_RULES) {
    if (rule.hosts.some((domain) => hostMatchesDomain(hostname, domain))) {
      return { category: rule.category, reason: rule.reason };
    }
  }
  if (labels.some((label) => label.includes("bank") || label.includes("creditunion"))) {
    return {
      category: "banking",
      reason:
        "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
    };
  }
  if (labels[0] === "mail" || labels[0] === "webmail") {
    return {
      category: "webmail",
      reason:
        "Kloner will not clone webmail. Your inbox should never leave your browser.",
    };
  }
  if (labels.some((label) => label.includes("mychart"))) {
    return {
      category: "health",
      reason:
        "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    };
  }
  if (labels[0] === "vault") {
    return {
      category: "password-manager",
      reason:
        "Kloner will not clone password manager pages. Your passwords should never leave your browser.",
    };
  }
  if (hostMatchesDomain(hostname, "icloud.com") && segments[0] === "mail") {
    return {
      category: "webmail",
      reason:
        "Kloner will not clone webmail. Your inbox should never leave your browser.",
    };
  }
  for (const rule of REFUSED_PATH_SEGMENTS) {
    if (rule.segments.some((segment) => segments.includes(segment))) {
      return { category: rule.category, reason: rule.reason };
    }
  }
  return null;
}

function isSafeUid(uid: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(uid);
}

function isValidCapturePath(uid: string, captureId: string, path: unknown): path is string {
  if (typeof path !== "string") return false;
  return path === `kloner_images/${uid}/extension-captures/${captureId}.zip`;
}

function isValidCaptureId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(value)
  );
}

export async function POST(req: NextRequest) {
  return requireSessionAndMaybeCsrf(req, async ({ req: authedReq, uid }) => {
    let body: any;
    try {
      body = await authedReq.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }

    const url = body?.url;
    const name = typeof body?.name === "string" && body.name.trim()
      ? body.name.trim().slice(0, 120)
      : "Untitled page";
    const captureId = body?.captureId;
    const capturePath = body?.capturePath;
    const captureBytes = body?.captureBytes;

    const refused = refusedPageReason(url);
    if (refused) {
      return NextResponse.json(
        {
          error: refused.reason,
          code: refused.category === "invalid-url" ? "INVALID_URL" : "PAGE_REFUSED",
          category: refused.category,
        },
        { status: 400 },
      );
    }
    if (!isValidCaptureId(captureId) || !isSafeUid(uid)) {
      return NextResponse.json(
        { error: "Invalid capture id.", code: "INVALID_CAPTURE" },
        { status: 400 },
      );
    }
    if (!isValidCapturePath(uid, captureId, capturePath)) {
      return NextResponse.json(
        { error: "Invalid capture location.", code: "INVALID_CAPTURE" },
        { status: 400 },
      );
    }
    if (
      typeof captureBytes !== "number" ||
      !Number.isFinite(captureBytes) ||
      captureBytes <= 0 ||
      captureBytes > MAX_CAPTURE_BYTES
    ) {
      return NextResponse.json(
        { error: "Capture is too large.", code: "CAPTURE_TOO_LARGE" },
        { status: 413 },
      );
    }

    let email = "";
    try {
      const user = await getAdminAuth().getUser(uid);
      email = user.email || "";
    } catch {
      email = "";
    }

    let tier: UserTier;
    try {
      tier = await getAuthoritativeUserTier(uid);
    } catch (e: any) {
      return NextResponse.json(
        { error: e?.message || "Unable to determine subscription tier. Try again shortly." },
        { status: 500 },
      );
    }

    // Option A, same as a web scan: a free account in a Stripe-paid country gets one preview scan
    // before any card ask, consumed only when the capture job is accepted.
    const earlyPaywall = shouldRequireEarlyGenerationPaywall(authedReq);
    let freeScanReservationId: string | null = null;
    if (tier === "free") {
      const reservation = await reserveFreeFirstScan({
        uid,
        country: earlyPaywall.country,
        ip: getRequestIp(authedReq),
        url: typeof url === "string" ? url.trim() : null,
      });
      if (!reservation.ok) {
        const failure = freeScanFailureResponse(reservation.reason);
        if (failure.paywall) {
          trackFunnelEventServer("paywall_viewed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier,
            tier,
            country: earlyPaywall.country,
            trigger: reservation.reason === "already_used" ? "second_scan" : "first_scan_gate",
            reason_class: reservation.reason,
            route: "/api/extension/scans",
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
        await releaseFreeFirstScan({ uid, reservationId: freeScanReservationId });
        freeScanReservationId = null;
      }
    };
    trackFunnelEventServer("scan_started", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier,
      tier,
      country: earlyPaywall.country,
      is_free_first_scan: isFreeFirstScan,
      stage: "extension",
      route: "/api/extension/scans",
    });

    const db = getAdminDb();
    const appsRef = db.collection("kloner_users").doc(uid).collection("kloner_apps");

    // Idempotency: one captureId is one charge. A retry reuses the job.
    let existingDoc: any | null = null;
    try {
      const found = await appsRef.where("captureId", "==", captureId).limit(1).get();
      if (!found.empty) existingDoc = found.docs[0];
    } catch {
      existingDoc = null;
    }
    const existingData = existingDoc?.exists ? ((existingDoc.data() as any) || {}) : null;
    const alreadyCharged = existingData?.extensionCreditsCharged === true;
    const existingAppId =
      typeof existingData?.id === "string" && existingData.id ? existingData.id : "";
    const existingStatus = String(
      existingData?.generationStatus || existingData?.status || "",
    ).toLowerCase();
    const existingFailed = existingStatus === "failed" || existingStatus === "error";
    if (existingDoc && !existingFailed) {
      if (freeScanReservationId) {
        await consumeFreeFirstScan({ uid, reservationId: freeScanReservationId });
        freeScanReservationId = null;
      }
      const peek = await peekUserCredit(uid, tier, "preview").catch(() => null);
      return NextResponse.json(
        {
          message: "Scan already started.",
          status: "processing",
          appId: existingAppId,
          jobId:
            typeof existingData?.generation?.jobId === "string"
              ? existingData.generation.jobId
              : null,
          accepted: true,
          captureAccepted: true,
          remaining: peek ? peek.remaining : null,
          monthlyLimit: peek ? peek.monthlyLimit : null,
          cost: EXTENSION_SCAN_PREVIEW_COST,
        },
        { status: 202 },
      );
    }

    // Hard gate: one preview credit per scan, same cost as a web scan.
    try {
      const peek = await peekUserCredit(uid, tier, "preview");
      if (!isFreeFirstScan && (!peek.ok || (peek.remaining !== null && peek.remaining < EXTENSION_SCAN_PREVIEW_COST))) {
        trackFunnelEventServer("scan_failed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "preview_credits_exhausted", route: "/api/extension/scans" });
        return NextResponse.json(
          {
            error: "Monthly scan limit reached for your plan.",
            code: "PREVIEW_CREDITS_EXHAUSTED",
            reason: "preview_credits_exhausted",
            remaining: peek.remaining,
            kind: "preview",
          },
          { status: 429 },
        );
      }
    } catch {
      trackFunnelEventServer("scan_failed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "credit_check_failed", route: "/api/extension/scans" });
      return NextResponse.json(
        { error: "Unable to check scan credits. Try again shortly." },
        { status: 503 },
      );
    }

    let backendResponse: Awaited<ReturnType<typeof callBackend>>;
    try {
      backendResponse = await callBackend(authedReq, {
        path: "/generate-app-from-url",
        method: "POST",
        body: {
          url: url.trim(),
          name,
          appId: existingAppId || undefined,
          createPreview: true,
          generationType: "nextjs",
          generationFormat: "nextjs",
          capture: {
            storagePath: capturePath,
            bytes: captureBytes,
            captureId,
            source: "extension",
          },
        },
        userCtx: { uid, email, tier, country: earlyPaywall.country },
        timeoutMs: 300000,
        acceptOnTimeout: true,
      });
    } catch (e: any) {
      await releaseFreeScan();
      trackFunnelEventServer("scan_failed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "extension_backend_unreachable", route: "/api/extension/scans" });
      return NextResponse.json(
        { error: e?.message || "Failed to reach the backend generation service." },
        { status: 502 },
      );
    }

    const backendData = (backendResponse.json || {}) as any;
    const backendFailedFetch =
      backendResponse.status === 502 &&
      String(backendData?.error || "") === "Backend fetch failed";
    if (backendFailedFetch) {
      await releaseFreeScan();
      trackFunnelEventServer("scan_failed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "extension_backend_unreachable", route: "/api/extension/scans" });
      return NextResponse.json(
        { error: "Failed to reach the backend generation service.", code: "BACKEND_UNREACHABLE" },
        { status: 502 },
      );
    }

    // The backend must confirm it built the job from the uploaded capture.
    // A backend that predates the capture branch answers 202 without it;
    // that is not an extension scan, so fail closed and charge nothing.
    if (backendResponse.status < 200 || backendResponse.status >= 300) {
      await releaseFreeScan();
      trackFunnelEventServer("scan_failed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "extension_backend_rejected", route: "/api/extension/scans" });
      const upstreamStatus = backendResponse.status || 502;
      return NextResponse.json(
        {
          error:
            backendData.error ||
            backendData.message ||
            `Backend refused app generation (HTTP ${upstreamStatus})`,
          upstreamStatus,
          code: typeof backendData.code === "string" ? backendData.code : null,
          retryable: backendData.retryable === true,
        },
        { status: upstreamStatus >= 400 ? upstreamStatus : 502 },
      );
    }
    if (backendData.captureAccepted !== true) {
      await releaseFreeScan();
      trackFunnelEventServer("scan_failed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "extension_capture_not_deployed", route: "/api/extension/scans" });
      return NextResponse.json(
        {
          error:
            "Extension captures are not enabled on the server yet. Try again once the update is live.",
          code: "EXTENSION_CAPTURE_NOT_DEPLOYED",
        },
        { status: 503 },
      );
    }

    const acceptedAppId =
      typeof backendData.appId === "string" && backendData.appId.trim()
        ? backendData.appId.trim()
        : existingAppId;
    const acceptedJobId =
      typeof backendData.jobId === "string" && backendData.jobId.trim()
        ? backendData.jobId.trim()
        : "";
    if (!acceptedAppId || !acceptedJobId) {
      await releaseFreeScan();
      trackFunnelEventServer("scan_failed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier, tier, country: earlyPaywall.country, is_free_first_scan: isFreeFirstScan, stage: "extension_missing_job_id", route: "/api/extension/scans" });
      return NextResponse.json(
        { error: "App generation started without a job id.", code: "INVALID_ACCEPTED_RESPONSE" },
        { status: 502 },
      );
    }

    // Capture job accepted: the free first scan is now used, exactly once.
    if (freeScanReservationId) {
      await consumeFreeFirstScan({ uid, reservationId: freeScanReservationId });
      freeScanReservationId = null;
    }
    trackFunnelEventServer("scan_completed", uid, { analytics_consent: hasAnalyticsConsent(req), surface: "extension", plan: tier,
      tier,
      country: earlyPaywall.country,
      is_free_first_scan: isFreeFirstScan,
      stage: "extension_accepted",
      route: "/api/extension/scans",
    });

    // Charge one preview credit when the capture job is accepted.
    let remaining: number | null = null;
    let monthlyLimit: number | null = null;
    if (!alreadyCharged) {
      try {
        const consumed = await consumeUserCredit(uid, tier, "preview", { source: "/api/extension/scans", trigger: "extension_scan", ...accountEventRequestContext(req) });
        remaining = consumed.remaining;
        monthlyLimit = consumed.monthlyLimit;
      } catch (err: any) {
        console.warn("consumeUserCredit failed (preview, extension scan)", {
          uid,
          err: err?.message || String(err),
        });
      }
    } else {
      const peek = await peekUserCredit(uid, tier, "preview").catch(() => null);
      remaining = peek ? peek.remaining : null;
      monthlyLimit = peek ? peek.monthlyLimit : null;
    }

    // The scan appears live in the dashboard: the dashboard listens to
    // kloner_apps, and this document carries source "extension".
    try {
      const appRef = appsRef.doc(acceptedAppId);
      await db.runTransaction(async (transaction) => {
        const existingApp = await transaction.get(appRef);
        const now = new Date();
        const existingAppData = existingApp.exists ? ((existingApp.data() as any) || {}) : null;
        transaction.set(
          appRef,
          {
            id: acceptedAppId,
            userId: uid,
            name,
            url: url.trim(),
            sourceUrl: url.trim(),
            source: "extension",
            captureId,
            captureStoragePath: capturePath,
            extensionCreditsCharged: true,
            createdAt: existingAppData?.createdAt || now,
            updatedAt: now,
            ...(!existingApp.exists
              ? {
                  status: "processing",
                  generationStatus: "processing",
                  files: {},
                  generation: {
                    status: "processing",
                    stage: "queued",
                    progress: 0,
                    title: "Adding finishing touches",
                    jobId: acceptedJobId,
                    requestId: backendResponse.reqId || null,
                    errorCode: null,
                    details: null,
                  },
                }
              : {}),
          },
          { merge: true },
        );
      });
    } catch (err: any) {
      return NextResponse.json(
        {
          error: "We accepted the generation job, but failed to save the website record.",
          code: "APP_DOC_WRITE_FAILED",
          reqId: backendResponse.reqId,
          appId: acceptedAppId,
          jobId: acceptedJobId,
        },
        { status: 502 },
      );
    }

    return NextResponse.json(
      {
        message: "App generation started. Check back later.",
        status: "processing",
        appId: acceptedAppId,
        jobId: acceptedJobId,
        accepted: true,
        captureAccepted: true,
        reqId: backendResponse.reqId,
        remaining,
        monthlyLimit,
        cost: EXTENSION_SCAN_PREVIEW_COST,
      },
      { status: 202 },
    );
  });
}
