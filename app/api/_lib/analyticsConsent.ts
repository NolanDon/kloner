/**
 * Analytics consent, server side (don, Dec 21 2026).
 *
 * Hard rule: ALL tracking behind cookie consent. Client Mixpanel/GA/replay
 * already gate on localStorage "kloner.cookieConsent.v1" === "accepted"
 * (lib/mixpanel.ts, components/CookieConsent.tsx). Server funnel events
 * cannot read localStorage, so the choice is mirrored two ways:
 *   1. an essential cookie "kloner_cookie_consent" set when the visitor
 *      chooses (read here on browser-originated API requests), and
 *   2. kloner_users.analyticsConsent, synced by POST /api/analytics-consent
 *      when signed in (read by the Stripe webhook, which has no cookie).
 * Unknown or rejected = no tracking. Every server funnel event must carry
 * analytics_consent: true or trackFunnelEventServer drops it.
 */

export const ANALYTICS_CONSENT_COOKIE = "kloner_cookie_consent";

type HeaderCarrier = {
    headers?: { get?: (name: string) => string | null } | null;
};

export function hasAnalyticsConsent(req: HeaderCarrier | null | undefined): boolean {
    try {
        const cookie = req?.headers?.get?.("cookie") || "";
        for (const part of cookie.split(";")) {
            const [name, ...rest] = part.trim().split("=");
            if (name === ANALYTICS_CONSENT_COOKIE) {
                return decodeURIComponent(rest.join("=") || "") === "accepted";
            }
        }
    } catch {
        // Malformed cookie header: fail closed.
    }
    return false;
}

export function hasStoredAnalyticsConsent(
    userData: Record<string, unknown> | null | undefined,
): boolean {
    return userData?.analyticsConsent === "accepted";
}

export type FunnelSurface = "dashboard" | "editor" | "extension" | "pricing" | "webhook";

/** Checkout context (client-supplied, allow-listed) -> paywall surface + trigger. */
export function surfaceTriggerForCheckoutContext(checkoutContext: string): {
    surface: FunnelSurface;
    trigger: string;
} {
    switch (checkoutContext) {
        case "editor_deploy":
            return { surface: "editor", trigger: "deploy" };
        case "editor_download":
            return { surface: "editor", trigger: "download" };
        case "dashboard_deploy":
            return { surface: "dashboard", trigger: "deploy" };
        case "pricing_page":
            return { surface: "pricing", trigger: "pricing" };
        case "dashboard_scan":
        default:
            return { surface: "dashboard", trigger: "first_scan_gate" };
    }
}
