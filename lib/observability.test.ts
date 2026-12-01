export {};

const setMock = jest.fn<Promise<void>, [any]>(async () => {});
const createMock = jest.fn<Promise<void>, [any]>(async () => {});
const docMock = jest.fn(() => ({
    id: "evt_test_1",
    set: setMock,
    create: createMock,
}));
const collectionMock = jest.fn(() => ({
    doc: docMock,
}));

jest.mock("@/app/api/_lib/auth", () => ({
    __esModule: true,
    getAdminDb: () => ({
        collection: collectionMock,
    }),
}));

describe("observability Slack formatting", () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.SLACK_ERROR_WEBHOOK_URL = "https://hooks.slack.test/services/a/b/c";
        process.env.SLACK_WEBHOOK_URL = "";
        process.env.SLACK_ERROR_CHANNEL = "";
        process.env.OBS_PROJECT_NAME = "kloner";

        global.fetch = jest.fn(async () => ({
            ok: true,
            status: 200,
            text: async () => "ok",
        })) as any;
    });

    afterAll(() => {
        global.fetch = originalFetch;
    });

    it("prepends [FRONTEND] in Slack title, message section, and body text for frontend events", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "frontend",
            severity: "critical",
            statusCode: 500,
            route: "/api/webcontainer-status",
            requestId: "req_123",
            message: "Preview timeout while loading",
            action: "preview_timeout",
            stack: "Error: timeout\n at loader",
            extra: { retryCount: 3 },
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        expect(body.text).toContain("[FRONTEND]");

        const headerBlock = body.blocks.find((b: any) => b.type === "header");
        expect(headerBlock.text.text).toContain("[FRONTEND]");

        const messageBlock = body.blocks.find(
            (b: any) => b.type === "section" && typeof b.text?.text === "string" && b.text.text.includes("*Message:*"),
        );
        expect(messageBlock.text.text).toContain("[FRONTEND]");
    });

    it("prepends [FRONTEND] for browser-originated frontend requests even when the source is internal", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "internal",
            severity: "error",
            statusCode: 500,
            route: "/api/support/summary-feedback",
            requestId: "req_frontend_browser",
            message: "Slack feedback failed",
            action: "api.post",
            extra: {
                requestContext: {
                    callerType: "frontend-browser",
                },
            },
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        expect(body.text).toContain("[FRONTEND]");

        const headerBlock = body.blocks.find((b: any) => b.type === "header");
        expect(headerBlock.text.text).toContain("[FRONTEND]");

        const messageBlock = body.blocks.find(
            (b: any) => b.type === "section" && typeof b.text?.text === "string" && b.text.text.includes("*Message:*"),
        );
        expect(messageBlock.text.text).toContain("[FRONTEND]");
    });

    it("does not prepend [FRONTEND] for non-frontend events", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "internal",
            severity: "critical",
            statusCode: 500,
            route: "/api/internal/task",
            requestId: "req_456",
            message: "Internal worker failed",
            action: "worker_failure",
        });

        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        expect(body.text).not.toContain("[FRONTEND]");

        const headerBlock = body.blocks.find((b: any) => b.type === "header");
        expect(headerBlock.text.text).not.toContain("[FRONTEND]");

        const messageBlock = body.blocks.find(
            (b: any) => b.type === "section" && typeof b.text?.text === "string" && b.text.text.includes("*Message:*"),
        );
        expect(messageBlock.text.text).not.toContain("[FRONTEND]");
    });

    it("uses the scan header and preserves proxy diagnostics for scan failures", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "internal",
            severity: "critical",
            statusCode: 500,
            route: "/api/private/generate",
            requestId: "req_proxy_1",
            message: "URL scan failed: Internal server error",
            action: "url_scan_failed",
            service: "url-generate-proxy",
            extra: {
                backendStatus: 500,
                backendCode: "SCAN_BACKEND_500",
                backendRequestId: "backend_req_123",
                backendSource: "generate-screenshots",
                backendMessage: "Internal server error",
                backendRaw: "{\"error\":\"Internal server error\"}",
                url: "https://example.com",
            },
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        expect(body.text).toBe("URL scan failed: Internal server error");

        const headerBlock = body.blocks.find((b: any) => b.type === "header");
        expect(headerBlock.text.text).toContain("[SCAN]");

        const messageBlock = body.blocks.find(
            (b: any) => b.type === "section" && typeof b.text?.text === "string" && b.text.text.includes("*Message:*"),
        );
        expect(messageBlock.text.text).toContain("[PROXY]");
        expect(messageBlock.text.text).toContain("Internal server error");

        const contextBlock = body.blocks.find(
            (b: any) => b.type === "section" && typeof b.text?.text === "string" && b.text.text.includes("*Request Context:*"),
        );
        expect(contextBlock.text.text).toContain("Backend status: 500");
        expect(contextBlock.text.text).toContain("Backend code: SCAN_BACKEND_500");
        expect(contextBlock.text.text).toContain("Backend req: backend_req_123");
        expect(contextBlock.text.text).toContain("Backend source: generate-screenshots");
    });

    it("delivers localhost API failures to Slack unless localhost suppression is enabled", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "vercel",
            severity: "critical",
            statusCode: 502,
            route: "/api/preview/render",
            method: "POST",
            requestId: "req_local_502",
            url: "http://localhost:3000/api/preview/render",
            message: "Proxy failed (render)",
            action: "api.post",
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        expect(body.text).toContain("Proxy failed (render)");
        const headerBlock = body.blocks.find((b: any) => b.type === "header");
        expect(headerBlock.text.text).toContain("502");
    });

    it("still delivers url scan backend failures for suppressed users", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "internal",
            severity: "critical",
            statusCode: 422,
            route: "/api/private/generate",
            action: "url_scan_failed",
            userId: "FJPV123456",
            requestId: "req_url_scan_422",
            url: "https://techden.io/",
            service: "url-generate-proxy",
            message: "URL scan failed: Unable to reach target URL",
            tags: ["url-scan", "generate", "backend-failure"],
            extra: { backendStatus: 422, upstreamOk: false },
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        expect(body.text).toContain("Unable to reach target URL");
        expect(JSON.stringify(body.blocks)).toContain("422");
    });

    it("keeps Slack payloads compact by default", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "internal",
            severity: "critical",
            statusCode: 500,
            route: "/api/test/compact",
            requestId: "req_compact",
            message: "Compact payload check",
            action: "compact_payload_check",
            url: "https://example.com/test",
            stack: "Error: line 1\n at fn1\n at fn2",
            extra: {
                callerType: "api",
                ip: "127.0.0.1",
                browser: "Chrome",
                userAgent: "Mozilla/5.0",
                origin: "https://example.com",
                referer: "https://example.com/page",
                hasSession: true,
                jobId: "job_123",
                machineId: "machine_456",
                nested: { too: "much" },
            },
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        const bodyText = JSON.stringify(body);
        expect(bodyText).not.toContain("*Stack:*");
        expect(bodyText).not.toContain("*Debug:*");
        expect(bodyText).toContain("*Message:*");
        expect(bodyText).toContain("*Source:*");
        expect(bodyText).toContain("*Route/Page:*");
        expect(bodyText).toContain("*Action:*");
    });

    it("includes the tried URL in Slack context for frontend URL capture stalls", async () => {
        const { captureCriticalEvent } = await import("./observability");

        await captureCriticalEvent({
            source: "frontend",
            severity: "critical",
            statusCode: 504,
            route: "/dashboard/view",
            method: "POST",
            requestId: "req_frontend_timeout",
            action: "url_capture_stalled",
            service: "dashboard-view",
            message: "URL capture stayed queued/processing for more than 6 minutes without completion.",
            url: "https://example.com/tried-url",
            extra: {
                requestContext: {
                    callerType: "frontend-browser",
                },
            },
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const fetchArgs = (global.fetch as jest.Mock).mock.calls[0];
        const body = JSON.parse(String(fetchArgs[1].body));

        expect(body.text).toContain("URL capture stayed queued/processing");

        const contextBlock = body.blocks.find(
            (b: any) => b.type === "section" && typeof b.text?.text === "string" && b.text.text.includes("*Request Context:*"),
        );
        expect(contextBlock.text.text).toContain("URL: https://example.com/tried-url");
    });


it("labels server faults explicitly and displays factual OAuth context without requiring verbose mode", async () => {
    const { captureCriticalEvent } = await import("./observability");
    await captureCriticalEvent({
        source: "vercel", component: "nextjs-server", severity: "error", statusCode: 401,
        action: "vercel.oauth.callback", route: "/api/vercel/oauth/callback", message: "Missing session cookie",
        requestId: "oauth-req", url: "https://kloner.app/api/vercel/oauth/callback?code=secret-code&state=secret-state",
        extra: { identityStatus: "no session cookie", hasSession: false, hasStateCookie: false, authFailureCode: "SESSION_COOKIE_MISSING", ip: "192.0.2.1", oauthIncidentKey: "same-flow" },
    });
    const body = JSON.parse((global.fetch as jest.Mock).mock.calls.at(-1)![1].body);
    expect(body.text).toContain("[SERVER / VERCEL]");
    const blocks = JSON.stringify(body.blocks);
    expect(blocks).toContain("unverified (no session cookie)");
    expect(blocks).toContain("SESSION_COOKIE_MISSING");
    expect(blocks).toContain("hasSession: false");
    expect(blocks).not.toContain("secret-code");
    expect(blocks).not.toContain("secret-state");
});

it("retains every occurrence even when the Slack alert is deduplicated", async () => {
    const { captureCriticalEvent } = await import("./observability");
    createMock.mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: 6 });
    const event = { source: "vercel" as const, severity: "error" as const, statusCode: 401, action: "vercel.oauth.callback", message: "Missing session", extra: { oauthIncidentKey: "flow-with-repeated-requests" } };
    const writesBefore = setMock.mock.calls.length;
    const sendsBefore = (global.fetch as jest.Mock).mock.calls.length;
    await captureCriticalEvent(event);
    expect(await captureCriticalEvent(event)).toMatchObject({ delivered: false, reason: "duplicate" });
    expect(setMock.mock.calls.length - writesBefore).toBe(2);
    expect((global.fetch as jest.Mock).mock.calls.length - sendsBefore).toBe(1);
});

});

