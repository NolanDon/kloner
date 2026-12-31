import { isDashboardProjectAccessLocked, sunsetDaysRemaining } from "./subscriptionAccess";

describe("dashboard subscription access", () => {
    it("keeps projects open for paid cancellation until period end", () => {
        const nowMs = Date.now();
        expect(isDashboardProjectAccessLocked({
            billingState: "active",
            stripeStatus: "active",
            cancelAtPeriodEnd: true,
            currentPeriodEnd: Math.floor(nowMs / 1000) + 10 * 24 * 3600,
            nowMs,
        })).toBe(false);
    });

    it("locks projects after the paid period ends", () => {
        const nowMs = Date.now();
        expect(isDashboardProjectAccessLocked({
            billingState: "active",
            stripeStatus: "active",
            cancelAtPeriodEnd: true,
            currentPeriodEnd: Math.floor(nowMs / 1000) - 60,
            nowMs,
        })).toBe(true);
    });

    it("locks projects immediately for trial cancellation", () => {
        expect(isDashboardProjectAccessLocked({
            billingState: "trial_cancelled",
            stripeStatus: "trialing",
            cancelAtPeriodEnd: true,
            currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
        })).toBe(true);
    });

    it.each(["canceled", "cancelled"])("locks projects for a %s subscription", (stripeStatus) => {
        expect(isDashboardProjectAccessLocked({ stripeStatus })).toBe(true);
    });

    it("keeps projects available for subscriptions that have not been cancelled", () => {
        expect(isDashboardProjectAccessLocked({
            billingState: "active",
            stripeStatus: "active",
            cancelAtPeriodEnd: false,
        })).toBe(false);
    });

    it("counts sunset days left and reaches zero at period end", () => {
        const nowMs = Date.parse("2026-12-31T12:00:00Z");
        expect(sunsetDaysRemaining(Math.floor(nowMs / 1000) + 10 * 24 * 3600, nowMs)).toBe(10);
        expect(sunsetDaysRemaining(Math.floor(nowMs / 1000) + 3600, nowMs)).toBe(1);
        expect(sunsetDaysRemaining(Math.floor(nowMs / 1000), nowMs)).toBe(0);
        expect(sunsetDaysRemaining(Math.floor(nowMs / 1000) - 60, nowMs)).toBe(0);
        expect(sunsetDaysRemaining(null, nowMs)).toBeNull();
    });

    it("supports the admin-only cancellation preview", () => {
        expect(isDashboardProjectAccessLocked({ previewMode: true })).toBe(true);
    });
});