/**
 * Reject -> Accept regression (Dec 21 live test): Mixpanel persists an
 * opted-out flag on opt_out_tracking, so re-init after Accept must opt
 * back in or every client event stays dead.
 */
const mockMixpanel = {
    init: jest.fn(),
    track: jest.fn(),
    identify: jest.fn(),
    register: jest.fn(),
    reset: jest.fn(),
    people: { set: jest.fn() },
    opt_in_tracking: jest.fn(),
    opt_out_tracking: jest.fn(),
    has_opted_out_tracking: jest.fn(() => false),
    stop_session_recording: jest.fn(),
};

jest.mock("mixpanel-browser", () => ({ __esModule: true, default: mockMixpanel }));

function setupWindow(consent: string | null) {
    const store = new Map<string, string>();
    if (consent) store.set("kloner.cookieConsent.v1", consent);
    (global as any).window = {
        location: { hostname: "kloner.app", pathname: "/dashboard" },
        localStorage: {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
            removeItem: (k: string) => void store.delete(k),
        },
    };
    return store;
}

describe("lib/mixpanel consent gate", () => {
    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        mockMixpanel.has_opted_out_tracking.mockReturnValue(false);
        process.env.NEXT_PUBLIC_MIXPANEL_TOKEN = "test-token";
        delete process.env.NEXT_PUBLIC_MIXPANEL_DISABLED;
    });

    it("does not init or track before consent", async () => {
        setupWindow(null);
        const { trackMixpanel } = await import("./mixpanel");
        expect(trackMixpanel("paywall_viewed", { trigger: "deploy" })).toBe(false);
        expect(mockMixpanel.init).not.toHaveBeenCalled();
        expect(mockMixpanel.track).not.toHaveBeenCalled();
    });

    it("opts back in on init after Accept so Reject -> Accept revives tracking", async () => {
        setupWindow("accepted");
        // Persisted opt-out from the earlier Reject.
        mockMixpanel.has_opted_out_tracking.mockReturnValue(true);
        mockMixpanel.opt_in_tracking.mockImplementation(() => {
            mockMixpanel.has_opted_out_tracking.mockReturnValue(false);
        });
        const { trackMixpanel } = await import("./mixpanel");
        expect(trackMixpanel("preview_viewed", { surface: "editor" })).toBe(true);
        expect(mockMixpanel.init).toHaveBeenCalledTimes(1);
        expect(mockMixpanel.opt_in_tracking).toHaveBeenCalled();
        expect(mockMixpanel.track).toHaveBeenCalledWith(
            "preview_viewed",
            expect.objectContaining({ surface: "editor", consent_status: "accepted" }),
        );
    });

    it("dedupes paywall_viewed per surface+trigger+app", async () => {
        setupWindow("accepted");
        const { trackMixpanel } = await import("./mixpanel");
        const props = { surface: "editor", trigger: "deploy", app_id: "a1" };
        expect(trackMixpanel("paywall_viewed", props)).toBe(true);
        expect(trackMixpanel("paywall_viewed", props)).toBe(true);
        expect(mockMixpanel.track).toHaveBeenCalledTimes(1);
    });
});
