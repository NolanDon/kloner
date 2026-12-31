describe("billing access defaults", () => {
    beforeEach(() => {
        jest.resetModules();
        delete process.env.NEXT_PUBLIC_FREE_EDIT_CREDITS;
        delete process.env.NEXT_PUBLIC_STRIPE_TRIAL_DAYS;
    });

    it("keeps the free edit allowance at two credits by default", async () => {
        const { FREE_EDIT_MONTHLY_CREDITS, STRIPE_TRIAL_DAYS } = await import("./billingAccess");
        const { monthlyLimitFor } = await import("./credits");

        expect(STRIPE_TRIAL_DAYS).toBe(7);
        expect(FREE_EDIT_MONTHLY_CREDITS).toBe(2);
        expect(monthlyLimitFor("free", "edit")).toBe(2);
    });
});

describe("canDownloadProject/canDeployProject exact entitlement", () => {
    it("passes only pro or agency, active status, subscription id present", async () => {
        const { canDownloadProject } = await import("./billingAccess");
        expect(canDownloadProject({ tier: "pro", stripeStatus: "active", stripeSubscriptionId: "sub" })).toBe(true);
        expect(canDownloadProject({ tier: "agency", stripeStatus: "active", stripeSubscriptionId: "sub" })).toBe(true);
        // Trialing, enterprise, basic, missing subscription, and free all
        // stay locked; this is the stored-doc check the page used to run.
        expect(canDownloadProject({ tier: "pro", stripeStatus: "trialing", stripeSubscriptionId: "sub" })).toBe(false);
        expect(canDownloadProject({ tier: "enterprise", stripeStatus: "active", stripeSubscriptionId: "sub" })).toBe(false);
        expect(canDownloadProject({ tier: "basic", stripeStatus: "active", stripeSubscriptionId: "sub" })).toBe(false);
        expect(canDownloadProject({ tier: "pro", stripeStatus: "active" })).toBe(false);
        expect(canDownloadProject({ tier: "free", stripeStatus: "active", stripeSubscriptionId: "sub" })).toBe(false);
        expect(canDownloadProject({})).toBe(false);
    });

    it("passes an unexpired paid tier override (comped Pro) and rejects expired or trial-cancelled overrides", async () => {
        const { canDownloadProject, canDeployProject } = await import("./billingAccess");
        const future = new Date(Date.now() + 86_400_000);
        const past = new Date(Date.now() - 86_400_000);
        expect(canDownloadProject({ tier: "free", tierOverrideTier: "pro", tierOverrideUntil: future })).toBe(true);
        expect(canDownloadProject({ tier: "free", creditsOverrideTier: "agency", creditsOverrideUntil: future })).toBe(true);
        expect(canDownloadProject({ tier: "free", tierOverrideTier: "pro", tierOverrideUntil: past })).toBe(false);
        expect(canDownloadProject({
            tier: "pro",
            stripeStatus: "trialing",
            stripeSubscriptionId: "sub",
            tierOverrideTier: "free",
            tierOverrideUntil: future,
            tierOverrideReason: "trial_cancelled",
        })).toBe(false);
        // Deploy must match download exactly: comped Pro in, trial alone
        // and expired override locked.
        expect(canDeployProject({ tier: "free", tierOverrideTier: "pro", tierOverrideUntil: future })).toBe(true);
        expect(canDeployProject({ tier: "free", creditsOverrideTier: "pro", creditsOverrideUntil: future })).toBe(true);
        expect(canDeployProject({ tier: "pro", stripeStatus: "trialing", stripeSubscriptionId: "sub" })).toBe(false);
        expect(canDeployProject({ tier: "free", tierOverrideTier: "pro", tierOverrideUntil: past })).toBe(false);
        expect(canDeployProject({ tier: "pro", stripeStatus: "canceled", stripeSubscriptionId: "sub" })).toBe(false);
        expect(canDeployProject({ tier: "pro", stripeStatus: "active", stripeSubscriptionId: "sub" })).toBe(true);
    });

    it("passes the comped test-account shape: pro label, raw trialing, override expiry in every stored form", async () => {
        const { canDownloadProject, canDeployProject } = await import("./billingAccess");
        const futureMs = Date.now() + 86_400_000;
        // Exact live shape class: stored tier pro, underlying Stripe
        // trialing with a subscription, Pro credit pools, and a manual
        // paid override whose expiry may be a Firestore Timestamp, its
        // serialized {_seconds} form, epoch ms, epoch seconds, or an ISO
        // string depending on which admin path wrote it. Download passed
        // server-side while deploy stayed paywalled, so both gates must
        // accept every one of these.
        const base = { tier: "pro", stripeStatus: "trialing", stripeSubscriptionId: "sub" };
        for (const until of [
            new Date(futureMs),
            { seconds: Math.floor(futureMs / 1000), nanoseconds: 0 },
            { _seconds: Math.floor(futureMs / 1000), _nanoseconds: 0 },
            { toDate: () => new Date(futureMs) },
            { toMillis: () => futureMs },
            futureMs,
            Math.floor(futureMs / 1000),
            new Date(futureMs).toISOString(),
        ]) {
            expect(canDeployProject({ ...base, tierOverrideTier: "pro", tierOverrideUntil: until })).toBe(true);
            expect(canDownloadProject({ ...base, tierOverrideTier: "pro", tierOverrideUntil: until })).toBe(true);
            expect(canDeployProject({ ...base, creditsOverrideTier: "pro", creditsOverrideUntil: until })).toBe(true);
        }
        // Same shape with an expired override in seconds form stays locked.
        const pastSec = Math.floor((Date.now() - 86_400_000) / 1000);
        expect(canDeployProject({ ...base, tierOverrideTier: "pro", tierOverrideUntil: pastSec })).toBe(false);
    });
    it("paid cancellation downloads/deploys until period end only", async () => {
        const { canDownloadProject, canDeployProject, hasPaidCancellationPeriodAccess } = await import("./billingAccess");
        const future = Math.floor(Date.now() / 1000) + 10 * 24 * 3600;
        const past = Math.floor(Date.now() / 1000) - 60;
        const paidCancel = { tier: "pro", stripeStatus: "active", stripeSubscriptionId: "sub", stripeCancelAtPeriodEnd: true, stripeCurrentPeriodEnd: future };
        expect(hasPaidCancellationPeriodAccess(paidCancel)).toBe(true);
        expect(canDownloadProject(paidCancel)).toBe(true);
        expect(canDeployProject(paidCancel)).toBe(true);
        expect(canDownloadProject({ ...paidCancel, stripeCurrentPeriodEnd: past })).toBe(false);
        expect(canDownloadProject({ ...paidCancel, stripeStatus: "trialing" })).toBe(false);
        expect(canDownloadProject({ ...paidCancel, stripeStatus: "past_due" })).toBe(false);
    });

});
