jest.mock("../../_lib/aiEditCredits", () => ({
    reserveAiEditCredit: jest.fn(async ({requestId}:any)=>({ok:true,status:200,requestId,remaining:10,remainingChanges:4,trialing:true})),
    finalizeAiEditCredit: jest.fn(async()=>({ok:true})),
    attachAiEditCreditJob: jest.fn(async()=>undefined),
    aiEditCreditErrorResponse: jest.fn((r:any)=>r),
    payloadHasAiWrite: jest.fn((p:any)=>Boolean(p?.ops?.length||p?.changedFiles?.length)),
    payloadIsQueued: jest.fn((p:any,s:number)=>s===202||Boolean(p?.jobId||p?.statusUrl)),
    sanitizeCreditRequestId: jest.fn((v:any,f:string)=>typeof v==="string"&&v?v:f),
}));
jest.mock("../../_lib/route-guard", () => ({
    requireSessionAndMaybeCsrf: jest.fn(async (_req: Request, handler: any) => handler({ uid: "user-123", req: _req })),
}));

jest.mock("../../_lib/appBuilderScope", () => ({ assertAppBuilderScope: jest.fn() }));
jest.mock("@/src/lib/callBackend", () => ({ callBackend: jest.fn() }));
jest.mock("@/lib/observability", () => ({ captureAuditEvent: jest.fn() }));
jest.mock("../../_lib/accountEvents", () => ({
    accountEventRequestContext: jest.fn(() => ({ ip: null, userAgent: null, country: null })),
    recordAccountEvent: jest.fn(async () => true),
}));

import { POST } from "./route";
import { callBackend } from "@/src/lib/callBackend";
import { captureAuditEvent } from "@/lib/observability";
import { recordAccountEvent } from "../../_lib/accountEvents";

describe("/api/app-embeddings/agent-v3", () => {
    beforeEach(() => jest.clearAllMocks());

    it("captures backend diagnostics for a no-changes mutation while preserving its response", async () => {
        const backendResponse = {
            ok: false,
            code: "WORKSPACE_AUTONOMY_V3_NO_CHANGES",
            message: "No files changed",
            requestId: "backend-request-1",
            jobId: "job-1",
            failureReason: {
                reasonCode: "MUTATION_TOOL_FAILED_THEN_READ_ONLY_BUDGET_EXHAUSTED",
                detail: "patch_file failed PATCH_ANCHOR_AMBIGUOUS at turn 6; 6 read-only turn(s) after last mutation attempt",
                uid: "user-123", appId: "draftapp_123", jobId: "job-1", requestId: "backend-request-1",
                model: "gemini-3.6-flash", turnCount: 12, maxTurns: 12,
                userRequest: "must never ride along",
                toolOutcome: { lastMutationTool: "patch_file", lastMutationCode: "PATCH_ANCHOR_AMBIGUOUS" },
            },
        };
        (callBackend as jest.Mock).mockResolvedValue({
            status: 422,
            json: backendResponse,
            reqId: "proxy-request-1",
        });

        const response = await POST(new Request("http://localhost/api/app-embeddings/agent-v3", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                appId: "draftapp_123",
                query: "Rename it to TSA holding group",
                currentPath: "public/index.html",
            }),
        }) as any);

        expect(response.status).toBe(422);
        const payload = await response.json();
        expect(payload).toEqual(expect.objectContaining({code:"WORKSPACE_AUTONOMY_V3_NO_CHANGES",jobId:"job-1"}));
        expect(payload.failureReason).toBeUndefined();
        expect(captureAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
            action: "app_embeddings_agent_v3_no_changes",
            requestId: "proxy-request-1",
            extra: expect.objectContaining({
                appId: "draftapp_123",
                backendRequestId: "backend-request-1",
                jobId: "job-1",
                reasonCode: "MUTATION_TOOL_FAILED_THEN_READ_ONLY_BUDGET_EXHAUSTED",
                model: "gemini-3.6-flash",
                turnCount: 12,
                lastMutationCode: "PATCH_ANCHOR_AMBIGUOUS",
            }),
        }));
        const auditExtra = (captureAuditEvent as jest.Mock).mock.calls[0][0].extra;
        expect(auditExtra.userRequest).toBeUndefined();
        expect(auditExtra.debug).toBeUndefined();
        expect(recordAccountEvent).toHaveBeenCalledWith(expect.objectContaining({
            event: "ai_edit_failed",
            appId: "draftapp_123",
            jobId: "job-1",
            dedupeKey: "job-1",
            reasonCode: "MUTATION_TOOL_FAILED_THEN_READ_ONLY_BUDGET_EXHAUSTED",
            turnCount: 12,
            maxTurns: 12,
            lastMutationTool: "patch_file",
            lastMutationCode: "PATCH_ANCHOR_AMBIGUOUS",
        }));
    });

    it("does not capture unrelated backend errors", async () => {
        (callBackend as jest.Mock).mockResolvedValue({ status: 503, json: { code: "BACKEND_BUSY" }, reqId: "req-2" });
        const response = await POST(new Request("http://localhost/api/app-embeddings/agent-v3", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ appId: "draftapp_123", query: "Rename it" }),
        }) as any);

        expect(response.status).toBe(503);
        expect(captureAuditEvent).not.toHaveBeenCalled();
    });
});
