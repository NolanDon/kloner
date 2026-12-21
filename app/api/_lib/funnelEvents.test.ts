/**
 * Funnel event delivery: valid Mixpanel $insert_id, reserved fields win,
 * send scheduled through Next after(), rejections logged not swallowed.
 */
const mockAfter = jest.fn();

jest.mock("next/server", () => ({
    after: (cb: () => Promise<void>) => mockAfter(cb),
}));

import { buildFunnelEventPayload, trackFunnelEventServer } from "./funnelEvents";

const INSERT_ID_RE = /^[0-9a-f-]{36}$/i;

describe("buildFunnelEventPayload", () => {
    it("uses a valid 36-char UUID $insert_id Mixpanel accepts", () => {
        const [item] = buildFunnelEventPayload(
            "scan_started",
            "a-very-long-firebase-uid-1234567890",
            { tier: "free", country: "CA", is_free_first_scan: true },
            "test-token",
        );
        expect(item.event).toBe("scan_started");
        expect(item.properties.$insert_id).toHaveLength(36);
        expect(item.properties.$insert_id).toMatch(INSERT_ID_RE);
        expect(item.properties.distinct_id).toBe("a-very-long-firebase-uid-1234567890");
        expect(item.properties.token).toBe("test-token");
        expect(item.properties.tier).toBe("free");
        expect(item.properties.is_free_first_scan).toBe(true);
        expect(typeof item.properties.time).toBe("number");
    });

    it("gives every event a unique insert id", () => {
        const a = buildFunnelEventPayload("scan_started", "uid1", {}, "t")[0];
        const b = buildFunnelEventPayload("scan_started", "uid1", {}, "t")[0];
        expect(a.properties.$insert_id).not.toBe(b.properties.$insert_id);
    });

    it("does not let caller props override reserved fields", () => {
        const [item] = buildFunnelEventPayload(
            "paywall_viewed",
            "uid1",
            { token: "evil", $insert_id: "x".repeat(80), distinct_id: "other" } as never,
            "real-token",
        );
        expect(item.properties.token).toBe("real-token");
        expect(item.properties.distinct_id).toBe("uid1");
        expect(item.properties.$insert_id).toMatch(INSERT_ID_RE);
    });
});

describe("trackFunnelEventServer", () => {
    const OLD_ENV = process.env;
    let fetchMock: jest.Mock;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env = { ...OLD_ENV, MIXPANEL_TOKEN: "test-token" };
        delete process.env.NEXT_PUBLIC_MIXPANEL_DISABLED;
        fetchMock = jest.fn(async () => ({
            ok: true,
            status: 200,
            text: async () => "1",
        }));
        global.fetch = fetchMock as never;
        warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterAll(() => {
        process.env = OLD_ENV;
        warnSpy.mockRestore();
    });

    it("schedules the send through after() and posts a valid payload", async () => {
        trackFunnelEventServer("scan_completed", "uid1", { tier: "free", country: "CA", analytics_consent: true });
        expect(mockAfter).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();

        await mockAfter.mock.calls[0][0]();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe("https://api.mixpanel.com/track");
        const payload = JSON.parse(init.body);
        expect(payload[0].event).toBe("scan_completed");
        expect(payload[0].properties.$insert_id).toMatch(INSERT_ID_RE);
        expect(payload[0].properties.token).toBe("test-token");
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it("logs a Mixpanel rejection instead of swallowing it", async () => {
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => "0" });
        trackFunnelEventServer("paywall_viewed", "uid1", { trigger: "second_scan", analytics_consent: true });
        await mockAfter.mock.calls[0][0]();
        expect(warnSpy).toHaveBeenCalledWith(
            "[funnel] Mixpanel rejected funnel event",
            expect.objectContaining({ event: "paywall_viewed", body: "0" }),
        );
    });

    it("falls back to a direct send when after() throws outside a request", async () => {
        mockAfter.mockImplementationOnce(() => {
            throw new Error("after() called outside request");
        });
        trackFunnelEventServer("trial_started", "uid1", { analytics_consent: true });
        await new Promise((r) => setTimeout(r, 10));
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("does nothing without a token or uid", () => {
        delete process.env.MIXPANEL_TOKEN;
        delete process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
        trackFunnelEventServer("scan_started", "uid1", { analytics_consent: true });
        process.env.MIXPANEL_TOKEN = "test-token";
        trackFunnelEventServer("scan_started", "", { analytics_consent: true });
        expect(mockAfter).not.toHaveBeenCalled();
    });
    it("drops every event without explicit analytics consent", () => {
        trackFunnelEventServer("paywall_viewed", "uid1", { trigger: "first_scan_gate" });
        trackFunnelEventServer("checkout_started", "uid1", { analytics_consent: false });
        trackFunnelEventServer("trial_started", "uid1", {
            analytics_consent: undefined,
        });
        expect(mockAfter).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe("buildFunnelEventPayload consent + country + dedupe", () => {
    it("normalizes country and mirrors mp_country_code, strips consent internals", () => {
        const [item] = buildFunnelEventPayload(
            "checkout_started",
            "uid1",
            {
                country: "us",
                surface: "dashboard",
                trigger: "first_scan_gate",
                plan: "pro",
                analytics_consent: true,
                dedupe_key: "checkout_started:cs_123",
            },
            "t",
        );
        expect(item.properties.country).toBe("US");
        expect(item.properties.mp_country_code).toBe("US");
        expect(item.properties.surface).toBe("dashboard");
        expect(item.properties.trigger).toBe("first_scan_gate");
        expect(item.properties.plan).toBe("pro");
        expect(item.properties.consent_status).toBe("accepted");
        expect((item.properties as Record<string, unknown>).analytics_consent).toBeUndefined();
        expect((item.properties as Record<string, unknown>).dedupe_key).toBeUndefined();
    });

    it("same dedupe_key yields the same $insert_id, different keys differ", () => {
        const a = buildFunnelEventPayload("subscription_paid", "u", { dedupe_key: "subscription_paid:in_1" }, "t")[0];
        const b = buildFunnelEventPayload("subscription_paid", "u", { dedupe_key: "subscription_paid:in_1" }, "t")[0];
        const c = buildFunnelEventPayload("subscription_paid", "u", { dedupe_key: "subscription_paid:in_2" }, "t")[0];
        expect(a.properties.$insert_id).toBe(b.properties.$insert_id);
        expect(a.properties.$insert_id).not.toBe(c.properties.$insert_id);
        expect(a.properties.$insert_id).toMatch(INSERT_ID_RE);
    });

    it("null country stays null with no mp_country_code", () => {
        const [item] = buildFunnelEventPayload("trial_started", "u", { country: null }, "t");
        expect(item.properties.country).toBeNull();
        expect(item.properties.mp_country_code).toBeUndefined();
    });
});
