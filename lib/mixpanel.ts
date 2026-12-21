"use client";

import mixpanel from "mixpanel-browser";

type MixpanelProps = Record<string, unknown>;

const CONSENT_STORAGE_KEY = "kloner.cookieConsent.v1";
export const CONSENT_ACCEPTED_EVENT = "kloner:consent-accepted";

let hasInitAttempted = false;
let hasInitialized = false;
let forcedOptOut = false;
let optInSent = false;

function getToken(): string | undefined {
    const token = process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
    return typeof token === "string" && token.trim().length > 0 ? token.trim() : undefined;
}

function isDisabled(): boolean {
    if (process.env.NEXT_PUBLIC_MIXPANEL_DISABLED === "1") return true;

    // Never run Mixpanel on local dev servers.
    // (Avoids polluting analytics and recording local session replays.)
    try {
        const host = typeof window !== "undefined" ? window.location.hostname : "";
        if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
    } catch {
        // ignore
    }

    return false;
}

function getBlockedUids(): string[] {
    const raw = process.env.NEXT_PUBLIC_MIXPANEL_BLOCK_UIDS;
    if (typeof raw !== "string") return [];
    return raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
}

// Consent gate (2026-12-20): Mixpanel must never initialize, track,
// identify, or record before the visitor chooses "Accept all" in the
// cookie banner, and Reject must truly stop it. Every entry point in
// this module funnels through canUseMixpanel/ensureMixpanelInitialized,
// so gating here covers direct callers (e.g. LoginForm identify/track)
// that bypass the ConsentAwareTracking component gate.
export function hasAnalyticsConsent(): boolean {
    try {
        return typeof window !== "undefined" && window.localStorage.getItem(CONSENT_STORAGE_KEY) === "accepted";
    } catch {
        return false;
    }
}

function canUseMixpanel(): boolean {
    if (!hasAnalyticsConsent()) return false;
    if (forcedOptOut) return false;
    if (isDisabled()) return false;
    if (!getToken()) return false;
    return true;
}

function ensureMixpanelInitialized(): boolean {
    if (!canUseMixpanel()) return false;
    if (hasInitialized) return true;

    try {
        initMixpanel();
    } catch {
        return false;
    }

    return hasInitialized;
}

// opt_in_tracking sends a $opt_in event every call. Send it at most
// once per consent cycle, only when actually opted out.
function optInOnce() {
    if (optInSent) return;
    try {
        if ((mixpanel as any).has_opted_out_tracking?.()) {
            optInSent = true;
            (mixpanel as any).opt_in_tracking?.();
        }
    } catch { /* ignore */ }
}

export function applyMixpanelPrivacyForUid(uid?: string | null): boolean {
    const blockedUids = getBlockedUids();
    const isBlocked = !!uid && blockedUids.includes(uid);

    if (isBlocked) {
        forcedOptOut = true;
        const isReady = ensureMixpanelInitialized();
        if (!isReady) {
            return true;
        }
        try {
            (mixpanel as any).stop_session_recording?.();
        } catch {
            // ignore
        }
        try {
            (mixpanel as any).opt_out_tracking?.({ clear_persistence: true });
        } catch {
            try {
                (mixpanel as any).opt_out_tracking?.();
            } catch {
                // ignore
            }
        }
        try {
            mixpanel.reset();
        } catch {
            // ignore
        }
        return true;
    }

    // If we previously forced opt-out for a blocked uid, allow tracking again for other users.
    if (forcedOptOut) {
        forcedOptOut = false;
        if (ensureMixpanelInitialized()) optInOnce();
    }

    return false;
}

function getRecordSessionsPercent(): number {
    const raw = process.env.NEXT_PUBLIC_MIXPANEL_RECORD_SESSIONS_PERCENT;
    const n = typeof raw === "string" ? Number(raw) : NaN;
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(100, Math.round(n)));
}

function getRecordHeatmapData(): boolean {
    return process.env.NEXT_PUBLIC_MIXPANEL_RECORD_HEATMAP_DATA === "1";
}

