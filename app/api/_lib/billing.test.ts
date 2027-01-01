// app/api/_lib/billing.test.ts

export {};

/*
  These tests intentionally mock Stripe + firebase-admin.
  They verify that production env var names (STRIPE_PRICE_BASIC_PROD / STRIPE_PRICE_PRO_PROD)
  and Stripe statuses (trialing) correctly grant Pro/Agency.
*/

type FirestoreDoc = Record<string, any>;

function createFirestoreMock(initialDocs: Record<string, FirestoreDoc>) {
    const docs = new Map<string, FirestoreDoc>(Object.entries(initialDocs));

    function docKey(path: string[]) {
        return path.join("/");
    }

    function makeDocRef(path: string[]) {
        const key = docKey(path);
        return {
            async get() {
                const data = docs.get(key);
                return {
                    exists: !!data,
                    data: () => (data ? { ...data } : undefined),
                    get: (field: string) => (data ? data[field] : undefined),
                };
            },
            async set(update: any, opts?: { merge?: boolean }) {
                const prev = docs.get(key) ?? {};
                const next = opts?.merge ? { ...prev, ...update } : { ...update };
                docs.set(key, next);
            },
        };
    }

    const db = {
        collection(name: string) {
            return {
                doc(id: string) {
                    return makeDocRef([name, id]);
                },
                where(field: string, _op: string, value: any) {
                    return {
                        async get() {
                            const matched = [...docs.entries()]
                                .filter(([key, data]) => key.startsWith(`${name}/`) && data[field] === value)
                                .map(([key, data]) => ({
                                    id: key.slice(name.length + 1),
                                    data: () => ({ ...data }),
                                }));
                            return { docs: matched };
                        },
                    };
                },
            };
        },
    };

    return { db, docs };
}

function installFirebaseAdminMock(db: any) {
    const firestoreFn: any = () => db;
    firestoreFn.FieldValue = {
        serverTimestamp: () => ({ __type: "serverTimestamp" }),
    };
    firestoreFn.Timestamp = {
        fromDate: (d: Date) => ({ __type: "timestamp", date: d }),
    };

    jest.doMock("firebase-admin", () => {
        return {
            __esModule: true,
            default: {
                apps: [{}],
                initializeApp: jest.fn(),
                credential: { cert: jest.fn() },
                firestore: firestoreFn,
                auth: () => ({
                    getUser: async () => ({ customClaims: {} }),
                    setCustomUserClaims: async () => {},
                }),
            },
        };
    });
}

