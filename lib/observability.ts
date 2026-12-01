import { createHash } from "crypto";
import { redactDiagnosticUrl } from "./diagnostic-url";
import { getAdminDb } from "@/app/api/_lib/auth";

// ---------------------------------------------------------------------------
// DEBUGGING RUNBOOK — Slack alert -> session replay -> code
// (full version: docs/observability-debug-runbook.md)
//
// Every error/critical alert carries the four things needed to debug it:
//   1. Distinct ID — the Mixpanel distinct_id. The frontend identifies
//      Mixpanel with the Firebase uid (components/MixpanelClient.tsx), so
//      the alert's User IS the distinct_id. Paste it into the Mixpanel
//      Session Replay feed search (it searches by user ID) or the Users page.
//   2. Replay link — a direct link to the user's session replay, built in
//      exactly the format the Mixpanel JS SDK returns from
//      get_session_replay_url():
//        https://mixpanel.com/projects/replay-redirect?replay_id=...&distinct_id=...&token=...
//      The client captures its $mp_replay_id and sends it with error reports
//      (lib/mixpanel.ts getMixpanelDebugContext) and on API calls via the
//      x-mixpanel-replay-id header, which route-guard forwards here. When no
//      replay was captured for the session, the alert says so and gives the
//      distinct_id + time to search the replay feed with instead.
//   3. Request ID — the correlation ID shared by the frontend, the backend
//      and this alert. The client generates one per API call
//      (x-request-id, lib/mixpanel.ts createApiDebugHeaders) and the backend
//      adopts it; the API error response also returns it as reqId.
//   4. Commit SHA — the deployed Vercel commit (VERCEL_GIT_COMMIT_SHA) with
//      a link to that exact commit on GitHub, so the alert maps to the code
//      that was actually running when the error happened.
// ---------------------------------------------------------------------------

export type ObservabilitySeverity = "critical" | "error" | "warning" | "info";

type ExtraData = Record<string, unknown>;

export type ObservabilityEvent = {
    source: "vercel" | "fly" | "frontend" | "internal";
    severity: ObservabilitySeverity;
    alwaysNotifySlack?: boolean;
    slackColor?: string;
    component?: "browser" | "nextjs-server" | "fly-backend" | "internal";
    statusCode?: number;
    route?: string;
    method?: string;
    page?: string;
    action?: string;
    userId?: string;
    requestId?: string;
    message: string;
    errorName?: string;
    stack?: string;
    url?: string;
    environment?: string;
    service?: string;
    tags?: string[];
    extra?: ExtraData;
    occurredAt?: string;
    // Debug linkage (see runbook above). distinctId is the Mixpanel
    // distinct_id; it defaults to userId because the frontend identifies
    // Mixpanel with the Firebase uid.
    distinctId?: string;
    // $mp_replay_id for the user's current Mixpanel session recording.
    sessionReplayId?: string;
    // Direct replay link. Accepted from callers for backward compatibility
    // but NEVER trusted: sanitizeEvent ignores it and always builds the link
    // server-side from sessionReplayId (see buildMixpanelReplayUrl).
    sessionReplayUrl?: string;
    // Deployed commit SHA. When absent, it is read from the Vercel env.
    commitSha?: string;
};

type StoredEvent = ObservabilityEvent & {
    createdAt: Date;
    fingerprint: string;
};

const MAX_STACK_CHARS = 12000;
const MAX_MESSAGE_CHARS = 1000;
const MAX_TEXT_CHARS = 2800;
const MAX_STACK_BLOCK_CHARS = 2400;
const MAX_SLACK_CONTEXT_FIELDS = 4;
const FRONTEND_LABEL = "[FRONTEND]";
const PROXY_LABEL = "[PROXY]";

function isFrontendOrigin(event: Pick<ObservabilityEvent, "source" | "extra">): boolean {
    if (event.source === "frontend") return true;
    const requestContext = (event.extra as Record<string, unknown> | undefined)?.requestContext as
        | Record<string, unknown>
        | undefined;
    return String(requestContext?.callerType || "").trim().toLowerCase() === "frontend-browser";
}

function isProxyOrigin(event: Pick<ObservabilityEvent, "route" | "service" | "source" | "extra">): boolean {
    const route = String(event.route || "").trim().toLowerCase();
    const service = String(event.service || "").trim().toLowerCase();
    if (service.includes("url-generate-proxy")) return true;
    if (service.endsWith("-proxy")) return true;
    if (route === "/api/private/generate") return true;
    return false;
}

function getAlertLabel(event: Pick<ObservabilityEvent, "route" | "service" | "source" | "extra">): string {
    if ((event as ObservabilityEvent).component === "nextjs-server") return "[SERVER / VERCEL]";
    if ((event as ObservabilityEvent).component === "fly-backend") return "[BACKEND]";
    if (isFrontendOrigin(event)) return FRONTEND_LABEL;
    if (isProxyOrigin(event)) return PROXY_LABEL;
    if (event.source === "vercel") return "[SERVER / VERCEL]";
    if (event.source === "fly") return "[BACKEND]";
    return "";
}

