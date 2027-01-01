// app/api/billing/tier/route.test.ts

export {};

/*
  Tests for the critical production behavior:
  - if Firestore tier is still "free" but Stripe fields show active/trialing + sub id,
    the endpoint should force a Stripe refresh (self-heal).
  - if the Firestore mirror is fresh (refreshed from Stripe within ~15 min,
    Stripe-sourced, and consistent with its own Stripe fields), the endpoint
    serves it WITHOUT a Stripe refresh; a stale or contradictory mirror, or
    ?refresh=1, still refreshes. The credits self-heal and live-site
    reconciliation only run when a refresh actually ran (or the tier changed).
*/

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

const refreshTierFromStripeForUid = jest.fn<Promise<string>, [string, any?]>(async () => "pro");
const mirrorStripeSubscriptionFieldsWithDiagnostic = jest.fn<Promise<any>, [string, any?]>(async () => ({
    attempted: true,
    mirrored: true,
    stage: "mirrored",
    attempts: [{ stage: "customers_search", ok: true, count: 1, errorCode: null }],
    hadStoredCustomerId: false,
    hadStoredSubscriptionId: false,
    resolvedStatus: "active",
}));

jest.mock("../../_lib/billing", () => {
    return {
        __esModule: true,
        refreshTierFromStripeForUid: (uid: string, opts?: any) => refreshTierFromStripeForUid(uid, opts),
        mirrorStripeSubscriptionFieldsWithDiagnostic: (uid: string, data?: any) =>
            mirrorStripeSubscriptionFieldsWithDiagnostic(uid, data),
    };
});

jest.mock("../../_lib/route-guard", () => {
    return {
        __esModule: true,
        requireSessionAndMaybeCsrf: async (_req: any, handler: any) => handler({ uid: "uid_1" }),
    };
});

jest.mock("../../_lib/auth", () => {
    return {
        __esModule: true,
        getAdminDb: () => {
            const admin = require("firebase-admin").default;
            return admin.firestore();
        },
    };
});

type Snap = { exists: boolean; data: () => any };

function snap(data: any): Snap {
    return {
        exists: true,
        data: () => ({ ...data }),
    };
}