export function initMixpanel(): boolean {
    if (hasInitialized) return true;
    // No consent yet: do not burn the one init attempt, a later
    // "Accept all" in the same session must still be able to start.
    if (!hasAnalyticsConsent()) return false;
    if (hasInitAttempted) return false;
    hasInitAttempted = true;

    if (forcedOptOut) return false;
    if (isDisabled()) return false;
    const token = getToken();
    if (!token) return false;

    const recordSessionsPercent = getRecordSessionsPercent();

    try {
        mixpanel.init(token, {
            debug: process.env.NODE_ENV !== "production",
            persistence: "localStorage",
            ignore_dnt: false,
            track_pageview: false,

            // Session Replay (rrweb) is disabled unless explicitly enabled.
            // Set NEXT_PUBLIC_MIXPANEL_RECORD_SESSIONS_PERCENT to a value 1-100.
            record_sessions_percent: recordSessionsPercent,
            record_heatmap_data: recordSessionsPercent > 0 ? getRecordHeatmapData() : false,

            // Uncensor Session Replay recordings (shows text + inputs).
            // Note: rrweb/Mixpanel will still avoid recording password fields.
            record_mask_all_text: false,
            record_mask_all_inputs: false,
        });
        hasInitialized = true;
        // Reject/opt-out persists an opted-out flag in Mixpanel storage.
        // initMixpanel only runs after Accept, so opt back in once or
        // every client event stays dead after Reject -> Accept.
        optInOnce();
        return true;
    } catch {
        return false;
    }
}

function surfaceFromPathname(): string {
    try {
        const path = window.location.pathname;
        if (path.startsWith("/dashboard")) return "dashboard";
        if (path.startsWith("/app-builder") || path.includes("/editor")) return "editor";
        if (path.startsWith("/price")) return "pricing";
        if (path.startsWith("/login")) return "login";
        if (path === "/") return "homepage";
        return "other";
    } catch {
        return "other";
    }
}

// One paywall_viewed per surface+trigger+app per 30 minutes in this tab.
// Server scan-gate paywalls and client dashboard paywalls used to double
// count the same opening; the server event is the record for scan gates
// (DashboardView skips early_generation), this stops client re-fires.
const eventDedupe = new Map<string, number>();

export function trackMixpanel(eventName: string, props?: MixpanelProps): boolean {
    if (!ensureMixpanelInitialized()) return false;
    optInOnce();
    try {
        if ((mixpanel as any).has_opted_out_tracking?.()) return false;
    } catch { /* track attempt below decides */ }
    const merged: MixpanelProps = {
        surface: surfaceFromPathname(),
        consent_status: "accepted",
        ...(props || {}),
    };
    // Dedupe remount/return-url double fires (Dec 21 retest):
    // paywall/preview once per surface+trigger+app per 30 min;
    // Page Viewed once per pathname per 10s (Stripe return strips
    // ?billing/checkoutContext and ?u= churn re-fired dashboard).
    const dedupeWindowMs =
        eventName === "paywall_viewed" || eventName === "preview_viewed" ? 30 * 60 * 1000
        : eventName === "Page Viewed" ? 10 * 1000
        : 0;
    if (dedupeWindowMs > 0) {
        const key = eventName === "Page Viewed"
            ? `Page Viewed:${String(merged.pathname || "")}`
            : `${eventName}:${merged.surface}:${String(merged.trigger || "")}:${String(merged.app_id || "")}`;
        const now = Date.now();
        if (now - (eventDedupe.get(key) || 0) < dedupeWindowMs) return true;
        eventDedupe.set(key, now);
    }
    mixpanel.track(eventName, merged);
    return true;
}

export function identifyMixpanel(distinctId: string, profileProps?: MixpanelProps) {
    if (!ensureMixpanelInitialized()) return;
    mixpanel.identify(distinctId);
    mixpanel.register({ uid: distinctId });
    if (profileProps && Object.keys(profileProps).length > 0) {
        mixpanel.people.set(profileProps);
    }
}

export function resetMixpanel() {
    if (!ensureMixpanelInitialized()) return;
    mixpanel.reset();
}

// Session Replay helpers
export function startMixpanelSessionRecording() {
    if (!ensureMixpanelInitialized()) return;
    (mixpanel as any).start_session_recording?.();
}