function withAlertLabel(event: Pick<ObservabilityEvent, "route" | "service" | "source" | "extra">, text: string): string {
    const label = getAlertLabel(event);
    if (!label) return text;
    const trimmed = text.trim();
    if (!trimmed) return label;
    if (trimmed.startsWith(label)) return trimmed;
    return `${label} ${trimmed}`;
}

function envName() {
    return process.env.VERCEL_ENV || process.env.NODE_ENV || "unknown";
}

function getSlackWebhookUrl() {
    return (
        process.env.SLACK_ERROR_WEBHOOK_URL ||
        process.env.SLACK_WEBHOOK_URL ||
        ""
    ).trim();
}

function getSlackChannel() {
    return (process.env.SLACK_ERROR_CHANNEL || "").trim();
}

function getProjectLabel(event?: Pick<ObservabilityEvent, "source" | "component">) {
    if (event?.source === "fly" || event?.component === "fly-backend") return "kloner-backend";
    return (process.env.OBS_PROJECT_NAME || "kloner").trim();
}

// The Mixpanel project token (NEXT_PUBLIC_MIXPANEL_TOKEN). This is a public
// token: it is already shipped to every browser in the client bundle, so
// using it in a Slack replay link exposes nothing new.
function getMixpanelProjectToken(): string {
    return (process.env.NEXT_PUBLIC_MIXPANEL_TOKEN || "").trim();
}

// A real Mixpanel $mp_replay_id is an opaque id (a UUID from the Mixpanel
// SDK, or a short id of the same shape). Only accept ids made of letters,
// digits, "_" and "-", 8 to 128 chars long: anything else (a URL, markup,
// a query string) is not an id and must never become a link.
function isPlausibleMixpanelReplayId(value?: string | null): boolean {
    const id = (value || "").trim();
    if (id.length < 8 || id.length > 128) return false;
    return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id);
}

// Build the direct session-replay link in exactly the format the Mixpanel JS
// SDK returns from get_session_replay_url() (mixpanel-js
// src/recorder-manager.js):
//   https://mixpanel.com/projects/replay-redirect?replay_id=<id>&distinct_id=<id>&token=<project token>
// The token (not the numeric project id) is what the redirect needs to
// resolve the project. Returns "" when there is no replay id or no token.
// The replay id must look like a real Mixpanel id: a client-supplied id
// that does not match is rejected, so a forged id can never smuggle a
// different URL into the link.
export function buildMixpanelReplayUrl(replayId?: string | null, distinctId?: string | null): string {
    const id = (replayId || "").trim();
    const token = getMixpanelProjectToken();
    if (!id || !token) return "";
    if (!isPlausibleMixpanelReplayId(id)) return "";
    const params = new URLSearchParams({
        replay_id: id,
        token,
    });
    const distinct = (distinctId || "").trim();
    if (distinct) params.set("distinct_id", distinct);
    return `https://mixpanel.com/projects/replay-redirect?${params.toString()}`;
}

// The commit that is actually deployed. Vercel injects VERCEL_GIT_COMMIT_SHA
// into the runtime env of serverless functions; NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA
// is accepted as a fallback for environments that set it explicitly.
function getDeployedCommitSha(): string {
    return (
        (process.env.VERCEL_GIT_COMMIT_SHA || "").trim() ||
        (process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA || "").trim()
    );
}

function getGithubRepoUrl(): string {
    return (process.env.OBS_GITHUB_REPO_URL || "https://github.com/NolanDon/kloner").trim().replace(/\/+$/, "");
}

function buildGithubCommitUrl(sha: string): string {
    const base = getGithubRepoUrl();
    if (!base || !sha) return "";
    return `${base}/commit/${encodeURIComponent(sha)}`;
}

function buildSlackDedupeId(event: Pick<StoredEvent, "source" | "action" | "statusCode" | "userId" | "requestId" | "url" | "page" | "message" | "errorName" | "extra">): string {
    if (event.action === "vercel.oauth.callback" && typeof event.extra?.oauthIncidentKey === "string") {
        return createHash("sha256").update(`oauth|${event.source}|${event.extra.oauthIncidentKey}`).digest("hex");
    }
    const requestId = event.action === "url_scan_failed"
        ? String(event.requestId || "")
        : "";
    const material = [
        event.source,
        event.action || "",
        event.statusCode || "",
        event.userId || "",
        requestId,
        event.url || event.page || "",
        event.errorName || "",
        event.message || "",
    ].join("|").toLowerCase();

    return createHash("sha256").update(material).digest("hex");
}

