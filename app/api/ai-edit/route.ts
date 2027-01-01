// app/api/ai-edit/route.ts
//
// THIN PROXY (board item 73, don's order Dec 3 06:12 CST)
//
// The AI edit work moved to the Fly backend (NolanDon/backend.tracksitechanges.io,
// POST/GET /api/v1/ai-edit). This route only verifies the session, resolves the
// tier authoritatively, and forwards the call with an HMAC-signed userCtx.
// No Gemini call, credit logic, or Firestore write runs in Vercel anymore.
//
// DRAFT: replaces app/api/ai-edit/route.ts (1,858 lines) in the Kloner repo.
// Do NOT deploy until the Fly route is deployed (don runs `fly deploy`):
// until then the backend answers 404 and every editor AI edit fails.
//
// Pattern copied from app/api/private/generate/route.ts (the other
// callBackend proxy): same session guard, same tier lookup, same signed
// userCtx, backend JSON + status passed through verbatim.

import { NextRequest, NextResponse } from "next/server";
import { callBackend } from "@/src/lib/callBackend";
import { getAdminAuth, verifySession } from "../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../_lib/route-guard";
import { getAuthoritativeUserTier } from "../_lib/userTier";
import type { UserTier } from "@/src/lib/credits";
import { reserveAiEditCredit, finalizeAiEditCredit, aiEditCreditErrorResponse, payloadHasAiWrite, sanitizeCreditRequestId } from "../_lib/aiEditCredits";
import { randomUUID } from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

// A Gemini edit can take well over Vercel's 30s default for API routes
// (vercel.json sets maxDuration 30 for app/api/**). The backend gets 120s,
// so give the proxy headroom past that: Vercel must never kill a live edit
// mid-flight while Fly is still working on it. Same 300s value other long
// routes in this repo already use.
export const maxDuration = 300;

// Matches the Fly route's Gemini + Firestore budget. The default 15s
// callBackend timeout is far too short for a model edit call.
const BACKEND_TIMEOUT_MS = 120_000;

// Same caps the old route used (SEC-2026-12-04-01, Ethan Dec 4): the old
// route capped the page HTML at 1,000,000 chars and the user prompt at
// 10,000 chars. The proxy forwarded the body verbatim, so the only ceiling
// was Vercel's ~4.5 MB platform body limit and an oversized edit reached
// Fly and the model. Reject oversized input here, before it is forwarded.
// Fly still truncates prompts server-side as a backstop.
const MAX_HTML_CHARS = 1_000_000;
const MAX_USER_PROMPT_CHARS = 10_000;

type BackendResult = Awaited<ReturnType<typeof callBackend>>;

function jsonNoStatusAlert(body: unknown, init: { status: number; headers?: Record<string, string> }) {
    return NextResponse.json(body, {
        ...init,
        headers: {
            ...(init.headers || {}),
            "x-observability-skip-status-alert": "1",
        },
    });
}

// Pass the backend's JSON and status through untouched: the editor reads
// `error` / `meta` / `suggestions` / `requestId` / `debug` exactly as the
// Fly controller returns them, with the same status codes as the old route.
function passthrough(r: BackendResult) {
    const headers: Record<string, string> = {
        "cache-control": "no-store",
        "x-request-id": r.reqId,
    };
    // Routine 4xx from Fly (bad input, no credits, no change, safety block)
    // are normal editor outcomes, not alerts. Fly already alerts on real
    // provider failures, so keep the route-guard's generic Slack alert off
    // them. 5xx still alert from Vercel: a dead or broken backend is worth
    // one alert.
    if (r.status < 500) headers["x-observability-skip-status-alert"] = "1";
    return NextResponse.json(r.json, { status: r.status, headers });
}

