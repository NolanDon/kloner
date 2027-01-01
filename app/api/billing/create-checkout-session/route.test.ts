// app/api/billing/create-checkout-session/route.test.ts

export {};

jest.mock("next/server", () => {
    return {
        __esModule: true,
        NextResponse: {
            json: (body: any, init?: { status?: number }) => {
                return {
                    status: init?.status ?? 200,
                    async json() {
                        return body;
                    },
                };
            },
        },
    };
});

jest.mock("../../_lib/route-guard", () => {
    return {
        __esModule: true,
        requireSessionAndMaybeCsrf: async (req: any, handler: any) => handler({ req, uid: "uid_1" }),
    };
});

const linkCustomerToUid = jest.fn<Promise<void>, [string, string]>(async () => {});
const refreshTierFromStripeForUid = jest.fn<Promise<any>, [string]>(async () => ({}));

jest.mock("../../_lib/billing", () => {
    return {
        __esModule: true,
        linkCustomerToUid: (customerId: string, uid: string) => linkCustomerToUid(customerId, uid),
        refreshTierFromStripeForUid: (uid: string) => refreshTierFromStripeForUid(uid),
    };
});

function createFirestoreMock(initialUser?: Record<string, any>) {
    const store = new Map<string, Record<string, any>>();
    if (initialUser) store.set("kloner_users/uid_1", { ...initialUser });

    const keyFor = (name: string, id: string) => `${name}/${id}`;

    const getData = (key: string) => {
        const data = store.get(key);
        return data ? { ...data } : undefined;
    };

    const setData = (key: string, data: any, opts?: { merge?: boolean }) => {
        const prev = store.get(key) ?? {};
        store.set(key, opts?.merge ? { ...prev, ...data } : { ...data });
    };

    const db = {
        collection: (name: string) => ({
            doc: (id: string) => {
                const key = keyFor(name, id);
                return {
                    id,
                    _collection: name,
                    get: async () => {
                        const data = getData(key);
                        return {
                            exists: !!data,
                            data: () => (data ? { ...data } : undefined),
                        };
                    },
                    set: async (data: any, opts?: { merge?: boolean }) => {
                        setData(key, data, opts);
                    },
                };
            },
        }),
        runTransaction: async (handler: any) => {
            const tx = {
                get: async (ref: any) => {
                    const data = await ref.get();
                    return data;
                },
                set: (ref: any, data: any, opts?: { merge?: boolean }) => {
                    const name = String((ref as any)?._collection || "kloner_users");
                    const id = String((ref as any)?.id || "uid_1");
                    const key = keyFor(name, id);
                    setData(key, data, opts);
                },
            };
            return handler(tx);
        },
    };

    return { db, store };
}