export function stopMixpanelSessionRecording() {
    if (!ensureMixpanelInitialized()) return;
    (mixpanel as any).stop_session_recording?.();
}

export function getMixpanelSessionRecordingProperties(): Record<string, unknown> {
    if (!ensureMixpanelInitialized()) return {};
    try {
        const props = (mixpanel as any).get_session_recording_properties?.();
        return props && typeof props === "object" ? props : {};
    } catch {
        return {};
    }
}

export function getMixpanelSessionReplayUrl(): string | null {
    if (!ensureMixpanelInitialized()) return null;
    try {
        const url = (mixpanel as any).get_session_replay_url?.();
        return typeof url === "string" && url.trim() ? url.trim() : null;
    } catch {
        return null;
    }
}

// The distinct_id Mixpanel uses for this browser. The app identifies Mixpanel
// with the Firebase uid (see components/MixpanelClient.tsx), so this is the
// uid whenever the user is signed in.
export function getMixpanelDistinctId(): string | null {
    if (!ensureMixpanelInitialized()) return null;
    try {
        const id = (mixpanel as any).get_distinct_id?.();
        return typeof id === "string" && id.trim() ? id.trim() : null;
    } catch {
        return null;
    }
}

// The $mp_replay_id of the current session recording, or null when no replay
// is in progress (recording disabled, sampled out, or not started yet).
export function getMixpanelReplayId(): string | null {
    const props = getMixpanelSessionRecordingProperties();
    const id = (props as Record<string, unknown>)["$mp_replay_id"];
    return typeof id === "string" && id.trim() ? id.trim() : null;
}

export type MixpanelDebugContext = {
    distinctId: string | null;
    replayId: string | null;
    replayUrl: string | null;
};

// Everything a frontend error report needs so the Slack alert can link
// straight to this user's session replay: the distinct_id, the replay id,
// and the direct replay URL (the exact URL the Mixpanel SDK returns from
// get_session_replay_url()). Attach these fields to the observability ingest
// payload whenever the frontend reports an error.
export function getMixpanelDebugContext(): MixpanelDebugContext {
    return {
        distinctId: getMixpanelDistinctId(),
        replayId: getMixpanelReplayId(),
        replayUrl: getMixpanelSessionReplayUrl(),
    };
}

function newCorrelationId(): string {
    try {
        if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
            return (crypto as Crypto).randomUUID();
        }
    } catch {
        // fall through
    }
    return `req_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`;
}

// Headers to attach to API calls so the backend error alert carries the same
// correlation ID and the same session replay as the frontend.
//   - x-request-id: a fresh correlation id. The backend route-guard adopts it
//     as the request id (and returns it as reqId in error responses), so the
//     frontend error report, the backend alert and the Slack alert all share
//     one id.
//   - x-mixpanel-replay-id: the current $mp_replay_id, so a server-side
//     failure for this request links to the exact session replay.
// Returns the requestId too, so the caller can include it in its own error
// report if the call fails.
export function createApiDebugHeaders(): { headers: Record<string, string>; requestId: string } {
    const requestId = newCorrelationId();
    const headers: Record<string, string> = { "x-request-id": requestId };
    const replayId = getMixpanelReplayId();
    if (replayId) headers["x-mixpanel-replay-id"] = replayId;
    return { headers, requestId };
}

// Called when the visitor rejects optional cookies or reopens cookie
// settings: stop recording, opt out with persistence cleared, and reset
// init state so a later "Accept all" starts clean. No-op if Mixpanel
// never initialized (the normal pre-consent path).
export function optOutMixpanelForConsentWithdrawal() {
    if (!hasInitialized) return;
    try {
        (mixpanel as any).stop_session_recording?.();
    } catch {
        // ignore
    }
    try {
        (mixpanel as any).opt_out_tracking?.({ clear_persistence: true });
    } catch {
        try {
            (mixpanel as any).opt_out_tracking?.();
        } catch {
            // ignore
        }
    }
    try {
        mixpanel.reset();
    } catch {
        // ignore
    }
    hasInitialized = false;
    hasInitAttempted = false;
    eventDedupe.clear();
    optInSent = false;
}