describe("billing tier logic", () => {
    beforeEach(() => {
        jest.resetModules();
        jest.doMock("server-only", () => ({}), { virtual: true });
        delete process.env.STRIPE_PRICE_PRO_TEST;
        delete process.env.STRIPE_PRICE_PRO_PROD;
        delete process.env.STRIPE_PRICE_PRO_PRO;
        delete process.env.STRIPE_PRICE_BASIC_TEST;
        delete process.env.STRIPE_PRICE_BASIC_PROD;
        delete process.env.STRIPE_PRICE_AGENCY_TEST;
        delete process.env.STRIPE_PRICE_PRO_AGENCY;
        delete process.env.STRIPE_PRICE_AGENCY_PROD;
        delete process.env.STRIPE_SUBSCRIPTION_PAYMENT_GRACE_DAYS;
    });

    it("mapPriceToTier: uses STRIPE_PRICE_BASIC_PROD for production pro", async () => {
        const { db } = createFirestoreMock({});
        installFirebaseAdminMock(db);

        // Stripe isn't needed for mapPriceToTier, but billing.ts imports it at module load.
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }),
        }));

        process.env.STRIPE_PRICE_BASIC_PROD = "price_live_basic";
        process.env.STRIPE_PRICE_BASIC_TEST = "price_test_basic";

        const mod = await import("./billing");
        expect(mod.mapPriceToTier("price_live_basic")).toBe("pro");
        expect(mod.mapPriceToTier("price_test_basic")).toBe("pro");
    });

    it("refreshTierFromStripeForUid: chooses active over trialing and returns effectiveTier", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_1": {
                stripeCustomerId: "cus_1",
                tier: "free",
                tierSource: "stripe",
            },
        });
        installFirebaseAdminMock(db);

        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";
        process.env.STRIPE_PRICE_PRO_AGENCY = "price_live_agency";

        const listMock = jest.fn(async () => ({
            data: [
                {
                    id: "sub_trial_newer",
                    status: "trialing",
                    created: 200,
                    items: { data: [{ price: { id: "price_live_agency" } }] },
                    current_period_end: 999,
                    trial_end: 111,
                    cancel_at_period_end: false,
                },
                {
                    id: "sub_active_older",
                    status: "active",
                    created: 100,
                    items: { data: [{ price: { id: "price_live_pro" } }] },
                    current_period_end: 888,
                    trial_end: null,
                    cancel_at_period_end: false,
                },
            ],
        }));

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: listMock,
                },
            }),
        }));

        const mod = await import("./billing");

        const tier = await mod.refreshTierFromStripeForUid("uid_1");
        expect(tier).toBe("pro");

        const stored = docs.get("kloner_users/uid_1") || {};
        expect(stored.tier).toBe("pro");
        expect(stored.tierSource).toBe("stripe");
        expect(stored.stripeCustomerId).toBe("cus_1");
        expect(stored.stripeSubscriptionId).toBe("sub_active_older");
        expect(stored.stripeStatus).toBe("active");

        expect(listMock).toHaveBeenCalledWith(
            expect.objectContaining({ customer: "cus_1", status: "all", limit: 10 }),
        );
    });

    it("refreshTierFromStripeForUid: downgrades to free when status is canceled even if price is pro", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_2": {
                stripeCustomerId: "cus_2",
                tier: "pro",
                tierSource: "stripe",
            },
        });
        installFirebaseAdminMock(db);

        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [
                            {
                                id: "sub_canceled",
                                status: "canceled",
                                created: 123,
                                items: { data: [{ price: { id: "price_live_pro" } }] },
                                current_period_end: 888,
                                trial_end: null,
                                cancel_at_period_end: true,
                            },
                        ],
                    }),
                },
            }),
        }));

        const mod = await import("./billing");
        const tier = await mod.refreshTierFromStripeForUid("uid_2");
        expect(tier).toBe("free");

        const stored = docs.get("kloner_users/uid_2") || {};
        expect(stored.tier).toBe("free");
        expect(stored.stripeStatus).toBe("canceled");
        expect(stored.stripeSubscriptionId).toBe("sub_canceled");
    });

    it("refreshTierFromStripeForUid: grants paid tier while trialing", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_trial": {
                stripeCustomerId: "cus_trial",
                tier: "free",
                tierSource: "stripe",
            },
        });
        installFirebaseAdminMock(db);

        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [
                            {
                                id: "sub_trial",
                                status: "trialing",
                                created: 123,
                                items: { data: [{ price: { id: "price_live_pro" } }] },
                                current_period_end: Math.floor(Date.now() / 1000) + 86400,
                                trial_end: Math.floor(Date.now() / 1000) + 86400,
                                cancel_at_period_end: false,
                            },
                        ],
                    }),
                },
            }),
        }));

        const mod = await import("./billing");
        const tier = await mod.refreshTierFromStripeForUid("uid_trial");
        expect(tier).toBe("pro");

        const stored = docs.get("kloner_users/uid_trial") || {};
        expect(stored.tier).toBe("pro");
        expect(stored.stripeStatus).toBe("trialing");
    });

    it("refreshTierFromStripeForUid: keeps paid tier during payment-failure grace", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_grace": {
                stripeCustomerId: "cus_grace",
                tier: "pro",
                tierSource: "stripe",
            },
        });
        installFirebaseAdminMock(db);

        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";
        process.env.STRIPE_SUBSCRIPTION_PAYMENT_GRACE_DAYS = "3";

        const nowSec = Math.floor(Date.now() / 1000);

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [
                            {
                                id: "sub_grace",
                                status: "past_due",
                                created: nowSec - 40 * 24 * 3600,
                                items: { data: [{ price: { id: "price_live_pro" } }] },
                                current_period_end: nowSec - 60,
                                trial_end: null,
                                cancel_at_period_end: false,
                            },
                        ],
                    }),
                },
                invoices: {
                    list: async () => ({ data: [{ status: "paid", amount_paid: 2900 }] }),
                },
            }),
        }));

        const mod = await import("./billing");
        const tier = await mod.refreshTierFromStripeForUid("uid_grace");
        expect(tier).toBe("pro");

        const stored = docs.get("kloner_users/uid_grace") || {};
        expect(stored.tier).toBe("pro");
        expect(stored.stripeStatus).toBe("past_due");
    });

    it("effectiveTierFromStripeSubscription: incomplete with a future period end maps to free", async () => {
        const { db } = createFirestoreMock({});
        installFirebaseAdminMock(db);

        // Stripe isn't needed for effectiveTierFromStripeSubscription, but billing.ts imports it at module load.
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }),
        }));

        const mod = await import("./billing");
        const nowSec = Math.floor(Date.now() / 1000);
        const futurePeriodEnd = nowSec + 30 * 24 * 3600;

        // Regression test (SEC-2026-12-01-02): an incomplete subscription is
        // a payment that never completed (for example a 3D Secure check that
        // is still open), so even with a future period end it gets no paid
        // access. Before the fix, incomplete sat in the payment-failure
        // grace set and mapped to the paid tier.
        expect(
            mod.effectiveTierFromStripeSubscription({
                mappedTier: "pro",
                status: "incomplete",
                currentPeriodEnd: futurePeriodEnd,
                trialEnd: null,
                cancelAtPeriodEnd: false,
                created: nowSec - 3600,
            }),
        ).toBe("free");
        expect(
            mod.effectiveTierFromStripeSubscription({
                mappedTier: "pro",
                status: "incomplete_expired",
                currentPeriodEnd: futurePeriodEnd,
                trialEnd: null,
                cancelAtPeriodEnd: false,
                created: nowSec - 3600,
            }),
        ).toBe("free");

        // The grace window still applies to customers who already paid once.
        expect(
            mod.effectiveTierFromStripeSubscription({
                mappedTier: "pro",
                status: "past_due",
                currentPeriodEnd: nowSec - 60,
                trialEnd: null,
                cancelAtPeriodEnd: false,
                created: nowSec - 3600,
                hasEverPaid: true,
            }),
        ).toBe("pro");

        // Jan 1 regression: trial ended early for deploy, first US$29
        // invoice needs 3DS, subscription is past_due with a future
        // unpaid period end, and only a $0 trial invoice was ever paid.
        // Never-paid past_due/unpaid gets no grace at all.
        for (const status of ["past_due", "unpaid"]) {
            expect(
                mod.effectiveTierFromStripeSubscription({
                    mappedTier: "pro",
                    status,
                    currentPeriodStart: nowSec - 3600,
                    currentPeriodEnd: futurePeriodEnd,
                    trialEnd: nowSec - 3600,
                    cancelAtPeriodEnd: false,
                    created: nowSec - 7200,
                    hasEverPaid: false,
                }),
            ).toBe("free");
        }

        // Paid renewal failure: grace anchors to the unpaid period start,
        // not its future end, so it expires 3 days after renewal failure.
        expect(
            mod.effectiveTierFromStripeSubscription({
                mappedTier: "pro",
                status: "past_due",
                currentPeriodStart: nowSec - 4 * 24 * 3600,
                currentPeriodEnd: futurePeriodEnd,
                trialEnd: null,
                cancelAtPeriodEnd: false,
                created: nowSec - 40 * 24 * 3600,
                hasEverPaid: true,
            }),
        ).toBe("free");
        expect(
            mod.effectiveTierFromStripeSubscription({
                mappedTier: "pro",
                status: "past_due",
                currentPeriodStart: nowSec - 3600,
                currentPeriodEnd: futurePeriodEnd,
                trialEnd: null,
                cancelAtPeriodEnd: false,
                created: nowSec - 40 * 24 * 3600,
                hasEverPaid: true,
            }),
        ).toBe("pro");
    });

    it("refreshTierFromStripeForUid: never-paid past_due trial conversion downgrades to free", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_never_paid": {
                stripeCustomerId: "cus_never_paid",
                tier: "pro",
                tierSource: "stripe",
                stripeStatus: "trialing",
            },
        });
        installFirebaseAdminMock(db);
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";
        const nowSec = Math.floor(Date.now() / 1000);
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [{
                            id: "sub_never_paid",
                            status: "past_due",
                            created: nowSec - 40 * 24 * 3600,
                            items: { data: [{ price: { id: "price_live_pro" }, current_period_start: nowSec - 3600, current_period_end: nowSec + 30 * 24 * 3600 }] },
                            trial_end: nowSec - 3600,
                            cancel_at_period_end: false,
                        }],
                    }),
                },
                invoices: {
                    // Only the $0 trial invoice is paid; US$29 is open.
                    list: async () => ({ data: [{ status: "paid", amount_paid: 0 }] }),
                },
            }),
        }));
        const mod = await import("./billing");
        expect(await mod.refreshTierFromStripeForUid("uid_never_paid")).toBe("free");
        const stored = docs.get("kloner_users/uid_never_paid") || {};
        expect(stored.tier).toBe("free");
        expect(stored.stripeStatus).toBe("past_due");
    });

    it("refreshTierFromStripeForUid: downgrades after payment-failure grace expires", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_grace_expired": {
                stripeCustomerId: "cus_grace_expired",
                tier: "pro",
                tierSource: "stripe",
            },
        });
        installFirebaseAdminMock(db);

        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";
        process.env.STRIPE_SUBSCRIPTION_PAYMENT_GRACE_DAYS = "3";

        const nowSec = Math.floor(Date.now() / 1000);

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({
                        data: [
                            {
                                id: "sub_grace_expired",
                                status: "unpaid",
                                created: nowSec - 20 * 24 * 3600,
                                items: { data: [{ price: { id: "price_live_pro" } }] },
                                current_period_end: nowSec - 10 * 24 * 3600,
                                trial_end: null,
                                cancel_at_period_end: false,
                            },
                        ],
                    }),
                },
            }),
        }));

        const mod = await import("./billing");
        const tier = await mod.refreshTierFromStripeForUid("uid_grace_expired");
        expect(tier).toBe("free");

        const stored = docs.get("kloner_users/uid_grace_expired") || {};
        expect(stored.tier).toBe("free");
        expect(stored.stripeStatus).toBe("unpaid");
    });

    it("refreshTierFromStripeForUid: fixes legacy stale paid tier with no subscription", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_legacy": {
                stripeCustomerId: "cus_legacy",
                tier: "pro",
                tierSource: "stripe",
                stripeStatus: "canceled",
            },
        });
        installFirebaseAdminMock(db);

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                subscriptions: {
                    list: async () => ({ data: [] }),
                },
            }),
        }));

        const mod = await import("./billing");
        const tier = await mod.refreshTierFromStripeForUid("uid_legacy");
        expect(tier).toBe("free");

        const stored = docs.get("kloner_users/uid_legacy") || {};
        expect(stored.tier).toBe("free");
        expect(stored.stripeSubscriptionId).toBeNull();
    });

    it("setUserTierFromStripe: preserves aiEdits bonus on monthly period reset", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_bonus_reset": {
                tier: "pro",
                stripeCurrentPeriodEnd: 1000,
                "credits.aiEdits": {
                    monthlyLimit: 300,
                    remaining: 475,
                    bonusRemaining: 175,
                },
            },
        });
        installFirebaseAdminMock(db);

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }),
        }));

        const mod = await import("./billing");
        await mod.setUserTierFromStripe("uid_bonus_reset", "pro", {
            customerId: "cus_bonus",
            subscriptionId: "sub_bonus",
            status: "active",
            currentPeriodEnd: 2000,
        });

        const stored = docs.get("kloner_users/uid_bonus_reset") || {};
        const bucket = stored["credits.aiEdits"] || {};
        expect(bucket.monthlyLimit).toBe(300);
        expect(bucket.bonusRemaining).toBe(175);
        expect(bucket.remaining).toBe(475);
    });

    it("setUserTierFromStripe: preserves aiEdits bonus when self-healing monthly limit", async () => {
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_bonus_heal": {
                tier: "pro",
                stripeCurrentPeriodEnd: 3000,
                "credits.aiEdits": {
                    monthlyLimit: 15,
                    remaining: 215,
                    bonusRemaining: 200,
                },
            },
        });
        installFirebaseAdminMock(db);

        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }),
        }));

        const mod = await import("./billing");
        await mod.setUserTierFromStripe("uid_bonus_heal", "pro", {
            customerId: "cus_bonus_heal",
            subscriptionId: "sub_bonus_heal",
            status: "active",
            currentPeriodEnd: 3000,
        });

        const stored = docs.get("kloner_users/uid_bonus_heal") || {};
        const bucket = stored["credits.aiEdits"] || {};
        expect(bucket.monthlyLimit).toBe(300);
        expect(bucket.bonusRemaining).toBe(200);
        expect(bucket.remaining).toBe(500);
    });
    it("effectiveTierFromStripeSubscription: paid cancel keeps tier until period end, trial cancel pauses now", async () => {
        const { db } = createFirestoreMock({});
        installFirebaseAdminMock(db);
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }),
        }));
        const mod = await import("./billing");
        const nowSec = Math.floor(Date.now() / 1000);
        const future = nowSec + 10 * 24 * 3600;
        const past = nowSec - 60;
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "active", currentPeriodEnd: future, trialEnd: null, cancelAtPeriodEnd: true })).toBe("pro");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "active", currentPeriodEnd: past, trialEnd: null, cancelAtPeriodEnd: true })).toBe("free");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "trialing", currentPeriodEnd: future, trialEnd: future, cancelAtPeriodEnd: true })).toBe("free");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "active", currentPeriodEnd: future, trialEnd: null, cancelAtPeriodEnd: false })).toBe("pro");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "canceled", currentPeriodEnd: future, trialEnd: null, cancelAtPeriodEnd: true })).toBe("free");
    });

    it("effectiveTierFromStripeSubscription: past_due cancel stays inside existing grace only", async () => {
        const { db } = createFirestoreMock({});
        installFirebaseAdminMock(db);
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }),
        }));
        process.env.STRIPE_SUBSCRIPTION_PAYMENT_GRACE_DAYS = "3";
        const mod = await import("./billing");
        const nowSec = Math.floor(Date.now() / 1000);
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "past_due", currentPeriodEnd: nowSec - 60, trialEnd: null, cancelAtPeriodEnd: true, hasEverPaid: true })).toBe("pro");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "past_due", currentPeriodEnd: nowSec - 10 * 24 * 3600, trialEnd: null, cancelAtPeriodEnd: true })).toBe("free");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "unpaid", currentPeriodEnd: nowSec - 10 * 24 * 3600, trialEnd: null, cancelAtPeriodEnd: true })).toBe("free");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "past_due", currentPeriodStart: nowSec - 60, currentPeriodEnd: nowSec + 30 * 24 * 3600, trialEnd: nowSec - 60, hasEverPaid: null })).toBe("free");
        expect(mod.effectiveTierFromStripeSubscription({ mappedTier: "pro", status: "past_due", currentPeriodStart: nowSec - 60, currentPeriodEnd: nowSec + 30 * 24 * 3600, trialEnd: nowSec - 60, hasEverPaid: false })).toBe("free");
    });

    it("refreshTierFromStripeForUid: paid cancel retains tier and remaining credits, no refill", async () => {
        const periodEnd = Math.floor(Date.now() / 1000) + 10 * 24 * 3600;
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_paid_cancel": {
                stripeCustomerId: "cus_paid_cancel",
                tier: "pro",
                tierSource: "stripe",
                stripeStatus: "active",
                stripeCurrentPeriodEnd: periodEnd,
                "credits.aiEdits": { monthlyLimit: 300, remaining: 41 },
                "credits.snapshot": { monthlyLimit: 100, remaining: 20 },
                "credits.preview": { monthlyLimit: 450, remaining: 90 },
            },
        });
        installFirebaseAdminMock(db);
        process.env.STRIPE_PRICE_PRO_PROD = "price_live_pro";
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [{
                id: "sub_paid_cancel", status: "active", created: periodEnd - 30 * 24 * 3600,
                items: { data: [{ price: { id: "price_live_pro" }, current_period_end: periodEnd }] },
                current_period_end: periodEnd, trial_end: null, cancel_at_period_end: true,
            }] }) } }),
        }));
        const mod = await import("./billing");
        expect(await mod.refreshTierFromStripeForUid("uid_paid_cancel")).toBe("pro");
        const stored = docs.get("kloner_users/uid_paid_cancel") || {};
        expect(stored.tier).toBe("pro");
        expect(stored.stripeCancelAtPeriodEnd).toBe(true);
        expect(stored["credits.aiEdits"].remaining).toBe(41);
        expect(stored["credits.snapshot"].remaining).toBe(20);
        expect(stored["credits.preview"].remaining).toBe(90);
    });

    it("setUserTierFromStripe: restoring same paid period preserves capped remaining credits", async () => {
        const periodEnd = Math.floor(Date.now() / 1000) + 10 * 24 * 3600;
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_restore": {
                tier: "free", stripeStatus: "active", stripeCurrentPeriodEnd: periodEnd,
                "credits.aiEdits": { monthlyLimit: 2, remaining: 1 },
                "credits.snapshot": { monthlyLimit: 100, remaining: 37 },
                "credits.preview": { monthlyLimit: 90, remaining: 55 },
            },
        });
        installFirebaseAdminMock(db);
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({ subscriptions: { list: async () => ({ data: [] }) } }),
        }));
        const mod = await import("./billing");
        await mod.setUserTierFromStripe("uid_restore", "pro", {
            customerId: "cus_restore", subscriptionId: "sub_restore", status: "active",
            currentPeriodEnd: periodEnd, trialEnd: null, cancelAtPeriodEnd: true,
        });
        const stored = docs.get("kloner_users/uid_restore") || {};
        expect(stored["credits.aiEdits"]).toMatchObject({ monthlyLimit: 300, remaining: 1 });
        expect(stored["credits.snapshot"].remaining).toBe(37);
        expect(stored["credits.preview"].remaining).toBe(55);
    });

    it("mirror diagnostic: exact nolantest shape resolves active sunset by customer metadata", async () => {
        const periodEnd = 1801452665;
        const { db, docs } = createFirestoreMock({
            "kloner_users/pcc9ZdvdygdOpZXdP1EziU9WRKD3": {
                tier: "pro",
                tierSource: "override",
                creditsOverrideTier: "pro",
                creditsOverrideUntil: new Date("2027-12-31T23:59:59Z"),
            },
        });
        installFirebaseAdminMock(db);
        const search = jest.fn(async () => ({ data: [{ id: "cus_Vqk8QiAA2wm2op" }] }));
        const list = jest.fn(async () => ({
            data: [{
                id: "sub_1UswYX2HY7DOP4DoYozk6dtz",
                customer: "cus_Vqk8QiAA2wm2op",
                status: "active",
                created: periodEnd - 31 * 24 * 3600,
                items: { data: [{ price: { id: "price_1STz9m2HY7DOP4Do1Y9cbWN9" }, current_period_end: periodEnd }] },
                trial_end: null,
                cancel_at_period_end: true,
                metadata: {},
            }],
        }));
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                customers: { search },
                subscriptions: { list, search: async () => ({ data: [] }) },
            }),
        }));
        const mod = await import("./billing");
        const diagnostic = await mod.mirrorStripeSubscriptionFieldsWithDiagnostic(
            "pcc9ZdvdygdOpZXdP1EziU9WRKD3",
            docs.get("kloner_users/pcc9ZdvdygdOpZXdP1EziU9WRKD3"),
        );
        expect(diagnostic).toMatchObject({
            attempted: true,
            mirrored: true,
            stage: "mirrored",
            hadStoredCustomerId: false,
            hadStoredSubscriptionId: false,
            resolvedStatus: "active",
        });
        expect(search).toHaveBeenCalledWith({
            query: "metadata['firebaseUid']:'pcc9ZdvdygdOpZXdP1EziU9WRKD3'",
            limit: 10,
        });
        const stored = docs.get("kloner_users/pcc9ZdvdygdOpZXdP1EziU9WRKD3") || {};
        expect(stored.stripeCustomerId).toBe("cus_Vqk8QiAA2wm2op");
        expect(stored.stripeSubscriptionId).toBe("sub_1UswYX2HY7DOP4DoYozk6dtz");
        expect(stored.stripeStatus).toBe("active");
        expect(stored.stripeCancelAtPeriodEnd).toBe(true);
        expect(stored.stripeCurrentPeriodEnd).toBe(periodEnd);
        expect(stored.tier).toBe("pro");
        expect(stored.tierSource).toBe("override");
    });

    it("mirror diagnostic: retries same customer from search after first list comes back empty", async () => {
        const periodEnd = Math.floor(Date.now() / 1000) + 31 * 24 * 3600;
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_retry": {
                tier: "pro",
                tierSource: "override",
                stripeCustomerId: "cus_retry",
            },
        });
        installFirebaseAdminMock(db);
        let listCalls = 0;
        const list = jest.fn(async () => {
            listCalls += 1;
            if (listCalls === 1) return { data: [] };
            return {
                data: [{
                    id: "sub_retry",
                    customer: "cus_retry",
                    status: "active",
                    created: periodEnd - 31 * 24 * 3600,
                    items: { data: [{ price: { id: "price_live_pro" }, current_period_end: periodEnd }] },
                    trial_end: null,
                    cancel_at_period_end: true,
                }],
            };
        });
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                customers: { search: async () => ({ data: [{ id: "cus_retry" }] }) },
                subscriptions: { list, search: async () => ({ data: [] }) },
            }),
        }));
        const mod = await import("./billing");
        const diagnostic = await mod.mirrorStripeSubscriptionFieldsWithDiagnostic("uid_retry");
        expect(diagnostic.mirrored).toBe(true);
        expect(listCalls).toBe(2);
        expect(diagnostic.attempts.map((a: any) => a.stage)).toContain("customers_search_customer");
        const stored = docs.get("kloner_users/uid_retry") || {};
        expect(stored.stripeSubscriptionId).toBe("sub_retry");
        expect(stored.stripeCancelAtPeriodEnd).toBe(true);
    });

    it("mirrorStripeSubscriptionFieldsForUid: resolves customer by firebaseUid metadata when unlinked", async () => {
        const periodEnd = Math.floor(Date.now() / 1000) + 31 * 24 * 3600;
        const { db, docs } = createFirestoreMock({
            "kloner_users/uid_unlinked": { tier: "pro", tierSource: "override" },
        });
        installFirebaseAdminMock(db);
        const search = jest.fn(async () => ({ data: [{ id: "cus_unlinked" }] }));
        jest.doMock("@/lib/stripe", () => ({
            __esModule: true,
            getStripe: () => ({
                customers: { search },
                subscriptions: { list: async () => ({ data: [{
                    id: "sub_unlinked", status: "active", created: periodEnd - 30 * 24 * 3600,
                    items: { data: [{ price: { id: "price_live_pro" }, current_period_end: periodEnd }] },
                    current_period_end: periodEnd, trial_end: null, cancel_at_period_end: true,
                }] }) },
            }),
        }));
        const mod = await import("./billing");
        expect(await mod.mirrorStripeSubscriptionFieldsForUid("uid_unlinked")).toBe(true);
        expect(search).toHaveBeenCalledWith({
            query: "metadata['firebaseUid']:'uid_unlinked'",
            limit: 10,
        });
        const stored = docs.get("kloner_users/uid_unlinked") || {};
        expect(stored.stripeCustomerId).toBe("cus_unlinked");
        expect(stored.stripeSubscriptionId).toBe("sub_unlinked");
        expect(stored.stripeStatus).toBe("active");
        expect(stored.stripeCancelAtPeriodEnd).toBe(true);
        expect(stored.stripeCurrentPeriodEnd).toBe(periodEnd);
        expect(stored.tier).toBe("pro");
        expect(docs.get("stripe_customers/cus_unlinked")?.uid).toBe("uid_unlinked");
    });

});