describe("POST /api/billing/create-checkout-session", () => {
    const OLD_ENV = { ...process.env };

    beforeEach(() => {
        jest.resetModules();
        process.env = { ...OLD_ENV } as any;
        linkCustomerToUid.mockClear();
        refreshTierFromStripeForUid.mockClear();
    });

    afterAll(() => {
        process.env = OLD_ENV;
    });

    it("uses STRIPE_PRICE_PRO_PROD for pro in production and builds success_url with wizard params", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(
            async (_payload: any) => ({ url: "https://stripe/checkout" }),
        );

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({
                plan: "pro",
                returnRenderId: "rid_1",
                returnStep: 2,
            }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");

        expect(sessionsCreate).toHaveBeenCalledTimes(1);
        const payload = sessionsCreate.mock.calls[0]?.[0];
        expect(payload).toBeTruthy();

        expect(payload.line_items?.[0]?.price).toBe("price_live_pro");
        expect(payload.success_url).toContain("/dashboard/view?");
        expect(payload.success_url).toContain("wizard=1");
        expect(payload.success_url).toContain("render=rid_1");
        expect(payload.success_url).toContain("step=2");
        expect(payload.success_url).toContain("billing=success");
        expect(payload.cancel_url).toContain("/dashboard/view?billing=cancelled&recovery=1");
        expect(payload.payment_method_collection).toBe("always");
        expect(payload.payment_method_options?.card?.request_three_d_secure).toBe("automatic");
        expect(payload.subscription_data?.payment_settings?.payment_method_options?.card?.request_three_d_secure).toBe("automatic");

        // The default checkout includes the 7-day trial for Pro.
        expect(payload.subscription_data?.trial_period_days).toBe(7);
        expect(payload.metadata?.trialWelcomeEmail).toBe("1");
        expect(payload.subscription_data?.metadata?.trialWelcomeEmail).toBe("1");
    });

    it("uses STRIPE_PRICE_PRO_PROD for pro checkout when both prices are configured", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_BASIC_PROD = "price_live_basic";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(
            async (_payload: any) => ({ url: "https://stripe/checkout" }),
        );

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({
                plan: "pro",
            }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");

        const payload = sessionsCreate.mock.calls[0]?.[0];
        expect(payload.line_items?.[0]?.price).toBe("price_live_pro");
    });

    it("uses STRIPE_PRICE_BASIC_PROD for pro checkout when the configured monthly price is the legacy $19.99", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.NEXT_PUBLIC_BASIC_MONTHLY_PRICE_USD = "19.99";
        process.env.STRIPE_PRICE_BASIC_PROD = "price_live_basic";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(
            async (_payload: any) => ({ url: "https://stripe/checkout" }),
        );

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({
                plan: "pro",
            }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");

        const payload = sessionsCreate.mock.calls[0]?.[0];
        expect(payload.line_items?.[0]?.price).toBe("price_live_basic");
    });

    it("does not include a free trial for agency", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_PRO_AGENCY = "price_live_agency";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(async (_payload: any) => ({
            url: "https://stripe/checkout",
        }));

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({ plan: "agency" }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");

        expect(sessionsCreate).toHaveBeenCalledTimes(1);
        const payload = sessionsCreate.mock.calls[0]?.[0];

        expect(payload.line_items?.[0]?.price).toBe("price_live_agency");
        expect(payload.payment_method_collection).toBe("always");
        expect(payload.payment_method_options?.card?.request_three_d_secure).toBe("automatic");
        expect(payload.subscription_data?.payment_settings?.payment_method_options?.card?.request_three_d_secure).toBe("automatic");
        expect(payload.subscription_data?.trial_period_days).toBeUndefined();
    });

    it("blocks duplicate checkout if customer already has an active subscription", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [{ status: "active" }] }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: async () => ({ url: "https://stripe/checkout" }),
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({ plan: "pro" }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.existingSubscription).toBe(true);
        expect(typeof body.error).toBe("string");
    });

    it("converts an existing trial to the selected paid plan instead of creating a duplicate checkout", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_AGENCY_PROD = "price_live_agency";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });
        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const updateSubscription = jest.fn(async () => ({ status: "active" }));
        const sessionsCreate = jest.fn(async () => ({ url: "https://stripe/checkout" }));
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [{
                            id: "sub_trial",
                            status: "trialing",
                            cancel_at_period_end: false,
                            items: { data: [{ id: "si_trial", price: { id: "price_live_pro" } }] },
                        }],
                    }),
                    update: updateSubscription,
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: { sessions: { create: sessionsCreate } },
            }),
        }));

        const { POST } = await import("./route");
        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({ plan: "agency", returnAppId: "app_1", returnStep: 3 }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.upgradedTrial).toBe(true);
        expect(body.url).toContain("billing=success");
        expect(body.url).toContain("wizard=1");
        expect(body.url).toContain("appId=app_1");
        expect(updateSubscription).toHaveBeenCalledWith(
            "sub_trial",
            expect.objectContaining({
                trial_end: "now",
                cancel_at_period_end: false,
                payment_behavior: "pending_if_incomplete",
                proration_behavior: "none",
                expand: ["latest_invoice.payments"],
                items: [{ id: "si_trial", price: "price_live_agency" }],
            }),
            { idempotencyKey: expect.stringContaining("trial-upgrade:uid_1:sub_trial:agency:") },
        );
        expect(refreshTierFromStripeForUid).toHaveBeenCalledWith("uid_1");
        expect(sessionsCreate).not.toHaveBeenCalled();
    });

    it("allows paid checkout when the only existing subscription is a cancelled trial", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(async (_payload: any) => ({
            url: "https://stripe/checkout",
        }));

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [
                            {
                                id: "sub_trial_cancelled",
                                status: "trialing",
                                cancel_at_period_end: true,
                                trial_end: Math.floor(Date.now() / 1000) + 86400,
                            },
                        ],
                    }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({ plan: "pro" }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");
        expect(sessionsCreate).toHaveBeenCalledTimes(1);

        const payload = sessionsCreate.mock.calls[0]?.[0];
        expect(payload.subscription_data?.trial_period_days).toBeUndefined();
    });

    it("does not grant a second trial when customer has prior canceled subscription history", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(async (_payload: any) => ({
            url: "https://stripe/checkout",
        }));

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [
                            {
                                id: "sub_old",
                                status: "canceled",
                                trial_end: Math.floor(Date.now() / 1000) - 86400,
                            },
                        ],
                    }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({ plan: "pro" }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");

        const payload = sessionsCreate.mock.calls[0]?.[0];
        expect(payload.payment_method_collection).toBe("always");
        expect(payload.payment_method_options?.card?.request_three_d_secure).toBe("automatic");
        expect(payload.subscription_data?.payment_settings?.payment_method_options?.card?.request_three_d_secure).toBe("automatic");
        expect(payload.subscription_data?.trial_period_days).toBeUndefined();
    });

    it("creates customer when none exists, links customer->uid, and writes stripeCustomerId to Firestore", async () => {
        (process.env as any).NODE_ENV = "test";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "http://localhost:3000";
        process.env.STRIPE_PRICE_PRO_TEST = "price_test_pro";

        const { db, store } = createFirestoreMock({});

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "user@example.com" }) }),
            },
        }));

        const customersCreate = jest.fn(async () => ({ id: "cus_new" }));

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
                customers: {
                    create: customersCreate,
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: async () => ({ url: "https://stripe/checkout" }),
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({ plan: "pro" }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");

        expect(customersCreate).toHaveBeenCalledTimes(1);
        expect(linkCustomerToUid).toHaveBeenCalledWith("cus_new", "uid_1");

        const userDoc = store.get("kloner_users/uid_1") || {};
        expect(userDoc.stripeCustomerId).toBe("cus_new");
    });

    it("ignores exit offer payloads so the discount is only applied through the recovery email link", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";
        process.env.STRIPE_EXIT40_PROMO_PROD = "promo_123";

        const { db } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(
            async (_payload: any) => ({ url: "https://stripe/checkout" }),
        );

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const req = {
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({
                plan: "pro",
                offer: "exit40",
                offerEndsAt: Date.now() + 5_000,
                offerPromoCode: "DEPLOY40",
                offerReason: "close",
            }),
        } as any;

        const res: any = await POST(req);
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body.url).toBe("https://stripe/checkout");

        const payload = sessionsCreate.mock.calls[0]?.[0];
        expect(payload).toBeTruthy();
        expect(payload.discounts).toBeUndefined();
        expect(payload.allow_promotion_codes).toBe(true);
        expect(payload.payment_method_collection).toBe("always");
        expect(payload.payment_method_options?.card?.request_three_d_secure).toBe("automatic");
        expect(payload.subscription_data?.payment_settings?.payment_method_options?.card?.request_three_d_secure).toBe("automatic");
        expect(payload.metadata.exitOffer).toBeUndefined();
        expect(payload.subscription_data?.metadata?.exitOffer).toBeUndefined();
    });

    it("does not apply the exit offer even if the payload is repeated", async () => {
        (process.env as any).NODE_ENV = "production";
        process.env.NEXT_PUBLIC_APP_ORIGIN = "https://kloner.app";
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";
        process.env.STRIPE_EXIT40_PROMO_PROD = "promo_123";

        const { db, store } = createFirestoreMock({ stripeCustomerId: "cus_1" });

        jest.doMock("firebase-admin", () => ({
            __esModule: true,
            default: {
                apps: [{}],
                firestore: () => db,
                auth: () => ({ getUser: async () => ({ email: "a@b.com" }) }),
            },
        }));

        const sessionsCreate = jest.fn<Promise<{ url: string }>, [any]>(
            async (_payload: any) => ({ url: "https://stripe/checkout" }),
        );

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
                customers: {
                    create: async () => ({ id: "cus_1" }),
                    update: async () => ({}),
                },
                promotionCodes: {
                    list: async () => ({ data: [] }),
                },
                checkout: {
                    sessions: {
                        create: sessionsCreate,
                    },
                },
            }),
        }));

        const { POST } = await import("./route");

        const makeReq = () => ({
            url: "https://example.com/api/billing/create-checkout-session",
            json: async () => ({
                plan: "pro",
                offer: "exit40",
                offerEndsAt: Date.now() + 5_000,
                offerPromoCode: "DEPLOY40",
                offerReason: "close",
            }),
        }) as any;

        const first: any = await POST(makeReq());
        const firstBody = await first.json();
        expect(first.status).toBe(200);
        expect(firstBody.url).toBe("https://stripe/checkout");
        const firstPayload = sessionsCreate.mock.calls[0]?.[0];
        expect(firstPayload.discounts).toBeUndefined();
        expect(firstPayload.allow_promotion_codes).toBe(true);
        expect(firstPayload.metadata.exitOffer).toBeUndefined();

        const second: any = await POST(makeReq());
        const secondBody = await second.json();
        expect(second.status).toBe(200);
        expect(secondBody.url).toBe("https://stripe/checkout");
        const secondPayload = sessionsCreate.mock.calls[1]?.[0];
        expect(secondPayload.discounts).toBeUndefined();
        expect(secondPayload.allow_promotion_codes).toBe(true);
        expect(secondPayload.metadata.exitOffer).toBeUndefined();

        const userDoc = store.get("kloner_users/uid_1") || {};
        expect(userDoc.offers?.exitOffer40Claimed).toBeUndefined();
    });
});
