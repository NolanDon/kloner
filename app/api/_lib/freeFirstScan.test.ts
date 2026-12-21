/**
 * Option A eligibility: Stripe-paid countries free first scan, exactly once, fail closed.
 */
const mockRunTransaction = jest.fn();
const mockCollection = jest.fn(() => ({ doc: jest.fn(() => ({})) }));

jest.mock("./auth", () => ({
    getAdminDb: () => ({
        collection: mockCollection,
        runTransaction: mockRunTransaction,
    }),
}));

import {
    evaluateFreeFirstScan,
    freeFirstScanStateForClient,
    reserveFreeFirstScan,
    FREE_FIRST_SCAN_RESERVATION_MS,
    freeScanFailureResponse,
} from "./freeFirstScan";

const NOW = Date.UTC(2026, 11, 16, 17, 0, 0);

describe("evaluateFreeFirstScan", () => {
    it("allows a US free account that has not used the free scan", () => {
        expect(evaluateFreeFirstScan({ country: "US", userData: {}, nowMs: NOW })).toEqual({
            eligible: true,
            reason: "eligible",
        });
    });

    it("allows a Canada free account that has not used the free scan", () => {
        expect(evaluateFreeFirstScan({ country: "CA", userData: {}, nowMs: NOW })).toEqual({
            eligible: true,
            reason: "eligible",
        });
    });

    it("blocks a Canada second scan once the free scan is used", () => {
        expect(
            evaluateFreeFirstScan({
                country: "CA",
                userData: { freeFirstScanUsedAt: new Date(NOW - 1000) },
                nowMs: NOW,
            }),
        ).toEqual({ eligible: false, reason: "already_used" });
    });

    it("blocks the second scan once the free scan is used", () => {
        expect(
            evaluateFreeFirstScan({
                country: "US",
                userData: { freeFirstScanUsedAt: new Date(NOW - 1000) },
                nowMs: NOW,
            }),
        ).toEqual({ eligible: false, reason: "already_used" });
    });

    it("allows newly eligible Stripe-paid countries GB and IN", () => {
        for (const country of ["GB", "IN"]) {
            expect(evaluateFreeFirstScan({ country, userData: {}, nowMs: NOW })).toEqual({
                eligible: true,
                reason: "eligible",
            });
        }
    });

    it("blocks GB and IN second scans once the free scan is used", () => {
        for (const country of ["GB", "IN"]) {
            expect(
                evaluateFreeFirstScan({
                    country,
                    userData: { freeFirstScanUsedAt: new Date(NOW - 1000) },
                    nowMs: NOW,
                }),
            ).toEqual({ eligible: false, reason: "already_used" });
        }
    });

    it("leaves other countries on the current gate", () => {
        for (const country of ["DE", "FR", "JP"]) {
            expect(evaluateFreeFirstScan({ country, userData: {}, nowMs: NOW }).eligible).toBe(false);
        }
    });

    it("fails closed when country is unknown", () => {
        expect(evaluateFreeFirstScan({ country: null, userData: {}, nowMs: NOW })).toEqual({
            eligible: false,
            reason: "country_not_eligible",
        });
    });

    it("blocks a concurrent second request while a reservation is live", () => {
        expect(
            evaluateFreeFirstScan({
                country: "US",
                userData: {
                    freeFirstScanReservationId: "res-1",
                    freeFirstScanReservedAt: new Date(NOW - 1000),
                },
                nowMs: NOW,
            }),
        ).toEqual({ eligible: false, reason: "already_reserved" });
    });

    it("a failed scan does not burn the free scan: expired reservation is eligible again", () => {
        expect(
            evaluateFreeFirstScan({
                country: "US",
                userData: {
                    freeFirstScanReservationId: "res-1",
                    freeFirstScanReservedAt: new Date(NOW - FREE_FIRST_SCAN_RESERVATION_MS - 1),
                },
                nowMs: NOW,
            }).eligible,
        ).toBe(true);
    });
});

describe("freeFirstScanStateForClient", () => {
    it("reports eligible and not used for a fresh US account", () => {
        expect(freeFirstScanStateForClient({ country: "US", userData: {}, nowMs: NOW })).toEqual({
            eligible: true,
            used: false,
        });
    });

    it("reports used after consumption", () => {
        expect(
            freeFirstScanStateForClient({
                country: "US",
                userData: { freeFirstScanUsedAt: new Date(NOW) },
                nowMs: NOW,
            }),
        ).toEqual({ eligible: false, used: true });
    });
});

describe("reserveFreeFirstScan", () => {
    beforeEach(() => jest.clearAllMocks());

    it("does not touch Firestore for ineligible countries", async () => {
        const result = await reserveFreeFirstScan({ uid: "u1", country: "DE", ip: "1.2.3.4", nowMs: NOW });
        expect(result).toEqual({ ok: false, reason: "country_not_eligible" });
        expect(mockRunTransaction).not.toHaveBeenCalled();
    });

    it("reserves for an eligible US account and counts the IP attempt", async () => {
        const sets: unknown[] = [];
        mockRunTransaction.mockImplementation(async (fn: any) =>
            fn({
                get: async () => ({ exists: true, data: () => ({}) }),
                set: (_ref: unknown, data: unknown) => sets.push(data),
            }),
        );
        const result = await reserveFreeFirstScan({ uid: "u1", country: "US", ip: "1.2.3.4", nowMs: NOW });
        expect(result.ok).toBe(true);
        expect(sets).toHaveLength(2);
    });

    it("throttles when the IP hourly limit is reached", async () => {
        let call = 0;
        mockRunTransaction.mockImplementation(async (fn: any) =>
            fn({
                get: async () => {
                    call += 1;
                    return call === 1
                        ? { exists: true, data: () => ({}) }
                        : { exists: true, data: () => ({ count: 5 }) };
                },
                set: jest.fn(),
            }),
        );
        const result = await reserveFreeFirstScan({ uid: "u1", country: "US", ip: "1.2.3.4", nowMs: NOW });
        expect(result).toEqual({ ok: false, reason: "ip_throttled" });
    });
});

describe("freeScanFailureResponse (US-first: glitches never paywall)", () => {
    it("paywalls only already_used and country_not_eligible", () => {
        expect(freeScanFailureResponse("already_used")).toMatchObject({ status: 402, paywall: true });
        expect(freeScanFailureResponse("country_not_eligible")).toMatchObject({ status: 402, paywall: true });
    });
    it("returns retry errors, not paywall, for transient failures", () => {
        expect(freeScanFailureResponse("lookup_failed")).toMatchObject({ status: 503, paywall: false });
        expect(freeScanFailureResponse("ip_throttled")).toMatchObject({ status: 429, paywall: false });
        expect(freeScanFailureResponse("already_reserved")).toMatchObject({ status: 409, paywall: false });
    });
});
