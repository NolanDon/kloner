/**
 * Server-side Mixpanel funnel events (don, Dec 16 2026).
 *
 * Mixpanel previously carried only Page Viewed and session events, so no
 * funnel rate could be trusted. These events fire where the truth lives on
 * the server: scan start/accept/fail, paywall blocks, checkout creation,
 * trial creation. Client-only moments (signup, preview viewed, deploy and
 * download clicks) fire through lib/mixpanel.ts trackMixpanel with the same
 * event names.
 *
 * Fire-and-forget: analytics must never block or fail a user request.
 * Props carry no PII beyond the existing uid distinct id, tier, and country.
 */

export type FunnelEventName =
    | "signup_completed"
    | "scan_started"
    | "scan_completed"
    | "scan_failed"
    | "preview_viewed"
    | "paywall_viewed"
    | "trial_started"
    | "deploy_clicked"
    | "download_clicked"
    | "checkout_started";

export type FunnelEventProps = {
    tier?: string | null;
    country?: string | null;
    is_free_first_scan?: boolean;
    trigger?: string;
    stage?: string;
    reason_class?: string;
    route?: string;
    include_trial?: boolean;
    [key: string]: unknown;
};

function getToken(): string | null {
    const token =
        process.env.MIXPANEL_TOKEN ||
        process.env.NEXT_PUBLIC_MIXPANEL_TOKEN ||
        "";
    return token.trim() ? token.trim() : null;
}

export function trackFunnelEventServer(
    event: FunnelEventName,
    uid: string,
    props: FunnelEventProps = {},
): void {
    const token = getToken();
    if (!token || !uid) return;
    if (process.env.NEXT_PUBLIC_MIXPANEL_DISABLED === "1") return;

    const payload = [
        {
            event,
            properties: {
                token,
                distinct_id: uid,
                time: Math.floor(Date.now() / 1000),
                $insert_id: `${event}_${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
                ...props,
            },
        },
    ];

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    void fetch("https://api.mixpanel.com/track", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/plain" },
        body: JSON.stringify(payload),
        signal: controller.signal,
    })
        .catch(() => null)
        .finally(() => clearTimeout(timeout));
}
