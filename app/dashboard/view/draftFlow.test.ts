import {
    buildTimedOutDraftIssueState,
    buildTimedOutUrlProcessingSession,
    canContinueUrlProcessingSession,
    isUrlGenerationConfirmedReady,
    isArchiveReadyForScan,
    isPersistedDraftPendingState,
    isTimedOutDraftLoadingState,
    isTimedOutUrlProcessingSession,
    normalizeDashboardDraftRecord,
    normalizeDashboardDraftRecords,
    resolveDashboardDraftThumbnailUrl,
    shouldSuppressCompletedDraftIssue,
    shouldDisableDraftDeleteButton,
    isArchiveSizeLimitPaywallResponse,
    submitDashboardUrlDraft,
    rememberAsyncScanRequestIdInMap,
    peekAsyncScanRequestIdInMap,
    pruneAsyncScanCompletedPendingMap,
} from "./draftFlow";

describe("dashboard draft flow", () => {
    it("accepts a matching archive that finished while the scan request was awaiting its response", () => {
        const snapshot = { finished: true, status: "ready", zipPath: "archives/site.zip", updatedAtMs: 1500 };
        expect(isArchiveReadyForScan(snapshot, 1000)).toBe(true);
        // The previous polling-time cutoff rejected this completed archive.
        expect(isArchiveReadyForScan(snapshot, 2000)).toBe(false);
        expect(isArchiveReadyForScan({ ...snapshot, updatedAtMs: 999 }, 1000)).toBe(false);
        expect(isArchiveReadyForScan({ ...snapshot, finished: false }, 1000)).toBe(false);
        expect(isArchiveReadyForScan({ ...snapshot, zipPath: null }, 1000)).toBe(false);
        expect(isArchiveReadyForScan({ ...snapshot, status: "processing" }, 1000)).toBe(false);
    });
    it("requires completed successful generation before enabling editor navigation", () => {
        expect(isUrlGenerationConfirmedReady({ status: "processing", finished: false })).toBe(false);
        expect(isUrlGenerationConfirmedReady({ status: "ready", finished: false })).toBe(false);
        expect(isUrlGenerationConfirmedReady({ status: "ready", finished: true })).toBe(true);
        expect(isUrlGenerationConfirmedReady({ status: "ready", finished: true, error: "failed" })).toBe(false);
        expect(isUrlGenerationConfirmedReady({ status: "failed", finished: true })).toBe(false);
        expect(isUrlGenerationConfirmedReady({ status: "ready", finished: true, needsRescan: true })).toBe(false);
    });
    it("allows retrying editor failures on a completed app but never scan or access failures", () => {
        const ready = { appId: "app-1", draftId: null, draftAppId: null, sourceUrl: "https://remowers.shop/", archiveZipUrl: null, archiveZipBytes: null, phase: "navigating" as const, phaseStartedAt: 1000 };
        const timedOut = buildTimedOutUrlProcessingSession(ready);
        expect(timedOut.errorCode).toBe("EDITOR_NAVIGATION_TIMEOUT");
        expect(canContinueUrlProcessingSession(timedOut)).toBe(true);
        expect(canContinueUrlProcessingSession({ ...timedOut, errorCode: "EDITOR_SESSION_REFRESH_FAILED" })).toBe(true);
        expect(canContinueUrlProcessingSession({ ...timedOut, errorCode: "EDITOR_ACCESS_REVOKED" })).toBe(false);
        expect(canContinueUrlProcessingSession({ ...timedOut, errorCode: "URL_PROCESSING_TIMEOUT" })).toBe(false);
        expect(canContinueUrlProcessingSession({ ...timedOut, appId: null })).toBe(false);
        expect(canContinueUrlProcessingSession(timedOut, true)).toBe(false);
    });

    it("keeps draft delete enabled during pending or locked states when not deleting", () => {
        expect(
            shouldDisableDraftDeleteButton({
                isDeleting: false,
                isPendingCreation: true,
                disableActions: true,
                accessLocked: true,
            }),
        ).toBe(false);

        expect(
            shouldDisableDraftDeleteButton({
                isDeleting: false,
                isPendingCreation: false,
                disableActions: false,
                accessLocked: false,
            }),
        ).toBe(false);
    });

    it("disables draft delete only while delete request is in flight", () => {
        expect(
            shouldDisableDraftDeleteButton({
                isDeleting: true,
                isPendingCreation: false,
            }),
        ).toBe(true);

        expect(
            shouldDisableDraftDeleteButton({
                isDeleting: true,
                isPendingCreation: true,
                disableActions: true,
            }),
        ).toBe(true);
    });

    it("only marks persisted pending state for actual draft cards", () => {
        expect(
            isPersistedDraftPendingState({
                isDraftCard: false,
                status: "queued",
                archiveZipPath: null,
                archiveZipUrl: null,
            }),
        ).toBe(false);

        expect(
            isPersistedDraftPendingState({
                isDraftCard: true,
                status: "queued",
                archiveZipPath: null,
                archiveZipUrl: null,
            }),
        ).toBe(true);
    });

    it("clears draft pending persistence when archive is ready", () => {
        expect(
            isPersistedDraftPendingState({
                isDraftCard: true,
                status: "ready",
                archiveZipPath: "archives/draft.zip",
                archiveZipUrl: null,
            }),
        ).toBe(false);

        expect(
            isPersistedDraftPendingState({
                isDraftCard: true,
                status: "warning",
                archiveZipPath: null,
                archiveZipUrl: "https://cdn.example.com/archive.zip",
            }),
        ).toBe(false);
    });

    it("keeps a fresh draft loader active before the timeout window elapses", () => {
        const now = 1_000_000;
        expect(
            isTimedOutDraftLoadingState({
                status: "processing",
                createdAt: now - (5 * 60 * 1000),
                updatedAt: now - (5 * 60 * 1000),
            }, now),
        ).toBe(false);
    });

    it("times out a draft loader once it has been stuck long enough", () => {
        const now = 1_000_000;
        expect(
            isTimedOutDraftLoadingState({
                status: "processing",
                createdAt: now - (10 * 60 * 1000) - 1,
                updatedAt: now - (10 * 60 * 1000) - 1,
            }, now),
        ).toBe(true);
        expect(buildTimedOutDraftIssueState()).toMatchObject({
            code: "DRAFT_SCAN_TIMEOUT",
            blocked: false,
            retryable: false,
        });
    });

    it("times out a url processing navigation session after five minutes", () => {
        const now = 1_000_000;
        expect(
            isTimedOutUrlProcessingSession({
                appId: "app-1",
                draftId: "draft-1",
                draftAppId: "draftapp-1",
                sourceUrl: "https://example.com",
                archiveZipUrl: null,
                archiveZipBytes: null,
                phase: "navigating",
                phaseStartedAt: now - (5 * 60 * 1000),
            }, now),
        ).toBe(true);

        expect(
            buildTimedOutUrlProcessingSession({
                appId: "app-1",
                draftId: "draft-1",
                draftAppId: "draftapp-1",
                sourceUrl: "https://example.com",
                archiveZipUrl: null,
                archiveZipBytes: null,
                phase: "navigating",
                phaseStartedAt: now - (5 * 60 * 1000),
            }),
        ).toMatchObject({
            phase: "error",
            errorMessage: "Opening your editor timed out after 5 minutes. Return to the dashboard and open your completed app again.",
        });
    });

    it("allows ten minutes for unconfirmed processing and never permits it to open the editor", () => {
        const now = 1_000_000;
        const session = {
            appId: "draftapp-1", draftId: "draft-1", draftAppId: "draftapp-1",
            sourceUrl: "https://example.com", archiveZipUrl: null, archiveZipBytes: null,
            phase: "processing" as const, phaseStartedAt: now - 600_000,
        };
        expect(isTimedOutUrlProcessingSession(session, session.phaseStartedAt + 300_000)).toBe(false);
        expect(isTimedOutUrlProcessingSession(session, now - 1)).toBe(false);
        expect(isTimedOutUrlProcessingSession(session, now)).toBe(true);
        const failed = buildTimedOutUrlProcessingSession(session);
        expect(failed.phase).toBe("error");
        expect(failed.errorMessage).toContain("couldn't confirm that your scan finished after 10 minutes");
        expect(canContinueUrlProcessingSession(session)).toBe(false);
        expect(canContinueUrlProcessingSession(failed)).toBe(false);
        expect(canContinueUrlProcessingSession({ ...session, phase: "ready" })).toBe(true);
        expect(canContinueUrlProcessingSession({ ...session, phase: "navigating" })).toBe(true);
        expect(canContinueUrlProcessingSession({ ...session, phase: "ready" }, true)).toBe(false);
        expect(canContinueUrlProcessingSession({ ...session, phase: "ready", appId: null })).toBe(false);
        expect(isTimedOutUrlProcessingSession({ ...session, phase: "ready" }, now)).toBe(false);
    });

    it("normalizes draft API payloads into newest-first dashboard records", () => {
        const records = normalizeDashboardDraftRecords([
            {
                draftId: "draft-old",
                id: "draft-old",
                name: "Old Draft",
                createdAt: 100,
                sourceUrl: "https://old.example.com",
            },
            {
                draftId: "draft-new",
                id: "draft-new",
                name: "New Draft",
                createdAt: 200,
                sourceUrl: "https://new.example.com",
                completed: false,
                warnings: [],
            },
        ]);

        expect(records).toHaveLength(2);
        expect(records[0]?.draftId).toBe("draft-new");
        expect(records[0]?.pendingCompleted).toBe(false);
        expect(records[1]?.draftId).toBe("draft-old");
    });

    it("derives a display name from the source url when the draft payload has no name", () => {
        const record = normalizeDashboardDraftRecord({
            draftId: "draft-1",
            id: "draft-1",
            sourceUrl: "https://www.example.com/blog",
            createdAt: 1,
        });

        expect(record?.name).toBe("Draft: example.com");
    });

    it("prefers the first signed screenshot url when one exists on the draft details", () => {
        const thumbnail = resolveDashboardDraftThumbnailUrl({
            sourceUrl: "https://example.com",
            details: {
                trackedUrl: {
                    screenshots: [
                        {
                            url: "https://cdn.example.com/signed-shot.jpg",
                        },
                    ],
                },
            },
        });

        expect(thumbnail).toBe("https://cdn.example.com/signed-shot.jpg");
    });

    it("falls back to a backend-resolved source url lookup and ignores key-only screenshot entries", () => {
        const thumbnail = resolveDashboardDraftThumbnailUrl(
            {
                sourceUrl: "https://example.com",
                details: {
                    trackedUrl: {
                        screenshots: [
                            {
                                key: "kloner-screenshots/user/hash/shot.jpg",
                            },
                        ],
                    },
                },
            },
            new Map([
                ["https://example.com/", "https://cdn.example.com/lookup-shot.jpg"],
            ]),
        );

        expect(thumbnail).toBe("https://cdn.example.com/lookup-shot.jpg");
    });

    it("suppresses non-blocking draft issues once the archive is ready", () => {
        expect(
            shouldSuppressCompletedDraftIssue(
                {
                    draftId: "draft-ready",
                    completed: true,
                    pendingCompleted: true,
                    status: "ready",
                    archiveZipPath: "archives/ready.zip",
                    warningCode: "SCAN_INFO",
                    warningMessage: "New wget store saved successfully.",
                },
                {
                    blocked: false,
                    retryable: false,
                    code: "SCAN_INFO",
                    message: "New wget store saved successfully.",
                    details: "archivedDomain=eventsbyencore.ca",
                    action: null,
                },
            ),
        ).toBe(true);
    });

    it("suppresses leftover scan warnings on a completed draft even when wording mentions failures", () => {
        // 2026-12-20 audit: example.org scan previewed fine in the editor,
        // but the dashboard flagged the draft and hid View. The warning
        // text containing "failed" kept the issue alive.
        expect(
            shouldSuppressCompletedDraftIssue(
                {
                    draftId: "draft-example-org",
                    completed: true,
                    pendingCompleted: true,
                    status: "warning",
                    archiveZipPath: "archives/example-org.zip",
                    warningCode: "ASSETS_PARTIAL",
                    warningMessage: "Some assets failed to download during the scan.",
                },
                {
                    blocked: false,
                    retryable: false,
                    code: "ASSETS_PARTIAL",
                    message: "Some assets failed to download during the scan.",
                    details: null,
                    action: null,
                },
            ),
        ).toBe(true);
        // Retryable issues on a completed draft still surface.
        expect(
            shouldSuppressCompletedDraftIssue(
                {
                    draftId: "draft-retry",
                    completed: true,
                    status: "warning",
                    archiveZipPath: "archives/retry.zip",
                },
                {
                    blocked: false,
                    retryable: true,
                    code: "NEEDS_RESCAN",
                    message: "Rescan recommended",
                    details: null,
                    action: "Rescan",
                },
            ),
        ).toBe(false);
        // A draft still processing never suppresses.
        expect(
            shouldSuppressCompletedDraftIssue(
                {
                    draftId: "draft-processing",
                    completed: false,
                    status: "processing",
                    archiveZipPath: null,
                },
                {
                    blocked: false,
                    retryable: false,
                    code: "SCAN_INFO",
                    message: "Some assets failed to download during the scan.",
                    details: null,
                    action: null,
                },
            ),
        ).toBe(false);
    });

    it("keeps real blocking draft issues visible", () => {
        expect(
            shouldSuppressCompletedDraftIssue(
                {
                    draftId: "draft-blocked",
                    completed: true,
                    pendingCompleted: true,
                    status: "warning",
                    archiveZipPath: "archives/blocked.zip",
                    warningCode: "BLOCKED_URL",
                    warningMessage: "Domain blocked",
                },
                {
                    blocked: true,
                    retryable: false,
                    code: "BLOCKED_URL",
                    message: "Domain blocked",
                    details: "This URL is blocked",
                    action: "Rescan",
                },
            ),
        ).toBe(false);
    });

    it("submits a url, clears the pending url after /generate resolves, and persists a draft record", async () => {
        jest.spyOn(Date, "now").mockReturnValue(1234567890);
        jest.spyOn(Math, "random")
            .mockReturnValueOnce(0.123456)
            .mockReturnValueOnce(0.987654);

        const state = {
            pendingUrl: null as string | null,
            drafts: [] as any[],
            pendingDrafts: {} as Record<string, boolean>,
            err: "",
            info: "",
            paywall: null as "screenshot" | "preview" | "early_generation" | null,
        };
        const calls: Array<[string, any?]> = [];
        const push = jest.fn();

        const fetchImpl = jest.fn(async (input: any, init?: any) => {
            calls.push([String(input), init]);

            if (String(input) === "/api/private/generate") {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ ok: true }),
                } as any;
            }

            if (String(input) === "/api/private/kloner-draft") {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ ok: true }),
                } as any;
            }

            throw new Error(`unexpected fetch: ${String(input)}`);
        });

        const ok = await submitDashboardUrlDraft({
            rawUrl: "example.com",
            canUseScreenshotCredit: () => true,
            canUsePreviewCredit: () => true,
            fetchImpl: fetchImpl as any,
            push,
            setErr: (value) => {
                state.err = value;
            },
            setInfo: (value) => {
                state.info = value;
            },
            setShowCreditsPaywall: (mode) => {
                state.paywall = mode;
            },
            setWebsiteSubmissionPendingUrl: (next) => {
                state.pendingUrl = typeof next === "function" ? next(state.pendingUrl) : next;
            },
            setDraftApps: (next) => {
                state.drafts = typeof next === "function" ? next(state.drafts) : next;
            },
            setPendingDraftApps: (next) => {
                state.pendingDrafts = typeof next === "function" ? next(state.pendingDrafts) : next;
            },
        });

        expect(ok).toBe(true);
        expect(state.pendingUrl).toBeNull();
        expect(state.err).toBe("");
        expect(state.info).toBe("");
        expect(state.paywall).toBeNull();
        expect(state.drafts).toHaveLength(1);
        expect(state.pendingDrafts).toEqual({});
        expect(calls.map(([url]) => url)).toEqual(["/api/private/generate", "/api/private/kloner-draft"]);

        const draftRequest = calls[1]?.[1];
        const draftBody = JSON.parse(draftRequest.body);
        expect(draftBody.action).toBe("upsert");
        expect(draftBody.draft.sourceUrl).toBe("https://example.com/");
        expect(draftBody.draft.completed).toBe(true);

        jest.restoreAllMocks();
    });

    it("keeps the optimistic draft visible and persists scan issue details when /generate fails", async () => {
        jest.spyOn(Date, "now").mockReturnValue(1234567890);
        jest.spyOn(Math, "random")
            .mockReturnValueOnce(0.123456)
            .mockReturnValueOnce(0.987654);

        const state = {
            pendingUrl: null as string | null,
            drafts: [] as any[],
            pendingDrafts: {} as Record<string, boolean>,
            err: "",
            info: "",
            paywall: null as "screenshot" | "preview" | "early_generation" | null,
        };
        const calls: Array<[string, any?]> = [];
        const push = jest.fn();

        const fetchImpl = jest.fn(async (input: any, init?: any) => {
            calls.push([String(input), init]);

            if (String(input) === "/api/private/generate") {
                return {
                    ok: false,
                    status: 502,
                    json: async () => ({
                        error: "Backend fetch failed",
                        code: "PROXY_FAILURE",
                        details: { reason: "upstream timeout" },
                    }),
                } as any;
            }

            if (String(input) === "/api/private/kloner-draft") {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ ok: true }),
                } as any;
            }

            throw new Error(`unexpected fetch: ${String(input)}`);
        });

        const ok = await submitDashboardUrlDraft({
            rawUrl: "example.com",
            canUseScreenshotCredit: () => true,
            canUsePreviewCredit: () => true,
            fetchImpl: fetchImpl as any,
            push,
            setErr: (value) => {
                state.err = value;
            },
            setInfo: (value) => {
                state.info = value;
            },
            setShowCreditsPaywall: (mode) => {
                state.paywall = mode;
            },
            setWebsiteSubmissionPendingUrl: (next) => {
                state.pendingUrl = typeof next === "function" ? next(state.pendingUrl) : next;
            },
            setDraftApps: (next) => {
                state.drafts = typeof next === "function" ? next(state.drafts) : next;
            },
            setPendingDraftApps: (next) => {
                state.pendingDrafts = typeof next === "function" ? next(state.pendingDrafts) : next;
            },
        });

        expect(ok).toBe(false);
        expect(state.pendingUrl).toBeNull();
        expect(state.err).toContain("Backend fetch failed");
        expect(state.drafts).toHaveLength(1);
        expect(state.drafts[0]?.completed).toBe(false);
        expect(state.drafts[0]?.warningCode).toBe("PROXY_FAILURE");
        expect(state.drafts[0]?.errorCode).toBe("PROXY_FAILURE");
        expect(state.drafts[0]?.retryable).toBe(true);
        expect(state.pendingDrafts).toEqual({});
        expect(calls.map(([url]) => url)).toEqual(["/api/private/generate", "/api/private/kloner-draft"]);

        const draftRequest = calls[1]?.[1];
        const draftBody = JSON.parse(draftRequest.body);
        expect(draftBody.draft.completed).toBe(false);
        expect(draftBody.draft.warningCode).toBe("PROXY_FAILURE");
        expect(draftBody.draft.details).toEqual({ reason: "upstream timeout" });

        jest.restoreAllMocks();
    });

    it("opens the existing paywall for an archive-size 402 without generic error handling", async () => {
        const state = {
            pendingUrl: null as string | null,
            drafts: [] as any[],
            pendingDrafts: {} as Record<string, boolean>,
            err: "",
            info: "",
        paywall: null as "screenshot" | "preview" | "early_generation" | null,
        };
        const push = jest.fn();
        const onProcessingError = jest.fn();
        const fetchImpl = jest.fn(async (input: any) => {
            if (String(input) === "/api/private/generate") {
                return {
                    ok: false,
                    status: 402,
                    json: async () => ({
                        ok: false,
                        error: "This website is too large for the Free plan.",
                        code: "ARCHIVE_SIZE_LIMIT_REACHED",
                        paywallRequired: true,
                        paywallReason: "archive_size_limit",
                        upgrade: { requiredPlan: "pro", action: "upgrade" },
                    }),
                } as any;
            }
            throw new Error(`unexpected fetch: ${String(input)}`);
        });

        const ok = await submitDashboardUrlDraft({
            rawUrl: "example.com",
            canUseScreenshotCredit: () => true,
            canUsePreviewCredit: () => true,
            fetchImpl: fetchImpl as any,
            push,
            setErr: (value) => { state.err = value; },
            setInfo: (value) => { state.info = value; },
            setShowCreditsPaywall: (mode) => { state.paywall = mode; },
            setWebsiteSubmissionPendingUrl: (next) => {
                state.pendingUrl = typeof next === "function" ? next(state.pendingUrl) : next;
            },
            setDraftApps: (next) => {
                state.drafts = typeof next === "function" ? next(state.drafts) : next;
            },
            setPendingDraftApps: (next) => {
                state.pendingDrafts = typeof next === "function" ? next(state.pendingDrafts) : next;
            },
            onProcessingError,
        });

        expect(ok).toBe(false);
        expect(state.err).toBe("This website is too large for the Free plan.");
        expect(state.paywall).toBe("screenshot");
        expect(state.pendingUrl).toBeNull();
        expect(state.pendingDrafts).toEqual({});
        expect(state.drafts).toEqual([]);
        expect(push).not.toHaveBeenCalled();
        expect(onProcessingError).not.toHaveBeenCalled();
        expect(isArchiveSizeLimitPaywallResponse({
            response: {
                status: 402,
                data: { paywallRequired: true, code: "ARCHIVE_SIZE_LIMIT_REACHED" },
            },
        })).toBe(true);
        expect(isArchiveSizeLimitPaywallResponse(500, {
            paywallRequired: true,
            code: "ARCHIVE_SIZE_LIMIT_REACHED",
        })).toBe(false);
    });
});

