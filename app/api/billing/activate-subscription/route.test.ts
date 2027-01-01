/** @jest-environment node */
export {};
let mockSubscription: any;
let mockAction: any;
const mockUpdate = jest.fn(async () => ({ status: "active" }));
const mockRefresh = jest.fn(async () => ({}));
const mockRecordFailure = jest.fn(async () => "card_declined");
jest.mock("@/app/api/_lib/auth", () => ({ getAdminDb: () => ({ collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ stripeSubscriptionId: "sub", stripeCustomerId: "cus" }) }) }) }) }) }));
jest.mock("@/app/api/_lib/route-guard", () => ({ requireSessionAndMaybeCsrf: async (req: any, handler: any) => handler({ uid: "owner", req }) }));
jest.mock("@/app/api/_lib/billing", () => ({ refreshTierFromStripeForUid: (...args: any[]) => (mockRefresh as any)(...args) }));
jest.mock("@/lib/stripe", () => ({ getStripe: () => ({ subscriptions: { retrieve: async () => mockSubscription, update: (...args: any[]) => (mockUpdate as any)(...args) } }) }));
jest.mock("@/app/api/_lib/billingSubscriptionGuard", () => ({ resolveSubscriptionPaymentAction: async () => mockAction }));
jest.mock("@/app/api/_lib/paymentFailureObservability", () => ({ recordPaymentFailure: (...args: any[]) => (mockRecordFailure as any)(...args), stripeErrorDetails: () => ({}) }));
jest.mock("@/app/api/_lib/accountEvents", () => ({ accountEventRequestContext: () => ({}) }));
const req = (body: any = {}) => ({ json: async () => body, headers: new Headers() }) as any;
beforeEach(() => {
    jest.clearAllMocks();
    mockSubscription = { id: "sub", customer: "cus", status: "trialing" };
    mockUpdate.mockResolvedValue({ status: "active" } as any);
    mockAction = { actionUrl: null, subscriptionStatus: "trialing", subscriptionId: "sub", invoiceId: "in_1", paymentIntentId: "pi_1", reason: "card_declined" };
});
test("paid success uses pending update and refreshes paid tier", async () => {
    const { POST } = await import("./route");
    expect((await POST(req())).status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith("sub", expect.objectContaining({ trial_end: "now", payment_behavior: "pending_if_incomplete" }), { idempotencyKey: expect.stringContaining("activate-paid:owner:sub:") });
    expect(mockRefresh).toHaveBeenCalledWith("owner");
});
test("3DS leaves trial pending, refreshes trial caps, returns bank action and deploy return", async () => {
    mockUpdate.mockResolvedValue({ status: "trialing", pending_update: { expires_at: 123 } } as any);
    mockAction = { ...mockAction, actionUrl: "https://bank.example/3ds", reason: "authentication_required" };
    const { POST } = await import("./route");
    const res: any = await POST(req({ returnAppId: "app_1" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: false, requiresAction: true, url: "https://bank.example/3ds" });
    expect(mockRefresh).toHaveBeenCalledWith("owner");
});
test("decline leaves trial pending and returns 402 without paid activation", async () => {
    mockUpdate.mockResolvedValue({ status: "trialing", pending_update: { expires_at: 123 } } as any);
    const { POST } = await import("./route");
    const res: any = await POST(req({ returnAppId: "app_1" }));
    expect(res.status).toBe(402);
    expect(mockRefresh).toHaveBeenCalledWith("owner");
    expect(mockRecordFailure).toHaveBeenCalled();
});
test("a paid subscriber is not charged again", async () => {
    mockSubscription.status = "active";
    const { POST } = await import("./route");
    expect((await POST(req())).status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
});
test("rejects a mismatched customer before any billing mutation", async () => {
    mockSubscription.customer = "other";
    const { POST } = await import("./route");
    expect((await POST(req())).status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
});
