/**
 * Essential account event log: allowlisted doc shape, request context
 * header precedence, dedupe doc ids, and never-throw recording.
 */
const mockCreate = jest.fn();
const mockDoc = jest.fn(() => ({ create: mockCreate }));
const mockCollection = jest.fn(() => ({ doc: mockDoc }));

jest.mock("./auth", () => ({
    getAdminDb: () => ({ collection: mockCollection }),
}));
jest.mock("firebase-admin/firestore", () => ({
    FieldValue: { serverTimestamp: () => "SERVER_TS" },
}));

import {
    accountEventDocId,
    accountEventRequestContext,
    buildAccountEventDoc,
    recordAccountEvent,
} from "./accountEvents";

function reqWith(headers: Record<string, string>) {
    return { headers: { get: (name: string) => headers[name.toLowerCase()] ?? null } };
}

describe("accountEventRequestContext", () => {
    it("prefers Vercel-set IP and country headers", () => {
        const ctx = accountEventRequestContext(reqWith({
            "x-vercel-forwarded-for": "203.0.113.7, 10.0.0.1",
            "x-forwarded-for": "198.51.100.9",
            "x-vercel-ip-country": "us",
            "cf-ipcountry": "CA",
            "user-agent": "Mozilla/5.0 Test",
        }));
        expect(ctx).toEqual({ ip: "203.0.113.7", userAgent: "Mozilla/5.0 Test", country: "US" });
    });

    it("drops header junk instead of storing it as evidence", () => {
        const ctx = accountEventRequestContext(reqWith({
            "x-forwarded-for": "not-an-ip; DROP",
            "x-vercel-ip-country": "USA",
        }));
        expect(ctx.ip).toBeNull();
        expect(ctx.country).toBeNull();
        expect(ctx.userAgent).toBeNull();
    });
});

describe("buildAccountEventDoc", () => {
    it("keeps only allowlisted fields and truncates the user agent", () => {
        const doc = buildAccountEventDoc({
            uid: "uid1",
            event: "checkout_started",
            source: "/api/billing/create-checkout-session",
            plan: "pro",
            stripeCheckoutSessionId: "cs_test_123",
            ip: "203.0.113.7",
            userAgent: "x".repeat(900),
            country: "gb",
            // @ts-expect-error caller junk must not reach Firestore
            email: "person@example.com",
        }, 1700000000000);
        expect(doc).not.toHaveProperty("email");
        expect(doc.userAgent).toHaveLength(512);
        expect(doc.country).toBe("GB");
        expect(doc.occurredAtMs).toBe(1700000000000);
        expect(doc.schemaVersion).toBe(2);
    });
});

describe("recordAccountEvent", () => {
    beforeEach(() => jest.clearAllMocks());

    it("writes a deterministic doc id for a deduped Stripe fact", async () => {
        mockCreate.mockResolvedValue(undefined);
        const input = {
            uid: "uid1",
            event: "invoice_paid" as const,
            source: "stripe_webhook",
            stripeInvoiceId: "in_123",
            amountMinor: 2900,
            currency: "USD",
            dedupeKey: "invoice:in_123",
        };
        await expect(recordAccountEvent(input)).resolves.toBe(true);
        expect(mockCollection).toHaveBeenCalledWith("account_events");
        expect(mockDoc).toHaveBeenCalledWith(accountEventDocId(input));
        expect(mockCreate.mock.calls[0][0]).toMatchObject({
            uid: "uid1",
            event: "invoice_paid",
            amountMinor: 2900,
            currency: "usd",
            ip: null,
            occurredAt: "SERVER_TS",
        });
    });

    it("treats an already-recorded deduped fact as success", async () => {
        mockCreate.mockRejectedValue(Object.assign(new Error("exists"), { code: 6 }));
        await expect(recordAccountEvent({
            uid: "uid1", event: "trial_started", source: "stripe_webhook", dedupeKey: "sub:sub_1",
        })).resolves.toBe(true);
    });

    it("never throws when Firestore is down", async () => {
        mockCreate.mockRejectedValue(new Error("unavailable"));
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(recordAccountEvent({
            uid: "uid1", event: "download_completed", source: "/api/app-builder/[appId]/download",
        })).resolves.toBe(false);
        warn.mockRestore();
    });
});

describe("ai_edit_failed diagnostics", () => {
    it("keeps structured failure fields and drops prompt/content", () => {
        const doc = buildAccountEventDoc({
            uid: "u1", event: "ai_edit_failed", source: "/api/app-embeddings/agent-v3",
            appId: "app-1", jobId: "job-1", outcome: "no_write",
            reasonCode: "MUTATION_TOOL_FAILED_THEN_READ_ONLY_BUDGET_EXHAUSTED",
            failureDetail: "patch_file failed PATCH_ANCHOR_AMBIGUOUS at turn 6",
            model: "gemini-3.6-flash", turnCount: 12, maxTurns: 12,
            lastMutationTool: "patch_file", lastMutationCode: "PATCH_ANCHOR_AMBIGUOUS",
            // @ts-expect-error prompt is not an allowlisted field
            userRequest: "secret prompt",
        }, 123);
        expect(doc.reasonCode).toBe("MUTATION_TOOL_FAILED_THEN_READ_ONLY_BUDGET_EXHAUSTED");
        expect(doc.turnCount).toBe(12);
        expect(doc.lastMutationCode).toBe("PATCH_ANCHOR_AMBIGUOUS");
        expect((doc as any).userRequest).toBeUndefined();
    });
});
