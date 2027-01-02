import { NextRequest, NextResponse } from "next/server";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { callBackend } from "@/src/lib/callBackend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Editor-open wake: starts one edit-plan worker ahead of the first edit.
// No credits are reserved and no job is created.
export async function POST(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req: authedReq }) => {
        const body = await authedReq.json().catch(() => ({} as any));
        const appId = typeof body?.appId === "string" ? body.appId.trim().slice(0, 200) : "";
        if (!appId) return NextResponse.json({ error: "Missing appId" }, { status: 400 });
        // No app-scope cookie yet at editor open; session auth plus backend rate limit gate this.
        const result = await callBackend(authedReq, {
            path: "/app-embeddings/wake",
            method: "POST",
            timeoutMs: 10_000,
            userCtx: { uid },
            body: { appId },
        }).catch(() => null);
        return NextResponse.json(
            { ok: Boolean(result && result.status < 400), status: result?.status ?? 0 },
            { status: 202, headers: { "x-observability-skip-status-alert": "1" } },
        );
    });
}
