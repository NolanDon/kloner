const mockAdd = jest.fn(async () => ({ id: "evt1" }));

jest.mock("@/app/api/_lib/auth", () => ({
    getAdminDb: () => ({
        collection: () => ({ add: mockAdd }),
    }),
}));

import {
    aggregateGeminiUsage,
    buildGeminiUsageRecord,
    estimateGeminiCostUsd,
    normalizeGeminiUsage,
    recordGeminiUsage,
} from "./geminiUsage";

describe("geminiUsage", () => {
    const originalFetch = global.fetch;
    const originalLog = console.log;

    beforeEach(() => {
        mockAdd.mockClear();
        console.log = jest.fn();
        delete process.env.SLACK_ALERT_WEBHOOK_URL;
        delete process.env.SLACK_ERROR_WEBHOOK_URL;
        delete process.env.SLACK_WEBHOOK_URL;
        delete process.env.GEMINI_MODEL_RATES_JSON;
    });

    afterAll(() => {
        global.fetch = originalFetch;
        console.log = originalLog;
    });

    it("estimates cost with cached input billed once, thoughts, and grounding", () => {
        const usage = normalizeGeminiUsage({
            promptTokenCount: 1_000_000,
            cachedContentTokenCount: 400_000,
            candidatesTokenCount: 100_000,
            thoughtsTokenCount: 50_000,
            totalTokenCount: 1_150_000,
        });
        // flash-lite: 600k x 0.10 + 400k cached x 0.01 + 100k x 0.40
        // + 50k thoughts x 0.40 + 2 grounding x 0.035, per 1M except grounding.
        expect(estimateGeminiCostUsd("gemini-2.5-flash-lite", usage, 2)).toBe(0.194);
    });

    it("honors GEMINI_MODEL_RATES_JSON overrides", () => {
        process.env.GEMINI_MODEL_RATES_JSON = JSON.stringify({
            "gemini-3.6-flash": { input: 1, output: 2 },
        });
        const usage = normalizeGeminiUsage({ promptTokenCount: 1_000_000, candidatesTokenCount: 500_000 });
        expect(estimateGeminiCostUsd("gemini-3.6-flash", usage)).toBe(2);
    });

    it("builds a record with identity and no content", () => {
        const record = buildGeminiUsageRecord(
            {
                uid: "u1",
                appId: "a1",
                requestId: "r1",
                route: "/api/ai-agent:edit",
                model: "gemini-2.5-flash-lite",
                status: "success",
                statusCode: 200,
                durationMs: 42,
                usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
                candidates: [{ groundingMetadata: { webSearchQueries: ["q"] } }],
            },
            1_700_000_000_000,
        );
        expect(record.uid).toBe("u1");
        expect(record.appId).toBe("a1");
        expect(record.groundingCount).toBe(1);
        expect(record.occurredAtMs).toBe(1_700_000_000_000);
        expect(JSON.stringify(record)).not.toContain("promptTokenCount");
    });

    it("writes Firestore and only alerts Slack above threshold or on failure", async () => {
        const fetchMock = jest.fn(async () => ({ ok: true }));
        global.fetch = fetchMock as any;
        process.env.SLACK_ALERT_WEBHOOK_URL = "https://example.com/webhook";

        await recordGeminiUsage({
            uid: "u1",
            route: "/api/support/chat",
            model: "gemini-2.5-flash-lite",
            status: "success",
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 },
        });
        expect(mockAdd).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();

        await recordGeminiUsage({
            uid: "u1",
            route: "/api/ai-agent:edit",
            model: "gemini-3.6-flash",
            status: "success",
            usageMetadata: { promptTokenCount: 1_000_000, candidatesTokenCount: 0 },
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        await recordGeminiUsage({
            uid: "u1",
            route: "/api/support/chat",
            model: "gemini-2.5-flash-lite",
            status: "failed",
            statusCode: 503,
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(mockAdd).toHaveBeenCalledTimes(3);
    });

    it("aggregates by model, route, uid, and app", () => {
        const aggregate = aggregateGeminiUsage([
            { model: "m1", route: "/a", uid: "u1", appId: "app1", status: "success", inputTokens: 10, outputTokens: 5, totalTokens: 15, costUsd: 0.1 },
            { model: "m1", route: "/b", uid: "u1", appId: "app2", status: "failed", inputTokens: 20, outputTokens: 0, totalTokens: 20, costUsd: 0.2 },
            { model: "m2", route: "/a", uid: "u2", appId: "app1", status: "success", inputTokens: 30, outputTokens: 7, totalTokens: 37, costUsd: 0.05 },
        ] as any);
        expect(aggregate.totals.calls).toBe(3);
        expect(aggregate.totals.failedCalls).toBe(1);
        expect(aggregate.totals.costUsd).toBe(0.35);
        expect(aggregate.byModel[0].key).toBe("m1");
        expect(aggregate.byUid.find((entry) => entry.key === "u1")?.calls).toBe(2);
        expect(aggregate.byApp.find((entry) => entry.key === "app1")?.costUsd).toBe(0.15);
        expect(aggregate.byRoute.find((entry) => entry.key === "/a")?.calls).toBe(2);
    });
});
