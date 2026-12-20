// app/api/support/chat/route.model-failure.test.ts
// Gemini failure handling: per-attempt timeout, one retry on transient
// (429/5xx/timeout/network) only, support.chat.model_failed logging with
// status/model/attempts, and a docs-snippet fallback (never "Something
// failed"). Safety refusal behavior unchanged.
export {};

const mockCaptureException: jest.Mock = jest.fn(async () => ({ delivered: true }));
const mockSendMessage: jest.Mock = jest.fn();
const mockEmbedContent: jest.Mock = jest.fn(async () => ({
    embedding: { values: [1, 0] },
}));
let mockFakeDb: any = null;

jest.mock("next/server", () => ({
    __esModule: true,
    NextResponse: {
        json: (body: any, init?: { status?: number }) => ({
            status: init?.status ?? 200,
            async json() {
                return body;
            },
        }),
    },
}));

jest.mock("../../_lib/route-guard", () => ({
    __esModule: true,
    requireSessionAndMaybeCsrf: async (_req: Request, handler: any) =>
        handler({ uid: "user-123", req: _req }),
    getClientIp: () => "127.0.0.1",
}));

jest.mock("../../_lib/auth", () => ({
    __esModule: true,
    getAdminDb: () => mockFakeDb,
}));

jest.mock("@/lib/observability", () => ({
    __esModule: true,
    captureCriticalEvent: jest.fn(async () => ({ delivered: true })),
    captureException: (...args: any[]) => mockCaptureException(...args),
}));

jest.mock("@/src/lib/supportRag", () => ({
    __esModule: true,
    buildSupportPolicyContext: () => "",
    detectSupportEscalation: () => ({ escalate: false, reason: null }),
}));

jest.mock("@/app/api/_lib/supportChatAbuse", () => ({
    __esModule: true,
    checkSupportChatAccount: async () => "passed",
}));

jest.mock("@google/generative-ai", () => ({
    __esModule: true,
    GoogleGenerativeAI: jest.fn(() => ({
        getGenerativeModel: () => ({
            embedContent: (...args: any[]) => mockEmbedContent(...args),
            startChat: () => ({
                sendMessage: (...args: any[]) => mockSendMessage(...args),
            }),
        }),
    })),
}));

jest.mock("firebase-admin", () => {
    class FakeTimestamp {
        ms: number;
        constructor(ms: number) {
            this.ms = ms;
        }
        static now() {
            return new FakeTimestamp(Date.now());
        }
        static fromMillis(ms: number) {
            return new FakeTimestamp(ms);
        }
        toDate() {
            return new Date(this.ms);
        }
        toMillis() {
            return this.ms;
        }
    }
    return {
        __esModule: true,
        default: {
            firestore: {
                Timestamp: FakeTimestamp,
                FieldValue: { delete: () => ({ __op: "delete" }) },
            },
        },
    };
});

function tsLike(ms: number) {
    return { toDate: () => new Date(ms), toMillis: () => ms };
}

function makeFakeDb(supportDocs: any[]) {
    const now = Date.now();
    const chatData: any = {
        userId: "user-123",
        status: "open",
        mode: "ai",
        lastActivityAt: tsLike(now),
        updatedAt: tsLike(now),
    };
    const inboxData: any = {};
    const messages: any[] = [
        { id: "m1", sender: "user", text: "how do I deploy my site", createdAt: tsLike(now - 1000) },
    ];
    let msgAdds = 0;

    const messagesCollection: any = {
        add: async (data: any) => {
            msgAdds += 1;
            const id = `msg_new_${msgAdds}`;
            messages.push({ id, ...data });
            return { id };
        },
        orderBy: () => ({
            limit: (n: number) => ({
                get: async () => ({
                    docs: messages.slice(0, n).map((m) => ({
                        id: m.id,
                        data: () => ({ sender: m.sender, text: m.text, createdAt: m.createdAt }),
                    })),
                }),
            }),
        }),
    };

    const chatRef: any = {
        id: "chat-1",
        get: async () => ({ exists: true, data: () => ({ ...chatData }) }),
        set: async (data: any) => Object.assign(chatData, data),
        collection: () => messagesCollection,
    };

    return {
        __state: { chatData, inboxData },
        collection: (name: string) => {
            if (name === "support_chats") return { doc: () => chatRef };
            if (name === "support_inbox") {
                return { doc: () => ({ set: async (data: any) => Object.assign(inboxData, data) }) };
            }
            if (name === "support_doc") {
                return {
                    get: async () => ({
                        docs: supportDocs.map((d) => ({ id: d.id, data: () => d })),
                    }),
                };
            }
            throw new Error(`unexpected collection ${name}`);
        },
    };
}