test('frontend error headers use the backend order: emoji, source label, service, severity', async () => {
    process.env.SLACK_ERROR_WEBHOOK_URL = 'https://hooks.slack.test/services/a/b/c';
    const original = global.fetch;
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => 'ok' })) as any;
    try {
        const { captureCriticalEvent } = await import('./observability');
        await captureCriticalEvent({ source: 'frontend', severity: 'error', statusCode: 504, requestId: 'header-order-504', action: 'preview_timeout_12min', message: 'A user could not open their preview.', alwaysNotifySlack: true });
        const payload = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
        expect(payload.blocks.find((b: any) => b.type === 'header').text.text).toMatch(/^:x: \[FRONTEND\].* ERROR \(504\)$/);
    } finally { global.fetch = original; }
});

test('preview payload-limit errors are delivered to Slack', async () => {
    const originalFetch = global.fetch;
    process.env.SLACK_ERROR_WEBHOOK_URL = 'https://hooks.slack.test/services/a/b/c';
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => 'ok' })) as any;
    try {
        const { captureCriticalEvent } = await import('./observability');
        await captureCriticalEvent({
            source: 'frontend',
            severity: 'error',
            statusCode: 413,
            requestId: 'preview-run-payload-413',
            action: 'preview_start_payload_too_large',
            route: '/dashboard/view',
            service: 'webcontainer-runner',
            message: 'The full-file preview startup request was rejected with HTTP 413.',
        });

        expect(global.fetch).toHaveBeenCalledTimes(1);
        const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[0][1].body));
        expect(JSON.stringify(body)).toContain('HTTP 413');
        expect(JSON.stringify(body)).toContain('preview_start_payload_too_large');
    } finally {
        global.fetch = originalFetch;
    }
});

