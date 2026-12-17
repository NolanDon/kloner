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
 * Delivery (fixed Dec 16 2026 after the live Canada test produced zero
 * funnel events): $insert_id must be a valid Mixpanel insert id (max 36
 * chars, alphanumeric and hyphens), so it is a UUID, not an event_uid_time
 * string Mixpanel rejects. The send runs inside Next after() so Vercel
 * keeps the function alive until Mixpanel answers instead of freezing it
 * when the response returns. A rejected send is logged, never swallowed.
 * Analytics still never blocks or fails a user request.
 * Props carry no PII beyond the existing uid distinct id, tier, and country.
 */

import { after } from "next/server";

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

export function buildFunnelEventPayload(
    event: FunnelEventName,
    uid: string,
    props: FunnelEventProps,
    token: string,
) {
    return [
        {
            event,
            properties: {
                ...props,
                token,
                distinct_id: uid,
                time: Math.floor(Date.now() / 1000),
                $insert_id: crypto.randomUUID(),
            },
        },
    ];
}

async function sendFunnelEvent(
    event: FunnelEventName,
    uid: string,
    props: FunnelEventProps,
    token: string,
): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
        const res = await fetch("https://api.mixpanel.com/track", {
            method: "POST",
            headers: { "content-type": "application/json", accept: "text/plain" },
            body: JSON.stringify(buildFunnelEventPayload(event, uid, props, token)),
            signal: controller.signal,
        });
        const body = (await res.text().catch(() => "")).trim();
        if (!res.ok || body !== "1") {
            console.warn("[funnel] Mixpanel rejected funnel event", {
                event,
                status: res.status,
                body: body.slice(0, 200),
            });
        }
    } catch (err) {
        console.warn("[funnel] Mixpanel funnel event send failed", {
            event,
            error: err instanceof Error ? err.message : String(err),
        });
    } finally {
        clearTimeout(timeout);
    }
}

export function trackFunnelEventServer(
    event: FunnelEventName,
    uid: string,
    props: FunnelEventProps = {},
): void {
    const token = getToken();
    if (!token || !uid) return;
    if (process.env.NEXT_PUBLIC_MIXPANEL_DISABLED === "1") return;

    try {
        after(async () => {
            await sendFunnelEvent(event, uid, props, token);
        });
    } catch {
        // Outside a request scope after() throws; send directly so the
        // event is not lost.
        void sendFunnelEvent(event, uid, props, token);
    }
}