describe("async scan completed pending store (card 200)", () => {
    const now = 1_700_000_000_000;
    const url = "https://leaderbicycles.com/";
    const otherUrl = "https://example.com/";

    it("remembers a requestId and peeks it back for the same URL", () => {
        const map = rememberAsyncScanRequestIdInMap({}, url, "req-1", now);
        expect(peekAsyncScanRequestIdInMap(map, url, now)).toBe("req-1");
        expect(peekAsyncScanRequestIdInMap(map, otherUrl, now)).toBeNull();
    });

    it("ignores empty URLs and requestIds", () => {
        expect(rememberAsyncScanRequestIdInMap({}, "", "req-1", now)).toEqual({});
        expect(rememberAsyncScanRequestIdInMap({}, url, "   ", now)).toEqual({});
        expect(peekAsyncScanRequestIdInMap({}, url, now)).toBeNull();
    });

    it("replaces the stored requestId when the same URL is scanned again", () => {
        const first = rememberAsyncScanRequestIdInMap({}, url, "req-1", now);
        const second = rememberAsyncScanRequestIdInMap(first, url, "req-2", now + 1000);
        expect(peekAsyncScanRequestIdInMap(second, url, now + 1000)).toBe("req-2");
    });

    it("prunes entries older than a day and keeps fresh ones", () => {
        const dayMs = 24 * 60 * 60 * 1000;
        const map = rememberAsyncScanRequestIdInMap({}, url, "req-1", now);
        const withOld = rememberAsyncScanRequestIdInMap(map, otherUrl, "req-2", now - dayMs - 1000);
        const pruned = pruneAsyncScanCompletedPendingMap(withOld, now);
        expect(peekAsyncScanRequestIdInMap(pruned, url, now)).toBe("req-1");
        expect(peekAsyncScanRequestIdInMap(pruned, otherUrl, now)).toBeNull();
        expect(peekAsyncScanRequestIdInMap(map, url, now + dayMs + 1000)).toBeNull();
    });

    it("reports scan_failed stage at the client credit gates before any API call", async () => {
        const base = {
            rawUrl: "example.com",
            fetchImpl: jest.fn(async () => { throw new Error("gate must block before fetch"); }) as any,
            push: jest.fn(),
            setErr: jest.fn(),
            setInfo: jest.fn(),
            setShowCreditsPaywall: jest.fn(),
            setWebsiteSubmissionPendingUrl: jest.fn(),
            setDraftApps: jest.fn(),
            setPendingDraftApps: jest.fn(),
        };

        const previewFailed: string[] = [];
        const previewOk = await submitDashboardUrlDraft({
            ...base,
            canUseScreenshotCredit: () => true,
            canUsePreviewCredit: () => false,
            onScanFailed: (stage) => previewFailed.push(stage),
        });
        expect(previewOk).toBe(false);
        expect(previewFailed).toEqual(["preview_credits_exhausted"]);
        expect(base.setShowCreditsPaywall).toHaveBeenCalledWith("preview");
        expect(base.fetchImpl).not.toHaveBeenCalled();

        const screenshotFailed: string[] = [];
        const screenshotOk = await submitDashboardUrlDraft({
            ...base,
            canUseScreenshotCredit: () => false,
            canUsePreviewCredit: () => true,
            onScanFailed: (stage) => screenshotFailed.push(stage),
        });
        expect(screenshotOk).toBe(false);
        expect(screenshotFailed).toEqual(["screenshot_credits_exhausted"]);
        expect(base.setShowCreditsPaywall).toHaveBeenCalledWith("screenshot");
        expect(base.fetchImpl).not.toHaveBeenCalled();
    });
});
