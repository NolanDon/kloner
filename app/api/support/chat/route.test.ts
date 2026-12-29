// app/api/support/chat/route.test.ts
// Batch 28: GET ?since= incremental poll, inactivity check at most once/min,
// POST returns only the new messages, support_doc cached 5 min in module memory.
export {};

const mockCaptureCriticalEvent: (...args: any[]) => any = jest.fn();
const mockCaptureException: (...args: any[]) => any = jest.fn();
const mockCheckSupportChatAccount: (...args: any[]) => any = jest.fn(async () => "passed");
const mockBuildSupportPolicyContext: (...args: any[]) => any = jest.fn(() => "");
const mockGeminiModel = {
    embedContent: jest.fn(async () => ({ embedding: { values: [1, 0] } })),
    startChat: jest.fn(() => ({
        sendMessage: jest.fn(async () => ({
            response: { text: () => "AI reply here" },
        })),
    })),
};
let mockFakeDb: any = null;

jest.mock("next/server", () => ({
    __esModule: true,
    NextResponse: {
        json: (body: any, init?: { status?: number; headers?: Record<string, string> }) => ({
            status: init?.status ?? 200,
            headers: new Headers(init?.headers),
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
    captureCriticalEvent: (...args: any[]) => mockCaptureCriticalEvent(...args),
    captureException: (...args: any[]) => mockCaptureException(...args),
}));

jest.mock("@/src/lib/supportRag", () => ({
    __esModule: true,
    buildSupportPolicyContext: (...args: any[]) => mockBuildSupportPolicyContext(...args),
}));

jest.mock("@/app/api/_lib/supportChatAbuse", () => ({
    __esModule: true,
    checkSupportChatAccount: (...args: any[]) => mockCheckSupportChatAccount(...args),
}));

jest.mock("@google/generative-ai", () => ({
    __esModule: true,
    GoogleGenerativeAI: jest.fn(() => ({
        getGenerativeModel: () => mockGeminiModel,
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

type MsgSeed = { id: string; sender: string; text: string; ms: number };

function makeFakeDb(opts: { chatId: string; chatData: any; messages: MsgSeed[]; supportDocs: any[] }) {
    const queryLog: Array<{ afterId: string | null; limit: number | null }> = [];
    let supportDocGets = 0;
    let chatGets = 0;
    let msgAdds = 0;
    const chatData: any = { ...opts.chatData };
    const messages: Array<{ id: string; sender: string; text: string; createdAt: any }> =
        opts.messages.map((m) => ({ id: m.id, sender: m.sender, text: m.text, createdAt: tsLike(m.ms) }));

    const messagesCollection: any = {
        add: async (data: any) => {
            msgAdds += 1;
            const id = `msg_new_${msgAdds}`;
            messages.push({ id, sender: data.sender, text: data.text, createdAt: data.createdAt });
            return { id };
        },
        doc: (id: string) => ({
            get: async () => {
                const found = messages.find((m) => m.id === id);
                return found
                    ? { exists: true, id: found.id, data: () => ({ sender: found.sender, text: found.text, createdAt: found.createdAt }) }
                    : { exists: false, id, data: () => undefined };
            },
        }),
        orderBy: (_field: string, direction: string) => {
            const query: any = {
                _afterId: null as string | null,
                _limit: null as number | null,
                startAfter: (snap: any) => {
                    query._afterId = snap.id;
                    return query;
                },
                limit: (n: number) => {
                    query._limit = n;
                    return query;
                },
                get: async () => {
                    queryLog.push({ afterId: query._afterId, limit: query._limit });
                    let docs = [...messages];
                    if (direction === "desc") docs = docs.reverse();
                    if (query._afterId) {
                        const idx = docs.findIndex((m) => m.id === query._afterId);
                        docs = idx >= 0 ? docs.slice(idx + 1) : docs;
                    }
                    if (query._limit != null) docs = docs.slice(0, query._limit);
                    return {
                        docs: docs.map((m) => ({
                            id: m.id,
                            data: () => ({ sender: m.sender, text: m.text, createdAt: m.createdAt }),
                        })),
                    };
                },
            };
            return query;
        },
    };

    const chatRef: any = {
        id: opts.chatId,
        get: async () => {
            chatGets += 1;
            const exists = Object.keys(chatData).length > 0;
            return { exists, data: () => ({ ...chatData }) };
        },
        set: async (data: any) => {
            Object.assign(chatData, data);
        },
        collection: (name: string) => {
            if (name !== "messages") throw new Error(`unexpected subcollection ${name}`);
            return messagesCollection;
        },
    };

    const db: any = {
        collection: (name: string) => {
            if (name === "support_chats") {
                return {
                    doc: (id?: string) => {
                        if (!id) return { ...chatRef, id: "chat-new" };
                        if (id !== opts.chatId) throw new Error(`unexpected chat ${id}`);
                        return chatRef;
                    },
                };
            }
            if (name === "support_doc") {
                return {
                    get: async () => {
                        supportDocGets += 1;
                        return {
                            docs: opts.supportDocs.map((d) => ({ id: d.id, data: () => d })),
                        };
                    },
                };
            }
            throw new Error(`unexpected collection ${name}`);
        },
    };

    return {
        db,
        logs: {
            queryLog,
            get supportDocGets() {
                return supportDocGets;
            },
            get chatGets() {
                return chatGets;
            },
        },
        state: { chatData, messages },
    };
}

const NOW = Date.now();
const SEED_MESSAGES: MsgSeed[] = [
    { id: "m1", sender: "user", text: "hello", ms: NOW - 3000 },
    { id: "m2", sender: "ai", text: "hi there", ms: NOW - 2000 },
    { id: "m3", sender: "user", text: "how do I deploy my site", ms: NOW - 1000 },
];
const SEED_CHAT = {
    userId: "user-123",
    status: "open",
    mode: "ai",
    lastActivityAt: tsLike(NOW),
    updatedAt: tsLike(NOW),
};
const SEED_DOCS = [
    { id: "deploy", text: "To deploy your site, connect Vercel and click deploy." },
];

describe("GET /api/support/chat (batch 28)", () => {
    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        process.env.GEMINI_API_KEY = "test-key";
    });

    it("returns the full history when no since= is given", async () => {
        const fake = makeFakeDb({ chatId: "chat-1", chatData: SEED_CHAT, messages: SEED_MESSAGES, supportDocs: SEED_DOCS });
        mockFakeDb = fake.db;
        const { GET } = await import("./route");

        const res = await GET(new Request("http://localhost/api/support/chat?chatId=chat-1") as any);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.messages.map((m: any) => m.id)).toEqual(["m1", "m2", "m3"]);
        expect(fake.logs.queryLog).toEqual([{ afterId: null, limit: 200 }]);
    });

    it("missing chat returns 404 without a status alert (stale client state)", async () => {
        const fake = makeFakeDb({ chatId: "chat-gone", chatData: {}, messages: [], supportDocs: SEED_DOCS });
        mockFakeDb = fake.db;
        const { GET } = await import("./route");

        const res: any = await GET(new Request("http://localhost/api/support/chat?chatId=chat-gone") as any);

        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ ok: false, error: "Chat not found" });
        expect(res.headers.get("x-observability-skip-status-alert")).toBe("1");
    });

    it("with since= returns only messages after that id", async () => {
        const fake = makeFakeDb({ chatId: "chat-1", chatData: SEED_CHAT, messages: SEED_MESSAGES, supportDocs: SEED_DOCS });
        mockFakeDb = fake.db;
        const { GET } = await import("./route");

        const res = await GET(new Request("http://localhost/api/support/chat?chatId=chat-1&since=m2") as any);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.messages.map((m: any) => m.id)).toEqual(["m3"]);
        expect(fake.logs.queryLog).toEqual([{ afterId: "m2", limit: 200 }]);
    });

    it("with an unknown since= falls back to the full history", async () => {
        const fake = makeFakeDb({ chatId: "chat-1", chatData: SEED_CHAT, messages: SEED_MESSAGES, supportDocs: SEED_DOCS });
        mockFakeDb = fake.db;
        const { GET } = await import("./route");

        const res = await GET(new Request("http://localhost/api/support/chat?chatId=chat-1&since=nope") as any);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.messages.map((m: any) => m.id)).toEqual(["m1", "m2", "m3"]);
        expect(fake.logs.queryLog).toEqual([{ afterId: null, limit: 200 }]);
    });

    it("runs the inactivity check at most once a minute", async () => {
        const fake = makeFakeDb({ chatId: "chat-1", chatData: SEED_CHAT, messages: SEED_MESSAGES, supportDocs: SEED_DOCS });
        mockFakeDb = fake.db;
        const { GET } = await import("./route");

        // First poll runs the check (initial get + post-check re-read = 2 gets).
        await GET(new Request("http://localhost/api/support/chat?chatId=chat-1") as any);
        expect(fake.logs.chatGets).toBe(2);
        // Second poll within the minute skips the check (initial get only).
        await GET(new Request("http://localhost/api/support/chat?chatId=chat-1&since=m3") as any);
        expect(fake.logs.chatGets).toBe(3);
    });
});

describe("POST /api/support/chat (batch 28)", () => {
    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        process.env.GEMINI_API_KEY = "test-key";
    });

    function postReq(body: any) {
        return new Request("http://localhost/api/support/chat", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        }) as any;
    }

    it("returns only the messages the send created and caches support_doc for 5 minutes", async () => {
        const fake = makeFakeDb({ chatId: "chat-1", chatData: SEED_CHAT, messages: SEED_MESSAGES, supportDocs: SEED_DOCS });
        mockFakeDb = fake.db;
        const { POST } = await import("./route");

        const res1 = await POST(postReq({ chatId: "chat-1", text: "how do I deploy my site" }));
        const body1 = await res1.json();

        expect(res1.status).toBe(200);
        expect(body1.messages).toHaveLength(2);
        expect(body1.messages.map((m: any) => m.sender)).toEqual(["user", "ai"]);
        expect(body1.messages[0].text).toBe("how do I deploy my site");
        expect(body1.messages[1].text).toBe("AI reply here");
        expect(body1.lastAiId).toBe(body1.messages[1].id);
        // No full-history re-read: only the 30-message history read for the AI.
        expect(fake.logs.queryLog).toEqual([{ afterId: null, limit: 30 }]);
        expect(fake.logs.supportDocGets).toBe(1);

        // Second POST reuses the cached docs: no second support_doc read.
        const res2 = await POST(postReq({ chatId: "chat-1", text: "how do I deploy my site" }));
        const body2 = await res2.json();
        expect(res2.status).toBe(200);
        expect(body2.messages).toHaveLength(2);
        expect(fake.logs.supportDocGets).toBe(1);
        expect(fake.logs.queryLog).toEqual([
            { afterId: null, limit: 30 },
            { afterId: null, limit: 30 },
        ]);
    });
});