function shouldCaptureEvent(event: ObservabilityEvent): boolean {
    if (event.severity === "critical") return true;
    if (typeof event.statusCode === "number" && event.statusCode >= 500) return true;
    if (typeof event.statusCode === "number" && event.statusCode >= 400 && event.severity === "error") return true;
    return false;
}

function severityEmoji(severity: ObservabilitySeverity): string {
    switch (severity) {
        case "critical":
            return ":rotating_light:";
        case "error":
            return ":x:";
        case "warning":
            return ":warning:";
        default:
            return ":information_source:";
    }
}

function truncate(text: string, limit: number): string {
    if (!text) return "";
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function asOneLine(value: unknown): string {
    if (typeof value !== "string") return "";
    return value.replace(/\s+/g, " ").trim();
}

function normalizeMultiline(value: unknown): string {
    if (typeof value !== "string") return "";
    return value
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function chunkString(text: string, chunkSize: number): string[] {
    if (!text) return [];
    if (text.length <= chunkSize) return [text];

    const chunks: string[] = [];
    let i = 0;
    while (i < text.length) {
        chunks.push(text.slice(i, i + chunkSize));
        i += chunkSize;
    }
    return chunks;
}

function parseCsvSet(raw: string | undefined): Set<string> {
    const out = new Set<string>();
    if (!raw) return out;
    for (const part of raw.split(",")) {
        const v = part.trim();
        if (v) out.add(v);
    }
    return out;
}

function parseCsvList(raw: string | undefined): string[] {
    if (!raw) return [];
    return raw
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
}

function isLocalhostUrl(rawUrl?: string): boolean {
    if (!rawUrl) return false;
    try {
        const u = new URL(rawUrl);
        const host = u.hostname.toLowerCase();
        return host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0" || host === "::1";
    } catch {
        return /localhost|127\.0\.0\.1|0\.0\.0\.0|::1/i.test(rawUrl);
    }
}

function shouldSuppressLocalhostSlackWebhook(): boolean {
    const raw = (process.env.OBS_SUPPRESS_LOCALHOST_SLACK || "").trim().toLowerCase();
    if (raw === "1" || raw === "true" || raw === "yes") return true;
    if (raw === "0" || raw === "false" || raw === "no") return false;

    // Default to surfacing localhost alerts in development so local 5xx failures
    // still exercise the Slack path during testing.
    return process.env.NODE_ENV === "production";
}

function shouldSuppressSlackWebhook(event: StoredEvent): boolean {
    if (event.alwaysNotifySlack) return false;

    if (isLocalhostUrl(event.url) && shouldSuppressLocalhostSlackWebhook()) return true;

    const action = String(event.action || "").toLowerCase();
    const message = String(event.message || "").toLowerCase();
    const tags = Array.isArray(event.tags)
        ? event.tags.map((t) => String(t || "").toLowerCase())
        : [];

    const isLoadingIssue =
        action.includes("preview") ||
        action.includes("iframe") ||
        action.includes("timeout") ||
        message.includes("preview") ||
        message.includes("iframe") ||
        tags.includes("preview") ||
        tags.includes("timeout") ||
        tags.includes("frontend");

    const isUrlScanBackendFailure =
        action.includes("url_scan_failed") ||
        String(event.route || "").includes("/api/private/generate") ||
        String(event.service || "").toLowerCase().includes("url-generate-proxy") ||
        tags.includes("url-scan") ||
        tags.includes("generate") ||
        tags.includes("backend-failure");

    if (isUrlScanBackendFailure) return false;

    // Loading incidents should always reach Slack, even for internally suppressed users.
    if (isLoadingIssue) return false;

    const suppressedUserIds = parseCsvSet(process.env.OBS_SUPPRESS_SLACK_USER_IDS);
    // Backward compatible default for the primary owner UID prefix requested in ops.
    const suppressedUserPrefixes = [
        "FJPV",
        ...parseCsvList(process.env.OBS_SUPPRESS_SLACK_USER_PREFIXES),
    ];

    const userId = (event.userId || "").trim();
    if (userId && suppressedUserIds.has(userId)) return true;
    if (userId && suppressedUserPrefixes.some((prefix) => userId.startsWith(prefix))) return true;

    return false;
}

function toIsoDate(value?: string): string {
    if (!value) return new Date().toISOString();
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return new Date().toISOString();
    return parsed.toISOString();
}

function buildDashboardUrl(eventId: string): string {
    const base = (process.env.OBS_DASHBOARD_BASE_URL || process.env.NEXT_PUBLIC_SITE_URL || "").trim().replace(/\/+$/, "");
    if (!base) return "";
    return `${base}/dashboard/observability?event=${encodeURIComponent(eventId)}`;
}

function cleanContextValue(value: unknown, max = 200): string {
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return "";
    const trimmed = String(value).trim();
    if (!trimmed) return "";
    const clipped = trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
    return clipped.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function shouldIncludeVerboseSlackDetails(): boolean {
    const raw = (process.env.OBS_SLACK_VERBOSE_DETAILS || "").trim().toLowerCase();
    return raw === "1" || raw === "true" || raw === "yes";
}

function compactExtraSummary(extra: ExtraData, eventUrl?: string): Array<[string, string]> {
    return [
        ["Caller", cleanContextValue((extra as any).callerType || (extra as any).caller || (extra as any).requestContext?.callerType, 80)],
        ["Job", cleanContextValue((extra as any).jobId || (extra as any).job || (extra as any).requestContext?.jobId, 120)],
        ["Machine", cleanContextValue((extra as any).machineId || (extra as any).backend?.debug?.machine?.id || (extra as any).backend?.machineId, 120)],
        ["URL", cleanContextValue((extra as any).url || eventUrl || (extra as any).requestContext?.url, 220)],
    ].filter(([, value]) => Boolean(value)) as Array<[string, string]>;
}

function urlScanExtraSummary(extra: ExtraData, eventUrl?: string): Array<[string, string]> {
    return [
        ["Failure reason", cleanContextValue((extra as any).failureReason, 220)],
        ["Pages captured", cleanContextValue((extra as any).totalPlanned, 80)],
        ["Backend status", cleanContextValue((extra as any).backendStatus ?? (extra as any).upstreamStatus ?? (extra as any).statusCode, 80)],
        ["Backend code", cleanContextValue((extra as any).backendCode ?? (extra as any).upstreamCode ?? (extra as any).responseCode ?? (extra as any).code, 120)],
        ["Backend req", cleanContextValue((extra as any).backendRequestId ?? (extra as any).upstreamRequestId ?? (extra as any).reqId, 120)],
        ["Backend source", cleanContextValue((extra as any).backendSource ?? (extra as any).upstreamSource ?? (extra as any).service, 120)],
        ["Backend reason", cleanContextValue((extra as any).backendMessage ?? (extra as any).upstreamMessage ?? (extra as any).responseError ?? (extra as any).reason ?? (extra as any).message, 220)],
        ["Browser code", cleanContextValue((extra as any).uiCode, 120)],
        ["Browser reason", cleanContextValue((extra as any).uiMessage, 500)],
        ["URL", cleanContextValue((extra as any).url || eventUrl || (extra as any).requestContext?.url, 220)],
    ].filter(([, value]) => Boolean(value)) as Array<[string, string]>;
}

function shouldUseUrlScanSummary(event: Pick<StoredEvent, "route" | "service" | "action" | "tags">): boolean {
    const route = String(event.route || "").toLowerCase();
    const service = String(event.service || "").toLowerCase();
    const action = String(event.action || "").toLowerCase();
    const tags = Array.isArray(event.tags) ? event.tags.map((tag) => String(tag || "").toLowerCase()) : [];
    return (
        action.includes("url_scan_failed") ||
        route === "/api/private/generate" ||
        service.includes("url-generate-proxy") ||
        tags.includes("url-scan") ||
        tags.includes("backend-failure")
    );
}

function compactUrlScanSlackText(event: StoredEvent): string {
    const extra = (event.extra && typeof event.extra === "object") ? event.extra as any : {};
    const url = String(extra.url || extra.requestContext?.url || event.url || "");
    let linkedUrl = cleanContextValue(url, 220);
    try {
        const parsed = new URL(url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            linkedUrl = `<${parsed.toString()}|${cleanContextValue(parsed.hostname, 100)}>`;
        }
    } catch {
        // Keep the escaped plain URL when the event does not contain a valid URL
    }

    const fields: string[] = [];
    const action = event.action || "";
    const status = typeof event.statusCode === "number" ? String(event.statusCode) : "";
    const code = cleanContextValue(extra.backendCode ?? extra.upstreamCode ?? extra.responseCode ?? extra.code, 100);
    const reason = cleanContextValue(extra.failureReason ?? extra.backendMessage ?? extra.upstreamMessage ?? extra.responseError ?? extra.reason, 160);
    const requestId = cleanContextValue(extra.backendRequestId ?? extra.upstreamRequestId ?? extra.reqId ?? event.requestId, 100);

    if (action === "url_scan_failed") {
        fields.push(`Failed${status ? ` (${status})` : ""}`);
        if (code) fields.push(code);
        if (reason) fields.push(reason);
    } else if (action === "url_scan_accepted") {
        fields.push(`Accepted${status ? ` (${status})` : ""}`);
        if (code) fields.push(code);
    } else if (action === "url_scan_succeeded") {
        fields.push("Completed");
    } else {
        fields.push("Started");
    }

    if (linkedUrl) fields.push(linkedUrl);
    if (requestId) fields.push(`req ${requestId}`);
    if (event.userId) fields.push(`user ${cleanContextValue(event.userId, 80)}`);
    if (event.occurredAt) {
        const timestamp = new Date(event.occurredAt);
        fields.push(Number.isNaN(timestamp.getTime())
            ? cleanContextValue(event.occurredAt, 24)
            : `${timestamp.toISOString().slice(11, 19)}Z`);
    }
    return fields.join(" · ");
}

function toSlackBlocks(event: StoredEvent, eventId: string) {
    const route = event.route || event.page || "n/a";
    // Reports that arrived without a token are marked in the alert, so a
    // forged report never looks like a trusted one.
    const unauthenticatedReport = Boolean((event.extra as any)?.unauthenticatedReport);
    const user = event.userId || (event.extra?.identityStatus ? `unverified (${event.extra.identityStatus})` : "anonymous");
    const reqId = event.requestId || "n/a";
    const status = typeof event.statusCode === "number" ? String(event.statusCode) : "n/a";
    const env = event.environment || envName();
    const isUrlScan = event.action?.startsWith("url_scan_");
    const scanResultLabel = event.action === "url_scan_started"
        ? "SCAN STARTED"
        : event.action === "url_scan_succeeded"
            ? "SCAN SUCCEEDED"
            : event.action === "url_scan_accepted"
                ? "SCAN ACCEPTED"
                : "SCAN FAILED";
    const scanEmoji = event.action === "url_scan_started"
        ? ":mag:"
        : event.action === "url_scan_succeeded"
            ? ":white_check_mark:"
            : event.action === "url_scan_accepted"
                ? ":hourglass_flowing_sand:"
                : ":x:";
    const title = isUrlScan
        ? `[SCAN] ${scanEmoji} kloner ${scanResultLabel}`
        : `${severityEmoji(event.severity)} ${getAlertLabel(event)} ${getProjectLabel(event)} ${event.severity.toUpperCase()}${event.statusCode ? ` (${event.statusCode})` : ""}`.replace(/\s+/g, " ").trim();
    const details = [
        `*Source:* ${event.source}`,
        `*Component:* ${event.component || (event.source === "vercel" ? "Next.js server on Vercel" : event.source === "fly" ? "Fly backend" : event.source === "frontend" ? "Browser frontend" : "Internal application")}`,
        `*Route/Page:* ${route}`,
        `*Action:* ${event.action || "n/a"}`,
        `*Method:* ${event.method || "n/a"}`,
        `*Status:* ${status}`,
        `*User:* ${user}`,
        `*Distinct ID:* ${event.distinctId || event.userId || "n/a"}`,
        `*Req ID:* ${reqId}`,
        `*Env:* ${env}`,
        `*Service:* ${event.service || "n/a"}`,
        `*Commit:* ${event.commitSha ? (buildGithubCommitUrl(event.commitSha) ? `<${buildGithubCommitUrl(event.commitSha)}|${cleanContextValue(event.commitSha.slice(0, 12), 12)}>` : cleanContextValue(event.commitSha.slice(0, 12), 12)) : "n/a"}`,
        `*Time:* ${event.occurredAt}`,
        ...(unauthenticatedReport ? [`*Auth:* unauthenticated report (no token)`] : []),
    ].join(" | ");


    const extra = (event.extra && typeof event.extra === "object") ? event.extra : {};
    const verboseSlackDetails = shouldIncludeVerboseSlackDetails();
    const oauthDetails = event.action === "vercel.oauth.callback";
    const contextFields = oauthDetails
        ? Object.entries(extra).filter(([key]) => !["oauthIncidentKey", "requestContext"].includes(key))
            .map(([key, value]) => [key, cleanContextValue(value, 220)] as [string, string]).filter(([, value]) => Boolean(value))
        : verboseSlackDetails
        ? [
            ["Caller", cleanContextValue((extra as any).callerType || (extra as any).caller || (extra as any).requestContext?.callerType, 80)],
            ["IP", cleanContextValue((extra as any).ip || (extra as any).clientIp || (extra as any).requestContext?.ip, 80)],
            ["Browser", cleanContextValue((extra as any).browser || (extra as any).requestContext?.browser, 80)],
            ["UA", cleanContextValue((extra as any).userAgent || (extra as any).ua || (extra as any).requestContext?.userAgent, 220)],
            ["Origin", cleanContextValue((extra as any).origin || (extra as any).requestContext?.origin, 220)],
            ["Referer", cleanContextValue((extra as any).referer || (extra as any).requestContext?.referer, 220)],
            ["Has session", typeof (extra as any).hasSession === "boolean" ? String((extra as any).hasSession) : typeof (extra as any).hasSessionSignals === "boolean" ? String((extra as any).hasSessionSignals) : ""],
            ["Job", cleanContextValue((extra as any).jobId || (extra as any).job || (extra as any).requestContext?.jobId, 120)],
            ["Machine", cleanContextValue((extra as any).machineId || (extra as any).backend?.debug?.machine?.id || (extra as any).backend?.machineId, 120)],
        ].filter(([, value]) => Boolean(value)) as Array<[string, string]>
        : (shouldUseUrlScanSummary(event)
            ? urlScanExtraSummary(extra, event.url)
            : compactExtraSummary(extra, event.url)
        ).slice(0, shouldUseUrlScanSummary(event) ? 7 : MAX_SLACK_CONTEXT_FIELDS);

    const contextBlock = contextFields.length
        ? [
            "*Request Context:*",
            ...contextFields.map(([label, value]) => `${label}: ${value}`),
        ].join("\n")
        : "";

    const stack = truncate(normalizeMultiline(event.stack), MAX_STACK_CHARS);
    // Escape the message before it goes into any mrkdwn block: the message
    // is caller-controlled text, and an unescaped "<https://evil.example|text>"
    // would render as a clickable link in Slack. cleanContextValue escapes
    // <, > and & (the same escaping the context fields already use).
    const message = cleanContextValue(truncate(asOneLine(withAlertLabel(event, event.message)), MAX_MESSAGE_CHARS), MAX_MESSAGE_CHARS);
    const dashboardUrl = buildDashboardUrl(eventId);

    // Debug links: the direct session-replay link is the fastest way to see
    // what the user did. When no replay was captured for the session, say so
    // and give the distinct_id + time so the replay can be found by searching
    // the Mixpanel Session Replay feed by user ID around that time.
    const replayUrl = event.sessionReplayUrl || "";
    const replayLine = replayUrl
        ? `*Replay:* <${replayUrl}|Watch session replay>`
        : event.distinctId
            ? `*Replay:* not captured for this session — search Mixpanel Session Replay by distinct ID \`${cleanContextValue(event.distinctId, 80)}\` around ${event.occurredAt || "this time"}`
            : `*Replay:* not captured for this session (no distinct ID)`;
    const debugLinks = [
        replayLine,
        `*Event:* ${dashboardUrl ? `<${dashboardUrl}|Open in dashboard>` : "n/a"}`,
    ].join("\n");

    const blocks: any[] = [
        {
            type: "header",
            text: {
                type: "plain_text",
                text: truncate(title, 140),
                emoji: true,
            },
        },
        ...(isUrlScan ? [{
            type: "section",
            text: { type: "mrkdwn", text: truncate(compactUrlScanSlackText(event), MAX_TEXT_CHARS) },
        }] : [
            {
                type: "section",
                text: {
                    type: "mrkdwn",
                    text: truncate(`*Message:* ${message}`, MAX_TEXT_CHARS),
                },
            },
            {
                type: "section",
                text: {
                    type: "mrkdwn",
                    text: truncate(details, MAX_TEXT_CHARS),
                },
            },
        ]),
    ];

    if (!isUrlScan && contextBlock) {
        const parts = oauthDetails ? chunkString(contextBlock, MAX_TEXT_CHARS) : [truncate(contextBlock, MAX_TEXT_CHARS)];
        for (const part of parts) {
            blocks.push({ type: "section", text: { type: "mrkdwn", text: part } });
        }
    }

    if (!isUrlScan && event.url && verboseSlackDetails) {
        blocks.push({
            type: "section",
            text: {
                type: "mrkdwn",
                // Escape the URL the same way as the message: it is
                // caller-controlled text, not a link.
                text: truncate(`*URL:* ${cleanContextValue(event.url, 1000)}`, MAX_TEXT_CHARS),
            },
        });
    }

    if (!isUrlScan && stack && verboseSlackDetails) {
        const stackChunks = chunkString(stack, MAX_STACK_BLOCK_CHARS);
        stackChunks.forEach((part, index) => {
            const label = stackChunks.length > 1 ? `*Stack (${index + 1}/${stackChunks.length}):*` : "*Stack:*";
            blocks.push({
                type: "section",
                text: {
                    type: "mrkdwn",
                    text: truncate(`${label}\n\`\`\`${part}\`\`\``, MAX_TEXT_CHARS),
                },
            });
        });
    }

    if (!isUrlScan && event.extra && Object.keys(event.extra).length > 0 && verboseSlackDetails) {
        let debugJson = "";
        try {
            debugJson = JSON.stringify(event.extra, null, 2);
        } catch {
            debugJson = String(event.extra);
        }

        if (debugJson) {
            blocks.push({
                type: "section",
                text: {
                    type: "mrkdwn",
                    text: truncate(`*Debug:*\n\`\`\`${debugJson}\`\`\``, MAX_TEXT_CHARS),
                },
            });
        }
    }

    const links: string[] = [];
    if (dashboardUrl) {
        links.push(`<${dashboardUrl}|Open in dashboard>`);
    }

    // The debug-links section always renders when there is something to
    // point at: a replay link, a distinct_id to search by, or the dashboard
    // event. It is the part of the alert that gets the maintainer to the
    // replay, so it is not gated on the dashboard URL existing.
    if (replayUrl || event.distinctId || dashboardUrl) {
        blocks.push({
            type: "section",
            text: {
                type: "mrkdwn",
                text: truncate(debugLinks, MAX_TEXT_CHARS),
            },
        });
    }

    if (links.length || replayUrl) {
        const elements: any[] = [];
        if (dashboardUrl) {
            elements.push({
                type: "button",
                text: { type: "plain_text", text: "View Event", emoji: true },
                url: dashboardUrl,
            });
        }
        if (replayUrl) {
            elements.push({
                type: "button",
                text: { type: "plain_text", text: "Watch replay", emoji: true },
                url: replayUrl,
            });
        }
        blocks.push({ type: "actions", elements });
    }

    return blocks;
}

// Cap on Slack deliveries per minute, across all callers. The events are
// still stored in Firestore when the cap is hit; only the Slack post is
// skipped, so a flood of forged or failing reports cannot bury a real
// incident under a wall of alerts. In-memory per serverless instance:
// best effort, not a distributed limit.
const MAX_SLACK_DELIVERIES_PER_MINUTE = 20;
let slackDeliveryWindowStartMs = 0;
let slackDeliveriesInWindow = 0;

function slackDeliveryBudgetAvailable(): boolean {
    const now = Date.now();
    if (now - slackDeliveryWindowStartMs >= 60_000) {
        slackDeliveryWindowStartMs = now;
        slackDeliveriesInWindow = 0;
    }
    if (slackDeliveriesInWindow >= MAX_SLACK_DELIVERIES_PER_MINUTE) return false;
    slackDeliveriesInWindow += 1;
    return true;
}

async function postToSlack(event: StoredEvent, eventId: string) {
    const webhookUrl = getSlackWebhookUrl();
    if (!webhookUrl) return;
    if (shouldSuppressSlackWebhook(event)) return;
    if (!slackDeliveryBudgetAvailable()) return;

    // The fallback text is rendered by Slack too, so the message is escaped
    // here as well, and unauthenticated reports are marked up front.
    const unauthenticatedReport = Boolean((event.extra as any)?.unauthenticatedReport);
    const fallbackMessage = cleanContextValue(event.message, MAX_MESSAGE_CHARS);
    const body: Record<string, unknown> = {
        text: event.action?.startsWith("url_scan_")
            ? compactUrlScanSlackText(event)
            : withAlertLabel(event, `${unauthenticatedReport ? "[UNAUTHENTICATED] " : ""}${event.severity.toUpperCase()}${typeof event.statusCode === "number" ? ` (${event.statusCode})` : ""} ${fallbackMessage}`),
        unfurl_links: false,
        unfurl_media: false,
    };

    const blocks = toSlackBlocks(event, eventId);
    if (event.slackColor) {
        body.attachments = [{ color: event.slackColor, blocks }];
    } else {
        body.blocks = blocks;
    }

    const channel = getSlackChannel();
    if (channel) {
        body.channel = channel;
    }

    const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });

    if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Slack webhook failed (${res.status}): ${text || "unknown"}`);
    }
}

async function storeEvent(event: StoredEvent): Promise<string> {
    const db = getAdminDb();
    const ref = db.collection("observability_events").doc();

    const sanitizeForFirestore = (value: any): any => {
        if (value === undefined) return undefined;
        if (value === null) return null;
        if (value instanceof Date) return value;

        if (Array.isArray(value)) {
            return value
                .map((item) => sanitizeForFirestore(item))
                .filter((item) => item !== undefined);
        }

        if (typeof value === "object") {
            const cleaned: Record<string, unknown> = {};
            for (const [key, entry] of Object.entries(value)) {
                const next = sanitizeForFirestore(entry);
                if (next !== undefined) cleaned[key] = next;
            }
            return cleaned;
        }

        return value;
    };

    const payload = sanitizeForFirestore({
        ...event,
        tags: event.tags || [],
        extra: event.extra || {},
    });

    await ref.set(payload);
    return ref.id;
}

function sanitizeEvent(event: ObservabilityEvent): StoredEvent {
    const distinctId = (event.distinctId || "").trim() || (event.userId || "").trim() || undefined;
    // A direct replay link is always built server-side from the session
    // replay id + distinct id + project token. A client-supplied
    // sessionReplayUrl is NEVER used: it is attacker-controlled text that
    // used to be rendered verbatim as a Slack link and button. An id that
    // does not look like a real Mixpanel id produces no link at all.
    const replayId = isPlausibleMixpanelReplayId(event.sessionReplayId)
        ? (event.sessionReplayId as string).trim()
        : undefined;
    const sessionReplayUrl =
        buildMixpanelReplayUrl(replayId, distinctId) ||
        undefined;
    return {
        ...event,
        url: event.url ? redactDiagnosticUrl(event.url) : undefined,
        message: truncate(asOneLine(event.message || "Unknown error"), MAX_MESSAGE_CHARS),
        stack: truncate(normalizeMultiline(event.stack || ""), MAX_STACK_CHARS),
        occurredAt: toIsoDate(event.occurredAt),
        environment: event.environment || envName(),
        service: event.service || "app",
        distinctId,
        sessionReplayId: replayId,
        sessionReplayUrl,
        commitSha: (event.commitSha || "").trim() || getDeployedCommitSha() || undefined,
        createdAt: new Date(),
        fingerprint: buildSlackDedupeId({
            source: event.source,
            action: event.action,
            statusCode: event.statusCode,
            userId: event.userId,
            requestId: event.requestId,
            url: event.url,
            page: event.page || event.route,
            message: truncate(asOneLine(event.message || ""), 160),
            errorName: event.errorName,
            extra: event.extra,
        }),
    };
}

async function reserveSlackDedupe(event: StoredEvent): Promise<boolean> {
    const db = getAdminDb();
    const ref = db.collection("observability_slack_dedupe").doc(event.fingerprint);

    try {
        await ref.create({
            fingerprint: event.fingerprint,
            createdAt: new Date(),
            source: event.source,
            action: event.action || null,
            statusCode: typeof event.statusCode === "number" ? event.statusCode : null,
            userId: event.userId || null,
            url: event.url || event.page || null,
            message: event.message || null,
        });
        return true;
    } catch (err: any) {
        const code = String(err?.code || err?.errorInfo?.code || "");
        const message = String(err?.message || "").toLowerCase();
        if (code === "6" || code === "already-exists" || message.includes("already exists")) {
            return false;
        }
        throw err;
    }
}

export async function captureCriticalEvent(event: ObservabilityEvent) {
    const normalized = sanitizeEvent(event);
    if (!shouldCaptureEvent(normalized)) return { delivered: false, reason: "below_threshold" as const };

    try {
        // Keep each occurrence for investigation; deduplicate only the Slack alert.
        const eventId = await storeEvent(normalized);
        const shouldSendSlack = await reserveSlackDedupe(normalized);
        if (!shouldSendSlack) {
            return { delivered: false as const, reason: "duplicate" as const, eventId };
        }

        await postToSlack(normalized, eventId);
        return { delivered: true as const, eventId };
    } catch (err) {
        console.error("[observability] failed to capture event", {
            message: normalized.message,
            source: normalized.source,
            route: normalized.route,
            statusCode: normalized.statusCode,
            error: err instanceof Error ? err.message : String(err),
        });
        return { delivered: false as const, reason: "capture_failed" as const };
    }
}

export async function captureAuditEvent(event: ObservabilityEvent) {
    const normalized = sanitizeEvent({
        ...event,
        severity: event.severity || "info",
    });

    try {
        const eventId = await storeEvent(normalized);
        await postToSlack(normalized, eventId);
        return { delivered: true as const, eventId };
    } catch (err) {
        console.error("[observability] failed to capture audit event", {
            message: normalized.message,
            source: normalized.source,
            route: normalized.route,
            statusCode: normalized.statusCode,
            error: err instanceof Error ? err.message : String(err),
        });
        return { delivered: false as const, reason: "capture_failed" as const };
    }
}

export async function captureException(params: {
    source: ObservabilityEvent["source"];
    error: unknown;
    route?: string;
    page?: string;
    action?: string;
    userId?: string;
    requestId?: string;
    method?: string;
    statusCode?: number;
    url?: string;
    service?: string;
    extra?: ExtraData;
    distinctId?: string;
    sessionReplayId?: string;
    sessionReplayUrl?: string;
    commitSha?: string;
}) {
    const err = params.error instanceof Error ? params.error : new Error(String(params.error || "Unknown error"));
    const status = params.statusCode || 500;
    const severity: ObservabilitySeverity = status >= 500 ? "critical" : "error";

    return captureCriticalEvent({
        source: params.source,
        severity,
        statusCode: status,
        route: params.route,
        page: params.page,
        action: params.action,
        userId: params.userId,
        requestId: params.requestId,
        method: params.method,
        message: err.message || "Unhandled exception",
        errorName: err.name,
        stack: err.stack,
        url: params.url,
        service: params.service,
        extra: params.extra,
        distinctId: params.distinctId,
        sessionReplayId: params.sessionReplayId,
        sessionReplayUrl: params.sessionReplayUrl,
        commitSha: params.commitSha,
    });
}
