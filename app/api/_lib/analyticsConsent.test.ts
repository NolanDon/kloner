import {
    hasAnalyticsConsent,
    hasStoredAnalyticsConsent,
    surfaceTriggerForCheckoutContext,
} from "./analyticsConsent";

function reqWithCookie(cookie?: string) {
    return {
        headers: {
            get: (name: string) => (name === "cookie" ? cookie ?? null : null),
        },
    };
}

describe("hasAnalyticsConsent (server cookie gate)", () => {
    it("is true only for an explicit accepted choice", () => {
        expect(hasAnalyticsConsent(reqWithCookie("kloner_cookie_consent=accepted"))).toBe(true);
        expect(
            hasAnalyticsConsent(reqWithCookie("a=1; kloner_cookie_consent=accepted; b=2")),
        ).toBe(true);
    });

    it("fails closed for rejected, unknown, missing, or malformed consent", () => {
        expect(hasAnalyticsConsent(reqWithCookie("kloner_cookie_consent=necessary"))).toBe(false);
        expect(hasAnalyticsConsent(reqWithCookie("kloner_cookie_consent=rejected"))).toBe(false);
        expect(hasAnalyticsConsent(reqWithCookie(""))).toBe(false);
        expect(hasAnalyticsConsent(reqWithCookie(undefined))).toBe(false);
        expect(hasAnalyticsConsent(null)).toBe(false);
        expect(hasAnalyticsConsent(undefined)).toBe(false);
        expect(hasAnalyticsConsent({ headers: null })).toBe(false);
    });
});

describe("hasStoredAnalyticsConsent (webhook gate)", () => {
    it("is true only when the user doc says accepted", () => {
        expect(hasStoredAnalyticsConsent({ analyticsConsent: "accepted" })).toBe(true);
        expect(hasStoredAnalyticsConsent({ analyticsConsent: "necessary" })).toBe(false);
        expect(hasStoredAnalyticsConsent({})).toBe(false);
        expect(hasStoredAnalyticsConsent(null)).toBe(false);
        expect(hasStoredAnalyticsConsent(undefined)).toBe(false);
    });
});

describe("surfaceTriggerForCheckoutContext", () => {
    it("maps every checkout context to a surface and trigger", () => {
        expect(surfaceTriggerForCheckoutContext("dashboard_scan")).toEqual({
            surface: "dashboard",
            trigger: "first_scan_gate",
        });
        expect(surfaceTriggerForCheckoutContext("dashboard_deploy")).toEqual({
            surface: "dashboard",
            trigger: "deploy",
        });
        expect(surfaceTriggerForCheckoutContext("editor_deploy")).toEqual({
            surface: "editor",
            trigger: "deploy",
        });
        expect(surfaceTriggerForCheckoutContext("editor_download")).toEqual({
            surface: "editor",
            trigger: "download",
        });
        expect(surfaceTriggerForCheckoutContext("pricing_page")).toEqual({
            surface: "pricing",
            trigger: "pricing",
        });
    });
});