test('alert links the session replay, distinct id and deployed commit', async () => {
    const originalFetch = global.fetch;
    const originalToken = process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
    const originalSha = process.env.VERCEL_GIT_COMMIT_SHA;
    process.env.SLACK_ERROR_WEBHOOK_URL = 'https://hooks.slack.test/services/a/b/c';
    process.env.NEXT_PUBLIC_MIXPANEL_TOKEN = 'test-project-token';
    process.env.VERCEL_GIT_COMMIT_SHA = '87a6e1486b01d8440cf6027871bae6a6b5620fbd';
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => 'ok' })) as any;
    try {
        const { captureCriticalEvent } = await import('./observability');
        await captureCriticalEvent({
            source: 'vercel',
            severity: 'error',
            statusCode: 400,
            route: '/api/app-builder/draftapp_1/deploy',
            method: 'POST',
            action: 'api.post',
            userId: 'AqGfSbbkONYsCqHqbv9Jf7YtzSL2',
            requestId: 'req_deploy_400',
            sessionReplayId: 'replay_019abc',
            message: 'API responded with status 400 | error=Not authorized',
        });

        const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[0][1].body));
        const bodyText = JSON.stringify(body);
        // Direct replay link in the exact format the Mixpanel SDK returns.
        expect(bodyText).toContain('https://mixpanel.com/projects/replay-redirect?');
        expect(bodyText).toContain('replay_id=replay_019abc');
        expect(bodyText).toContain('distinct_id=AqGfSbbkONYsCqHqbv9Jf7YtzSL2');
        expect(bodyText).toContain('token=test-project-token');
        expect(bodyText).toContain('*Distinct ID:* AqGfSbbkONYsCqHqbv9Jf7YtzSL2');
        expect(bodyText).toContain('*Req ID:* req_deploy_400');
        // Deployed commit, linked to the exact code.
        expect(bodyText).toContain('github.com/NolanDon/kloner/commit/87a6e1486b01d8440cf6027871bae6a6b5620fbd');
        const replayButton = body.blocks
            .filter((b: any) => b.type === 'actions')
            .flatMap((b: any) => b.elements)
            .find((el: any) => el.text?.text === 'Watch replay');
        expect(replayButton).toBeDefined();
        expect(replayButton.url).toContain('mixpanel.com/projects/replay-redirect');
    } finally {
        global.fetch = originalFetch;
        if (originalToken === undefined) delete process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
        else process.env.NEXT_PUBLIC_MIXPANEL_TOKEN = originalToken;
        if (originalSha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
        else process.env.VERCEL_GIT_COMMIT_SHA = originalSha;
    }
});