const DEPLOY_DOC = {
    id: "deploy",
    text: "To deploy your site, connect Vercel and click deploy.",
};

function geminiHttpError(status: number, message: string) {
    const err = new Error(
        `Error fetching from https://example.invalid/v1beta/models/x:generateContent: [${status} Error] ${message}`,
    ) as Error & { status: number };
    err.name = "GoogleGenerativeAIFetchError";
    err.status = status;
    return err;
}

describe("POST /api/support/chat Gemini failure handling", () => {
    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        process.env.GEMINI_API_KEY = "test-key";
        mockCaptureException.mockResolvedValue({ delivered: true });
        mockEmbedContent.mockResolvedValue({ embedding: { values: [1, 0] } });
        jest.spyOn(console, "error").mockImplementation(() => {});
        jest.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    async function post(text = "how do I deploy my site") {
        const { POST } = await import("./route");
        const res = await POST(
            new Request("http://localhost/api/support/chat", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ chatId: "chat-1", text }),
            }) as any,
        );
        return { res, body: await res.json() };
    }

    function aiText(body: any): string {
        return body.messages.find((m: any) => m.sender === "ai")?.text ?? "";
    }

    it("retries once on a transient 503, with a per-attempt timeout", async () => {
        mockFakeDb = makeFakeDb([DEPLOY_DOC]);
        mockSendMessage
            .mockRejectedValueOnce(geminiHttpError(503, "service unavailable"))
            .mockResolvedValueOnce({ response: { text: () => "AI reply here" } });

        const { res, body } = await post();

        expect(res.status).toBe(200);
        expect(aiText(body)).toBe("AI reply here");
        expect(mockSendMessage).toHaveBeenCalledTimes(2);
        expect(mockSendMessage).toHaveBeenCalledWith("", { timeout: 15_000 });
        expect(mockCaptureException).not.toHaveBeenCalled();
    });

    it("does not retry a 400 invalid key; logs model_failed and answers from docs", async () => {
        mockFakeDb = makeFakeDb([DEPLOY_DOC]);
        mockSendMessage.mockRejectedValue(
            geminiHttpError(400, "API key not valid. Please pass a valid API key."),
        );

        const { res, body } = await post();

        expect(res.status).toBe(200);
        expect(mockSendMessage).toHaveBeenCalledTimes(1);
        const reply = aiText(body);
        expect(reply).toContain("connect Vercel and click deploy");
        expect(reply).toContain("support@kloner.app");
        expect(reply).not.toContain("Something failed");
        expect(reply).toContain("Your message is saved here and marked for a human");
        expect(body.status).toBe("pending");
        expect(mockFakeDb.__state.chatData).toMatchObject({ status: "pending", needsHuman: true });
        expect(mockFakeDb.__state.inboxData).toMatchObject({
            status: "pending",
            needsHuman: true,
            mode: "ai",
        });

        expect(mockCaptureException).toHaveBeenCalledTimes(1);
        const logged = mockCaptureException.mock.calls[0][0];
        expect(logged.action).toBe("support.chat.model_failed");
        expect(logged.statusCode).toBe(400);
        expect(logged.extra).toMatchObject({
            chatId: "chat-1",
            model: "gemini-2.5-flash-lite",
            attempts: 1,
            geminiStatus: 400,
        });
        expect(logged.error.message).toContain("status=400");
        expect(logged.error.message).toContain("attempts=1");
        // No user text and no request URL in the logged error.
        expect(logged.error.message).not.toContain("how do I deploy");
        expect(logged.error.message).not.toContain("example.invalid");
    });

    it("retries a 429 once, then falls back with attempts=2 logged", async () => {
        mockFakeDb = makeFakeDb([DEPLOY_DOC]);
        mockSendMessage.mockRejectedValue(geminiHttpError(429, "quota exceeded"));

        const { body } = await post();

        expect(mockSendMessage).toHaveBeenCalledTimes(2);
        expect(aiText(body)).toContain("support@kloner.app");
        const logged = mockCaptureException.mock.calls[0][0];
        expect(logged.statusCode).toBe(429);
        expect(logged.extra.attempts).toBe(2);
    });

    it("keeps the safety refusal unchanged and does not log it as model_failed", async () => {
        mockFakeDb = makeFakeDb([DEPLOY_DOC]);
        mockSendMessage.mockRejectedValue(
            new Error("Candidate was blocked due to safety settings"),
        );

        const { body } = await post();

        expect(mockSendMessage).toHaveBeenCalledTimes(1);
        expect(aiText(body)).toContain("can’t help with that request");
        expect(mockCaptureException).not.toHaveBeenCalled();
    });

    it("still answers from docs when failure logging itself throws", async () => {
        mockFakeDb = makeFakeDb([DEPLOY_DOC]);
        mockSendMessage.mockRejectedValue(geminiHttpError(403, "API key was blocked"));
        mockCaptureException.mockRejectedValue(new Error("firestore down"));

        const { res, body } = await post();

        expect(res.status).toBe(200);
        expect(mockSendMessage).toHaveBeenCalledTimes(1);
        expect(aiText(body)).toContain("connect Vercel and click deploy");
        expect(aiText(body)).toContain("support@kloner.app");
    });

    it("times out the embedding lookup and falls back to lexical docs", async () => {
        mockFakeDb = makeFakeDb([{ ...DEPLOY_DOC, embedding: [1, 0] }]);
        const abortErr = new Error("Request aborted when fetching");
        abortErr.name = "GoogleGenerativeAIAbortError";
        mockEmbedContent.mockRejectedValue(abortErr);
        mockSendMessage.mockRejectedValue(geminiHttpError(500, "internal"));

        const { body } = await post();

        expect(mockEmbedContent).toHaveBeenCalledWith("how do I deploy my site", {
            timeout: 5_000,
        });
        // Lexical ranking still found the deploy doc for the fallback.
        expect(aiText(body)).toContain("connect Vercel and click deploy");
        expect(mockCaptureException.mock.calls[0][0].extra.attempts).toBe(2);
    });

    it("no Gemini key configured: docs fallback + logged, no 503 dead-end", async () => {
        delete process.env.GEMINI_API_KEY;
        delete process.env.GOOGLE_API_KEY;
        mockFakeDb = makeFakeDb([DEPLOY_DOC]);

        const { res, body } = await post();

        expect(res.status).toBe(200);
        expect(mockSendMessage).not.toHaveBeenCalled();
        expect(aiText(body)).toContain("connect Vercel and click deploy");
        expect(aiText(body)).toContain("support@kloner.app");
        const logged = mockCaptureException.mock.calls[0][0];
        expect(logged.action).toBe("support.chat.model_failed");
        expect(logged.statusCode).toBe(503);
        expect(logged.extra.attempts).toBe(0);
    });

    it("network failure with no relevant docs still points at support@kloner.app", async () => {
        mockFakeDb = makeFakeDb([{ id: "billing", text: "Invoices and receipts live in settings." }]);
        mockSendMessage.mockRejectedValue(new TypeError("fetch failed"));

        const { body } = await post("how do I deploy my site");

        expect(mockSendMessage).toHaveBeenCalledTimes(2);
        expect(aiText(body)).toContain("support@kloner.app");
        expect(aiText(body)).not.toContain("Something failed");
        const logged = mockCaptureException.mock.calls[0][0];
        expect(logged.statusCode).toBe(502);
        expect(logged.extra.attempts).toBe(2);
    });
});
