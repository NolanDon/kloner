// app/api/ai-edit/route.test.ts
//
// Regression tests for SEC-2026-12-04-01 (Ethan, Dec 4): the thin Fly proxy
// (commit 1d48dc40) forwarded the edit body with no size check, so an
// oversized edit reached Fly and the model. The fix (commit 765c65bc)
// rejects oversized html / userPrompt with a 413 before callBackend.
// These tests pin that behavior: the caps must stay in the proxy even
// though the old 1,858-line route that carried them is gone.

export {};

jest.mock("next/server", () => {
    // NextResponse must be a real class: route.ts uses
    // `tierOrError instanceof NextResponse`, which throws when the mock
    // is a plain object.
    class NextResponse {
        status: number;
        _body: any;
        constructor(body: any, init?: { status?: number }) {
            this._body = body;
            this.status = init?.status ?? 200;
        }
        static json(body: any, init?: { status?: number }) {
            return new NextResponse(body, init);
        }
        async json() {
            return this._body;
        }
    }
    return {
        __esModule: true,
        NextResponse,
    };
});

const mockCallBackend = jest.fn(async (_req: any, _opts: any) => ({
    status: 200,
    json: { ok: true },
    reqId: "req-test",
}));

jest.mock("@/src/lib/callBackend", () => {
    return {
        __esModule: true,
        callBackend: (req: any, opts: any) => mockCallBackend(req, opts),
    };
});

const mockVerifySession = jest.fn(async (_req: any) => ({ email: "test@example.com" }));

jest.mock("../_lib/auth", () => {
    return {
        __esModule: true,
        getAdminAuth: () => ({
            getUser: async () => ({ email: "test@example.com" }),
        }),
        verifySession: (req: any) => mockVerifySession(req),
    };
});

jest.mock("../_lib/route-guard", () => {
    return {
        __esModule: true,
        requireSessionAndMaybeCsrf: async (req: any, handler: any) =>
            handler({ uid: "uid_1", req }),
    };
});

const mockGetAuthoritativeUserTier = jest.fn(async (_uid: string) => "pro");

jest.mock("../_lib/userTier", () => {
    return {
        __esModule: true,
        getAuthoritativeUserTier: (uid: string) => mockGetAuthoritativeUserTier(uid),
    };
});

jest.mock("../_lib/aiEditCredits", () => ({
    reserveAiEditCredit: jest.fn(async ({requestId}:any)=>({ok:true,status:200,requestId,remaining:10,remainingChanges:4,trialing:true})),
    finalizeAiEditCredit: jest.fn(async()=>({ok:true})),
    aiEditCreditErrorResponse: jest.fn((r:any)=>r),
    payloadHasAiWrite: jest.fn(()=>true),
    sanitizeCreditRequestId: jest.fn((v:any,f:string)=>typeof v==="string"&&v?v:f),
}));
function postReq(body: Record<string, unknown>) {
    return {
        json: async () => body,
        headers: { get: () => null },
    } as any;
}

describe("POST /api/ai-edit size caps (SEC-2026-12-04-01)", () => {
    beforeEach(() => {
        mockCallBackend.mockClear();
        mockVerifySession.mockClear();
        mockGetAuthoritativeUserTier.mockClear();
        jest.resetModules();
    });

    it("rejects html over 1,000,000 chars with 413 and never calls the backend", async () => {
        const { POST } = await import("./route");
        const res: any = await POST(
            postReq({ renderId: "r1", html: "x".repeat(1_000_001), userPrompt: "hi" })
        );
        const body = await res.json();

        expect(res.status).toBe(413);
        expect(body.error).toMatch(/too large/i);
        expect(mockCallBackend).not.toHaveBeenCalled();
    });

    it("rejects userPrompt over 10,000 chars with 413 and never calls the backend", async () => {
        const { POST } = await import("./route");
        const res: any = await POST(
            postReq({ renderId: "r1", html: "<p>hi</p>", userPrompt: "y".repeat(10_001) })
        );
        const body = await res.json();

        expect(res.status).toBe(413);
        expect(body.error).toMatch(/too long/i);
        expect(mockCallBackend).not.toHaveBeenCalled();
    });

    it("rejects an oversized prompt under the legacy `prompt` key too", async () => {
        const { POST } = await import("./route");
        const res: any = await POST(
            postReq({ renderId: "r1", html: "<p>hi</p>", prompt: "y".repeat(10_001) })
        );

        expect(res.status).toBe(413);
        expect(mockCallBackend).not.toHaveBeenCalled();
    });

    it("forwards a body exactly at both caps", async () => {
        const { POST } = await import("./route");
        const res: any = await POST(
            postReq({
                renderId: "r1",
                html: "x".repeat(1_000_000),
                userPrompt: "y".repeat(10_000),
            })
        );
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.ok).toBe(true);
        expect(mockCallBackend).toHaveBeenCalledTimes(1);
        expect(mockCallBackend.mock.calls[0][1].path).toBe("/ai-edit");
    });

    it("forwards a normal small edit to the backend", async () => {
        const { POST } = await import("./route");
        const res: any = await POST(
            postReq({ renderId: "r1", html: "<p>hi</p>", userPrompt: "make it blue" })
        );
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.ok).toBe(true);
        expect(mockCallBackend).toHaveBeenCalledTimes(1);
    });
});