describe("GET /api/billing/tier", () => {
    beforeEach(() => {
        refreshTierFromStripeForUid.mockClear();
        mirrorStripeSubscriptionFieldsWithDiagnostic.mockClear();
        jest.resetModules();
    });

    it("override comp mirrors the real Stripe subscription sunset instead of masking it", async () => {
        const periodEnd = Math.floor(Date.now() / 1000) + 31 * 86_400;
        const compOnly = snap({
            tierSource: "override",
            tier: "pro",
            creditsOverrideTier: "pro",
            creditsOverrideUntil: new Date(Date.now() + 86_400_000),
        });
        const mirrored = snap({
            tierSource: "override",
            tier: "pro",
            creditsOverrideTier: "pro",
            creditsOverrideUntil: new Date(Date.now() + 86_400_000),
            stripeStatus: "active",
            stripeSubscriptionId: "sub_sunset",
            stripeCancelAtPeriodEnd: true,
            stripeCurrentPeriodEnd: periodEnd,
        });

        let getCount = 0;
        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => {
                            getCount += 1;
                            return getCount === 1 ? compOnly : mirrored;
                        },
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(mirrorStripeSubscriptionFieldsWithDiagnostic).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("pro");
        expect(body.stripeStatus).toBe("active");
        expect(body.stripeSubscriptionId).toBe("sub_sunset");
        expect(body.cancelAtPeriodEnd).toBe(true);
        expect(body.currentPeriodEnd).toBe(periodEnd);
        expect(body.sunsetMirror).toMatchObject({ attempted: true, mirrored: true, stage: "mirrored" });
    });

    it("self-heals when Stripe says trialing but tier is still free", async () => {
        const first = snap({
            tierSource: "stripe",
            tier: "free",
            stripeStatus: "trialing",
            stripeSubscriptionId: "sub_123",
        });
        const second = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "trialing",
            stripeSubscriptionId: "sub_123",
        });

        let getCount = 0;

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => {
                            getCount += 1;
                            return getCount === 1 ? first : second;
                        },
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("pro");
    });

    it("refreshes Stripe when the mirrored tier has no refresh timestamp", async () => {
        const only = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "trialing",
            stripeSubscriptionId: "sub_123",
        });

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => only,
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("pro");
    });

    it("self-heals credits.aiEdits when tier is pro but aiEdits is still free-tier", async () => {
        const stored = {
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_123",
            stripeCurrentPeriodEnd: 1_700_000_000,
            credits: {
                preview: { monthlyLimit: 450, remaining: 450, periodEnd: new Date() },
                snapshot: { monthlyLimit: 100, remaining: 100, periodEnd: new Date() },
                aiEdits: { monthlyLimit: 15, remaining: 15, periodEnd: new Date() },
            },
        };

        const store = { ...stored } as any;
        let setCalls = 0;

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => snap(store),
                        set: async (data: any, _opts?: { merge?: boolean }) => {
                            setCalls += 1;
                            // emulate dot-path merge for the one field we care about
                            if (data && data["credits.aiEdits"]) {
                                store.credits = store.credits || {};
                                store.credits.aiEdits = { ...data["credits.aiEdits"] };
                            }
                        },
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("pro");
        expect(setCalls).toBe(1);
        expect(store.credits.aiEdits.monthlyLimit).toBe(300);
        expect(store.credits.aiEdits.remaining).toBe(300);
    });

    it("ignores trial-cancel override once Stripe is active again", async () => {
        const only = snap({
            tierSource: "override",
            tier: "free",
            tierOverrideReason: "trial_cancelled",
            tierOverrideTier: "free",
            tierOverrideUntil: new Date(Date.now() + 86_400_000),
            stripeStatus: "active",
            stripeCancelAtPeriodEnd: false,
            stripeSubscriptionId: "sub_123",
        });

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => only,
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("pro");
    });

    it("refresh=1 forces refresh", async () => {
        const first = snap({
            tierSource: "stripe",
            tier: "free",
            stripeStatus: "canceled",
            stripeSubscriptionId: "sub_123",
        });
        const second = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "trialing",
            stripeSubscriptionId: "sub_123",
        });

        let getCount = 0;

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => {
                            getCount += 1;
                            return getCount === 1 ? first : second;
                        },
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier?refresh=1" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("pro");
    });

    it("serves a fresh mirror without a Stripe refresh and skips the self-heal write", async () => {
        // Mirror refreshed 1 minute ago, Stripe-sourced, self-consistent.
        // The stored aiEdits bucket is deliberately stale (free-tier limit
        // 15 while tier is pro): the self-heal write must NOT run when no
        // refresh ran, so set must stay uncalled.
        const stored = {
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_123",
            stripeCurrentPeriodEnd: 1_700_000_000,
            tierRefreshedAt: new Date(Date.now() - 60_000),
            credits: {
                aiEdits: { monthlyLimit: 15, remaining: 15, periodEnd: new Date() },
            },
        };

        let setCalls = 0;

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => snap(stored),
                        set: async () => {
                            setCalls += 1;
                        },
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).not.toHaveBeenCalled();
        expect(body.tier).toBe("pro");
        expect(body.source).toBe("stripe");
        expect(body.stripeRefreshError).toBeNull();
        expect(setCalls).toBe(0);
    });

    it("refreshes when the mirror is older than 15 minutes", async () => {
        const only = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_123",
            tierRefreshedAt: new Date(Date.now() - 16 * 60_000),
        });

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => only,
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(refreshTierFromStripeForUid).toHaveBeenCalledWith("uid_1", { allowCached: true });
        expect(body.tier).toBe("pro");
    });

    it("refreshes a fresh mirror when it contradicts a cancellation flag", async () => {
        // Kloner-cancel writes stripeCancelAtPeriodEnd=true without touching
        // `tier`, so a stored "pro" tier with the flag set must never be
        // served from the mirror, however fresh it is.
        const only = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_123",
            stripeCancelAtPeriodEnd: true,
            tierRefreshedAt: new Date(Date.now() - 60_000),
        });

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => only,
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("pro");
    });

    it("refresh=1 forces refresh even on a fresh mirror", async () => {
        const only = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_123",
            tierRefreshedAt: new Date(Date.now() - 60_000),
        });

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => only,
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier?refresh=1" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(refreshTierFromStripeForUid).toHaveBeenCalledWith("uid_1", { force: true });
        expect(body.tier).toBe("pro");
    });

    it("serves a fresh cancelled mirror without refresh or site suspension", async () => {
        const suspendUserLiveSites = jest.fn(async () => ({ suspended: 0, failed: 0 }));
        const sendSiteAccessSuspendedEmail = jest.fn(async () => {});
        jest.doMock("@/app/api/_lib/subscriptionSiteAccess", () => ({
            __esModule: true,
            sendSiteAccessSuspendedEmail,
            shouldEnforceLiveSiteAccess: () => true,
            suspendUserLiveSites,
        }));

        const only = snap({
            tierSource: "stripe",
            tier: "free",
            stripeStatus: "canceled",
            stripeSubscriptionId: "sub_123",
            stripeCancelAtPeriodEnd: false,
            tierRefreshedAt: new Date(Date.now() - 60_000),
        });

        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => only,
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).not.toHaveBeenCalled();
        expect(body.tier).toBe("free");
        expect(suspendUserLiveSites).not.toHaveBeenCalled();
        expect(sendSiteAccessSuspendedEmail).not.toHaveBeenCalled();
    });

    it("runs site suspension after a refresh on a stale cancelled mirror", async () => {
        const suspendUserLiveSites = jest.fn(async () => ({ suspended: 1, failed: 0 }));
        const sendSiteAccessSuspendedEmail = jest.fn(async () => {});
        jest.doMock("@/app/api/_lib/subscriptionSiteAccess", () => ({
            __esModule: true,
            sendSiteAccessSuspendedEmail,
            shouldEnforceLiveSiteAccess: () => true,
            suspendUserLiveSites,
        }));

        refreshTierFromStripeForUid.mockResolvedValueOnce("free");

        const first = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "canceled",
            stripeSubscriptionId: "sub_123",
            stripeCancelAtPeriodEnd: false,
            tierRefreshedAt: new Date(Date.now() - 16 * 60_000),
        });
        const second = snap({
            tierSource: "stripe",
            tier: "free",
            stripeStatus: "canceled",
            stripeSubscriptionId: "sub_123",
            stripeCancelAtPeriodEnd: false,
            tierRefreshedAt: new Date(),
        });

        let getCount = 0;

        const adminMock: any = {
            apps: [{}],
            auth: () => ({
                getUser: async () => ({ email: "user@example.com", displayName: null }),
            }),
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => {
                            getCount += 1;
                            return getCount === 1 ? first : second;
                        },
                        set: async () => {},
                    }),
                }),
            }),
        };

        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));

        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier" } as any);
        const body = await res.json();

        expect(refreshTierFromStripeForUid).toHaveBeenCalledTimes(1);
        expect(body.tier).toBe("free");
        expect(suspendUserLiveSites).toHaveBeenCalledTimes(1);
        expect(suspendUserLiveSites).toHaveBeenCalledWith("uid_1", "payment_failed");
        expect(sendSiteAccessSuspendedEmail).toHaveBeenCalledTimes(1);
    });
    it("paid cancellation keeps tier and does not suspend sites before period end", async () => {
        const suspendUserLiveSites = jest.fn(async () => ({ suspended: 1, failed: 0 }));
        const sendSiteAccessSuspendedEmail = jest.fn(async () => {});
        jest.doMock("@/app/api/_lib/subscriptionSiteAccess", () => ({
            __esModule: true,
            sendSiteAccessSuspendedEmail,
            shouldEnforceLiveSiteAccess: () => true,
            suspendUserLiveSites,
        }));
        const periodEnd = Math.floor(Date.now() / 1000) + 10 * 24 * 3600;
        const only = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_paid_cancel",
            stripeCancelAtPeriodEnd: true,
            stripeCurrentPeriodEnd: periodEnd,
            tierRefreshedAt: new Date(),
            credits: { aiEdits: { monthlyLimit: 300, remaining: 41 } },
        });
        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => only,
                        set: async () => {},
                    }),
                }),
            }),
        };
        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));
        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier?refresh=1" } as any);
        const body = await res.json();
        expect(body.tier).toBe("pro");
        expect(body.billingState).toBe("active");
        expect(body.currentPeriodEnd).toBe(periodEnd);
        expect(body.sunsetMirror).toMatchObject({ attempted: true, mirrored: true, stage: "mirrored" });
        expect(body.cancelAtPeriodEnd).toBe(true);
        expect(suspendUserLiveSites).not.toHaveBeenCalled();
        expect(sendSiteAccessSuspendedEmail).not.toHaveBeenCalled();
    });


    it("exact nolantest shape: paid tier, source stripe, Stripe fields null, mirrors sunset on refresh", async () => {
        const periodEnd = Math.floor(Date.now() / 1000) + 31 * 86_400;
        const before = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: null,
            stripeSubscriptionId: null,
            stripeCurrentPeriodEnd: null,
            stripeCancelAtPeriodEnd: null,
        });
        const after = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_sunset",
            stripeCurrentPeriodEnd: periodEnd,
            stripeCancelAtPeriodEnd: true,
        });
        let getCount = 0;
        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({
                        get: async () => { getCount += 1; return getCount <= 2 ? before : after; },
                        set: async () => {},
                    }),
                }),
            }),
        };
        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));
        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier?refresh=1" } as any);
        const body = await res.json();
        expect(mirrorStripeSubscriptionFieldsWithDiagnostic).toHaveBeenCalledTimes(1);
        expect(body).toMatchObject({
            tier: "pro",
            billingState: "active",
            source: "stripe",
            stripeStatus: "active",
            stripeSubscriptionId: "sub_sunset",
            currentPeriodEnd: periodEnd,
            cancelAtPeriodEnd: true,
            hasSubscriptionHistory: true,
            canDownloadProject: true,
            canDeployProject: true,
        });
        expect(body.sunsetMirror).toMatchObject({ attempted: true, mirrored: true, stage: "mirrored" });
        expect(body.tierRouteVersion).toBe("tier-route-v2-sunset-marker");
    });

    it("paid tier with unresolved mirror still reports sunsetMirror and download entitlement", async () => {
        mirrorStripeSubscriptionFieldsWithDiagnostic.mockResolvedValueOnce({
            attempted: true, mirrored: false, stage: "no_customer", attempts: [],
            hadStoredCustomerId: false, hadStoredSubscriptionId: false, resolvedStatus: null,
        });
        const only = snap({
            tierSource: "stripe",
            tier: "pro",
            stripeStatus: null,
            stripeSubscriptionId: null,
            stripeCurrentPeriodEnd: null,
            stripeCancelAtPeriodEnd: null,
        });
        const adminMock: any = {
            apps: [{}],
            firestore: () => ({
                collection: () => ({
                    doc: () => ({ get: async () => only, set: async () => {} }),
                }),
            }),
        };
        jest.doMock("firebase-admin", () => ({ __esModule: true, default: adminMock }));
        const { GET } = await import("./route");
        const res: any = await GET({ url: "https://example.com/api/billing/tier?refresh=1" } as any);
        const body = await res.json();
        expect(body).toMatchObject({
            tier: "pro", billingState: "active", source: "stripe",
            stripeStatus: null, stripeSubscriptionId: null,
            hasSubscriptionHistory: false,
            canDownloadProject: true, canDeployProject: true,
        });
        expect(body.sunsetMirror).toMatchObject({ attempted: true, mirrored: false, stage: "no_customer" });
        expect(body.tierRouteVersion).toBe("tier-route-v2-sunset-marker");
    });

    it("next config does not shadow tier route with stale functions rewrite", async () => {
        const fs = await import("fs");
        const path = await import("path");
        const config = fs.readFileSync(path.join(process.cwd(), "next.config.mjs"), "utf8");
        expect(config).not.toContain('source: "/api/billing/tier"');
        expect(config).not.toContain("__kloner_tier");
    });

});