test('alert without a replay says how to find it instead of faking a link', async () => {
    const originalFetch = global.fetch;
    const originalToken = process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
    process.env.SLACK_ERROR_WEBHOOK_URL = 'https://hooks.slack.test/services/a/b/c';
    delete process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => 'ok' })) as any;
    try {
        const { captureCriticalEvent } = await import('./observability');
        await captureCriticalEvent({
            source: 'vercel',
            severity: 'error',
            statusCode: 500,
            route: '/api/app-builder/draftapp_1/deploy',
            method: 'POST',
            action: 'api.post',
            userId: 'AqGfSbbkONYsCqHqbv9Jf7YtzSL2',
            requestId: 'req_no_replay',
            message: 'Internal server error',
        });

        const body = JSON.parse(String((global.fetch as jest.Mock).mock.calls[0][1].body));
        const bodyText = JSON.stringify(body);
        expect(bodyText).not.toContain('replay-redirect');
        expect(bodyText).toContain('not captured for this session');
        expect(bodyText).toContain('AqGfSbbkONYsCqHqbv9Jf7YtzSL2');
        expect(bodyText).not.toContain('Watch replay');
    } finally {
        global.fetch = originalFetch;
        if (originalToken === undefined) delete process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
        else process.env.NEXT_PUBLIC_MIXPANEL_TOKEN = originalToken;
    }
});

test('buildMixpanelReplayUrl matches the Mixpanel SDK redirect format', async () => {
    const originalToken = process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
    process.env.NEXT_PUBLIC_MIXPANEL_TOKEN = 'test-project-token';
    try {
        const { buildMixpanelReplayUrl } = await import('./observability');
        expect(buildMixpanelReplayUrl('replay_1', 'uid_1')).toBe(
            'https://mixpanel.com/projects/replay-redirect?replay_id=replay_1&token=test-project-token&distinct_id=uid_1',
        );
        expect(buildMixpanelReplayUrl('', 'uid_1')).toBe('');
        expect(buildMixpanelReplayUrl(undefined, 'uid_1')).toBe('');
    } finally {
        if (originalToken === undefined) delete process.env.NEXT_PUBLIC_MIXPANEL_TOKEN;
        else process.env.NEXT_PUBLIC_MIXPANEL_TOKEN = originalToken;
    }
});