// Best-effort email for the signed userCtx. Fly reads the email from the
// user doc as its fallback (see resolveTierAndEmail in the Fly controller),
// so an empty string here loses nothing; it only skips the signed copy.
async function resolveEmail(req: NextRequest, uid: string): Promise<string> {
    try {
        const decoded = await verifySession(req);
        if (typeof decoded?.email === "string" && decoded.email) return decoded.email;
    } catch {
        // Bearer-only session: no session cookie to verify.
    }
    try {
        const user = await getAdminAuth().getUser(uid);
        return user.email || "";
    } catch {
        return "";
    }
}

// Same failure shape as the /api/private/generate proxy: a tier lookup
// failure is a retryable 500, not a silent drop to free (the old route
// defaulted to free on read failure, which 402'd paying users on a
// transient Stripe/Firestore blip).
async function resolveTier(uid: string): Promise<UserTier | NextResponse> {
    try {
        return await getAuthoritativeUserTier(uid);
    } catch (e: any) {
        return jsonNoStatusAlert(
            { error: e?.message || "Unable to determine subscription tier. Try again shortly." },
            { status: 500 }
        );
    }
}

async function handlePost(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req }) => {
        const tierOrError = await resolveTier(uid);
        if (tierOrError instanceof NextResponse) return tierOrError;
        const email = await resolveEmail(req, uid);

        // Invalid JSON falls through as an empty body; Fly answers with its
        // 400 "renderId and html are required" validation error.
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

        // SEC-2026-12-04-01: reject oversized input before it is forwarded.
        // A 413 is a routine client-input outcome, not an alert.
        const html = body.html;
        if (typeof html === "string" && html.length > MAX_HTML_CHARS) {
            return jsonNoStatusAlert(
                { error: "That page is too large to edit. Try a smaller page." },
                { status: 413 }
            );
        }
        const prompt = body.userPrompt ?? body.prompt;
        if (typeof prompt === "string" && prompt.length > MAX_USER_PROMPT_CHARS) {
            return jsonNoStatusAlert(
                { error: "That edit request is too long. Keep it under 10,000 characters." },
                { status: 413 }
            );
        }

        const creditRequestId = sanitizeCreditRequestId((body as any)?.creditRequestId ?? req.headers.get("x-request-id"), randomUUID());
        const reservation = await reserveAiEditCredit({ uid, requestId: creditRequestId, source: "/api/ai-edit", appId: typeof (body as any)?.appId === "string" ? (body as any).appId : null, tier: tierOrError });
        if (!reservation.ok) return jsonNoStatusAlert(aiEditCreditErrorResponse(reservation), { status: reservation.status });
        const r = await callBackend(req, {
            path: "/ai-edit",
            method: "POST",
            body: { ...body, creditRequestId },
            timeoutMs: BACKEND_TIMEOUT_MS,
            userCtx: { uid, email, tier: tierOrError },
        });
        const wrote = r.status >= 200 && r.status < 300 && payloadHasAiWrite(r.json);
        await finalizeAiEditCredit({ uid, requestId: creditRequestId, outcome: wrote ? "committed" : "refunded", reason: wrote ? "write" : `backend_${r.status}_no_write` });
        return passthrough({ ...r, json: { ...(r.json as any), requestId: creditRequestId, creditReservationId: creditRequestId } });
    });
}

async function handleGet(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req }) => {
        const tierOrError = await resolveTier(uid);
        if (tierOrError instanceof NextResponse) return tierOrError;
        const email = await resolveEmail(req, uid);

        const query: Record<string, string> = {};
        new URL(req.url).searchParams.forEach((value, key) => {
            query[key] = value;
        });

        const r = await callBackend(req, {
            path: "/ai-edit",
            method: "GET",
            query,
            timeoutMs: BACKEND_TIMEOUT_MS,
            userCtx: { uid, email, tier: tierOrError },
        });
        return passthrough(r);
    });
}

export async function POST(req: NextRequest) {
    return handlePost(req);
}

export async function GET(req: NextRequest) {
    return handleGet(req);
}
