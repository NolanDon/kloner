// app/api/apps/[appId]/refetch-assets/route.ts
//
// Card 265: thin proxy to the Fly backend (POST /api/v1/apps/:appId/refetch-assets).
// The editor's missing-files note sends the failed-file URLs it observed; this
// route only verifies the session and the app-builder scope and forwards the
// call with a signed userCtx. No file work runs in Vercel.
//
// Pattern copied from app/api/ai-edit/route.ts: same session guard, same
// signed userCtx, backend JSON + status passed through verbatim.
//
// Do NOT deploy until the Fly route is deployed (don runs `fly deploy`):
// until then the backend answers 404 and the re-fetch button fails.
import { NextRequest, NextResponse } from "next/server";
import { callBackend } from "@/src/lib/callBackend";
import { requireSessionAndMaybeCsrf } from "@/app/api/_lib/route-guard";
import { assertAppBuilderScope } from "@/app/api/_lib/appBuilderScope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

// A re-fetch runs a hydration pass plus per-file fetches on the backend, so
// give the proxy headroom past the backend's own budget. Same 300s value
// other long routes in this repo already use.
export const maxDuration = 300;

const BACKEND_TIMEOUT_MS = 120_000;
const MAX_URLS = 20;

type BackendResult = Awaited<ReturnType<typeof callBackend>>;

function passthrough(r: BackendResult) {
    const headers: Record<string, string> = {
        "cache-control": "no-store",
        "x-request-id": r.reqId,
    };
    // Routine 4xx from Fly (bad input, no archive, app still processing)
    // are normal editor outcomes, not alerts. 5xx still alert from Vercel:
    // a dead or broken backend is worth one alert.
    if (r.status < 500) headers["x-observability-skip-status-alert"] = "1";
    return NextResponse.json(r.json, { status: r.status, headers });
}

// The failed-file URLs are internal evidence, never shown to the user. Keep
// the forwarded list small and http(s)-only; the backend re-validates.
function sanitizeUrls(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of value) {
        const raw = String(entry || "").trim();
        if (!raw || seen.has(raw)) continue;
        let parsed: URL;
        try {
            parsed = new URL(raw);
        } catch {
            continue;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
        seen.add(raw);
        out.push(parsed.toString());
        if (out.length >= MAX_URLS) break;
    }
    return out;
}

export async function POST(req: NextRequest, { params }: any) {
    return requireSessionAndMaybeCsrf(
        req,
        async ({ uid, req: authedReq }) => {
            const appId = String((await Promise.resolve(params))?.appId || "").trim();
            if (!appId) {
                return NextResponse.json({ ok: false, error: "Missing appId" }, { status: 400 });
            }
            assertAppBuilderScope(authedReq, uid, appId);

            const body = await authedReq.json().catch(() => null);
            const urls = sanitizeUrls(body?.urls);
            if (urls.length === 0) {
                return NextResponse.json({ ok: false, error: "Missing urls" }, { status: 400 });
            }

            const r = await callBackend(req, {
                path: `/apps/${encodeURIComponent(appId)}/refetch-assets`,
                method: "POST",
                body: { urls },
                timeoutMs: BACKEND_TIMEOUT_MS,
                userCtx: { uid },
            });
            return passthrough(r);
        },
        { csrf: true, methods: ["POST"] },
    );
}
