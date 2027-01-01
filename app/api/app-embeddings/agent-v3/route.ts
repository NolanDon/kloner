import { NextRequest, NextResponse } from "next/server";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { assertAppBuilderScope } from "../../_lib/appBuilderScope";
import { callBackend } from "@/src/lib/callBackend";
import { normalizeAgentImages } from "@/src/lib/agentAttachments";
import { normalizeAgentLanguage } from "@/src/lib/agentLanguage";
import { captureAuditEvent } from "@/lib/observability";
import { reserveAiEditCredit, finalizeAiEditCredit, aiEditCreditErrorResponse, payloadHasAiWrite, payloadIsQueued, sanitizeCreditRequestId, attachAiEditCreditJob } from "../../_lib/aiEditCredits";
import { accountEventRequestContext, recordAccountEvent } from "../../_lib/accountEvents";
import { randomUUID } from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const asString = (value: unknown, max = 10_000) => {
    const text = typeof value === "string" ? value.trim() : "";
    return text ? text.slice(0, max) : "";
};

/**
 * Internal no-write failure diagnostics from the backend. Allowlisted and
 * content-free (ids, model, turn counts, tool outcome); never forwarded to
 * the user response.
 */
function sanitizeFailureReason(value: unknown) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    const reasonCode = asString(raw.reasonCode, 96);
    if (!reasonCode) return null;
    const tool = raw.toolOutcome && typeof raw.toolOutcome === "object" && !Array.isArray(raw.toolOutcome)
        ? raw.toolOutcome as Record<string, unknown> : {};
    const num = (v: unknown) => Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : null;
    return {
        reasonCode,
        detail: asString(raw.detail, 400) || null,
        jobId: asString(raw.jobId, 128) || null,
        requestId: asString(raw.requestId, 128) || null,
        model: asString(raw.model, 120) || null,
        turnCount: num(raw.turnCount),
        maxTurns: num(raw.maxTurns),
        lastMutationTool: asString(tool.lastMutationTool, 64) || null,
        lastMutationCode: asString(tool.lastMutationCode, 80) || null,
    };
}

