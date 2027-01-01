import { NextRequest, NextResponse } from "next/server";
import { requireSessionAndMaybeCsrf } from "../../../../_lib/route-guard";
import { callBackend } from "@/src/lib/callBackend";
import { finalizeAiEditCredit, finalizeAiEditCreditByJob, payloadHasAiWrite } from "../../../../_lib/aiEditCredits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function asString(value: unknown, max = 10_000): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return "";
    return text.length <= max ? text : text.slice(0, max);
}

export async function GET(req: NextRequest, context: { params: Promise<{ jobId?: string }> }) {
    return requireSessionAndMaybeCsrf(
        req,
        async ({ uid, req: authedReq }) => {
            const params = await context.params;
            const jobId = asString(params?.jobId, 200);
            if (!jobId) {
                return NextResponse.json({ error: "Missing jobId" }, { status: 400 });
            }

            const result = await callBackend(authedReq, {
                path: `/app-embeddings/jobs/${encodeURIComponent(jobId)}`,
                method: "GET",
                timeoutMs: 15_000,
                userCtx: { uid },
            });

            const payload:any = result.json || {};
            const jobStatus = String(payload.status || payload.job?.status || "").toLowerCase();
            const creditRequestId = typeof payload.creditRequestId === "string" ? payload.creditRequestId : typeof payload.creditReservationId === "string" ? payload.creditReservationId : typeof payload.requestId === "string" ? payload.requestId : "";
            if (["completed","complete","succeeded","success","failed","error","cancelled","canceled","expired"].includes(jobStatus)) {
                const wroteByJob = ["completed","complete","succeeded","success"].includes(jobStatus) && payloadHasAiWrite(payload);
                await finalizeAiEditCreditByJob({ uid, jobId, outcome: wroteByJob ? "committed" : "refunded", reason: wroteByJob ? "job_write" : `job_${jobStatus}_no_write` });
            }
            if (creditRequestId && ["completed","complete","succeeded","success","failed","error","cancelled","canceled","expired"].includes(jobStatus)) {
                const wrote = ["completed","complete","succeeded","success"].includes(jobStatus) && payloadHasAiWrite(payload);
                await finalizeAiEditCredit({ uid, requestId: creditRequestId, outcome: wrote ? "committed" : "refunded", reason: wrote ? "job_write" : `job_${jobStatus}_no_write` });
            }
            return NextResponse.json(result.json, { status: result.status });
        },
        { methods: ["GET"] },
    );
}