export async function POST(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req: authedReq }) => {
        const body = await authedReq.json().catch(() => ({} as Record<string, unknown>));
        const appId = asString(body.appId, 200);
        const query = asString(body.query ?? body.requestText, 10_000);
        if (!appId || !query) return NextResponse.json({ error: "Missing appId or query" }, { status: 400 });
        assertAppBuilderScope(authedReq, uid, appId);
        const creditRequestId = sanitizeCreditRequestId(body.creditRequestId ?? authedReq.headers.get("x-request-id"), randomUUID());
        const explicitAsk = [body.chatMode, body.requestIntent, body.mode].some((v:any)=>String(v||"").toLowerCase()==="ask");
        const reservation = explicitAsk ? null : await reserveAiEditCredit({ uid, requestId: creditRequestId, source: "/api/app-embeddings/agent-v3", appId });
        if (reservation && !reservation.ok) return NextResponse.json(aiEditCreditErrorResponse(reservation), { status: reservation.status, headers: { "x-observability-skip-status-alert": "1" } });

        const result = await callBackend(authedReq, {
            path: "/app-embeddings/agent-v3",
            method: "POST",
            timeoutMs: 15_000,
            userCtx: { uid },
            body: {
                appId,
                query,
                requestText: query,
                responseLanguage: normalizeAgentLanguage(body.responseLanguage) || "en",
                currentPath: asString(body.currentPath, 500) || null,
                selectedFiles: Array.isArray(body.selectedFiles) ? body.selectedFiles.slice(0, 20) : [],
                attachments: normalizeAgentImages(body.attachments),
                creditRequestId,
                paletteChangeId: asString(body.paletteChangeId, 80) || null,
                repairContext: body.repairContext && typeof body.repairContext === "object" ? body.repairContext : null,
                conversationHistory: Array.isArray(body.conversationHistory)
                    ? body.conversationHistory
                        .slice(-12)
                        .map((entry: unknown) => {
                            const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
                            return {
                                role: item.role === "assistant" ? "assistant" : "user",
                                content: asString(item.content, 2_400),
                            };
                        })
                        .filter((entry: { content: string }) => entry.content.length > 0)
                    : [],
            },
        });

        // The backend owns the agent and workspace implementation. Persist its
        // no-change diagnostics here so an unsuccessful agent turn can be
        // investigated even when the backend only emits a Slack alert.
        const backendPayload = result.json && typeof result.json === "object"
            ? result.json as Record<string, unknown>
            : {};
        const backendCode = asString(backendPayload.code, 160);
        const failureReason = sanitizeFailureReason(backendPayload.failureReason);
        if (result.status === 422 && backendCode === "WORKSPACE_AUTONOMY_V3_NO_CHANGES") {
            void captureAuditEvent({
                source: "internal",
                severity: "warning",
                statusCode: result.status,
                route: "/api/app-embeddings/agent-v3",
                method: "POST",
                action: "app_embeddings_agent_v3_no_changes",
                userId: uid,
                requestId: result.reqId || undefined,
                message: "Workspace autonomy agent returned no file changes for a requested mutation.",
                service: "app-embeddings-agent-v3-proxy",
                tags: ["app-embeddings", "agent-v3", "no-changes"],
                extra: {
                    appId,
                    backendCode,
                    backendRequestId: asString(backendPayload.requestId, 200) || result.reqId || null,
                    jobId: failureReason?.jobId || asString(backendPayload.jobId, 200) || null,
                    reasonCode: failureReason?.reasonCode || null,
                    failureDetail: failureReason?.detail || null,
                    model: failureReason?.model || null,
                    turnCount: failureReason?.turnCount ?? null,
                    maxTurns: failureReason?.maxTurns ?? null,
                    lastMutationTool: failureReason?.lastMutationTool || null,
                    lastMutationCode: failureReason?.lastMutationCode || null,
                },
            });
            // Synchronous failures only; async job failures are recorded by
            // the backend, which dedupes on the same jobId key.
            await recordAccountEvent({
                uid,
                event: "ai_edit_failed",
                source: "/api/app-embeddings/agent-v3",
                appId,
                outcome: "no_write",
                jobId: failureReason?.jobId || asString(backendPayload.jobId, 200) || null,
                requestId: failureReason?.requestId || result.reqId || null,
                dedupeKey: failureReason?.jobId || failureReason?.requestId || result.reqId || null,
                reasonCode: failureReason?.reasonCode || backendCode,
                failureDetail: failureReason?.detail || null,
                model: failureReason?.model || null,
                turnCount: failureReason?.turnCount ?? null,
                maxTurns: failureReason?.maxTurns ?? null,
                lastMutationTool: failureReason?.lastMutationTool || null,
                lastMutationCode: failureReason?.lastMutationCode || null,
                ...accountEventRequestContext(authedReq),
            });
        }
        // Internal diagnostics never ride back to the user.
        const { failureReason: _internalFailureReason, ...publicBackendPayload } = backendPayload as Record<string, unknown>;
        const queued = payloadIsQueued(backendPayload, result.status);
        if (reservation && queued) await attachAiEditCreditJob(uid, creditRequestId, (backendPayload as any)?.jobId || (backendPayload as any)?.job?.jobId || null);
        const wrote = result.status >= 200 && result.status < 300 && payloadHasAiWrite(backendPayload);
        if (reservation && !queued) await finalizeAiEditCredit({ uid, requestId: creditRequestId, outcome: wrote ? "committed" : "refunded", reason: wrote ? "write" : `backend_${result.status}_no_write` });
        return NextResponse.json({ ...(publicBackendPayload as any), requestId: creditRequestId, creditReservationId: creditRequestId, credits: reservation ? { remaining: reservation.remaining, remainingChanges: reservation.remainingChanges, trialing: reservation.trialing } : null }, { status: result.status });
    });
}
