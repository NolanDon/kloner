// app/dashboard/view/page.tsx
"use client";

import React, {
    useEffect,
    useMemo,
    useState,
    useCallback,
    useRef,
    memo,
} from "react";
import { scanSourceMatchesUrl } from "@/src/lib/scanSourceIdentity";
import { isDashboardProjectAccessLocked } from "./subscriptionAccess";
import Image from "next/image";
import { createPortal, flushSync } from "react-dom";
import { toast } from "react-hot-toast";
import CoinLottieBadge from "@/components/tools/CoinLottieBadge";

import { useRouter, useSearchParams } from "next/navigation";
import {
    onAuthStateChanged,
    User as FirebaseUser,
    getIdTokenResult,
    signOut as firebaseSignOut,
} from "firebase/auth";
import {
    collection,
    query,
    where,
    getDocs,
    DocumentData,
    QueryDocumentSnapshot,
    orderBy,
    limit,
    onSnapshot,
    Unsubscribe,
    addDoc,
    doc,
    updateDoc,
    deleteDoc,
    serverTimestamp,
    setDoc,
    arrayRemove,
    getDocFromServer,
    getDoc
} from "firebase/firestore";
import {
    ref as sRef,
    listAll,
    getDownloadURL,
    deleteObject,
    type StorageReference,
} from "firebase/storage";
import { auth, db, storage } from "@/lib/firebase";
import { buildFinalExport, buildSeoMetaMapForExport, SeoMeta, SeoMetaMap } from "@/components/AppPreviewEditor";
import { AppPreviewEditorCore } from "@/components/AppPreviewEditor";
import {
    Rocket,
    ChevronDown,
    Hammer,
    CheckCircle2,
    Clock3,
    Crown,
    BrushIcon,
    Clock10,
    Loader2,
    MessageCircleWarning,
    AlertTriangle,
    Archive,
    Share2,
    WrenchIcon,
    Sparkles,
    CheckCheck,
    ExternalLink,
    Copy,
    ArrowUpRight,
    ArrowRight,
    Plus,
    CrownIcon,
    Edit2,
    Clock12Icon,
    ClockPlus,
    RotateCcw,
    ChevronUp,
    X,
    Send,
    Trash2,
    LayoutGrid,
    MessageSquare,
} from "lucide-react";
import {
    isHttpUrl,
    normUrl,
    hash64,
    ensureHttp,
    extractHashFromKey,
    shortVersionFromShotPath,
    rendersEqual,
} from "./page.helpers";
import { CREDIT_LIMITS, TRIAL_AI_EDIT_CHANGE_LIMIT, TRIAL_CREDIT_LIMITS, UserTier, deriveAiEditCreditsRemaining, monthlyLimitFor, resolveEffectiveTier, isEffectiveTrialing } from "@/src/lib/credits";
import { bootstrapServerSession, ensureSessionAndCsrf, resetAuthClientCaches } from "@/lib/auth-client";
import type { UrlDoc } from "@/app/dashboard/types";
import { sendKlonerSlackEvent } from "@/src/lib/klonerSlackEvents";
import { useVercelIntegration } from "@/src/hooks/useVercelIntegration";
import { archiveRender, filterRendersForBuilder, resolveStorageUrl, useResolvedImg } from "@/src/lib/renders";
import { archiveApp } from "@/src/lib/apps";
import { AnimatePresence, motion } from "framer-motion";
import SuccessConfetti from "../../../components/tools/SuccessConfetti";
import KlonerLoader from "@/components/KlonerLoader";
import {
    buildTimedOutDraftIssueState,
    buildTimedOutUrlProcessingSession,
    isTimedOutUrlProcessingSession,
    canContinueUrlProcessingSession,
    isUrlGenerationConfirmedReady,
    isArchiveReadyForScan,
    normalizeDashboardDraftRecords,
    resolveDashboardDraftThumbnailUrl,
    isTimedOutDraftLoadingState,
    shouldSuppressCompletedDraftIssue,
    type DashboardUrlProcessingSession,
    submitDashboardUrlDraft,
    isArchiveSizeLimitPaywallResponse,
    reportAsyncScanCompleted,
    rememberAsyncScanRequestId,
    peekAsyncScanRequestId,
} from "./draftFlow";
import { requestEditorNavigation, type EditorNavigationResult } from "./editorNavigation";
import UrlProcessingPopup from "@/components/UrlProcessingPopup";
import { extractArchivedPageIdsFromRender, fetchRenderForDeployment, getArchivedRoutesForRender, persistArchivedPageIds, scrubArchivedRoutes, secureHtmlForPreviewIframe, withArchivedPageIds } from "@/components/helpers";
import { useModal } from "@/components/ui/ModalContext";
import AppBuilderEditor from "@/components/AppBuilderEditorRouted";
import WebsitePrePaywall from "@/components/WebsitePrePaywall";
import { BILLING_STARTS_TODAY_CTA, BILLING_STARTS_TODAY_NOTE, EARLY_GENERATION_PAYWALL_ENABLED, canDownloadProject, hasSubscriptionAccess, ONE_CLICK_UPGRADE_CHARGE_NOTE, STRIPE_TRIAL_DAYS, TRIAL_CTA_LABEL, viewerBillsImmediately } from "@/src/lib/billingAccess";
import { getPublicHttpUrlRejectionReason, validateAndNormalizePublicHttpUrl } from "@/src/lib/publicHttpUrl";
import { recordDeployAnalytics } from "@/components/analytics";
import { CONSENT_ACCEPTED_EVENT, trackMixpanel } from "@/lib/mixpanel";

const VERCEL_INTEGRATION_SLUG =
    process.env.NEXT_PUBLIC_VERCEL_INTEGRATION_SLUG || "kloner";

const ACCENT = "#FF8D21";
const WORKSPACE_AUTONOMY_V3_TEST_UID = "FJPVD2BuHrXBLhOFOBWi9oW7Apt1";
const WORKSPACE_AUTONOMY_V3_TEST_EMAIL = "nolan796@live.ca";
const DEPLOY_RETRY_BASE_DELAY_MS = 1500;
const DEPLOY_RETRY_MAX_DELAY_MS = 30000;
const APP_DEPLOY_REQUEST_TIMEOUT_MS = 15 * 60 * 1000;

function computeDeployRetryDelayMs(attempt: number): number {
    const normalizedAttempt = Math.max(1, Math.floor(attempt));
    const rawDelay = DEPLOY_RETRY_BASE_DELAY_MS * Math.pow(2, normalizedAttempt - 1);
    return Math.min(DEPLOY_RETRY_MAX_DELAY_MS, rawDelay);
}
const ARCHIVE_READINESS_WAIT_MS = 10 * 60 * 1000;
const ARCHIVE_READINESS_WAIT_MESSAGE = "Your website is taking longer than expected to prepare. We haven't confirmed it's ready yet. Return to your dashboard and try opening it again in a few minutes.";
const CAPTURE_STALL_TIMEOUT_MS = ARCHIVE_READINESS_WAIT_MS;
const RENDER_STALL_TIMEOUT_MS = 5 * 60 * 1000;
const CAPTURE_ISSUE_NOTICE_MS = 10 * 1000;
const FRONTEND_TIMEOUT_DEDUPE_TTL_MS = 10 * 60 * 1000;
const FRONTEND_TIMEOUT_DEDUPE_STORAGE_KEY = "dashboardViewFrontendTimeoutAlertsV1";
const CAPTURE_STALE_ALERT_STORAGE_KEY = "dashboardViewCaptureStaleAlertsV1";
const CAPTURE_STALLED_ALERT_STORAGE_KEY = "dashboardViewCaptureStalledAlertsV1";
const URL_SCAN_RETRY_BACKOFF_STORAGE_KEY = "dashboardViewUrlRetryBackoffV1";
const URL_ISSUE_DISMISS_STORAGE_KEY = "dashboardViewUrlIssueDismissalsV1";
const URL_SCAN_RETRY_BACKOFF_SEQUENCE_MS = [10_000, 20_000, 40_000, 90_000, 180_000, 360_000, 720_000];
const AUTOQUEUE_DEDUPE_STORAGE_KEY = "dashboardViewAutoQueueDedupeV1";
const AUTOQUEUE_DEDUPE_TTL_MS = 2 * 60 * 1000;
const AUTOQUEUE_CONSUMED_STORAGE_KEY = "dashboardViewAutoQueueConsumedV1";
const AUTOQUEUE_CONSUMED_TTL_MS = 24 * 60 * 60 * 1000;
const DRAFT_PENDING_MISSING_TTL_MS = 20_000;
const DRAFT_EDIT_BUTTON_LOCK_MS = 45_000;
const DRAFT_PROMOTION_SCAN_STORAGE_KEY = "dashboardViewDraftPromotionScanStateV1";
const URL_PROCESSING_AUTO_CONTINUE_DELAY_MS = 3000;
const URL_ADD_SUCCESS_MESSAGE = "Your URL has been successfully added!";
const APP_WIZARD_PROMPT_MAX_CHARS = 2000;
const FIRST_GEN_TRIAL_OBSERVE_MS = 15 * 1000;
const FIRST_GEN_TRIAL_SESSION_INTERVAL = 3;
const RENDER_TRIAL_SESSION_STORAGE_KEY = "kloner.firstGenTrial.renderSessions.v1";
const APP_BUILDER_TRIAL_SESSION_STORAGE_KEY = "kloner.firstGenTrial.appBuilderSessions.v1";
const CHECKOUT_FETCH_TIMEOUT_MS = 20_000;
const CHECKOUT_SESSION_FETCH_TIMEOUT_MS = 60_000;
const APP_BUILDER_COOKIE_CONSENT_KEY = "kloner.appBuilder.necessaryCookiesAccepted.v1";
const APP_BUILDER_COOKIE_CONSENT_COOKIE = "kloner_app_builder_nc";

type DraftPromotionScanState = {
    draftId: string;
    sourceUrl: string;
    phase: "scanning" | "warning" | "ready" | "generating" | "error";
    contractVersion?: string | null;
    requestId?: string | null;
    appId?: string | null;
    uid?: string | null;
    url?: string | null;
    status: string | null;
    stage?: string | null;
    progress?: number | null;
    progressPercent?: number | null;
    progressLabel?: string | null;
    message?: string | null;
    error?: string | null;
    finished?: boolean | null;
    zipPath: string | null;
    zipUrl: string | null;
    archiveHealth: any | null;
    warning: any | null;
    warningCode: string | null;
    warningMessage: string | null;
    warningAction: string | null;
    lastError: string | null;
    lastErrorCode: string | null;
    retry: boolean | null;
    crawlProgressStage: string | null;
    crawlProgressMessage: string | null;
    crawlProgressProgress: number | null;
    updatedAt: number;
};

type ScanProgressUiState = {
    contractVersion: string | null;
    requestId: string | null;
    jobId?: string | null;
    appId: string | null;
    uid: string | null;
    url: string | null;
    status: string | null;
    stage: string | null;
    progress: number | null;
    progressPercent: number | null;
    progressLabel: string | null;
    message: string | null;
    error: string | null;
    finished: boolean;
};

const SCAN_STAGE_LABELS: Record<string, string> = {
    starting: "Starting scan…",
    fetching_page: "Fetching page…",
    gathering_assets: "Gathering assets…",
    parsing_structure: "Parsing structure…",
    stitching_files: "Stitching files…",
    finalizing: "Finalizing…",
    ready: "Ready",
    error: "Error",
};

function normalizeProgressPercent(value: unknown): number | null {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    const next = value <= 1 ? value * 100 : value;
    return Math.max(0, Math.min(100, Math.round(next)));
}

function toTimestampMs(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    if (value && typeof value === "object" && typeof (value as any).toMillis === "function") {
        const next = (value as any).toMillis();
        return typeof next === "number" && Number.isFinite(next) ? next : null;
    }
    return null;
}

function normalizeScanStageLabel(stage: string | null | undefined, progressLabel: string | null | undefined, status: string | null | undefined, finished: boolean, error: string | null | undefined): string | null {
    const explicit = String(progressLabel || "").trim();
    if (explicit) return explicit;

    const normalizedStage = String(stage || "").trim().toLowerCase();
    if (normalizedStage && SCAN_STAGE_LABELS[normalizedStage]) {
        return SCAN_STAGE_LABELS[normalizedStage];
    }

    const normalizedStatus = String(status || "").trim().toLowerCase();
    if (normalizedStatus === "ready" || finished) return "Ready";
    if (normalizedStatus === "error") return String(error || "").trim() || "Error";
    return null;
}

function extractScanProgressUi(source: any): ScanProgressUiState | null {
    if (!source || typeof source !== "object") return null;

    const progressEnvelope =
        source.crawlProgress && typeof source.crawlProgress === "object"
            ? source.crawlProgress
            : source.progress && typeof source.progress === "object" && !Array.isArray(source.progress)
                ? source.progress
                : null;

    const contractVersion = String(source.contractVersion || progressEnvelope?.contractVersion || "").trim() || null;
    const requestId = String(source.requestId || progressEnvelope?.requestId || "").trim() || null;
    const jobId = String(source.jobId || progressEnvelope?.jobId || "").trim() || null;
    const appId = String(source.appId || progressEnvelope?.appId || "").trim() || null;
    const uid = String(source.uid || progressEnvelope?.uid || "").trim() || null;
    const url = String(source.url || progressEnvelope?.url || "").trim() || null;
    const status = String(source.status || progressEnvelope?.status || "").trim() || null;
    const stage = String(source.stage || source.uiStage || progressEnvelope?.stage || progressEnvelope?.uiStage || "").trim() || null;
    const progress = normalizeProgressPercent(source.progress ?? progressEnvelope?.progress);
    const progressPercent = normalizeProgressPercent(source.progressPercent ?? progressEnvelope?.progressPercent ?? progress);
    const message = String(source.message || source.uiMessage || progressEnvelope?.message || progressEnvelope?.uiMessage || "").trim() || null;
    const error = String(source.error || source.uiError || progressEnvelope?.error || progressEnvelope?.uiError || "").trim() || null;
    const finished = Boolean(source.finished === true || progressEnvelope?.finished === true || status === "ready" || status === "error" || stage === "ready" || stage === "error");
    const progressLabel = normalizeScanStageLabel(stage, source.progressLabel ?? progressEnvelope?.progressLabel ?? null, status, finished, error)
        || message
        || null;

    if (
        !contractVersion &&
        !requestId &&
        !jobId &&
        !appId &&
        !uid &&
        !url &&
        !status &&
        !stage &&
        progress === null &&
        progressPercent === null &&
        !progressLabel &&
        !message &&
        !error &&
        !finished
    ) {
        return null;
    }

    return {
        contractVersion,
        requestId,
        jobId,
        appId,
        uid,
        url,
        status,
        stage,
        progress,
        progressPercent,
        progressLabel,
        message,
        error,
        finished,
    };
}

function matchesScanJob(source: any, job: ScanProgressUiState | null | undefined): boolean {
    if (!job) return true;
    if (!source || typeof source !== "object") return false;

    const sourceRequestId = String(source.requestId || "").trim() || null;
    const sourceJobId = String(source.jobId || "").trim() || null;
    const sourceAppId = String(source.appId || "").trim() || null;
    const sourceUid = String(source.uid || "").trim() || null;
    const sourceUrl = String(source.url || "").trim() || null;

    if (job.requestId && sourceRequestId !== job.requestId) return false;
    if (job.jobId && sourceJobId !== job.jobId) return false;
    if (job.appId && sourceAppId !== job.appId) return false;
    if (job.uid && sourceUid !== job.uid) return false;
    if (job.url && sourceUrl && normUrl(sourceUrl) !== normUrl(job.url)) return false;
    if (job.url && !sourceUrl) return false;

    return true;
}

function compareUrlDocRecency(a: any, b: any): number {
    const aTime = toTimestampMs(a?.updatedAt) ?? toTimestampMs(a?.createdAt) ?? 0;
    const bTime = toTimestampMs(b?.updatedAt) ?? toTimestampMs(b?.createdAt) ?? 0;
    if (aTime !== bTime) return bTime - aTime;

    const aId = String(a?.id || "");
    const bId = String(b?.id || "");
    return bId.localeCompare(aId);
}

function pickActiveUrlDoc<T extends { id: string; url?: string | null; updatedAt?: any; createdAt?: any }>(
    docs: T[],
    activeJob: ScanProgressUiState | null | undefined,
    targetUrl: string | null | undefined,
): T | null {
    const validDocs = docs.filter((doc) => !!validateAndNormalizePublicHttpUrl(String(doc?.url || "")));
    if (!validDocs.length) return null;

    if (activeJob && (!targetUrl || scanSourceMatchesUrl(activeJob, targetUrl))) {
        const matched = validDocs
            .filter((doc) => matchesScanJob(doc, activeJob))
            .sort(compareUrlDocRecency);
        if (matched.length) return matched[0];
        return null;
    }

    const normalizedTarget = validateAndNormalizePublicHttpUrl(String(targetUrl || ""));
    if (normalizedTarget) {
        const targetDocs = validDocs
            .filter((doc) => normUrl(String(doc.url || "")) === normUrl(normalizedTarget))
            .sort(compareUrlDocRecency);
        if (targetDocs.length) return targetDocs[0];
        return null;
    }

    return [...validDocs].sort(compareUrlDocRecency)[0] ?? null;
}

function getDraftPromotionScanStorageKey(uid: string): string {
    return `${DRAFT_PROMOTION_SCAN_STORAGE_KEY}:${uid || "anonymous"}`;
}

function readDraftPromotionScanStateMap(uid: string): Record<string, DraftPromotionScanState> {
    if (typeof window === "undefined" || !uid) return {};

    try {
        const raw = window.localStorage.getItem(getDraftPromotionScanStorageKey(uid));
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return {};
        return parsed as Record<string, DraftPromotionScanState>;
    } catch {
        return {};
    }
}

function writeDraftPromotionScanStateMap(uid: string, map: Record<string, DraftPromotionScanState>): void {
    if (typeof window === "undefined" || !uid) return;

    try {
        const keys = Object.keys(map);
        const storageKey = getDraftPromotionScanStorageKey(uid);
        if (!keys.length) {
            window.localStorage.removeItem(storageKey);
            return;
        }
        window.localStorage.setItem(storageKey, JSON.stringify(map));
    } catch {
        // ignore local persistence failures
    }
}

function normalizeDraftPromotionScanState(draftId: string, sourceUrl: string, patch: Partial<DraftPromotionScanState>): DraftPromotionScanState {
    const legacyPatch = patch as Partial<DraftPromotionScanState> & {
        crawlProgressStage?: string | null;
        crawlProgressMessage?: string | null;
        crawlProgressProgress?: number | null;
    };
    const progressUi = extractScanProgressUi({
        ...patch,
        stage: patch.stage || legacyPatch.crawlProgressStage || null,
        progressPercent: patch.progressPercent ?? legacyPatch.crawlProgressProgress ?? null,
        progressLabel: patch.progressLabel || legacyPatch.crawlProgressMessage || null,
        message: patch.message || legacyPatch.crawlProgressMessage || null,
        error: patch.error || patch.lastError || null,
        finished: patch.finished ?? null,
        url: patch.url || sourceUrl,
        appId: patch.appId || draftId,
        requestId: patch.requestId || null,
    });
    return {
        draftId,
        sourceUrl,
        phase: patch.phase || "scanning",
        contractVersion: progressUi?.contractVersion || null,
        requestId: progressUi?.requestId || null,
        appId: progressUi?.appId || draftId,
        uid: progressUi?.uid || null,
        url: progressUi?.url || sourceUrl,
        status: typeof patch.status === "string" ? patch.status : null,
        stage: progressUi?.stage || null,
        progress: progressUi?.progress ?? null,
        progressPercent: progressUi?.progressPercent ?? null,
        progressLabel: progressUi?.progressLabel || null,
        message: progressUi?.message || null,
        error: progressUi?.error || null,
        finished: progressUi?.finished ?? null,
        zipPath: typeof patch.zipPath === "string" && patch.zipPath.trim() ? patch.zipPath.trim() : null,
        zipUrl: typeof patch.zipUrl === "string" && patch.zipUrl.trim() ? patch.zipUrl.trim() : null,
        archiveHealth: patch.archiveHealth ?? null,
        warning: patch.warning ?? null,
        warningCode: typeof patch.warningCode === "string" && patch.warningCode.trim() ? patch.warningCode.trim() : null,
        warningMessage: typeof patch.warningMessage === "string" && patch.warningMessage.trim() ? patch.warningMessage.trim() : null,
        warningAction: typeof patch.warningAction === "string" && patch.warningAction.trim() ? patch.warningAction.trim() : null,
        lastError: typeof patch.lastError === "string" && patch.lastError.trim() ? patch.lastError.trim() : null,
        lastErrorCode: typeof patch.lastErrorCode === "string" && patch.lastErrorCode.trim() ? patch.lastErrorCode.trim() : null,
        retry: typeof patch.retry === "boolean" ? patch.retry : null,
        crawlProgressStage: typeof patch.crawlProgressStage === "string" && patch.crawlProgressStage.trim() ? patch.crawlProgressStage.trim() : null,
        crawlProgressMessage: typeof patch.crawlProgressMessage === "string" && patch.crawlProgressMessage.trim() ? patch.crawlProgressMessage.trim() : null,
        crawlProgressProgress: typeof patch.crawlProgressProgress === "number" && Number.isFinite(patch.crawlProgressProgress) ? patch.crawlProgressProgress : null,
        updatedAt: typeof patch.updatedAt === "number" && Number.isFinite(patch.updatedAt) ? patch.updatedAt : Date.now(),
    };
}

function isTerminalReadyScanProgress(snapshot: ScanProgressUiState | null | undefined): boolean {
    if (!snapshot) return false;

    const progressPercent = normalizeProgressPercent(snapshot.progressPercent ?? snapshot.progress);
    return Boolean(
        snapshot.finished === true &&
        String(snapshot.status || "").trim().toLowerCase() === "ready" &&
        progressPercent === 100 &&
        String(snapshot.progressLabel || "").trim() === "Ready"
    );
}

function isDraftPromotionScanPending(state?: DraftPromotionScanState | null): boolean {
    if (!state) return false;

    const status = String(state.status || "").trim().toLowerCase();
    const archiveReady = Boolean(state.zipPath || state.zipUrl);

    return Boolean(
        state.phase === "scanning" ||
        state.phase === "generating" ||
        status === "processing" ||
        status === "in_progress" ||
        status === "queued" ||
        status === "pending" ||
        status === "booting" ||
        ((status === "ready" || status === "warning") && !archiveReady)
    );
}

function getCookieValueSafe(name: string): string | null {
    if (typeof document === "undefined") return null;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
    return match ? decodeURIComponent(match[1] || "") : null;
}


function hasAcceptedAppBuilderNecessaryCookies(): boolean {
    if (typeof window === "undefined") return false;
    try {
        if (window.localStorage.getItem(APP_BUILDER_COOKIE_CONSENT_KEY) === "1") return true;
    } catch {
        // ignore
    }
    return getCookieValueSafe(APP_BUILDER_COOKIE_CONSENT_COOKIE) === "1";
}

function persistAppBuilderNecessaryCookiesConsent(): void {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    try {
        window.localStorage.setItem(APP_BUILDER_COOKIE_CONSENT_KEY, "1");
    } catch {
        // ignore
    }
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${APP_BUILDER_COOKIE_CONSENT_COOKIE}=1; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax${secure}`;
}

function isScreenshotCreditLimitResponse(status: number, payload: any): boolean {
    if (status !== 429) return false;

    const errorText = String(payload?.error || payload?.message || "").toLowerCase();
    const reasonText = String(payload?.reason || payload?.code || "").toLowerCase();
    const remaining = payload?.remaining;

    return (
        errorText.includes("monthly snapshot limit reached") ||
        errorText.includes("monthly scan limit reached") ||
        errorText.includes("screenshot credits") ||
        errorText.includes("scan credits") ||
        reasonText === "snapshot_credits_exhausted" ||
        reasonText === "monthly_snapshot_limit" ||
        reasonText === "snapshot_credit_limit" ||
        (typeof remaining === "number" && remaining <= 0)
    );
}

function shouldShowTrialPromptForSession(storageKey: string, everyNthSession: number): boolean {
    if (typeof window === "undefined") return false;
    const safeEvery = Number.isFinite(everyNthSession) && everyNthSession > 1
        ? Math.floor(everyNthSession)
        : 3;
    try {
        const raw = window.localStorage.getItem(storageKey);
        const prev = Number.parseInt(raw || "0", 10);
        const next = Number.isFinite(prev) && prev > 0 ? prev + 1 : 1;
        window.localStorage.setItem(storageKey, String(next));
        return next % safeEvery === 0;
    } catch {
        return false;
    }
}

function readCaptureStaleAlertCache(): Record<string, number> {
    if (typeof window === "undefined") return {};
    try {
        const raw = window.sessionStorage.getItem(CAPTURE_STALE_ALERT_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return {};
        return parsed as Record<string, number>;
    } catch {
        return {};
    }
}

function writeCaptureStaleAlertCache(cache: Record<string, number>): void {
    if (typeof window === "undefined") return;
    try {
        const keys = Object.keys(cache);
        if (!keys.length) {
            window.sessionStorage.removeItem(CAPTURE_STALE_ALERT_STORAGE_KEY);
            return;
        }
        window.sessionStorage.setItem(CAPTURE_STALE_ALERT_STORAGE_KEY, JSON.stringify(cache));
    } catch {
        // ignore
    }
}

function hasCaptureStaleAlertBeenSent(normalizedUrl: string): boolean {
    if (typeof window === "undefined") return false;
    const cache = readCaptureStaleAlertCache();
    return typeof cache[normalizedUrl] === "number";
}

function markCaptureStaleAlertSent(normalizedUrl: string): void {
    if (typeof window === "undefined") return;
    const cache = readCaptureStaleAlertCache();
    cache[normalizedUrl] = Date.now();
    writeCaptureStaleAlertCache(cache);
}

function clearCaptureStaleAlertSent(normalizedUrl: string): void {
    if (typeof window === "undefined") return;
    const cache = readCaptureStaleAlertCache();
    if (!Object.prototype.hasOwnProperty.call(cache, normalizedUrl)) return;
    delete cache[normalizedUrl];
    writeCaptureStaleAlertCache(cache);
}

function readCaptureStalledAlertCache(): Record<string, number> {
    if (typeof window === "undefined") return {};
    try {
        const raw = window.sessionStorage.getItem(CAPTURE_STALLED_ALERT_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return {};
        return parsed as Record<string, number>;
    } catch {
        return {};
    }
}

function writeCaptureStalledAlertCache(cache: Record<string, number>): void {
    if (typeof window === "undefined") return;
    try {
        const keys = Object.keys(cache);
        if (!keys.length) {
            window.sessionStorage.removeItem(CAPTURE_STALLED_ALERT_STORAGE_KEY);
            return;
        }
        window.sessionStorage.setItem(CAPTURE_STALLED_ALERT_STORAGE_KEY, JSON.stringify(cache));
    } catch {
        // ignore
    }
}

function hasCaptureStalledAlertBeenSent(normalizedUrl: string): boolean {
    if (typeof window === "undefined") return false;
    const cache = readCaptureStalledAlertCache();
    return typeof cache[normalizedUrl] === "number";
}

function markCaptureStalledAlertSent(normalizedUrl: string): void {
    if (typeof window === "undefined") return;
    const cache = readCaptureStalledAlertCache();
    cache[normalizedUrl] = Date.now();
    writeCaptureStalledAlertCache(cache);
}

function clearCaptureStalledAlertSent(normalizedUrl: string): void {
    if (typeof window === "undefined") return;
    const cache = readCaptureStalledAlertCache();
    if (!Object.prototype.hasOwnProperty.call(cache, normalizedUrl)) return;
    delete cache[normalizedUrl];
    writeCaptureStalledAlertCache(cache);
}

type UrlStatusUi = "queued" | "processing" | "ready" | "stale" | "error" | "unknown";

type UrlRetryBackoffState = {
    attempt: number;
    until: number;
};

type UrlRetryBackoffMap = Record<string, UrlRetryBackoffState>;

function isArchiveBackedUrlDoc(doc?: Partial<UrlDoc> | null): boolean {
    return Boolean(doc && (doc.archiveMode || doc.zipPath || doc.zipUrl));
}

function getUrlArtifactCount(doc?: Partial<UrlDoc> | null): number {
    if (!doc) return 0;

    const screenshotPathCount = Array.isArray(doc.screenshotPaths)
        ? doc.screenshotPaths.filter((p) => typeof p === "string" && !!p).length
        : 0;
    const screenshotMetaCount = Array.isArray(doc.screenshots)
        ? doc.screenshots.length
        : 0;
    const archiveCount = isArchiveBackedUrlDoc(doc) ? (typeof doc.zipPageCount === "number" && Number.isFinite(doc.zipPageCount) && doc.zipPageCount > 0 ? doc.zipPageCount : 1) : 0;

    return Math.max(screenshotPathCount + screenshotMetaCount, archiveCount);
}

function normalizeUrlStatus(
    raw?: UrlDoc["status"],
    shotCount?: number,
    updatedAt?: any,
    lastError?: unknown,
): UrlStatusUi {
    const s = String(raw || "unknown").toLowerCase();
    const lastErrorText = String(lastError || "").toLowerCase();

    if (s === "stale") return "stale";
    if (s === "error") return "error";
    if (lastErrorText) return "error";
    if (s === "uploaded" || s === "done" || s === "ready") return "ready";
    if (s === "in_progress" || s === "processing") return "processing";

    if (s === "queued") {
        const STALE_MIN_MS = 6 * 60 * 1000;
        const ts =
            typeof updatedAt?.toMillis === "function"
                ? updatedAt.toMillis()
                : Date.parse(updatedAt || "");
        if (Number.isFinite(ts) && Date.now() - ts > STALE_MIN_MS) return "stale";
        return (shotCount || 0) > 0 ? "processing" : "queued";
    }

    return "unknown";
}

function formatProcessingUrlTitle(rawUrl: string | null | undefined): string {
    const cleaned = String(rawUrl || "").trim();
    if (!cleaned) return "Processing your site";

    try {
        const parsed = new URL(cleaned);
        const host = parsed.hostname.replace(/^www\./i, "").trim();
        if (!host) return "Processing your site";
        return `Processing ${host}`;
    } catch {
        const host = cleaned
            .replace(/^https?:\/\//i, "")
            .replace(/^www\./i, "")
            .split(/[/?#]/)[0]
            .trim();
        return host ? `Processing ${host}` : "Processing your site";
    }
}

type UrlRescanWarningState = {
    blocking: boolean;
    code: string | null;
    message: string;
    details: string | null;
    action: string | null;
    retryable: boolean | null;
};

function stringifyWarningDetails(value: unknown): string | null {
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed || null;
    }

    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }

    if (!value || typeof value !== "object") return null;

    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return null;
    }
}

function extractUrlRescanWarning(source: any): UrlRescanWarningState | null {
    if (!source || typeof source !== "object") return null;

    const archiveHealth = source.archiveHealth && typeof source.archiveHealth === "object" ? source.archiveHealth : null;
    const warning = source.warning && typeof source.warning === "object" ? source.warning : null;

    const codeCandidates = [
        warning?.code,
        warning?.warningCode,
        source.warningCode,
        source.errorCode,
        source.errorReason,
        source.code,
        archiveHealth?.warningCode,
        archiveHealth?.errorCode,
        archiveHealth?.errorReason,
    ];
    const rawCode = codeCandidates.map((value) => String(value || "").trim()).find(Boolean) || null;
    const normalizedCode = rawCode ? rawCode.toLowerCase() : "";

    const actionCandidates = [
        warning?.warningAction,
        source.warningAction,
        source.warning_action,
        archiveHealth?.warningAction,
    ];
    const action = actionCandidates.map((value) => String(value || "").trim()).find(Boolean) || null;
    const normalizedAction = action ? action.toLowerCase() : "";
    const archiveNeedsRescan = archiveHealth?.needsRescan;

    const needsRescan =
        archiveNeedsRescan === true ||
        source.needsRescan === true ||
        source.rescanRequired === true ||
        ((archiveNeedsRescan !== false) &&
            (
                normalizedCode === "archive_rescan_required" ||
                normalizedCode === "rescan_url" ||
                normalizedAction.includes("rescan") ||
                normalizedCode.includes("rescan")
            ));

    const messageCandidates = [
        warning?.message,
        warning?.warningMessage,
        source.warningMessage,
        source.userMessage,
        source.message,
        source.errorMessage,
        source.errorReason,
        archiveHealth?.warningMessage,
        archiveHealth?.userMessage,
        archiveHealth?.errorReason,
    ];
    const detailsCandidates = [
        warning?.details,
        source.details,
        archiveHealth?.details,
    ];

    const message =
        messageCandidates.map((value) => String(value || "").trim()).find(Boolean) || ""

    const details = detailsCandidates
        .map((value) => stringifyWarningDetails(value))
        .find(Boolean) || null;

    const retryableValue =
        typeof source.retryable === "boolean"
            ? source.retryable
            : typeof warning?.retryable === "boolean"
                ? warning.retryable
                : typeof archiveHealth?.retryable === "boolean"
                    ? archiveHealth.retryable
                    : null;

    if (archiveHealth?.status === "healthy" && archiveNeedsRescan !== true) return null;
    if (!needsRescan && !message && !details) return null;

    return {
        blocking: needsRescan,
        code: rawCode,
        message,
        details,
        action,
        retryable: retryableValue === true ? true : needsRescan ? true : null,
    };
}

type AppCardIssueState = {
    code: string | null;
    message: string;
    details: string | null;
    action: string | null;
    retryable: boolean;
    blocked: boolean;
};

function extractAppCardIssueState(source: any): AppCardIssueState | null {
    if (!source || typeof source !== "object") return null;

    const normalizedStatus = String(source.status || "").trim().toLowerCase();
    const normalizedRecommendedAction = String(source.recommendedAction || "").trim().toLowerCase();

    const warnings = (Array.isArray(source.warnings) ? (source.warnings as Array<Record<string, any>>) : [])
        .filter((item) => !!item && typeof item === "object");
    const primaryWarning = warnings[0] || null;
    const archiveHealth = source.archiveHealth && typeof source.archiveHealth === "object" ? source.archiveHealth : null;
    const warning = extractUrlRescanWarning({
        ...source,
        warning: source.warning && typeof source.warning === "object" ? source.warning : primaryWarning,
        archiveHealth,
    });

    const codeCandidates = [
        warning?.code,
        source.warningCode,
        source.errorCode,
        source.errorReason,
        source.code,
        primaryWarning?.code,
        primaryWarning?.warningCode,
        archiveHealth?.warningCode,
        archiveHealth?.errorCode,
        archiveHealth?.errorReason,
    ];
    const rawCode = codeCandidates.map((value) => String(value || "").trim()).find(Boolean) || null;

    const messageCandidates = [
        warning?.message,
        source.warningMessage,
        source.userMessage,
        source.message,
        source.errorMessage,
        source.errorReason,
        primaryWarning?.message,
        primaryWarning?.warningMessage,
        archiveHealth?.warningMessage,
        archiveHealth?.userMessage,
        archiveHealth?.errorReason,
    ];
    const rawMessage = messageCandidates.map((value) => String(value || "").trim()).find(Boolean) || "";

    const detailsCandidates = [
        warning?.details,
        source.details,
        primaryWarning?.details,
        archiveHealth?.details,
    ];
    const rawDetails = detailsCandidates.map((value) => stringifyWarningDetails(value)).find(Boolean) || null;

    const actionCandidates = [
        warning?.action,
        source.warningAction,
        source.warning_action,
        primaryWarning?.warningAction,
        archiveHealth?.warningAction,
    ];
    const rawAction = actionCandidates.map((value) => String(value || "").trim()).find(Boolean) || null;
    const normalizedMessage = rawMessage
        .toLowerCase()
        .replace(/[.…]+$/g, "")
        .trim();
    const isProgressOnlyMessage =
        normalizedMessage === "starting scan" ||
        normalizedMessage === "scanning url" ||
        normalizedMessage === "scan in progress" ||
        normalizedMessage === "queued";

    const isPureProcessingState =
        (normalizedStatus === "starting" ||
            normalizedStatus === "processing" ||
            normalizedStatus === "queued") &&
        (normalizedRecommendedAction === "wait" || !normalizedRecommendedAction) &&
        !source.warningCode &&
        !source.errorCode &&
        !source.errorReason &&
        source.retryable !== true &&
        (!rawMessage || isProgressOnlyMessage) &&
        !rawDetails;
    if (isPureProcessingState) {
        return null;
    }

    const blockedText = [
        rawCode,
        rawMessage,
        rawDetails,
        rawAction,
        source.warningAction,
        source.errorCode,
        source.errorReason,
        source.userMessage,
        primaryWarning?.severity,
        primaryWarning?.message,
        primaryWarning?.code,
    ]
        .map((part) => String(part || "").trim())
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
    const blocked = Boolean(
        blockedText && (
            blockedText.includes("domain blocked") ||
            blockedText.includes("blocked for site cloning") ||
            blockedText.includes("blocked the snapshot request") ||
            blockedText.includes("blacklist") ||
            blockedText.includes("site blocked") ||
            blockedText.includes("not allowed") ||
            String(primaryWarning?.severity || "").toLowerCase() === "error"
        )
    );

    const retryable = !blocked && Boolean(
        warning?.retryable === true ||
        source.retryable === true ||
        source.rescanRecommended === true ||
        source.needsRescan === true ||
        source.generation?.retryable === true ||
        source.generation?.needsRescan === true ||
        archiveHealth?.retryable === true ||
        primaryWarning?.retryable === true ||
        primaryWarning?.rescanRecommended === true ||
        String(rawAction || "").toLowerCase().includes("rescan") ||
        String(rawCode || "").toLowerCase().includes("rescan") ||
        /networkerror|network error|failed to fetch|fetch failed/i.test(rawMessage || "")
    );

    if (!warning && !blocked && !retryable && !rawMessage && !rawDetails) {
        return null;
    }

    return {
        code: rawCode,
        message: rawMessage,
        details: rawDetails,
        action: rawAction,
        retryable,
        blocked,
    };
}

function hasPersistedUrlRescanFields(source: any): boolean {
    if (!source || typeof source !== "object") return false;
    const archiveHealth = source.archiveHealth && typeof source.archiveHealth === "object" ? source.archiveHealth : null;

    return Boolean(
        archiveHealth?.needsRescan === true &&
        typeof archiveHealth?.warningCode !== "undefined" &&
        typeof archiveHealth?.warningMessage !== "undefined" &&
        typeof archiveHealth?.warningAction !== "undefined" &&
        typeof archiveHealth?.errorCode !== "undefined" &&
        typeof archiveHealth?.errorReason !== "undefined" &&
        typeof archiveHealth?.userMessage !== "undefined" &&
        typeof archiveHealth?.retryable !== "undefined" &&
        typeof archiveHealth?.details !== "undefined" &&
        typeof source.warningCode !== "undefined" &&
        typeof source.warningMessage !== "undefined" &&
        typeof source.warningAction !== "undefined" &&
        typeof source.errorCode !== "undefined" &&
        typeof source.errorReason !== "undefined" &&
        typeof source.userMessage !== "undefined" &&
        typeof source.retryable !== "undefined" &&
        typeof source.details !== "undefined"
    );
}

function buildUrlRescanBackfillPatch(source: any, warning: UrlRescanWarningState | null): Partial<UrlDoc> | null {
    if (!warning?.blocking || !source || typeof source !== "object") return null;

    const archiveHealth = source.archiveHealth && typeof source.archiveHealth === "object" ? source.archiveHealth : null;
    const warningObject = source.warning && typeof source.warning === "object" ? source.warning : null;
    const nextWarningCode = source.warningCode ?? warningObject?.code ?? archiveHealth?.warningCode ?? warning.code ?? source.errorCode ?? source.errorReason ?? null;
    const nextWarningMessage = source.warningMessage ?? warningObject?.message ?? archiveHealth?.warningMessage ?? warning.message ?? source.userMessage ?? source.errorReason ?? null;
    const nextWarningAction = source.warningAction ?? warningObject?.warningAction ?? archiveHealth?.warningAction ?? warning.action ?? null;
    const nextErrorCode = source.errorCode ?? warningObject?.code ?? archiveHealth?.errorCode ?? warning.code ?? null;
    const nextErrorReason = source.errorReason ?? warningObject?.message ?? archiveHealth?.errorReason ?? warning.message ?? null;
    const nextUserMessage = source.userMessage ?? warningObject?.message ?? archiveHealth?.userMessage ?? warning.message ?? null;
    const nextRetryable = typeof source.retryable === "boolean"
        ? source.retryable
        : typeof warningObject?.retryable === "boolean"
            ? warningObject.retryable
            : typeof archiveHealth?.retryable === "boolean"
                ? archiveHealth.retryable
                : warning.retryable;
    const nextDetails = source.details ?? warningObject?.details ?? archiveHealth?.details ?? warning.details ?? null;

    return {
        archiveHealth: {
            needsRescan: true,
            warning: warningObject ?? null,
            warningCode: nextWarningCode,
            warningMessage: nextWarningMessage,
            warningAction: nextWarningAction,
            errorCode: nextErrorCode,
            errorReason: nextErrorReason,
            userMessage: nextUserMessage,
            retryable: nextRetryable,
            details: nextDetails,
        },
        warning: warningObject ?? null,
        warningCode: nextWarningCode,
        warningMessage: nextWarningMessage,
        warningAction: nextWarningAction,
        errorCode: nextErrorCode,
        errorReason: nextErrorReason,
        userMessage: nextUserMessage,
        retryable: nextRetryable,
        details: nextDetails,
        updatedAt: serverTimestamp(),
    };
}

function buildUrlScanCertaintyAuditPrompt(input: {
    url: string;
    docId: string | null;
    status: string | null;
    warning: UrlRescanWarningState | null;
}): string {
    return [
        "Backend contract audit request:",
        "A URL was captured successfully, but the scan also returned a blocking rescan warning. The frontend must not show capture success as proceedable until the scan certainty contract is explicit.",
        JSON.stringify({
            url: input.url,
            docId: input.docId,
            status: input.status,
            warning: input.warning,
            requiredBackendFields: {
                archiveHealth: {
                    needsRescan: "boolean",
                    warningCode: "string | null",
                    warningMessage: "string | null",
                    warningAction: "string | null",
                    errorCode: "string | null",
                    errorReason: "string | null",
                    userMessage: "string | null",
                    retryable: "boolean | null",
                    details: "unknown",
                },
                warning: {
                    code: "string | null",
                    message: "string | null",
                    warningAction: "string | null",
                    details: "unknown",
                },
                status: "ready | processing | queued | stale | error",
                certainty: "must be explicit before UI shows proceedable success",
            },
        }, null, 2),
    ].join("\n");
}

function getUrlRetryBackoffDelayMs(attempt: number): number {
    if (attempt <= 0) return 0;
    const index = attempt - 1;
    if (index < URL_SCAN_RETRY_BACKOFF_SEQUENCE_MS.length) {
        return URL_SCAN_RETRY_BACKOFF_SEQUENCE_MS[index];
    }

    const lastSequenceDelay = URL_SCAN_RETRY_BACKOFF_SEQUENCE_MS[URL_SCAN_RETRY_BACKOFF_SEQUENCE_MS.length - 1];
    const extraSteps = index - (URL_SCAN_RETRY_BACKOFF_SEQUENCE_MS.length - 1);
    return lastSequenceDelay * (2 ** extraSteps);
}

function formatRetryDelayLabel(totalMs: number): string {
    const totalSeconds = Math.max(0, Math.ceil(totalMs / 1000));
    if (totalSeconds < 60) return `${totalSeconds}s`;

    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function readUrlRetryBackoffMap(): UrlRetryBackoffMap {
    if (typeof window === "undefined") return {};

    try {
        const raw = window.localStorage.getItem(URL_SCAN_RETRY_BACKOFF_STORAGE_KEY);
        if (!raw) return {};

        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object") return {};

        const out: UrlRetryBackoffMap = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            const entry = value as Partial<UrlRetryBackoffState>;
            const attempt = Number(entry?.attempt || 0);
            const until = Number(entry?.until || 0);
            if (!key || !Number.isFinite(attempt) || attempt <= 0 || !Number.isFinite(until) || until <= 0) continue;
            out[key] = {
                attempt: Math.floor(attempt),
                until: Math.floor(until),
            };
        }
        return out;
    } catch {
        return {};
    }
}

function writeUrlRetryBackoffMap(map: UrlRetryBackoffMap): void {
    if (typeof window === "undefined") return;

    try {
        window.localStorage.setItem(URL_SCAN_RETRY_BACKOFF_STORAGE_KEY, JSON.stringify(map));
    } catch {
        // Ignore storage failures; the UI still works with in-memory state.
    }
}

function readUrlIssueDismissMap(): Record<string, number> {
    if (typeof window === "undefined") return {};

    try {
        const raw = window.sessionStorage.getItem(URL_ISSUE_DISMISS_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return {};

        const out: Record<string, number> = {};
        for (const [key, value] of Object.entries(parsed)) {
            const normalizedKey = String(key || "").trim();
            const ts = Number(value);
            if (!normalizedKey || !Number.isFinite(ts) || ts <= 0) continue;
            out[normalizedKey] = ts;
        }
        return out;
    } catch {
        return {};
    }
}

function writeUrlIssueDismissMap(map: Record<string, number>): void {
    if (typeof window === "undefined") return;

    try {
        if (!Object.keys(map).length) {
            window.sessionStorage.removeItem(URL_ISSUE_DISMISS_STORAGE_KEY);
            return;
        }
        window.sessionStorage.setItem(URL_ISSUE_DISMISS_STORAGE_KEY, JSON.stringify(map));
    } catch {
        // Ignore storage failures; banner behavior still works in-memory.
    }
}

function hasUrlIssueBeenDismissed(urlCanonical: string): boolean {
    if (typeof window === "undefined") return false;
    if (!urlCanonical) return false;
    const map = readUrlIssueDismissMap();
    return typeof map[urlCanonical] === "number";
}

function markUrlIssueDismissed(urlCanonical: string): void {
    if (typeof window === "undefined") return;
    if (!urlCanonical) return;
    const map = readUrlIssueDismissMap();
    map[urlCanonical] = Date.now();
    writeUrlIssueDismissMap(map);
}

function clearUrlIssueDismissed(urlCanonical: string): void {
    if (typeof window === "undefined") return;
    if (!urlCanonical) return;
    const map = readUrlIssueDismissMap();
    if (!Object.prototype.hasOwnProperty.call(map, urlCanonical)) return;
    delete map[urlCanonical];
    writeUrlIssueDismissMap(map);
}

function truncateMiddle(value: string, maxLen = 72): string {
    const text = String(value || "");
    if (text.length <= maxLen) return text;
    const head = Math.ceil((maxLen - 3) * 0.65);
    const tail = Math.floor((maxLen - 3) * 0.35);
    return `${text.slice(0, head)}...${text.slice(text.length - tail)}`;
}

function formatUrlOriginLabel(rawUrl: string): string {
    const raw = String(rawUrl || "").trim();
    if (!raw) return "";

    try {
        const parsed = new URL(raw);
        return truncateMiddle(parsed.origin.replace(/\/$/, ""), 44);
    } catch {
        const stripped = raw.replace(/^https?:\/\//i, "").replace(/\/$/, "");
        const originOnly = stripped.split(/[/?#]/, 1)[0] || stripped;
        return truncateMiddle(originOnly, 44);
    }
}

type AmberIssueBannerProps = {
    message: string;
    onDismiss: () => void;
    onRetry?: () => void;
    retryDisabled?: boolean;
    retryLabel?: string;
    details?: React.ReactNode;
    linkHref?: string | null;
    linkLabel?: string | null;
};

function AmberIssueBanner({
    message,
    onDismiss,
    onRetry,
    retryDisabled = false,
    retryLabel = "Retry",
    details,
    linkHref,
    linkLabel,
}: AmberIssueBannerProps) {
    const [showDetails, setShowDetails] = useState(false);
    const hasDetails = details != null && !(typeof details === "string" && details.trim().length === 0);
    const hasLink = Boolean(linkHref && linkLabel);

    return (
        <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: "spring", stiffness: 700, damping: 28, mass: 0.55 }}
            className="relative mt-3 overflow-hidden rounded-3xl border border-amber-300/80 bg-amber-50/95 px-4 py-3 text-xs text-amber-950 shadow-[0_14px_34px_rgba(180,108,17,0.10)] sm:pr-14"
        >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                    <span className="min-w-0 whitespace-normal break-words font-semibold leading-5 text-amber-950 sm:whitespace-nowrap sm:leading-6">
                        {message}
                    </span>
                    {hasLink ? (
                        <a
                            href={linkHref || "#"}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            className="inline-flex max-w-full items-center gap-1 font-semibold text-amber-900 underline decoration-amber-400 decoration-1 underline-offset-2 transition hover:text-amber-950"
                            title={linkLabel || linkHref || "Open URL"}
                        >
                            <span className="max-w-full truncate">{linkLabel}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                    ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:ml-auto sm:flex-nowrap sm:justify-end sm:gap-3 sm:pr-8">
                    {onRetry ? (
                        <button
                            type="button"
                            onClick={onRetry}
                            disabled={retryDisabled}
                            className="inline-flex w-full shrink-0 items-center justify-center gap-1 rounded-full border border-amber-300/80 bg-amber-100/80 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 shadow-sm transition hover:border-amber-400 hover:bg-amber-100 hover:text-amber-950 disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto sm:py-1"
                            title="Retry this URL"
                        >
                            <RotateCcw className="h-3 w-3 text-amber-800" />
                            <span>{retryLabel}</span>
                        </button>
                    ) : null}
                    {hasDetails ? (
                        <button
                            type="button"
                            onClick={() => setShowDetails((v) => !v)}
                            className="inline-flex w-full shrink-0 items-center justify-center gap-1 rounded-full border border-amber-300/70 bg-white px-3 py-1 text-[11px] font-semibold text-amber-800/90 transition hover:border-amber-400 hover:text-amber-950 sm:w-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-1.5 sm:mr-2"
                            aria-expanded={showDetails}
                            aria-label={showDetails ? "Hide details" : "View details"}
                            title={showDetails ? "Hide details" : "View details"}
                        >
                            <span>{showDetails ? "Hide details" : "View details"}</span>
                            {showDetails ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                        </button>
                    ) : null}
                </div>
            </div>
            {showDetails && hasDetails ? (
                <div className="mt-3 rounded-2xl border border-amber-200/80 bg-amber-100/60 px-3 py-3 text-[11px] leading-6 text-amber-950 shadow-sm sm:text-xs">
                    {details}
                </div>
            ) : null}
            <button
                type="button"
                onClick={onDismiss}
                className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full text-amber-700 transition hover:bg-amber-200 hover:text-amber-950 sm:right-4 sm:top-1/2 sm:-translate-y-1/2"
                aria-label="Dismiss warning"
                title="Dismiss"
            >
                <X className="h-3.5 w-3.5" />
            </button>
        </motion.div>
    );
}

type RedIssueBannerProps = {
    message: string;
    onDismiss: () => void;
    details?: React.ReactNode;
};

function RedIssueBanner({ message, onDismiss, details }: RedIssueBannerProps) {
    const [showDetails, setShowDetails] = useState(false);
    const hasDetails = details != null && !(typeof details === "string" && details.trim().length === 0);

    return (
        <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: "spring", stiffness: 700, damping: 28, mass: 0.55 }}
            className="relative mt-3 overflow-hidden rounded-3xl border border-red-300/80 bg-red-50/95 px-4 py-3 text-xs text-red-950 shadow-[0_14px_34px_rgba(185,28,28,0.10)] sm:pr-14"
        >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
                    <span className="min-w-0 flex-1 whitespace-normal break-words font-semibold leading-5 text-red-950 sm:whitespace-nowrap sm:leading-6">
                        {message}
                    </span>
                </div>
                {hasDetails ? (
                    <div className="flex flex-wrap items-center gap-2 sm:ml-auto sm:flex-nowrap sm:justify-end sm:gap-3 sm:pr-8">
                        <button
                            type="button"
                            onClick={() => setShowDetails((v) => !v)}
                            className="inline-flex w-full shrink-0 items-center justify-center gap-1 rounded-full border border-red-300/70 bg-white px-3 py-1 text-[11px] font-semibold text-red-800/90 transition hover:border-red-400 hover:text-red-950 sm:w-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-1.5 sm:mr-2"
                            aria-expanded={showDetails}
                            aria-label={showDetails ? "Hide details" : "View details"}
                            title={showDetails ? "Hide details" : "View details"}
                        >
                            <span>{showDetails ? "Hide details" : "View details"}</span>
                            {showDetails ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                        </button>
                    </div>
                ) : null}
            </div>
            {showDetails && hasDetails ? (
                <div className="mt-3 rounded-2xl border border-red-200/80 bg-red-100/60 px-3 py-3 text-[11px] leading-6 text-red-950 shadow-sm sm:text-xs">
                    {details}
                </div>
            ) : null}
            <button
                type="button"
                onClick={onDismiss}
                className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full text-red-700 transition hover:bg-red-200 hover:text-red-950 sm:right-4 sm:top-1/2 sm:-translate-y-1/2"
                aria-label="Dismiss error"
                title="Dismiss"
            >
                <X className="h-3.5 w-3.5" />
            </button>
        </motion.div>
    );
}

type MiniDashboardEntryProps = {
    onSubmitUrl: (rawUrl: string) => void;
    stripeStatus?: string | null;
    stripeCancelAtPeriodEnd?: boolean;
    billingState?: "free" | "active" | "trialing" | "trial_cancelled";
    userTier?: UserTier | "unknown";
    scanRemaining?: number | null;
    scanLimitDisplay?: string | number | null;
    editRemaining?: number | null;
    editLimitDisplay?: string | number | null;
    onManagePlan?: () => void;
    size?: "compact" | "full";
    disabled?: boolean;
    captureStatus?: UrlStatusUi | null;
    captureIssueNotice?: string | null;
    hideCaptureQueueStatus?: boolean;
    creationBusy?: boolean;
    queueActive?: boolean;
    focusUrlInputNonce?: number;
    showDevEarlyGenerationPaywallSwitch?: boolean;
    devEarlyGenerationPaywallEnabled?: boolean;
    onToggleDevEarlyGenerationPaywall?: () => void;
    showSubscriptionAccessPreviewSwitch?: boolean;
    subscriptionAccessPreviewEnabled?: boolean;
    onToggleSubscriptionAccessPreview?: () => void;
    showAdminTrialPaywallPreviews?: boolean;
    onPreviewTrialSnapshotPaywall?: () => void;
    onPreviewTrialAiPaywall?: () => void;
};

function MiniDashboardEntry({
    onSubmitUrl,
    stripeStatus,
    stripeCancelAtPeriodEnd = false,
    billingState = "free",
    userTier = "unknown",
    scanRemaining = null,
    scanLimitDisplay = null,
    editRemaining = null,
    editLimitDisplay = null,
    onManagePlan,
    size = "compact",
    disabled = false,
    captureStatus = null,
    captureIssueNotice = null,
    hideCaptureQueueStatus = false,
    creationBusy = false,
    queueActive = false,
    focusUrlInputNonce = 0,
    showDevEarlyGenerationPaywallSwitch = false,
    devEarlyGenerationPaywallEnabled = false,
    onToggleDevEarlyGenerationPaywall,
    showSubscriptionAccessPreviewSwitch = false,
    subscriptionAccessPreviewEnabled = false,
    onToggleSubscriptionAccessPreview,
    showAdminTrialPaywallPreviews = false,
    onPreviewTrialSnapshotPaywall,
    onPreviewTrialAiPaywall,
}: MiniDashboardEntryProps) {
    const isCompact = size === "compact";
    const isActiveTrial = stripeStatus === "trialing";
    const upgradeLinkLabel = (isActiveTrial || userTier === "free")
        ? "Need more scans or AI credits? Upgrade"
        : null;
    const [url, setUrl] = useState("");
    const [busy, setBusy] = useState(false);
    const [pressingSubmit, setPressingSubmit] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [dismissedCaptureIssueNotice, setDismissedCaptureIssueNotice] = useState(false);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const submitHoldTimeoutRef = useRef<number | null>(null);

    useEffect(() => {
        return () => {
            if (submitHoldTimeoutRef.current) {
                window.clearTimeout(submitHoldTimeoutRef.current);
                submitHoldTimeoutRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        if (!focusUrlInputNonce) return;
        inputRef.current?.focus();
        inputRef.current?.select?.();
    }, [focusUrlInputNonce]);

    useEffect(() => {
        setDismissedCaptureIssueNotice(false);
    }, [captureIssueNotice]);
    const showQueuedScanStatus =
        !hideCaptureQueueStatus &&
        (busy || pressingSubmit || creationBusy || queueActive);
    const isSubmissionDisabled = disabled || busy || creationBusy || queueActive;
    const isSubmissionVisuallyLocked = disabled || busy || pressingSubmit || creationBusy || queueActive;

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (busy || disabled) return;

        setError(null);
        try {
            const v = (url || "").trim();
            if (!v) {
                setError("Enter a URL to continue.");
                return;
            }
            const normalized = validateAndNormalizePublicHttpUrl(v);
            if (!normalized) {
                setError("Please enter a valid public http(s) URL.");
                return;
            }
            await Promise.resolve(onSubmitUrl(normalized));
        } finally {
            setBusy(false);
            setPressingSubmit(false);
        }
    }

    const handleSubmitPointerDown = useCallback(() => {
        if (disabled || busy || pressingSubmit) return;
        const v = (url || "").trim();
        if (!v) return;
        setError(null);
    }, [busy, disabled, pressingSubmit, url]);

    return (
        <div
            className={
                "dashboard-url-header rounded-3xl border border-neutral-200 bg-gradient-to-br from-white via-neutral-50 to-neutral-100 shadow-sm " +
                (isCompact ? "px-4 py-4 sm:px-6 sm:py-7" : "px-4 py-5 sm:px-8 sm:py-10")
            }
        >
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                    <div
                        className={
                            "hidden sm:inline-flex items-center gap-2 rounded-full text-neutral-50 bg-accent px-3 py-1 mb-4 " +
                            (isCompact ? "text-[10px] mb-3" : "text-[11px] mb-4")
                        }
                    >
                        <span>Kloner · Dashboard</span>
                    </div>

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-3">
                        <h2
                            className={
                                "tracking-tight text-neutral-900 " +
                                (isCompact ? "text-2xl sm:text-3xl" : "text-3xl sm:text-4xl")
                            }
                        >
                            Dashboard
                        </h2>
                    </div>

                    <div className="my-4 flex flex-wrap gap-2 text-sm">
                        <span className="inline-flex items-center rounded-full bg-neutral-100 px-3.5 py-2 text-sm text-neutral-700">
                            Scan credits:&nbsp;
                            <span className="font-semibold text-neutral-900">
                                {scanRemaining === null || !scanLimitDisplay
                                    ? "-"
                                    : `${scanRemaining}/${scanLimitDisplay}`}
                            </span>
                        </span>

                        <span className="inline-flex items-center rounded-full bg-neutral-100 px-3.5 py-2 text-sm text-neutral-700">
                            <span className="mr-1 inline-flex items-center">
                                <CoinLottieBadge className="h-6 w-6" />
                            </span>
                            AI credits:&nbsp;
                            <span className="font-semibold text-neutral-900">
                                {editRemaining === null
                                    ? "-"
                                    : editLimitDisplay
                                        ? `${editRemaining}/${editLimitDisplay}`
                                        : `${editRemaining}`}
                            </span>
                        </span>

                        {upgradeLinkLabel && onManagePlan ? (
                            <button
                                type="button"
                                onClick={onManagePlan}
                                className="inline-flex items-center px-1 text-sm font-normal text-[#FF8D21] underline underline-offset-4 hover:text-[#e97812] focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21]"
                            >
                                {upgradeLinkLabel}
                            </button>
                        ) : null}

                        {showDevEarlyGenerationPaywallSwitch && onToggleDevEarlyGenerationPaywall ? (
                            <button
                                type="button"
                                role="switch"
                                aria-checked={devEarlyGenerationPaywallEnabled}
                                data-state={devEarlyGenerationPaywallEnabled ? "on" : "off"}
                                onClick={onToggleDevEarlyGenerationPaywall}
                                className="dev-paywall-switch inline-flex min-h-10 items-center gap-3 rounded-full border px-3.5 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21] focus-visible:ring-offset-2"
                                title="Development-only test switch"
                            >
                                <span>Force early paywall</span>
                                <span
                                    aria-hidden="true"
                                    className="dev-paywall-switch__track relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
                                >
                                    <span className={`dev-paywall-switch__thumb absolute left-0.5 h-5 w-5 rounded-full shadow-sm transition-transform ${devEarlyGenerationPaywallEnabled ? "translate-x-5" : "translate-x-0"}`} />
                                </span>
                            </button>
                        ) : null}
                        {showSubscriptionAccessPreviewSwitch && onToggleSubscriptionAccessPreview ? (
                            <button
                                type="button"
                                role="switch"
                                aria-checked={subscriptionAccessPreviewEnabled}
                                data-state={subscriptionAccessPreviewEnabled ? "on" : "off"}
                                onClick={onToggleSubscriptionAccessPreview}
                                className="dev-paywall-switch inline-flex min-h-10 items-center gap-3 rounded-full border px-3.5 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21] focus-visible:ring-offset-2"
                                title="Admin-only visual preview; does not change subscription state"
                            >
                                <span>Preview cancelled plan</span>
                                <span
                                    aria-hidden="true"
                                    className="dev-paywall-switch__track relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
                                >
                                    <span className={`dev-paywall-switch__thumb absolute left-0.5 h-5 w-5 rounded-full shadow-sm transition-transform ${subscriptionAccessPreviewEnabled ? "translate-x-5" : "translate-x-0"}`} />
                                </span>
                            </button>
                        ) : null}
                        {showAdminTrialPaywallPreviews && onPreviewTrialSnapshotPaywall && onPreviewTrialAiPaywall ? (
                            <div className="inline-flex flex-wrap items-center gap-2">
                                <button type="button" onClick={onPreviewTrialSnapshotPaywall} className="rounded-full border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 hover:border-[#FF8D21] hover:text-neutral-900">Preview scan limit paywall</button>
                                <button type="button" onClick={onPreviewTrialAiPaywall} className="rounded-full border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 hover:border-[#FF8D21] hover:text-neutral-900">Preview AI limit paywall</button>
                            </div>
                        ) : null}
                    </div>


                </div>
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="mt-4">
                <div className="dashboard-url-input-shell rounded-full bg-white/95 p-2 shadow-[0_20px_50px_rgba(0,0,0,0.18)] ring-1 ring-neutral-200/70 backdrop-blur-md transition-all duration-300 ease-out">
                    <div className="flex items-stretch gap-2">
                        <div className="flex min-h-[60px] flex-1 items-center rounded-full px-4 sm:px-6">
                            <span className="hidden sm:inline text-neutral-400 text-base sm:text-lg font-medium mr-1">
                                https://
                            </span>

                            <input
                                ref={inputRef}
                                value={url}
                                onChange={(e) => {
                                    const value = e.target.value;
                                    setUrl(value);
                                    const cleaned = value.trim();
                                    setError(cleaned ? getPublicHttpUrlRejectionReason(cleaned) : null);
                                }}
                                onPaste={(e) => {
                                    const pasted = e.clipboardData.getData("text");
                                    if (!pasted) return;
                                    e.preventDefault();
                                    const cleaned = pasted.trim();
                                    setUrl(pasted);
                                    setError(cleaned ? getPublicHttpUrlRejectionReason(cleaned) : null);
                                }}
                                placeholder="example.com"
                                disabled={isSubmissionDisabled}
                                className="flex-1 bg-transparent outline-none text-neutral-700 text-base sm:text-lg placeholder:text-neutral-400 font-medium"
                                autoComplete="off"
                            />
                        </div>

                        <button
                            type="submit"
                            disabled={isSubmissionDisabled || !url.trim()}
                            onMouseDown={handleSubmitPointerDown}
                            className={
                                "inline-flex min-h-[52px] shrink-0 items-center justify-center rounded-full text-white transition-all active:scale-95 px-5 " +
                                (isSubmissionVisuallyLocked || !url.trim()
                                    ? "opacity-60 cursor-not-allowed"
                                    : "")
                            }
                            style={{ backgroundColor: ACCENT }}
                            aria-label="Preview from URL"
                        >
                            {showQueuedScanStatus ? (
                                <>
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                    <span className="sr-only">
                                        {creationBusy || pressingSubmit ? "Cloning" : queueActive && captureStatus === "queued" ? "Queued" : "Processing"}
                                    </span>
                                </>
                            ) : (
                                <>
                                    <ArrowRight className="h-4 w-4 md:hidden" />
                                    <span className="hidden md:inline">Clone</span>
                                    <span className="sr-only">Clone</span>
                                </>
                            )}
                        </button>
                    </div>
                </div>

                {error ? <div className="mt-2 text-sm text-red-700">{error}</div> : null}

            </form>
        </div>
    );
}

/* ───────── types ───────── */

export type SeoMetaByPage = Record<string, SeoMeta>;

export type KlonerRender = {
    id: string;
    html: string;
    referenceImage?: string | null;
    status: string;
    url?: string | null;
    urlHash?: string | null;
    nameHint?: string | null;
    multiPageMode?: boolean;
    htmlStoragePath?: string | null;
    htmlByteLength?: number | null;
    // NEW
    seoMetaByPage?: SeoMetaByPage | null;

    // PROGRESS (matches backend progress implementation)
    progressLabel?: string | null;
    progressPercent?: number | null;
};

type Shot = {
    path: string;
    url: string;
    fileName: string;

    // new fields from Firestore screenshots[]
    snapshotId?: string;
    snapshotCreatedAt?: string;
    sourceUrl?: string;
    status?: string;
    bytes?: number;
};

const RenderCard = memo(
    RenderCardInner,
    (prev, next) => {
        const a = prev.r as any;
        const b = next.r as any;
        return (
            a.id === b.id &&
            a.status === b.status &&
            (a.reason || "") === (b.reason || "") &&
            (a.html || "") === (b.html || "") &&
            (a.key || "") === (b.key || "") &&
            (a.nameHint || "") === (b.nameHint || "") &&
            (a.lastExportedAt || "") === (b.lastExportedAt || "") &&
            (a.siteConfigId || "") === (b.siteConfigId || "") &&
            (a.controllerVersion || "") === (b.controllerVersion || "") &&
            (a.model || "") === (b.model || "") &&
            // progress
            (a.progressLabel || "") === (b.progressLabel || "") &&
            (a.progressPercent || null) === (b.progressPercent || null) &&
            (a.progress || null) === (b.progress || null) &&
            prev.isDeleting === next.isDeleting &&
            prev.isOpening === next.isOpening &&
            prev.hardLocked === next.hardLocked &&
            prev.isDeploying === next.isDeploying &&
            prev.deployLocked === next.deployLocked &&
            (prev.urlHash || "") === (next.urlHash || "")
        );
    },
);


export type RenderDoc = {
    url?: string | null;
    urlHash?: string | null;
    key?: string | null;
    source?: string | null;
    referenceImage?: string | null;
    html?: string;
    reason?: string | null;
    nameHint?: string | null;
    // NOTE: add "error" here
    status: "ready" | "queued" | "failed" | "processing" | "error";
    archived?: boolean;
    createdAt?: any;
    updatedAt?: any;
    siteConfigId?: string;
    model?: string | null;
    version?: number;
    controllerVersion?: string | null;
    mode?: string | null;
    lastExportedAt?: any;
    vercelProjectId?: string | null;
    vercelProjectName?: string | null;
    lastDeployUrl?: string | null;
    seoMetaByPage?: SeoMetaByPage | null;

    progress?: number | null;
};

type ToastMsg = {
    id: string;
    text: string;
    tone?: "ok" | "warn" | "err";
};

type RenderCardProps = {
    r: { id: string } & RenderDoc;
    isDeleting: boolean;
    isOpening: boolean;
    hardLocked: boolean; // kept in props but no longer used to lock other cards
    isDeploying: boolean;
    deployLocked: boolean;
    accessLocked: boolean;
    urlHash: string | null;
    onShareWithCommunity?: (opts: { renderId: string; remixable: boolean }) => Promise<void>;
    archiveRender: (id: string) => void;
    unarchiveRender: (id: string) => void;
    continueRender: (id: string) => void;
    discardRender: (id: string) => void;
    startDeployWizard: (opts: { id: string; nameHint?: string | null }) => void;
    setShowCreditsPaywall: (mode: "deploy" | null) => void;
    push: (message: string, level?: string) => void;
    retryRender: (render: { id: string; key?: string | null }) => void; // ← new
    onRenameRender: (id: string, name: string) => Promise<void>;
};

function getTimestampMs(value: any): number | null {
    if (!value) return null;
    if (typeof value?.toMillis === "function") {
        const millis = value.toMillis();
        return Number.isFinite(millis) ? millis : null;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function isGenerationTierBlockedMessage(message: string): boolean {
    const lower = String(message || "").toLowerCase();
    return (
        lower.includes("upgrade to pro") ||
        lower.includes("upgrade to pro or agency") ||
        lower.includes("app_generation_tier_blocked") ||
        lower.includes("app_wizard_tier_blocked") ||
        lower.includes("app_create_tier_blocked")
    );
}

function isDraftEditAccessGateMessage(message: string): boolean {
    const lower = String(message || "").toLowerCase();
    return (
        isGenerationTierBlockedMessage(lower) ||
        lower.includes("upgrade to continue editing this draft") ||
        lower.includes("continue editing this draft")
    );
}

// ============================================================================
// HELPER FUNCTION: Strict deployment check
// ============================================================================
function isRenderDeployed(r: { lastExportedAt?: any; lastDeployUrl?: string; vercelProjectId?: string | null; vercelProjectName?: string | null }): boolean {
    return !!(
        r.lastExportedAt &&
        r.lastDeployUrl &&
        (r.vercelProjectId || r.vercelProjectName)
    );
}

// ============================================================================
// RENDER CARD COMPONENT
// ============================================================================
function RenderCardInner({
    r,
    isDeleting,
    isOpening,
    isDeploying,
    deployLocked,
    accessLocked,
    urlHash,
    continueRender,
    retryRender,
    discardRender,
    startDeployWizard,
    archiveRender,
    unarchiveRender,
    onShareWithCommunity,
    setShowCreditsPaywall,
    push,
    onRenameRender,
}: RenderCardProps) {
    const router = useRouter();

    const isQueued = r.status === "queued" || r.status === "processing";

    const reason =
        typeof (r as any).reason === "string" ? (r as any).reason : null;

    // "failed" = timeout-style error, regardless of html
    const isFailed =
        (r.status === "error" || r.status === "failed") &&
        (reason === "timeout_or_worker_shutdown" || reason === "timeout");

    // ✅ STRICT deployment check - must have ALL these fields
    const isDeployed = isRenderDeployed(r as any);
    const isArchived = !!r.archived;

    const isCommunityBuild = r.source === "community_remix";

    // progress normalization: prefer explicit percent, then raw `progress`
    const rawPercent =
        typeof (r as any).progress === "number" ? (r as any).progress : null;

    const normalizedProgressPercent =
        typeof rawPercent === "number" && !Number.isNaN(rawPercent)
            ? Math.min(100, Math.max(0, rawPercent))
            : null;

    // finished when at 100% and not queued/deploying
    const isComplete =
        normalizedProgressPercent !== null &&
        normalizedProgressPercent >= 100 &&
        !isQueued &&
        !isDeploying;

    // only the actively building/deploying card gets a progress bar
    const hasActiveProgress =
        normalizedProgressPercent !== null &&
        normalizedProgressPercent < 100 &&
        (isQueued || isDeploying);

    const normalizedProgressLabel = hasActiveProgress
        ? isDeploying
            ? "Deploying…"
            : "Building preview…"
        : null;

    const progressDetail = useMemo(() => {
        if (normalizedProgressPercent === null) return null;
        const p = Math.max(0, Math.min(100, normalizedProgressPercent));

        // If backend provides a label, prefer it (it tends to be more accurate than heuristics).
        const backendLabel =
            typeof (r as any).progressLabel === "string"
                ? String((r as any).progressLabel).trim()
                : "";
        if (backendLabel) return backendLabel;

        if (isDeploying) {
            if (p < 15) return "Packaging your site…";
            if (p < 35) return "Uploading files…";
            if (p < 65) return "Building on Vercel…";
            if (p < 85) return "Warming up deployment…";
            return "Finalizing…";
        }

        // Preview build
        if (p < 10) return "Starting… ~4 min left";
        if (p < 25) return "Reading layout… ~3 min left";
        if (p < 45) return "Generating page… ~2 min left";
        if (p < 65) return "Applying styles… ~1 min left";
        if (p < 80) return "Linking sections… ~1 min left";
        if (p < 95) return "Finalizing… <1 min left";
        return "Wrapping up…";
    }, [normalizedProgressPercent, isDeploying, r]);

    const hasProgressInfo = !isComplete && hasActiveProgress;
    const isBuilding = hasActiveProgress;

    // only the card that is actually building/deploying is locked
    const isThisCardLockedForBuild = hasActiveProgress;
    const [allowStuckCardCancel, setAllowStuckCardCancel] = useState(false);

    useEffect(() => {
        if (!isQueued) {
            setAllowStuckCardCancel(false);
            return;
        }

        const startedAtMs = getTimestampMs(r.updatedAt) ?? getTimestampMs(r.createdAt);
        if (!startedAtMs) {
            setAllowStuckCardCancel(false);
            return;
        }

        const elapsedMs = Date.now() - startedAtMs;
        const remainingMs = Math.max(0, RENDER_STALL_TIMEOUT_MS - elapsedMs);
        if (remainingMs === 0) {
            setAllowStuckCardCancel(true);
            return;
        }

        const timeoutId = window.setTimeout(() => {
            setAllowStuckCardCancel(true);
        }, remainingMs);

        return () => window.clearTimeout(timeoutId);
    }, [isQueued, r.updatedAt, r.createdAt, r.id]);

    const isStuckQueued = isQueued && allowStuckCardCancel;

    const disableOpen =
        isOpening || isDeploying || isArchived || isThisCardLockedForBuild;

    const { src: refImgUrl, onError: refImgErr } = useResolvedImg(r.key || "");

    const { showConfirm, showAlert } = useModal();

    const versionLabel = shortVersionFromShotPath(
        r.key ?? "",
        (urlHash as string | undefined) ?? null,
    );

    const controllerVersion =
        typeof r.controllerVersion === "string" ? r.controllerVersion : "";

    const model = typeof r.model === "string" ? r.model : "";

    const [shareOpen, setShareOpen] = useState(false);
    const [shareRemixable, setShareRemixable] = useState(true);
    const [shareBusy, setShareBusy] = useState(false);
    const [alreadyShared, setAlreadyShared] = useState(false);
    const [checkingShared, setCheckingShared] = useState(false);
    const [shareError, setShareError] = useState<string | null>(null);
    const isDev = process.env.NODE_ENV === "development";
    const [shareProjectName, setShareProjectName] = useState("");
    const hasEditedShareNameRef = useRef(false);

    const srcDoc = useMemo(() => {
        if (!r.html) return "";
        let safeHtml = r.html.trim();

        safeHtml = safeHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
        safeHtml = safeHtml.replace(/\son\w+\s*=\s*(['"]).*?\1/gi, "");
        safeHtml = safeHtml.replace(
            /href\s*=\s*(['"])\s*javascript:[^'"]*\1/gi,
            'href="#"',
        );

        const csp = `
<meta http-equiv="Content-Security-Policy"
    content="
        default-src 'none';
        img-src data: blob: http: https:;
        style-src 'unsafe-inline' https:;
        font-src https: data:;
        script-src 'none';
        connect-src 'none';
    ">
`.trim();

        const base = r.html ? `<base target="_blank" rel="noopener noreferrer">` : "";
        return `${csp}${base}${safeHtml}`;
    }, [r.html]);

    const isDeployedFlag = isDeployed;
    const isArchivedFlag = isArchived;
    const renderDisplayName = (() => {
        const hinted = String(r.nameHint || "").trim();
        if (hinted) return hinted;
        try {
            const rawUrl = String((r as any)?.url || "").trim();
            if (rawUrl) return new URL(rawUrl).hostname.replace(/^www\./, "");
        } catch {
            // ignore
        }
        return `Render ${String(r.id || "").slice(0, 8)}`;
    })();
    const [isEditingName, setIsEditingName] = useState(false);
    const [nameDraft, setNameDraft] = useState(renderDisplayName);

    useEffect(() => {
        if (!isEditingName) {
            setNameDraft(renderDisplayName);
        }
    }, [isEditingName, renderDisplayName]);

    const submitRenderRename = useCallback(async () => {
        const trimmed = nameDraft.trim();
        if (!trimmed) {
            setNameDraft(renderDisplayName);
            setIsEditingName(false);
            return;
        }
        if (trimmed === renderDisplayName) {
            setIsEditingName(false);
            return;
        }
        await onRenameRender(r.id, trimmed);
        setIsEditingName(false);
    }, [nameDraft, onRenameRender, r.id, renderDisplayName]);

    const showIframe = !!r.html?.trim();

    // ✅ Enhanced deployThis function with validation
    const deployThis = () => {
        if (!r.html?.trim()) {
            push?.("No HTML content to deploy", "warn");
            return;
        }

        // ✅ Block if already deployed
        if (isDeployedFlag) {
            push?.("This render is already deployed. View it in deployments.", "warn");
            return;
        }

        if (isArchivedFlag) {
            push?.("Unarchive this render first to deploy it", "warn");
            return;
        }

        if (deployLocked) {
            setShowCreditsPaywall("deploy");
            return;
        }

        startDeployWizard({ id: r.id, nameHint: r.nameHint ?? undefined });
    };

    const handleArchiveClick = async () => {
        if (isDeleting || isDeploying) return;

        if (isArchivedFlag) {
            unarchiveRender(r.id);
            return;
        }

        const ok = await showConfirm(
            "Move this preview into your archive? It will be hidden from your main dashboard.",
            "Archive Preview"
        );
        if (!ok) return;

        archiveRender(r.id);
    };

    async function handleShareClick() {
        if (!r.id || !r.html || !r.key) return;

        const raw = (shareProjectName ?? "").trim();
        if (!raw) {
            setShareError("Add a name for this build before sharing.");
            return;
        }
        if (shareError) return;

        const finalName = raw;

        setShareBusy(true);

        try {
            const res = await fetch("/api/gallery/share", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    renderId: r.id,
                    html: r.html,
                    name: finalName,
                    screenshotKey: r.key || null,
                    remixable: shareRemixable,
                }),
            });

            const data = await res.json().catch(() => ({} as any));
            if (!res.ok || (data as any).error) {
                throw new Error((data as any).error || "Failed to share community build");
            }

            if ((data as any).alreadyShared) {
                setAlreadyShared(true);
            } else {
                setAlreadyShared(false);
            }

            await onShareWithCommunity?.({ renderId: r.id, remixable: shareRemixable });
            setShareOpen(false);
        } catch (err: any) {
            console.error("Failed to share community build", err);
            setShareError(err?.message || "Failed to share community build");

            toast?.error?.("Failed to share this build. Please try again.") ??
                toast?.("Failed to share this build. Please try again.");
        } finally {
            setShareBusy(false);
        }
    }

    useEffect(() => {
        let cancelled = false;

        async function checkShared() {
            if (!r?.id) return;

            setCheckingShared(true);

            try {
                const res = await fetch(
                    `/api/gallery/check-shared?renderId=${encodeURIComponent(r.id)}`,
                    {
                        method: "GET",
                        credentials: "include",
                    },
                );

                const data = await res.json().catch(() => ({} as any));
                if (cancelled) return;

                setAlreadyShared(!!(data as any)?.alreadyShared);
            } catch {
                // ignore
            } finally {
                if (!cancelled) setCheckingShared(false);
            }
        }

        void checkShared();

        return () => {
            cancelled = true;
        };
    }, [r?.id]);

    return (
        <div
            className={[
                "relative flex flex-col overflow-visible rounded-xl border bg-white shadow-sm hover:shadow-md transition-shadow",
                isArchivedFlag ? "border-amber-300/70 bg-amber-50/50" : "border-neutral-200",
                accessLocked ? "opacity-60 grayscale" : "",
                // ✅ community rebuild/remix: clearer but still clean
                isCommunityBuild && !isArchivedFlag
                    ? [
                        "border-[rgba(255,141,33,0.65)]",
                        "ring-2 ring-[rgba(255,141,33,0.20)]",
                        "shadow-[0_18px_44px_rgba(255,141,33,0.14)]",
                        "bg-[linear-gradient(180deg,rgba(255,141,33,0.06),rgba(255,255,255,0.0))]",
                        "after:pointer-events-none after:absolute after:-inset-[1px] after:rounded-[0.85rem] after:content-['']",
                        "after:ring-1 after:ring-[rgba(255,141,33,0.22)]",
                    ].join(" ")
                    : "",
            ].join(" ")}
        >
            {/* ✅ community badge */}
            {isCommunityBuild && (
                <span
                    className="absolute left-2 bottom-2 z-40 inline-flex items-center gap-1.5 rounded-full bg-accent px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm"
                    title="Created from a community build"
                >
                    <svg
                        className="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        aria-hidden="true"
                    >
                        <path
                            d="M7 7h6a4 4 0 0 1 4 4v1"
                            stroke="currentColor"
                            strokeWidth="2.25"
                            strokeLinecap="round"
                        />
                        <path
                            d="M17 7l2 2-2 2"
                            stroke="currentColor"
                            strokeWidth="2.25"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <path
                            d="M17 17H11a4 4 0 0 1-4-4v-1"
                            stroke="currentColor"
                            strokeWidth="2.25"
                            strokeLinecap="round"
                        />
                        <path
                            d="M7 17l-2-2 2-2"
                            stroke="currentColor"
                            strokeWidth="2.25"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                    </svg>
                    remixed
                </span>
            )}


            {/* ✅ render id badge */}
            {!shareOpen && (
                <>
                    <span
                        className="absolute left-2 top-2 z-40 inline-flex items-center rounded-full border border-blue-200 bg-blue-50/90 px-2 py-0.5 text-[10px] font-semibold text-blue-700 shadow-sm"
                        title={`Render ID: ${String(r?.id || "").slice(0, 10)}`}
                    >
                        v1
                    </span>
                </>
            )}

            {/* model badge – bottom left */}
            {/* {model && isDev && (
                <span
                    className="absolute left-2 bottom-1 z-30 inline-flex items-center gap-1 rounded-full bg-neutral-900/85 px-2 py-0.5 text-[10px] text-neutral-50 shadow-sm"
                    title={`Model ${model}`}
                >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    <span>{model}</span>
                </span>
            )} */}

            {isArchivedFlag && (
                <span
                    className="absolute left-2 top-7 z-30 mt-1 rounded-full bg-amber-200/90 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 shadow"
                    title="Archived previews are hidden from the main dashboard"
                >
                    Archived
                </span>
            )}

            {!isDeployedFlag && !isArchivedFlag && (
                <button
                    onClick={() => discardRender(r.id)}
                    disabled={isDeleting || (isBuilding && !isStuckQueued)}
                    aria-label="Discard preview"
                    title={isStuckQueued ? "Delete this preview and clear the stuck processing state" : "Delete this editable preview"}
                    className="absolute right-2 top-2 z-50 inline-flex h-6 w-6 items-center justify-center rounded-full border shadow-sm transition-all duration-150 bg-white/85 border-neutral-200 text-neutral-400 hover:bg-red-600 hover:border-red-600 hover:text-white hover:shadow-md hover:scale-[1.04] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-2 disabled:opacity-60 disabled:pointer-events-none"
                >
                    <X className="h-3.5 w-3.5 transition-colors" />
                </button>
            )}

            {/* main visual area – fixed aspect so no extra deadspace */}
            <div className="relative aspect-[3/3] w-full overflow-hidden">
                {!refImgUrl ? (
                    <div className="grid h-full w-full place-items-center text-sm text-neutral-500">
                        No snapshot available
                    </div>
                ) : (
                    <a className="block h-full w-full relative" title="Open the base screenshot">
                        <img
                            src={refImgUrl}
                            alt={r.nameHint || "preview"}
                            onError={refImgErr}
                            className={`pointer-events-none select-none object-cover opacity-[0.25] ${isArchivedFlag ? "grayscale" : ""
                                }`}
                            draggable={false}
                        />
                    </a>
                )}


                <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
                    <div className="pointer-events-auto flex w-[calc(100%-1rem)] max-w-xs flex-col items-stretch rounded-xl border border-neutral-200 bg-white/80 p-3 text-[11px] shadow-lg backdrop-blur-sm min-[420px]:w-auto min-[420px]:text-xs md:max-w-sm">
                        <div className="mb-3 rounded-lg border border-neutral-300 bg-white/90 px-2.5 py-1.5 shadow-sm">
                            {isEditingName ? (
                                <div className="flex items-center gap-2">
                                    <input
                                        value={nameDraft}
                                        onChange={(e) => setNameDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                void submitRenderRename();
                                            }
                                            if (e.key === "Escape") {
                                                e.preventDefault();
                                                setNameDraft(renderDisplayName);
                                                setIsEditingName(false);
                                            }
                                        }}
                                        className="min-w-0 flex-1 rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm font-medium text-neutral-900 outline-none focus:border-neutral-400"
                                        aria-label="Rename website"
                                        maxLength={80}
                                        autoFocus
                                    />
                                    <button
                                        type="button"
                                        onClick={() => void submitRenderRename()}
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                                        aria-label="Save name"
                                        title="Save"
                                    >
                                        <CheckCheck className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setNameDraft(renderDisplayName);
                                            setIsEditingName(false);
                                        }}
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                                        aria-label="Cancel rename"
                                        title="Cancel"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            ) : (
                                <div className="flex items-center gap-2">
                                    <div
                                        className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-neutral-900"
                                        title={renderDisplayName}
                                    >
                                        {renderDisplayName}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setIsEditingName(true)}
                                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                                        aria-label="Edit website name"
                                        title="Edit name"
                                    >
                                        <Edit2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            )}
                        </div>
                        {/* top row: deploy / customize */}
                        {!shareOpen && (
                            <div className="flex w-full flex-col items-stretch gap-2 font-semibold min-[360px]:flex-row min-[360px]:flex-nowrap">
                                <button
                                    onClick={
                                        isDeployedFlag
                                            ? () => {
                                                router.push("/dashboard/deployments");
                                            }
                                            : deployThis
                                    }
                                    disabled={
                                        isArchivedFlag ||
                                        (!r.html && !isDeployedFlag) ||
                                        isDeleting ||
                                        isDeploying ||
                                        isThisCardLockedForBuild
                                    }
                                    className={`group inline-flex min-w-0 flex-1 items-center justify-center gap-2 overflow-hidden rounded-full px-3 py-1.5 text-[11px] min-[420px]:px-4 min-[420px]:text-xs ${isArchivedFlag
                                        ? "cursor-not-allowed bg-neutral-50 text-neutral-400"
                                        : isDeployedFlag
                                            ? "bg-emerald-500 text-white shadow-sm hover:bg-green-700"
                                            : "bg-accent text-white shadow-sm hover:bg-accent/90 disabled:opacity-60"
                                        }`}
                                    title={
                                        isArchivedFlag
                                            ? "Unarchive this preview to deploy it"
                                            : isDeployedFlag
                                                ? "View and manage this deployment"
                                                : !r.html?.trim()
                                                    ? "This preview HTML is not available yet. Click Customize to finish generating it, then deploy."
                                                    : deployLocked
                                                        ? "Upgrade to publish live sites"
                                                        : "Deploy current HTML to Vercel"
                                    }
                                >
                                    {isDeploying ? (
                                        <>
                                            <span className="min-w-0">Deploying…</span>
                                            <Rocket className="h-4 w-4 shrink-0 animate-pulse" />
                                        </>
                                    ) : isDeployedFlag ? (
                                        <>
                                            <span className="min-w-0">Deployed</span>
                                            <ExternalLink className="h-4 w-4 shrink-0" />
                                        </>
                                    ) : (
                                        <>
                                            <span className="min-w-0">Deploy</span>
                                            <Rocket className="h-4 w-4 shrink-0 transform transition-transform duration-150 group-hover:-translate-y-0.5" />
                                        </>
                                    )}
                                </button>

                                {!isDeployedFlag && (
                                    <button
                                        onClick={async () => {
                                            if (isFailed) {
                                                retryRender({ id: r.id, key: r.key || null });
                                            } else {
                                                continueRender(r.id);
                                            }
                                        }}
                                        disabled={((disableOpen || isDeleting || !r.html || accessLocked) && !isFailed)}
                                        className="group inline-flex min-w-0 flex-1 items-center justify-center gap-2 overflow-hidden rounded-full border border-neutral-500 px-3 py-1.5 text-[11px] text-neutral-800 shadow-sm disabled:opacity-60 min-[420px]:text-xs"
                                        title={
                                            isArchivedFlag
                                                ? "Unarchive to customize this preview"
                                                                                : accessLocked
                                                                                    ? "Subscription access is paused until it is resumed"
                                                : isBuilding || isQueued
                                                    ? "Still building preview"
                                                    : isFailed
                                                        ? "Retry the render operation"
                                                        : !r.html?.trim()
                                                            ? "Open the editor to finish preparing this preview"
                                                            : "Open editor to customize"
                                        }
                                    >
                                        <span className="min-w-0">
                                            {isBuilding || isQueued
                                                ? "Building…"
                                                : isFailed
                                                    ? "Retry"
                                                    : "Edit"}
                                        </span>

                                        {isFailed ? (
                                            <WrenchIcon className="h-4 w-4 shrink-0 transform transition-transform duration-150 group-hover:-translate-y-0.5" />
                                        ) : (
                                            (isBuilding || isQueued) ?
                                                <Hammer className="ghost-hammer-swing h-4 w-4 shrink-0 transform transition-transform duration-150 group-hover:-translate-y-0.5" />
                                                :
                                                <BrushIcon className="h-4 w-4 shrink-0 transform transition-transform duration-150 group-hover:-translate-y-0.5" />
                                        )}
                                    </button>
                                )}
                            </div>
                        )}

                        {isFailed && !r.html && (
                            <p className="mt-1 text-[11px] text-amber-500">
                                This preview hit a timeout. Click &quot;Retry&quot; to try again.
                            </p>
                        )}

                        {/* progress bar / status – only for the active build/deploy and never at 100% */}
                        {hasProgressInfo && (
                            <div className="mt-2 w-full">
                                <div className="mb-1 flex flex-col gap-1 text-[10px] font-semibold leading-4 text-neutral-600 min-[360px]:flex-row min-[360px]:items-start min-[360px]:justify-between">
                                    <span className="min-w-0 break-words" aria-live="polite">
                                        {progressDetail ?? normalizedProgressLabel}
                                    </span>
                                    {normalizedProgressPercent !== null && (
                                        <span className="self-end font-semibold tabular-nums min-[360px]:self-auto">
                                            {Math.round(normalizedProgressPercent)}%
                                        </span>
                                    )}
                                </div>

                                {normalizedProgressPercent !== null && (
                                    <div
                                        className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200/70"
                                        aria-label="Progress"
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        aria-valuenow={Math.max(0, Math.min(100, normalizedProgressPercent))}
                                        role="progressbar"
                                    >
                                        <div
                                            className="h-full bg-accent transition-[width] duration-500 ease-out"
                                            style={{
                                                width: `${Math.max(0, Math.min(100, normalizedProgressPercent))}%`,
                                            }}
                                        />
                                    </div>
                                )}
                            </div>
                        )}

                        {/* bottom row: open site / share / archive */}
                        {/* <div className="flex w-full flex-wrap items-center justify-between gap-1"> */}
                        {r.siteConfigId && (
                            <button
                                onClick={() => router.push(`/site/${r.siteConfigId}`)}
                                disabled={isDeleting}
                                className="inline-flex items-center gap-1.5 rounded-full border border-neutral-300 bg-white/70 px-2.5 py-1 text-[11px] text-neutral-800 shadow-sm hover:border-neutral-400 disabled:opacity-60"
                                title="Open generated layout site"
                            >
                                <span>Open site</span>
                                <Rocket className="h-3.5 w-3.5" />
                            </button>
                        )}

                        {onShareWithCommunity && (
                            <div className="mt-4 flex w-full flex-wrap items-center justify-center gap-1.5">
                                {!shareOpen && (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => setShareOpen((prev) => !prev)}
                                            disabled={
                                                alreadyShared ||
                                                !r.html?.trim() ||
                                                isDeleting ||
                                                isDeploying ||
                                                isQueued ||
                                                isFailed
                                            }
                                            className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-neutral-300 bg-white/60 px-2.5 py-1 text-[11px] text-neutral-600 hover:border-neutral-400 disabled:opacity-50"
                                            title={
                                                alreadyShared
                                                    ? "This build is already shared to the community gallery"
                                                    : "Share this build to the Kloner community gallery"
                                            }
                                        >
                                            <span>
                                                {alreadyShared
                                                    ? "Shared"
                                                    : shareOpen
                                                        ? "Cancel sharing"
                                                        : "Share"}
                                            </span>
                                            <Share2 className="h-3.5 w-3.5" />
                                        </button>

                                        <button
                                            onClick={handleArchiveClick}
                                            disabled={
                                                !r.html?.trim() ||
                                                isDeleting ||
                                                isDeploying ||
                                                isQueued ||
                                                isFailed
                                            }
                                            className={`inline-flex min-w-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] shadow-sm disabled:opacity-50 disabled:cursor-not-allowed ${isArchivedFlag
                                                ? "border-amber-500 bg-amber-50 text-amber-900 hover:bg-amber-100"
                                                : "border-neutral-300 bg-white/60 text-neutral-700 hover:border-neutral-400"
                                                }`}
                                            title={
                                                isArchivedFlag
                                                    ? "Move back to active previews"
                                                    : "Move this preview into your archive"
                                            }
                                        >
                                            <span>{isArchivedFlag ? "Unarchive" : "Archive"}</span>
                                            <Archive className="h-3.5 w-3.5" />
                                        </button>
                                    </>
                                )}
                            </div>
                        )}
                        {/* </div> */}

                        {onShareWithCommunity && (
                            <div>
                                {shareOpen && !alreadyShared && (
                                    <div className="px-3 text-[10px] text-neutral-700">
                                        <p className="mb-2">
                                            Publishing to Kloner community. Name your project and
                                            optionally allow other users to remix a copy of your layout.
                                        </p>

                                        <div className="mb-2">
                                            <label className="mb-1 block text-[10px] text-neutral-700">
                                                Project name
                                            </label>

                                            <input
                                                type="text"
                                                value={shareProjectName}
                                                onChange={(e) => {
                                                    const v = e.target.value;
                                                    hasEditedShareNameRef.current = true;

                                                    const forbidden =
                                                        /\.(com|ca|org|net|io|co|app|dev)\b/i.test(v) ||
                                                        /\bwww\./i.test(v) ||
                                                        /\bhttps?:\/\//i.test(v) ||
                                                        /\.\w{2,}$/i.test(v);

                                                    const allowed = /^[a-zA-Z0-9\- ]*$/.test(v);

                                                    if (forbidden) {
                                                        setShareError(
                                                            "Remove .com/.ca/www and any dots or URLs.",
                                                        );
                                                    } else if (!allowed) {
                                                        setShareError(
                                                            "Use only letters, numbers, spaces, and dashes.",
                                                        );
                                                    } else {
                                                        setShareError(null);
                                                    }

                                                    setShareProjectName(v);
                                                }}
                                                placeholder="e.g. cookie gift landing, portfolio v2"
                                                className={`w-full rounded-full border px-2 py-1 text-[10px] bg-white text-neutral-800 placeholder:text-neutral-400 focus:outline-none focus:ring-1 ${shareError
                                                    ? "border-red-500 focus:ring-red-500"
                                                    : "border-neutral-300 focus:ring-accent"
                                                    }`}
                                            />

                                            <div className="mt-0.5 min-h-[14px]">
                                                {shareError && (
                                                    <p className="text-[10px] text-red-600">
                                                        {shareError}
                                                    </p>
                                                )}
                                            </div>
                                        </div>

                                        <label className="mb-2 inline-flex items-center gap-2 text-[10px] text-neutral-700">
                                            <input
                                                type="checkbox"
                                                className="h-3 w-3 rounded border-neutral-300"
                                                checked={shareRemixable}
                                                onChange={(e) => setShareRemixable(e.target.checked)}
                                            />
                                            <span>Allow community to copy build</span>
                                        </label>

                                        <div className="mt-1 flex justify-end gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setShareOpen(false)}
                                                className="rounded-full px-2 py-1 text-[10px] text-neutral-500 hover:bg-neutral-100"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleShareClick}
                                                disabled={shareBusy}
                                                className="inline-flex items-center gap-1 rounded-full bg-accent px-3 py-1 text-[10px] text-white hover:opacity-80 disabled:opacity-60"
                                            >
                                                {shareBusy ? "Sharing…" : "Share build"}
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* generic overlay spinner only when this card is queued/deploying and has no bar */}
                {(isQueued || isDeploying) && !hasProgressInfo && (
                    <CenterSpinner
                        label={
                            isDeploying
                                ? "Deploying…"
                                : isQueued
                                    ? isStuckQueued
                                        ? "Still building. You can cancel this stuck preview now."
                                        : "Building site. This may take up to five minutes"
                                    : "Locked…"
                        }
                    />
                )}

                {isStuckQueued && !isDeleting && !isDeploying && (
                    <div className="absolute inset-x-0 bottom-4 z-40 flex justify-center px-4">
                        <button
                            type="button"
                            onClick={() => discardRender(r.id)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-red-700 shadow-sm hover:border-red-300 hover:bg-red-50"
                            title="Cancel the stuck preview and clear the processing card"
                        >
                            Cancel stuck preview
                        </button>
                    </div>
                )}
            </div>

            {showIframe && (
                <div className="relative h-0 overflow-hidden" aria-hidden>
                    <iframe
                        title={`r-${r.id}`}
                        className="h-0 w-full"
                        sandbox="allow-same-origin"
                        referrerPolicy="no-referrer"
                        allow="clipboard-read; clipboard-write"
                        key={`frame-${r.id}`}
                        srcDoc={srcDoc}
                    />
                </div>
            )}
        </div>
    );
}


/* ───────── toasts ───────── */

function useToasts() {
    const [toasts, setToasts] = useState<ToastMsg[]>([]);

    const push = useCallback(
        (text: string, tone: "ok" | "warn" | "err" = "ok") => {
            const id = `${Date.now()}_${Math.random()
                .toString(36)
                .slice(2, 8)}`;
            setToasts((t) => [...t, { id, text, tone }]);
            setTimeout(
                () =>
                    setToasts((t) => t.filter((m) => m.id !== id)),
                6800
            );
        },
        []
    );

    return { toasts, push };
}

function Toasts({ toasts }: { toasts: ToastMsg[] }) {
    return (
        <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[calc(100%-2rem)] flex-col items-end gap-2 sm:w-auto">
            {toasts.map((t) => (
                <div
                    key={t.id}
                    role={t.tone === "err" ? "alert" : "status"}
                    className={`dashboard-toast pointer-events-auto flex w-fit max-w-full items-center gap-3 rounded-full border px-5 py-3 text-sm leading-5 shadow-lg backdrop-blur-md ${t.tone === "ok"
                        ? "dashboard-toast-ok"
                        : t.tone === "warn"
                            ? "dashboard-toast-warn"
                            : "dashboard-toast-error"
                        }`}
                >
                    {t.tone === "ok" ? (
                        <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                    ) : (
                        <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
                    )}
                    <span>{t.text}</span>
                </div>
            ))}
        </div>
    );
}

/* ───────── shared UI ───────── */

const CenterSpinner = memo(function CenterSpinner({
    label = "Loading…",
    dim = true,
    size = 30,
}: {
    label?: string;
    dim?: boolean;
    size?: number;
}) {
    return (
        <div
            className={`absolute inset-0 z-30 grid place-items-center ${dim ? "bg-white/85" : ""
                }`}
        >
            <div
                className="flex items-center gap-2 px-3 py-1.5 text-xs text-neutral-800"
                role="status"
                aria-live="polite"
            >
                <span
                    className="inline-block rounded-full border-2 border-neutral-300"
                    style={{
                        width: size,
                        height: size,
                        borderTopColor: ACCENT,
                        animation: "spin 0.8s linear infinite",
                    }}
                    aria-hidden
                />
                {/* {label} */}
            </div>
        </div>
    );
});

// ============================================================================
// APP CARD COMPONENT
// ============================================================================
function AppCard({
    app,
    isDeleting,
    isArchiving,
    isPendingCreation,
    pendingRetryable = false,
    pendingStale = false,
    onRetryPendingCreation,
    onRetryAppIssue,
    onClearPendingCreation,
    disableActions,
    accessLocked,
    onCustomize,
    onArchive,
    onRename,
    onDeploy,
    onDelete,
    onDeleteDraft,
    onPromoteDraft,
    onUpgradeDraft,
    appBuilderNavigated = false,
    draftPromotionScanState = null,
}: {
    app: { id: string; name: string; createdAt: any; updatedAt: any; isDeployed?: boolean; productionUrl?: string | null; lastDeployUrl?: string | null; pendingCompleted?: boolean; sourceUrl?: string | null; details?: unknown; thumbnailUrl?: string | null };
    isDeleting: boolean;
    isArchiving: boolean;
    isPendingCreation: boolean;
    pendingRetryable?: boolean;
    pendingStale?: boolean;
    onRetryPendingCreation?: () => void;
    onRetryAppIssue?: (app: { id: string; url?: string | null; sourceUrl?: string | null }) => void;
    onClearPendingCreation?: () => void;
    disableActions: boolean;
    accessLocked: boolean;
    onCustomize: (appId: string) => void;
    onArchive: (appId: string) => void;
    onRename: (appId: string, name: string) => Promise<void>;
    onDeploy: (app: { id: string; name: string }) => void;
    onDelete: (appId: string) => void;
    onDeleteDraft?: (draft: { draftId: string; id: string }) => void;
    onUpgradeDraft?: () => void;
    onPromoteDraft?: (draft: {
        draftId: string;
        id: string;
        name: string;
        createdAt: any;
        sourceUrl?: string | null;
        skipPreviewCreditGate?: boolean;
    }) => void;
    appBuilderNavigated?: boolean;
    draftPromotionScanState?: DraftPromotionScanState | null;
}) {
    const router = useRouter();
    const showVersionBadge = process.env.NODE_ENV !== "production";

    const isDeployedFlag = Boolean((app as any)?.isDeployed) || Boolean((app as any)?.productionUrl) || Boolean((app as any)?.lastDeployUrl);
    const deployedSiteUrl = String((app as any)?.productionUrl || (app as any)?.lastDeployUrl || "").trim();
    const isPendingCompleted = Boolean((app as any)?.pendingCompleted);
    const isDraftCard = Boolean((app as any)?.draftId);
    const appIssue = useMemo(() => {
        const issue = extractAppCardIssueState(app as any);
        return shouldSuppressCompletedDraftIssue(app as any, issue) ? null : issue;
    }, [app]);
    const appIssueIsBlocked = Boolean(appIssue?.blocked);
    const appIssueIsRetryable = Boolean(appIssue && !appIssueIsBlocked && appIssue.retryable);
    const pendingIssue = isPendingCreation ? appIssue : null;
    const draftPromotionScanPending = isDraftPromotionScanPending(draftPromotionScanState);
    const draftPromotionScanIssue = useMemo(() => {
        const state = draftPromotionScanState!;
        if (!isDraftCard || !state) return null;

        const progressDetails = (() => {
            const raw = String(state.crawlProgressMessage || "").trim();
            if (!raw) return null;
            if (/scan completed successfully|completed successfully|successfully completed/i.test(raw)) return null;
            return raw;
        })();

        const issue = extractAppCardIssueState({
            status: state.status,
            warning: state.warning,
            warningCode: state.warningCode,
            warningMessage: state.warningMessage,
            warningAction: state.warningAction,
            errorCode: state.lastErrorCode,
            errorReason: state.lastError,
            userMessage: state.lastError,
            details: state.archiveHealth?.details ?? state.warning?.details ?? progressDetails,
            retryable: state.retry ?? null,
            archiveHealth: state.archiveHealth,
        });

        const completedLike = Boolean(
            state.status === "ready" ||
            state.phase === "ready" ||
            state.phase === "warning" ||
            state.zipPath ||
            state.zipUrl,
        );
        if (completedLike && issue && !issue.blocked && !issue.retryable) {
            return null;
        }

        return issue;
    }, [draftPromotionScanState, isDraftCard]);
    const draftLoadingTimedOut = useMemo(() => {
        if (!isDraftCard) return false;
        return isTimedOutDraftLoadingState({
            ...app,
            status: draftPromotionScanState?.status ?? (app as any)?.status ?? null,
            updatedAt: draftPromotionScanState?.updatedAt ?? (app as any)?.updatedAt ?? (app as any)?.createdAt ?? null,
        });
    }, [app, draftPromotionScanState?.status, draftPromotionScanState?.updatedAt, isDraftCard]);
    const draftTimeoutIssue = draftLoadingTimedOut ? buildTimedOutDraftIssueState() : null;
    const draftIssue = isDraftCard ? (appIssue || draftPromotionScanIssue || draftTimeoutIssue) : null;
    const draftIssueIsBlocked = Boolean(draftIssue?.blocked);
    const draftIssueIsAccessGate = Boolean(
        draftIssue &&
        isDraftEditAccessGateMessage(
            [
                draftIssue.message,
                draftIssue.details,
                draftIssue.action,
                draftIssue.code,
            ]
                .map((part) => String(part || "").trim())
                .filter(Boolean)
                .join(" "),
        ),
    );
    const draftIssueNeedsWarning = Boolean(draftIssue && !draftIssueIsAccessGate);
    const pendingIssueIsBlocked = Boolean(pendingIssue?.blocked);
    const pendingIssueIsRetryable = Boolean(pendingIssue && !pendingIssueIsBlocked && pendingIssue.retryable);
    const issueLooksLikePromotionProgress = Boolean(
        appIssue && /draft app promotion started|wait a moment before opening the builder|promotion\s+(started|in progress)/i.test(
            `${String(appIssue.message || "")} ${String(appIssue.details || "")}`,
        ),
    );
    const suppressLivePromotionIssue = Boolean(
        !isDraftCard &&
        issueLooksLikePromotionProgress &&
        !appIssueIsBlocked &&
        !appIssueIsRetryable,
    );
    const draftIssueIsPromotionProgress = Boolean(
        draftIssue && /draft app promotion started|wait a moment before opening the builder|promotion\s+(started|in progress)/i.test(
            `${String(draftIssue.message || "")} ${String(draftIssue.details || "")}`,
        ),
    );
    const draftIssueSummary = useMemo(() => {
        if (!draftIssue) return "";

        const raw = [
            draftIssue.message,
            draftIssue.details,
            draftIssue.code,
            draftIssue.action,
        ]
            .map((part) => String(part || "").trim())
            .filter(Boolean)
            .join("\n");

        if (raw) return raw;

        return draftIssueIsBlocked
            ? "Domain blocked"
            : draftIssueIsPromotionProgress
                ? "Builder opening shortly"
                : "Scan issue";
    }, [draftIssue, draftIssueIsBlocked, draftIssueIsPromotionProgress]);
    const draftLifecycleStatus = isDraftCard ? String((app as any)?.status || "").trim().toLowerCase() : "";
    const draftRecommendedAction = isDraftCard ? String((app as any)?.recommendedAction || "").trim().toLowerCase() : "";
    const draftArchiveZipRaw = isDraftCard
        ? String((app as any)?.archiveZipPath || (app as any)?.archiveZipUrl || "").trim()
        : "";
    const draftArchiveZipLabel = useMemo(() => {
        if (!draftArchiveZipRaw) return "";
        const normalized = draftArchiveZipRaw.replace(/\\/g, "/");
        const parts = normalized.split("/").filter(Boolean);
        const leaf = parts.length ? parts[parts.length - 1] : normalized;
        if (leaf.length <= 26) return leaf;
        return `${leaf.slice(0, 23)}...`;
    }, [draftArchiveZipRaw]);
    const draftId = String((app as any)?.draftId || "").trim();
    const shouldShowDraftArchivePendingBadge = Boolean(
        showVersionBadge &&
        isDraftCard &&
        !draftArchiveZipRaw &&
        draftLifecycleStatus === "processing" &&
        (draftRecommendedAction === "wait" || !draftRecommendedAction),
    );
    const isDraftRetryLoading = isDraftCard && !draftLoadingTimedOut && (isPendingCreation || draftPromotionScanPending || draftIssueIsPromotionProgress);
    const isDraftFreshLoading = isDraftCard && !draftLoadingTimedOut && (isPendingCreation || draftPromotionScanPending) && !draftIssue;
    const isBrokenDraftCard = isDraftCard && Boolean(draftIssue);
    const rawAppDisplayName = String(app.name || app.id.slice(0, 10)).trim();
    const draftThumbnailUrl = typeof (app as any)?.thumbnailUrl === "string" && String((app as any)?.thumbnailUrl).trim()
        ? String((app as any)?.thumbnailUrl).trim()
        : "";
    const appDisplayName = isDraftCard
        ? (rawAppDisplayName.replace(/^Draft:\s*/i, "").trim() || "Draft")
        : rawAppDisplayName.replace(/^Clone of\s+/i, "").trim() || rawAppDisplayName;
    const [isEditingName, setIsEditingName] = useState(false);
    const [nameDraft, setNameDraft] = useState(appDisplayName);
    const canEditName = false;
    const [appViewLaunchBusy, setAppViewLaunchBusy] = useState(false);
    const [appViewLockActive, setAppViewLockActive] = useState(false);
    const appViewUnlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const appViewClickGuardRef = useRef(false);
    const [draftEditLaunchBusy, setDraftEditLaunchBusy] = useState(false);
    const [draftEditLockActive, setDraftEditLockActive] = useState(false);
    const draftEditUnlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const draftEditClickGuardRef = useRef(false);
    const [draftThumbnailErrored, setDraftThumbnailErrored] = useState(false);
    const appViewIsBusy = appViewLaunchBusy || appViewLockActive;
    const draftEditIsBusy = draftEditLaunchBusy || draftEditLockActive;

    const draftScanStatus = String(draftPromotionScanState?.status || "").trim().toLowerCase();
    const draftArchiveProgressPct = normalizeProgressPercent(
        draftPromotionScanState?.progressPercent ??
        draftPromotionScanState?.crawlProgressProgress ??
        draftPromotionScanState?.progress,
    );
    const draftDevArchiveRingClass = "";
    const blockedDraftDescription = "Domain blocked";
    const draftIssueDetails = draftIssue
        ? (() => {
            const raw = String(
                draftIssue.message ||
                draftIssue.details ||
                (draftIssueIsBlocked ? "Site blocked" : "Scan issue")
            ).trim();
            if (!raw) return draftIssueIsBlocked ? blockedDraftDescription : "Draft needs attention";

            if (draftIssueIsBlocked) return blockedDraftDescription;

            if (draftIssueIsPromotionProgress) {
                return "Opening the builder shortly. Please wait a moment.";
            }

            const looksGenericProgress = /generation started|check back later|processing your url|creating site/i.test(raw);
            if (!looksGenericProgress) return raw;

            return "This draft has an issue.";
        })()
        : "";
    const isArchiveSizeLimitDraft = draftIssue?.code === "ARCHIVE_SIZE_LIMIT_REACHED";
    const appBadgeLabel = useMemo(() => {
        const cleanedName = appDisplayName.replace(/^Clone of\s+/i, "").trim();
        const parts = cleanedName.split(/[^a-zA-Z0-9]+/).filter(Boolean);
        if (parts.length >= 2) {
            return parts.slice(0, 2).map((part) => part.slice(0, 1)).join("").toUpperCase();
        }
        const compact = cleanedName.replace(/[^a-zA-Z0-9]/g, "").slice(0, 3).toUpperCase();
        return compact || "APP";
    }, [appDisplayName]);

    const clearDraftEditUnlockTimer = useCallback(() => {
        if (!draftEditUnlockTimerRef.current) return;
        clearTimeout(draftEditUnlockTimerRef.current);
        draftEditUnlockTimerRef.current = null;
    }, []);

    const activateDraftEditLock = useCallback((durationMs: number) => {
        clearDraftEditUnlockTimer();
        setDraftEditLockActive(true);
        draftEditUnlockTimerRef.current = setTimeout(() => {
            draftEditUnlockTimerRef.current = null;
            setDraftEditLockActive(false);
        }, Math.max(0, durationMs));
    }, [clearDraftEditUnlockTimer]);

    const clearAppViewUnlockTimer = useCallback(() => {
        if (!appViewUnlockTimerRef.current) return;
        clearTimeout(appViewUnlockTimerRef.current);
        appViewUnlockTimerRef.current = null;
    }, []);

    const activateAppViewLock = useCallback((durationMs: number) => {
        clearAppViewUnlockTimer();
        setAppViewLockActive(true);
        appViewUnlockTimerRef.current = setTimeout(() => {
            appViewUnlockTimerRef.current = null;
            setAppViewLockActive(false);
            setAppViewLaunchBusy(false);
        }, Math.max(0, durationMs));
    }, [clearAppViewUnlockTimer]);

    const handleAppView = useCallback(() => {
        if (appViewClickGuardRef.current) return;
        if (disableActions || appViewLaunchBusy || appViewLockActive || isPendingCreation || accessLocked || isBrokenDraftCard) return;

        appViewClickGuardRef.current = true;
        setAppViewLaunchBusy(true);
        activateAppViewLock(DRAFT_EDIT_BUTTON_LOCK_MS);
        try {
            onCustomize(app.id);
        } catch {
            clearAppViewUnlockTimer();
            setAppViewLockActive(false);
            setAppViewLaunchBusy(false);
        } finally {
            appViewClickGuardRef.current = false;
        }
    }, [
        accessLocked,
        activateAppViewLock,
        app.id,
        appViewLaunchBusy,
        appViewLockActive,
        disableActions,
        isBrokenDraftCard,
        isPendingCreation,
        onCustomize,
    ]);

    const handleDraftEdit = useCallback(async () => {
        if (draftEditClickGuardRef.current) return;
        if (disableActions || draftEditLaunchBusy || draftEditLockActive) return;
        if (!onPromoteDraft) return;

        draftEditClickGuardRef.current = true;
        setDraftEditLaunchBusy(true);
        activateDraftEditLock(DRAFT_EDIT_BUTTON_LOCK_MS);
        try {
            if (isArchiveSizeLimitDraft) {
                clearDraftEditUnlockTimer();
                setDraftEditLockActive(false);
                setDraftEditLaunchBusy(false);
                onUpgradeDraft?.();
                return;
            }
            await Promise.resolve(onPromoteDraft({
                draftId,
                id: app.id,
                name: app.name,
                createdAt: app.createdAt,
                sourceUrl: (app as any)?.sourceUrl || null,
                skipPreviewCreditGate: !draftIssue,
            }));
        } catch {
            clearDraftEditUnlockTimer();
            setDraftEditLockActive(false);
            setDraftEditLaunchBusy(false);
        } finally {
            draftEditClickGuardRef.current = false;
        }
    }, [
        activateDraftEditLock,
        app.createdAt,
        app.id,
        clearDraftEditUnlockTimer,
        app.name,
        draftEditLaunchBusy,
        draftEditLockActive,
        disableActions,
        draftId,
        isArchiveSizeLimitDraft,
        onPromoteDraft,
        onUpgradeDraft,
    ]);

    useEffect(() => {
        if (!isEditingName) {
            setNameDraft(appDisplayName);
        }
    }, [appDisplayName, isEditingName]);

    useEffect(() => {
        if (isDraftCard && isEditingName) {
            setIsEditingName(false);
        }
    }, [isDraftCard, isEditingName]);

    const submitAppRename = useCallback(async () => {
        if (!canEditName) return;
        const trimmed = nameDraft.trim();
        if (!trimmed) {
            setNameDraft(appDisplayName);
            setIsEditingName(false);
            return;
        }
        if (trimmed === appDisplayName) {
            setIsEditingName(false);
            return;
        }
        await onRename(app.id, trimmed);
        setIsEditingName(false);
    }, [app.id, appDisplayName, canEditName, nameDraft, onRename]);

    useEffect(() => {
        if (!isDraftCard) {
            setDraftEditLaunchBusy(false);
            setDraftEditLockActive(false);
            draftEditClickGuardRef.current = false;
            clearDraftEditUnlockTimer();
        }
    }, [clearDraftEditUnlockTimer, isDraftCard]);

    useEffect(() => {
        if (isPendingCreation) {
            setDraftEditLaunchBusy(false);
            draftEditClickGuardRef.current = false;
        }
    }, [isPendingCreation]);

    useEffect(() => {
        if (!isDraftCard || !appBuilderNavigated) return;
        clearDraftEditUnlockTimer();
        setDraftEditLockActive(false);
        setDraftEditLaunchBusy(false);
        draftEditClickGuardRef.current = false;
    }, [appBuilderNavigated, clearDraftEditUnlockTimer, isDraftCard]);

    useEffect(() => {
        if (isDraftCard || !appBuilderNavigated) return;
        clearAppViewUnlockTimer();
        setAppViewLockActive(false);
        appViewClickGuardRef.current = false;
        setAppViewLaunchBusy(false);
    }, [appBuilderNavigated, clearAppViewUnlockTimer, isDraftCard]);

    useEffect(() => {
        setDraftThumbnailErrored(false);
    }, [draftThumbnailUrl, draftId]);

    useEffect(() => {
        return () => {
            clearDraftEditUnlockTimer();
            draftEditClickGuardRef.current = false;
            clearAppViewUnlockTimer();
            appViewClickGuardRef.current = false;
        };
    }, [clearAppViewUnlockTimer, clearDraftEditUnlockTimer]);

    if (isDraftRetryLoading) {
        return (
            <div className="group relative mx-auto flex w-full max-w-[240px] items-center justify-center px-2 pt-8 pb-4 sm:pb-5">
                <KlonerLoader icon />
            </div>
        );
    }

    return (
        <div className={`group relative mx-auto w-full max-w-[240px] px-2 pt-2 pb-4 sm:pb-5 ${accessLocked ? "opacity-60 grayscale" : ""}`}>
            <div className="flex flex-col items-center gap-4 text-center">
                <div className="flex w-full items-center justify-center pt-8">
                    {isDraftCard ? (
                        <>
                        <div className="relative">
                            {/* <span className="absolute left-1/2 top-0 z-10 -translate-x-1/2 -translate-y-1/2">
                                <span className="inline-flex items-center rounded-full border border-neutral-200 bg-white px-3 py-1 shadow-sm">
                                    <span className="text-[11px] font-medium uppercase tracking-[0.18em] text-neutral-400">
                                        Draft
                                    </span>
                                </span>
                            </span> */}
                            <div
                className={`group/draft-icon relative grid h-40 w-40 place-items-center overflow-hidden rounded-[2.75rem] border border-neutral-200 bg-neutral-100 text-neutral-500 shadow-[0_10px_20px_rgba(15,23,42,0.06)] transition-all duration-300 ease-out ${draftIssueNeedsWarning ? "cursor-not-allowed opacity-70" : "hover:scale-[1.12] hover:shadow-[0_14px_26px_rgba(15,23,42,0.08)]"} ${draftDevArchiveRingClass}`}
                style={{ fontFamily: "ui-rounded, 'SF Pro Rounded', 'Avenir Next Rounded', 'Trebuchet MS', sans-serif" }}
                title={appDisplayName || "Draft"}
            >
                                {draftThumbnailUrl && !draftThumbnailErrored ? (
                                    <>
                                        <img
                                            src={draftThumbnailUrl}
                                            alt={`${appDisplayName || "Draft"} screenshot`}
                                            className="absolute inset-0 z-0 h-full w-full object-cover"
                                            loading="lazy"
                                            onError={() => setDraftThumbnailErrored(true)}
                                        />
                                        <div className="pointer-events-none absolute inset-0 z-0 bg-gradient-to-b from-white/10 via-transparent to-black/10" />
                                    </>
                                ) : (
                                    <span
                                        className={
                                            draftIssueNeedsWarning
                                                ? "transition-opacity duration-150"
                                                : "transition-opacity duration-150 group-hover/draft-icon:opacity-0 group-focus-visible/draft-icon:opacity-0"
                                        }
                                    >
                                        <LayoutGrid className="h-14 w-14" />
                                    </span>
                                )}
                                {!draftIssue || draftIssueIsAccessGate || isArchiveSizeLimitDraft ? (
                                    <button
                                        type="button"
                                        onClick={() => void handleDraftEdit()}
                                        disabled={isDeleting || disableActions || draftEditIsBusy || (!onPromoteDraft && !onUpgradeDraft)}
                                        className="absolute inset-0 z-20 grid place-items-center rounded-[2.75rem] border border-neutral-200 bg-transparent text-neutral-800 opacity-0 backdrop-blur-[1px] transition-all duration-200 hover:bg-transparent group-hover/draft-icon:opacity-100 group-focus-visible/draft-icon:opacity-100 group-hover/draft-icon:scale-[1.015] group-focus-visible/draft-icon:scale-[1.015]"
                                        aria-label={draftEditIsBusy ? "Opening draft" : "View draft"}
                                        title={draftIssueIsBlocked ? blockedDraftDescription : draftEditIsBusy ? "Opening draft" : "View draft"}
                                    >
                                        <div className="inline-flex items-center gap-2 rounded-full bg-transparent px-3 py-1.5 text-sm font-semibold text-neutral-800 shadow-none transition-all duration-200 group-hover/draft-icon:scale-[1.08] group-focus-visible/draft-icon:scale-[1.08] hover:bg-transparent">
                                            {draftEditIsBusy ? (
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                            ) : (
                                                <BrushIcon className="h-4 w-4 transition-transform duration-200 group-hover/draft-icon:rotate-[-10deg] group-focus-visible/draft-icon:rotate-[-10deg]" />
                                            )}
                                            <span>{draftEditIsBusy ? "Opening…" : "View"}</span>
                                        </div>
                                    </button>
                                ) : null}
                            </div>
                            {draftIssueNeedsWarning ? (
                                <span className="group/issue absolute -right-2 -top-2 z-30">
                                    <span
                                        className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-red-600 bg-red-600 text-white shadow-sm"
                                        title={draftIssueDetails || blockedDraftDescription}
                                    >
                                        <AlertTriangle className="h-5 w-5" />
                                    </span>
                                    {draftIssueDetails ? (
                                        <span className="pointer-events-none absolute left-1/2 top-full z-10 mt-2 w-max max-w-[14rem] -translate-x-1/2 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-left text-[11px] font-semibold leading-tight text-neutral-800 opacity-0 shadow-lg transition-opacity duration-150 group-hover/issue:opacity-100 group-focus-within/issue:opacity-100">
                                            {draftIssueDetails}
                                        </span>
                                    ) : null}
                                </span>
                            ) : null}
                        </div>
                        {isDraftFreshLoading && !draftIssue ? (
                            <div className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[10px] font-semibold text-neutral-500 shadow-sm">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>Creating preview...</span>
                            </div>
                        ) : null}
                        </>
                    ) : isPendingCreation && !isPendingCompleted ? (
                        <KlonerLoader icon />
                    ) : (
                        <>
                        <div className="relative">
                            <button
                                type="button"
                                onClick={() => {
                                    if (disableActions || isBrokenDraftCard || appViewIsBusy) return;
                                    handleAppView();
                                }}
                                disabled={isDeleting || accessLocked || disableActions || isBrokenDraftCard || appViewIsBusy}
                                className="group/icon relative grid h-40 w-40 place-items-center rounded-[2.75rem] bg-[#FF8D21] text-[48px] font-black text-white shadow-[0_10px_20px_rgba(255,141,33,0.10)] transition-all duration-300 ease-out hover:scale-[1.14] disabled:cursor-not-allowed disabled:opacity-60"
                                style={{ fontFamily: "ui-rounded, 'SF Pro Rounded', 'Avenir Next Rounded', 'Trebuchet MS', sans-serif" }}
                                title={accessLocked ? "Subscription access is paused until it is resumed" : appViewIsBusy ? "Opening app" : suppressLivePromotionIssue ? "View app" : appIssue?.message || "View app"}
                                aria-label={appViewIsBusy ? "Opening app" : suppressLivePromotionIssue ? "View app" : appIssue?.message || "View app"}
                            >
                                <span className="transition-opacity duration-150 group-hover/icon:opacity-0 group-focus-visible/icon:opacity-0">
                                    {appBadgeLabel}
                                </span>
                                {!isBrokenDraftCard ? (
                                        <span className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 rounded-[2.75rem] bg-transparent text-[18px] font-semibold tracking-normal opacity-0 transition-opacity duration-150 group-hover/icon:opacity-100 group-focus-visible/icon:opacity-100 text-white">
                                        {appViewIsBusy ? (
                                            <Loader2 className="h-5 w-5 shrink-0 animate-spin text-white" />
                                        ) : (
                                            <BrushIcon className="h-5 w-5 shrink-0 transition-transform duration-200 group-hover/icon:rotate-[-10deg] group-focus-visible/icon:rotate-[-10deg]" />
                                        )}
                                        <span className="text-white">{appViewIsBusy ? "Opening…" : "View"}</span>
                                    </span>
                                ) : null}
                            </button>

                        </div>
                        {isPendingCompleted && pendingRetryable ? (
                            <button
                                type="button"
                                onClick={onRetryPendingCreation}
                                disabled={!onRetryPendingCreation}
                                className="mt-3 inline-flex items-center gap-1 rounded-full border border-amber-200 bg-white px-2.5 py-0.5 text-[10px] font-semibold text-amber-700 shadow-sm transition-colors duration-200 hover:bg-amber-50 hover:text-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/60 disabled:cursor-not-allowed disabled:opacity-60"
                                title="Retry scan"
                                aria-label="Retry scan"
                            >
                                <AlertTriangle className="h-3.5 w-3.5" />
                                Retry
                            </button>
                        ) : null}
                        </>
                    )}
                </div>

                <div className="mt-1 flex w-full items-center justify-center gap-2 px-1">
                    {isEditingName ? (
                        <div className="flex w-full items-center gap-2 rounded-full border border-neutral-200 bg-white px-3 py-2 shadow-sm">
                            <input
                                value={nameDraft}
                                onChange={(e) => setNameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        void submitAppRename();
                                    }
                                    if (e.key === "Escape") {
                                        e.preventDefault();
                                        setNameDraft(appDisplayName);
                                        setIsEditingName(false);
                                    }
                                }}
                                className="min-w-0 flex-1 bg-transparent text-sm font-medium text-neutral-900 outline-none"
                                aria-label="Rename app"
                                maxLength={80}
                                autoFocus
                            />
                            <button
                                type="button"
                                onClick={() => void submitAppRename()}
                                disabled={disableActions || isPendingCreation}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
                                aria-label="Save app name"
                                title="Save"
                            >
                                <CheckCheck className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setNameDraft(appDisplayName);
                                    setIsEditingName(false);
                                }}
                                disabled={disableActions || isPendingCreation}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
                                aria-label="Cancel rename"
                                title="Cancel"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    ) : (
                        <div className="group/rename relative flex w-full items-center justify-center px-0 text-center">
                            <div
                                className="min-w-0 w-full max-w-none px-10 text-[15px] font-medium leading-tight text-neutral-900"
                                style={{
                                    display: "-webkit-box",
                                    WebkitBoxOrient: "vertical",
                                    WebkitLineClamp: 2,
                                    overflow: "hidden",
                                    whiteSpace: "normal",
                                    wordBreak: "break-word",
                                }}
                                title={isDraftCard ? `Draft: ${appDisplayName || "Draft"}` : appDisplayName || "App"}
                            >
                                {appDisplayName || "App"}
                            </div>
                        </div>
                    )}
                </div>

                {isPendingCreation ? (
                    !isPendingCompleted ? (
                        pendingRetryable ? (
                            <div className="inline-flex items-center gap-1.5 rounded-2xl border border-[rgba(255,141,33,0.18)] bg-[rgba(255,141,33,0.08)] px-3.5 py-2 text-[11px] font-semibold text-[#c86f1f]">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                Retry scan
                            </div>
                        ) : pendingStale ? (
                            <div className="inline-flex items-center gap-1.5 rounded-2xl border border-red-200 bg-red-50 px-3.5 py-2 text-[11px] font-semibold text-red-700">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                Stale scan - retry needed
                            </div>
                        ) : null
                    ) : null
                ) : null}

        <div className="mt-2 grid w-full grid-cols-3 gap-0.5 sm:mt-3 sm:gap-1">
                    {isDraftCard ? (
                        <>
                            <div
                                className="relative flex justify-center"
                            >
                                <span className="pointer-events-none absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium text-neutral-800 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                    Archive
                                </span>
                                <button
                                    type="button"
                                    disabled
                                    aria-label="Archive draft"
                                    title="Archive is unavailable for drafts"
                                    className="inline-flex h-8 w-8 cursor-not-allowed items-center justify-center rounded-2xl border border-neutral-200 bg-white text-neutral-400 shadow-sm opacity-60"
                                >
                                    <Archive className="h-3.5 w-3.5" />
                                </button>
                            </div>

                            <div
                                className="relative flex justify-center"
                            >
                                <span className="pointer-events-none absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium text-neutral-800 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                    {draftEditIsBusy ? "Opening…" : "View"}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (draftIssueNeedsWarning && !isArchiveSizeLimitDraft) return;
                                        void handleDraftEdit();
                                    }}
                                    disabled={isDeleting || disableActions || draftEditIsBusy || (!onPromoteDraft && !onUpgradeDraft) || (draftIssueNeedsWarning && !isArchiveSizeLimitDraft)}
                                    aria-label={draftEditIsBusy ? "Opening draft" : "View draft"}
                                    title={
                                        draftIssueNeedsWarning && !isArchiveSizeLimitDraft
                                            ? draftIssueDetails || blockedDraftDescription
                                            : draftEditIsBusy
                                                ? "Opening draft"
                                                : "View draft"
                                    }
                                    className="dashboard-card-action inline-flex h-8 w-8 items-center justify-center rounded-2xl border border-neutral-300 bg-white text-neutral-700 shadow-sm transition-all duration-300 ease-out hover:border-[#FF8D21] hover:bg-[#FF8D21] hover:text-white disabled:cursor-not-allowed disabled:pointer-events-none disabled:opacity-60"
                                >
                                    {draftEditIsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BrushIcon className="h-3.5 w-3.5" />}
                                </button>
                            </div>

                            <div
                                className="relative flex justify-center"
                            >
                                <span className="pointer-events-none absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium text-neutral-800 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                    Delete
                                </span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (isDeleting) return;
                                        if (onDeleteDraft && draftId) {
                                            onDeleteDraft({ draftId, id: app.id });
                                            return;
                                        }
                                        onDelete(app.id);
                                    }}
                                    disabled={isDeleting}
                                    aria-label="Delete draft"
                                    title="Delete draft"
                                    className="dashboard-card-action dashboard-card-action-delete inline-flex h-8 w-8 items-center justify-center rounded-2xl border border-neutral-300 bg-white text-neutral-700 shadow-sm transition-all duration-300 ease-out hover:border-red-500 hover:bg-red-600 hover:text-white disabled:cursor-not-allowed disabled:pointer-events-none disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 disabled:opacity-60"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <div
                                className="relative flex justify-center"
                            >
                                <span className="pointer-events-none absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium text-neutral-800 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                    {appViewIsBusy ? "Opening…" : "View"}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (disableActions || isPendingCreation || accessLocked || isBrokenDraftCard || appViewIsBusy) return;
                                        handleAppView();
                                    }}
                                    disabled={isDeleting || accessLocked || disableActions || isBrokenDraftCard || isPendingCreation || appViewIsBusy}
                                    className="dashboard-card-action inline-flex h-8 w-8 items-center justify-center rounded-2xl border border-neutral-300 bg-white text-neutral-700 shadow-sm transition-all duration-300 ease-out hover:border-[#FF8D21] hover:bg-[#FF8D21] hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                                    title={accessLocked ? "Subscription access is paused until it is resumed" : appViewIsBusy ? "Opening app" : suppressLivePromotionIssue ? "View app" : appIssue?.message || "View app"}
                                    aria-label={appViewIsBusy ? "Opening app" : suppressLivePromotionIssue ? "View app" : appIssue?.message || "View app"}
                                >
                                    {appViewIsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BrushIcon className="h-3.5 w-3.5" />}
                                </button>
                            </div>

                            <div
                                className="relative flex justify-center"
                            >
                                <span className="pointer-events-none absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium text-neutral-800 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                    Archive
                                </span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (disableActions || isPendingCreation) return;
                                        onArchive(app.id);
                                    }}
                                    disabled={isDeleting || isArchiving || disableActions || isPendingCreation}
                                    className="dashboard-card-action inline-flex h-8 w-8 items-center justify-center rounded-2xl border border-neutral-300 bg-white text-neutral-700 shadow-sm transition-all duration-300 ease-out hover:border-[#FF8D21] hover:bg-[#FF8D21] hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                                    title="Move this app into your archive"
                                    aria-label={isArchiving ? "Archiving app" : "Archive app"}
                                >
                                    {isArchiving ? (
                                        <span className="text-[10px] font-semibold">…</span>
                                    ) : (
                                        <Archive className="h-3.5 w-3.5" />
                                    )}
                                </button>
                            </div>

                            <div
                                className="relative flex justify-center"
                            >
                                <span className="pointer-events-none absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium text-neutral-800 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                    Delete
                                </span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (disableActions || isPendingCreation) return;
                                        onDelete(app.id);
                                    }}
                                    disabled={isDeleting || disableActions || isPendingCreation}
                                    aria-label={isDeleting ? "Deleting app" : "Delete app"}
                                    title={isDeleting ? "Deleting app" : "Delete"}
                                    className="dashboard-card-action dashboard-card-action-delete inline-flex h-8 w-8 items-center justify-center rounded-2xl border border-neutral-300 bg-white text-neutral-700 shadow-sm transition-all duration-300 ease-out hover:border-red-500 hover:bg-red-600 hover:text-white disabled:cursor-not-allowed disabled:pointer-events-none disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 disabled:opacity-60"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </>
                    )}
                </div>

            </div>
        </div>
    );
}

const GhostGeneratePreviewCard = memo(function GhostGeneratePreviewCard({
    locked,
    onClick,
    onAppClick,
    generationPending = false,
    onCancelLocked,
    sourceUrl,
    lockedSinceMs,
    sourceUrlCannotGenerate = false,
    sourceUrlIsBlocked = false,
    highlight,
    autoOpenNonce,
    autoOpenSuccessMessage,
    onAutoOpenMessageDismiss,
    isAdmin: _isAdmin,
    onStartFromTemplate,
    onStartFromCommunityBuild,
    user: _user,
}: {
    locked: boolean;
    onClick: () => void;
    onAppClick?: (generationType: "nextjs" | "html") => void | Promise<void>;
    generationPending?: boolean;
    onCancelLocked?: () => void;
    sourceUrl?: string | null;
    lockedSinceMs?: number | null;
    sourceUrlCannotGenerate?: boolean;
    sourceUrlIsBlocked?: boolean;
    highlight?: boolean;
    autoOpenNonce?: number;
    autoOpenSuccessMessage?: string;
    onAutoOpenMessageDismiss?: () => void;
    isAdmin: boolean;
    onStartFromTemplate?: () => void;
    onStartFromCommunityBuild?: () => void;
    user: FirebaseUser | null;
    compact?: boolean;
}) {
    const router = useRouter();
    const [showGenerationModal, setShowGenerationModal] = useState(false);
    const [selectedGenerationType, setSelectedGenerationType] = useState<"nextjs" | "html" | null>("html");
    const [canOverrideLocked, setCanOverrideLocked] = useState(false);
    const lastAutoOpenNonceRef = useRef(0);
    const isDev = process.env.NODE_ENV !== "production";

    const sourceUrlDisplay = useMemo(() => {
        const raw = (sourceUrl || "").trim();
        if (!raw) return "";
        try {
            const u = new URL(raw);
            return `${u.host}${u.pathname}${u.search || ""}`;
        } catch {
            return raw.replace(/^https?:\/\//i, "");
        }
    }, [sourceUrl]);
    const sourceUrlLink = typeof sourceUrl === "string" ? sourceUrl.trim() : "";
    const sourceUrlLinkLabel = useMemo(
        () => formatUrlOriginLabel(sourceUrlDisplay || sourceUrlLink),
        [sourceUrlDisplay, sourceUrlLink],
    );

    const canGenerateHtmlFromUrl = useMemo(() => {
        const raw = (sourceUrl || "").trim();
        return /^https?:\/\//i.test(raw);
    }, [sourceUrl]);

    const closeGenerationModal = useCallback(() => {
        setShowGenerationModal(false);
        onAutoOpenMessageDismiss?.();
    }, [onAutoOpenMessageDismiss]);

    useEffect(() => {
        if (!autoOpenNonce) return;
        if (autoOpenNonce === lastAutoOpenNonceRef.current) return;
        lastAutoOpenNonceRef.current = autoOpenNonce;
        setSelectedGenerationType("html");
        setShowGenerationModal(true);
    }, [autoOpenNonce]);

    // Consider the card disabled if either the parent says so or we've just been clicked.
    const effectiveLocked = locked || generationPending;

    useEffect(() => {
        if (!effectiveLocked || !lockedSinceMs) {
            setCanOverrideLocked(false);
            return;
        }

        const elapsedMs = Date.now() - lockedSinceMs;
        const remainingMs = Math.max(0, RENDER_STALL_TIMEOUT_MS - elapsedMs);
        if (remainingMs === 0) {
            setCanOverrideLocked(true);
            return;
        }

        const timeoutId = window.setTimeout(() => {
            setCanOverrideLocked(true);
        }, remainingMs);

        return () => window.clearTimeout(timeoutId);
    }, [effectiveLocked, lockedSinceMs]);

    const handleClick = () => {
        if (generationPending) return;

        // Even when locked (e.g. snapshots processing), allow opening the modal
        // but disable the options inside so users understand what's happening.
        setSelectedGenerationType("html");
        setShowGenerationModal(true);
    };

    const handleContinueGeneration = () => {
        if (effectiveLocked) return;
        if (!selectedGenerationType) return;
        if (selectedGenerationType === "html" && !canGenerateHtmlFromUrl) return;
        if (sourceUrlCannotGenerate) return;

        closeGenerationModal();
        void onAppClick?.(selectedGenerationType);
    };

    const title = effectiveLocked ? "Processing…" : "Generate";
    const isSettingUp = generationPending && !locked;
    const displayTitle = isSettingUp ? "Setting website up…" : title;
    const displaySubtitle = isSettingUp
        ? "Preparing your website…"
        : effectiveLocked
        ? canOverrideLocked
            ? "This job has been processing for a while. You can cancel it now."
            : "You have a pending job."
        : sourceUrlDisplay
            ? "Create an editable website."
            : "Create an editable website.";

    const iconWrapperSize = "h-14 w-14";

    return (
        <>
            <div
                className={`relative w-full overflow-hidden rounded-xl border bg-white transition-shadow ${highlight
                    ? "border-[rgba(255,141,33,0.45)] ring-1 ring-[rgba(255,141,33,0.30)] shadow-[0_24px_80px_rgba(255,141,33,0.20)] animate-[ghost-generate-pulse_2.8s_ease-in-out_infinite]"
                    : "border-neutral-200 shadow-sm hover:shadow-md"
                    }`}
            >
                <button
                    type="button"
                    onClick={handleClick}
                    disabled={generationPending}
                    aria-disabled={effectiveLocked}
                    className={`group flex aspect-square w-full flex-col items-center justify-center rounded-lg border-2 bg-white px-5 py-6 text-center transition ${effectiveLocked ? "opacity-70 cursor-wait" : "cursor-pointer"} ${highlight ? "border-[rgba(255,141,33,0.45)] bg-[rgba(255,141,33,0.08)] hover:border-[rgba(255,141,33,0.70)]" : "border-neutral-300 hover:border-neutral-400"}`}
                    aria-label="Generate a new website or app"
                >
                    <div
                        className={`grid ${iconWrapperSize} place-items-center rounded-full border border-neutral-200 bg-neutral-50 transition group-hover:scale-105`}
                        aria-hidden
                    >
                        {effectiveLocked ? (
                            <Hammer className="h-7 w-7 text-neutral-600 ghost-hammer-swing" />
                        ) : (
                            <Plus className="h-7 w-7 text-neutral-600" />
                        )}
                    </div>
                    <div className="mt-4 px-2 text-sm font-semibold text-neutral-800">{displayTitle}</div>
                    <div className="mt-1 px-2 text-sm text-neutral-500">{displaySubtitle}</div>
                </button>
                {effectiveLocked && canOverrideLocked && onCancelLocked ? (
                    <div className="absolute inset-x-0 bottom-4 flex justify-center px-4">
                        <button
                            type="button"
                            onClick={onCancelLocked}
                            className="inline-flex items-center justify-center rounded-full border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 shadow-sm hover:border-red-300 hover:bg-red-50"
                        >
                            Cancel stuck job
                        </button>
                    </div>
                ) : null}
            </div>

            {/* Generation Type Selection Modal */}
            <AnimatePresence>
                {showGenerationModal && (
                    <motion.div
                        key="generation-modal"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-[9999] flex items-end justify-center overflow-y-auto bg-black/40 p-4 sm:items-center"
                        style={{
                            paddingTop: "calc(0.75rem + env(safe-area-inset-top))",
                            paddingBottom: "calc(1rem + env(safe-area-inset-bottom))",
                        }}
                        onMouseDown={(e) => {
                            if (e.target === e.currentTarget) closeGenerationModal();
                        }}
                    >
                        <motion.div
                            initial={{ opacity: 0, y: 10, scale: 0.98 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 10, scale: 0.98 }}
                            transition={{ duration: 0.18, ease: "easeOut" }}
                            className="flex w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-neutral-200 bg-white shadow-2xl sm:rounded-2xl"
                            style={{
                                maxHeight:
                                    "calc(100dvh - 2rem - env(safe-area-inset-top) - env(safe-area-inset-bottom))",
                            }}
                        >
                            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4">
                                <div className="space-y-2">
                                    {autoOpenSuccessMessage && !sourceUrlCannotGenerate ? (
                                        <>
                                            <div className="inline-flex items-start gap-2 rounded-2xl border border-emerald-300 bg-gradient-to-br from-emerald-50 to-white px-4 py-3 shadow-sm">
                                                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                                                <span className="text-sm font-semibold leading-6 text-emerald-900">
                                                    {autoOpenSuccessMessage}
                                                </span>
                                            </div>
                                            <div className="pl-1 text-sm font-medium text-neutral-800">
                                                Choose what you want to generate.
                                            </div>
                                            <div className="pl-1 text-xs text-neutral-600">
                                                Your URL is ready. Pick a website type below to continue.
                                            </div>
                                        </>
                                    ) : (
                                        <>
                                            <div className="text-sm font-semibold text-neutral-900">
                                                Choose Generation Type
                                            </div>
                                            <div className="text-xs text-neutral-600">
                                                Select what you&apos;d like to create.
                                            </div>
                                        </>
                                    )}

                                    {sourceUrlCannotGenerate ? (
                                        sourceUrlIsBlocked ? (
                                            <div className="relative overflow-hidden rounded-3xl border border-red-300/80 bg-red-50/95 text-xs text-red-950 shadow-[0_14px_34px_rgba(185,28,28,0.10)] sm:px-3 sm:py-2 sm:mt-2">
                                                <div className="flex items-start gap-2 sm:gap-3">
                                                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                                                    <span className="min-w-0 flex-1 whitespace-normal break-words font-semibold leading-5 text-red-950">
                                                        Domain blocked. Please use a different URL.
                                                    </span>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="relative overflow-hidden rounded-3xl border border-amber-300/80 bg-amber-50/95 text-xs text-amber-950 shadow-[0_14px_34px_rgba(180,108,17,0.10)] sm:px-3 sm:py-2 sm:mt-2">
                                                <div className="flex items-start gap-2 sm:gap-3">
                                                    <MessageCircleWarning className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                                                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 whitespace-normal break-words font-semibold leading-5 text-amber-950">
                                                        <span>Scan issue detected on</span>{" "}
                                                        <a
                                                            href={sourceUrlLink || undefined}
                                                            target="_blank"
                                                            rel="noopener noreferrer nofollow"
                                                            className="inline-flex max-w-full items-center gap-1 font-semibold text-amber-900 underline decoration-amber-400 decoration-1 underline-offset-2 transition hover:text-amber-950"
                                                            title={sourceUrlDisplay || sourceUrlLink || undefined}
                                                        >
                                                            <span className="max-w-full truncate">{sourceUrlLinkLabel}</span>
                                                            <ExternalLink className="h-3 w-3 shrink-0" />
                                                        </a>
                                                    </div>
                                                </div>
                                            </div>
                                        )
                                    ) : null}
                                </div>
                                <button
                                    type="button"
                                    onClick={closeGenerationModal}
                                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-200 bg-white hover:bg-neutral-100"
                                    title="Close"
                                >
                                    <svg
                                        xmlns="http://www.w3.org/2000/svg"
                                        viewBox="0 0 20 20"
                                        fill="currentColor"
                                        className="h-4 w-4 text-neutral-700"
                                    >
                                        <path
                                            fillRule="evenodd"
                                            d="M4.47 4.47a.75.75 0 011.06 0L10 8.94l4.47-4.47a.75.75 0 111.06 1.06L11.06 10l4.47 4.47a.75.75 0 11-1.06 1.06L10 11.06l-4.47 4.47a.75.75 0 11-1.06-1.06L8.94 10 4.47 5.53a.75.75 0 010-1.06z"
                                            clipRule="evenodd"
                                        />
                                    </svg>
                                </button>
                            </div>

                            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 py-4">
                                {effectiveLocked ? (
                                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                        You have a job still in process. Generation options are temporarily disabled.
                                    </div>
                                ) : null}

                                <div className="space-y-3">
                                    
                                        <div className="relative">
                                            <button
                                                type="button"
                                                onClick={() => setSelectedGenerationType("html")}
                                                disabled={effectiveLocked || !canGenerateHtmlFromUrl}
                                                className={`relative w-full overflow-hidden rounded-xl border p-4 text-left shadow-sm transition disabled:opacity-60 disabled:cursor-not-allowed ${selectedGenerationType === "html"
                                                    ? "border-[rgba(255,141,33,0.65)] bg-[linear-gradient(180deg,rgba(255,141,33,0.06),rgba(255,255,255,0))]"
                                                    : "border-neutral-200 bg-white hover:bg-neutral-50 hover:border-neutral-300"
                                                    }`}
                                            >
                                                <div className="flex items-start gap-3">
                                                    <div
                                                        className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-lg bg-neutral-900"
                                                        aria-hidden
                                                    >
                                                        <Image
                                                            src="/images/html.png"
                                                            alt=""
                                                            width={24}
                                                            height={24}
                                                            className="h-6 w-6 object-contain"
                                                            priority={false}
                                                        />
                                                    </div>
                                                    <div className="min-w-0 flex-1 space-y-1">
                                                        <div className="flex min-w-0 flex-wrap items-start gap-2 sm:items-center">
                                                            <div className="min-w-0 text-sm font-semibold text-neutral-900 break-words">
                                                                Website
                                                            </div>
                                                            <span className="inline-flex max-w-full items-center rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-800 whitespace-nowrap">
                                                                15 scan credits
                                                            </span>
                                                        </div>

                                                        <div className="text-xs text-neutral-600">
                                                            Best for fast-performance clones, landing pages, and simple sites.
                                                        </div>
                                                        <div className="mt-1 text-[11px] leading-4 text-neutral-500">
                                                            Ideal for brochure sites, one-pagers, and straightforward pages when you want a lightweight HTML build.
                                                        </div>

                                                    </div>
                                                </div>
                                                <div className="mt-2 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-2">
                                                    <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px]">
                                                        <span className="shrink-0 font-medium text-neutral-500">
                                                            Cloning:
                                                        </span>
                                                        <span
                                                            className="min-w-0 max-w-full flex-1 break-all font-mono font-medium sm:truncate sm:whitespace-nowrap"
                                                            style={{ color: ACCENT }}
                                                            title={sourceUrlDisplay || "(none selected)"}
                                                        >
                                                            {sourceUrlDisplay ? truncateMiddle(sourceUrlDisplay, 56) : "(none selected)"}
                                                        </span>
                                                    </div>
                                                </div>
                                            </button>
                                        </div>
                                    

                                    {isDev ? (
                                        <div className="relative">
                                            <button
                                                type="button"
                                                onClick={() => setSelectedGenerationType("nextjs")}
                                                disabled={effectiveLocked}
                                                className={`relative w-full overflow-hidden rounded-xl border p-4 text-left shadow-sm transition disabled:opacity-60 disabled:cursor-not-allowed ${selectedGenerationType === "nextjs"
                                                    ? "border-[rgba(255,141,33,0.65)] bg-[linear-gradient(180deg,rgba(255,141,33,0.06),rgba(255,255,255,0))]"
                                                    : "border-neutral-200 bg-white hover:bg-neutral-50 hover:border-neutral-300"
                                                    }`}
                                            >
                                                <div className="flex items-start gap-3">
                                                    <div
                                                        className="flex h-10 w-10 items-center justify-center rounded-lg bg-neutral-900"
                                                        aria-hidden
                                                    >
                                                        <Image
                                                            src="/images/nextjs.webp"
                                                            alt=""
                                                            width={24}
                                                            height={24}
                                                            className="object-contain opacity-95"
                                                            priority={false}
                                                        />
                                                    </div>
                                                    <div className="min-w-0 flex-1 space-y-1">
                                                        <div className="flex min-w-0 flex-wrap items-start gap-2 sm:items-center">
                                                            <div className="min-w-0 text-sm font-semibold text-neutral-900 break-words">
                                                                Website
                                                            </div>
                                                            <span className="inline-flex max-w-full items-center rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-medium text-neutral-800 whitespace-nowrap">
                                                                15 scan credits
                                                            </span>
                                                        </div>

                                                        <div className="text-xs text-neutral-600">
                                                            Recommended for complex multi‑page websites.
                                                        </div>
                                                        <div className="mt-1 text-[11px] leading-4 text-neutral-500">
                                                            Best for: user accounts, AI features, dashboards, web games, stores, or product-heavy content.
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="mt-2 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-2">
                                                    <div className="flex min-w-0 flex-wrap items-center gap-1 text-[11px]">
                                                        <span className="shrink-0 font-medium text-neutral-500">
                                                            Cloning:
                                                        </span>
                                                        <span
                                                            className="min-w-0 max-w-full flex-1 break-all font-mono font-medium sm:truncate sm:whitespace-nowrap"
                                                            style={{ color: ACCENT }}
                                                            title={sourceUrlDisplay || "(none selected)"}
                                                        >
                                                            {sourceUrlDisplay ? truncateMiddle(sourceUrlDisplay, 56) : "(none selected)"}
                                                        </span>
                                                    </div>
                                                </div>
                                            </button>
                                        </div>
                                    ) : null}
                                </div>

                                {/* Template generation is intentionally disabled right now. */}

                                {/* 3) Mobile apps (coming soon) */}
                                {/* <div className="relative">
                                    <button
                                        type="button"
                                        disabled
                                        aria-disabled="true"
                                        className="relative w-full rounded-xl border border-neutral-200 bg-white p-4 text-left opacity-75 cursor-not-allowed"
                                    >
                                        <span className="pointer-events-none absolute right-2 top-2 z-10 inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 shadow-sm sm:-right-2 sm:-top-2">
                                            Coming Soon
                                        </span>
                                        <div className="flex items-start gap-3">
                                            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-500/10" aria-hidden>
                                                <svg
                                                    xmlns="http://www.w3.org/2000/svg"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="1.8"
                                                    className="h-5 w-5 text-sky-700"
                                                >
                                                    <rect x="7" y="2" width="10" height="20" rx="2" />
                                                    <path d="M11 18h2" />
                                                </svg>
                                            </div>
                                            <div className="flex-1 space-y-1">
                                                <div className="flex items-center gap-2">
                                                    <div className="text-sm font-semibold text-neutral-900">
                                                        Mobile App
                                                    </div>
                                                </div>
                                                <div className="text-xs text-neutral-600">
                                                    Generate native-style app experiences for iOS and Android.
                                                </div>
                                                <div className="mt-1 text-[11px] leading-4 text-neutral-500">
                                                    Best for: product MVPs, mobile-first workflows, push-ready experiences, and app-store-ready UX.
                                                </div>
                                            </div>
                                        </div>
                                    </button>
                                </div> */}
                            </div>

                            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-neutral-200 px-5 py-4">
                                <button
                                    type="button"
                                    onClick={closeGenerationModal}
                                    className="rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleContinueGeneration}
                                    disabled={effectiveLocked || !selectedGenerationType || (selectedGenerationType === "html" && !canGenerateHtmlFromUrl) || sourceUrlCannotGenerate}
                                    className="rounded-xl px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60 disabled:cursor-not-allowed"
                                    style={{ backgroundColor: ACCENT }}
                                >
                                    Create
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </>
    );
});
// RenderCard (full) – only change is the X button styling/placement
// ---------------------------------------------------------------------


/* ───────── main page ───────── */

export default function PreviewPage(): JSX.Element {
    const router = useRouter();
    const search = useSearchParams();
    const { toasts, push } = useToasts();
    const { showConfirm, showAlert } = useModal();

    const deepLinkRenderId = useMemo(() => {
        const raw = search.get("render") || "";
        const s = String(raw).trim();
        return s || "";
    }, [search]);

    const [user, setUser] = useState<FirebaseUser | null>(null);
    const [userTier, setUserTier] = useState<UserTier>("unknown");
    const [stripeStatus, setStripeStatus] = useState<string | null>(null);
    const [stripeCancelAtPeriodEnd, setStripeCancelAtPeriodEnd] = useState<boolean>(false);
    const [billingState, setBillingState] = useState<"free" | "active" | "trialing" | "trial_cancelled">("free");
    const [hasSubscriptionHistory, setHasSubscriptionHistory] = useState<boolean>(false);
    // Option A eligibility from the server (billing tier response). Null
    // until known, so the pre-paywall never flashes before the answer lands.
    const [freeFirstScanEligible, setFreeFirstScanEligible] = useState<boolean | null>(null);
    const [billingResolved, setBillingResolved] = useState<boolean>(false);
    // Deploy entitlement is the server canDownloadProject boolean (active
    // paid plan or unexpired paid override), never billingState: a comped
    // Pro can carry billingState free/trialing and still deploy/download.
    const [canDeploy, setCanDeploy] = useState<boolean>(false);
    const [dashboardCompactLayout, setDashboardCompactLayout] = useState<boolean>(false);
    const [showArchivedApps, setShowArchivedApps] = useState<boolean>(false);
    const workspaceAutonomyV3IsDefault =
        (process.env.NEXT_PUBLIC_WORKSPACE_AUTONOMY_V3_ENABLED_FOR_ALL !== "false" && Boolean(user?.uid)) ||
        user?.uid === WORKSPACE_AUTONOMY_V3_TEST_UID ||
        user?.email?.toLowerCase() === WORKSPACE_AUTONOMY_V3_TEST_EMAIL;


    const [showCreditsPaywall, setShowCreditsPaywall] = useState<
        null | "screenshot" | "preview" | "archive_size" | "deploy" | "early_generation" | "trial_snapshot" | "trial_ai"
    >(null);
    // Admin paywall previews reuse the real paywall copy; flag them so the
    // modal says preview, checkout is disabled, and no funnel event fires.
    const [adminPaywallPreview, setAdminPaywallPreview] = useState(false);
    const signupPaywallShownRef = useRef(false);
    const earlyPaywallSlackShownRef = useRef(false);
    const [showProPaywall, setShowProPaywall] = useState(false);
    const [firstGenerationTrialPromptShown, setFirstGenerationTrialPromptShown] = useState(false);
    const [renderTrialSessionEligible, setRenderTrialSessionEligible] = useState(false);
    const [appBuilderTrialSessionEligible, setAppBuilderTrialSessionEligible] = useState(false);
    const [exitOfferClaimed, setExitOfferClaimed] = useState(false);
    const [, setShowWebsitePrePaywall] = useState(false);
    const [showDeploySuccessConfetti, setShowDeploySuccessConfetti] = useState(false);
    const [showTopupSuccessConfetti, setShowTopupSuccessConfetti] = useState(false);
    const [showBillingSuccessConfetti, setShowBillingSuccessConfetti] = useState(false);
    const [resumeSubscriptionBusy, setResumeSubscriptionBusy] = useState(false);
    const [showRecoveryCheckoutLoader, setShowRecoveryCheckoutLoader] = useState(false);
    const [showDevQuickMenu, setShowDevQuickMenu] = useState(false);
    const [devEarlyGenerationPaywallEnabled, setDevEarlyGenerationPaywallEnabled] = useState(false);
    const [devEarlyGenerationPaywallLoaded, setDevEarlyGenerationPaywallLoaded] = useState(false);
    const [devSubscriptionAccessPreviewEnabled, setDevSubscriptionAccessPreviewEnabled] = useState(false);
    const [previewDebugScenario, setPreviewDebugScenario] = useState<{ mode: 'terminal-error' | 'terminal-error-auto-fix'; nonce: number } | null>(null);
    const isDev = process.env.NODE_ENV !== "production";

    useEffect(() => {
        try {
            setDevEarlyGenerationPaywallEnabled(
                window.localStorage.getItem("kloner.dev.forceEarlyGenerationPaywall") === "true",
            );
        } catch {
            setDevEarlyGenerationPaywallEnabled(false);
        } finally {
            setDevEarlyGenerationPaywallLoaded(true);
        }
    }, []);

    // Funnel: one paywall_viewed per paywall opening, trigger named.
    // Only mark fired when tracking ran; a paywall open before Accept
    // fires on consent-accepted. early_generation is the server
    // first_scan_gate paywall, already recorded server-side with country.
    const paywallViewedRef = useRef<string | null>(null);
    useEffect(() => {
        const fire = () => {
            if (!showCreditsPaywall) {
                paywallViewedRef.current = null;
                return;
            }
            if (adminPaywallPreview) return;
            if (paywallViewedRef.current === showCreditsPaywall) return;
            if (showCreditsPaywall === "early_generation") {
                paywallViewedRef.current = showCreditsPaywall;
                return;
            }
            if (trackMixpanel("paywall_viewed", {
                surface: "dashboard",
                trigger: showCreditsPaywall,
                tier: userTier,
                plan: userTier,
                billing_state: billingState,
            })) {
                paywallViewedRef.current = showCreditsPaywall;
            }
        };
        fire();
        window.addEventListener(CONSENT_ACCEPTED_EVENT, fire);
        return () => window.removeEventListener(CONSENT_ACCEPTED_EVENT, fire);
    }, [showCreditsPaywall, userTier, billingState, adminPaywallPreview]);

    // Funnel: dashboard Pro paywall had no paywall_viewed at all.
    const proPaywallViewedRef = useRef(false);
    useEffect(() => {
        const fire = () => {
            if (!showProPaywall) {
                proPaywallViewedRef.current = false;
                return;
            }
            if (proPaywallViewedRef.current) return;
            if (trackMixpanel("paywall_viewed", {
                surface: "dashboard",
                trigger: "pro_upgrade",
                tier: userTier,
                plan: userTier,
                billing_state: billingState,
            })) {
                proPaywallViewedRef.current = true;
            }
        };
        fire();
        window.addEventListener(CONSENT_ACCEPTED_EVENT, fire);
        return () => window.removeEventListener(CONSENT_ACCEPTED_EVENT, fire);
    }, [showProPaywall, userTier, billingState]);

    useEffect(() => {
        if (showCreditsPaywall !== "early_generation") {
            earlyPaywallSlackShownRef.current = false;
            return;
        }
        if (!user?.uid || userTier === "unknown" || earlyPaywallSlackShownRef.current) return;

        earlyPaywallSlackShownRef.current = true;
        void sendKlonerSlackEvent("early_paywall_shown", {
            email: user.email,
            context: "dashboard_scan",
            billingState,
        })
            .catch((error) => console.warn("Failed to send early paywall Slack alert", error));
    }, [showCreditsPaywall, user?.email, user?.uid, userTier, billingState]);
    const recoveryPendingStorageKey = useMemo(
        () => (user?.uid ? `kloner.billing.recovery.pending:${user.uid}` : ""),
        [user?.uid],
    );
    const recoverySentStorageKey = useMemo(
        () => (user?.uid ? `kloner.dashboard.recovery.offer.sent:${user.uid}` : ""),
        [user?.uid],
    );
    const recoveryOfferSeenStorageKey = useMemo(
        () => (user?.uid ? `kloner.dashboard.recovery.offer.seen:${user.uid}` : ""),
        [user?.uid],
    );

    const [archivingRender, setArchivingRender] = useState<Record<string, boolean>>({});
    const [archivingApp, setArchivingApp] = useState<Record<string, boolean>>({});

    async function handleArchiveRender(id: string) {
        setArchivingRender((prev) => ({ ...prev, [id]: true }));
        try {
            await archiveRender(id);
            // hide from active list once archived
            setRenders((prev) => prev.filter((r) => r.id !== id));
        } finally {
            setArchivingRender((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
            });
        }
    }

    // you probably won’t use this on the main dashboard
    function handleUnarchiveRender(_id: string) {
        // no-op here; real unarchive happens on /dashboard/archived
    }

    async function handleDeleteApp(appId: string) {
        if (!user) return;
        const shouldCloseAppBuilder = appBuilderOpen && currentAppId === appId;

        const ok = await showConfirm(
            "Delete this app? This action cannot be undone.",
            "Delete App",
            { confirmText: "Delete app" }
        );
        if (!ok) return;

        setDeletingApp((prev) => ({ ...prev, [appId]: true }));
        try {
            const csrf = await ensureSessionAndCsrf().catch(() => null);
            const res = await fetch("/api/app-builder/delete", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(csrf ? { "x-csrf": csrf } : {}),
                },
                body: JSON.stringify({ appId }),
            });
            if (!res.ok) throw new Error("Failed to delete app");

            // Remove from local state
            setApps((prev) => prev.filter((a) => a.id !== appId));
            if (shouldCloseAppBuilder) {
                setAppBuilderOpen(false);
                setCurrentAppId(null);
                setAppBuilderInitialViewMode("ai");
            }
            push("App deleted successfully", "ok");
        } catch (error) {
            console.error("Failed to delete app:", error);
            push("Failed to delete app. Please try again.", "err");
        } finally {
            const clearDeleting = () => {
                setDeletingApp((prev) => {
                    const next = { ...prev };
                    delete next[appId];
                    return next;
                });
            };

            if (shouldCloseAppBuilder) {
                window.setTimeout(clearDeleting, 600);
            } else {
                clearDeleting();
            }
        }
    }

    async function handleDeleteDraft(draft: { draftId: string; id: string }) {
        if (!user) return;

        const draftKey = String(draft.draftId || draft.id || "").trim();
        if (!draftKey) return;

        const ok = await showConfirm(
            "Delete this draft? This action cannot be undone.",
            "Delete Draft",
            { confirmText: "Delete draft" }
        );
        if (!ok) return;

        setDeletingDraftApp((prev) => ({ ...prev, [draftKey]: true }));
        try {
            const csrf = await ensureSessionAndCsrf().catch(() => null);
            const res = await fetch("/api/private/kloner-draft", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(csrf ? { "x-csrf": csrf } : {}),
                },
                body: JSON.stringify({
                    action: "delete",
                    draftId: draftKey,
                }),
                credentials: "include",
            });
            if (!res.ok) throw new Error("Failed to delete draft");

            setDraftApps((prev) => prev.filter((item) => item.draftId !== draftKey && item.id !== draft.id));
            setPendingCreatedApp((prev) => (prev && (prev.id === draft.id || prev.id === draftKey) ? null : prev));
            push("Draft deleted successfully", "ok");
        } catch (error) {
            console.error("Failed to delete draft:", error);
            push("Failed to delete draft. Please try again.", "err");
        } finally {
            setDeletingDraftApp((prev) => {
                const next = { ...prev };
                delete next[draftKey];
                return next;
            });
        }
    }

    async function handleArchiveApp(appId: string) {
        if (!user) return;

        const ok = await showConfirm(
            "Move this app into your archive? It will be hidden from your main dashboard.",
            "Archive App"
        );
        if (!ok) return;

        setArchivingApp((prev) => ({ ...prev, [appId]: true }));
        try {
            await archiveApp(appId);
            // hide from active list once archived
            setApps((prev) => prev.filter((a) => a.id !== appId));
            push("App archived", "ok");
        } catch (e) {
            console.error("Failed to archive app:", e);
            push("Failed to archive app. Please try again.", "err");
        } finally {
            setArchivingApp((prev) => {
                const next = { ...prev };
                delete next[appId];
                return next;
            });
        }
    }

    const [deployWizardOpen, setDeployWizardOpen] = useState(false);
    const [deployWizardStep, setDeployWizardStep] = useState<1 | 2 | 3 | 5>(1);
    const [deployWizardProjectName, setDeployWizardProjectName] = useState("");
    const [deployWizardBusy, setDeployWizardBusy] = useState(false);
    const [deployWizardError, setDeployWizardError] = useState<string | null>(null);
    const [deployWizardRenderId, setDeployWizardRenderId] = useState<string | null>(null);

    const [urls, setUrls] = useState<Array<{ id: string } & UrlDoc>>([]);
    const [urlsLoading, setUrlsLoading] = useState<boolean>(true);

    const [err, setErr] = useState<string>("");
    const [info, setInfo] = useState<string>("");
    const [success, setSuccess] = useState<string>("");
    const [captureIssueNotice, setCaptureIssueNotice] = useState<string>("");
    const [hideCaptureQueueStatus, setHideCaptureQueueStatus] = useState<boolean>(false);
    const [dismissedUrlIssueCanonical, setDismissedUrlIssueCanonical] = useState<string>("");
    const [retryBackoffByUrl, setRetryBackoffByUrl] = useState<UrlRetryBackoffMap>(() => readUrlRetryBackoffMap());
    const [retryCooldownTick, setRetryCooldownTick] = useState<number>(Date.now());

    const [loading, setLoading] = useState<boolean>(true);

    const projectNameSaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [docSnap, setDocSnap] =
        useState<QueryDocumentSnapshot<DocumentData> | null>(null);
    const [docData, setDocData] = useState<UrlDoc | null>(null);
    const [archiveDownloadUrl, setArchiveDownloadUrl] = useState<string>("");

    const [shots, setShots] = useState<Shot[]>([]);
    const [rescanning, setRescanning] = useState<boolean>(false);

    const [pendingByKey, setPendingByKey] = useState<
        Record<string, boolean>
    >({});
    const [deletingByKey, setDeletingByKey] = useState<
        Record<string, boolean>
    >({});
    const [deletingRender, setDeletingRender] = useState<
        Record<string, boolean>
    >({});

    const [editorOpen, setEditorOpen] = useState(false);
    const [editorMode, setEditorMode] = useState<"website" | "app">("website");
    const [editorHtml, setEditorHtml] = useState<string>("");
    const [editorRefImg, setEditorRefImg] = useState<string>("");
    const [isAdmin, setIsAdmin] = useState<boolean>(false);
    const hasActualSubscriptionCancellation = isDashboardProjectAccessLocked({
        billingState,
        stripeStatus,
        cancelAtPeriodEnd: stripeCancelAtPeriodEnd,
    });
    const isSimulatedSubscriptionAccessPreview =
        isAdmin && devSubscriptionAccessPreviewEnabled && !hasActualSubscriptionCancellation;
    const isSubscriptionAccessRevoked = isDashboardProjectAccessLocked({
        billingState,
        stripeStatus,
        cancelAtPeriodEnd: stripeCancelAtPeriodEnd,
        previewMode: isAdmin && devSubscriptionAccessPreviewEnabled,
    });
    const [activeRenderId, setActiveRenderId] = useState<string | undefined>(undefined);

    const [appBuilderOpen, setAppBuilderOpen] = useState(false);
    const [currentAppId, setCurrentAppId] = useState<string | null>(null);
    const [appBuilderInitialViewMode, setAppBuilderInitialViewMode] = useState<"ai" | "custom">("ai");
    const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;
        return window.matchMedia("(max-width: 767px)").matches;
    });
    useEffect(() => {
        if (typeof window === "undefined") return;

        const mq = window.matchMedia("(max-width: 767px)");
        const update = () => setIsMobileViewport(Boolean(mq.matches));
        update();

        if (typeof mq.addEventListener === "function") {
            mq.addEventListener("change", update);
            return () => mq.removeEventListener("change", update);
        }

        mq.addListener(update);
        return () => mq.removeListener(update);
    }, []);
    const [pendingAppBuilderAppId, setPendingAppBuilderAppId] = useState<string | null>(null);
    const [nextJsGenerationPendingUrl, setNextJsGenerationPendingUrl] = useState<string | null>(null);
    const [htmlGenerationPendingUrl, setHtmlGenerationPendingUrl] = useState<string | null>(null);
    const [blockedUrlGenerationAppId, setBlockedUrlGenerationAppId] = useState<string | null>(null);
    const [pendingCreatedApp, setPendingCreatedApp] = useState<{
        id: string;
        name: string;
        createdAt: number;
        sourceUrl?: string | null;
        retryable?: boolean;
        completed?: boolean;
        archiveZipPath?: string | null;
        archiveZipUrl?: string | null;
        archiveZipBytes?: number | null;
    } | null>(null);
    const [urlProcessingFailure, setUrlProcessingFailure] = useState<{
        message: string;
        url: string | null;
        at: number;
    } | null>(null);
    const suppressUrlProcessingFailureRef = useRef(false);
    const [urlProcessingHandoff, setUrlProcessingHandoff] = useState<DashboardUrlProcessingSession | null>(null);
    const [urlProcessingPopupSuppressed, setUrlProcessingPopupSuppressed] = useState(false);
    const [urlProcessingContinueFallbackVisible, setUrlProcessingContinueFallbackVisible] = useState(false);
    const [websiteSubmissionPendingUrl, setWebsiteSubmissionPendingUrl] = useState<string | null>(null);
    const [draftAppsLoading, setDraftAppsLoading] = useState(true);
    const [appsInitialLoadComplete, setAppsInitialLoadComplete] = useState(false);
    const [rendersInitialLoadComplete, setRendersInitialLoadComplete] = useState(false);
    const [draftAppsInitialLoadComplete, setDraftAppsInitialLoadComplete] = useState(false);
    const [pendingDraftApps, setPendingDraftApps] = useState<Record<string, boolean>>({});
    const [suppressedPromotedDrafts, setSuppressedPromotedDrafts] = useState<Record<string, boolean>>({});
    const [draftPromotionScanByDraftId, setDraftPromotionScanByDraftId] = useState<Record<string, DraftPromotionScanState>>({});
    const [draftApps, setDraftApps] = useState<Array<{
        draftId: string;
        id: string;
        name: string;
        createdAt: any;
        updatedAt: any;
        sourceUrl?: string | null;
        retryable?: boolean;
        completed?: boolean;
        warningCode?: string | null;
        warningMessage?: string | null;
        warningAction?: string | null;
        errorCode?: string | null;
        errorMessage?: string | null;
        errorReason?: string | null;
        userMessage?: string | null;
        details?: unknown;
        warnings?: unknown[];
        blocked?: boolean;
    }>>([]);
    const pendingCreatedAppLaunchRequestedRef = useRef<string | null>(null);
    const draftPromotionInFlightRef = useRef<Record<string, true>>({});
    const promoteDraftToAppRef = useRef<((draft: {
        draftId: string;
        id: string;
        name: string;
        createdAt: any;
        sourceUrl?: string | null;
        skipPreviewCreditGate?: boolean;
    }) => Promise<void>) | null>(null);
    const draftPromotionScanInFlightRef = useRef<Record<string, true>>({});
    const draftsSnapshotDisabledRef = useRef(false);
    const pendingDraftMissingSinceRef = useRef<Record<string, number>>({});
    const pendingDraftAppsRef = useRef<Record<string, boolean>>({});
    const suppressedPromotedDraftsRef = useRef<Record<string, boolean>>({});
    const serverDraftKeysRef = useRef<Set<string>>(new Set());
    const draftsApiLoadInFlightRef = useRef(false);
    const pendingUrlGenerationAppIdRef = useRef<string | null>(null);
    const urlGenerationInFlightRef = useRef<string | null>(null);
    const buildFromCollectionRef = useRef<((storageKeys: string[]) => Promise<void>) | null>(null);
    const previousEditorOpenRef = useRef(false);
    const previousAppBuilderOpenRef = useRef(false);
    const urlProcessingAutoContinueTimerRef = useRef<number | null>(null);
    const urlProcessingAutoContinueSessionRef = useRef<string | null>(null);
    const urlEditorNavigationAbortRef = useRef<AbortController | null>(null);

    const clearUrlProcessingNavigationTimers = useCallback(() => {
        if (urlProcessingAutoContinueTimerRef.current !== null) {
            window.clearTimeout(urlProcessingAutoContinueTimerRef.current);
            urlProcessingAutoContinueTimerRef.current = null;
        }
    }, []);

    const [agentWelcomeContextByAppId, setAgentWelcomeContextByAppId] = useState<
        Record<
            string,
            {
                source?: "url" | "quickstart" | "template" | "sample" | "unknown";
                url?: string | null;
                templateName?: string | null;
            }
        >
    >({});

    const requestAppBuilderCookieConsent = useCallback(async (): Promise<boolean> => {
        return true;
    }, []);

    const buildAppBuilderUrl = useCallback((
        appId: string,
        initialViewMode: "ai" | "custom" = "ai",
    ) => {
        const nextId = typeof appId === "string" ? appId.trim() : "";
        if (!nextId) return null;

        const nextViewMode = workspaceAutonomyV3IsDefault || isMobileViewport ? "ai" : initialViewMode;
        const qs = new URLSearchParams();
        qs.set("view", nextViewMode);
        return `/app-builder/${encodeURIComponent(nextId)}?${qs.toString()}`;
    }, [isMobileViewport, workspaceAutonomyV3IsDefault]);

    const openAppBuilderWithCookieGate = useCallback(async (
        appId: string | null,
        initialViewMode: "ai" | "custom" = "ai",
        opts?: { bypassBlockedUrlGenerationGuard?: boolean; forceReload?: boolean; signal?: AbortSignal },
    ): Promise<EditorNavigationResult> => {
        const nextId = typeof appId === "string" ? appId.trim() : "";
        if (!nextId) return { ok: false, code: "EDITOR_NAVIGATION_FAILED", message: "No completed app was selected." };
        if (!opts?.bypassBlockedUrlGenerationGuard && blockedUrlGenerationAppId && nextId === blockedUrlGenerationAppId) {
            setAppBuilderOpen(false);
            setPendingAppBuilderAppId(null);
            setCurrentAppId(null);
            setAppBuilderInitialViewMode("ai");
            return { ok: false, code: "EDITOR_ACCESS_REVOKED", message: "This app is not available to open." };
        }
        if (isSubscriptionAccessRevoked) {
            void showAlert(
                "Your subscription was cancelled, so existing projects are locked in the dashboard.",
                "Access locked",
            );
            return { ok: false, code: "EDITOR_ACCESS_REVOKED", message: "Your subscription was cancelled, so existing projects are locked in the dashboard." };
        }
        const nextUrl = buildAppBuilderUrl(nextId, initialViewMode);
        if (!nextUrl) return { ok: false, code: "EDITOR_NAVIGATION_FAILED", message: "The editor destination could not be created." };

        if (opts?.forceReload) {
            return requestEditorNavigation({
                accessRevoked: isSubscriptionAccessRevoked,
                signal: opts.signal,
                refreshSession: () => bootstrapServerSession({ forceRefresh: true, timeoutMs: 12_000 }),
                navigate: () => window.location.assign(nextUrl),
            });
        }

        router.push(nextUrl, { scroll: false });
        return { ok: true };
    }, [blockedUrlGenerationAppId, buildAppBuilderUrl, isSubscriptionAccessRevoked, router, showAlert]);

    const openAppBuilderPreviewFirstWithCookieGate = useCallback((appId: string | null, opts?: { forceReload?: boolean }) => {
        void openAppBuilderWithCookieGate(appId, workspaceAutonomyV3IsDefault || isMobileViewport ? "ai" : "custom", opts?.forceReload ? { forceReload: true } : undefined);
    }, [isMobileViewport, openAppBuilderWithCookieGate, workspaceAutonomyV3IsDefault]);

    const openAppBuilderFromDashboardCard = useCallback((appId: string | null, opts?: { forceReload?: boolean; signal?: AbortSignal }) => {
        return openAppBuilderWithCookieGate(appId, workspaceAutonomyV3IsDefault || isMobileViewport ? "ai" : "custom", {
            bypassBlockedUrlGenerationGuard: true,
            signal: opts?.signal,
            ...(opts?.forceReload ? { forceReload: true } : null),
        });
    }, [isMobileViewport, openAppBuilderWithCookieGate, workspaceAutonomyV3IsDefault]);

    const openAppBuilderDirectly = useCallback((appId: string | null) => {
        const nextId = typeof appId === "string" ? appId.trim() : "";
        if (!nextId) return;
        if (blockedUrlGenerationAppId && nextId === blockedUrlGenerationAppId) {
            return;
        }
        if (isSubscriptionAccessRevoked) {
            void showAlert(
                "Your subscription was cancelled, so existing projects are locked in the dashboard.",
                "Access locked",
            );
            return;
        }

        const qs = new URLSearchParams();
        qs.set("view", workspaceAutonomyV3IsDefault || isMobileViewport ? "ai" : "custom");
        router.push(`/app-builder/${encodeURIComponent(nextId)}?${qs.toString()}`, { scroll: false });
    }, [blockedUrlGenerationAppId, isMobileViewport, isSubscriptionAccessRevoked, router, showAlert, workspaceAutonomyV3IsDefault]);

    // ───────── app deploy wizard (first deploy) ─────────
    const [appDeployWizardOpen, setAppDeployWizardOpen] = useState(false);
    const [appDeployWizardStep, setAppDeployWizardStep] = useState<1 | 2 | 3>(1);
    const [appDeployWizardBusy, setAppDeployWizardBusy] = useState(false);
    const [appDeployWizardConnecting, setAppDeployWizardConnecting] = useState(false);
    const [appDeployWizardError, setAppDeployWizardError] = useState<string | null>(null);
    const [appDeployWizardErrorCode, setAppDeployWizardErrorCode] = useState<string | null>(null);
    const [appDeployWizardAppId, setAppDeployWizardAppId] = useState<string | null>(null);
    const [appDeployWizardAppName, setAppDeployWizardAppName] = useState<string>("");
    const [appDeployWizardLiveUrl, setAppDeployWizardLiveUrl] = useState<string | null>(null);
    const [showAppDeployWizardStep2CloseButton, setShowAppDeployWizardStep2CloseButton] = useState(false);
    const [appDeployWizardRetryCount, setAppDeployWizardRetryCount] = useState(0);
    const [appDeployWizardRetryLockedUntil, setAppDeployWizardRetryLockedUntil] = useState(0);
    const [appDeployWizardUpgradePaywallOpen, setAppDeployWizardUpgradePaywallOpen] = useState(false);
    const [appBuilderDeployIssue, setAppBuilderDeployIssue] = useState<{
        title: string;
        detail: string;
        fingerprint: string;
        fixAction?: string;
    } | null>(null);
    const deploySuccessConfettiShownRef = useRef(false);
    const appDeployWizardRestoreTokenRef = useRef(0);
    const appDeployWizardErrorText = appDeployWizardError || "";
    const appDeployWizardPermissionError = /don't have permission to create the project/i.test(appDeployWizardErrorText);
    const appDeployWizardUpgradeRequiredError = /please upgrade your account to deploy projects/i.test(appDeployWizardErrorText);
    const appDeployWizardResolvedErrorText = useMemo(() => {
        if (!appDeployWizardErrorText) return "";
        if (appDeployWizardPermissionError) {
            return "This Vercel account or team cannot create a new project here. Fix the account or team, then retry the deploy.";
        }
        return appDeployWizardErrorText;
    }, [appDeployWizardErrorText, appDeployWizardPermissionError]);
    const autoAppDeployTriggeredRef = useRef(false);
    const deployWizardPermissionError = /don't have permission to create the project/i.test(deployWizardError || "");
    const deployWizardUpgradeRequiredError = /please upgrade your account to deploy projects/i.test(deployWizardError || "");
    const deployWizardResolvedErrorText = useMemo(() => {
        if (!deployWizardError) return "";
        if (deployWizardPermissionError) {
            return "This Vercel account cannot create a new project here. Fix the account or team, then retry the deploy.";
        }
        return deployWizardError;
    }, [deployWizardError, deployWizardPermissionError]);
    const [deployWizardRetryCount, setDeployWizardRetryCount] = useState(0);
    const [deployWizardRetryLockedUntil, setDeployWizardRetryLockedUntil] = useState(0);
    const billingSuccessHandledRef = useRef(false);
    const stripeCheckoutCancelAlertHandledRef = useRef(false);

    useEffect(() => {
        if (search.get("billing") !== "cancelled") {
            stripeCheckoutCancelAlertHandledRef.current = false;
            return;
        }
        if (!user?.uid || stripeCheckoutCancelAlertHandledRef.current) return;

        stripeCheckoutCancelAlertHandledRef.current = true;
        const checkoutContext = search.get("checkoutContext");
        void sendKlonerSlackEvent("stripe_checkout_cancelled", {
            email: user.email,
            context: checkoutContext === "editor_deploy" || checkoutContext === "editor_download" || checkoutContext === "dashboard_deploy" ? checkoutContext : "dashboard_scan",
        })
            .catch((error) => console.warn("Failed to send Stripe checkout cancellation Slack alert", error));
    }, [search, user?.email, user?.uid]);

    useEffect(() => {
        if (!appDeployWizardRetryLockedUntil) return;
        const delay = Math.max(0, appDeployWizardRetryLockedUntil - Date.now());
        const timer = window.setTimeout(() => setAppDeployWizardRetryLockedUntil(0), delay);
        return () => window.clearTimeout(timer);
    }, [appDeployWizardRetryLockedUntil]);

    useEffect(() => {
        if (!deployWizardRetryLockedUntil) return;
        const delay = Math.max(0, deployWizardRetryLockedUntil - Date.now());
        const timer = window.setTimeout(() => setDeployWizardRetryLockedUntil(0), delay);
        return () => window.clearTimeout(timer);
    }, [deployWizardRetryLockedUntil]);

    const refreshUserTierNow = useCallback(async (): Promise<{ tier: UserTier; stripeStatus: string | null }> => {
        // Deploy gating should never rely on a stale cached tier.
        // Stripe webhooks + custom claims can lag; force-refresh the backend view of tier.
        try {
            const res = await fetch("/api/billing/tier?refresh=1", {
                method: "GET",
                credentials: "include",
                cache: "no-store",
            });
            if (res.ok) {
                const data = await res.json().catch(() => ({} as any));
                const t = typeof data?.tier === "string" ? data.tier : "free";
                const nextBillingState =
                    typeof data?.billingState === "string" && data.billingState.trim()
                        ? (data.billingState.trim().toLowerCase() as
                              | "free"
                              | "active"
                              | "trialing"
                              | "trial_cancelled")
                        : "free";
                const nextStripeStatus =
                    typeof data?.stripeStatus === "string" && data.stripeStatus.trim()
                        ? data.stripeStatus.trim().toLowerCase()
                        : null;
                setBillingState(nextBillingState);
                setHasSubscriptionHistory((data as any)?.hasSubscriptionHistory === true);
                setCanDeploy((data as any)?.canDownloadProject === true);
                setFreeFirstScanEligible((data as any)?.freeFirstScan?.eligible === true);
                setBillingResolved(true);
                setStripeStatus(nextStripeStatus);
                setStripeCancelAtPeriodEnd(!!data?.cancelAtPeriodEnd);
                const normalized: UserTier =
                    t === "pro" || t === "agency" || t === "enterprise" ? (t as UserTier) : "free";
                setUserTier(normalized);
                return { tier: normalized, stripeStatus: nextStripeStatus };
            }
        } catch {
            // ignore; fall back below
        }

        // Fall back to existing state.
        // IMPORTANT: if the cached tier is `free` but refresh failed, treat as `unknown`
        // so we don't show a false-positive paywall to paid users.
        return {
            tier: userTier === "free" ? "unknown" : userTier,
            stripeStatus,
        };
    }, [userTier, stripeStatus]);

    const canProceedWithAppWizardGeneration = useCallback(async (): Promise<boolean> => {
        const tierNow = await refreshUserTierNow();
        if (tierNow.tier === "pro" || tierNow.tier === "agency") {
            return true;
        }

        return true;
    }, [refreshUserTierNow]);

    const handleResumeSubscription = useCallback(async () => {
        if (isSimulatedSubscriptionAccessPreview) {
            setDevSubscriptionAccessPreviewEnabled(false);
            push("Cancelled-subscription preview ended.", "ok");
            return;
        }

        if (resumeSubscriptionBusy) return;

        if ((stripeStatus === "canceled" || stripeStatus === "cancelled") && !stripeCancelAtPeriodEnd) {
            router.push("/price");
            return;
        }

        setResumeSubscriptionBusy(true);
        try {
            const csrf = await ensureSessionAndCsrf().catch(() => null);
            const res = await fetch("/api/billing/cancel-subscription", {
                method: "POST",
                credentials: "include",
                headers: {
                    "content-type": "application/json",
                    ...(csrf ? { "x-csrf": csrf } : {}),
                },
                body: JSON.stringify({ atPeriodEnd: false }),
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data?.ok) {
                throw new Error(data?.error || `Resume failed (HTTP ${res.status})`);
            }

            push("Subscription resumed. You can build again now.", "ok");
            setDevSubscriptionAccessPreviewEnabled(false);
            await refreshUserTierNow();
        } catch (err: any) {
            console.error("Resume subscription failed", err);
            push(err?.message || "Unable to resume your subscription right now.", "err");
        } finally {
            setResumeSubscriptionBusy(false);
        }
    }, [isSimulatedSubscriptionAccessPreview, push, refreshUserTierNow, resumeSubscriptionBusy, router, setDevSubscriptionAccessPreviewEnabled, stripeCancelAtPeriodEnd, stripeStatus]);

    // URL generation and app creation state.
    const [urlGenerationErrorDetails, setUrlGenerationErrorDetails] = useState<string>("");
    const [urlGenerationHealthWarning, setUrlGenerationHealthWarning] = useState<null | {
        url: string;
        generationFormat: "nextjs" | "html";
        blocking: boolean;
        code: string | null;
        message: string | null;
        details: string | null;
        action: string | null;
        retryable: boolean | null;
        warnings: Array<{
            code: string;
            message: string;
            severity: string;
            rescanRecommended: boolean;
        }>;
    }>(null);
    const [urlGenerationRescanModal, setUrlGenerationRescanModal] = useState<{
        open: boolean;
        message: string;
        url: string;
    }>({
        open: false,
        message: "",
        url: "",
    });
    const {
        status: vercelStatus,
        checking: vercelChecking,
        refresh: refreshVercelStatus,
    } = useVercelIntegration();

    const isVercelConnected = vercelStatus === "connected";
    const isVercelChecking = vercelStatus === "loading" || vercelChecking;

    const [activeSeoMetaByPage, setActiveSeoMetaByPage] = useState<
        Record<string, SeoMeta> | null
    >(null);

    const [renders, setRenders] = useState<
        Array<{ id: string } & RenderDoc>
    >([]);
    const [apps, setApps] = useState<
        Array<{ id: string; name: string; userId: string; createdAt: any; updatedAt: any }>
    >([]);
    const [hasAnyRenderDoc, setHasAnyRenderDoc] = useState(false);
    const [hasAnyAppDoc, setHasAnyAppDoc] = useState(false);
    const [autoOpenGenerateModalNonce, setAutoOpenGenerateModalNonce] = useState<number>(0);
    const [loadingRenders, setLoadingRenders] = useState(false);
    const [deletingApp, setDeletingApp] = useState<Record<string, boolean>>({});
    const [deletingDraftApp, setDeletingDraftApp] = useState<Record<string, boolean>>({});
    const [lockUntilByKey, setLockUntilByKey] = useState<
        Record<string, number>
    >({});
    const lockUntilByKeyRef = useRef(lockUntilByKey);
    useEffect(() => {
        lockUntilByKeyRef.current = lockUntilByKey;
    }, [lockUntilByKey]);
    const [lockUntilByRender, setLockUntilByRender] = useState<
        Record<string, number>
    >({});
    const [viewerOpen, setViewerOpen] = useState(false);
    const [viewerIdx, setViewerIdx] = useState(0);
    const sessionExpiredRedirectingRef = useRef(false);
    const authBootstrapGraceUntilRef = useRef(0);
    const [snapshotRetryNonce, setSnapshotRetryNonce] = useState(0);
    const urlScanCertaintyAuditKeyRef = useRef<string>("");
    const createWebsitesSectionRef = useRef<HTMLDivElement | null>(null);
    const createWebsitesSectionAutoScrollIdRef = useRef<string | null>(null);

    const recoverFromTransientAuthRace = useCallback(async (source?: string): Promise<boolean> => {
        const src = String(source || "");
        if (!src.includes("permission_denied")) return false;
        if (Date.now() > authBootstrapGraceUntilRef.current) return false;
        if (!auth.currentUser) return false;

        console.warn("[auth] suppressing transient permission-denied during auth bootstrap", src);

        try {
            await getIdTokenResult(auth.currentUser, true);
        } catch {
            // ignore token refresh failures; we'll still allow normal fallback behavior.
        }

        window.setTimeout(() => {
            setSnapshotRetryNonce((n) => n + 1);
        }, 300);

        return true;
    }, []);

    const handleSessionExpired = useCallback(async (source?: string) => {
        if (sessionExpiredRedirectingRef.current) return;

        if (await recoverFromTransientAuthRace(source)) {
            return;
        }

        sessionExpiredRedirectingRef.current = true;

        try {
            console.warn("[auth] session expired in dashboard", source || "unknown");
            push("Your session expired. Please sign in again.", "err");
            resetAuthClientCaches();
            await firebaseSignOut(auth).catch(() => null);
        } finally {
            const nextPath =
                typeof window !== "undefined"
                    ? `${window.location.pathname}${window.location.search}`
                    : "/dashboard/view";
            router.replace(`/login?reason=session_expired&next=${encodeURIComponent(nextPath)}`);
        }
    }, [push, recoverFromTransientAuthRace, router]);

    // Fetch apps from Firestore
    useEffect(() => {
        if (!user) {
            setApps([]);
            setHasAnyAppDoc(false);
            return;
        }

        const appsRef = collection(db, "kloner_users", user.uid, "kloner_apps");
        const appsQuery = query(appsRef, orderBy("createdAt", "desc"), limit(100));

        const unsub = onSnapshot(
            appsQuery,
            (snap) => {
                const appList = snap.docs.map((doc) => ({
                    id: doc.id,
                    ...(doc.data() as any),
                }));
                setHasAnyAppDoc(appList.length > 0);
                setApps(appList);
                setAppsInitialLoadComplete(true);
            },
            (err) => {
                console.warn("[firestore] apps snapshot failed", err);
                const code = String((err as any)?.code || "").toLowerCase();
                if (code.includes("permission-denied")) {
                    void handleSessionExpired("apps_snapshot_permission_denied");
                }
                setHasAnyAppDoc(false);
                setApps([]);
                setAppsInitialLoadComplete(true);
            },
        );

        let didCleanup = false;
        return () => {
            if (didCleanup) return;
            didCleanup = true;
            try {
                unsub();
            } catch (err) {
                console.warn("[firestore] apps onSnapshot unsubscribe failed", err);
            }
        };
    }, [handleSessionExpired, showArchivedApps, snapshotRetryNonce, user]);

    useEffect(() => {
        draftsSnapshotDisabledRef.current = false;
    }, [user?.uid]);

    useEffect(() => {
        setDraftAppsInitialLoadComplete(false);
        setAppsInitialLoadComplete(false);
        setRendersInitialLoadComplete(false);
    }, [user?.uid]);

    useEffect(() => {
        if (!draftAppsLoading) {
            setDraftAppsInitialLoadComplete(true);
        }
    }, [draftAppsLoading]);

    useEffect(() => {
        pendingDraftAppsRef.current = pendingDraftApps;
    }, [pendingDraftApps]);

    useEffect(() => {
        if (!user?.uid) return;
        setDraftPromotionScanByDraftId(readDraftPromotionScanStateMap(user.uid));
    }, [user?.uid]);

    useEffect(() => {
        if (!user?.uid) return;
        writeDraftPromotionScanStateMap(user.uid, draftPromotionScanByDraftId);
    }, [draftPromotionScanByDraftId, user?.uid]);

    useEffect(() => {
        const hasDraftEditAccess = hasSubscriptionAccess(billingState);

        if (!user?.uid || !hasDraftEditAccess) return;

        setDraftPromotionScanByDraftId((prev) => {
            let changed = false;
            const next = { ...prev };

            for (const [draftId, state] of Object.entries(prev)) {
                const combinedMessage = [
                    state.lastError,
                    state.warningMessage,
                    state.warning?.message,
                    state.warning?.details,
                ]
                    .map((part) => String(part || "").trim())
                    .filter(Boolean)
                    .join(" ");

                if (!isDraftEditAccessGateMessage(combinedMessage)) continue;

                delete next[draftId];
                changed = true;
            }

            return changed ? next : prev;
        });
    }, [billingState, user?.uid]);

    useEffect(() => {
        suppressedPromotedDraftsRef.current = suppressedPromotedDrafts;
    }, [suppressedPromotedDrafts]);

    const loadDraftAppsFromApi = useCallback(async () => {
        if (!user) {
            setDraftAppsLoading(false);
            setDraftApps([]);
            serverDraftKeysRef.current = new Set();
            return;
        }

        if (draftsApiLoadInFlightRef.current) return;
        draftsApiLoadInFlightRef.current = true;

        setDraftAppsLoading(true);
        try {
            const res = await fetch("/api/private/kloner-drafts", {
                method: "GET",
                credentials: "include",
                cache: "no-store",
            });

            if (!res.ok) {
                throw new Error(`Failed to load drafts (HTTP ${res.status})`);
            }

            const payload = await res.json().catch(() => ({} as any));
            const drafts = Array.isArray(payload?.drafts) ? payload.drafts : [];
            const normalizedServerDrafts = normalizeDashboardDraftRecords(drafts).filter((item) => {
                const keyA = String(item.draftId || "").trim();
                const keyB = String(item.id || "").trim();
                const suppressed = suppressedPromotedDraftsRef.current;
                return !suppressed[keyA] && !suppressed[keyB];
            });

            setDraftApps((prev) => {
                const serverKeys = new Set<string>();
                for (const item of normalizedServerDrafts) {
                    const keyA = String(item.draftId || "").trim();
                    const keyB = String(item.id || "").trim();
                    if (keyA) serverKeys.add(keyA);
                    if (keyB) serverKeys.add(keyB);
                }
                serverDraftKeysRef.current = serverKeys;

                const optimisticPending = prev.filter((item) => {
                    const keyA = String(item.draftId || "").trim();
                    const keyB = String(item.id || "").trim();
                    const pending = pendingDraftAppsRef.current;
                    if (!keyA || !pending[keyA]) return false;
                    return !serverKeys.has(keyA) && (!keyB || !serverKeys.has(keyB));
                });

                if (!optimisticPending.length) return normalizedServerDrafts;
                return [...optimisticPending, ...normalizedServerDrafts];
            });
        } catch (err) {
            console.warn("[drafts] API load failed", err);
            serverDraftKeysRef.current = new Set();
            setDraftApps([]);
        } finally {
            draftsApiLoadInFlightRef.current = false;
            setDraftAppsLoading(false);
        }
    }, [user]);

    // Draft reads should come directly from Firestore; wait for a fresh token first to
    // avoid boot-time permission races, then do bounded retries before session-expired.
    useEffect(() => {
        if (!user) {
            setDraftAppsLoading(false);
            setDraftApps([]);
            setPendingCreatedApp(null);
            serverDraftKeysRef.current = new Set();
            pendingDraftMissingSinceRef.current = {};
            return;
        }

        const host = typeof window !== "undefined" ? window.location.hostname : "";
        const useApiForDrafts = host === "localhost" || host === "127.0.0.1";
        if (useApiForDrafts) {
            void loadDraftAppsFromApi();
            return;
        }

        if (draftsSnapshotDisabledRef.current) {
            setDraftAppsLoading(false);
            return;
        }

        setDraftAppsLoading(true);

        let cancelled = false;
        let unsub: Unsubscribe | null = null;

        const startSnapshot = async () => {
            try {
                await getIdTokenResult(user, true);
            } catch {
                // Best effort token refresh before opening Firestore listeners.
            }

            if (cancelled) return;

            const draftsRef = collection(db, "kloner_users", user.uid, "kloner_drafts");
            const draftsQuery = query(draftsRef, orderBy("createdAt", "desc"), limit(100));

            unsub = onSnapshot(
                draftsQuery,
                (snap) => {
                    draftsSnapshotDisabledRef.current = false;
                    const drafts = snap.docs.map((docSnap) => ({
                        draftId: docSnap.id,
                        ...(docSnap.data() as any),
                    }));

                    const normalizedServerDrafts = normalizeDashboardDraftRecords(drafts).filter((item) => {
                        const keyA = String(item.draftId || "").trim();
                        const keyB = String(item.id || "").trim();
                        const suppressed = suppressedPromotedDraftsRef.current;
                        return !suppressed[keyA] && !suppressed[keyB];
                    });

                    setDraftApps((prev) => {
                        const serverKeys = new Set<string>();
                        for (const item of normalizedServerDrafts) {
                            const keyA = String(item.draftId || "").trim();
                            const keyB = String(item.id || "").trim();
                            if (keyA) serverKeys.add(keyA);
                            if (keyB) serverKeys.add(keyB);
                        }
                        serverDraftKeysRef.current = serverKeys;

                        const optimisticPending = prev.filter((item) => {
                            const keyA = String(item.draftId || "").trim();
                            const keyB = String(item.id || "").trim();
                            const pending = pendingDraftAppsRef.current;
                            if (!keyA || !pending[keyA]) return false;
                            return !serverKeys.has(keyA) && (!keyB || !serverKeys.has(keyB));
                        });

                        if (!optimisticPending.length) return normalizedServerDrafts;
                        return [...optimisticPending, ...normalizedServerDrafts];
                    });
                    setDraftAppsLoading(false);
                },
                (err) => {
                    console.warn("[firestore] drafts snapshot failed", err);
                    const code = String((err as any)?.code || "").toLowerCase();
                    if (code.includes("permission-denied")) {
                        // Never escalate drafts read failures into session-expired logout.
                        draftsSnapshotDisabledRef.current = true;
                        setDraftAppsLoading(false);
                        setPendingDraftApps({});
                        serverDraftKeysRef.current = new Set();
                        return;
                    }

                    serverDraftKeysRef.current = new Set();
                    setDraftApps([]);
                    setDraftAppsLoading(false);
                },
            );
        };

        void startSnapshot();

        let didCleanup = false;
        return () => {
            if (didCleanup) return;
            didCleanup = true;
            cancelled = true;
            try {
                unsub?.();
            } catch (err) {
                console.warn("[firestore] drafts onSnapshot unsubscribe failed", err);
            }
        };
    }, [user, loadDraftAppsFromApi]);

    useEffect(() => {
        if (!user) return;
        const host = typeof window !== "undefined" ? window.location.hostname : "";
        const useApiForDrafts = host === "localhost" || host === "127.0.0.1";
        if (!useApiForDrafts) return;

        const shouldPoll = Object.keys(pendingDraftApps).length > 0;
        if (!shouldPoll) return;

        const intervalId = window.setInterval(() => {
            void loadDraftAppsFromApi();
        }, 2500);

        return () => window.clearInterval(intervalId);
    }, [loadDraftAppsFromApi, pendingDraftApps, user]);

    useEffect(() => {
        if (!Object.keys(pendingDraftApps).length) {
            pendingDraftMissingSinceRef.current = {};
            return;
        }

        setPendingDraftApps((prev) => {
            let changed = false;
            const next = { ...prev };
            const now = Date.now();

            for (const draftId of Object.keys(prev)) {
                const draft = draftApps.find((item) => item.draftId === draftId || item.id === draftId);
                const seenOnServer = serverDraftKeysRef.current.has(draftId);
                if (!draft || !seenOnServer) {
                    const missingSince = pendingDraftMissingSinceRef.current[draftId] || now;
                    pendingDraftMissingSinceRef.current[draftId] = missingSince;
                    if (now - missingSince >= DRAFT_PENDING_MISSING_TTL_MS) {
                        delete next[draftId];
                        delete pendingDraftMissingSinceRef.current[draftId];
                        changed = true;
                    }
                    continue;
                }

                if (pendingDraftMissingSinceRef.current[draftId]) {
                    delete pendingDraftMissingSinceRef.current[draftId];
                }

                if (Boolean(draft.completed)) {
                    delete next[draftId];
                    delete pendingDraftMissingSinceRef.current[draftId];
                    changed = true;
                }
            }

            return changed ? next : prev;
        });
    }, [draftApps, pendingDraftApps]);

    useEffect(() => {
        if (!user) {
            setHasAnyRenderDoc(false);
            return;
        }

        const rendersRef = collection(db, "kloner_users", user.uid, "kloner_renders");
        const rendersAnyQuery = query(rendersRef, limit(1));

        const unsub = onSnapshot(
            rendersAnyQuery,
            (snap) => {
                setHasAnyRenderDoc(!snap.empty);
                setRendersInitialLoadComplete(true);
            },
            (err) => {
                console.warn("[firestore] hasAnyRenderDoc snapshot failed", err);
                const code = String((err as any)?.code || "").toLowerCase();
                if (code.includes("permission-denied")) {
                    void handleSessionExpired("render_probe_permission_denied");
                }
                setHasAnyRenderDoc(false);
                setRendersInitialLoadComplete(true);
            },
        );

        let didCleanup = false;
        return () => {
            if (didCleanup) return;
            didCleanup = true;
            try {
                unsub();
            } catch (err) {
                console.warn("[firestore] hasAnyRenderDoc unsubscribe failed", err);
            }
        };
    }, [handleSessionExpired, snapshotRetryNonce, user]);

    useEffect(() => {
        const billingParam = search.get("billing");
        const isBillingSuccess = billingParam === "success";
        const isTrialSuccess = isBillingSuccess && search.get("trial") === "1";
        const wizardParam = search.get("wizard");
        const stepParam = search.get("step");
        const renderId = search.get("render");
        const returnAppId = search.get("appId");

        if (!isBillingSuccess) {
            billingSuccessHandledRef.current = false;
            return;
        }
        if (!user) return;
        if (billingSuccessHandledRef.current) return;
        billingSuccessHandledRef.current = true;

        if (recoveryPendingStorageKey) {
            try {
                window.sessionStorage.removeItem(recoveryPendingStorageKey);
            } catch {
                // ignore
            }
        }
        if (recoverySentStorageKey) {
            try {
                window.sessionStorage.removeItem(recoverySentStorageKey);
            } catch {
                // ignore
            }
        }

        try {
            const url = new URL(window.location.href);
            const params = url.searchParams;
            params.delete("billing");
            params.delete("trial");
            params.delete("wizard");
            params.delete("step");
            params.delete("render");
            params.delete("appId");

            const qs = params.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch (e) {
            console.error("Failed to clear trial success params", e);
        }

        void (async () => {
            // pull latest nameHint/app name from Firestore
            let nameFromDb = "";
            try {
                if (!isTrialSuccess && renderId) {
                    const renderRef = doc(
                        db,
                        "kloner_users",
                        user.uid,
                        "kloner_renders",
                        renderId,
                    );
                    const snap = await getDoc(renderRef);
                    if (snap.exists()) {
                        const data = snap.data() as any;
                        if (typeof data?.nameHint === "string") {
                            nameFromDb = data.nameHint.trim();
                        }
                    }
                } else if (!isTrialSuccess && returnAppId) {
                    const appRef = doc(
                        db,
                        "kloner_users",
                        user.uid,
                        "kloner_apps",
                        returnAppId,
                    );
                    const snap = await getDoc(appRef);
                    if (snap.exists()) {
                        const data = snap.data() as any;
                        if (typeof data?.name === "string") {
                            nameFromDb = data.name.trim();
                        }
                    }
                }
            } catch (e) {
                console.error("Failed to restore after Stripe", e);
            }

            // IMPORTANT: on production the Stripe webhook and/or custom-claims propagation can lag.
            // Force-refresh tier from backend so `trialing` immediately grants Pro/Agency access.
            let refreshedCanDeploy = false;
            let refreshedBillingState = "free";
            let refreshedStripeStatus: string | null = null;
            try {
                const tierRes = await fetch("/api/billing/tier?refresh=1", {
                    method: "GET",
                    credentials: "include",
                });
                if (tierRes.ok) {
                    const data = await tierRes.json().catch(() => ({} as any));
                    const t = data?.tier as string | undefined;
                    const nextBillingState =
                        typeof data?.billingState === "string" && data.billingState.trim()
                            ? (data.billingState.trim().toLowerCase() as
                                  | "free"
                                  | "active"
                                  | "trialing"
                                  | "trial_cancelled")
                            : "free";
                    const nextStripeStatus =
                        typeof data?.stripeStatus === "string" && data.stripeStatus.trim()
                            ? data.stripeStatus.trim().toLowerCase()
                            : null;
                    refreshedBillingState = nextBillingState;
                    refreshedStripeStatus = nextStripeStatus;
                    refreshedCanDeploy = (data as any)?.canDownloadProject === true;
                    setBillingState(nextBillingState);
                    setHasSubscriptionHistory((data as any)?.hasSubscriptionHistory === true);
                setCanDeploy((data as any)?.canDownloadProject === true);
                    setFreeFirstScanEligible((data as any)?.freeFirstScan?.eligible === true);
                    setBillingResolved(true);
                    setStripeStatus(nextStripeStatus);
                    setStripeCancelAtPeriodEnd(!!data?.cancelAtPeriodEnd);
                    if (t === "pro" || t === "agency" || t === "enterprise") {
                        setUserTier(t as any);
                    } else {
                        setUserTier((t as any) || "free");
                    }
                }
            } catch {
                // ignore; normal tier detection will run via auth effect
            }

            if (refreshedCanDeploy || isTrialSuccess) setShowBillingSuccessConfetti(true);
            if (wizardParam !== "1") return;
            if (!renderId && !returnAppId) return;

            if (renderId) {
                // seed website deploy wizard state
                setDeployWizardRenderId(renderId);
                setDeployWizardProjectName(
                    nameFromDb || deployWizardProjectName || "",
                );
                setDeployWizardError(null);
                setDeployWizardBusy(false);
                setDeployWizardOpen(true);

                const nextStep = refreshedCanDeploy && stepParam === "3" ? 3 : 2;
                setDeployWizardStep(nextStep);
                if (!refreshedCanDeploy) {
                    setDeployWizardError(isTrialSuccess ? "Trial started. Deployment requires an active paid subscription." : "Payment was not completed. Bank verification may still be required, and deployment stays locked until payment succeeds.");
                }
            } else if (returnAppId) {
                // seed app deploy wizard state
                setAppDeployWizardAppId(returnAppId);
                setAppDeployWizardAppName(nameFromDb || "");
                setAppDeployWizardError(null);
                setAppDeployWizardBusy(false);
                setAppDeployWizardLiveUrl(null);
                setAppDeployWizardUpgradePaywallOpen(!refreshedCanDeploy);
                setAppDeployWizardOpen(true);

                const nextStep: 1 | 2 | 3 = !refreshedCanDeploy ? 2 : stepParam === "1" ? 1 : stepParam === "2" ? 2 : 3;
                setAppDeployWizardStep(nextStep);
                if (!refreshedCanDeploy) {
                    setAppDeployWizardError(isTrialSuccess ? "Trial started. Deployment requires an active paid subscription." : "Payment was not completed. Bank verification may still be required, and deployment stays locked until payment succeeds.");
                    autoAppDeployTriggeredRef.current = false;
                } else {
                    autoAppDeployTriggeredRef.current = true;
                }
            }

            // clear billing params via router so useSearchParams updates
            try {
                const url = new URL(window.location.href);
                const params = url.searchParams;

                params.delete("billing");
                params.delete("wizard");
                params.delete("step");
                params.delete("render");
                params.delete("appId");

                const qs = params.toString();
                const next = qs ? `${url.pathname}?${qs}` : url.pathname;
                router.replace(next, { scroll: false });
            } catch (e) {
                console.error("Failed to clear Stripe query params", e);
            }
        })();
    }, [search, user, router, deployWizardProjectName]);

    useEffect(() => {
        if (!user) return;

        const billingParam = search.get("billing");
        const recoveryParam = search.get("recovery");
        const isCancelledRecovery = billingParam === "cancelled" && recoveryParam === "1";
        const isRecoverySuccess = billingParam === "success" && recoveryParam === "1";
        const alreadySeenRecoveryOffer = (() => {
            if (typeof window === "undefined" || !recoveryOfferSeenStorageKey) return false;
            try {
                return window.sessionStorage.getItem(recoveryOfferSeenStorageKey) === "1";
            } catch {
                return false;
            }
        })();
        const pendingRecoveryAt = (() => {
            if (typeof window === "undefined" || !recoveryPendingStorageKey) return 0;
            try {
                const raw = window.sessionStorage.getItem(recoveryPendingStorageKey);
                const parsed = raw ? Number(raw) : 0;
                return parsed && Number.isFinite(parsed) ? parsed : 0;
            } catch {
                return 0;
            }
        })();
        const hasFreshPendingRecovery = pendingRecoveryAt > 0 && Date.now() - pendingRecoveryAt < 30 * 60 * 1000;

        if (alreadySeenRecoveryOffer && !isRecoverySuccess) {
            return;
        }

        if (!isCancelledRecovery && !isRecoverySuccess && !hasFreshPendingRecovery) {
            return;
        }

        let cancelled = false;

        void (async () => {
            try {
                if (isRecoverySuccess) {
                    if (recoveryPendingStorageKey) {
                        try {
                            window.sessionStorage.removeItem(recoveryPendingStorageKey);
                        } catch {
                            // ignore
                        }
                    }
                    if (recoverySentStorageKey) {
                        try {
                            window.sessionStorage.removeItem(recoverySentStorageKey);
                        } catch {
                            // ignore
                        }
                    }
                    if (recoveryOfferSeenStorageKey) {
                        try {
                            window.sessionStorage.removeItem(recoveryOfferSeenStorageKey);
                        } catch {
                            // ignore
                        }
                    }
                    dismissWebsitePrePaywall();
                    return;
                }

                const handledKey = recoverySentStorageKey;
                const alreadyHandled = (() => {
                    if (!handledKey || typeof window === "undefined") return false;
                    try {
                        return window.sessionStorage.getItem(handledKey) === "1";
                    } catch {
                        return false;
                    }
                })();

                if (!alreadyHandled) {
                    const csrf = await ensureSessionAndCsrf().catch(() => null);
                    if (!cancelled) {
                        const recoveryResponse = await fetch("/api/billing/send-recovery-offer", {
                            method: "POST",
                            headers: {
                                "content-type": "application/json",
                                ...(csrf ? { "x-csrf": csrf } : {}),
                            },
                            credentials: "include",
                            cache: "no-store",
                            body: JSON.stringify({ immediate: true }),
                        }).catch(() => null);
                        if (recoveryResponse?.ok && handledKey) {
                            try {
                                window.sessionStorage.setItem(handledKey, "1");
                            } catch {
                                // ignore
                            }
                        }
                    }
                }

                if (recoveryPendingStorageKey) {
                    try {
                        window.sessionStorage.removeItem(recoveryPendingStorageKey);
                    } catch {
                        // ignore
                    }
                }

                dismissWebsitePrePaywall();
                if (recoveryOfferSeenStorageKey) {
                    try {
                        window.sessionStorage.setItem(recoveryOfferSeenStorageKey, "1");
                    } catch {
                        // ignore
                    }
                }

                try {
                    const url = new URL(window.location.href);
                    const params = url.searchParams;
                    params.delete("billing");
                    params.delete("recovery");
                    const qs = params.toString();
                    const next = qs ? `${url.pathname}?${qs}` : url.pathname;
                    router.replace(next, { scroll: false });
                } catch {
                    // ignore
                }
            } catch {
                // ignore
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [recoveryOfferSeenStorageKey, recoveryPendingStorageKey, recoverySentStorageKey, search, user, router]);

    const closeAppDeployWizard = useCallback(() => {
        appDeployWizardRestoreTokenRef.current += 1;
        setAppDeployWizardOpen(false);
        setAppDeployWizardBusy(false);
        setAppDeployWizardConnecting(false);
        setAppDeployWizardError(null);
        setAppDeployWizardErrorCode(null);
        setAppDeployWizardLiveUrl(null);
        setAppDeployWizardAppId(null);
        setAppDeployWizardAppName("");
        setAppDeployWizardRetryCount(0);
        setAppDeployWizardRetryLockedUntil(0);
        setAppDeployWizardUpgradePaywallOpen(false);
        setShowAppExitOffer(false);
        setAppExitOfferReason(null);
        autoAppDeployTriggeredRef.current = false;

        try {
            localStorage.removeItem("kloner_vercel_pending_app_deploy");
        } catch {
            // ignore
        }

        try {
            const url = new URL(window.location.href);
            const params = url.searchParams;

            // Clear callback flags so the wizard doesn't immediately reopen.
            params.delete("appVercel");
            params.delete("flow");
            params.delete("appId");
            params.delete("vercel");

            const qs = params.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch (e) {
            console.error("Failed to clear app deploy wizard query params on close", e);
        }
    }, [router]);

    const openAppDeployUpgradePaywall = useCallback(() => {
        setAppDeployWizardBusy(false);
        setAppDeployWizardError(null);
        setAppBuilderDeployIssue(null);
        setAppDeployWizardLiveUrl(null);
        setAppDeployWizardUpgradePaywallOpen(true);
        setAppDeployWizardStep(2);
        autoAppDeployTriggeredRef.current = false;
    }, []);

    const reportDeployWizardFailure = useCallback(
        async (params: {
            scope: "render" | "app";
            code?: string | null;
            message: string;
            statusCode?: number | null;
            phase?: string | null;
            attempt?: number | null;
            errorName?: string | null;
            stack?: string | null;
            extra?: Record<string, unknown>;
        }) => {
            if (!user) return;

            try {
                const csrf = await ensureSessionAndCsrf().catch(() => null);
                await fetch("/api/internal/observability/deploy-wizard", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        ...(csrf ? { "x-csrf": csrf } : {}),
                    },
                    credentials: "include",
                    cache: "no-store",
                    body: JSON.stringify({
                        appId: params.scope === "app" ? appDeployWizardAppId : deployWizardRenderId,
                        appName: params.scope === "app" ? appDeployWizardAppName : deployWizardProjectName,
                        code: params.code || undefined,
                        message: params.message,
                        statusCode: params.statusCode || undefined,
                        route: "/api/app-builder/[appId]/deploy",
                        method: "POST",
                        service: "dashboard-deploy-wizard",
                        phase: params.phase || undefined,
                        attempt: params.attempt || undefined,
                        errorName: params.errorName || params.code || undefined,
                        stack: params.stack || undefined,
                        extra: params.extra || {},
                    }),
                });
            } catch (err) {
                console.warn("[deploy-wizard] failed to report error to observability", err);
            }
        },
        [appDeployWizardAppId, appDeployWizardAppName, deployWizardProjectName, deployWizardRenderId, user],
    );

    const openAppDeployWizard = useCallback(
        (app: { id: string; name: string }) => {
            setAppDeployWizardAppId(app.id);
            setAppDeployWizardAppName(app.name || "");
            setAppDeployWizardError(null);
            setAppDeployWizardBusy(false);
            setAppDeployWizardLiveUrl(null);
            setAppDeployWizardRetryCount(0);
            setAppDeployWizardRetryLockedUntil(0);
            autoAppDeployTriggeredRef.current = false;

            // Always start with the Vercel connection check slide.
            // If already connected, the wizard will auto-advance to deployment.
            setAppDeployWizardOpen(true);
            setAppDeployWizardStep(1);
        },
        []
    );

    // Open the app deploy wizard when the editor hands the user back to the dashboard.
    // This keeps the standalone app-builder route on the same deploy path as dashboard cards.
    useEffect(() => {
        if (!user || search.get("appDeploy") !== "1") return;

        const appId = String(search.get("appId") || "").trim();
        if (!appId) return;

        openAppDeployWizard({
            id: appId,
            name: String(search.get("appName") || "").trim(),
        });

        try {
            const url = new URL(window.location.href);
            const params = url.searchParams;
            params.delete("appDeploy");
            params.delete("appId");
            params.delete("appName");
            const qs = params.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch {
            // ignore URL cleanup failures
        }
    }, [openAppDeployWizard, router, search, user]);

    const deployAppLive = useCallback(async (opts?: { force?: boolean }) => {
        if (appDeployWizardBusy && !opts?.force) return;
        if (!user) return;
        if (!appDeployWizardAppId) return;

        if (!isVercelConnected) {
            setAppDeployWizardError("Connect Vercel to deploy.");
            setAppDeployWizardStep(1);
            return;
        }

        setAppDeployWizardBusy(true);
        setAppDeployWizardError(null);
        setAppDeployWizardErrorCode(null);
        setAppDeployWizardLiveUrl(null);
        setAppBuilderDeployIssue(null);
        const deployAttemptStartedAt = Date.now();

        try {
            const csrf = await ensureSessionAndCsrf().catch(() => null);

            const ensureScope = async () => {
                await fetch(`/api/app-builder/${appDeployWizardAppId}/scope`, {
                    method: "GET",
                    credentials: "include",
                    cache: "no-store",
                }).catch(() => null);
            };

            const doDeploy = async () => {
                const controller = new AbortController();
                const timeoutId = window.setTimeout(
                    () => controller.abort(),
                    APP_DEPLOY_REQUEST_TIMEOUT_MS,
                );
                try {
                    const res = await fetch(`/api/app-builder/${appDeployWizardAppId}/deploy`, {
                        method: "POST",
                        headers: {
                            ...(csrf ? { "x-csrf": csrf } : {}),
                        },
                        credentials: "include",
                        signal: controller.signal,
                    });
                    const data = await res.json().catch(() => ({} as any));
                    return { res, data };
                } finally {
                    window.clearTimeout(timeoutId);
                }
            };

            // App deploy requires an httpOnly app-scope cookie. Obtain it here so users can deploy
            // directly from the dashboard without opening the App Builder (machine/webcontainer).
            await ensureScope();

            let { res, data } = await doDeploy();

            const code = String((data as any)?.code || "").trim();
            const isScopeProblem = code === "MISSING_APP_SCOPE" || code === "INVALID_APP_SCOPE";
            if ((!res.ok || !data?.ok) && isScopeProblem) {
                await ensureScope();
                ({ res, data } = await doDeploy());
            }

            if (!res.ok || !data?.ok) {
                const rawMsg = data?.error || `Deploy failed (HTTP ${res.status})`;
                const code = String((data as any)?.code || "").trim();
                const deployBodyBytes = typeof (data as any)?.deployBodyBytes === "number" ? (data as any).deployBodyBytes : null;
                const bodyLimitBytes = typeof (data as any)?.bodyLimitBytes === "number" ? (data as any).bodyLimitBytes : null;
                const isReconnectRequired = code === "VERCEL_RECONNECT_REQUIRED";
                const friendlyMsg = isReconnectRequired
                    ? "Your saved Vercel connection is no longer valid. Reconnect it here, then retry the deployment."
                    : code === "VERCEL_DEPLOY_BODY_TOO_LARGE"
                    ? "This deployment is too large for Vercel's request-body limit. The hydrated file payload exceeds 10mb, so the app needs to be reduced or split before it can be deployed."
                    : /don't have permission to create the project/i.test(rawMsg)
                        ? "This Vercel account or team cannot create a new project here. Fix the account or team, then retry the deploy."
                        : rawMsg;
                const upgradeBlocked = code === "FREE_TIER_DEPLOY_BLOCKED" || /please upgrade your account to deploy projects/i.test(rawMsg);

                if (upgradeBlocked) {
                    openAppDeployUpgradePaywall();
                    return;
                }

                const nextRetryCount = appDeployWizardRetryCount + 1;
                const nextRetryDelay = computeDeployRetryDelayMs(nextRetryCount);
                setAppDeployWizardRetryCount(nextRetryCount);
                setAppDeployWizardRetryLockedUntil(Date.now() + nextRetryDelay);
                setAppBuilderDeployIssue({
                    title: isReconnectRequired
                        ? "Vercel connection expired"
                        : code === "VERCEL_DEPLOY_BODY_TOO_LARGE"
                            ? "Deployment payload too large"
                            : "Deployment failed",
                    detail: friendlyMsg,
                    fingerprint: `deploy:${code || res.status}:${String(deployBodyBytes || "")}:${String(bodyLimitBytes || "")}:${friendlyMsg.slice(0, 120)}`,
                    fixAction: isReconnectRequired
                        ? "reconnect_vercel"
                        : code === "VERCEL_DEPLOY_BODY_TOO_LARGE"
                            ? "reduce_deploy_payload"
                            : "deploy_issue_fix",
                });
                setAppDeployWizardError(friendlyMsg);
                setAppDeployWizardErrorCode(isReconnectRequired ? code : null);
                return;
            }

            const url = String(data?.url || data?.previewUrl || "").trim();
            if (!url) throw new Error("Deploy completed but no URL was returned.");
            setAppBuilderDeployIssue(null);
            setAppDeployWizardLiveUrl(url);
            setAppDeployWizardRetryCount(0);
            setAppDeployWizardRetryLockedUntil(0);
        } catch (e: any) {
            const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
            if (timedOut && user && appDeployWizardAppId) {
                // The server can finish creating a deployment after the browser stops
                // waiting. Recover its saved URL before allowing a duplicate retry.
                for (let attempt = 0; attempt < 5; attempt += 1) {
                    const appSnap = await getDoc(
                        doc(db, "kloner_users", user.uid, "kloner_apps", appDeployWizardAppId),
                    ).catch(() => null);
                    const appData = appSnap?.exists() ? appSnap.data() : null;
                    const exportedAt = appData?.lastExportedAt;
                    const exportedAtMs = typeof exportedAt?.toMillis === "function"
                        ? exportedAt.toMillis()
                        : exportedAt instanceof Date
                            ? exportedAt.getTime()
                            : Date.parse(String(exportedAt || ""));
                    const savedUrl = String(appData?.lastDeployUrl || appData?.productionUrl || "").trim();
                    if (savedUrl && Number.isFinite(exportedAtMs) && exportedAtMs >= deployAttemptStartedAt - 5_000) {
                        setAppDeployWizardError(null);
                        setAppDeployWizardLiveUrl(savedUrl);
                        setAppDeployWizardRetryCount(0);
                        setAppDeployWizardRetryLockedUntil(0);
                        return;
                    }
                    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 1_000));
                }
            }
            const message = timedOut
                ? "Kloner did not receive a deployment response within 15 minutes. Check your Vercel Deployments before retrying; Vercel may still be processing the request."
                : e?.message || "Deploy failed.";
            const nextRetryCount = appDeployWizardRetryCount + 1;
            setAppDeployWizardRetryCount(nextRetryCount);
            setAppDeployWizardRetryLockedUntil(Date.now() + computeDeployRetryDelayMs(nextRetryCount));
            void reportDeployWizardFailure({
                scope: "app",
                code: timedOut ? "DEPLOY_REQUEST_TIMEOUT" : "DEPLOY_REQUEST_FAILED",
                message,
                statusCode: timedOut ? 408 : 500,
                phase: timedOut ? "deployment_request_timeout" : "client_deploy_exception",
                attempt: nextRetryCount,
                errorName: e?.name || "Error",
                stack: e?.stack || null,
                extra: {
                    rawError: message,
                },
            });
                setAppDeployWizardError(message);
            } finally {
                setAppDeployWizardBusy(false);
            }
    }, [appDeployWizardAppId, appDeployWizardBusy, appDeployWizardRetryCount, isVercelConnected, openAppDeployUpgradePaywall, reportDeployWizardFailure, user]);

    useEffect(() => {
        if (!appDeployWizardOpen) return;
        if (appDeployWizardStep !== 3) return;
        if (!autoAppDeployTriggeredRef.current) return;

        autoAppDeployTriggeredRef.current = false;
        void deployAppLive({ force: true });
    }, [appDeployWizardOpen, appDeployWizardStep, deployAppLive]);

    useEffect(() => {
        if (!appDeployWizardOpen || appDeployWizardStep !== 3 || !appDeployWizardLiveUrl) {
            deploySuccessConfettiShownRef.current = false;
            setShowDeploySuccessConfetti(false);
            return;
        }

        if (deploySuccessConfettiShownRef.current) return;
        deploySuccessConfettiShownRef.current = true;
        setShowDeploySuccessConfetti(true);
    }, [appDeployWizardLiveUrl, appDeployWizardOpen, appDeployWizardStep]);

    useEffect(() => {
        if (!appDeployWizardOpen) {
            setShowAppDeployWizardStep2CloseButton(false);
            return;
        }

        if (appDeployWizardStep !== 2 || vercelStatus !== "connected") {
            setShowAppDeployWizardStep2CloseButton(false);
            return;
        }

        const timer = window.setTimeout(() => {
            setShowAppDeployWizardStep2CloseButton(true);
        }, 3000);

        return () => {
            window.clearTimeout(timer);
            setShowAppDeployWizardStep2CloseButton(false);
        };
    }, [appDeployWizardOpen, appDeployWizardStep, vercelStatus]);

    useEffect(() => {
        if (!appDeployWizardOpen) return;
        if (appDeployWizardStep !== 2) return;
        if (vercelStatus !== "connected") return;
        if (appDeployWizardUpgradePaywallOpen) return;

        const token = appDeployWizardRestoreTokenRef.current;
        const timer = window.setTimeout(() => {
            if (appDeployWizardRestoreTokenRef.current !== token) return;
            setAppDeployWizardStep(3);
            autoAppDeployTriggeredRef.current = true;
        }, 900);

        return () => window.clearTimeout(timer);
    }, [appDeployWizardOpen, appDeployWizardStep, appDeployWizardUpgradePaywallOpen, vercelStatus]);

    // Auto-advance: once Vercel is connected, move straight to deploy.
    useEffect(() => {
        if (!appDeployWizardOpen) return;
        if (appDeployWizardStep !== 1) return;
        if (isVercelChecking) return;
        if (!isVercelConnected) return;

        const t = window.setTimeout(() => {
            void (async () => {
                const tierNow = await refreshUserTierNow();
                if (tierNow.tier === "free") {
                    setAppDeployWizardUpgradePaywallOpen(true);
                    setAppDeployWizardStep(2);
                    return;
                }

                setAppDeployWizardStep(3);
                autoAppDeployTriggeredRef.current = true;
            })();
        }, 900);

        return () => window.clearTimeout(t);
    }, [appDeployWizardOpen, appDeployWizardStep, isVercelChecking, isVercelConnected, refreshUserTierNow]);



    async function handleShareWithCommunity(opts: { renderId: string; remixable: boolean }) {
        const { renderId, remixable } = opts;
        const render = renders.find((r) => r.id === renderId);
        if (!render || !render.html || !user) return;

        try {
            // deterministic ID so a render can't be shared twice by same user
            const communityId = `${user.uid}_${render.id}`;
            const communityRef = doc(collection(db, "kloner_community"), communityId);

            const existing = await getDoc(communityRef);
            if (existing.exists()) {
                push("You’ve already shared this build with the community.", "err");
                return;
            }

            await setDoc(communityRef, {
                html: render.html,
                sourceRenderId: render.id,
                name: render.nameHint ?? "Untitled build",
                screenshotKey: render.key ?? null,
                approved: false,
                remixable,
                author: user.uid,
                createdAt: serverTimestamp(),
            });

            push("Thanks for sharing this build with the community.", "ok");
        } catch (err) {
            console.error("Failed to share community build", err);
            push("Could not share this build. Please try again.", "err");
        }
    }


    const persistProjectNameHint = useCallback(
        (renderId: string, name: string) => {
            if (!user) return;

            if (projectNameSaveTimeoutRef.current) {
                clearTimeout(projectNameSaveTimeoutRef.current);
            }

            projectNameSaveTimeoutRef.current = setTimeout(() => {
                const trimmed = name.trim();

                void updateDoc(
                    doc(db, "kloner_users", user.uid, "kloner_renders", renderId),
                    {
                        nameHint: trimmed || null,
                    },
                ).catch((err) => {
                    console.error("Failed to persist project name hint", err);
                });
            }, 400); // small debounce so we don't write every keystroke
        },
        [user],
    );

    function getUserFacingErrorMessage(error: unknown, fallback: string): string {
        const rawMessage =
            typeof error === "string"
                ? error
                : error instanceof Error
                    ? error.message
                    : error && typeof error === "object"
                        ? typeof (error as any).error === "string"
                            ? (error as any).error
                            : typeof (error as any).message === "string"
                                ? (error as any).message
                                : ""
                        : "";

        const firstLine = rawMessage.split(/\r?\n/, 1)[0].replace(/^Error:\s*/i, "").trim();
        return firstLine || fallback;
    }

    function isPreviewCreditsLimitErrorMessage(message: string): boolean {
        const normalized = (message || "").toLowerCase();
        return (
            normalized.includes("monthly preview limit reached") ||
            normalized.includes("monthly scan limit reached") ||
            normalized.includes("preview credits") && normalized.includes("limit") ||
            normalized.includes("scan credits") && normalized.includes("limit") ||
            normalized.includes("used all available preview credits") ||
            normalized.includes("used all available scan credits")
        );
    }

    const closeUrlGenerationRescanModal = useCallback(() => {
        setUrlGenerationRescanModal({ open: false, message: "", url: "" });
        setAppBuilderOpen(false);
        setCurrentAppId(null);
        setPendingAppBuilderAppId(null);
        setPendingCreatedApp(null);
        pendingCreatedAppLaunchRequestedRef.current = null;
    }, []);

    const openUrlGenerationRescanModal = useCallback((opts: { message: string; url?: string | null }) => {
        const failedAppId =
            pendingUrlGenerationAppIdRef.current ||
            currentAppId ||
            pendingCreatedApp?.id ||
            null;

        if (failedAppId) {
            setBlockedUrlGenerationAppId(failedAppId);
        }

        setUrlGenerationRescanModal({
            open: true,
            message: opts.message,
            url: typeof opts.url === "string" ? opts.url.trim() : "",
        });
        setAppBuilderOpen(false);
        setCurrentAppId(null);
        setPendingAppBuilderAppId(null);
        setPendingCreatedApp(null);
        pendingCreatedAppLaunchRequestedRef.current = null;
    }, [currentAppId, pendingCreatedApp?.id]);

    type UrlGenerationAcceptedResponse = {
        kind: "accepted";
        appId: string;
        jobId: string;
        requestId: string | null;
        warnings: Array<{
            code: string;
            message: string;
            severity: string;
            rescanRecommended: boolean;
        }>;
        rescanRecommended: boolean;
        archiveZipPath: string | null;
        archiveZipUrl: string | null;
        archiveZipBytes: number | null;
        generationFormat: "nextjs" | "html";
        details?: any;
        warning?: any;
        warningCode?: string | null;
        warningMessage?: string | null;
        warningAction?: string | null;
        errorCode?: string | null;
        errorReason?: string | null;
        userMessage?: string | null;
        message?: string | null;
        retryable?: boolean | null;
        readyForEditor?: boolean | null;
        openable?: boolean | null;
        editorState?: string | null;
        nextPollAfterMs?: number | null;
        promotion?: {
            readyForEditor?: boolean | null;
            openable?: boolean | null;
            poll?: {
                filesUrl?: string | null;
                scopeUrl?: string | null;
            } | null;
        } | null;
        contract?: {
            readyForEditor?: boolean | null;
            openable?: boolean | null;
        } | null;
    };

    type UrlGenerationFailureKind = "validation_error" | "rescan_required" | "server_error" | "unknown";

    type UrlGenerationTerminalResponse = {
        kind: "terminal_failure";
        message: string;
        code: string | null;
        requestId: string | null;
        url: string | null;
        status: number;
        failureKind: UrlGenerationFailureKind;
        details?: any;
        debugDetails?: string | null;
        scope?: string | null;
        path?: string | null;
        warning?: any;
        warningCode?: string | null;
        warningMessage?: string | null;
        warningAction?: string | null;
        errorReason?: string | null;
        userMessage?: string | null;
        retryable?: boolean | null;
        rescanRequired?: boolean;
    };

    type UrlGenerationResponse = UrlGenerationAcceptedResponse | UrlGenerationTerminalResponse;

    function isBlockedUrlScanSignal(...parts: Array<unknown>): boolean {
        const text = parts
            .map((part) => String(part || "").trim())
            .filter(Boolean)
            .join(" ")
            .toLowerCase();

        return Boolean(
            text && (
                text.includes("scan_policy_blocked") ||
                text.includes("content is prohibited by our acceptable-use policy") ||
                text.includes("domain blocked") ||
                text.includes("blocked for site cloning") ||
                text.includes("blocked the snapshot request") ||
                text.includes("blacklist") ||
                text.includes("site blocked") ||
                text.includes("not allowed")
            )
        );
    }

    function parseUrlGenerationResponse(res: Response, data: any): UrlGenerationResponse {
        const responseData: any = data || {};
        const requestId = typeof responseData.requestId === "string" && responseData.requestId.trim() ? responseData.requestId.trim() : null;
        const urlValue = typeof responseData.url === "string" && responseData.url.trim() ? responseData.url.trim() : null;
        const code = typeof responseData.code === "string" && responseData.code.trim() ? responseData.code.trim() : null;
        const scope = typeof responseData.scope === "string" && responseData.scope.trim() ? responseData.scope.trim() : null;
        const path = typeof responseData.path === "string" && responseData.path.trim() ? responseData.path.trim() : null;
        const hardFailureCode = code === "ARCHIVE_ZIP_MISSING" || code === "gemini_input_too_large";
        const details = typeof responseData.details === "object" && responseData.details ? responseData.details : null;
        const warning = typeof responseData.warning === "object" && responseData.warning ? responseData.warning : null;
        const warningCode = typeof responseData.warningCode === "string" && responseData.warningCode.trim() ? responseData.warningCode.trim() : null;
        const warningMessage = typeof responseData.warningMessage === "string" && responseData.warningMessage.trim() ? responseData.warningMessage.trim() : null;
        const warningAction = typeof responseData.warningAction === "string" && responseData.warningAction.trim() ? responseData.warningAction.trim() : null;
        const rawReason = typeof responseData.reason === "string" && responseData.reason.trim() ? responseData.reason.trim() : null;
        const errorReason = typeof responseData.errorReason === "string" && responseData.errorReason.trim()
            ? responseData.errorReason.trim()
            : rawReason;
        const errorMessage = typeof responseData.error === "string" && responseData.error.trim() ? responseData.error.trim() : null;
        const userMessage = typeof responseData.userMessage === "string" && responseData.userMessage.trim() ? responseData.userMessage.trim() : null;
        const responseMessage = typeof responseData.message === "string" && responseData.message.trim() ? responseData.message.trim() : null;
        const retryable = typeof responseData.retryable === "boolean" ? responseData.retryable : null;
        const isPreviewCreditsExhausted = code === "PREVIEW_CREDITS_EXHAUSTED" || errorReason === "preview_credits_exhausted";
        const archiveNeedsRescan = responseData.archiveHealth?.needsRescan;
        const rescanRequired = Boolean(
            archiveNeedsRescan === true ||
            responseData.needsRescan === true ||
            responseData.rescanRequired === true ||
            ((archiveNeedsRescan !== false) &&
                (
                    (typeof warningAction === "string" && warningAction.toLowerCase().includes("rescan")) ||
                    (typeof warningCode === "string" && /rescan/.test(warningCode.toLowerCase())) ||
                    code === "ARCHIVE_RESCAN_REQUIRED" ||
                    code === "RESCAN_URL"
                ))
        );

        const buildRouteMismatchDetails = () => {
            const lines = [
                "Backend route mismatch detected.",
                scope ? `Scope: ${scope}` : null,
                path ? `Path: ${path}` : null,
                "Update the client to the current generate-from-URL route instead of retrying the scan.",
            ].filter(Boolean);
            return lines.join("\n");
        };

        const buildValidationMessage = () => {
            if (isPreviewCreditsExhausted || (errorMessage && isPreviewCreditsLimitErrorMessage(errorMessage))) return "Monthly scan limit reached for your plan.";
            if (errorMessage) return errorMessage;
            if (code === "BLOCKED_URL") return "This URL is blocked for site cloning. Please use a different URL.";
            return "Please check the URL and try again.";
        };

        const buildServerMessage = () => {
            if (errorMessage) return errorMessage;
            return "Something went wrong while generating this URL. Please retry.";
        };

        const isRouteMismatch = res.status === 404 || code === "BACKEND_ROUTE_NOT_FOUND";
        const isValidationError = res.status === 400 || res.status === 413 || code === "BLOCKED_URL";
        const isRescanFailure = rescanRequired || (res.status === 409 && code !== "ARCHIVE_ZIP_MISSING" && code !== "gemini_input_too_large");
        const failureKind: UrlGenerationFailureKind = isRouteMismatch
            ? "server_error"
            : isRescanFailure
                ? "rescan_required"
                : isValidationError
                    ? "validation_error"
                    : res.status >= 500
                        ? "server_error"
                        : "unknown";
        const failureMessage = code === "SCAN_POLICY_BLOCKED"
            ? userMessage || errorMessage || "This content is prohibited by our acceptable-use policy. Continued attempts to scan prohibited content may result in account suspension."
            : isRouteMismatch
            ? "The generation service is temporarily unavailable. Please try again in a bit."
            : failureKind === "validation_error"
                ? buildValidationMessage()
                : failureKind === "server_error"
                    ? buildServerMessage()
                    : rescanRequired
                        ? "This URL must be rescanned before generation can continue."
                        : buildServerMessage();
        const failureDebugDetails = isRouteMismatch ? buildRouteMismatchDetails() : null;

        const isAcceptedSuccess = res.ok && (
            res.status === 202 ||
            res.status === 200 ||
            res.status === 201
        ) && (
            !hardFailureCode && (
                typeof responseData.ok === "boolean" ? responseData.ok : true
            )
        );

        if (isAcceptedSuccess) {
            const jobId = typeof responseData.jobId === "string" ? responseData.jobId.trim() : "";
            const requestIdFallback = typeof responseData.requestId === "string" ? responseData.requestId.trim() : null;
            const appId = typeof responseData.appId === "string" ? responseData.appId.trim() : jobId || requestIdFallback || urlValue || "";
            const resolvedJobId = jobId || requestIdFallback || appId;
            if (!appId || !resolvedJobId) {
                return {
                    kind: "terminal_failure",
                    message: rescanRequired
                        ? "This URL must be rescanned before generation can continue."
                        : "Something went wrong. Please rescan the URL and try again.",
                    code: code || null,
                    requestId,
                    url: urlValue,
                    status: res.status,
                    failureKind,
                    details,
                    debugDetails: failureDebugDetails,
                    scope,
                    path,
                    warning,
                    warningCode,
                    warningMessage,
                    warningAction,
                    errorReason,
                    userMessage,
                    retryable,
                    rescanRequired,
                };
            }

            return {
                kind: "accepted",
                appId,
                jobId: resolvedJobId,
                requestId,
                warnings: Array.isArray(responseData.warnings) ? responseData.warnings : [],
                rescanRecommended: responseData.rescanRecommended === true,
                archiveZipPath: typeof responseData.archiveZipPath === "string" ? responseData.archiveZipPath : null,
                archiveZipUrl: typeof responseData.archiveZipUrl === "string" ? responseData.archiveZipUrl : null,
                archiveZipBytes: typeof responseData.archiveZipBytes === "number" && Number.isFinite(responseData.archiveZipBytes)
                    ? responseData.archiveZipBytes
                    : null,
                generationFormat: responseData.generationFormat === "html" ? "html" : "nextjs",
                details,
                warning,
                warningCode,
                warningMessage,
                warningAction,
                errorCode: typeof responseData.errorCode === "string" ? responseData.errorCode : null,
                errorReason,
                userMessage,
                message: responseMessage,
                retryable,
            };
        }

        if (hardFailureCode || res.status === 400 || res.status === 409 || res.status === 413 || !res.ok) {
            return {
                kind: "terminal_failure",
                message: code === "SCAN_POLICY_BLOCKED"
                    ? userMessage || errorMessage || "This content is prohibited by our acceptable-use policy. Continued attempts to scan prohibited content may result in account suspension."
                    : rescanRequired
                    ? "This URL must be rescanned before generation can continue."
                    : "Something went wrong. Please rescan the URL and try again.",
                code,
                requestId,
                url: urlValue,
                status: res.status,
                failureKind,
                details,
                debugDetails: failureDebugDetails,
                scope,
                path,
                warning,
                warningCode,
                warningMessage,
                warningAction,
                errorReason,
                userMessage,
                retryable,
                rescanRequired,
            };
        }

        return {
            kind: "terminal_failure",
            message: failureMessage,
            code,
            requestId,
            url: urlValue,
            status: res.status,
            failureKind,
            details,
            debugDetails: failureDebugDetails,
            scope,
            path,
            warning,
            warningCode,
            warningMessage,
            warningAction,
            errorReason,
            userMessage,
            retryable,
            rescanRequired,
        };
    }

    function sleep(ms: number): Promise<void> {
        return new Promise((resolve) => window.setTimeout(resolve, ms));
    }

    const handleCreateApp = useCallback(async (
        mode: "clone" | "url",
        renderId?: string,
        url?: string,
        opts?: { screenshotKeys?: string[]; zipUrl?: string; zipPath?: string; onError?: (message: string) => void; skipCookieConsent?: boolean; skipGenerationTierCheck?: boolean; openAppBuilderImmediately?: boolean; generationFormat?: "nextjs" | "html"; draftDocId?: string; draftAppId?: string; draftCreatedAt?: number; suppressPendingCreatedAppUi?: boolean },
    ) => {
        if (!user) return;

        const hasTrialOrPaidAccess = hasSubscriptionAccess(billingState);
        if (mode === "url" && ((isAdmin && devEarlyGenerationPaywallEnabled) || (EARLY_GENERATION_PAYWALL_ENABLED && !hasTrialOrPaidAccess && freeFirstScanEligible === false))) {
            setShowCreditsPaywall("early_generation");
            return null;
        }

        const shouldOpenAppBuilderImmediately =
            mode === "url" &&
            Boolean(opts?.openAppBuilderImmediately) &&
            Boolean(opts?.draftAppId);
        const isDraftPromotionRequest = Boolean(shouldOpenAppBuilderImmediately && typeof opts?.draftAppId === "string");

        if (!shouldOpenAppBuilderImmediately && !opts?.skipGenerationTierCheck && !(await canProceedWithAppWizardGeneration())) {
            return null;
        }

        if (!opts?.skipCookieConsent) {
            const consentAccepted = await requestAppBuilderCookieConsent();
            if (!consentAccepted) {
                return null;
            }
        }

        let generationAppIdForRecovery = "";
        try {
            function appNameFromUrl(raw: string): string {
                try {
                    const u = new URL(raw);
                    const host = u.hostname.replace(/^www\./, "");
                    return host || "Website";
                } catch {
                    return "Website";
                }
            }

            let appName = "My New App";
            let finalRenderId = renderId;
            const createPermanentAppId = () => `app_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
            const draftCreatedAt = opts?.draftCreatedAt ?? Date.now();
            const draftDocId = opts?.draftDocId || (mode === "url" && url
                ? `draft_${draftCreatedAt}_${Math.random().toString(36).slice(2, 11)}`
                : "");

            const saveUrlDraft = async (patch: {
                retryable?: boolean;
                completed?: boolean;
                warningCode?: string | null;
                warningMessage?: string | null;
                warningAction?: string | null;
                errorCode?: string | null;
                errorMessage?: string | null;
                errorReason?: string | null;
                userMessage?: string | null;
                details?: unknown;
                warnings?: unknown[];
                blocked?: boolean;
                clearIssue?: boolean;
                sourceUrl?: string | null;
            } = {}) => {
                if (!draftDocId || !url) return;
                const draftIdForDoc = draftAppId || draftDocId;
                await fetch("/api/private/kloner-draft", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    credentials: "include",
                    body: JSON.stringify({
                        action: "upsert",
                        draftId: draftDocId,
                        clearIssue: Boolean(patch.clearIssue),
                        draft: {
                            id: draftIdForDoc,
                            name: appName,
                            createdAt: draftCreatedAt,
                            sourceUrl: typeof patch.sourceUrl === "string" ? patch.sourceUrl : url,
                            retryable: Boolean(patch.retryable),
                            completed: Boolean(patch.completed),
                            warningCode: patch.warningCode ?? null,
                            warningMessage: patch.warningMessage ?? null,
                            warningAction: patch.warningAction ?? null,
                            errorCode: patch.errorCode ?? null,
                            errorMessage: patch.errorMessage ?? null,
                            errorReason: patch.errorReason ?? null,
                            userMessage: patch.userMessage ?? null,
                            details: patch.details ?? null,
                            warnings: Array.isArray(patch.warnings) ? patch.warnings : [],
                            blocked: Boolean(patch.blocked),
                        },
                    }),
                });
            };

            if (mode === "clone") {
                appName = "Starter Template";
                finalRenderId = renderId; // Can be undefined for template
            } else if (mode === "url") {
                appName = url ? appNameFromUrl(url) : "Clone from URL";
                finalRenderId = undefined; // No render for URL mode
            }

            const shouldShowPendingAppUi = !opts?.suppressPendingCreatedAppUi;
            const pendingCreatedAppId = createPermanentAppId();
            const draftAppId = opts?.draftAppId || createPermanentAppId();

            if (shouldShowPendingAppUi) {
                setPendingCreatedApp({
                    id: pendingCreatedAppId,
                    name: appName,
                    createdAt: Date.now(),
                    sourceUrl: mode === "url" ? url : null,
                    retryable: false,
                    completed: false,
                    archiveZipPath: null,
                    archiveZipUrl: null,
                    archiveZipBytes: null,
                });
            }

            if (mode === "url") {
                // Hide the transient generated-app card while the launch is in flight.
                pendingCreatedAppLaunchRequestedRef.current = pendingCreatedAppId;
            }

            let appId: string;
            if (mode === "url" && url) {
                generationAppIdForRecovery = opts?.draftAppId || pendingCreatedAppId;
                // Use the new URL generation endpoint
                const csrf = await ensureSessionAndCsrf().catch(() => null);
                const generationType = opts?.generationFormat || "nextjs";

                const res = await fetch("/api/generate-app-from-url", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        ...(csrf ? { "x-csrf": csrf } : {}),
                    },
                    body: JSON.stringify({
                        url,
                        name: appName,
                        appId: opts?.draftAppId || pendingCreatedAppId || undefined,
                        createPreview: true,
                        generationType,
                        generationFormat: generationType,
                        zipPath: opts?.zipPath || undefined,
                        zipUrl: opts?.zipUrl || undefined,
                    }),
                    credentials: "include",
                });

                const rawData: any = await res.json().catch(() => ({}));
                const data: any = rawData;
                const parsed: any = parseUrlGenerationResponse(res, data);
                const responseWarning = extractUrlRescanWarning(data);
                const archiveSizePaywall = isArchiveSizeLimitPaywallResponse(res.status, data);
                const earlyGenerationPaywall = res.status === 402 &&
                    data?.paywallRequired === true &&
                    data?.code === "EARLY_GENERATION_PAYWALL_REQUIRED";
                const isArchiveCompletion = Boolean(
                    data?.archiveHealth ||
                    data?.archiveZipPath ||
                    data?.zipPath ||
                    data?.zipUrl ||
                    /archived/i.test(String(data?.message || ""))
                );
                const fallbackJobId = typeof data?.jobId === "string" ? data.jobId.trim() : "";
                const fallbackRequestId = typeof data?.requestId === "string" ? data.requestId.trim() : "";
                const shouldTreatAsSuccess = parsed.kind === "accepted" || (
                    res.ok &&
                    Boolean(data?.ok) &&
                    isArchiveCompletion
                );

                if (shouldTreatAsSuccess) {
                    setUrlGenerationErrorDetails("");
                    const acceptedAny = parsed as any;
                    const archiveGenerationFormat = typeof data?.generationFormat === "string" && data.generationFormat === "html" ? "html" : "nextjs";
                    const archiveWarnings = Array.isArray(data?.warnings) ? data.warnings : [];
                    const resolvedAppId = acceptedAny?.kind === "accepted" && acceptedAny?.appId
                        ? acceptedAny.appId
                        : pendingCreatedAppId || fallbackJobId || fallbackRequestId || "";
                    await saveUrlDraft({
                        retryable: Boolean(responseWarning),
                        completed: true,
                        warningCode: responseWarning?.code || null,
                        warningMessage: responseWarning?.message || null,
                        warningAction: responseWarning?.action || null,
                        details: responseWarning?.details || null,
                        warnings: archiveWarnings,
                        blocked: Boolean(responseWarning?.blocking),
                        sourceUrl: url,
                    });
                    pendingUrlGenerationAppIdRef.current = resolvedAppId || null;
                    if ((acceptedAny?.rescanRecommended === true) || responseWarning) {
                        setUrlGenerationHealthWarning({
                            url: url,
                            generationFormat: acceptedAny?.generationFormat || archiveGenerationFormat,
                            blocking: Boolean(responseWarning?.blocking),
                            code: responseWarning?.code || null,
                            message: responseWarning?.message || null,
                            details: responseWarning?.details || null,
                            action: responseWarning?.action || null,
                            retryable: responseWarning?.retryable ?? null,
                            warnings: archiveWarnings,
                        });
                    } else {
                        setUrlGenerationHealthWarning(null);
                    }
                    if (isArchiveCompletion) {
                        setPendingCreatedApp((prev) => {
                            if (!prev) return prev;
                            return {
                                ...prev,
                                sourceUrl: url,
                                retryable: Boolean(responseWarning),
                                completed: true,
                                archiveZipPath: acceptedAny?.archiveZipPath ?? prev.archiveZipPath ?? null,
                                archiveZipUrl: acceptedAny?.archiveZipUrl ?? prev.archiveZipUrl ?? null,
                                archiveZipBytes: typeof acceptedAny?.archiveZipBytes === "number"
                                    ? acceptedAny.archiveZipBytes
                                    : prev.archiveZipBytes ?? null,
                            };
                        });
                    } else if (shouldShowPendingAppUi) {
                        setPendingCreatedApp({
                            id: resolvedAppId || pendingCreatedAppId,
                            name: appName,
                            createdAt: Date.now(),
                            sourceUrl: url,
                            retryable: Boolean(responseWarning),
                            completed: isArchiveCompletion,
                            archiveZipPath: acceptedAny?.archiveZipPath ?? null,
                            archiveZipUrl: acceptedAny?.archiveZipUrl ?? null,
                            archiveZipBytes: typeof acceptedAny?.archiveZipBytes === "number" ? acceptedAny.archiveZipBytes : null,
                        });
                    }

                    appId = resolvedAppId || pendingCreatedAppId || fallbackJobId || fallbackRequestId || appName;
                    if (resolvedAppId) {
                        setUrlProcessingHandoff((current) => ({
                            appId: resolvedAppId,
                            draftId: current?.draftId ?? null,
                            draftAppId: current?.draftAppId ?? null,
                            sourceUrl: url,
                            archiveZipUrl: typeof acceptedAny?.archiveZipUrl === "string"
                                ? acceptedAny.archiveZipUrl
                                : current?.archiveZipUrl ?? null,
                            archiveZipBytes: typeof acceptedAny?.archiveZipBytes === "number"
                                ? acceptedAny.archiveZipBytes
                                : current?.archiveZipBytes ?? null,
                            // HTTP acceptance does not confirm editor preparation completed.
                            phase: "processing",
                            phaseStartedAt: current?.phaseStartedAt || Date.now(),
                        }));
                    }
                } else {
                    if (earlyGenerationPaywall) {
                        pendingUrlGenerationAppIdRef.current = null;
                        setPendingCreatedApp(null);
                        setAppBuilderOpen(false);
                        setCurrentAppId(null);
                        setUrlProcessingHandoff(null);
                        setUrlProcessingFailure(null);
                        suppressUrlProcessingFailureRef.current = true;
                        setErr("");
                        setShowCreditsPaywall("early_generation");
                        return null;
                    }
                    if (archiveSizePaywall) {
                        const paywallMessage = String(
                            data?.error || "This website is too large for the Free plan.",
                        ).trim();
                        const paywallDetails = {
                            paywallRequired: true,
                            paywallReason: data?.paywallReason || "archive_size_limit",
                            upgrade: data?.upgrade || { requiredPlan: "pro", action: "upgrade" },
                            limits: data?.limits || null,
                        };
                        await saveUrlDraft({
                            retryable: false,
                            completed: false,
                            warningCode: "ARCHIVE_SIZE_LIMIT_REACHED",
                            warningMessage: paywallMessage,
                            warningAction: "Upgrade to continue",
                            errorCode: "ARCHIVE_SIZE_LIMIT_REACHED",
                            errorMessage: paywallMessage,
                            errorReason: "archive_size_limit",
                            userMessage: paywallMessage,
                            details: paywallDetails,
                            blocked: false,
                            sourceUrl: url,
                        }).catch((draftError) => {
                            console.warn("[drafts] failed to persist archive-size paywall", draftError);
                        });
                        setDraftApps((prev) => prev.map((item) => (
                            item.draftId === draftDocId || item.id === draftAppId
                                ? {
                                    ...item,
                                    retryable: false,
                                    completed: false,
                                    warningCode: "ARCHIVE_SIZE_LIMIT_REACHED",
                                    warningMessage: paywallMessage,
                                    warningAction: "Upgrade to continue",
                                    errorCode: "ARCHIVE_SIZE_LIMIT_REACHED",
                                    errorMessage: paywallMessage,
                                    errorReason: "archive_size_limit",
                                    userMessage: paywallMessage,
                                    details: paywallDetails,
                                    blocked: false,
                                }
                                : item
                        )));
                        pendingUrlGenerationAppIdRef.current = null;
                        setPendingCreatedApp(null);
                        setAppBuilderOpen(false);
                        setCurrentAppId(null);
                        setUrlProcessingHandoff(null);
                        setUrlProcessingFailure(null);
                        suppressUrlProcessingFailureRef.current = true;
                        setErr(paywallMessage);
                        setShowCreditsPaywall("archive_size");
                        return null;
                    }

                    const shouldPersistRescanWarning =
                        responseWarning?.blocking ||
                        parsed.failureKind === "rescan_required";
                    if (!shouldPersistRescanWarning) {
                        setUrlGenerationHealthWarning(null);
                    }
                    if (mode === "url") {
                        if (parsed.status === 429 || parsed.code === "PREVIEW_CREDITS_EXHAUSTED" || parsed.errorReason === "preview_credits_exhausted") {
                            void saveUrlDraft({ clearIssue: true, retryable: false, completed: false, sourceUrl: url });
                            setUrlGenerationErrorDetails("");
                            pendingUrlGenerationAppIdRef.current = null;
                            setPendingCreatedApp(null);
                            setAppBuilderOpen(false);
                            setCurrentAppId(null);
                            setErr("");
                            setShowCreditsPaywall("preview");
                            return null;
                        }

                        const blockedDomainSignal = isBlockedUrlScanSignal(parsed.message, parsed.debugDetails, parsed.errorReason, parsed.code, responseWarning?.message, responseWarning?.details, responseWarning?.code);

                        if (parsed.status === 403 && blockedDomainSignal) {
                            void saveUrlDraft({
                                retryable: false,
                                completed: false,
                                warningCode: parsed.code || responseWarning?.code || "BLOCKED_URL",
                                warningMessage: parsed.message || responseWarning?.message || "This domain is blocked for site cloning. Please use a different URL.",
                                warningAction: responseWarning?.action && !String(responseWarning.action).toLowerCase().includes("rescan") ? responseWarning.action : null,
                                errorCode: parsed.code || responseWarning?.code || "BLOCKED_URL",
                                errorMessage: parsed.message || responseWarning?.message || "This domain is blocked for site cloning. Please use a different URL.",
                                errorReason: parsed.errorReason || responseWarning?.details || null,
                                userMessage: parsed.message || responseWarning?.message || "This domain is blocked for site cloning. Please use a different URL.",
                                details: parsed.debugDetails || responseWarning?.details || parsed.errorReason || null,
                                warnings: [
                                    {
                                        code: parsed.code || responseWarning?.code || "BLOCKED_URL",
                                        message: parsed.message || responseWarning?.message || "This domain is blocked for site cloning. Please use a different URL.",
                                        severity: "error",
                                        rescanRecommended: false,
                                    },
                                ],
                                blocked: true,
                                sourceUrl: url,
                            });
                            pendingUrlGenerationAppIdRef.current = null;
                            setPendingCreatedApp(null);
                            setAppBuilderOpen(false);
                            setCurrentAppId(null);
                            setUrlGenerationErrorDetails("");
                            setUrlGenerationHealthWarning({
                                url: parsed.url || url,
                                generationFormat: generationType,
                                blocking: true,
                                code: parsed.code || responseWarning?.code || "BLOCKED_URL",
                                message: parsed.message || responseWarning?.message || "This domain is blocked for site cloning. Please use a different URL.",
                                details: parsed.debugDetails || responseWarning?.details || parsed.errorReason || null,
                                action: responseWarning?.action && !String(responseWarning.action).toLowerCase().includes("rescan") ? responseWarning.action : null,
                                retryable: false,
                                warnings: [
                                    {
                                        code: parsed.code || responseWarning?.code || "BLOCKED_URL",
                                        message: parsed.message || responseWarning?.message || "This domain is blocked for site cloning. Please use a different URL.",
                                        severity: "error",
                                        rescanRecommended: false,
                                    },
                                ],
                            });
                            setErr(parsed.message || responseWarning?.message || "This domain is blocked for site cloning. Please use a different URL.");
                            return null;
                        }

                        if (parsed.status === 403) {
                            if (isDraftPromotionRequest) {
                                pendingUrlGenerationAppIdRef.current = null;
                                setPendingCreatedApp(null);
                                setUrlGenerationErrorDetails("");
                                setErr("");
                                return null;
                            }
                            setUrlGenerationErrorDetails("");
                            setErr("");
                            showWebsiteExitOfferPaywall();
                            return null;
                        }

                        if (parsed.failureKind === "validation_error") {
                            setUrlProcessingFailure({
                                message: parsed.message || "Please check the URL and try again.",
                                url: url || null,
                                at: Date.now(),
                            });
                            void saveUrlDraft({
                                retryable: false,
                                completed: false,
                                errorCode: parsed.code || "VALIDATION_ERROR",
                                errorMessage: parsed.message || "Please check the URL and try again.",
                                errorReason: parsed.debugDetails || parsed.errorReason || null,
                                userMessage: parsed.message || "Please check the URL and try again.",
                                details: parsed.debugDetails || null,
                                warnings: [],
                                blocked: false,
                                sourceUrl: url,
                            });
                            pendingUrlGenerationAppIdRef.current = null;
                            setPendingCreatedApp(null);
                            setAppBuilderOpen(false);
                            setCurrentAppId(null);
                            setUrlGenerationHealthWarning(null);
                            setUrlGenerationErrorDetails(parsed.debugDetails || "");
                            setErr(parsed.message || "Please check the URL and try again.");
                            return null;
                        }

                        if (parsed.failureKind === "server_error") {
                            setUrlProcessingFailure({
                                message: parsed.message || "Something went wrong while generating this URL. Please retry.",
                                url: url || null,
                                at: Date.now(),
                            });
                            void saveUrlDraft({
                                retryable: true,
                                completed: false,
                                errorCode: parsed.code || "SERVER_ERROR",
                                errorMessage: parsed.message || "Something went wrong while generating this URL. Please retry.",
                                errorReason: parsed.debugDetails || parsed.errorReason || null,
                                userMessage: parsed.message || "Something went wrong while generating this URL. Please retry.",
                                details: parsed.debugDetails || null,
                                warnings: [],
                                blocked: false,
                                sourceUrl: url,
                            });
                            pendingUrlGenerationAppIdRef.current = null;
                            setPendingCreatedApp(null);
                            setAppBuilderOpen(false);
                            setCurrentAppId(null);
                            setUrlGenerationHealthWarning(null);
                            setUrlGenerationErrorDetails(parsed.debugDetails || "");
                            setErr(parsed.message || "Something went wrong while generating this URL. Please retry.");
                            return null;
                        }

                        pendingUrlGenerationAppIdRef.current = null;
                        setPendingCreatedApp(null);
                        setAppBuilderOpen(false);
                        setCurrentAppId(null);
                        setUrlGenerationErrorDetails("");
                        void saveUrlDraft({
                            retryable: Boolean(responseWarning?.retryable),
                            completed: false,
                            warningCode: responseWarning?.code || null,
                            warningMessage: responseWarning?.message || null,
                            warningAction: responseWarning?.action || null,
                            details: responseWarning?.details || null,
                            warnings: responseWarning ? [{
                                code: responseWarning.code || parsed.code || "RESCAN_REQUIRED",
                                message: responseWarning.message,
                                severity: "warning",
                                rescanRecommended: true,
                            }] : [],
                            blocked: Boolean(responseWarning?.blocking),
                            sourceUrl: url,
                        });
                        const rescanMessage =
                            responseWarning?.blocking && responseWarning.message
                                ? responseWarning.message
                                : parsed.message || "This URL must be rescanned before generation can continue.";
                        if (parsed.failureKind === "rescan_required") {
                            setUrlGenerationHealthWarning({
                                url: parsed.url || url,
                                generationFormat: "nextjs",
                                blocking: true,
                                code: responseWarning?.code || parsed.code || null,
                                message: responseWarning?.message || parsed.message || null,
                                details: responseWarning?.details || null,
                                action: responseWarning?.action || null,
                                retryable: responseWarning?.retryable ?? null,
                                warnings: responseWarning ? [
                                    {
                                        code: responseWarning.code || parsed.code || "rescan_required",
                                        message: responseWarning.message,
                                        severity: "warning",
                                        rescanRecommended: true,
                                    },
                                ] : [],
                            });
                        }

                        if (parsed.failureKind === "rescan_required") {
                            openUrlGenerationRescanModal({
                                message: rescanMessage,
                                url: parsed.url || url,
                            });

                            return null;
                        }

                        setErr(parsed.message || "Something went wrong while generating this URL. Please retry.");

                        return null;
                    }

                    throw new Error(parsed.message);
                }
            } else {
                // Use the existing create endpoint for clone mode
                const res = await fetch("/api/app-builder/create", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        name: appName,
                        renderId: finalRenderId,
                        prompt: undefined
                    }),
                });

                if (!res.ok) {
                    const data = await res.json().catch(() => ({} as any));
                    throw new Error(data?.error || data?.message || `Failed to create app (HTTP ${res.status})`);
                }

                const data = await res.json();
                const createdAppId = typeof data?.appId === "string" ? data.appId.trim() : "";
                if (!createdAppId) {
                    throw new Error("Failed to create app: no appId returned");
                }
                appId = createdAppId;
            }

            // Close the editor modal
            setEditorOpen(false);
            setActiveRenderId(undefined);
            setActiveSeoMetaByPage(null);
            setActiveArchivedPageIds([]);

            // Tailor the AI agent's first message for this new app (unobtrusive; only affects the default welcome).
            setAgentWelcomeContextByAppId((prev) => {
                const next = { ...prev };
                if (mode === "url") {
                    next[appId] = { source: "url", url: (url || "").trim() || null };
                } else {
                    // leave as-is
                }
                return next;
            });

            if (shouldShowPendingAppUi && mode !== "url") {
                setPendingCreatedApp({
                    id: appId,
                    name: appName,
                    createdAt: Date.now(),
                });
            }

            if (mode === "url" && opts?.draftDocId) {
                const draftDocIdToDelete = String(opts.draftDocId || "").trim();
                if (draftDocIdToDelete) {
                    const nextSuppressed = {
                        ...suppressedPromotedDraftsRef.current,
                        [draftDocIdToDelete]: true,
                    };
                    if (typeof opts?.draftAppId === "string" && opts.draftAppId.trim()) {
                        nextSuppressed[opts.draftAppId.trim()] = true;
                    }
                    if (typeof appId === "string" && appId.trim()) {
                        nextSuppressed[appId.trim()] = true;
                    }
                    suppressedPromotedDraftsRef.current = nextSuppressed;
                    setSuppressedPromotedDrafts(nextSuppressed);

                    try {
                        await fetch("/api/private/kloner-draft", {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                            },
                            credentials: "include",
                            body: JSON.stringify({
                                action: "delete",
                                draftId: draftDocIdToDelete,
                            }),
                        });
                    } catch (draftCleanupError) {
                        console.warn("[drafts] failed to delete promoted draft", draftCleanupError);
                    }

                    setDraftApps((prev) => prev.filter((item) => item.draftId !== draftDocIdToDelete && item.id !== appId));
                    setPendingDraftApps((prev) => {
                        const next = { ...prev };
                        delete next[draftDocIdToDelete];
                        return next;
                    });
                }
            }
            // No agent application for new modes, as they are full generations

            return appId as string;
        } catch (error) {
            const message = getUserFacingErrorMessage(error, "Failed to create app. Please try again.");
            console.error("Failed to create app:", error);
            if (mode === "url" && generationAppIdForRecovery && /load failed|failed to fetch|fetch failed|networkerror|network request failed/i.test(String((error as any)?.message || ""))) {
                // A lost HTTP response does not cancel the backend job. Recover
                // its known app identity before offering a second generation.
                const saved = await getDoc(doc(db, "kloner_users", user.uid, "kloner_apps", generationAppIdForRecovery)).catch(() => null);
                const state = saved?.exists() ? saved.data() : null;
                if (state && !["failed", "error"].includes(String(state.generationStatus || ""))) {
                    setUrlProcessingFailure(null);
                    setErr("");
                    setInfo("Reconnecting to your saved project…");
                    setUrlProcessingHandoff(current => ({ ...current, appId: generationAppIdForRecovery, draftId: current?.draftId ?? null, draftAppId: current?.draftAppId ?? generationAppIdForRecovery, archiveZipUrl: current?.archiveZipUrl ?? null, archiveZipBytes: current?.archiveZipBytes ?? null, sourceUrl: url || "", phase: "processing", phaseStartedAt: current?.phaseStartedAt || Date.now() }));
                    return generationAppIdForRecovery;
                }
            }
            if (isGenerationTierBlockedMessage(message)) {
                if (isDraftPromotionRequest) {
                    setUrlProcessingHandoff(null);
                    setUrlProcessingFailure(null);
                    setPendingCreatedApp(null);
                    return null;
                }
                showWebsiteExitOfferPaywall();
                setUrlProcessingHandoff(null);
                setUrlProcessingFailure(null);
                setPendingCreatedApp(null);
                return null;
            }
            if (isPreviewCreditsLimitErrorMessage(message)) {
                setShowCreditsPaywall("preview");
                setUrlProcessingHandoff(null);
                setUrlProcessingFailure(null);
                setPendingCreatedApp(null);
                return null;
            }

            if (mode === "url" && Boolean((error as any)?.terminalUrlGenerationFailure)) {
                setUrlProcessingFailure({
                    message,
                    url: url || null,
                    at: Date.now(),
                });
                setPendingCreatedApp(null);
                return null;
            }

            if (mode === "url" && Array.isArray(opts?.screenshotKeys) && opts.screenshotKeys.length > 0) {
                try {
                    await buildFromCollectionRef.current?.(opts.screenshotKeys.slice(0, 25));
                    return null;
                } catch {
                    // Fall through to the normal error path below.
                }
            }

            opts?.onError?.(message);
            setUrlProcessingFailure({
                message,
                url: url || null,
                at: Date.now(),
            });
            setPendingCreatedApp(null);
            push(message, "err");
            return null;
        }
    }, [user, router, push, activeRenderId, openAppBuilderWithCookieGate, requestAppBuilderCookieConsent, billingState, stripeStatus, userTier, setDraftApps, setPendingDraftApps, isDev, isAdmin, devEarlyGenerationPaywallEnabled, setShowCreditsPaywall]);

    useEffect(() => {
        if (!pendingCreatedApp) {
            pendingCreatedAppLaunchRequestedRef.current = null;
            return;
        }

        if (urlProcessingHandoff?.appId === pendingCreatedApp.id) {
            pendingCreatedAppLaunchRequestedRef.current = pendingCreatedApp.id;
            return;
        }

        const launchRequestedForPendingApp = pendingCreatedAppLaunchRequestedRef.current === pendingCreatedApp.id;
        if (launchRequestedForPendingApp) {
            return;
        }

        if (userTier === "free" && !hasSubscriptionAccess(billingState)) {
            pendingCreatedAppLaunchRequestedRef.current = null;
            if (appBuilderOpen) {
                setAppBuilderOpen(false);
                setCurrentAppId(null);
                setAppBuilderInitialViewMode("ai");
            }
            return;
        }

        if (blockedUrlGenerationAppId && pendingCreatedApp.id === blockedUrlGenerationAppId) {
            pendingCreatedAppLaunchRequestedRef.current = null;
            setPendingCreatedApp(null);
            return;
        }

        if (appBuilderOpen && currentAppId === pendingCreatedApp.id) {
            pendingCreatedAppLaunchRequestedRef.current = null;
            setPendingCreatedApp(null);
            return;
        }

        if (pendingCreatedAppLaunchRequestedRef.current !== pendingCreatedApp.id) {
            pendingCreatedAppLaunchRequestedRef.current = pendingCreatedApp.id;
            void openAppBuilderPreviewFirstWithCookieGate(pendingCreatedApp.id);
            return;
        }

        if (!appBuilderOpen && currentAppId !== pendingCreatedApp.id && pendingAppBuilderAppId !== pendingCreatedApp.id) {
            pendingCreatedAppLaunchRequestedRef.current = null;
            setPendingCreatedApp(null);
        }
    }, [
        apps,
        appBuilderOpen,
        currentAppId,
        openAppBuilderWithCookieGate,
        pendingAppBuilderAppId,
        pendingCreatedApp,
        blockedUrlGenerationAppId,
        billingState,
        userTier,
        urlProcessingHandoff?.appId,
    ]);

    const urlEditorNavigationInFlightRef = useRef(false);
    const handleContinueUrlProcessingEditorOpen = useCallback(async () => {
        const session = urlProcessingHandoff;
        const appIdToOpen = session?.appId || pendingCreatedApp?.id || null;
        if (!session || !appIdToOpen || urlEditorNavigationInFlightRef.current ||
            !canContinueUrlProcessingSession(session, Boolean(urlProcessingFailure))) return;

        urlEditorNavigationInFlightRef.current = true;
        const controller = new AbortController();
        urlEditorNavigationAbortRef.current = controller;
        setInfo("Opening your editor…");
        try {
            const result = await openAppBuilderFromDashboardCard(appIdToOpen, { forceReload: true, signal: controller.signal });
            if (controller.signal.aborted) return;
            pendingCreatedAppLaunchRequestedRef.current = result.ok ? appIdToOpen : null;
            setUrlProcessingHandoff((current) => {
                if (!current || current.appId !== appIdToOpen) return current;
                return { ...current, phase: result.ok ? "navigating" : "error",
                    errorCode: result.ok ? null : result.code,
                    errorMessage: result.ok ? null : result.message,
                    phaseStartedAt: Date.now() };
            });
        } finally {
            urlEditorNavigationInFlightRef.current = false;
            if (urlEditorNavigationAbortRef.current === controller) urlEditorNavigationAbortRef.current = null;
        }
    }, [openAppBuilderFromDashboardCard, pendingCreatedApp?.id, setInfo, urlProcessingFailure, urlProcessingHandoff]);

    useEffect(() => {
        const session = urlProcessingHandoff;
        if (!session?.appId || urlProcessingFailure || session.errorCode?.startsWith("EDITOR_") ||
            session.phase === "ready" || session.phase === "navigating") return;
        const app = apps.find((item) => item.id === session.appId) as any;
        const generation = app?.generation;
        if (!generation) return;
        const failed = ["error", "failed", "cancelled"].includes(String(generation.status || "").toLowerCase()) ||
            Boolean(generation.error || generation.errorCode || generation.needsRescan);
        const ready = isUrlGenerationConfirmedReady(generation);
        if (!failed && !ready) return;
        setUrlProcessingHandoff((current) => {
            if (!current || current.appId !== session.appId) return current;
            const phase = failed ? "error" : "ready";
            const errorMessage = failed
                ? String(generation.error || generation.message || "Editor preparation failed. Please try again.")
                : null;
            if (current.phase === phase && current.errorMessage === errorMessage) return current;
            return { ...current, phase, errorMessage, phaseStartedAt: Date.now() };
        });
    }, [apps, urlProcessingFailure, urlProcessingHandoff]);

    const handleReturnToDashboardFromUrlProcessing = useCallback(() => {
        urlEditorNavigationAbortRef.current?.abort();
        clearUrlProcessingNavigationTimers();
        pendingCreatedAppLaunchRequestedRef.current = null;
        setUrlProcessingPopupSuppressed(true);
        setUrlProcessingHandoff(null);
        setPendingCreatedApp(null);
        router.replace("/dashboard/view", { scroll: false });
        push(urlProcessingFailure || urlProcessingHandoff?.phase === "error"
            ? "Returned to the dashboard. Check the scan status before trying again."
            : "Returned to the dashboard. The scan will keep running in the background.", "ok");
    }, [clearUrlProcessingNavigationTimers, push, router, urlProcessingFailure, urlProcessingHandoff?.phase]);

    const handleStopUrlProcessing = useCallback(async () => {
        const session = urlProcessingHandoff;
        if (!session || session.phase === "error" || urlProcessingFailure) {
            handleReturnToDashboardFromUrlProcessing();
            return;
        }

        const ok = await showConfirm(
            "Exit to the dashboard? The scan will keep running in the background.",
            "Exit to dashboard"
        );
        if (!ok) return;

        clearUrlProcessingNavigationTimers();
        handleReturnToDashboardFromUrlProcessing();
    }, [
        clearUrlProcessingNavigationTimers,
        handleReturnToDashboardFromUrlProcessing,
        showConfirm,
        urlProcessingHandoff,
        urlProcessingFailure,
    ]);

    useEffect(() => {
        if (!urlProcessingHandoff || urlProcessingHandoff.phase === "error" ||
            urlProcessingHandoff.phase === "ready") return;
        const checkTimeout = () => {
            setUrlProcessingHandoff((current) => isTimedOutUrlProcessingSession(current)
                ? buildTimedOutUrlProcessingSession(current!)
                : current);
        };
        checkTimeout();
        const timer = window.setInterval(checkTimeout, 1000);
        return () => window.clearInterval(timer);
    }, [urlProcessingHandoff]);

    useEffect(() => {
        const sessionAppId = String(urlProcessingHandoff?.appId || "").trim();

        if (!sessionAppId || urlProcessingPopupSuppressed) {
            clearUrlProcessingNavigationTimers();
            urlProcessingAutoContinueSessionRef.current = null;
            setUrlProcessingContinueFallbackVisible(false);
            return;
        }

        if (urlProcessingHandoff?.phase !== "ready") {
            if (urlProcessingAutoContinueSessionRef.current !== sessionAppId) {
                clearUrlProcessingNavigationTimers();
                setUrlProcessingContinueFallbackVisible(false);
            }
            return;
        }

        if (urlProcessingAutoContinueSessionRef.current === sessionAppId) {
            return;
        }

        clearUrlProcessingNavigationTimers();
        urlProcessingAutoContinueSessionRef.current = sessionAppId;
        setUrlProcessingContinueFallbackVisible(false);
        void handleContinueUrlProcessingEditorOpen();
        urlProcessingAutoContinueTimerRef.current = window.setTimeout(() => {
            urlProcessingAutoContinueTimerRef.current = null;
            setUrlProcessingContinueFallbackVisible(true);
        }, URL_PROCESSING_AUTO_CONTINUE_DELAY_MS);
    }, [
        clearUrlProcessingNavigationTimers,
        handleContinueUrlProcessingEditorOpen,
        urlProcessingHandoff?.appId,
        urlProcessingHandoff?.phase,
        urlProcessingPopupSuppressed,
    ]);

    useEffect(() => {
        return () => {
            urlEditorNavigationAbortRef.current?.abort();
            clearUrlProcessingNavigationTimers();
        };
    }, [clearUrlProcessingNavigationTimers]);

    const urlProcessingPopupSessionKey = urlProcessingHandoff?.appId || urlProcessingFailure?.at || "";

    useEffect(() => {
        if (urlProcessingPopupSessionKey) return;
        setUrlProcessingPopupSuppressed(false);
    }, [urlProcessingPopupSessionKey]);

    useEffect(() => {
        if (!pendingCreatedApp) return;
        if (createWebsitesSectionAutoScrollIdRef.current === pendingCreatedApp.id) return;
        createWebsitesSectionAutoScrollIdRef.current = pendingCreatedApp.id;
        createWebsitesSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, [pendingCreatedApp?.id]);

    const pendingCreatedAppCompleted = Boolean(pendingCreatedApp?.completed);
    const [pendingCreatedAppAgeTick, setPendingCreatedAppAgeTick] = useState(Date.now());

    useEffect(() => {
        if (!pendingCreatedApp || pendingCreatedAppCompleted || pendingCreatedApp.retryable) return;
        const intervalId = window.setInterval(() => {
            setPendingCreatedAppAgeTick(Date.now());
        }, 5000);
        return () => window.clearInterval(intervalId);
    }, [pendingCreatedApp, pendingCreatedAppCompleted]);

    const pendingCreatedAppIsStale = Boolean(
        pendingCreatedApp &&
        !pendingCreatedAppCompleted &&
        !pendingCreatedApp.retryable &&
        pendingCreatedAppAgeTick - pendingCreatedApp.createdAt > 2 * 60 * 1000
    );

    const clearPendingCreatedApp = useCallback(() => {
        pendingCreatedAppLaunchRequestedRef.current = null;
        setPendingCreatedApp((prev) => {
            if (!prev) return prev;
            if (prev.completed) return prev;
            return {
                ...prev,
                retryable: false,
                completed: true,
            };
        });
    }, []);

    const visibleApps = useMemo(() => {
        const merged = [...draftApps, ...apps];
        const aqFromQuery = (search.get("aq") || "").toLowerCase();
        const startFromQuery = (search.get("start") || "").toLowerCase();
        const retryFromQuery = (search.get("retry") || "").toLowerCase();
        const suppressPendingCreatedAppCard =
            ((aqFromQuery === "1" || aqFromQuery === "true") || (startFromQuery === "1" || startFromQuery === "true")) &&
            !(retryFromQuery === "1" || retryFromQuery === "true");
        const pendingLaunchId = pendingCreatedAppLaunchRequestedRef.current;
        const isPendingCreatedAppLaunchSuppressed =
            Boolean(pendingCreatedApp?.id) &&
            pendingLaunchId === pendingCreatedApp?.id &&
            !pendingCreatedApp?.completed;

        if (
            !suppressPendingCreatedAppCard &&
            !isPendingCreatedAppLaunchSuppressed &&
            pendingCreatedApp &&
            !merged.some((app) => app.id === pendingCreatedApp.id)
        ) {
            merged.push({
                id: pendingCreatedApp.id,
                name: pendingCreatedApp.name,
                createdAt: pendingCreatedApp.createdAt,
                updatedAt: pendingCreatedApp.createdAt,
                sourceUrl: pendingCreatedApp.sourceUrl ?? null,
                retryable: Boolean(pendingCreatedApp.retryable),
                completed: Boolean(pendingCreatedApp.completed),
            } as any);
        }

        const shouldHideArchivedApp = (app: any): boolean => {
            if (showArchivedApps) return false;
            return Boolean(app && typeof app === "object" && app.archived === true);
        };

        const visible = merged.filter((app) => !shouldHideArchivedApp(app));

        return visible.sort((left, right) => {
            const leftTime = typeof left?.updatedAt === "number"
                ? left.updatedAt
                : typeof left?.createdAt === "number"
                    ? left.createdAt
                    : 0;
            const rightTime = typeof right?.updatedAt === "number"
                ? right.updatedAt
                : typeof right?.createdAt === "number"
                    ? right.createdAt
                    : 0;
            return rightTime - leftTime;
        });
    }, [appBuilderOpen, apps, currentAppId, draftApps, pendingAppBuilderAppId, pendingCreatedApp, pendingCreatedAppCompleted, search, showArchivedApps]);

    const draftThumbnailLookup = useMemo(() => {
        const lookup = new Map<string, string>();

        const addUrlDoc = (entry: Partial<UrlDoc> | null | undefined, allowOverwrite = false) => {
            if (!entry) return;
            const normalized = validateAndNormalizePublicHttpUrl(String(entry.url || ""));
            if (!normalized) return;

            const canonical = normUrl(normalized);
            if (!canonical) return;

            const firstScreenshot = Array.isArray(entry.screenshots) ? entry.screenshots[0] : null;
            const screenshotUrl = typeof firstScreenshot?.url === "string" ? firstScreenshot.url.trim() : "";
            if (!screenshotUrl) return;

            if (!allowOverwrite && lookup.has(canonical)) return;

            lookup.set(canonical, screenshotUrl);
        };

        for (const entry of urls) {
            addUrlDoc(entry);
        }

        if (docData) {
            addUrlDoc({
                ...docData,
                url: docData.url,
            }, true);
        }

        return lookup;
    }, [docData, urls]);

    const visibleAppsWithThumbnails = useMemo(() => {
        return visibleApps.map((app) => ({
            ...app,
            thumbnailUrl: resolveDashboardDraftThumbnailUrl(app, draftThumbnailLookup),
        }));
    }, [draftThumbnailLookup, visibleApps]);
    const pendingCreatedAppActive = Boolean(pendingCreatedApp?.id);
    const isAppCreationPending = Boolean(pendingCreatedAppActive && !pendingCreatedAppCompleted);
    const pendingCreatedAppRetryable = Boolean(pendingCreatedApp?.retryable);
    const pendingCreatedAppId = pendingCreatedApp?.id ?? null;
    const createWebsitePlusBusy = Boolean(nextJsGenerationPendingUrl || htmlGenerationPendingUrl);
    const websiteSubmitBusy = Boolean(websiteSubmissionPendingUrl);

    // New: create an app from the starter template (free)
    const handleCreateTemplateApp = useCallback(async () => {
        if (!user) return;

        if (!(await canProceedWithAppWizardGeneration())) {
            return;
        }

        const consentAccepted = await requestAppBuilderCookieConsent();
        if (!consentAccepted) {
            return;
        }

        try {
            const res = await fetch("/api/app-builder/create", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: "Starter Template" }),
            });

            if (!res.ok) {
                const data = await res.json().catch(() => ({} as any));
                throw new Error(data?.error || data?.message || `Failed to create app (HTTP ${res.status})`);
            }

            const data = await res.json();
            const appId = typeof data?.appId === "string" ? data.appId.trim() : "";
            if (!appId) {
                throw new Error("Failed to create app: no appId returned");
            }

            // Close any open editor modal
            setEditorOpen(false);
            setActiveRenderId(undefined);
            setActiveSeoMetaByPage(null);
            setActiveArchivedPageIds([]);

            // Open app builder overlay
            void openAppBuilderWithCookieGate(appId);

            setAgentWelcomeContextByAppId((prev) => ({
                ...prev,
                [appId]: { source: "template", templateName: "Starter Template" },
            }));
        } catch (error) {
            const message = getUserFacingErrorMessage(error, "Failed to start from template. Please try again.");
            console.error("Failed to create template app:", error);
            push(message, "err");
        }
    }, [user, push, openAppBuilderWithCookieGate, requestAppBuilderCookieConsent]);


    const [optimisticByKey, setOptimisticByKey] = useState<
        Record<string, { id: string } & RenderDoc>
    >({});

    const optimisticByKeyRef = useRef<Record<string, { id: string } & RenderDoc>>({});
    useEffect(() => {
        optimisticByKeyRef.current = optimisticByKey;
    }, [optimisticByKey]);

    const didAutoSelectRef = useRef(false);

    // new: track which render is currently deploying, and show "next steps"
    const [deployingRenderId, setDeployingRenderId] = useState<
        string | null
    >(null);
    const [showDeployNextSteps, setShowDeployNextSteps] =
        useState(false);

    const todayKey = useMemo(
        () => new Date().toISOString().slice(0, 10),
        []
    );

    const tierLimits = useMemo(() => {
        const base = CREDIT_LIMITS[userTier] || CREDIT_LIMITS.free;
        return stripeStatus === "trialing"
            ? {
                ...base,
                previewMonthly: TRIAL_CREDIT_LIMITS.previewMonthly,
                screenshotMonthly: TRIAL_CREDIT_LIMITS.screenshotMonthly,
                editMonthly: TRIAL_CREDIT_LIMITS.editMonthly,
            }
            : base;
    }, [stripeStatus, userTier]);


    const saveRenderNameHintNow = useCallback(
        async (renderId: string, slug: string) => {
            if (!user) return;
            const trimmed = slug.trim();
            if (!trimmed) return;

            try {
                await updateDoc(
                    doc(db, "kloner_users", user.uid, "kloner_renders", renderId),
                    { nameHint: trimmed },
                );
            } catch (err) {
                console.error("Failed to save render nameHint", err);
            }
        },
        [user],
    );

    const handleRenameRenderCard = useCallback(
        async (renderId: string, name: string) => {
            if (!user) return;
            const trimmed = name.trim();
            if (!trimmed) return;

            setRenders((prev) =>
                prev.map((item) =>
                    item.id === renderId ? { ...item, nameHint: trimmed } : item,
                ),
            );

            try {
                await updateDoc(
                    doc(db, "kloner_users", user.uid, "kloner_renders", renderId),
                    { nameHint: trimmed },
                );
                push("Website name updated", "ok");
            } catch (err) {
                console.error("Failed to rename render", err);
                push("Failed to rename website. Please try again.", "err");
            }
        },
        [push, user],
    );

    const handleRenameAppCard = useCallback(
        async (appId: string, name: string) => {
            if (!user) return;
            const trimmed = name.trim();
            if (!trimmed) return;

            setApps((prev) =>
                prev.map((item) =>
                    item.id === appId ? { ...item, name: trimmed } : item,
                ),
            );

            try {
                await setDoc(
                    doc(db, "kloner_users", user.uid, "kloner_apps", appId),
                    { name: trimmed, updatedAt: serverTimestamp() },
                    { merge: true },
                );
                push("App name updated", "ok");
            } catch (err) {
                console.error("Failed to rename app", err);
                push("Failed to rename app. Please try again.", "err");
            }
        },
        [push, user],
    );

    // ---- state ----

    const [deployWizardLiveUrl, setDeployWizardLiveUrl] = useState<string | null>(null);


    type UICredits = {
        screenshotUsed: number;
        previewUsed: number;
        screenshotRemaining: number | null;
        previewRemaining: number | null;
        editUsed: number;
        editRemaining: number | null;
        editLimit: number | null;
        screenshotLimit: number | null;
        previewLimit: number | null;
    };

    const [credits, setCredits] = useState<UICredits>({
        screenshotUsed: 0,
        previewUsed: 0,
        screenshotRemaining: null,
        previewRemaining: null,
        editUsed: 0,
        editRemaining: null,
        editLimit: null,
        screenshotLimit: null,
        previewLimit: null,
    });

    // derived limits for denominator (fallback only)
    // Denominators come from the same Firestore snapshot that produced the
    // remaining values. Deriving them from tier state instead let the two
    // disagree (Preview 0/90 free denominator, then 0/450 once tier landed).
    // One combined scan pool: screenshot + preview buckets share a single
    // Scan credits balance (Pro 550, Agency 1900, Free 190, trial 75).
    const scanLimitDisplay =
        credits.screenshotLimit !== null && credits.previewLimit !== null
            ? credits.screenshotLimit + credits.previewLimit
            : null;

    const editLimitDisplay =
        credits.editLimit && credits.editLimit > 0
            ? credits.editLimit
            : tierLimits.editMonthly && tierLimits.editMonthly > 0 ? tierLimits.editMonthly : null;

    /* ───────── credits (read from Firestore) ───────── */

    // Watch kloner_users/{uid} and derive credits from the canonical buckets:
    //   credits.preview
    //   credits.snapshot
    useEffect(() => {
        if (!user) {
            setCredits({
                screenshotUsed: 0,
                previewUsed: 0,
                screenshotRemaining: null,
                previewRemaining: null,
                editUsed: 0,
                editRemaining: null,
                editLimit: null,
                screenshotLimit: null,
                previewLimit: null,
            });
            setExitOfferClaimed(false);
            setFirstGenerationTrialPromptShown(false);
            setDashboardCompactLayout(false);
            setShowArchivedApps(false);
            return;
        }

        const ref = doc(db, "kloner_users", user.uid);
        const unsub = onSnapshot(
            ref,
            (snap) => {
                if (!snap.exists()) {
                    // No doc yet: balances are unknown, not a full allowance.
                    // Synthesizing remaining from tier limits flashed the
                    // unknown-tier safety pool (Scan 5/5, Preview 10/10,
                    // AI 10/10) before the real doc landed.
                    setCredits({
                        screenshotUsed: 0,
                        previewUsed: 0,
                        screenshotRemaining: null,
                        previewRemaining: null,
                        editUsed: 0,
                        editRemaining: null,
                        editLimit: null,
                        screenshotLimit: null,
                        previewLimit: null,
                    });
                    setExitOfferClaimed(false);
                    setFirstGenerationTrialPromptShown(false);
                    return;
                }

                const creditsMap = (snap.data() as any) || {};
                const devStripeBilling = isDev && creditsMap.devStripeBilling && typeof creditsMap.devStripeBilling === "object"
                    ? creditsMap.devStripeBilling
                    : null;
                const previewBucket =
                    creditsMap?.["credits.preview"] || creditsMap?.credits?.preview || {};
                const snapshotBucket =
                    creditsMap?.["credits.snapshot"] || creditsMap?.credits?.snapshot || {};
                const editBucket =
                    creditsMap?.["credits.aiEdits"] || creditsMap?.credits?.aiEdits || {};

                const nextTier =
                    typeof devStripeBilling?.tier === "string"
                        ? devStripeBilling.tier.trim().toLowerCase()
                        : typeof creditsMap.tier === "string" ? creditsMap.tier.trim().toLowerCase() : "";
                const tierOverrideReason =
                    typeof creditsMap.tierOverrideReason === "string"
                        ? creditsMap.tierOverrideReason.trim().toLowerCase()
                        : "";
                const isTrialCancelledOverride = tierOverrideReason === "trial_cancelled";
                // Effective tier honours tier/credits overrides, same as the
                // AI-credit derivation below and /api/billing/tier. Writing
                // raw tier here made a comped Pro account render free
                // denominators and an Upgrade prompt beside AI 286/300.
                const effectiveTier = isTrialCancelledOverride && !devStripeBilling
                    ? "free"
                    : devStripeBilling
                        ? (nextTier === "free" || nextTier === "pro" || nextTier === "agency" || nextTier === "enterprise" ? nextTier as UserTier : null)
                        : resolveEffectiveTier(creditsMap, nextTier || null);
                if (effectiveTier) {
                    setUserTier(effectiveTier);
                }

                const rawStripeStatus = devStripeBilling?.status ?? creditsMap.stripeStatus;
                const nextStripeStatus =
                    typeof rawStripeStatus === "string" && rawStripeStatus.trim()
                        ? rawStripeStatus.trim().toLowerCase()
                        : "";
                const nextBillingState = devStripeBilling
                    ? nextStripeStatus === "trialing"
                        ? "trialing"
                        : nextStripeStatus === "active" && nextTier !== "free"
                            ? "active"
                            : "free"
                    : typeof creditsMap.billingState === "string" && creditsMap.billingState.trim()
                        ? (creditsMap.billingState.trim().toLowerCase() as
                              | "free"
                              | "active"
                              | "trialing"
                              | "trial_cancelled")
                        : nextStripeStatus === "trialing" && typeof creditsMap.stripeCancelAtPeriodEnd === "boolean" && creditsMap.stripeCancelAtPeriodEnd
                            ? "trial_cancelled"
                            : effectiveTier === "pro" || effectiveTier === "agency" || effectiveTier === "enterprise"
                                ? "active"
                                : "free";
                setBillingState(nextBillingState);
                setBillingResolved(true);
                setCanDeploy(canDownloadProject(creditsMap));
                if (nextStripeStatus) setStripeStatus(nextStripeStatus);

                const cancelAtPeriodEnd = devStripeBilling?.cancelAtPeriodEnd ?? creditsMap.stripeCancelAtPeriodEnd;
                if (typeof cancelAtPeriodEnd === "boolean") {
                    setStripeCancelAtPeriodEnd(cancelAtPeriodEnd);
                }

                const dashboardPrefs =
                    (creditsMap?.dashboardPrefs && typeof creditsMap.dashboardPrefs === "object"
                        ? creditsMap.dashboardPrefs
                        : creditsMap?.dashboardSettings && typeof creditsMap.dashboardSettings === "object"
                            ? creditsMap.dashboardSettings
                            : {}) as any;
                setDashboardCompactLayout(dashboardPrefs.compactDashboardLayout === true);
                setShowArchivedApps(dashboardPrefs.showArchivedApps === true);

                const offersBucket =
                    creditsMap?.offers && typeof creditsMap.offers === "object"
                        ? creditsMap.offers
                        : {};
                const nextExitOfferClaimed =
                    offersBucket?.exitOffer40Claimed === true ||
                    creditsMap?.["offers.exitOffer40Claimed"] === true;
                const nextTrialPromptShown =
                    offersBucket?.firstGenerationTrialPromptShown === true ||
                    creditsMap?.["offers.firstGenerationTrialPromptShown"] === true;

                setExitOfferClaimed(nextExitOfferClaimed);
                setFirstGenerationTrialPromptShown(nextTrialPromptShown);

                const isActiveTrial = devStripeBilling ? nextStripeStatus === "trialing" : isEffectiveTrialing(creditsMap);
                // Limits follow the effective tier, mirroring server
                // peekUserCredit. A bucket minted under free kept showing
                // its 90 preview denominator on a Pro account.
                const previewLimit = isTrialCancelledOverride
                    ? CREDIT_LIMITS.free.previewMonthly
                    : effectiveTier
                        ? monthlyLimitFor(effectiveTier, "preview", isActiveTrial)
                        : typeof previewBucket.monthlyLimit === "number" &&
                            previewBucket.monthlyLimit >= 0
                            ? previewBucket.monthlyLimit
                            : 0;

                const screenshotLimit = isTrialCancelledOverride
                    ? CREDIT_LIMITS.free.screenshotMonthly
                    : effectiveTier
                        ? monthlyLimitFor(effectiveTier, "screenshot", isActiveTrial)
                        : typeof snapshotBucket.monthlyLimit === "number" &&
                            snapshotBucket.monthlyLimit >= 0
                            ? snapshotBucket.monthlyLimit
                            : 0;

                const effectiveEditTier = effectiveTier;
                const editLimit = isTrialCancelledOverride
                    ? CREDIT_LIMITS.free.editMonthly
                    : effectiveEditTier
                        ? monthlyLimitFor(effectiveEditTier, "edit", isActiveTrial)
                        : typeof editBucket.monthlyLimit === "number" && editBucket.monthlyLimit >= 0
                            ? editBucket.monthlyLimit
                            : tierLimits.editMonthly || 0;

                const previewRemaining =
                    previewLimit === 0
                        ? null
                        : isTrialCancelledOverride || isActiveTrial
                            ? Math.min(
                                typeof previewBucket.remaining === "number" && Number.isFinite(previewBucket.remaining)
                                    ? previewBucket.remaining
                                    : previewLimit,
                                previewLimit,
                            )
                        : typeof previewBucket.remaining === "number"
                            ? Math.min(previewBucket.remaining, previewLimit)
                            : previewLimit;

                const screenshotRemaining =
                    screenshotLimit === 0
                        ? null
                        : isTrialCancelledOverride
                            ? Math.min(
                                typeof snapshotBucket.remaining === "number" && Number.isFinite(snapshotBucket.remaining)
                                    ? snapshotBucket.remaining
                                    : screenshotLimit,
                                screenshotLimit,
                            )
                        : typeof snapshotBucket.remaining === "number"
                            ? Math.min(snapshotBucket.remaining, screenshotLimit)
                            : screenshotLimit;

                const editRemaining =
                    editLimit === 0
                        ? null
                        : isTrialCancelledOverride
                            ? Math.min(
                                typeof editBucket.remaining === "number" && Number.isFinite(editBucket.remaining)
                                    ? editBucket.remaining
                                    : editLimit,
                                editLimit,
                            )
                        : deriveAiEditCreditsRemaining(editBucket, effectiveEditTier, isActiveTrial)
                            ?? (typeof editBucket.remaining === "number" ? editBucket.remaining : editLimit);

                setCredits({
                    screenshotUsed:
                        screenshotRemaining === null || screenshotLimit === 0
                            ? 0
                            : Math.max(screenshotLimit - screenshotRemaining, 0),
                    previewUsed:
                        previewRemaining === null || previewLimit === 0
                            ? 0
                            : Math.max(previewLimit - previewRemaining, 0),
                    screenshotRemaining,
                    previewRemaining,
                    editUsed:
                        editRemaining === null || editLimit === 0
                            ? 0
                            : Math.max(editLimit - editRemaining, 0),
                    editRemaining,
                    editLimit: editLimit || null,
                    screenshotLimit: screenshotLimit || null,
                    previewLimit: previewLimit || null,
                });
            },
            (err) => {
                console.warn("[firestore] credits snapshot failed", err);
                const code = String((err as any)?.code || "").toLowerCase();
                if (code.includes("permission-denied")) {
                    void handleSessionExpired("credits_snapshot_permission_denied");
                }
                setCredits({
                    screenshotUsed: 0,
                    previewUsed: 0,
                    screenshotRemaining: null,
                    previewRemaining: null,
                    editUsed: 0,
                    editRemaining: null,
                    editLimit: null,
                    screenshotLimit: null,
                    previewLimit: null,
                });
                setExitOfferClaimed(false);
                setFirstGenerationTrialPromptShown(false);
            },
        );

        return () => unsub();
    }, [
        user?.uid,
        tierLimits.screenshotMonthly,
        tierLimits.previewMonthly,
        tierLimits.editMonthly,
        db,
        handleSessionExpired,
        snapshotRetryNonce,
    ]);

    // Simple accessors for UI
    const screenshotRemaining = credits.screenshotRemaining;
    const previewRemaining = credits.previewRemaining;
    const scanRemaining =
        screenshotRemaining !== null && previewRemaining !== null
            ? screenshotRemaining + previewRemaining
            : null;
    const editRemaining = credits.editRemaining;

    // Screenshot and preview spend from the same combined scan pool, so
    // both client gates check the combined balance, not one bucket.
    function canUseScanCredit(): boolean {
        if (freeFirstScanEligible === true) return true; // Option A free first scan
        if (scanRemaining === null) return true; // unlimited
        return scanRemaining > 0;
    }

    function canUseScreenshotCredit(): boolean {
        return canUseScanCredit();
    }

    function canUsePreviewCredit(): boolean {
        return canUseScanCredit();
    }

    // Client credit gates block before any API call, so the server
    // scan_failed never fires. Emit it here (consent gated inside
    // trackMixpanel: nothing fires before Accept).
    function trackScanCreditGateFailed(stage: string) {
        trackMixpanel("scan_failed", {
            surface: "dashboard",
            stage,
            trigger: stage,
            tier: userTier,
            plan: userTier,
        });
    }


    /* ───────── storage helpers ───────── */

    async function listAllDeep(root: StorageReference): Promise<StorageReference[]> { const out: StorageReference[] = []; async function walk(ref: StorageReference) { const l = await listAll(ref); out.push(...l.items); await Promise.all(l.prefixes.map(walk)); } await walk(root); return out; }

    async function listAllDeepSafe(root: StorageReference): Promise<StorageReference[]> {
        const out: StorageReference[] = [];

        async function walk(ref: StorageReference) {
            let l: any;
            try {
                l = await listAll(ref);
            } catch {
                return;
            }
            out.push(...(l?.items || []));
            await Promise.all((l?.prefixes || []).map(walk));
        }

        await walk(root);
        return out;
    }

    async function deleteTrackedUrlStorageArtifacts(userId: string, urlDoc: Partial<UrlDoc> & { id?: string }) {
        const urlHash = urlDoc.urlHash || (urlDoc.url ? hash64(urlDoc.url) : "");
        const prefix =
            urlDoc.screenshotsPrefix ||
            (urlHash ? `kloner-screenshots/${userId}/${urlHash}` : "");

        const paths = [
            typeof urlDoc.zipPath === "string" ? urlDoc.zipPath.trim() : "",
            ...(Array.isArray(urlDoc.screenshotPaths) ? urlDoc.screenshotPaths : []),
        ].filter((p): p is string => typeof p === "string" && !!p.trim()).map((p) => p.trim());

        const prefixes = prefix ? [prefix] : [];

        if (!paths.length && !prefixes.length) return;

        try {
            const csrf = await ensureSessionAndCsrf().catch(() => null);
            await fetch("/api/user-blob/delete", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    ...(csrf ? { "x-csrf": csrf } : {}),
                },
                credentials: "include",
                body: JSON.stringify({
                    paths,
                    prefixes,
                }),
            });
        } catch {
            // Best-effort cleanup only.
        }
    }

    async function purgeTrackedUrlData(userId: string, normalizedUrl: string) {
        const urlHash = hash64(normalizedUrl);
        const urlsCol = collection(db, "kloner_users", userId, "kloner_urls");
        const [byUrlSnap, byHashSnap] = await Promise.all([
            getDocs(query(urlsCol, where("url", "==", normalizedUrl))),
            getDocs(query(urlsCol, where("urlHash", "==", urlHash))),
        ]);

        const docsToDelete = new Map<string, (typeof byUrlSnap.docs)[number]>();
        for (const snap of [byUrlSnap, byHashSnap]) {
            for (const docSnap of snap.docs) {
                docsToDelete.set(docSnap.id, docSnap);
            }
        }

        if (docsToDelete.size === 0) {
            return false;
        }

        await Promise.allSettled(
            [...docsToDelete.values()].map(async (docSnap) => {
                const data = (docSnap.data() || {}) as UrlDoc;
                await deleteTrackedUrlStorageArtifacts(userId, { id: docSnap.id, ...data });
                await deleteDoc(docSnap.ref);
            })
        );

        setUrls((prev) => prev.filter((u) => normUrl(String(u?.url || "")) !== normUrl(normalizedUrl)));
        setUrlDocReloadNonce((n) => n + 1);
        return true;
    }

    async function loadShotsForDoc(
        u: FirebaseUser,
        targetUrl: string,
        data: UrlDoc
    ) {
        const prefix =
            data.screenshotsPrefix ||
            `kloner-screenshots/${u.uid}/${data.urlHash || hash64(targetUrl)}`;

        // Prefer explicit paths/keys from Firestore. Avoid Storage folder listing while queued.
        const screenshotPaths = Array.isArray(data.screenshotPaths)
            ? data.screenshotPaths.filter((p): p is string => typeof p === "string" && !!p)
            : [];

        const screenshotKeys = Array.isArray(data.screenshots)
            ? Array.from(
                new Set(
                    data.screenshots
                        .map((s: any) => (typeof s?.key === "string" ? s.key : ""))
                        .filter((k: string) => !!k)
                )
            )
            : [];

        const statusUi = normalizeUrlStatus(
            data.status,
            getUrlArtifactCount(data),
            data.updatedAt
        );

        if (isArchiveBackedUrlDoc(data)) {
            setShots([]);
            return;
        }

        let fileRefs: StorageReference[] = [];
        if (screenshotPaths.length > 0) {
            fileRefs = screenshotPaths.map((p) => sRef(storage, p));
        } else if (screenshotKeys.length > 0) {
            fileRefs = screenshotKeys.map((k) => sRef(storage, k));
        } else {
            // Only use legacy prefix listing for explicitly ready docs.
            // For queued/processing/error/stale/unknown, skip listing to avoid noisy
            // Firebase Storage 400s when no screenshot folder exists yet.
            if (statusUi !== "ready") {
                setShots([]);
                return;
            }

            // Legacy fallback (best-effort): older ready docs without paths/keys.
            fileRefs = await listAllDeepSafe(sRef(storage, prefix));
        }

        // NEW: build metadata index from Firestore screenshots[]
        const metaByKey = new Map<string, any>();
        if (Array.isArray(data.screenshots)) {
            for (const s of data.screenshots) {
                if (s && typeof s.key === "string") {
                    metaByKey.set(s.key, s);
                }
            }
        }

        const entries: Shot[] = (
            await Promise.all(
                fileRefs.map(async (r) => {
                    try {
                        const url = await getDownloadURL(r);
                        const name = r.name || r.fullPath.split("/").pop() || "image";

                        const meta = metaByKey.get(r.fullPath);

                        return {
                            path: r.fullPath,
                            url,
                            fileName: name,
                            snapshotId: meta?.snapshotId,
                            snapshotCreatedAt: meta?.snapshotCreatedAt,
                            sourceUrl: meta?.sourceUrl,
                            status: meta?.status,
                            bytes: meta?.bytes,
                        } as Shot;
                    } catch {
                        // If any single URL fails to resolve (rules / race / deleted object), just skip it.
                        return null;
                    }
                })
            )
        ).filter(Boolean) as Shot[];

        // keep your existing sort – newest first by filename
        entries.sort((a, b) =>
            a.fileName < b.fileName ? 1 : a.fileName > b.fileName ? -1 : 0
        );

        setShots(entries);
    }

    const openViewer = useCallback((i: number) => {
        setViewerIdx(i);
        setViewerOpen(true);
        try {
            document.documentElement.style.overflow = "hidden";
        } catch {
            // ignore
        }
    }, []);

    const closeViewer = useCallback(() => {
        setViewerOpen(false);
        try {
            document.documentElement.style.overflow = "";
        } catch {
            // ignore
        }
    }, []);

    const [checkoutBusy, setCheckoutBusy] = useState(false);


    const nextShot = useCallback(() => {
        if (!shots.length) return;
        setViewerIdx((i) => (i + 1) % shots.length);
    }, [shots.length]);

    const prevShot = useCallback(() => {
        if (!shots.length) return;
        setViewerIdx((i) => (i - 1 + shots.length) % shots.length);
    }, [shots.length]);

    useEffect(() => {
        if (!viewerOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") closeViewer();
            else if (e.key === "ArrowRight") nextShot();
            else if (e.key === "ArrowLeft") prevShot();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [viewerOpen, closeViewer, nextShot, prevShot]);

    const startHardLock = useCallback(
        (key: string, renderId?: string, ms = 60_000) => {
            const until = Date.now() + ms;
            setLockUntilByKey((m) => ({
                ...m,
                [key]: Math.max(m[key] || 0, until),
            }));
            if (renderId) {
                setLockUntilByRender((m) => ({
                    ...m,
                    [renderId]: Math.max(m[renderId] || 0, until),
                }));
            }
        },
        []
    );

    const pollTimer = useRef<ReturnType<typeof setInterval> | null>(
        null
    );
    const pollStopAt = useRef<number>(0);

    /* ───────── url + tier ───────── */

    const urlParam = search.get("u") || "";
    const autoQueueParam = (search.get("aq") || "").toLowerCase();
    const signupPaywallRequested = search.get("signupPaywall") === "1";
    const startParam = (search.get("start") || "").toLowerCase();
    const retryParam = (search.get("retry") || "").toLowerCase();
    const autoQueueRequested = autoQueueParam === "1" || autoQueueParam === "true";
    const startRequested = startParam === "1" || startParam === "true";
    const forceRetryRequested = retryParam === "1" || retryParam === "true";

    const targetUrl = useMemo(() => {
        const raw = urlParam;

        if (!raw) return "";

        let dec = raw;
        try {
            dec = decodeURIComponent(raw);
        } catch {
            dec = raw;
        }

        // Validate strictly: only public http(s) URLs with a real domain.
        const normalized = validateAndNormalizePublicHttpUrl(dec);
        return normalized ? normUrl(normalized) : "";
    }, [urlParam]);
    const currentTargetUrlRef = useRef(targetUrl);
    currentTargetUrlRef.current = targetUrl;
    const latestUrlScanIntentRef = useRef<{ url: string } | null>(null);
    // Error state is shared by parts of the dashboard, so never associate it with
    // a newly selected URL until that URL's document context has been reset.
    const urlErrorContextRef = useRef(targetUrl);

    useEffect(() => {
        if (!EARLY_GENERATION_PAYWALL_ENABLED || !signupPaywallRequested || !user?.uid) return;
        if (loading || userTier === "unknown") return;

        const hasTrialOrPaidAccess = hasSubscriptionAccess(billingState);
        if (hasTrialOrPaidAccess || freeFirstScanEligible !== false || signupPaywallShownRef.current) return;

        signupPaywallShownRef.current = true;
        setShowCreditsPaywall("early_generation");
    }, [billingState, freeFirstScanEligible, loading, signupPaywallRequested, user?.uid, userTier]);

    const startNextJsAppBuilder = useCallback(async (url: string) => {
        await handleCreateApp("url", undefined, url, {
            skipCookieConsent: true,
            generationFormat: "nextjs",
        });
    }, [handleCreateApp]);

    const startHtmlAppBuilder = useCallback(async (url: string) => {
        await handleCreateApp("url", undefined, url, {
            skipCookieConsent: true,
            generationFormat: "html",
        });
    }, [handleCreateApp]);

    const runNextJsGhostGeneration = useCallback(async (url: string) => {
        const pendingUrl = (url || "").trim();
        setNextJsGenerationPendingUrl(pendingUrl || null);

        try {
            await startNextJsAppBuilder(pendingUrl);
        } finally {
            setNextJsGenerationPendingUrl((current) => (current === pendingUrl ? null : current));
        }
    }, [startNextJsAppBuilder]);

    const runHtmlGhostGeneration = useCallback(async (url: string) => {
        const pendingUrl = (url || "").trim();
        setHtmlGenerationPendingUrl(pendingUrl || null);

        try {
            await startHtmlAppBuilder(pendingUrl);
        } finally {
            setHtmlGenerationPendingUrl((current) => (current === pendingUrl ? null : current));
        }
    }, [startHtmlAppBuilder]);

    // If someone deep-links an invalid URL, fail gracefully (no Firestore errors / snapshot retries).
    useEffect(() => {
        if (!urlParam) return;
        if (targetUrl) return;

        setErr("Please enter a valid public http(s) URL.");
        try {
            const url = new URL(window.location.href);
            url.searchParams.delete("u");
            url.searchParams.delete("start");
            const qs = url.searchParams.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch {
            // ignore
        }
    }, [urlParam, targetUrl, router]);

    const submitMiniUrl = useCallback(
        async (raw: string) => {
            const normalized = validateAndNormalizePublicHttpUrl(raw || "");
            const forceEarlyPaywall = isAdmin && devEarlyGenerationPaywallEnabled;
            const hasTrialOrPaidAccess = hasSubscriptionAccess(billingState);
            if (
                normalized &&
                (forceEarlyPaywall || (EARLY_GENERATION_PAYWALL_ENABLED && !hasTrialOrPaidAccess && freeFirstScanEligible === false))
            ) {
                setErr("");
                setInfo("");
                setWebsiteSubmissionPendingUrl(null);
                setUrlProcessingHandoff(null);
                setShowCreditsPaywall("early_generation");
                return false;
            }
            if (normalized) latestUrlScanIntentRef.current = { url: normUrl(normalized) };
            return submitDashboardUrlDraft({
                rawUrl: raw,
                canUseScreenshotCredit,
                canUsePreviewCredit,
                fetchImpl: fetch,
                push,
                setErr,
                setInfo,
                setShowCreditsPaywall,
                setWebsiteSubmissionPendingUrl,
                setDraftApps,
                setPendingDraftApps,
                isGenerationInFlight: (canonicalUrl: string) => urlGenerationInFlightRef.current === canonicalUrl,
                setGenerationInFlight: (canonicalUrl: string | null) => {
                    urlGenerationInFlightRef.current = canonicalUrl;
                },
                onProcessingSessionChange: setUrlProcessingHandoff,
                onDraftReady: async (draft) => {
                    await promoteDraftToAppRef.current?.({
                        ...draft,
                        skipPreviewCreditGate: true,
                    });
                },
                onProcessingError: (message, sourceUrl) => {
                    setUrlProcessingFailure({
                        message,
                        url: sourceUrl ? String(sourceUrl).trim() || null : null,
                        at: Date.now(),
                    });
                },
                onScanFailed: trackScanCreditGateFailed,
            });
        },
        [billingState, canUseScreenshotCredit, canUsePreviewCredit, devEarlyGenerationPaywallEnabled, fetch, isDev, isAdmin, push, setErr, setInfo, setPendingDraftApps, setDraftApps, setShowCreditsPaywall, setWebsiteSubmissionPendingUrl, setUrlProcessingHandoff, stripeStatus, userTier]
    );

    const submitMiniUrlWithDuplicateConfirm = useCallback(
        async (raw: string) => {
            const normalized = validateAndNormalizePublicHttpUrl(raw || "");
            if (normalized) {
                const canonical = normUrl(normalized);
                const hasMatchingDraft = draftApps.some((item) => {
                    const source = validateAndNormalizePublicHttpUrl(String(item?.sourceUrl || ""));
                    if (!source) return false;
                    return normUrl(source) === canonical;
                });

                if (hasMatchingDraft) {
                    const confirmed = await showConfirm(
                        "You already have a draft for this URL. Start another scan anyway?",
                        "URL already added",
                    );
                    if (!confirmed) return false;
                }
            }

            return submitMiniUrl(raw);
        },
        [draftApps, showConfirm, submitMiniUrl],
    );

    const promoteDraftToApp = useCallback(async (draft: {
        draftId: string;
        id: string;
        name: string;
        createdAt: any;
        sourceUrl?: string | null;
        skipPreviewCreditGate?: boolean;
    }) => {
        const draftKey = String(draft.draftId || draft.id || "").trim();
        if (!draftKey) return;
        if (draftPromotionInFlightRef.current[draftKey]) return;

        const rawUrl = draft.sourceUrl || targetUrl || "";
        const normalized = validateAndNormalizePublicHttpUrl(rawUrl);
        if (!normalized) {
            setErr("That saved URL looks invalid. Delete it from the list to continue.");
            return;
        }

        const hasTrialOrPaidAccess = hasSubscriptionAccess(billingState);
        if ((isAdmin && devEarlyGenerationPaywallEnabled) || (EARLY_GENERATION_PAYWALL_ENABLED && !hasTrialOrPaidAccess && freeFirstScanEligible === false)) {
            setShowCreditsPaywall("early_generation");
            return;
        }

        const inferredName = (() => {
            try {
                return new URL(normalized).hostname.replace(/^www\./, "") || draft.name || "Website";
            } catch {
                return draft.name || "Website";
            }
        })();

        const updateScanState = (patch: Partial<DraftPromotionScanState>) => {
            setDraftPromotionScanByDraftId((prev) => ({
                ...prev,
                [draftKey]: normalizeDraftPromotionScanState(draftKey, normalized, {
                    ...prev[draftKey],
                    ...patch,
                    draftId: draftKey,
                    sourceUrl: normalized,
                }),
            }));
            setUrlProcessingHandoff((current) => {
                if (!current || current.sourceUrl !== normalized) return current;
                return {
                    ...current,
                    appId: current.appId || draft.id || draftKey,
                    sourceUrl: normalized,
                    phase: patch.phase === "error" ? "error" : (current.phase === "ready" ? "ready" : "processing"),
                    errorMessage: patch.phase === "error"
                        ? patch.lastError || "Archive scan failed. Please try again."
                        : current.errorMessage,
                    phaseStartedAt: current.phaseStartedAt || Date.now(),
                };
            });
        };

        const clearScanState = () => {
            setDraftPromotionScanByDraftId((prev) => {
                if (!prev[draftKey]) return prev;
                const next = { ...prev };
                delete next[draftKey];
                return next;
            });
        };

        const persistReadyScanState = (snapshot: {
            status: string | null;
            zipPath: string | null;
            zipUrl: string | null;
            archiveHealth: any | null;
            warning: any | null;
            warningCode: string | null;
            warningMessage: string | null;
            warningAction: string | null;
            lastError: string | null;
            lastErrorCode: string | null;
            retry: boolean | null;
            crawlProgressStage: string | null;
            crawlProgressMessage: string | null;
            crawlProgressProgress: number | null;
        }) => {
            const nextPhase = Boolean(snapshot.archiveHealth?.needsRescan || snapshot.warningCode === "ARCHIVE_RESCAN_REQUIRED" || snapshot.status === "warning")
                ? "warning"
                : "ready";

            updateScanState({
                phase: nextPhase,
                status: snapshot.status,
                zipPath: snapshot.zipPath,
                zipUrl: snapshot.zipUrl,
                archiveHealth: snapshot.archiveHealth,
                warning: snapshot.warning,
                warningCode: snapshot.warningCode,
                warningMessage: snapshot.warningMessage,
                warningAction: snapshot.warningAction,
                lastError: snapshot.lastError,
                lastErrorCode: snapshot.lastErrorCode,
                retry: snapshot.retry,
                crawlProgressStage: snapshot.crawlProgressStage,
                crawlProgressMessage: snapshot.crawlProgressMessage,
                crawlProgressProgress: snapshot.crawlProgressProgress,
                updatedAt: Date.now(),
            });
            setUrlProcessingHandoff((current) => {
                if (!current || current.sourceUrl !== normalized) return current;
                return {
                    ...current,
                    appId: current.appId || draft.id || draftKey,
                    sourceUrl: normalized,
                    archiveZipUrl: snapshot.zipUrl ?? current.archiveZipUrl ?? null,
                    phase: nextPhase === "ready" ? "processing" : "error",
                    phaseStartedAt: current.phaseStartedAt || Date.now(),
                };
            });
        };

        const parseArchiveSnapshotFromUrlDoc = (urlDoc: any): {
            contractVersion: string | null;
            requestId: string | null;
            jobId: string | null;
            appId: string | null;
            uid: string | null;
            url: string | null;
            status: string | null;
            stage: string | null;
            progress: number | null;
            progressPercent: number | null;
            progressLabel: string | null;
            message: string | null;
            error: string | null;
            finished: boolean | null;
            zipPath: string | null;
            zipUrl: string | null;
            archiveHealth: any | null;
            warning: any | null;
            warningCode: string | null;
            warningMessage: string | null;
            warningAction: string | null;
            lastError: string | null;
            lastErrorCode: string | null;
            retry: boolean | null;
            crawlProgressStage: string | null;
            crawlProgressMessage: string | null;
            crawlProgressProgress: number | null;
            updatedAtMs: number | null;
        } => {
        const scanProgress = extractScanProgressUi(urlDoc);
        const status = scanProgress?.status || String(urlDoc.status || "").trim().toLowerCase() || null;
        const stage = scanProgress?.stage || String(urlDoc.stage || "").trim().toLowerCase() || null;
        const zipPath = String(urlDoc.zipPath || "").trim() || null;
        const zipUrl = String(urlDoc.zipUrl || "").trim() || null;
        const updatedAtMs = toTimestampMs(urlDoc.updatedAt);
        const archiveHealth = urlDoc.archiveHealth && typeof urlDoc.archiveHealth === "object" ? urlDoc.archiveHealth : null;
        const warning = urlDoc.warning && typeof urlDoc.warning === "object" ? urlDoc.warning : null;
            const warningCode = typeof urlDoc.warningCode === "string" && urlDoc.warningCode.trim() ? urlDoc.warningCode.trim() : (typeof archiveHealth?.warningCode === "string" ? archiveHealth.warningCode : null);
        const warningMessage = typeof urlDoc.warningMessage === "string" && urlDoc.warningMessage.trim() ? urlDoc.warningMessage.trim() : (typeof archiveHealth?.warningMessage === "string" ? archiveHealth.warningMessage : null);
        const warningAction = typeof urlDoc.warningAction === "string" && urlDoc.warningAction.trim() ? urlDoc.warningAction.trim() : (typeof archiveHealth?.warningAction === "string" ? archiveHealth.warningAction : null);
        const lastError = typeof urlDoc.lastError === "string" && urlDoc.lastError.trim() ? urlDoc.lastError.trim() : null;
        const lastErrorCode = typeof urlDoc.lastErrorCode === "string" && urlDoc.lastErrorCode.trim() ? urlDoc.lastErrorCode.trim() : null;
        const retry = typeof urlDoc.retry === "boolean" ? urlDoc.retry : null;
        const crawlProgress = urlDoc.crawlProgress && typeof urlDoc.crawlProgress === "object" ? urlDoc.crawlProgress : null;
        const crawlProgressStage =
            scanProgress?.stage ||
            (typeof crawlProgress?.stage === "string" && crawlProgress.stage.trim() ? crawlProgress.stage.trim() : null);
        const crawlProgressMessage =
            scanProgress?.progressLabel ||
            scanProgress?.message ||
            (typeof crawlProgress?.message === "string" && crawlProgress.message.trim() ? crawlProgress.message.trim() : null);
        const crawlProgressProgress =
            scanProgress?.progressPercent ??
            scanProgress?.progress ??
            (typeof crawlProgress?.progress === "number" && Number.isFinite(crawlProgress.progress) ? crawlProgress.progress : null);

        return {
            contractVersion: scanProgress?.contractVersion || String(urlDoc.contractVersion || "").trim() || null,
            requestId: scanProgress?.requestId || String(urlDoc.requestId || "").trim() || null,
            jobId: scanProgress?.jobId || String(urlDoc.jobId || "").trim() || null,
            appId: scanProgress?.appId || String(urlDoc.appId || "").trim() || null,
            uid: scanProgress?.uid || String(urlDoc.uid || "").trim() || null,
            url: scanProgress?.url || String(urlDoc.url || "").trim() || null,
            status,
            stage,
            progress: scanProgress?.progress ?? crawlProgressProgress ?? null,
            progressPercent: scanProgress?.progressPercent ?? crawlProgressProgress ?? null,
            progressLabel: scanProgress?.progressLabel || crawlProgressMessage || null,
            message: scanProgress?.message || crawlProgressMessage || null,
            error: scanProgress?.error || String(urlDoc.error || "").trim() || null,
            finished: typeof scanProgress?.finished === "boolean" ? scanProgress.finished : (typeof urlDoc.finished === "boolean" ? urlDoc.finished : null),
            zipPath,
            zipUrl,
                archiveHealth,
                warning,
                warningCode,
                warningMessage,
                warningAction,
                lastError,
                lastErrorCode,
                retry,
                crawlProgressStage,
                crawlProgressMessage,
                crawlProgressProgress,
                updatedAtMs,
            };
        };

        const readArchiveSnapshot = async (): Promise<{
            status: string | null;
            zipPath: string | null;
            zipUrl: string | null;
            archiveHealth: any | null;
            warning: any | null;
            warningCode: string | null;
            warningMessage: string | null;
            warningAction: string | null;
            lastError: string | null;
            lastErrorCode: string | null;
            retry: boolean | null;
            crawlProgressStage: string | null;
            crawlProgressMessage: string | null;
            crawlProgressProgress: number | null;
            updatedAtMs: number | null;
        } | null> => {
            const snapshot = await getDocs(query(
                collection(db, "kloner_users", user!.uid, "kloner_urls"),
                where("url", "==", normalized),
                limit(1),
            ));
            if (snapshot.empty) return null;
            const urlDoc = (snapshot.docs[0].data() || {}) as any;
            if (!matchesScanJob(urlDoc, activeUrlScanJobRef.current)) return null;
            return parseArchiveSnapshotFromUrlDoc(urlDoc);
        };

        const isReusableArchiveSnapshot = (snapshot: {
            status: string | null;
            zipPath: string | null;
            archiveHealth: any | null;
            warningCode: string | null;
            warningAction: string | null;
            updatedAtMs: number | null;
        } | null): boolean => {
            if (!snapshot?.zipPath) return false;
            const readyLikeStatus = snapshot.status === "ready" || snapshot.status === "warning";
            if (!readyLikeStatus) return false;

            const warningAction = String(snapshot.warningAction || "").trim().toLowerCase();
            const requiresRescan = Boolean(
                snapshot.archiveHealth?.needsRescan ||
                snapshot.warningCode === "ARCHIVE_RESCAN_REQUIRED" ||
                warningAction === "rescan"
            );
            return !requiresRescan;
        };

        const pollForArchiveReadiness = async (scanStartedAt: number): Promise<{
            status: string | null;
            zipPath: string | null;
            zipUrl: string | null;
            archiveHealth: any | null;
            warning: any | null;
            warningCode: string | null;
            warningMessage: string | null;
            warningAction: string | null;
            lastError: string | null;
            lastErrorCode: string | null;
            retry: boolean | null;
            crawlProgressStage: string | null;
            crawlProgressMessage: string | null;
            crawlProgressProgress: number | null;
            updatedAtMs: number | null;
        }> => {
            const startAt = Date.now();
            const timeoutMs = ARCHIVE_READINESS_WAIT_MS;
            const pollIntervalMs = 2_000;

            while (Date.now() - startAt < timeoutMs) {
                const snapshot = await getDocs(query(
                    collection(db, "kloner_users", user!.uid, "kloner_urls"),
                    where("url", "==", normalized),
                    limit(1),
                ));

                if (snapshot.empty) {
                    updateScanState({
                        phase: "scanning",
                        status: "queued",
                        crawlProgressMessage: "Scanning URL",
                        crawlProgressProgress: null,
                        updatedAt: Date.now(),
                    });
                    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
                    continue;
                }

                const urlDoc = (snapshot.docs[0].data() || {}) as any;
                if (!matchesScanJob(urlDoc, activeUrlScanJobRef.current)) {
                    updateScanState({
                        phase: "scanning",
                        status: "queued",
                        crawlProgressMessage: "Starting scan…",
                        crawlProgressProgress: 0,
                        updatedAt: Date.now(),
                    });
                    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
                    continue;
                }
                const nextSnapshot = parseArchiveSnapshotFromUrlDoc(urlDoc);
                // Completion can precede the HTTP response and the first poll.
                const isFreshTerminalReady = isArchiveReadyForScan(nextSnapshot, scanStartedAt);
                const isFreshTerminalError =
                    nextSnapshot.finished === true &&
                    nextSnapshot.status === "error";

                updateScanState({
                    phase: isFreshTerminalReady
                        ? "ready"
                        : "scanning",
                    status: nextSnapshot.status,
                    zipPath: nextSnapshot.zipPath,
                    zipUrl: nextSnapshot.zipUrl,
                    archiveHealth: nextSnapshot.archiveHealth,
                    warning: nextSnapshot.warning,
                    warningCode: nextSnapshot.warningCode,
                    warningMessage: nextSnapshot.warningMessage,
                    warningAction: nextSnapshot.warningAction,
                    lastError: nextSnapshot.lastError,
                    lastErrorCode: nextSnapshot.lastErrorCode,
                    retry: nextSnapshot.retry,
                    crawlProgressStage: nextSnapshot.crawlProgressStage,
                    crawlProgressMessage: nextSnapshot.crawlProgressMessage,
                    crawlProgressProgress: nextSnapshot.crawlProgressProgress,
                    updatedAt: Date.now(),
                });

                if (nextSnapshot.crawlProgressMessage) {
                    setInfo(nextSnapshot.crawlProgressMessage);
                }

                const isPendingStatus =
                    nextSnapshot.status === "in_progress" ||
                    nextSnapshot.status === "queued" ||
                    nextSnapshot.status === "pending" ||
                    nextSnapshot.status === "booting" ||
                    nextSnapshot.status === "processing";
                if (isFreshTerminalError) {
                    throw new Error(nextSnapshot.error || nextSnapshot.lastError || nextSnapshot.warningMessage || "Archive scan failed.");
                }

                if (isFreshTerminalReady) {
                    return nextSnapshot;
                }

                if (isPendingStatus || !nextSnapshot.zipPath) {
                    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
                    continue;
                }

                await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
            }

            // Reaching the browser's wait limit does not mean the scan has failed.
            throw new Error(ARCHIVE_READINESS_WAIT_MESSAGE);
        };

        if (!draft.skipPreviewCreditGate && !canUsePreviewCredit()) {
            trackScanCreditGateFailed("preview_credits_exhausted");
            setErr("");
            setInfo("");
            push("You have used all available scan credits for this month.", "warn");
            setShowCreditsPaywall("preview");
            return;
        }

        draftPromotionInFlightRef.current[draftKey] = true;
        setPendingDraftApps((prev) => ({ ...prev, [draftKey]: true }));
        setUrlProcessingHandoff((current) => ({
            appId: current?.appId || draft.id || draftKey,
            draftId: current?.draftId ?? draftKey,
            draftAppId: current?.draftAppId ?? draft.id,
            sourceUrl: normalized,
            archiveZipUrl: current?.archiveZipUrl ?? null,
            archiveZipBytes: current?.archiveZipBytes ?? null,
            phase: current?.phase === "error" ? "error" : "processing",
            phaseStartedAt: current?.phaseStartedAt || Date.now(),
        }));
        updateScanState({
            phase: "scanning",
            status: "queued",
            crawlProgressMessage: "Starting scan…",
            updatedAt: Date.now(),
        });

        try {
            await refreshUserTierNow();

            const csrf = await ensureSessionAndCsrf().catch(() => null);
            if (!csrf) {
                throw new Error("Your sign-in session is still loading. Please wait a moment and try the scan again.");
            }
            let archiveReady = await readArchiveSnapshot();
            // Set when the scan POST is accepted async (202); reported below
            // once the archive poll confirms the scan finished (card 200).
            let acceptedScanRequestId: string | null = null;

            if (!isReusableArchiveSnapshot(archiveReady)) {
                const scanStartedAt = Date.now();
                const generationAlreadyInFlight = urlGenerationInFlightRef.current === normalized;

                if (!generationAlreadyInFlight) {
                    urlGenerationInFlightRef.current = normalized;
                    try {
                        const generateRes = await fetch("/api/private/generate", {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                                ...(csrf ? { "x-csrf": csrf } : {}),
                            },
                            credentials: "include",
                            body: JSON.stringify({ url: normalized }),
                        });
                        const generatePayload: any = await generateRes.json().catch(() => ({}));
                        // A 202 means the scan is still running server-side, so the
                        // server-side Completed alert never fires for it. Remember
                        // the requestId so we can report completion below, once the
                        // archive poll confirms the scan finished (card 200).
                        acceptedScanRequestId =
                            generateRes.status === 202
                                ? (generateRes.headers.get("x-request-id") || "").trim() || null
                                : null;
                        if (acceptedScanRequestId) {
                            // Also remember it durably: if this flow is left
                            // before the poll below reports, a later mount can
                            // still report the completion (card 200).
                            rememberAsyncScanRequestId(normalized, acceptedScanRequestId);
                        }

                        if (!generateRes.ok && generateRes.status !== 202) {
                            const errorMessage =
                                String(generatePayload?.userMessage || generatePayload?.message || generatePayload?.error || "").trim() ||
                                `Failed to queue URL scan (HTTP ${generateRes.status})`;
                            updateScanState({
                                phase: "error",
                                status: "error",
                                lastError: errorMessage,
                                lastErrorCode: typeof generatePayload?.code === "string" ? generatePayload.code : String(generatePayload?.reason || generateRes.status),
                                retry: typeof generatePayload?.retryable === "boolean" ? generatePayload.retryable : null,
                                warningCode: typeof generatePayload?.warningCode === "string" ? generatePayload.warningCode : null,
                                warningMessage: typeof generatePayload?.warningMessage === "string" ? generatePayload.warningMessage : null,
                                warningAction: typeof generatePayload?.warningAction === "string" ? generatePayload.warningAction : null,
                                updatedAt: Date.now(),
                            });
                            throw new Error(errorMessage);
                        }
                    } finally {
                        urlGenerationInFlightRef.current = null;
                    }
                }

                archiveReady = await pollForArchiveReadiness(scanStartedAt);
            }

            if (acceptedScanRequestId) {
                reportAsyncScanCompleted(acceptedScanRequestId, normalized, csrf);
            } else {
                // The scan finished before this flow started (reused archive,
                // resumed queued scan), so no 202 was seen here. A requestId
                // remembered from the original async POST still earns its
                // Completed report now that the archive is ready (card 200).
                // The endpoint re-verifies ready server-side and dedupes, so
                // reporting here and again from the ready effect is harmless.
                const pendingRequestId = peekAsyncScanRequestId(normalized);
                if (pendingRequestId) reportAsyncScanCompleted(pendingRequestId, normalized, csrf);
            }

            if (!archiveReady) {
                throw new Error("Archive scan data was unavailable for this URL.");
            }

            persistReadyScanState(archiveReady);
            if (archiveReady.crawlProgressMessage) {
                setInfo(archiveReady.crawlProgressMessage);
            }

            const createResult = await handleCreateApp("url", undefined, normalized, {
                openAppBuilderImmediately: true,
                generationFormat: "html",
                draftDocId: draftKey,
                draftAppId: draft.id,
                draftCreatedAt: draft.createdAt,
                suppressPendingCreatedAppUi: true,
                zipPath: archiveReady.zipPath || undefined,
                zipUrl: archiveReady.zipUrl || undefined,
            });

            if (createResult === null) {
                // handleCreateApp already handles user-facing states (paywall, rescan required, validation errors).
                return;
            }

            const promotedAppId = String(createResult || "").trim();
            const nextSuppressed = {
                ...suppressedPromotedDraftsRef.current,
                [draftKey]: true,
            };
            if (draft.id) {
                nextSuppressed[String(draft.id || "").trim()] = true;
            }
            if (promotedAppId) {
                nextSuppressed[promotedAppId] = true;
            }
            suppressedPromotedDraftsRef.current = nextSuppressed;
            setSuppressedPromotedDrafts(nextSuppressed);
            setDraftApps((prev) =>
                prev.filter((item) => {
                    const itemDraftId = String(item.draftId || "").trim();
                    const itemId = String(item.id || "").trim();
                    return itemDraftId !== draftKey && itemId !== draftKey && itemId !== String(draft.id || "").trim() && itemId !== promotedAppId;
                })
            );
            setPendingCreatedApp((prev) => (prev && (prev.id === draft.id || prev.id === draftKey) ? null : prev));

            clearScanState();

            void (async () => {
                try {
                    await fetch("/api/private/kloner-draft", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            ...(csrf ? { "x-csrf": csrf } : {}),
                        },
                        credentials: "include",
                        body: JSON.stringify({
                            action: "delete",
                            draftId: draftKey,
                        }),
                    });
                } catch (err) {
                    console.warn("[drafts] failed to delete promoted draft", err);
                }
            })();
        } catch (error) {
            const message =
                error instanceof Error && error.message
                    ? error.message
                    : "Failed to create app. Please try again.";
            setErr(message);
            push(message, message === ARCHIVE_READINESS_WAIT_MESSAGE ? "warn" : "err");
            updateScanState({
                phase: "error",
                status: "error",
                lastError: message,
                updatedAt: Date.now(),
            });
        } finally {
            delete draftPromotionInFlightRef.current[draftKey];
            setPendingDraftApps((prev) => {
                const next = { ...prev };
                delete next[draftKey];
                return next;
            });
            setInfo((current) => current === "Starting scan…" ? "" : current);
        }

    }, [billingState, canUsePreviewCredit, db, devEarlyGenerationPaywallEnabled, handleCreateApp, isDev, isAdmin, push, refreshUserTierNow, setDraftPromotionScanByDraftId, setShowCreditsPaywall, showWebsiteExitOfferPaywall, stripeStatus, targetUrl, user?.uid, userTier]);

    useEffect(() => {
        promoteDraftToAppRef.current = promoteDraftToApp;
    }, [promoteDraftToApp]);

    const [urlMenuOpen, setUrlMenuOpen] = useState(false);
    const urlMenuRef = useRef<HTMLDivElement | null>(null);

    const [urlDocReloadNonce, setUrlDocReloadNonce] = useState(0);
    const startRequestedInFlightRef = useRef<string>("");
    const startRequestedEnqueueAttemptRef = useRef<string>("");
    // Tracks the startRequestKey for which /generate was successfully enqueued, used by the
    // polling fallback to know when it can stop retrying.
    const generateSucceededRef = useRef<string>("");
    // Tracks the startRequestKey for which /generate returned a server error, used to stop
    // polling from retrying after a real failure (as opposed to a missed race-condition fire).
    const generateAbortedRef = useRef<string>("");
    const [captureLockUrl, setCaptureLockUrl] = useState<string | null>(null);
    const captureLockStartedAtRef = useRef<number>(0);
    // Minimum wall-clock time (Date.now()) before the capture lock is auto-released on status
    // change. Ensures the queued/processing UI persists for at least 60s after /generate fires.
    const captureLockMinUntilRef = useRef<number>(0);
    const captureLockUrlRef = useRef<string | null>(null);
    const captureStatusRef = useRef<UrlStatusUi | null>(null);
    const targetUrlRef = useRef<string>("");
    const captureStallReportedForUrlRef = useRef<string>("");
    const captureStaleReportedForUrlRef = useRef<string>("");
    const captureBlockedFailureForUrlRef = useRef<string>("");
    const [captureTerminalFailureUrl, setCaptureTerminalFailureUrl] = useState<string>("");
    const [captureIssueDetails, setCaptureIssueDetails] = useState<string>("");
    const [activeUrlScanJob, setActiveUrlScanJob] = useState<ScanProgressUiState | null>(null);
    const activeUrlScanJobRef = useRef<ScanProgressUiState | null>(null);
    // Scans accepted async (202 from /api/private/generate) never get the
    // server-side Completed alert, so the dashboard reports them once the
    // Firestore URL document confirms the scan finished (card 200).
    const asyncAcceptedScanRequestIdsRef = useRef<Set<string>>(new Set());
    const asyncScanCompletedReportedRef = useRef<Set<string>>(new Set());
    const activeUrlScanJobIdentityKey = useMemo(() => {
        if (!activeUrlScanJob) return "";
        return [
            activeUrlScanJob.requestId || "",
            activeUrlScanJob.jobId || "",
            activeUrlScanJob.appId || "",
            activeUrlScanJob.uid || "",
            activeUrlScanJob.url || "",
        ].join("|");
    }, [activeUrlScanJob]);

    useEffect(() => {
        const matchesTarget = !activeUrlScanJob || scanSourceMatchesUrl(activeUrlScanJob, targetUrl);
        activeUrlScanJobRef.current = matchesTarget ? activeUrlScanJob : null;
        if (!matchesTarget) setActiveUrlScanJob(null);
    }, [activeUrlScanJob, targetUrl]);

    const markUrlCaptureTerminalError = useCallback(
        async (uid: string, rawUrl: string, lastError: string, nextStatus: "error" | "stale" = "error") => {
            try {
                const colRef = collection(db, "kloner_users", uid, "kloner_urls");
                const qy = query(colRef, where("url", "==", rawUrl));
                const latest = await getDocs(qy);
                await Promise.all(
                    latest.docs.map((d: any) =>
                        updateDoc(d.ref, {
                            status: nextStatus,
                            updatedAt: serverTimestamp(),
                            lastError,
                        } as any)
                    )
                );
                setUrlDocReloadNonce((n) => n + 1);
            } catch {
                // ignore Firestore sync failures; local UI will still show the error
            }
        },
        []
    );

    const clearStartQueryParam = useCallback(() => {
        try {
            const url = new URL(window.location.href);
            url.searchParams.delete("start");
            const qs = url.searchParams.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch {
            // ignore
        }
    }, [router]);

    const clearAutoQueuedUrlQueryParams = useCallback(() => {
        try {
            const url = new URL(window.location.href);
            url.searchParams.delete("u");
            url.searchParams.delete("aq");
            url.searchParams.delete("start");
            url.searchParams.delete("retry");
            url.searchParams.delete("signupPaywall");
            const qs = url.searchParams.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch {
            // ignore
        }
    }, [router]);

    const abortUrlGenerationFlow = useCallback(() => {
        const abortedUrl = websiteSubmissionPendingUrl || targetUrl || "";
        const normalizedAbortedUrl = abortedUrl ? normUrl(abortedUrl) : "";

        if (abortedUrl) {
            generateAbortedRef.current = `${user?.uid || ""}:${abortedUrl}`;
            captureStallReportedForUrlRef.current = normalizedAbortedUrl;
            captureStaleReportedForUrlRef.current = normalizedAbortedUrl;
        }

        startRequestedInFlightRef.current = "";
        startRequestedEnqueueAttemptRef.current = "";
        generateSucceededRef.current = "";
        pendingUrlGenerationAppIdRef.current = null;
        urlGenerationInFlightRef.current = null;

        captureLockMinUntilRef.current = 0;
        captureLockStartedAtRef.current = 0;
        setCaptureLockUrl(null);
        setCaptureTerminalFailureUrl("");
        setCaptureIssueDetails("");
        setCaptureIssueNotice("");
        setActiveUrlScanJob(null);
        setUrlProcessingFailure(null);
        setUrlProcessingHandoff(null);
        setWebsiteSubmissionPendingUrl(null);
        setPendingCreatedApp(null);
        setHideCaptureQueueStatus(false);
        suppressUrlProcessingFailureRef.current = false;
        setErr("");
        setInfo("");
        clearAutoQueuedUrlQueryParams();
    }, [
        clearAutoQueuedUrlQueryParams,
        targetUrl,
        user?.uid,
        websiteSubmissionPendingUrl,
    ]);

    const hasRecentAutoQueuedRun = useCallback((runKey: string): boolean => {
        if (typeof window === "undefined") return false;
        try {
            const now = Date.now();
            const raw = window.sessionStorage.getItem(AUTOQUEUE_DEDUPE_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            const next: Record<string, number> = {};

            for (const [key, at] of Object.entries(parsed || {})) {
                if (typeof at === "number" && now - at < AUTOQUEUE_DEDUPE_TTL_MS) {
                    next[key] = at;
                }
            }

            window.sessionStorage.setItem(AUTOQUEUE_DEDUPE_STORAGE_KEY, JSON.stringify(next));
            return typeof next[runKey] === "number";
        } catch {
            return false;
        }
    }, []);

    const markRecentAutoQueuedRun = useCallback((runKey: string): void => {
        if (typeof window === "undefined") return;
        try {
            const now = Date.now();
            const raw = window.sessionStorage.getItem(AUTOQUEUE_DEDUPE_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            const next: Record<string, number> = {};

            for (const [key, at] of Object.entries(parsed || {})) {
                if (typeof at === "number" && now - at < AUTOQUEUE_DEDUPE_TTL_MS) {
                    next[key] = at;
                }
            }

            next[runKey] = now;
            window.sessionStorage.setItem(AUTOQUEUE_DEDUPE_STORAGE_KEY, JSON.stringify(next));
        } catch {
            // ignore storage failures
        }
    }, []);

    const hasConsumedAutoQueuedRun = useCallback((runKey: string): boolean => {
        if (typeof window === "undefined") return false;
        try {
            const now = Date.now();
            const raw = window.sessionStorage.getItem(AUTOQUEUE_CONSUMED_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            const next: Record<string, number> = {};

            for (const [key, at] of Object.entries(parsed || {})) {
                if (typeof at === "number" && now - at < AUTOQUEUE_CONSUMED_TTL_MS) {
                    next[key] = at;
                }
            }

            window.sessionStorage.setItem(AUTOQUEUE_CONSUMED_STORAGE_KEY, JSON.stringify(next));
            return typeof next[runKey] === "number";
        } catch {
            return false;
        }
    }, []);

    const markConsumedAutoQueuedRun = useCallback((runKey: string): void => {
        if (typeof window === "undefined") return;
        try {
            const now = Date.now();
            const raw = window.sessionStorage.getItem(AUTOQUEUE_CONSUMED_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            const next: Record<string, number> = {};

            for (const [key, at] of Object.entries(parsed || {})) {
                if (typeof at === "number" && now - at < AUTOQUEUE_CONSUMED_TTL_MS) {
                    next[key] = at;
                }
            }

            next[runKey] = now;
            window.sessionStorage.setItem(AUTOQUEUE_CONSUMED_STORAGE_KEY, JSON.stringify(next));
        } catch {
            // ignore storage failures
        }
    }, []);

    const clearUrlScanQueuedState = useCallback((rawUrl: string, message: string) => {
        const normalized = normUrl(rawUrl);
        generateAbortedRef.current = `${user?.uid || ""}:${rawUrl}`;
        captureStallReportedForUrlRef.current = normalized;
        captureStaleReportedForUrlRef.current = normalized;
        captureLockMinUntilRef.current = 0;
        captureLockStartedAtRef.current = 0;
        setCaptureTerminalFailureUrl(normalized);
        setCaptureLockUrl(null);
        setCaptureIssueNotice("");
        setErr(message);
        try {
            const url = new URL(window.location.href);
            url.searchParams.delete("start");
            url.searchParams.delete("retry");
            const qs = url.searchParams.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch {
            // ignore
        }
    }, [router, user?.uid]);

    const shouldSendFrontendTimeoutAlert = useCallback((action: string, rawUrl: string) => {
        try {
            const normalizedUrl = normUrl(rawUrl);
            if (!normalizedUrl) return true;

            const dedupeAction = (() => {
                const a = String(action || "").trim().toLowerCase();
                if (a === "url_capture_stalled" || a === "url_capture_stale") {
                    return "url_capture_timeout_or_stale";
                }
                return a || "unknown_action";
            })();

            const now = Date.now();
            const cacheRaw = window.sessionStorage.getItem(FRONTEND_TIMEOUT_DEDUPE_STORAGE_KEY);
            const cache = cacheRaw ? JSON.parse(cacheRaw) : {};
            const next: Record<string, number> = {};
            for (const [key, at] of Object.entries(cache)) {
                if (typeof at === "number" && now - at < FRONTEND_TIMEOUT_DEDUPE_TTL_MS) {
                    next[key] = at;
                }
            }

            const dedupeKey = `${dedupeAction}:${normalizedUrl}`;
            if (typeof next[dedupeKey] === "number") {
                window.sessionStorage.setItem(FRONTEND_TIMEOUT_DEDUPE_STORAGE_KEY, JSON.stringify(next));
                return false;
            }

            next[dedupeKey] = now;
            window.sessionStorage.setItem(FRONTEND_TIMEOUT_DEDUPE_STORAGE_KEY, JSON.stringify(next));
            return true;
        } catch {
            // If storage is unavailable, fail open so alerts still work.
            return true;
        }
    }, []);

    const enqueueUrlScanRef = useRef<((
        rawUrl: string,
        options?: { forceRetry?: boolean; clearStartParam?: boolean },
    ) => Promise<boolean>) | null>(null);

    const enqueueUrlScan = useCallback(
        async (
            rawUrl: string,
            options?: {
                forceRetry?: boolean;
                clearStartParam?: boolean;
            },
        ): Promise<boolean> => {
            if (!user) return false;

            const target = validateAndNormalizePublicHttpUrl(rawUrl || "");
            if (!target) {
                setErr("Please enter a valid public http(s) URL.");
                setInfo("");
                return false;
            }

            const hasTrialOrPaidAccess = hasSubscriptionAccess(billingState);
            if ((isAdmin && devEarlyGenerationPaywallEnabled) || (EARLY_GENERATION_PAYWALL_ENABLED && !hasTrialOrPaidAccess && freeFirstScanEligible === false)) {
                setErr("");
                setInfo("");
                setShowCreditsPaywall("early_generation");
                return false;
            }

            if (!canUseScreenshotCredit()) {
                setErr("");
                setInfo("");
                setShowCreditsPaywall(stripeStatus === "trialing" ? "trial_snapshot" : "screenshot");
                return false;
            }

            const forceRetry = !!options?.forceRetry;
            const shouldClearStartParam = options?.clearStartParam !== false;
            const startRequestKey = `${user.uid}:${target}`;

            if (startRequestedEnqueueAttemptRef.current === startRequestKey) {
                return false;
            }

            if (generateSucceededRef.current === startRequestKey && !forceRetry) {
                if (shouldClearStartParam) clearStartQueryParam();
                return false;
            }

            if (startRequestedInFlightRef.current === startRequestKey && !forceRetry) {
                return false;
            }
            latestUrlScanIntentRef.current = { url: normUrl(target) };
            startRequestedInFlightRef.current = startRequestKey;
            startRequestedEnqueueAttemptRef.current = startRequestKey;

            setCaptureLockUrl(target);
            captureLockStartedAtRef.current = Date.now();
            captureLockMinUntilRef.current = Date.now();
            captureStallReportedForUrlRef.current = "";
            captureStaleReportedForUrlRef.current = "";
            setCaptureTerminalFailureUrl("");
            setUrlGenerationHealthWarning(null);
            setErr("");
            const pendingLocalRequestId = `pending:${startRequestKey}:${Date.now()}`;
            setActiveUrlScanJob({
                contractVersion: "v2",
                requestId: pendingLocalRequestId,
                jobId: null,
                appId: null,
                uid: user.uid,
                url: target,
                status: "starting",
                stage: "starting",
                progress: 0,
                progressPercent: 0,
                progressLabel: "Starting scan…",
                message: "Starting scan…",
                error: null,
                finished: false,
            });
            clearCaptureStalledAlertSent(normUrl(target));
            if (shouldClearStartParam) clearStartQueryParam();

            let cancelled = false;
            let shouldMarkHandled = false;

            void (async () => {
                try {
                    const csrf = await ensureSessionAndCsrf().catch(() => null);
                    if (!csrf) {
                        throw new Error("Your sign-in session is still loading. Please wait a moment and try the scan again.");
                    }

                    const colRef = collection(db, "kloner_users", user.uid, "kloner_urls");
                    const qy = query(colRef, where("url", "==", target));
                    const snap = await getDocs(qy);
                    if (cancelled) return;

                    if (snap.empty) {
                        const urlHash = hash64(target);
                        await addDoc(colRef, {
                            url: target,
                            urlHash,
                            createdAt: serverTimestamp(),
                            updatedAt: serverTimestamp(),
                            status: "queued",
                            screenshotsPrefix: `kloner-screenshots/${user.uid}/${urlHash}`,
                            screenshotPaths: [],
                        } as UrlDoc);

                        setUrlDocReloadNonce((n) => n + 1);

                        setUrls((prev) => {
                            if (prev.some((u) => normUrl(u.url) === normUrl(target))) return prev;
                            return [{ id: `local_${hash64(target)}`, url: target, urlHash: hash64(target) } as any, ...prev].slice(0, 50);
                        });
                    } else {
                        const existingDoc = snap.docs[0];
                        const existingData = (existingDoc.data() || {}) as UrlDoc;
                        const canonicalTarget = normUrl(target);

                        setUrls((prev) => {
                            const deduped = prev.filter((u) => normUrl(String(u?.url || "")) !== canonicalTarget);
                            return [{ id: existingDoc.id, ...(existingData as any) }, ...deduped].slice(0, 50);
                        });

                        const existingShotCount =
                            (Array.isArray(existingData?.screenshotPaths) ? existingData.screenshotPaths.length : 0) +
                            (Array.isArray(existingData?.screenshots) ? existingData.screenshots.length : 0);
                        const existingStatusUi = normalizeUrlStatus(
                            existingData?.status,
                            existingShotCount,
                            existingData?.updatedAt,
                            (existingData as any)?.lastError,
                        );

                        const hasExistingScanContext =
                            existingStatusUi === "ready" ||
                            existingStatusUi === "queued" ||
                            existingStatusUi === "processing";

                        if (hasExistingScanContext && !forceRetry) {
                            // Allow duplicate scans to proceed without deleting the existing URL data.
                            setUrls((prev) => {
                                if (prev.some((u) => normUrl(u.url) === normUrl(target))) return prev;
                                return [{ id: existingDoc.id, ...(existingData as any) }, ...prev].slice(0, 50);
                            });
                        }
                    }

                    startRequestedEnqueueAttemptRef.current = startRequestKey;
                    captureBlockedFailureForUrlRef.current = "";
                    const res = await fetch("/api/private/generate", {
                        method: "POST",
                        headers: { "content-type": "application/json", "x-csrf": csrf },
                        credentials: "include",
                        body: JSON.stringify({ url: target }),
                    });
                        const payload: any = await res.clone().json().catch(() => ({} as any));
                        shouldMarkHandled = res.ok;
                        if (res.status === 402 && payload?.paywallRequired === true && payload?.code === "EARLY_GENERATION_PAYWALL_REQUIRED") {
                            clearUrlScanQueuedState(target, "");
                            setShowCreditsPaywall("early_generation");
                            setActiveUrlScanJob(null);
                            return;
                        }
                        if (isArchiveSizeLimitPaywallResponse(res.status, payload)) {
                            const paywallMessage = String(
                                payload?.error || "This website is too large for the Free plan.",
                            ).trim();
                            clearUrlScanQueuedState(target, paywallMessage);
                            setShowCreditsPaywall("archive_size");
                            setActiveUrlScanJob(null);
                            return;
                        }
                        if (res.status === 202) {
                            // The scan is still running server-side, so the
                            // server-side Completed alert never fires for it.
                            // Remember the requestId so the ready effect below
                            // can report completion once (card 200).
                            const acceptedRequestId = (res.headers.get("x-request-id") || "").trim();
                            if (acceptedRequestId) {
                                asyncAcceptedScanRequestIdsRef.current.add(acceptedRequestId);
                                // Also remember it durably: a reload or a
                                // navigation before the ready effect runs
                                // must not lose the report (card 200).
                                rememberAsyncScanRequestId(target, acceptedRequestId);
                            }
                        }
                        if (res.ok) {
                            const backendRequestId = typeof payload?.requestId === "string" && payload.requestId.trim()
                                ? payload.requestId.trim()
                                : pendingLocalRequestId;
                            const backendJobId = typeof payload?.jobId === "string" && payload.jobId.trim()
                                ? payload.jobId.trim()
                                : null;
                            // POST /generate is enqueue-only. Ignore any progress-like fields here so
                            // the popup cannot jump to Ready before polling confirms the backend state.
                            setActiveUrlScanJob({
                                contractVersion: "v2",
                                requestId: backendRequestId,
                                jobId: backendJobId,
                                appId: typeof payload?.appId === "string" ? payload.appId : target,
                                uid: typeof payload?.uid === "string" ? payload.uid : user.uid,
                                url: typeof payload?.url === "string" ? payload.url : target,
                                status: "starting",
                                stage: "starting",
                                progress: 0,
                                progressPercent: 0,
                                progressLabel: "Starting scan…",
                                message: "Starting scan…",
                                error: null,
                                finished: false,
                            });
                            generateSucceededRef.current = startRequestKey;
                            setCaptureTerminalFailureUrl("");
                            setHideCaptureQueueStatus(false);
                        captureLockMinUntilRef.current = Date.now();
                        setCaptureLockUrl(target);
                        captureLockStartedAtRef.current = Date.now();
                        setInfo((current) => current || "Starting scan…");
                    }

                    if (cancelled) return;

                    if (!res.ok) {
                        setActiveUrlScanJob(null);
                        generateAbortedRef.current = startRequestKey;
                        setCaptureTerminalFailureUrl(normUrl(target));
                        const creditLimitResponse = isScreenshotCreditLimitResponse(res.status, payload);

                        const serverError =
                            (typeof payload?.error === "string" && payload.error.trim())
                                ? payload.error.trim()
                                : "";
                        const backendReason = String(payload?.reason || payload?.code || payload?.warningMessage || payload?.warningAction || "").trim();
                        setCaptureIssueDetails(
                            [
                                `Backend returned HTTP ${res.status}${serverError ? `: ${serverError}` : ""}.`,
                                "Test the URL in a private or incognito browser tab and make sure it loads without login, captcha, geo-blocking, or a redirect to a different domain.",
                                "If the page works in a browser but not here, the site is likely blocking automated capture.",
                            ].join(" "),
                        );
                        const backendCode = String(payload?.code || payload?.backendCode || "").toUpperCase();
                        const looksBlocked = isBlockedUrlScanSignal(serverError, backendReason, payload?.message, payload?.details) || /blocked the snapshot request|site blocked|blocked/i.test(serverError);
                        const looksCrossDomainRedirect =
                            res.status === 422 ||
                            backendCode === "CROSS_DOMAIN_REDIRECT" ||
                            /redirect(ed)? to a different domain|cross.?domain redirect/i.test(serverError);
                        const uiError =
                            creditLimitResponse
                                ? "Monthly scan limit reached for your plan."
                                : res.status === 502
                                    ? "This URL failed to process. Please try again."
                                    : "Sorry, we were not able to process this URL. Please ensure it is accessible before trying again.";
                        clearUrlScanQueuedState(target, uiError);
                        if (looksBlocked) {
                            captureBlockedFailureForUrlRef.current = normUrl(target);
                            setUrlGenerationHealthWarning({
                                url: target,
                                generationFormat: "nextjs",
                                blocking: true,
                                code: backendCode || String(payload?.code || "BLOCKED_URL").toUpperCase(),
                                message: serverError || backendReason || "This domain is blocked for site cloning. Please use a different URL.",
                                details: payload?.details || backendReason || serverError || null,
                                action: null,
                                retryable: false,
                                warnings: [{
                                    code: backendCode || String(payload?.code || "BLOCKED_URL").toUpperCase(),
                                    message: serverError || backendReason || "This domain is blocked for site cloning. Please use a different URL.",
                                    severity: "error",
                                    rescanRecommended: false,
                                }],
                            });
                        }
                        captureLockMinUntilRef.current = 0;
                        setCaptureLockUrl(null);
                        captureLockStartedAtRef.current = 0;

                        const nextUiError =
                            creditLimitResponse
                                ? uiError
                                : looksCrossDomainRedirect
                                    ? "This URL redirected to a different domain and was stopped for safety. Please use the final destination URL directly."
                                    : looksBlocked
                                        ? (serverError || backendReason || "This domain is blocked for site cloning. Please use a different URL.")
                                        : (serverError || uiError);
                        if (nextUiError !== uiError) {
                            setErr(nextUiError);
                        }
                        if (looksBlocked) {
                            setCaptureIssueNotice(`Domain blocked: ${target}. Please use a different URL.`);
                        }
                        if (creditLimitResponse) {
                            setShowCreditsPaywall(stripeStatus === "trialing" ? "trial_snapshot" : "screenshot");
                        }
                        setActiveUrlScanJob(null);

                        void markUrlCaptureTerminalError(
                            user.uid,
                            target,
                            looksCrossDomainRedirect
                                ? "cross_domain_redirect"
                                : looksBlocked
                                    ? "snapshot_blocked"
                                    : (serverError || `generate_http_${res.status}`),
                            "error",
                        );

                        void (async () => {
                            if (res.status === 409 || looksCrossDomainRedirect) return;
                            if (!shouldSendFrontendTimeoutAlert("url_capture_enqueue_failed", target)) return;
                            try {
                                await fetch("/api/internal/observability/frontend-timeout", {
                                    method: "POST",
                                    headers: {
                                        "content-type": "application/json",
                                        ...(csrf ? { "x-csrf": csrf } : {}),
                                    },
                                    credentials: "include",
                                    body: JSON.stringify({
                                        action: "url_capture_enqueue_failed",
                                        route: "/dashboard/view",
                                        service: "dashboard-view",
                                        statusCode: res.status,
                                        status: "enqueue_failed",
                                        message: `Failed to queue URL capture for ${target} (HTTP ${res.status}).`,
                                        previewUrl: target,
                                        tags: ["url-capture", "enqueue", "frontend", "error"],
                                    }),
                                });
                            } catch {
                                // ignore telemetry failures
                            }
                        })();
                    }
                } catch (e: any) {
                    generateAbortedRef.current = startRequestKey;
                    setActiveUrlScanJob(null);
                    setCaptureTerminalFailureUrl(normUrl(target));
                    setCaptureIssueDetails("The request failed before the backend could return a response. Please try again.");
                    setInfo("");
                    if (shouldClearStartParam) clearStartQueryParam();
                    if (!cancelled) setErr("This URL failed to process. Please ensure it is accessible before retrying.");
                    captureLockMinUntilRef.current = 0;
                    setCaptureLockUrl(null);
                    captureLockStartedAtRef.current = 0;

                    void markUrlCaptureTerminalError(
                        user.uid,
                        target,
                        "generate_request_failed",
                        "error",
                    );
                } finally {
                    if (!cancelled && shouldMarkHandled) {
                        if (shouldClearStartParam) clearStartQueryParam();
                    }

                    if (startRequestedInFlightRef.current === startRequestKey) {
                        startRequestedInFlightRef.current = "";
                    }
                    if (startRequestedEnqueueAttemptRef.current === startRequestKey) {
                        startRequestedEnqueueAttemptRef.current = "";
                    }
                }
            })();

            return true;
        },
        [
            canUseScreenshotCredit,
            clearStartQueryParam,
            db,
            devEarlyGenerationPaywallEnabled,
            isDev,
            isAdmin,
            push,
            setErr,
            setInfo,
            user,
            setShowCreditsPaywall,
            shouldSendFrontendTimeoutAlert,
            billingState,
            stripeStatus,
            userTier,
        ],
    );

    useEffect(() => {
        enqueueUrlScanRef.current = enqueueUrlScan;
    }, [enqueueUrlScan]);

    const autoQueuedDraftRunRef = useRef<string>("");

    // When a URL is entered from the mini-dashboard entry panel (or deep-linked with start=1),
    // ensure the UrlDoc exists and queue the screenshot capture job. The existing loader stages
    // in this page will then take over (docData + shots + groupedShots + preview generation).
    useEffect(() => {
        const nonRetryAutoQueue = (autoQueueRequested || startRequested) && !forceRetryRequested;
        if (!targetUrl) return;
        if (!nonRetryAutoQueue && !(startRequested && forceRetryRequested)) return;
        if (isDev && !devEarlyGenerationPaywallLoaded) return;

        // Run only after initial URL/doc loading settles so this path mirrors user-driven dashboard clone.
        if (nonRetryAutoQueue && (loading || draftAppsLoading)) return;
        if (nonRetryAutoQueue && userTier === "unknown") return;

        const hasTrialOrPaidAccess = hasSubscriptionAccess(billingState);
        if (nonRetryAutoQueue && EARLY_GENERATION_PAYWALL_ENABLED && signupPaywallRequested && !hasTrialOrPaidAccess) {
            if (!signupPaywallShownRef.current) {
                signupPaywallShownRef.current = true;
                setShowCreditsPaywall("early_generation");
            }
            return;
        }

        // Non-retry deep links should behave exactly like clicking the dashboard Queue button:
        // create the draft via submitMiniUrl, then clear query params so refresh won't re-run.
        if (nonRetryAutoQueue) {
            if (!user?.uid) return;
            const runKey = `${user.uid}:${targetUrl}`;
            if (hasConsumedAutoQueuedRun(runKey)) {
                clearAutoQueuedUrlQueryParams();
                return;
            }
            if (autoQueuedDraftRunRef.current === runKey) return;
            if (hasRecentAutoQueuedRun(runKey)) {
                markConsumedAutoQueuedRun(runKey);
                clearAutoQueuedUrlQueryParams();
                return;
            }
            autoQueuedDraftRunRef.current = runKey;
            markRecentAutoQueuedRun(runKey);
            markConsumedAutoQueuedRun(runKey);

            // Defensive cleanup for any legacy synthetic pending URL card state.
            setPendingCreatedApp((prev) => {
                if (!prev) return prev;
                return String(prev.id || "").startsWith("pending-url-") ? null : prev;
            });

            void (async () => {
                try {
                    await submitMiniUrl(targetUrl);
                } finally {
                    clearAutoQueuedUrlQueryParams();
                }
            })();
            return;
        }

        void enqueueUrlScan(targetUrl, {
            forceRetry: forceRetryRequested,
            clearStartParam: true,
        });
    }, [
        autoQueueRequested,
        clearAutoQueuedUrlQueryParams,
        draftAppsLoading,
        devEarlyGenerationPaywallLoaded,
        enqueueUrlScan,
        forceRetryRequested,
        hasRecentAutoQueuedRun,
        hasConsumedAutoQueuedRun,
        loading,
        isDev,
        markRecentAutoQueuedRun,
        markConsumedAutoQueuedRun,
        startRequested,
        submitMiniUrl,
        billingState,
        stripeStatus,
        signupPaywallRequested,
        targetUrl,
        userTier,
        user?.uid,
    ]);

    const startLockRequested = !!startRequested && !!targetUrl && !err;

    const shotMetaCount = useMemo(() => {
        if (!docData) return 0;
        return getUrlArtifactCount(docData);
    }, [docData]);

    const activeUrlStatus = useMemo<UrlStatusUi | null>(() => {
        const currentJob = scanSourceMatchesUrl(activeUrlScanJob, targetUrl) ? activeUrlScanJob : null;
        const sourceCandidate: any = scanSourceMatchesUrl(docData, targetUrl) && docData
            ? {
                status: docData.status,
                screenshotPaths: docData.screenshotPaths,
                screenshots: docData.screenshots,
                archiveMode: docData.archiveMode,
                zipPath: docData.zipPath,
                zipUrl: docData.zipUrl,
                zipPageCount: docData.zipPageCount,
                updatedAt: docData.updatedAt,
                lastError: (docData as any)?.lastError,
                requestId: (docData as any)?.requestId || null,
                jobId: (docData as any)?.jobId || null,
                appId: (docData as any)?.appId || null,
                uid: (docData as any)?.uid || null,
                url: (docData as any)?.url || activeUrlDoc?.url || null,
            }
            : currentJob || null;

        if (!sourceCandidate) return null;

        const source = matchesScanJob(sourceCandidate, currentJob) ? sourceCandidate : currentJob || sourceCandidate;
        return normalizeUrlStatus(source?.status, shotMetaCount, source?.updatedAt, source?.lastError);
    }, [docData, shotMetaCount, activeUrlScanJob, targetUrl]);

    const lockMatches = useMemo(() => {
        return !!targetUrl && (startLockRequested || captureLockUrl === targetUrl);
    }, [targetUrl, startLockRequested, captureLockUrl]);

    const hasAbortedStartForTarget = useMemo(() => {
        if (!user || !targetUrl) return false;
        return generateAbortedRef.current === `${user.uid}:${targetUrl}`;
    }, [user?.uid, targetUrl, err]);

    const captureStatus = useMemo<UrlStatusUi | null>(() => {
        const normalizedTarget = targetUrl ? normUrl(targetUrl) : "";
        if (normalizedTarget && captureTerminalFailureUrl === normalizedTarget) {
            if (activeUrlStatus === "ready") return activeUrlStatus;
            return "error";
        }

        if (hasAbortedStartForTarget) {
            if (activeUrlStatus === "ready") return activeUrlStatus;
            if (activeUrlStatus === "error" || activeUrlStatus === "stale") return activeUrlStatus;
            return err ? "error" : "stale";
        }

        // If we are in an in-flight capture, don't let an "unknown" doc status remove the UX lock.
        if (lockMatches) {
            const stable = activeUrlStatus;
            const startedAt = captureLockStartedAtRef.current || 0;
            const selectedUpdatedAtMs = toTimestampMs(docData?.updatedAt);
            const isFreshUpdate = selectedUpdatedAtMs !== null && startedAt > 0 && selectedUpdatedAtMs >= startedAt;

            // When a fresh scan was explicitly requested (start=1), an old "stale" or "error" doc
            // should not surface as an error immediately — treat it as "queued" until the new
            // /generate call either succeeds or fails.
            if (startRequested && !err && !hasAbortedStartForTarget) {
                if (stable === "stale" || stable === "error") return "queued";
                if (stable === "ready" && !isFreshUpdate) return shotMetaCount > 0 ? "processing" : "queued";
            }

            if (stable === "ready" || stable === "error" || stable === "stale") return stable;
            if (stable === "queued" || stable === "processing") return stable;

            // Infer from screenshot metadata: once any screenshot key/path exists, we're processing.
            return shotMetaCount > 0 ? "processing" : "queued";
        }

        return activeUrlStatus;
    }, [
        activeUrlStatus,
        hasAbortedStartForTarget,
        lockMatches,
        shotMetaCount,
        startRequested,
        err,
        targetUrl,
        captureTerminalFailureUrl,
    ]);

    const cancelQueuedCapture = useCallback(() => {
        if (!user || !targetUrl) return;

        const normalized = normUrl(targetUrl);
        generateAbortedRef.current = `${user.uid}:${targetUrl}`;
        captureStallReportedForUrlRef.current = normalized;
        captureLockMinUntilRef.current = 0;
        setCaptureLockUrl(null);
        captureLockStartedAtRef.current = 0;
        setCaptureTerminalFailureUrl(normalized);
        setHideCaptureQueueStatus(true);
        setCaptureIssueNotice("Capture cancelled after waiting too long.");
        setInfo("");
        setErr("");
        push("Cancelled stuck website generation. You can try again now.", "warn");
        clearStartQueryParam();

        void markUrlCaptureTerminalError(
            user.uid,
            targetUrl,
            "cancelled_after_timeout",
            "stale",
        );
    }, [clearStartQueryParam, markUrlCaptureTerminalError, targetUrl, user]);

    // Only lock generation controls while this frontend session owns an active capture flow.
    // A stale Firestore queued/processing status alone should not freeze the dashboard after refresh.
    const captureLocked =
        !err &&
        !hasAbortedStartForTarget &&
        lockMatches &&
        (captureStatus === "queued" || captureStatus === "processing");

    const showQueuedScanStatus =
        !hideCaptureQueueStatus &&
        !!targetUrl &&
        !err &&
        (captureStatus === "queued" ||
            captureStatus === "processing" ||
            (startRequested && forceRetryRequested));
    const retryRescanPending = !!targetUrl && startRequested && forceRetryRequested;
    const hasActiveUrlGeneration = Boolean(
        createWebsitePlusBusy ||
            websiteSubmitBusy ||
            captureLocked ||
            showQueuedScanStatus,
    );

    useEffect(() => {
        const currentTarget = targetUrl ? normUrl(targetUrl) : "";
        if (urlErrorContextRef.current !== currentTarget) return;

        const activeUrlFlow =
            createWebsitePlusBusy ||
            websiteSubmitBusy ||
            captureLocked ||
            showQueuedScanStatus ||
            Boolean(urlProcessingHandoff);

        if (activeUrlFlow) {
            if (!err) {
                setUrlProcessingFailure(null);
            }
            return;
        }

        if (suppressUrlProcessingFailureRef.current) {
            if (!err) suppressUrlProcessingFailureRef.current = false;
            return;
        }

        if (!err) return;

        const relevantUrl =
            pendingCreatedApp?.sourceUrl ||
            websiteSubmissionPendingUrl ||
            targetUrl ||
            null;

        setUrlProcessingFailure((current) => {
            if (current && current.message === err && current.url === relevantUrl) return current;
            return {
                message: err,
                url: relevantUrl ? String(relevantUrl).trim() || null : null,
                at: Date.now(),
            };
        });
    }, [
        captureLocked,
        createWebsitePlusBusy,
        err,
        pendingCreatedApp,
        showQueuedScanStatus,
        targetUrl,
        websiteSubmissionPendingUrl,
        websiteSubmitBusy,
        urlProcessingHandoff,
    ]);

    useEffect(() => {
        if (!hasActiveUrlGeneration) return;

        const confirmLeaveMessage =
            "A URL generation job is still in progress. Are you sure you want to leave this page?";

        const onBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = "";
        };

        const onDocumentClickCapture = (event: MouseEvent) => {
            const target = event.target as Element | null;
            if (!target) return;

            const anchor = target.closest("a[href]") as HTMLAnchorElement | null;
            if (!anchor) return;
            if (anchor.hasAttribute("download")) return;
            if (anchor.target && anchor.target.toLowerCase() === "_blank") return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

            let nextUrl: URL;
            try {
                nextUrl = new URL(anchor.href, window.location.href);
            } catch {
                return;
            }

            const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
            const nextPath = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
            if (nextPath === currentPath) return;

            if (window.confirm(confirmLeaveMessage)) return;

            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
        };

        window.addEventListener("beforeunload", onBeforeUnload);
        document.addEventListener("click", onDocumentClickCapture, true);

        return () => {
            window.removeEventListener("beforeunload", onBeforeUnload);
            document.removeEventListener("click", onDocumentClickCapture, true);
        };
    }, [hasActiveUrlGeneration]);

    useEffect(() => {
        if (!websiteSubmissionPendingUrl) return;
        if (isAppCreationPending) {
            setWebsiteSubmissionPendingUrl(null);
            return;
        }
        if (captureLocked || startRequested || captureStatus === "queued" || captureStatus === "processing") {
            setWebsiteSubmissionPendingUrl(null);
        }
    }, [websiteSubmissionPendingUrl, isAppCreationPending, captureLocked, startRequested, captureStatus]);

    useEffect(() => {
        if (!err) return;
        if (captureStatus !== "error" && captureStatus !== "stale") return;
        if (!/not able to process this url|url failed to process|couldn't finish capturing this url/i.test(err)) {
            return;
        }

        setCaptureIssueNotice("");
        setHideCaptureQueueStatus(false);
    }, [err, captureStatus]);

    useEffect(() => {
        // Avoid carrying a prior URL's scan-issue notice into a newly selected URL.
        setCaptureIssueNotice("");
        setHideCaptureQueueStatus(false);
    }, [targetUrl]);

    useEffect(() => {
        if (captureStatus === "queued" || captureStatus === "processing") {
            setCaptureIssueNotice("");
        }
    }, [captureStatus]);

    useEffect(() => {
        // Re-enable queued/processing inline status only when a fresh scan is actively in flight.
        if (!hideCaptureQueueStatus) return;
        if (lockMatches && (captureStatus === "queued" || captureStatus === "processing") && !err) {
            setHideCaptureQueueStatus(false);
        }
    }, [hideCaptureQueueStatus, lockMatches, captureStatus, err]);

    useEffect(() => {
        captureLockUrlRef.current = captureLockUrl;
    }, [captureLockUrl]);

    useEffect(() => {
        captureStatusRef.current = captureStatus;
    }, [captureStatus]);

    useEffect(() => {
        targetUrlRef.current = targetUrl;
    }, [targetUrl]);

    // Reset polling state whenever the user or target URL changes so a new attempt
    // starts fresh with no stale succeeded/count/aborted values from a prior request.
    useEffect(() => {
        generateSucceededRef.current = "";
        generateAbortedRef.current = "";
    }, [user, targetUrl]);

    useEffect(() => {
        if (!captureLockUrl) return;
        if (!targetUrl || captureLockUrl !== targetUrl) return;

        if (err) {
            // Hard failure — release lock immediately regardless of min-until.
            captureLockMinUntilRef.current = 0;
            setCaptureLockUrl(null);
            captureLockStartedAtRef.current = 0;
            return;
        }

        if (captureStatus && captureStatus !== "queued" && captureStatus !== "processing") {
            const remaining = captureLockMinUntilRef.current - Date.now();
            if (remaining > 0) {
                // Release as soon as authoritative scan state is terminal.
                const t = setTimeout(() => {
                    captureLockMinUntilRef.current = 0;
                    setCaptureLockUrl(null);
                    captureLockStartedAtRef.current = 0;
                }, remaining);
                return () => window.clearTimeout(t);
            }
            captureLockMinUntilRef.current = 0;
            setCaptureLockUrl(null);
            captureLockStartedAtRef.current = 0;
        }
    }, [captureLockUrl, targetUrl, captureStatus, err]);

    // An async (202-accepted) scan never passes through the proxy's success
    // path, so its Completed alert never fires. Report it once, here, when
    // the Firestore URL document confirms the scan finished (card 200).
    // Sync scans are unaffected: their requestId never enters the accepted
    // set, and the endpoint dedupes by requestId server-side as well.
    useEffect(() => {
        if (!targetUrl || captureStatus !== "ready") return;
        const requestId = String((docData as any)?.requestId || "").trim();
        if (!requestId) return;
        // In-memory only covers a 202 seen by this mount. A requestId
        // remembered durably covers a reload, a navigation, or a scan that
        // was accepted before this mount started (card 200).
        const wasAcceptedHere = asyncAcceptedScanRequestIdsRef.current.has(requestId);
        const wasAcceptedBefore = peekAsyncScanRequestId(targetUrl) === requestId;
        if (!wasAcceptedHere && !wasAcceptedBefore) return;
        if (asyncScanCompletedReportedRef.current.has(requestId)) return;
        asyncScanCompletedReportedRef.current.add(requestId);
        asyncAcceptedScanRequestIdsRef.current.delete(requestId);
        void (async () => {
            try {
                const csrf = await ensureSessionAndCsrf().catch(() => null);
                reportAsyncScanCompleted(requestId, targetUrl, csrf);
            } catch {
                // Observability must never break the dashboard.
            }
        })();
    }, [captureStatus, docData, targetUrl, ensureSessionAndCsrf]);

    useEffect(() => {
        if (!targetUrl) return;
        if (err) return;
        if (captureStatus !== "queued" && captureStatus !== "processing") return;

        const normalizedUrl = normUrl(targetUrl);
        if (captureStallReportedForUrlRef.current === normalizedUrl) return;
        if (hasCaptureStalledAlertBeenSent(normalizedUrl)) return;

        const updatedAtMs = (() => {
            const raw = (docData as any)?.updatedAt;
            if (typeof raw?.toMillis === "function") return raw.toMillis();
            const parsed = Date.parse(raw || "");
            return Number.isFinite(parsed) ? parsed : null;
        })();

        const startedAt = captureLockStartedAtRef.current || updatedAtMs || Date.now();
        const elapsed = Date.now() - startedAt;
        const remaining = Math.max(0, CAPTURE_STALL_TIMEOUT_MS - elapsed);

        const timeoutId = window.setTimeout(() => {
            const currentTarget = targetUrlRef.current;
            const currentStatus = captureStatusRef.current;
            if (!currentTarget) return;
            if (currentStatus !== "queued" && currentStatus !== "processing") return;

            const normalizedUrl = normUrl(currentTarget);
            if (captureStallReportedForUrlRef.current === normalizedUrl) return;
            captureStallReportedForUrlRef.current = normalizedUrl;
            markCaptureStalledAlertSent(normalizedUrl);
            setCaptureTerminalFailureUrl(normalizedUrl);

            setCaptureLockUrl(null);
            captureLockStartedAtRef.current = 0;
            setInfo("");
            if (!shouldSendFrontendTimeoutAlert("url_capture_stalled", currentTarget)) return;
            setErr(ARCHIVE_READINESS_WAIT_MESSAGE);

            void (async () => {
                try {
                    const csrf = await ensureSessionAndCsrf().catch(() => null);
                    await fetch("/api/internal/observability/frontend-timeout", {
                        method: "POST",
                        headers: {
                            "content-type": "application/json",
                            ...(csrf ? { "x-csrf": csrf } : {}),
                        },
                        credentials: "include",
                        body: JSON.stringify({
                            action: "url_capture_stalled",
                            alertKey: `url_capture_stalled:${normalizedUrl}`,
                            route: "/dashboard/view",
                            service: "dashboard-view",
                            statusCode: 504,
                            status: "queued_timeout",
                            message: "URL capture stayed queued/processing for more than 10 minutes without confirmed completion.",
                            previewUrl: currentTarget,
                            ageMs: Date.now() - startedAt,
                            tags: ["url-capture", "queue", "timeout", "frontend"],
                        }),
                    });
                } catch {
                    // ignore telemetry failures
                }
            })();
        }, remaining);

        return () => window.clearTimeout(timeoutId);
    }, [targetUrl, captureStatus, err, docData, shouldSendFrontendTimeoutAlert]);

    useEffect(() => {
        if (!targetUrl) return;
        if (captureStatus !== "stale") return;
        // Don't fire while a fresh scan is actively being started — the doc status is stale from
        // a prior run and will be overwritten once /generate kicks off.
        if (startRequested && !err) return;

        const normalizedUrl = normUrl(targetUrl);
        if (captureBlockedFailureForUrlRef.current === normalizedUrl) return;
        if (captureStaleReportedForUrlRef.current === normalizedUrl) return;
        if (hasCaptureStaleAlertBeenSent(normalizedUrl)) return;
        captureStaleReportedForUrlRef.current = normalizedUrl;
        markCaptureStaleAlertSent(normalizedUrl);
        setCaptureTerminalFailureUrl(normalizedUrl);

        if (!shouldSendFrontendTimeoutAlert("url_capture_stale", targetUrl)) return;

        if (!err) {
            setInfo("");
            setErr("We couldn't finish capturing this URL. Please re-enter the URL above and try again.");
        }

        void (async () => {
            try {
                const csrf = await ensureSessionAndCsrf().catch(() => null);
                await fetch("/api/internal/observability/frontend-timeout", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        ...(csrf ? { "x-csrf": csrf } : {}),
                    },
                    credentials: "include",
                    body: JSON.stringify({
                        action: "url_capture_stale",
                        alertKey: `url_capture_stale:${normalizedUrl}`,
                        route: "/dashboard/view",
                        service: "dashboard-view",
                        statusCode: 504,
                        status: "stale",
                        message: `URL capture for ${targetUrl} entered stale state before completion.`,
                        code: "URL_CAPTURE_STALE",
                        requestId: scanSourceMatchesUrl(docData, targetUrl) ? (docData as any)?.requestId : undefined,
                        backend: scanSourceMatchesUrl(docData, targetUrl) ? {
                            status: docData?.status,
                            code: (docData as any)?.lastErrorCode,
                            message: (docData as any)?.lastError,
                            requestId: (docData as any)?.requestId,
                            jobId: (docData as any)?.jobId,
                        } : {},
                        previewUrl: targetUrl,
                        tags: ["url-capture", "stale", "frontend"],
                    }),
                });
            } catch {
                // ignore telemetry failures
            }
        })();
    }, [targetUrl, captureStatus, err, startRequested, shouldSendFrontendTimeoutAlert, docData]);

    useEffect(() => {
        const rawTarget = targetUrl || "";
        if (!rawTarget) return;

        const normalizedUrl = normUrl(rawTarget);
        if (urlErrorContextRef.current !== normalizedUrl) return;
        const hasCompetingScanIntent = () => {
            const latestIntent = latestUrlScanIntentRef.current;
            return Boolean(
                latestIntent &&
                latestIntent.url !== normalizedUrl,
            );
        };
        if (normUrl(currentTargetUrlRef.current) !== normalizedUrl || hasCompetingScanIntent()) return;
        const failureMatchesTarget = Boolean(
            urlProcessingFailure?.url && normUrl(urlProcessingFailure.url) === normalizedUrl,
        );
        const handoffMatchesTarget = Boolean(
            urlProcessingHandoff?.sourceUrl && normUrl(urlProcessingHandoff.sourceUrl) === normalizedUrl,
        );

        // A scan can be accepted by /generate and fail later while the browser
        // polls the Firestore URL document. That terminal failure never passes
        // through the proxy's HTTP error handler, so report it from here.
        const doc = (scanSourceMatchesUrl(docData, rawTarget) ? docData : {}) as any;
        const scanJob = (scanSourceMatchesUrl(activeUrlScanJob, rawTarget) ? activeUrlScanJob : {}) as any;
        const terminalError = captureStatus === "error" && (
            doc.status === "error" || doc.status === "stale" ||
            scanJob.status === "error" || scanJob.status === "stale" ||
            captureTerminalFailureUrl === normalizedUrl
        );
        const handoffError = Boolean(
            (failureMatchesTarget && urlProcessingFailure?.message) ||
            (handoffMatchesTarget && urlProcessingHandoff?.phase === "error" && urlProcessingHandoff.errorMessage),
        );
        if (!terminalError && !handoffError) return;

        // Do not report the old error state while a fresh scan is being queued.
        if (terminalError && startRequested && !err) return;

        const editorFailure = Boolean(handoffMatchesTarget && urlProcessingHandoff?.errorCode?.startsWith("EDITOR_"));
        const alertAction = editorFailure ? "url_editor_navigation_error" : "url_capture_terminal_error";
        const planRestriction = /EARLY_GENERATION_PAYWALL_REQUIRED|Start your free trial before (?:scanning|generating)|Please upgrade before scanning/i.test([
            doc.lastErrorCode,
            doc.lastError,
            doc.error,
            scanJob.error,
            failureMatchesTarget ? urlProcessingFailure?.message : null,
            handoffMatchesTarget ? urlProcessingHandoff?.errorMessage : null,
        ].map((value) => String(value || "")).join(" "));
        if (planRestriction) {
            setErr("");
            setUrlProcessingFailure(null);
            setUrlProcessingHandoff(null);
            setShowCreditsPaywall("early_generation");
            return;
        }
        if (!normalizedUrl || !shouldSendFrontendTimeoutAlert(alertAction, normalizedUrl)) return;

        // The previous selection can remain in React state for one render, or
        // arrive late from an unsubscribed asynchronous Firestore callback.
        if (terminalError && !handoffError && !doc.url && !scanJob.url) return;
        const genericMessages = new Set([
            "something went wrong. please rescan the url and try again.",
            "something went wrong while generating this url. please retry.",
        ]);
        const diagnosticMessage = [
            editorFailure ? urlProcessingHandoff?.errorMessage : null,
            doc.lastError,
            doc.error,
            scanJob.error,
            doc.warningMessage,
            failureMatchesTarget ? urlProcessingFailure?.message : null,
            handoffMatchesTarget && urlProcessingHandoff?.phase === "error" ? urlProcessingHandoff.errorMessage : null,
        ]
            .map((value) => String(value || "").trim())
            .find((value) => value && !genericMessages.has(value.toLowerCase())) || "";
        const requestId = String(doc.requestId || scanJob.requestId || "").trim();
        const jobId = String(doc.jobId || scanJob.jobId || "").trim();
        const code = String((editorFailure ? urlProcessingHandoff?.errorCode : doc.lastErrorCode) || "").trim();
        const stage = String(doc.stage || scanJob.stage || "").trim();
        const message = diagnosticMessage || [
            "URL capture reached a terminal error without a backend diagnostic.",
            `captureStatus=${captureStatus || "unknown"}`,
            doc.status ? `docStatus=${doc.status}` : "",
            stage ? `stage=${stage}` : "",
            code ? `code=${code}` : "",
            requestId ? `requestId=${requestId}` : "",
            jobId ? `jobId=${jobId}` : "",
        ].filter(Boolean).join("; ");

        void (async () => {
            try {
                const csrf = await ensureSessionAndCsrf().catch(() => null);
                // The user may switch domains or start another scan while session
                // setup is pending. Revalidate before reporting this captured error.
                if (normUrl(currentTargetUrlRef.current) !== normalizedUrl || hasCompetingScanIntent()) return;
                await fetch("/api/internal/observability/frontend-timeout", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        ...(csrf ? { "x-csrf": csrf } : {}),
                    },
                    credentials: "include",
                    body: JSON.stringify({
                        action: editorFailure ? "url_editor_navigation_error" : "url_capture_terminal_error",
                        alertKey: `${editorFailure ? "url_editor_navigation_error" : "url_capture_terminal_error"}:${normalizedUrl}`,
                        appId: editorFailure ? urlProcessingHandoff?.appId : undefined,
                        route: "/dashboard/view",
                        service: "dashboard-view",
                        statusCode: 502,
                        status: terminalError ? "error" : "processing_error",
                        message: `${editorFailure ? "Editor opening failed" : "URL capture failed"} for ${rawTarget}: ${message}`,
                        previewUrl: rawTarget,
                        code: code || "URL_CAPTURE_TERMINAL_ERROR",
                        requestId: requestId || undefined,
                        jobId: jobId || undefined,
                        backend: {
                            status: doc.status || null,
                            uiStage: stage || null,
                            code: editorFailure ? doc.lastErrorCode || null : code || null,
                            message: editorFailure ? doc.lastError || null : diagnosticMessage || null,
                            requestId: requestId || null,
                            jobId: jobId || null,
                        },
                        tags: ["url-capture", "url-scan", "terminal-error", "frontend"],
                    }),
                });
            } catch {
                // Observability must never interfere with the user's error UI.
            }
        })();
    }, [activeUrlScanJob, captureStatus, captureTerminalFailureUrl, docData, ensureSessionAndCsrf, shouldSendFrontendTimeoutAlert, startRequested, targetUrl, urlProcessingFailure, urlProcessingHandoff?.phase, urlProcessingHandoff?.errorCode, urlProcessingHandoff?.appId, urlProcessingHandoff?.errorMessage, urlProcessingHandoff?.sourceUrl]);

    useEffect(() => {
        const normalizedUrl = targetUrl ? normUrl(targetUrl) : "";
        if (!normalizedUrl) return;
        if (captureStatus === "stale") return;
        clearCaptureStaleAlertSent(normalizedUrl);
    }, [targetUrl, captureStatus]);

    useEffect(() => {
        const normalizedUrl = targetUrl ? normUrl(targetUrl) : "";
        if (!normalizedUrl) return;
        if (captureStatus === "queued" || captureStatus === "processing") return;
        clearCaptureStalledAlertSent(normalizedUrl);
    }, [targetUrl, captureStatus]);

    useEffect(() => {
        // Avoid stale/duplicate legacy notifications after capture finishes (e.g. during hot reload).
        if (
            info !== "Queued snapshot job…" &&
            info !== "Queued scan… "
        ) {
            return;
        }
        if (!captureStatus) return;
        if (captureStatus === "queued" || captureStatus === "processing") return;
        setInfo("");
    }, [info, captureStatus]);

    const capturePrevStatusRef = useRef<UrlStatusUi | null>(null);
    const captureSuccessShownForUrlRef = useRef<string>("");
    useEffect(() => {
        function onDocClick(e: MouseEvent) {
            if (!urlMenuRef.current) return;
            if (!urlMenuRef.current.contains(e.target as Node)) {
                setUrlMenuOpen(false);
            }
        }
        document.addEventListener("click", onDocClick);
        return () => document.removeEventListener("click", onDocClick);
    }, []);

    const activeUrlDoc = useMemo(() => {
        return pickActiveUrlDoc(urls, activeUrlScanJob, targetUrl);
    }, [urls, targetUrl, activeUrlScanJob, activeUrlScanJobIdentityKey]);

    const orderedUrls = useMemo(() => {
        // Keep invalid URLs visible in the menu so they can be deleted.
        if (!urls.length) return [];
        if (!activeUrlDoc) return urls;
        const rest = urls.filter((u) => u.id !== activeUrlDoc.id);
        return [activeUrlDoc, ...rest];
    }, [urls, activeUrlDoc]);

    const activeUrlStatusUi = useMemo<UrlStatusUi | null>(() => {
        if (!activeUrlDoc) return null;

        const normalizedActive = validateAndNormalizePublicHttpUrl(String(activeUrlDoc?.url || ""));
        const activeCanonical = normalizedActive ? normUrl(normalizedActive) : "";
        const targetCanonical = targetUrl ? normUrl(targetUrl) : "";
        const isSelectedTarget = !!activeCanonical && !!targetCanonical && activeCanonical === targetCanonical;

        const sourceCandidate: any = isSelectedTarget && docData
            ? {
                status: docData.status,
                screenshotPaths: docData.screenshotPaths,
                screenshots: docData.screenshots,
                archiveMode: docData.archiveMode,
                zipPath: docData.zipPath,
                zipUrl: docData.zipUrl,
                zipPageCount: docData.zipPageCount,
                updatedAt: docData.updatedAt,
                lastError: (docData as any)?.lastError,
            }
            : activeUrlDoc;
        const source = matchesScanJob(sourceCandidate, activeUrlScanJob) ? sourceCandidate : activeUrlScanJob || sourceCandidate;

        const shotCount = getUrlArtifactCount(source);
        const sourceProgress = extractScanProgressUi(source);

        let statusUi = normalizeUrlStatus(source?.status, shotCount, source?.updatedAt, source?.lastError);
        if (statusUi === "ready" && !isTerminalReadyScanProgress(sourceProgress)) {
            statusUi = shotCount > 0 ? "processing" : "queued";
        }
        if (isSelectedTarget && startRequested && !err && (statusUi === "error" || statusUi === "stale")) {
            statusUi = shotCount > 0 ? "processing" : "queued";
        }
        if (activeCanonical && captureTerminalFailureUrl === activeCanonical && statusUi !== "ready") {
            statusUi = "error";
        }
        return statusUi;
    }, [activeUrlDoc, targetUrl, docData, captureTerminalFailureUrl, startRequested, err, activeUrlScanJob]);

    const activeUrlBackendWarning = useMemo(() => {
        if (!activeUrlDoc && !activeUrlScanJob) return null;

        const normalizedActive = validateAndNormalizePublicHttpUrl(String(activeUrlDoc?.url || ""));
        const activeCanonical = normalizedActive ? normUrl(normalizedActive) : "";
        const targetCanonical = targetUrl ? normUrl(targetUrl) : "";
        const isSelectedTarget = !!activeCanonical && !!targetCanonical && activeCanonical === targetCanonical;

        const sourceCandidate: any = isSelectedTarget && docData
            ? {
                ...activeUrlDoc,
                ...docData,
            }
            : (activeUrlDoc || activeUrlScanJob || null);
        if (!sourceCandidate) return null;
        const source = matchesScanJob(sourceCandidate, activeUrlScanJob) ? sourceCandidate : activeUrlScanJob || sourceCandidate;

        return extractUrlRescanWarning(source);
    }, [activeUrlDoc, targetUrl, docData, activeUrlScanJob]);

    const activeUrlCannotGenerate =
        activeUrlStatusUi === "error" ||
        activeUrlStatusUi === "stale" ||
        Boolean(activeUrlBackendWarning?.blocking) ||
        Boolean(
            urlGenerationHealthWarning?.blocking &&
            validateAndNormalizePublicHttpUrl(urlGenerationHealthWarning.url || "") &&
            targetUrl &&
            normUrl(validateAndNormalizePublicHttpUrl(urlGenerationHealthWarning.url || "") as string) === normUrl(targetUrl)
        );

    const activeUrlIssueHref = useMemo(() => {
        const normalized = validateAndNormalizePublicHttpUrl(String(activeUrlDoc?.url || ""));
        return normalized ? normUrl(normalized) : "";
    }, [activeUrlDoc?.url]);

    const localUrlGenerationBlockingWarning = useMemo(() => {
        if (!urlGenerationHealthWarning?.blocking) return null;
        const normalized = validateAndNormalizePublicHttpUrl(String(urlGenerationHealthWarning.url || ""));
        const warningCanonical = normalized ? normUrl(normalized) : "";
        const targetCanonical = targetUrl ? normUrl(targetUrl) : "";
        if (!warningCanonical || !targetCanonical || warningCanonical !== targetCanonical) return null;

        return {
            blocking: true,
            code: urlGenerationHealthWarning.code,
            message: urlGenerationHealthWarning.message || "The scan is incomplete or stale. Rescan before generating to avoid bad output.",
            details: urlGenerationHealthWarning.details,
            action: urlGenerationHealthWarning.action,
            retryable: urlGenerationHealthWarning.retryable,
        };
    }, [targetUrl, urlGenerationHealthWarning]);

    const activeUrlRescanWarning = activeUrlBackendWarning || localUrlGenerationBlockingWarning;
    useEffect(() => {
        if (!pendingCreatedApp || pendingCreatedApp.completed) return;
        if (!activeUrlDoc?.url || !pendingCreatedApp.sourceUrl) return;
        const activeUrlNormalized = validateAndNormalizePublicHttpUrl(String(activeUrlDoc.url || ""));
        const sourceUrlNormalized = validateAndNormalizePublicHttpUrl(String(pendingCreatedApp.sourceUrl || ""));
        if (!activeUrlNormalized || !sourceUrlNormalized) return;
        if (normUrl(activeUrlNormalized) !== normUrl(sourceUrlNormalized)) return;
        if (!isArchiveBackedUrlDoc(activeUrlDoc)) return;

        setPendingCreatedApp((prev) => {
            if (!prev || prev.completed) return prev;
            return {
                ...prev,
                completed: true,
            };
        });
    }, [activeUrlDoc?.url, pendingCreatedApp, pendingCreatedApp?.sourceUrl, pendingCreatedApp?.completed]);

    const activeUrlIssueIsBlocked = Boolean(
        (() => {
            const blockedText = [
                activeUrlRescanWarning?.blocking ? "blocking" : "",
                activeUrlRescanWarning?.code,
                activeUrlRescanWarning?.message,
                activeUrlRescanWarning?.action,
                activeUrlRescanWarning?.details,
            ]
                .map((part) => String(part || "").trim())
                .filter(Boolean)
                .join(" ")
                .toLowerCase();

            return Boolean(
                blockedText && (
                    blockedText.includes("domain blocked") ||
                    blockedText.includes("blocked for site cloning") ||
                    blockedText.includes("blocked the snapshot request") ||
                    blockedText.includes("blacklist") ||
                    blockedText.includes("site blocked") ||
                    blockedText.includes("not allowed") ||
                    /blocked|blacklist|forbidden/i.test(activeUrlRescanWarning?.code || "")
                )
            );
        })()
    );

    const retryCooldownUntil = activeUrlIssueHref ? (retryBackoffByUrl[activeUrlIssueHref]?.until ?? 0) : 0;

    useEffect(() => {
        if (retryCooldownUntil <= Date.now()) return;
        const intervalId = window.setInterval(() => {
            setRetryCooldownTick(Date.now());
        }, 1000);
        return () => window.clearInterval(intervalId);
    }, [retryCooldownUntil]);

    const showActiveUrlIssueWarning =
        activeUrlCannotGenerate &&
        !!activeUrlIssueHref &&
        !startRequested &&
        captureLockUrl !== targetUrl &&
        (Boolean(activeUrlRescanWarning?.blocking) || captureTerminalFailureUrl === activeUrlIssueHref) &&
        dismissedUrlIssueCanonical !== activeUrlIssueHref &&
        !hasUrlIssueBeenDismissed(activeUrlIssueHref);
    const retryCooldownActive = retryCooldownUntil > Date.now();
    const retryCooldownRemainingMs = retryCooldownActive ? Math.max(0, retryCooldownUntil - retryCooldownTick) : 0;
    const retryLabel = retryCooldownActive
        ? `Retry in ${formatRetryDelayLabel(retryCooldownRemainingMs)}`
        : "Retry";
    const activeUrlIssueDetails = useMemo(() => {
        if (!showActiveUrlIssueWarning) return null;

        const issueCode = String(activeUrlRescanWarning?.code || "").trim();
        const issueDetails = stringifyWarningDetails(activeUrlRescanWarning?.details);
        const issueAction = String(activeUrlRescanWarning?.action || "").trim();
        const issueMessage = String(activeUrlRescanWarning?.message || "").trim();

        if (activeUrlRescanWarning?.blocking) {
            if (activeUrlIssueIsBlocked) {
                return (
                    <div className="space-y-2">
                        <p className="font-semibold text-red-950">This URL is blocked for site cloning.</p>
                        {issueMessage ? <p className="text-red-900/90">{issueMessage}</p> : null}
                        {issueCode ? <p className="font-mono text-[11px] text-red-900/80">Code: {issueCode}</p> : null}
                        {issueAction ? <p className="text-red-900/90">Action: {issueAction}</p> : null}
                        {issueDetails ? <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-red-900/90">{issueDetails}</pre> : null}
                        <p className="text-red-900/90">
                            Use a different URL, or try another page from the same site that allows access.
                        </p>
                    </div>
                );
            }

            return (
                <div className="space-y-2">
                    <p className="font-semibold text-amber-950">Rescan this URL to continue.</p>
                    {issueMessage ? <p className="text-amber-900/90">{issueMessage}</p> : null}
                    {issueCode ? <p className="font-mono text-[11px] text-amber-900/80">Code: {issueCode}</p> : null}
                    {issueAction ? <p className="text-amber-900/90">Action: {issueAction}</p> : null}
                    {issueDetails ? <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-amber-900/90">{issueDetails}</pre> : null}
                    <p className="text-amber-900/90">
                        The scan stopped short of a clean result, so retrying is the safest next step.
                    </p>
                </div>
            );
        }

        return (
            <div className="space-y-2">
                <p className="font-semibold text-amber-950">Try rescanning the URL.</p>
                {issueMessage ? <p className="text-amber-900/90">{issueMessage}</p> : null}
                {issueCode ? <p className="font-mono text-[11px] text-amber-900/80">Code: {issueCode}</p> : null}
                {issueAction ? <p className="text-amber-900/90">Action: {issueAction}</p> : null}
                {issueDetails ? <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-amber-900/90">{issueDetails}</pre> : null}
                <p className="text-amber-900/90">
                    If the problem keeps happening, the site may need a different URL.
                </p>
            </div>
        );
    }, [showActiveUrlIssueWarning, activeUrlDoc?.url, activeUrlIssueHref, activeUrlRescanWarning]);

    useEffect(() => {
        if (!activeUrlRescanWarning?.blocking) return;
        if (!activeUrlDoc?.url) return;
        if (hasPersistedUrlRescanFields(activeUrlDoc)) return;

        const auditKey = `${activeUrlDoc.id || activeUrlDoc.url || activeUrlIssueHref}:${String(activeUrlRescanWarning.code || "")}:${String(activeUrlRescanWarning.message || "")}`;
        if (urlScanCertaintyAuditKeyRef.current === auditKey) return;
        urlScanCertaintyAuditKeyRef.current = auditKey;

        const auditPrompt = buildUrlScanCertaintyAuditPrompt({
            url: String(activeUrlDoc.url || targetUrl || "").trim(),
            docId: activeUrlDoc.id || null,
            status: String(activeUrlDoc.status || null),
            warning: activeUrlRescanWarning,
        });

        console.warn("[dashboard] blocking URL scan returned without a persisted certainty contract", {
            url: activeUrlDoc.url,
            docId: activeUrlDoc.id || null,
            warning: activeUrlRescanWarning,
            prompt: auditPrompt,
        });
    }, [activeUrlDoc, activeUrlIssueHref, activeUrlRescanWarning, targetUrl]);

    useEffect(() => {
        writeUrlRetryBackoffMap(retryBackoffByUrl);
    }, [retryBackoffByUrl]);

    useEffect(() => {
        if (!dismissedUrlIssueCanonical) return;
        const currentCanonical = targetUrl ? normUrl(targetUrl) : "";
        // Re-show warning if user leaves this URL and later opens it again.
        if (!currentCanonical || currentCanonical !== dismissedUrlIssueCanonical) {
            setDismissedUrlIssueCanonical("");
        }
    }, [targetUrl, dismissedUrlIssueCanonical]);

    const successfulScannedUrls = useMemo(() => {
        const seen = new Set<string>();
        const out: string[] = [];

        const addIfReady = (entry: Partial<UrlDoc>) => {
            const normalized = validateAndNormalizePublicHttpUrl(String(entry?.url || ""));
            if (!normalized) return;

            const statusUi = normalizeUrlStatus(
                entry?.status,
                getUrlArtifactCount(entry),
                entry?.updatedAt,
            );
            if (statusUi !== "ready") return;

            const canonical = normUrl(normalized);
            if (!canonical || seen.has(canonical)) return;
            seen.add(canonical);
            out.push(canonical);
        };

        // Prefer live active URL doc so the wizard dropdown updates immediately after first successful capture.
        if (targetUrl && docData) {
            addIfReady({
                url: targetUrl,
                status: docData.status,
                screenshotPaths: docData.screenshotPaths,
                screenshots: docData.screenshots,
                updatedAt: docData.updatedAt,
            });
        }

        for (const entry of urls) addIfReady(entry);

        return out;
    }, [urls, targetUrl, docData]);

    const countRendersForUrl = useCallback(
        async (uid: string, url: string, urlHash: string) => {
            const rendersCol = collection(db, "kloner_users", uid, "kloner_renders");
            const qHash = query(rendersCol, where("urlHash", "==", urlHash));
            const qUrl = query(rendersCol, where("url", "==", url));
            const [snapHash, snapUrl] = await Promise.all([getDocs(qHash), getDocs(qUrl)]);
            const ids = new Set<string>();
            snapHash.forEach((d) => ids.add(d.id));
            snapUrl.forEach((d) => ids.add(d.id));
            return ids.size;
        },
        [db]
    );

    const deleteTrackedUrl = useCallback(
        async (r: { id: string } & UrlDoc) => {
            if (!user) return;

            const urlHash = r.urlHash || hash64(r.url);

            // Block deletion if there are renders referencing this URL.
            try {
                const renderCount = await countRendersForUrl(user.uid, r.url, urlHash);
                if (renderCount > 0) {
                    await showAlert(
                        `This URL has ${renderCount} preview(s) associated with it. Archive/delete those previews first, then retry deleting the URL.`,
                        "Delete URL",
                    );
                    return;
                }
            } catch {
                await showAlert(
                    "Unable to verify whether previews exist for this URL, so deletion was blocked for safety.",
                    "Delete URL",
                );
                return;
            }

            const displayUrl = r.url && r.url.length > 64 ? `${r.url.slice(0, 61)}...` : r.url;
            const ok = await showConfirm(
                `Delete this tracked URL?\n\n${displayUrl}\n\nThis removes the URL and any associated assets`,
                "Delete URL"
            );
            if (!ok) return;

            setErr("");
            setInfo("Deleting URL…");
            try {
                await deleteTrackedUrlStorageArtifacts(user.uid, r);
                await deleteDoc(doc(db, "kloner_users", user.uid, "kloner_urls", r.id));

                setUrls((prev) => prev.filter((u) => u.id !== r.id));
                setUrlMenuOpen(false);

                // If we just deleted the currently selected URL, route to the next valid URL (or clear selection).
                if (activeUrlDoc?.id === r.id) {
                    const remaining = urls.filter((u) => u.id !== r.id);
                    const nextValid = remaining.find((u) => !!validateAndNormalizePublicHttpUrl(u.url))?.url || "";
                    if (nextValid) {
                        router.replace(`/dashboard/view?u=${encodeURIComponent(nextValid)}`, { scroll: false });
                    } else {
                        router.replace(`/dashboard/view`, { scroll: false });
                    }
                }
            } catch (e: any) {
                setErr(e?.message || "Delete failed.");
            } finally {
                setInfo("");
            }
        },
        [
            user,
            activeUrlDoc?.id,
            urls,
            router,
            storage,
            db,
            showAlert,
            showConfirm,
            countRendersForUrl,
        ]
    );

    const targetHash = useMemo(
        () => (isHttpUrl(targetUrl) ? hash64(targetUrl) : null),
        [targetUrl]
    );

    useEffect(() => {
        const unsub = onAuthStateChanged(auth, async (u) => {
            if (!u) {
                authBootstrapGraceUntilRef.current = 0;
                setStripeStatus(null);
                setStripeCancelAtPeriodEnd(false);
                setUser(null);
                const next = encodeURIComponent(
                    `/dashboard/view?u=${encodeURIComponent(targetUrl || "")}`
                );
                router.replace(`/login?next=${next}`);
                return;
            }

            authBootstrapGraceUntilRef.current = Date.now() + 15_000;
            setUser(u);

            let effectiveTier: UserTier = "free";

            try {
                // 1) Primary source: backend billing API (Stripe + Firestore)
                const res = await fetch("/api/billing/tier", {
                    method: "GET",
                    credentials: "include",
                });

                if (res.ok) {
                    const data = await res.json();
                    const t = data?.tier as string | undefined;
                    const nextBillingState =
                        typeof data?.billingState === "string" && data.billingState.trim()
                            ? (data.billingState.trim().toLowerCase() as
                                  | "free"
                                  | "active"
                                  | "trialing"
                                  | "trial_cancelled")
                            : "free";
                    const nextStripeStatus =
                        typeof data?.stripeStatus === "string" && data.stripeStatus.trim()
                            ? data.stripeStatus.trim().toLowerCase()
                            : null;
                    setBillingState(nextBillingState);
                    setHasSubscriptionHistory((data as any)?.hasSubscriptionHistory === true);
                setCanDeploy((data as any)?.canDownloadProject === true);
                    setFreeFirstScanEligible((data as any)?.freeFirstScan?.eligible === true);
                    setBillingResolved(true);
                    setStripeStatus(nextStripeStatus);
                    setStripeCancelAtPeriodEnd(!!data?.cancelAtPeriodEnd);

                    if (t === "pro" || t === "agency" || t === "enterprise") {
                        effectiveTier = t as UserTier;
                    } else {
                        effectiveTier = "free";
                    }
                } else {
                    setBillingState("free");
                    setCanDeploy(false);
                    setBillingResolved(true);
                    setStripeStatus(null);
                    setStripeCancelAtPeriodEnd(false);
                    // 2) Fallback: custom claims
                    const result = await getIdTokenResult(u, true);
                    const claimTier = (result.claims.userTier as string) || "free";
                    if (
                        claimTier === "pro" ||
                        claimTier === "agency" ||
                        claimTier === "enterprise"
                    ) {
                        effectiveTier = claimTier as UserTier;
                    } else {
                        effectiveTier = "free";
                    }
                }
            } catch {
                setBillingState("free");
                setStripeStatus(null);
                    setStripeCancelAtPeriodEnd(false);
                // 3) Hard fallback: try claims, otherwise stay on "free"
                try {
                    const result = await getIdTokenResult(u, true);
                    const claimTier = (result.claims.userTier as string) || "free";
                    if (
                        claimTier === "pro" ||
                        claimTier === "agency" ||
                        claimTier === "enterprise"
                    ) {
                        effectiveTier = claimTier as UserTier;
                    } else {
                        effectiveTier = "free";
                    }
                } catch {
                    effectiveTier = "free";
                }
            }

            setUserTier(effectiveTier);
            // Set isAdmin from claims
            try {
                const result = await getIdTokenResult(u, true);
                setIsAdmin(!!result.claims.admin);
            } catch {
                setIsAdmin(false);
            }
            // Credits are now driven entirely by Firestore (credits bucket),
            // via the separate onSnapshot-based hook you wired up.
        });

        return () => unsub();
        // router keeps redirect behavior; we no longer care about todayKey here.
    }, [router]);


    useEffect(() => {
        (async () => {
            if (!user) {
                setUrls([]);
                setUrlsLoading(false);
                return;
            }

            setUrlsLoading(true);
            try {
                const qy = query(
                    collection(db, "kloner_users", user.uid, "kloner_urls"),
                    orderBy("createdAt", "desc"),
                    limit(50)
                );
                const snap = await getDocs(qy);
                const list = snap.docs.map((d) => ({
                    id: d.id,
                    ...(d.data() as UrlDoc),
                }));
                setUrls(list);
            } finally {
                setUrlsLoading(false);
            }
        })();
    }, [user]);

    /* ───────── url doc + screenshots ───────── */

    const lastDocShotsKeyRef = useRef<string>("");
    const lastActiveUrlDocIdRef = useRef<string>("");
    const prevUrlDocContextRef = useRef<{ uid: string; targetUrl: string }>({ uid: "", targetUrl: "" });
    const urlRescanBackfillKeyRef = useRef<string>("");

    useEffect(() => {
        if (!user || !docSnap || !docData) return;

        const targetCanonical = targetUrl ? normUrl(targetUrl) : "";
        const docCanonical = validateAndNormalizePublicHttpUrl(String(docData.url || ""));
        const currentCanonical = docCanonical ? normUrl(docCanonical) : "";
        if (!targetCanonical || !currentCanonical || targetCanonical !== currentCanonical) return;

        const localBlockingWarning =
            urlGenerationHealthWarning &&
            validateAndNormalizePublicHttpUrl(String(urlGenerationHealthWarning.url || "")) &&
            normUrl(validateAndNormalizePublicHttpUrl(String(urlGenerationHealthWarning.url || "")) as string) === targetCanonical &&
            urlGenerationHealthWarning.blocking
                ? {
                    blocking: true,
                    code: urlGenerationHealthWarning.code,
                    message: urlGenerationHealthWarning.message || "The scan is incomplete or stale. Rescan before generating to avoid bad output.",
                    details: urlGenerationHealthWarning.details,
                    action: urlGenerationHealthWarning.action,
                    retryable: urlGenerationHealthWarning.retryable,
                }
                : null;

        const derivedWarning = localBlockingWarning || activeUrlBackendWarning || extractUrlRescanWarning(docData);
        if (!derivedWarning?.blocking) return;
        if (hasPersistedUrlRescanFields(docData)) return;

        const patch = buildUrlRescanBackfillPatch(docData, derivedWarning);
        if (!patch) return;

        const backfillSignature = `${docSnap.id}:${String(patch.warningCode || "")}:${String(patch.warningMessage || "")}:${String(patch.warningAction || "")}:${String(patch.errorCode || "")}:${String(patch.errorReason || "")}`;
        if (urlRescanBackfillKeyRef.current === backfillSignature) return;
        urlRescanBackfillKeyRef.current = backfillSignature;

        void updateDoc(docSnap.ref, patch as any).catch((err) => {
            console.warn("[dashboard] failed to backfill URL rescan warning", err);
            urlRescanBackfillKeyRef.current = "";
        });
    }, [activeUrlBackendWarning, docData, docSnap, targetUrl, urlGenerationHealthWarning, user]);

    useEffect(() => {
        let unsubUrlDoc: Unsubscribe | null = null;
        let cancelled = false;

        (async () => {
            const currentContext = {
                uid: user?.uid || "",
                targetUrl,
            };
            const contextChanged =
                currentContext.uid !== prevUrlDocContextRef.current.uid ||
                currentContext.targetUrl !== prevUrlDocContextRef.current.targetUrl;
            prevUrlDocContextRef.current = currentContext;
            urlErrorContextRef.current = currentContext.targetUrl ? normUrl(currentContext.targetUrl) : "";

            // Keep terminal capture errors visible during nonce-driven doc refreshes.
            if (contextChanged) {
                setErr("");
                setInfo("");
                setUrlProcessingFailure(null);
                setUrlProcessingHandoff((current) => {
                    if (!current?.sourceUrl || !currentContext.targetUrl) return null;
                    return normUrl(current.sourceUrl) === normUrl(currentContext.targetUrl) ? current : null;
                });
                setCaptureTerminalFailureUrl("");
                setCaptureIssueDetails("");
                setCaptureIssueNotice("");
            }
            setLoading(true);
            setDocSnap(null);
            setDocData(null);
            setShots([]);
            setArchiveDownloadUrl("");

            if (!user || !targetUrl) {
                setLoading(false);
                return;
            }

            if (!isHttpUrl(targetUrl)) {
                setErr("Invalid URL.");
                setLoading(false);
                return;
            }

            try {
                const qy = query(
                    collection(db, "kloner_users", user.uid, "kloner_urls"),
                    where("url", "==", targetUrl)
                );
                const snap = await getDocs(qy);
                if (cancelled) return;
                const selectUrlDoc = (docs: typeof snap.docs): QueryDocumentSnapshot<DocumentData> | null => {
                    const candidates = docs
                        .map((d) => ({
                            id: d.id,
                            ...(d.data() as UrlDoc),
                        }))
                        .filter((doc) => !!validateAndNormalizePublicHttpUrl(String(doc.url || "")));
                    const selected = pickActiveUrlDoc(candidates, activeUrlScanJobRef.current, targetUrl);
                    if (!selected) return null;
                    return docs.find((d) => d.id === selected.id) ?? null;
                };

                const selectedInitial = selectUrlDoc(snap.docs);

                if (selectedInitial) {
                    setDocSnap(selectedInitial);

                    const initial = (selectedInitial.data() || {}) as UrlDoc;
                    setDocData(initial);
                    if (isArchiveBackedUrlDoc(initial)) {
                        const initialArchiveSource = String(initial.zipUrl || initial.zipPath || "").trim();
                        if (initialArchiveSource) {
                            const resolved = /^https?:\/\//i.test(initialArchiveSource)
                                ? initialArchiveSource
                                : await resolveStorageUrl(initialArchiveSource);
                            if (cancelled) return;
                            setArchiveDownloadUrl(resolved || initialArchiveSource);
                        }
                    }

                    lastActiveUrlDocIdRef.current = selectedInitial.id;
                    lastDocShotsKeyRef.current = JSON.stringify({
                        paths: initial.screenshotPaths || [],
                        prefix: initial.screenshotsPrefix || "",
                        keys: Array.isArray(initial.screenshots)
                            ? initial.screenshots
                                .map((s: any) => (typeof s?.key === "string" ? s.key : ""))
                                .filter((k: string) => !!k)
                            : [],
                    });

                    await loadShotsForDoc(user, targetUrl, initial).catch(() => null);
                    if (cancelled) return;
                } else {
                    setDocSnap(null);
                    setDocData(null);
                    setArchiveDownloadUrl("");
                    lastActiveUrlDocIdRef.current = "";
                    lastDocShotsKeyRef.current = "";
                }

                unsubUrlDoc = onSnapshot(
                    qy,
                    async (freshSnap) => {
                        if (cancelled) return;
                        const selected = selectUrlDoc(freshSnap.docs);
                        if (!selected) {
                            setDocSnap(null);
                            setDocData(null);
                            setArchiveDownloadUrl("");
                            lastActiveUrlDocIdRef.current = "";
                            lastDocShotsKeyRef.current = "";
                            return;
                        }

                        const data = (selected.data() || {}) as UrlDoc;
                        setDocSnap(selected);
                        setDocData(data);
                        if (isArchiveBackedUrlDoc(data)) {
                            const archiveSource = String(data.zipUrl || data.zipPath || "").trim();
                            if (archiveSource) {
                                const resolved = /^https?:\/\//i.test(archiveSource)
                                    ? archiveSource
                                    : await resolveStorageUrl(archiveSource);
                                if (cancelled) return;
                                setArchiveDownloadUrl(resolved || archiveSource);
                            }
                        } else {
                            setArchiveDownloadUrl("");
                        }

                        const currentKey = JSON.stringify({
                            paths: data.screenshotPaths || [],
                            prefix: data.screenshotsPrefix || "",
                            keys: Array.isArray(data.screenshots)
                                ? data.screenshots
                                    .map((s: any) => (typeof s?.key === "string" ? s.key : ""))
                                    .filter((k: string) => !!k)
                                : [],
                        });

                        if (
                            selected.id !== lastActiveUrlDocIdRef.current ||
                            currentKey !== lastDocShotsKeyRef.current
                        ) {
                            lastActiveUrlDocIdRef.current = selected.id;
                            lastDocShotsKeyRef.current = currentKey;
                            await loadShotsForDoc(user, targetUrl, data).catch(() => null);
                        }
                    },
                    (err) => {
                        if (cancelled) return;
                        console.warn("[firestore] url doc snapshot failed", err);
                        const code = String((err as any)?.code || "").toLowerCase();
                        if (code.includes("permission-denied")) {
                            void handleSessionExpired("url_doc_snapshot_permission_denied");
                            return;
                        }
                        setErr("Failed to load screenshots.");
                    },
                );
            } catch (e: any) {
                if (cancelled) return;
                setErr(
                    e?.message || "Failed to load screenshots."
                );
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => {
            cancelled = true;
            unsubUrlDoc?.();
        };
    }, [user, targetUrl, urlDocReloadNonce, handleSessionExpired, snapshotRetryNonce, activeUrlScanJobIdentityKey]);

    /* ───────── renders (editable previews) ───────── */

    const asStringOrNull = (value: unknown): string | null =>
        typeof value === "string" ? value : null;

    const asStringOrEmpty = (value: unknown): string =>
        typeof value === "string" ? value : "";

    const asStringOrUndefined = (value: unknown): string | undefined =>
        typeof value === "string" ? value : undefined;

    const normalizeRenderStatus = (value: unknown): RenderDoc["status"] => {
        const s = typeof value === "string" ? value.toLowerCase() : "";
        if (s === "queued" || s === "processing" || s === "ready" || s === "failed" || s === "error") {
            return s;
        }
        return "ready";
    };

    function mapRenderDoc(
        d: QueryDocumentSnapshot<DocumentData>
    ): { id: string } & RenderDoc {
        const data = d.data() as any;

        const progressFromBackend =
            typeof data.progressPercent === "number"
                ? data.progressPercent
                : typeof data.progress === "number"
                    ? data.progress
                    : null;

        return {
            id: d.id,
            // base fields
            url: asStringOrNull(data.url),
            source: asStringOrNull(data.source),
            urlHash: asStringOrNull(data.urlHash),
            key: asStringOrNull(data.key) ?? asStringOrNull(data.referenceImage),
            referenceImage: asStringOrNull(data.referenceImage),
            html: asStringOrEmpty(data.html),
            status: normalizeRenderStatus(data.status),
            reason: asStringOrNull(data.reason),
            nameHint: asStringOrNull(data.nameHint),
            archived: data.archived ?? false,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
            siteConfigId: asStringOrUndefined(data.siteConfigId),
            model: asStringOrNull(data.model),
            version: data.version ?? null,
            controllerVersion: asStringOrNull(data.controllerVersion),
            lastExportedAt: data.lastExportedAt ?? null,
            vercelProjectId: asStringOrNull(data.vercelProjectId),
            vercelProjectName: asStringOrNull(data.vercelProjectName),
            lastDeployUrl: asStringOrNull(data.lastDeployUrl),
            seoMetaByPage: data.seoMetaByPage ?? null,

            // progress wiring
            progress:
                typeof data.progress === "number"
                    ? data.progress
                    : progressFromBackend,
        };
    }

    function mapRenderData(id: string, data: any): { id: string } & RenderDoc {
        const progressFromBackend =
            typeof data?.progressPercent === "number"
                ? data.progressPercent
                : typeof data?.progress === "number"
                    ? data.progress
                    : null;

        return {
            id,
            url: asStringOrNull(data?.url),
            source: asStringOrNull(data?.source),
            urlHash: asStringOrNull(data?.urlHash),
            key: asStringOrNull(data?.key) ?? asStringOrNull(data?.referenceImage),
            referenceImage: asStringOrNull(data?.referenceImage),
            html: asStringOrEmpty(data?.html),
            status: normalizeRenderStatus(data?.status),
            reason: asStringOrNull(data?.reason),
            nameHint: asStringOrNull(data?.nameHint),
            archived: data?.archived ?? false,
            createdAt: data?.createdAt,
            updatedAt: data?.updatedAt,
            siteConfigId: asStringOrUndefined(data?.siteConfigId),
            model: asStringOrNull(data?.model),
            version: data?.version ?? null,
            controllerVersion: asStringOrNull(data?.controllerVersion),
            lastExportedAt: data?.lastExportedAt ?? null,
            vercelProjectId: asStringOrNull(data?.vercelProjectId),
            vercelProjectName: asStringOrNull(data?.vercelProjectName),
            lastDeployUrl: asStringOrNull(data?.lastDeployUrl),
            seoMetaByPage: data?.seoMetaByPage ?? null,
            progress:
                typeof data?.progress === "number"
                    ? data.progress
                    : progressFromBackend,
        };
    }


    const refreshRenders = useCallback(
        async () => {
            if (!user) return;
            if (!targetUrl || !isHttpUrl(targetUrl)) {
                setRenders((prev) =>
                    prev.length ? [] : prev
                );
                return;
            }

            setLoadingRenders(true);
            try {
                const base = collection(
                    db,
                    "kloner_users",
                    user.uid,
                    "kloner_renders"
                );
                const qs = query(
                    base,
                    orderBy("createdAt", "desc"),
                    limit(100)
                );
                const snap = await getDocs(qs);

                const all = snap.docs.map(mapRenderDoc);
                const filtered = filterRendersForBuilder({
                    all,
                    targetUrl,
                    targetHash,
                    optimisticKeys: Object.keys(optimisticByKey),
                    extractHashFromKey,
                    strict: true,
                });

                const now = Date.now();
                for (const r of filtered) {
                    const key = r.key || "";
                    if (
                        key &&
                        lockUntilByKey[key] &&
                        lockUntilByKey[key] > now
                    ) {
                        setLockUntilByRender((m) => ({
                            ...m,
                            [r.id]: Math.max(
                                m[r.id] || 0,
                                lockUntilByKey[key]
                            ),
                        }));
                    }
                }

                const withOptimistic = [...filtered];

                for (const [k, opt] of Object.entries(
                    optimisticByKey
                )) {
                    // Only treat the optimistic render as "replaced" once we see a *new* server render
                    // in a non-terminal state. Older completed renders for the same key should not
                    // evict the optimistic placeholder (this was causing the ghost card to re-enable).
                    const exists = filtered.some(
                        (r) =>
                            r.key === k &&
                            (r.status === "queued" || r.status === "processing")
                    );
                    if (!exists) {
                        withOptimistic.unshift(opt);
                    } else {
                        setOptimisticByKey((m) => {
                            const n = { ...m };
                            delete n[k];
                            return n;
                        });
                    }
                }

                setRenders((prev) =>
                    rendersEqual(prev, withOptimistic)
                        ? prev
                        : withOptimistic
                );

                const anyQueued = withOptimistic.some(
                    (r) => r.status === "queued"
                );

                if (anyQueued) {
                    const now2 = Date.now();
                    if (!pollTimer.current) {
                        pollStopAt.current = now2 + 10 * 60 * 1000;
                        pollTimer.current = setInterval(async () => {
                            await refreshRenders();
                            if (
                                Date.now() > pollStopAt.current &&
                                pollTimer.current
                            ) {
                                clearInterval(pollTimer.current);
                                pollTimer.current = null;
                            }
                        }, 5000);
                    } else {
                        pollStopAt.current = Math.max(
                            pollStopAt.current,
                            now2 + 5 * 60 * 1000
                        );
                    }
                } else if (pollTimer.current) {
                    clearInterval(pollTimer.current);
                    pollTimer.current = null;
                }

                setPendingByKey((prev) => {
                    const next = { ...prev };
                    const now3 = Date.now();

                    for (const key of Object.keys(next)) {
                        // Respect hard lock window so we don't flicker enabled/disabled.
                        if (
                            key &&
                            lockUntilByKey[key] &&
                            lockUntilByKey[key] > now3
                        ) {
                            continue;
                        }

                        const inFlight = withOptimistic.some(
                            (r) =>
                                r.key === key &&
                                (r.status === "queued" || r.status === "processing")
                        );
                        if (inFlight) continue;

                        const isTerminal = withOptimistic.some(
                            (r) =>
                                r.key === key &&
                                (r.status === "ready" ||
                                    r.status === "failed" ||
                                    r.status === "error")
                        );
                        if (!isTerminal) continue;

                        delete next[key];
                        setOptimisticByKey((m) => {
                            if (!m[key]) return m;
                            const n = { ...m };
                            delete n[key];
                            return n;
                        });
                    }
                    return next;
                });
            } finally {
                setLoadingRenders(false);
            }
        },
        [
            user,
            targetUrl,
            targetHash,
            optimisticByKey,
            lockUntilByKey,
        ]
    );

    useEffect(() => {
        if (!user) {
            setRenders([]);
            return;
        }

        // When landing via a deep link (e.g. community remix -> /dashboard/view?render=...)
        // there may be no active URL context yet. In that case, keep any pinned render
        // rather than blanking the dashboard.
        if (!targetUrl || !isHttpUrl(targetUrl)) {
            if (!deepLinkRenderId) {
                setRenders([]);
            }
            return;
        }

        const base = collection(
            db,
            "kloner_users",
            user.uid,
            "kloner_renders"
        );
        const qs = query(
            base,
            orderBy("createdAt", "desc"),
            limit(100)
        )

        const unsub = onSnapshot(qs, (snap) => {
            const optimisticNow = optimisticByKeyRef.current;
            const lockUntilNow = lockUntilByKeyRef.current || {};

            // Important: don't filter `archived` at the query level.
            // Many older render docs may have no `archived` field at all,
            // and Firestore queries won't match missing fields.
            const all = snap.docs.map(mapRenderDoc);
            const filtered = filterRendersForBuilder({
                all,
                targetUrl,
                targetHash,
                optimisticKeys: Object.keys(optimisticNow),
                extractHashFromKey,
                strict: true,
            });

            const now = Date.now();
            for (const r of filtered) {
                const key = r.key || "";
                if (
                    key &&
                    lockUntilNow[key] &&
                    lockUntilNow[key] > now
                ) {
                    setLockUntilByRender((m) => ({
                        ...m,
                        [r.id]: Math.max(
                            m[r.id] || 0,
                            lockUntilNow[key]
                        ),
                    }));
                }
            }

            const withOptimistic = [...filtered];

            for (const k in optimisticNow) {
                const opt = optimisticNow[k];
                // Only treat the optimistic render as "replaced" once we see a *new* server render
                // in a non-terminal state. Older completed renders for the same key should not
                // evict the optimistic placeholder (this was causing the ghost card to re-enable).
                const exists = filtered.some(
                    (r) =>
                        r.key === k &&
                        (r.status === "queued" || r.status === "processing")
                );
                if (!exists) {
                    // Real render hasn't appeared yet, keep optimistic
                    withOptimistic.unshift(opt);
                } else {
                    // Real render appeared, remove optimistic and clear pending
                    setOptimisticByKey((m) => {
                        const n = { ...m };
                        delete n[k];
                        return n;
                    });
                    setPendingByKey((m) => {
                        const n = { ...m };
                        delete n[k];
                        return n;
                    });
                }
            }

            setRenders((prev) =>
                rendersEqual(prev, withOptimistic)
                    ? prev
                    : withOptimistic
            );

            setPendingByKey((prev) => {
                const next = { ...prev };
                const now3 = Date.now();

                for (const key of Object.keys(next)) {
                    // Respect hard lock window so we don't flicker enabled/disabled.
                    if (
                        key &&
                        lockUntilNow[key] &&
                        lockUntilNow[key] > now3
                    ) {
                        continue;
                    }

                    const inFlight = withOptimistic.some(
                        (r) =>
                            r.key === key &&
                            (r.status === "queued" || r.status === "processing")
                    );
                    if (inFlight) continue;

                    const isTerminal = withOptimistic.some(
                        (r) =>
                            r.key === key &&
                            (r.status === "ready" ||
                                r.status === "failed" ||
                                r.status === "error")
                    );
                    if (!isTerminal) continue;

                    delete next[key];
                    setOptimisticByKey((m) => {
                        if (!m[key]) return m;
                        const n = { ...m };
                        delete n[key];
                        return n;
                    });
                }
                return next;
            });
        }, (err) => {
            console.warn("[firestore] renders snapshot failed", err);
            const code = String((err as any)?.code || "").toLowerCase();
            if (code.includes("permission-denied")) {
                void handleSessionExpired("renders_snapshot_permission_denied");
            }
            setRenders([]);
        });

        let didCleanup = false;
        return () => {
            if (didCleanup) return;
            didCleanup = true;
            try {
                unsub();
            } catch (err) {
                console.warn("[firestore] renders onSnapshot unsubscribe failed", err);
            }
        };
    }, [
        user,
        targetUrl,
        targetHash,
        optimisticByKey,
        lockUntilByKey,
        handleSessionExpired,
        snapshotRetryNonce,
    ]);

    useEffect(() => {
        let cancelled = false;

        (async () => {
            if (!user) return;
            if (!deepLinkRenderId) return;

            try {
                const renderRef = doc(db, "kloner_users", user.uid, "kloner_renders", deepLinkRenderId);
                const snap = await getDoc(renderRef);
                if (!snap.exists()) return;
                const data = snap.data() as any;
                const mapped = mapRenderData(snap.id, data);

                if (cancelled) return;
                setRenders((prev) => {
                    if (prev.some((r) => r.id === mapped.id)) return prev;
                    return [mapped, ...prev].slice(0, 100);
                });
            } catch (err) {
                console.warn("[dashboard] failed to load deep-linked render", err);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [user, deepLinkRenderId]);

    /* ───────── actions ───────── */

    const selectUrl = useCallback(
        (u: string) => {
            const next = ensureHttp(u.trim());
            if (!next) return;
            router.push(
                `/dashboard/view?u=${encodeURIComponent(next)}`,
                { scroll: false }
            );
        },
        [router]
    );

    const retryTrackedUrl = useCallback(
        async (rawUrl: string) => {
            const now = Date.now();
            const normalized = validateAndNormalizePublicHttpUrl(rawUrl || "");
            if (!normalized) {
                setErr("That saved URL looks invalid. Delete it from the list to continue.");
                return;
            }

            const currentRetryState = retryBackoffByUrl[normUrl(normalized)] || null;
            if (currentRetryState?.until && now < currentRetryState.until) {
                return;
            }

            if (!canUseScreenshotCredit()) {
                setErr("");
                setInfo("");
                push("You have used all available scan credits for this month.", "warn");
                setShowCreditsPaywall(stripeStatus === "trialing" ? "trial_snapshot" : "screenshot");
                return;
            }
            setErr("");
            setInfo("");
            setSuccess("");
            setCaptureIssueNotice("");
            setHideCaptureQueueStatus(false);
            setDismissedUrlIssueCanonical("");
            clearUrlIssueDismissed(normUrl(normalized));
            setCaptureTerminalFailureUrl("");
            setCaptureIssueDetails("");
            setUrlMenuOpen(false);

            if (user) {
                try {
                    await purgeTrackedUrlData(user.uid, normalized);
                } catch (err) {
                    console.warn("[dashboard] retry preflight delete failed", err);
                }
            }

            const nextAttempt = (currentRetryState?.attempt || 0) + 1;
            const nextUntil = now + getUrlRetryBackoffDelayMs(nextAttempt);
            setRetryBackoffByUrl((prev) => {
                const next = {
                    ...prev,
                    [normUrl(normalized)]: {
                        attempt: nextAttempt,
                        until: nextUntil,
                    },
                };
                writeUrlRetryBackoffMap(next);
                return next;
            });

            router.push(`/dashboard/view?u=${encodeURIComponent(normalized)}&start=1&retry=1`, { scroll: false });
        },
        [canUseScreenshotCredit, db, push, retryBackoffByUrl, router, user]
    );

    useEffect(() => {
        if (!activeUrlIssueHref) return;
        if (activeUrlStatusUi !== "ready") return;

        setRetryBackoffByUrl((prev) => {
            if (!prev[activeUrlIssueHref]) return prev;
            const next = { ...prev };
            delete next[activeUrlIssueHref];
            writeUrlRetryBackoffMap(next);
            return next;
        });

        clearUrlIssueDismissed(activeUrlIssueHref);
    }, [activeUrlIssueHref, activeUrlStatusUi]);

    const isBackendFetchFailed502 = useCallback((status: number, payload: any): boolean => {
        if (status !== 502) return false;
        const msg = String(payload?.error || "").toLowerCase();
        return msg.includes("backend fetch failed");
    }, []);

    const recoverFromTransientRenderStart = useCallback(
        (label: string) => {
            push(
                `${label} is taking a little longer. We are still checking for progress in the background.`,
                "warn",
            );
            void refreshRenders();
            window.setTimeout(() => {
                void refreshRenders();
            }, 1200);
            window.setTimeout(() => {
                void refreshRenders();
            }, 3500);
        },
        [push, refreshRenders],
    );

    const buildFromCollection = useCallback(
        async (storageKeys: string[]) => {
            if (!user) return;
            if (!storageKeys.length) return;

            const primaryKey = storageKeys[0];
            const clearOptimisticWebsiteState = () => {
                setRenders((prev) => prev.filter((render) => render.id !== optimisticId));
                setOptimisticByKey((prev) => {
                    const next = { ...prev };
                    delete next[primaryKey];
                    return next;
                });
                setPendingByKey((prev) => {
                    const next = { ...prev };
                    delete next[primaryKey];
                    return next;
                });
                setLockUntilByKey((prev) => {
                    const next = { ...prev };
                    delete next[primaryKey];
                    return next;
                });
                setLockUntilByRender((prev) => {
                    const next = { ...prev };
                    delete next[optimisticId];
                    return next;
                });
            };

            // hard guard: if anything already queued or pending for this key, bail
            const alreadyQueued = renders.some(
                (r) =>
                    r.key === primaryKey &&
                    r.status === "queued" &&
                    !r.archived,
            );
            if (alreadyQueued || pendingByKey[primaryKey]) return;

            if (!canUsePreviewCredit()) {
                trackScanCreditGateFailed("preview_credits_exhausted");
                push(
                    "You have used all available scan credits for this month.",
                    "warn",
                );
                setShowCreditsPaywall("preview");
                return;
            }

            // ── proceed with generation ──

            const optimisticId = `local_${hash64(
                `${user.uid}|${primaryKey}|${Date.now()}`,
            )}`;

            const optimistic: { id: string } & RenderDoc = {
                id: optimisticId,
                key: primaryKey,
                referenceImage: null,
                html: "",
                status: "queued",
                url: targetUrl || null,
                urlHash: targetUrl ? hash64(targetUrl) : null,
                nameHint: isHttpUrl(targetUrl) ? new URL(targetUrl).hostname : null,
                model: null,
                archived: false,
                version: 1,
                createdAt: new Date(),
                updatedAt: new Date(),
                controllerVersion: null,
            } as any;

            // lock AFTER confirm so a cancelled prompt never locks anything
            startHardLock(primaryKey, optimisticId, 60_000);

            // Immediately update UI state synchronously so the ghost card disables right away
            flushSync(() => {
                setRenders((prev) => [optimistic, ...prev]);
                setOptimisticByKey((m) => ({
                    ...m,
                    [primaryKey]: optimistic,
                }));
                setPendingByKey((m) => ({
                    ...m,
                    [primaryKey]: true,
                }));
            });
            setErr("");

            try {
                const body: any = { keys: storageKeys.slice(0, 25) }; // respect cap in route
                if (isHttpUrl(targetUrl)) {
                    body.url = targetUrl;
                    body.urlHash = hash64(targetUrl);
                    body.nameHint = isHttpUrl(targetUrl) ? new URL(targetUrl).hostname : undefined;
                }

                const r = await fetch("/api/preview/render", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                    },
                    credentials: "include",
                    body: JSON.stringify(body),
                });

                const j = (await r.json().catch(() => ({}))) as any;

                if (r.status === 202) {
                    push("Server accepted collection preview job", "ok");
                    await refreshRenders();
                    return;
                }

                const blockedByTier =
                    r.status === 403 ||
                    String(j?.code || j?.reason || "").toLowerCase().includes("tier_blocked") ||
                    isGenerationTierBlockedMessage(String(j?.error || ""));

                if (blockedByTier) {
                    clearOptimisticWebsiteState();
                    setDeployWizardError(null);
                    setErr("");
                    showWebsiteExitOfferPaywall();
                    push("Upgrade to Pro or Agency to create websites or apps from the dashboard.", "warn");
                    return;
                }

                if (isBackendFetchFailed502(r.status, j)) {
                    setDeployWizardError("Collection preview start is delayed. Checking for progress…");
                    recoverFromTransientRenderStart("Collection preview start");
                    return;
                }

                if (!r.ok || !j?.ok) {
                    const msg = j?.error || "Render failed";
                    clearOptimisticWebsiteState();
                    setDeployWizardError(msg);
                    throw new Error(msg);
                }

                await refreshRenders();
            } catch (e: any) {
                const msg = e?.message || "Failed to start collection preview.";

                if (isGenerationTierBlockedMessage(msg)) {
                    clearOptimisticWebsiteState();
                    setDeployWizardError(null);
                    setErr("");
                    showWebsiteExitOfferPaywall();
                    push("Upgrade to Pro or Agency to create websites or apps from the dashboard.", "warn");
                    return;
                }

                setDeployWizardError(msg);

                setRenders((prev) =>
                    prev.map((r) =>
                        r.id === optimisticId ? { ...r, status: "failed" } : r,
                    ),
                );
                setOptimisticByKey((m) => {
                    const v = m[primaryKey];
                    if (!v) return m;
                    return {
                        ...m,
                        [primaryKey]: { ...v, status: "failed" },
                    };
                });
                setErr(msg);
                push("Collection preview failed to start", "err");
            }
        },
        [
            user,
            targetUrl,
            renders,
            pendingByKey,
            refreshRenders,
            push,
            startHardLock,
            canUsePreviewCredit,
            setErr,
            setDeployWizardError,
            setShowCreditsPaywall,
            setRenders,
            setOptimisticByKey,
            setPendingByKey,
            setLockUntilByKey,
            setLockUntilByRender,
        ],
    );

    const buildFromUrl = useCallback(async () => {
        if (!user) return;
        if (!targetUrl || !isHttpUrl(targetUrl)) {
            push("Enter a valid URL first.", "err");
            return;
        }

        const hasTrialOrPaidAccess = hasSubscriptionAccess(billingState);
        if ((isAdmin && devEarlyGenerationPaywallEnabled) || (EARLY_GENERATION_PAYWALL_ENABLED && !hasTrialOrPaidAccess && freeFirstScanEligible === false)) {
            setShowCreditsPaywall("early_generation");
            return;
        }

        if (!canUsePreviewCredit()) {
            trackScanCreditGateFailed("preview_credits_exhausted");
            push(
                "You have used all available scan credits for this month on this plan.",
                "warn",
            );
            setShowCreditsPaywall("preview");
            return;
        }

        try {
            const body: any = {
                url: targetUrl,
                name: (() => {
                    try {
                        return new URL(targetUrl).hostname || "Clone from URL";
                    } catch {
                        return "Clone from URL";
                    }
                })(),
                createPreview: true,
            };

            const r = await fetch("/api/generate-app-from-url", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                },
                credentials: "include",
                body: JSON.stringify(body),
            });

            const j = (await r.json().catch(() => ({}))) as any;

            if (isArchiveSizeLimitPaywallResponse(r.status, j)) {
                const paywallMessage = String(
                    j?.error || "This website is too large for the Free plan.",
                ).trim();
                suppressUrlProcessingFailureRef.current = true;
                setErr(paywallMessage);
                setShowCreditsPaywall("archive_size");
                setUrlProcessingHandoff(null);
                setUrlProcessingFailure(null);
                setPendingCreatedApp(null);
                return;
            }

            if (r.status === 202) {
                push("Started generating your website…", "ok");
                await refreshRenders();
                return;
            }

            if (r.status === 429 || j?.code === "PREVIEW_CREDITS_EXHAUSTED" || j?.reason === "preview_credits_exhausted") {
                const rawLimitMessage =
                    String(j?.userMessage || j?.message || j?.error || "").trim();
                const scanLimitMessage =
                    !rawLimitMessage || isPreviewCreditsLimitErrorMessage(rawLimitMessage)
                        ? "Monthly scan limit reached for your plan."
                        : rawLimitMessage;
                setErr(scanLimitMessage);
                setUrlProcessingFailure({
                    message: scanLimitMessage,
                    url: targetUrl || null,
                    at: Date.now(),
                });
                setUrlProcessingHandoff((current) => current ? {
                    ...current,
                    errorMessage: scanLimitMessage,
                    phase: "error",
                    phaseStartedAt: current.phaseStartedAt || Date.now(),
                } : current);
                setPendingCreatedApp(null);
                return;
            }

            if (
                r.status === 403 &&
                (isGenerationTierBlockedMessage(String(j?.error || "")) ||
                    String(j?.code || j?.reason || "").toLowerCase().includes("tier_blocked"))
            ) {
                setErr("");
                showWebsiteExitOfferPaywall();
                push("Upgrade to Pro or Agency to create websites or apps from the dashboard.", "warn");
                return;
            }

            if (r.status === 400 || r.status === 409 || r.status === 413 || !r.ok || j?.code === "gemini_input_too_large") {
                pendingUrlGenerationAppIdRef.current = null;
                setPendingCreatedApp(null);
                setAppBuilderOpen(false);
                setCurrentAppId(null);
                openUrlGenerationRescanModal({
                    message: "Something went wrong. Please rescan the URL and try again.",
                    url: targetUrl,
                });
                return;
            }

            if (isBackendFetchFailed502(r.status, j)) {
                recoverFromTransientRenderStart("Website generation");
                return;
            }

            if (r.status === 429 && isScreenshotCreditLimitResponse(r.status, j)) {
                setErr("");
                setShowCreditsPaywall(stripeStatus === "trialing" ? "trial_snapshot" : "screenshot");
                return;
            }

            if (!r.ok || !j?.ok) {
                throw new Error(j?.error || (r.status === 429 ? "This URL failed to process. Please try again." : "Render failed"));
            }

            await refreshRenders();
        } catch (e: any) {
            console.error("buildFromUrl failed", e);
            if (isGenerationTierBlockedMessage(e?.message || "")) {
                setErr("");
                showWebsiteExitOfferPaywall();
                return;
            }
            push(e?.message || "Failed to start website generation.", "err");
        }
    }, [
        user,
        targetUrl,
        activeUrlCannotGenerate,
        canUsePreviewCredit,
        push,
        refreshRenders,
        isBackendFetchFailed502,
        recoverFromTransientRenderStart,
        setErr,
        setShowCreditsPaywall,
        showWebsiteExitOfferPaywall,
        devEarlyGenerationPaywallEnabled,
        isDev,
        isAdmin,
        billingState,
        stripeStatus,
        userTier,
    ]);

    const continueRender = useCallback(
        async (renderId: string) => {
            if (!user) return;

            setErr("");
            setLoading(true);

            try {
                const dref = doc(
                    db,
                    "kloner_users",
                    user.uid,
                    "kloner_renders",
                    renderId,
                );

                const snap = await getDocFromServer(dref);

                if (!snap.exists()) {
                    setErr("Preview not found.");
                    push("Preview not found", "err");
                    return;
                }

                const data = snap.data() as RenderDoc;

                // FIX: pass the doc, not the id
                const archivedPages = extractArchivedPageIdsFromRender(data);
                setActiveArchivedPageIds(archivedPages);

                const seoMetaByPage =
                    (data.seoMetaByPage as SeoMetaByPage | undefined) ?? null;

                let refSrc =
                    (data.referenceImage &&
                        (await resolveStorageUrl(data.referenceImage))) ||
                    (data.key && (await resolveStorageUrl(data.key))) ||
                    "";

                if (!refSrc) {
                    const byKey = data.key
                        ? shots.find((s) => s.path === data.key)
                        : undefined;
                    refSrc = byKey?.url || shots[0]?.url || "";
                }

                const rawHtml = data.html || "";

                // Strip everything before <!DOCTYPE html>
                let cleaned = rawHtml;
                const doctypeIndex = cleaned.indexOf("<!DOCTYPE html>");
                if (doctypeIndex !== -1) {
                    cleaned = cleaned.slice(doctypeIndex);
                }

                // Strip everything after the final </html>
                const lastHtmlClose = cleaned.lastIndexOf("</html>");
                if (lastHtmlClose !== -1) {
                    cleaned = cleaned.slice(0, lastHtmlClose + "</html>".length);
                }

                // Fallback: don't replace with empty document
                if (!cleaned.trim()) cleaned = rawHtml;

                // Persist sanitized document back to Firestore
                if (cleaned.trim() !== rawHtml.trim()) {
                    try {
                        await updateDoc(dref, {
                            html: cleaned,
                            updatedAt: serverTimestamp(),
                        });
                    } catch (err) {
                        console.warn("Failed to persist sanitized HTML", err);
                    }
                }

                setEditorHtml(cleaned);
                setEditorRefImg(refSrc);
                setActiveRenderId(renderId);
                setActiveSeoMetaByPage(seoMetaByPage);
                setEditorMode("website");
                setEditorOpen(true);
            } catch (e) {
                console.error("continueRender failed", e);
                setErr("Failed to open preview.");
                push("Failed to open preview", "err");
            } finally {
                setLoading(false);
            }
        },
        [user, shots, push],
    );



    const retryRender = useCallback(
        async ({ id, key }: { id: string; key?: string | null }) => {
            if (!user) return;
            if (!key) return;

            // Optimistic: clear error + mark as queued on the SAME card
            setRenders((prev) =>
                prev.map((r) =>
                    r.id === id
                        ? {
                            ...r,
                            status: "queued",
                            reason: "requeued_after_timeout",
                            progress: 5,
                        }
                        : r,
                ),
            );

            try {
                const body: any = {
                    keys: [key],
                    retry: true,
                    renderId: id,
                };

                // if this render had url metadata, send it along
                const existing = renders.find((r) => r.id === id);
                if (existing?.url) {
                    body.url = existing.url;
                    body.urlHash = existing.urlHash;
                    body.nameHint =
                        existing.nameHint ||
                        (() => {
                            try {
                                return new URL(existing.url as string).hostname;
                            } catch {
                                return null;
                            }
                        })();
                }

                const resp = await fetch("/api/preview/render", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify(body),
                });

                const j = (await resp.json().catch(() => ({}))) as any;

                if (resp.status === 202) {
                    push("Server accepted retry job", "ok");
                    await refreshRenders();
                    return;
                }

                if (isBackendFetchFailed502(resp.status, j)) {
                    recoverFromTransientRenderStart("Retry");
                    return;
                }

                if (!resp.ok || !j?.ok) {
                    const msg = j?.error || "Retry failed";
                    throw new Error(msg);
                }

                // Success path: refresh to pick up updated progress/status
                await refreshRenders();
                push("Retry started for this preview.", "ok");
            } catch (e: any) {
                const msg = e?.message || "Failed to retry render.";

                // Roll back optimistic change minimally back to error
                setRenders((prev) =>
                    prev.map((r) =>
                        r.id === id
                            ? {
                                ...r,
                                status: "error",
                                reason: "timeout_or_worker_shutdown",
                            }
                            : r,
                    ),
                );

                console.error("retryRender error", e);
                setErr?.(msg);
                push("Failed to retry render.", "err");
            }
        },
        [user, renders, refreshRenders, setRenders, setErr, push, isBackendFetchFailed502, recoverFromTransientRenderStart],
    );



    const discardRender = useCallback(
        async (renderId: string) => {
            if (!user) return;

            const ok = await showConfirm("Discard this editable preview?", "Discard Preview");
            if (!ok) return;

            setDeletingRender((m) => ({ ...m, [renderId]: true }));

            try {
                // fire-and-forget delete of ALL storage objects for this render
                try {
                    const csrf = await ensureSessionAndCsrf();
                    await fetch("/api/user-blob/delete", {
                        method: "POST",
                        headers: {
                            "content-type": "application/json",
                            ...(csrf ? { "x-csrf": csrf } : {}),
                        },
                        credentials: "include",
                        body: JSON.stringify({ renderId }),
                    });
                } catch (e) {
                    console.error("storage delete by renderId failed (non-fatal)", e);
                }

                // delete Firestore render + ai_edits (server-side recursive)
                const csrf = await ensureSessionAndCsrf();
                const resp = await fetch("/api/user-render/delete", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        ...(csrf ? { "x-csrf": csrf } : {}),
                    },
                    credentials: "include",
                    body: JSON.stringify({ renderId }),
                });

                if (!resp.ok) {
                    const j = await resp.json().catch(() => ({}));
                    throw new Error(j?.error || "Failed to discard preview.");
                }

                setRenders((prev) => prev.filter((r) => r.id !== renderId));
                push("Preview discarded", "ok");
            } catch (e: any) {
                setErr(e?.message || "Failed to discard preview.");
                push("Failed to discard preview", "err");
            } finally {
                setDeletingRender((m) => {
                    const n = { ...m };
                    delete n[renderId];
                    return n;
                });
            }
        },
        [user, push, setRenders, setDeletingRender, setErr]
    );


    const discardShot = useCallback(
        async (shot: Shot) => {
            if (!user || !docSnap) return;
            const ok = await showConfirm(
                "Delete this screenshot and all its previews?",
                "Delete Screenshot"
            );
            if (!ok) return;

            setErr("");
            setDeletingByKey((m) => ({
                ...m,
                [shot.path]: true,
            }));

            try {
                await deleteObject(
                    sRef(storage, shot.path)
                ).catch(() => { });

                const rCol = collection(
                    db,
                    "kloner_users",
                    user.uid,
                    "kloner_renders"
                );
                const rSnap = await getDocs(
                    query(rCol, where("key", "==", shot.path))
                );
                if (rSnap.empty === false) {
                    await Promise.all(
                        rSnap.docs.map((d) => deleteDoc(d.ref))
                    );
                }

                try {
                    await updateDoc(docSnap.ref, {
                        screenshotPaths: arrayRemove(shot.path),
                        updatedAt: serverTimestamp(),
                    } as any);
                } catch {
                    // ignore
                }

                setShots((prev) =>
                    prev.filter((s) => s.path !== shot.path)
                );
                setRenders((prev) =>
                    prev.filter((r) => r.key !== shot.path)
                );

                setPendingByKey((m) => {
                    const n = { ...m };
                    delete n[shot.path];
                    return n;
                });

                setOptimisticByKey((m) => {
                    const n = { ...m };
                    delete n[shot.path];
                    return n;
                });

                push("Screenshot deleted", "ok");
            } catch (e: any) {
                setErr(
                    e?.message || "Failed to delete screenshot."
                );
                push("Failed to delete screenshot", "err");
            } finally {
                setDeletingByKey((m) => {
                    const n = { ...m };
                    delete n[shot.path];
                    return n;
                });
            }
        },
        [user, docSnap, push]
    );

    async function refreshSingleRender(renderId: string) {
        if (!user) return;

        try {
            const renderRef = doc(db, "kloner_users", user.uid, "kloner_renders", renderId);
            const snap = await getDoc(renderRef);

            if (snap.exists()) {
                const data = snap.data() as RenderDoc;

                setRenders((prev) =>
                    prev.map((r) =>
                        r.id !== renderId
                            ? r
                            : {
                                ...r,
                                ...data,
                                lastExportedAt: data.lastExportedAt?.toDate?.() ?? data.lastExportedAt,
                            }
                    )
                );
            }
        } catch (err) {
            console.error("Failed to refresh single render:", err);
            // Fallback to full refresh
            await refreshRenders();
        }
    }

    function isRenderDeployed(r: RenderDoc): boolean {
        return !!(
            r.lastExportedAt &&
            r.lastDeployUrl &&
            (r.vercelProjectId || r.vercelProjectName)
        );
    }


    async function exportToVercel(opts: { html: string; name?: string; renderId?: string }) {
        const funnelStartMs = Date.now();
        setEditorOpen(false);

        const { html, name, renderId } = opts;
        const resolvedRenderId = renderId || activeRenderId || null;

        const trimmedNameInput = name?.trim() || "";
        const hasName = trimmedNameInput.length > 0;

        await recordDeployAnalytics(user, {
            lastExportFlowStartedAt: serverTimestamp(),
            lastExportFlowRenderId: resolvedRenderId ?? null,
            lastExportFlowUserTier: userTier ?? null,
            lastExportFlowSource: "editor_export_button",
        });

        if (!hasName) {
            const durationMs = Date.now() - funnelStartMs;
            await recordDeployAnalytics(
                user,
                {
                    lastExportFlowStatus: "missing_name",
                    lastExportFlowEndedAt: serverTimestamp(),
                    lastExportFlowDurationMs: durationMs,
                },
                ["missingNameCount"],
            );

            setDeployWizardBusy(false);
            setDeployWizardError(null);
            setDeployWizardStep(1);
            autoDeployTriggeredRef.current = false;

            if (resolvedRenderId) {
                setDeployWizardRenderId(resolvedRenderId);
                setDeployWizardProjectName("your-website");
            } else {
                setDeployWizardRenderId(null);
                setDeployWizardProjectName("");
            }

            setDeployWizardOpen(true);
            return;
        }

        if (userTier === "free") {
            const durationMs = Date.now() - funnelStartMs;
            await recordDeployAnalytics(
                user,
                {
                    lastExportFlowStatus: "paywall_blocked",
                    lastPaywallShownAt: serverTimestamp(),
                    lastExportFlowEndedAt: serverTimestamp(),
                    lastExportFlowDurationMs: durationMs,
                    lastPaywallReason: "export_to_vercel_free_tier",
                },
                ["paywallShownCount"],
            );

            if (deployWizardStep !== 5) {
                setDeployWizardBusy(false);
                setDeployWizardError(null);
                setDeployWizardStep(5);

                if (resolvedRenderId) {
                    setDeployWizardRenderId(resolvedRenderId);
                    const target = renders.find((r) => r.id === resolvedRenderId);
                    setDeployWizardProjectName(target?.nameHint || trimmedNameInput);
                } else {
                    setDeployWizardRenderId(null);
                    setDeployWizardProjectName(trimmedNameInput);
                }

                setDeployWizardOpen(true);
                push("Export and deploy are reserved for paid plans.", "warn");
            }
            return;
        }

        let projectName = trimmedNameInput;

        if (user && resolvedRenderId) {
            const renderRef = doc(db, "kloner_users", user.uid, "kloner_renders", resolvedRenderId);

            try {
                await updateDoc(renderRef, { nameHint: projectName });
                const snap = await getDoc(renderRef);
                if (snap.exists()) {
                    const data = snap.data() as any;
                    if (typeof data?.nameHint === "string") {
                        const dbName = data.nameHint.trim();
                        if (dbName) projectName = dbName;
                    }
                }
            } catch (err) {
                console.error("Failed to sync project name with Firestore", err);
            }
        }

        if (resolvedRenderId) setDeployWizardRenderId(resolvedRenderId);
        else setDeployWizardRenderId(null);

        setDeployWizardProjectName(projectName);
        setDeployWizardError(null);
        setDeployWizardStep(3);
        setDeployWizardOpen(true);
        setDeployWizardBusy(true);
        setDeployWizardLiveUrl(null);

        autoDeployTriggeredRef.current = true;

        if (resolvedRenderId) setDeployingRenderId(resolvedRenderId);

        push("Starting deployment…", "ok");

        const csrf = await ensureSessionAndCsrf();

        const archivedRoutes = getArchivedRoutesForRender(resolvedRenderId, renders);
        const scrubbedHtml = scrubArchivedRoutes(html, archivedRoutes);

        const finalHtml = await buildFinalExport({
            html: scrubbedHtml,
            user,
            draftId: resolvedRenderId,
            fallbackSeoMetaByPage: activeSeoMetaByPage as SeoMetaByPage | null,
        });

        const deployStartMs = Date.now();

        try {
            const r = await fetch("/api/user-deploy", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    ...(csrf ? { "x-csrf": csrf } : {}),
                },
                credentials: "include",
                body: JSON.stringify({
                    html: finalHtml,
                    projectName,
                    renderId: resolvedRenderId,
                }),
            });

            const j = (await r.json().catch(() => ({}))) as any;

            if (!r.ok || !j?.url) {
                const msg = j?.error || "Vercel deploy failed";
                const friendlyMsg = /don't have permission to create the project/i.test(msg)
                    ? "This Vercel account cannot create a new project here. Fix the account or team, then retry the deploy."
                    : msg;
                const nextRetryCount = deployWizardRetryCount + 1;
                setDeployWizardRetryCount(nextRetryCount);
                setDeployWizardRetryLockedUntil(Date.now() + computeDeployRetryDelayMs(nextRetryCount));
                const deployDurationMs = Date.now() - deployStartMs;
                const funnelDurationMs = Date.now() - funnelStartMs;

                await recordDeployAnalytics(
                    user,
                    {
                        lastExportFlowStatus: "deploy_failed",
                        lastDeployError: friendlyMsg,
                        lastDeployEndedAt: serverTimestamp(),
                        lastDeployDurationMs: deployDurationMs,
                        lastExportFlowEndedAt: serverTimestamp(),
                        lastExportFlowDurationMs: funnelDurationMs,
                        lastDeployProjectName: projectName,
                    },
                    ["deployErrorCount"],
                );

                setDeployWizardError(friendlyMsg);
                setDeployWizardLiveUrl(null);
                push(friendlyMsg, "err");
                console.error("Deploy failed", friendlyMsg);
                return;
            }

            const { url, vercelProjectId: apiProjectId, vercelProjectName: apiProjectName } = j;
            const now = new Date();

            // ✅ IMMEDIATE local state update with all deployment fields
            if (resolvedRenderId) {
                setRenders((prev) =>
                    prev.map((rr) =>
                        rr.id !== resolvedRenderId
                            ? rr
                            : {
                                ...rr,
                                lastDeployUrl: url,
                                lastExportedAt: now,
                                vercelProjectId: apiProjectId ?? rr.vercelProjectId ?? null,
                                vercelProjectName: apiProjectName ?? projectName ?? rr.vercelProjectName ?? null,
                                // ✅ Add explicit deployment flag
                                isDeployed: true,
                            },
                    ),
                );
            }

            setDeployWizardLiveUrl(url);
            autoDeployTriggeredRef.current = true;

            // ✅ Update Firestore with all deployment fields
            if (user && resolvedRenderId) {
                await updateDoc(doc(db, "kloner_users", user.uid, "kloner_renders", resolvedRenderId), {
                    lastExportedAt: serverTimestamp(),
                    lastDeployUrl: url,
                    vercelProjectId: apiProjectId ?? null,
                    vercelProjectName: apiProjectName ?? projectName ?? null,
                    isDeployed: true,
                });
            }

            const deployDurationMs = Date.now() - deployStartMs;
            const funnelDurationMs = Date.now() - funnelStartMs;

            await recordDeployAnalytics(
                user,
                {
                    lastExportFlowStatus: "deployed",
                    lastDeployUrl: url,
                    lastDeployProjectId: apiProjectId ?? null,
                    lastDeployProjectName: apiProjectName ?? projectName ?? null,
                    lastDeployCompletedAt: serverTimestamp(),
                    lastDeployDurationMs: deployDurationMs,
                    lastExportFlowEndedAt: serverTimestamp(),
                    lastExportFlowDurationMs: funnelDurationMs,
                    lastUserTierAtDeploy: userTier ?? null,
                    lastRenderIdAtDeploy: resolvedRenderId ?? null,
                },
                ["deploySuccessCount"],
            );

            try {
                localStorage.setItem("kloner.deployments.hasUnseen", "1");
            } catch {
                // ignore
            }

            setShowDeployNextSteps(true);
            push("Deployed successfully!", "ok");

            // ✅ CRITICAL: Force refresh of this specific render to reflect deployment state
            if (resolvedRenderId) {
                await refreshSingleRender(resolvedRenderId);
            } else {
                await refreshRenders();
            }

        } catch (err: any) {
            const rawMsg = err?.message || "Deploy failed.";
            const friendlyMsg = /don't have permission to create the project/i.test(rawMsg)
                ? "This Vercel account or team cannot create a new project here. Fix the account or team, then retry the deploy."
                : rawMsg;
            const nextRetryCount = deployWizardRetryCount + 1;
            setDeployWizardRetryCount(nextRetryCount);
            setDeployWizardRetryLockedUntil(Date.now() + computeDeployRetryDelayMs(nextRetryCount));
            setDeployWizardError(friendlyMsg);
            const deployDurationMs = Date.now() - deployStartMs;
            const funnelDurationMs = Date.now() - funnelStartMs;

            await recordDeployAnalytics(
                user,
                {
                    lastExportFlowStatus: "deploy_error",
                    lastDeployError: friendlyMsg,
                    lastDeployEndedAt: serverTimestamp(),
                    lastDeployDurationMs: deployDurationMs,
                    lastExportFlowEndedAt: serverTimestamp(),
                    lastExportFlowDurationMs: funnelDurationMs,
                    lastDeployProjectName: projectName,
                },
                ["deployErrorCount"],
            );

            setDeployWizardError(friendlyMsg);
            setDeployWizardLiveUrl(null);
            void reportDeployWizardFailure({
                scope: "render",
                code: "DEPLOY_REQUEST_FAILED",
                message: friendlyMsg,
                statusCode: 500,
                phase: "client_deploy_exception",
                attempt: nextRetryCount,
                errorName: err?.name || "Error",
                stack: err?.stack || null,
                extra: {
                    rawMsg,
                    url: targetUrl || undefined,
                    projectName,
                    renderId: resolvedRenderId,
                },
            });
            push(friendlyMsg, "err");
            console.error("Deploy failed", err);
        } finally {
            setDeployingRenderId(null);
            setDeployWizardBusy(false);
        }
    }

    const activeRender = useMemo(
        () => renders.find((r) => r.id === activeRenderId) || null,
        [renders, activeRenderId]
    );

    const saveDraft = useCallback(
        async (payload: {
            draftId?: string;
            html: string;
            meta: {
                nameHint?: string;
                device: any;
                mode: any;
                pageId?: string;
                archivedPageIds?: string[];
            };
            version: number;
        }) => {
            if (!user) return;

            const rid = payload.draftId || activeRenderId;
            const trimmedNameHint =
                typeof payload.meta?.nameHint === "string"
                    ? payload.meta.nameHint.trim()
                    : "";

            const safeNameHint =
                trimmedNameHint ||
                (isHttpUrl(targetUrl) ? new URL(targetUrl).hostname : null);

            const safeArchivedPageIds = Array.isArray(
                payload.meta?.archivedPageIds
            )
                ? payload.meta.archivedPageIds.filter(Boolean)
                : [];

            const baseMeta = {
                // meta is just for editor context, not the canonical archive list
                device: payload.meta.device,
                mode: payload.meta.mode,
                pageId: payload.meta.pageId || "/",
                ...(safeNameHint ? { nameHint: safeNameHint } : {}),
            };

            if (!rid) {
                const created = await addDoc(
                    collection(
                        db,
                        "kloner_users",
                        user.uid,
                        "kloner_renders"
                    ),
                    {
                        url: targetUrl || null,
                        urlHash: targetUrl ? hash64(targetUrl) : null,
                        key: null,
                        referenceImage: editorRefImg || null,
                        html: payload.html,
                        nameHint: safeNameHint,
                        status: "ready",
                        archived: false,
                        archivedPageIds: safeArchivedPageIds,
                        version: payload.version || 1,
                        createdAt: serverTimestamp(),
                        updatedAt: serverTimestamp(),
                        meta: baseMeta,
                    } as any
                );

                setActiveRenderId(created.id);
                push("Draft saved", "ok");
                await refreshRenders();
            } else {
                await setDoc(
                    doc(
                        db,
                        "kloner_users",
                        user.uid,
                        "kloner_renders",
                        rid
                    ),
                    {
                        url: targetUrl || null,
                        urlHash: targetUrl ? hash64(targetUrl) : null,
                        html: payload.html,
                        referenceImage: editorRefImg || null,
                        nameHint: safeNameHint,
                        archivedPageIds: safeArchivedPageIds,
                        version: payload.version || 1,
                        updatedAt: serverTimestamp(),
                        meta: baseMeta,
                    },
                    { merge: true }
                );

                push("Draft updated", "ok");
                await refreshRenders();
            }
        },
        [
            user,
            activeRenderId,
            targetUrl,
            editorRefImg,
            refreshRenders,
            push,
        ]
    );


    const shotsPollRef =
        useRef<ReturnType<typeof setInterval> | null>(null);


    useEffect(
        () => () => {
            if (shotsPollRef.current)
                clearInterval(shotsPollRef.current);
        },
        []
    );

    const [activeArchivedPageIds, setActiveArchivedPageIds] = useState<string[]>(
        []
    );


    const handleArchivedPageIdsChange = useCallback(
        async (ids: string[]) => {
            console.log("[Dashboard] handleArchivedPageIdsChange", {
                renderId: activeRenderId,
                ids,
            });

            setActiveArchivedPageIds(ids);

            if (!user || !activeRenderId) {
                console.warn(
                    "[Dashboard] handleArchivedPageIdsChange missing user or activeRenderId",
                    { user: !!user, activeRenderId }
                );
                return;
            }

            try {
                const dref = doc(
                    db,
                    "kloner_users",
                    user.uid,
                    "kloner_renders",
                    activeRenderId
                );

                await updateDoc(dref, {
                    archivedPageIds: ids,
                    updatedAt: serverTimestamp(),
                });

                console.log(
                    "[Deployments] archivedPageIds persisted to Firestore",
                    {
                        renderId: activeRenderId,
                        ids,
                    }
                );
            } catch (err) {
                console.error(
                    "[Deployments] failed to persist archivedPageIds",
                    err
                );
            }
        },
        [user, activeRenderId]
    );

    useEffect(() => {
        if (didAutoSelectRef.current) return;
        if (
            !urlsLoading &&
            !targetUrl &&
            urls.length > 0
        ) {
            didAutoSelectRef.current = true;
            const first = ensureHttp(urls[0].url);
            router.replace(
                `/dashboard/view?u=${encodeURIComponent(
                    first
                )}`,
                { scroll: false }
            );
        }
    }, [urlsLoading, targetUrl, urls, router]);

    // ───────── deploy wizard state: project name → vercel → deploy ─────────

    const autoDeployTriggeredRef = useRef(false);

    const [vercelInlineConnecting, setVercelInlineConnecting] = useState(false);
    const [vercelInlineError, setVercelInlineError] = useState<string | null>(null);

    const searchParams = useSearchParams();

    // ───────── connect to Vercel from inside the wizard ─────────

    async function handleConnectVercelFromWizard() {
        const u = auth.currentUser;
        if (!VERCEL_INTEGRATION_SLUG || !u) {
            console.error("Missing integration slug or user not signed in");
            return;
        }

        setVercelInlineError(null);
        setVercelInlineConnecting(true);

        try {
            if (!(await bootstrapServerSession({ forceRefresh: true, reason: "vercel_oauth_start" }))) {
                throw new Error("Sign in again before connecting Vercel.");
            }
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            const state = Array.from(bytes)
                .map((b) => b.toString(16).padStart(2, "0"))
                .join("");

            // persist which render this wizard was for + project name
            if (deployWizardRenderId) {
                try {
                    const payload = {
                        renderId: deployWizardRenderId,
                        projectName: deployWizardProjectName,
                    };
                    localStorage.setItem(
                        "kloner_vercel_pending_deploy",
                        JSON.stringify(payload),
                    );
                } catch {
                    // non-fatal
                }
            }

            // csrf for OAuth
            localStorage.setItem("kloner_vercel_latest_csrf", state);
            document.cookie = [
                `vercel_oauth_state=${state}`,
                "Path=/",
                "Max-Age=600",
                "SameSite=Lax",
            ].join("; ");

            // tell callback where to send the user back to
            const returnTo = `/dashboard/view?vercel=connected`;
            document.cookie = [
                `vercel_oauth_return=${encodeURIComponent(returnTo)}`,
                "Path=/",
                "Max-Age=600",
                "SameSite=Lax",
            ].join("; ");

            const link = `https://vercel.com/integrations/${VERCEL_INTEGRATION_SLUG}/new?state=${state}`;
            window.location.assign(link);
        } catch (e) {
            console.error("Inline Vercel connect failed to start", e);
            setVercelInlineError("Could not start the connection. Sign in again and retry.");
            setVercelInlineConnecting(false);
        }
    }

    async function handleConnectVercelForAppDeployWizard() {
        const u = auth.currentUser;
        if (!VERCEL_INTEGRATION_SLUG || !u) {
            console.error("Missing integration slug or user not signed in");
            setAppDeployWizardError("Sign in to connect Vercel.");
            return;
        }

        setAppDeployWizardError(null);
        setAppDeployWizardConnecting(true);

        try {
            if (!(await bootstrapServerSession({ forceRefresh: true, reason: "vercel_oauth_start" }))) {
                throw new Error("Sign in again before connecting Vercel.");
            }
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            const state = Array.from(bytes)
                .map((b) => b.toString(16).padStart(2, "0"))
                .join("");

            // Persist which app this deploy was for so we can resume after OAuth redirect.
            try {
                const payload = {
                    appId: appDeployWizardAppId,
                    appName: appDeployWizardAppName,
                    startedAt: Date.now(),
                };
                localStorage.setItem(
                    "kloner_vercel_pending_app_deploy",
                    JSON.stringify(payload),
                );
            } catch {
                // ignore
            }

            localStorage.setItem("kloner_vercel_latest_csrf", state);
            document.cookie = [
                `vercel_oauth_state=${state}`,
                "Path=/",
                "Max-Age=600",
                "SameSite=Lax",
            ].join("; ");

            const appIdParam = appDeployWizardAppId
                ? `&appId=${encodeURIComponent(appDeployWizardAppId)}`
                : "";
            const returnTo = `/dashboard/view?appVercel=connected&flow=appDeploy${appIdParam}`;
            document.cookie = [
                `vercel_oauth_return=${encodeURIComponent(returnTo)}`,
                "Path=/",
                "Max-Age=600",
                "SameSite=Lax",
            ].join("; ");

            const link = `https://vercel.com/integrations/${VERCEL_INTEGRATION_SLUG}/new?state=${state}`;
            window.location.assign(link);
        } catch (e) {
            console.error("Inline Vercel connect failed to start", e);
            setAppDeployWizardError("Could not start the connection. Sign in again and retry.");
            setAppDeployWizardConnecting(false);
        }
    }

    // Reconnect after a deploy failed with 409 VERCEL_RECONNECT_REQUIRED: drop
    // the dead connection, then run the normal wizard connect, which returns
    // to this wizard and auto-retries the deploy. A failed disconnect never
    // blocks the reconnect: a successful OAuth grant overwrites the doc.
    async function handleReconnectVercelForAppDeployWizard() {
        if (appDeployWizardConnecting) return;
        setAppDeployWizardConnecting(true);
        try {
            const csrf = await ensureSessionAndCsrf().catch(() => null);
            await fetch("/api/vercel/disconnect", {
                method: "POST",
                headers: {
                    ...(csrf ? { "x-csrf": csrf } : {}),
                },
                credentials: "include",
            }).catch(() => null);
        } catch {
            // ignore; the reconnect proceeds anyway
        }
        await handleConnectVercelForAppDeployWizard();
    }

    // ───────── on OAuth callback (?vercel=connected) restore *legacy* wizard state ─────────

    useEffect(() => {
        const v = searchParams.get("vercel");
        if (v !== "connected") return;

        // ensure latest status from backend
        const token = ++appDeployWizardRestoreTokenRef.current;
        void (async () => {
            await refreshVercelStatus();
            if (appDeployWizardRestoreTokenRef.current !== token) return;

            const callbackFlow = searchParams.get("flow") || "";

            if (callbackFlow === "images") {
                const callbackKey = `kloner_vercel_images_connected_notice:${searchParams.toString()}`;
                try {
                    if (window.sessionStorage.getItem(callbackKey) === "1") {
                        return;
                    }
                    window.sessionStorage.setItem(callbackKey, "1");
                } catch {
                    // ignore
                }

                try {
                    const raw = localStorage.getItem("kloner_vercel_pending_ai_images");
                    const parsed = raw ? JSON.parse(raw) : null;
                    const appId = typeof parsed?.appId === "string" ? parsed.appId.trim() : "";
                    if (appId) {
                        localStorage.removeItem("kloner_vercel_pending_ai_images");
                    }
                } catch {
                    // ignore
                }

                try {
                    const url = new URL(window.location.href);
                    const params = url.searchParams;
                    params.delete("vercel");
                    params.delete("flow");
                    params.delete("appId");
                    const qs = params.toString();
                    const next = qs ? `${url.pathname}?${qs}` : url.pathname;
                    router.replace(next, { scroll: false });
                } catch {
                    // ignore
                }

                await showAlert(
                    "Your Vercel account is connected. You can return to the Images tab to upload files.",
                    "Vercel connected",
                );

                return;
            }

            // If the user was in the *App Deploy* wizard when they connected Vercel,
            // resume that flow even if the callback landed on the legacy `vercel=connected` param.
            // This protects against older return URLs and cross-flow connects.
            let pendingAppDeploy:
                | { appId?: string | null; appName?: string | null; startedAt?: number | null }
                | null = null;
            try {
                const raw = localStorage.getItem("kloner_vercel_pending_app_deploy");
                if (raw) pendingAppDeploy = JSON.parse(raw);
            } catch {
                pendingAppDeploy = null;
            }

            // Ignore very old pending markers (e.g. user aborted OAuth days ago).
            try {
                const startedAt = Number((pendingAppDeploy as any)?.startedAt || 0);
                const MAX_AGE_MS = 15 * 60 * 1000;
                if (startedAt && Number.isFinite(startedAt) && Date.now() - startedAt > MAX_AGE_MS) {
                    pendingAppDeploy = null;
                    localStorage.removeItem("kloner_vercel_pending_app_deploy");
                }
            } catch {
                // ignore
            }

            const appIdFromQuery = searchParams.get("appId");
            const appDeployWizardHasId = !!appDeployWizardAppId;
            const isAppDeployFlow =
                (appDeployWizardOpen && appDeployWizardHasId) ||
                callbackFlow === "appDeploy" ||
                !!pendingAppDeploy?.appId;

            if (isAppDeployFlow) {
                const nextAppId =
                    (typeof pendingAppDeploy?.appId === "string" && pendingAppDeploy.appId) ||
                    (appDeployWizardHasId ? appDeployWizardAppId : null) ||
                    (callbackFlow === "appDeploy" && typeof appIdFromQuery === "string" ? appIdFromQuery : null) ||
                    null;

                if (nextAppId) {
                    const nextAppName =
                        (typeof pendingAppDeploy?.appName === "string" && pendingAppDeploy.appName) ||
                        appDeployWizardAppName ||
                        "";

                    if (appDeployWizardRestoreTokenRef.current !== token) return;

                    setAppDeployWizardAppId(nextAppId);
                    setAppDeployWizardAppName(nextAppName);
                    setAppDeployWizardError(null);
                    setAppDeployWizardErrorCode(null);
                    setAppDeployWizardBusy(false);
                    setAppDeployWizardConnecting(false);
                    setAppDeployWizardLiveUrl(null);
                    setAppDeployWizardRetryCount(0);
                    setAppDeployWizardRetryLockedUntil(0);
                    setAppDeployWizardOpen(true);

                    if (appDeployWizardRestoreTokenRef.current !== token) return;

                    try {
                        localStorage.removeItem("kloner_vercel_pending_app_deploy");
                    } catch {
                        // ignore
                    }

                    await refreshUserTierNow();
                    if (appDeployWizardRestoreTokenRef.current !== token) return;

                    setAppDeployWizardStep(3);
                    autoAppDeployTriggeredRef.current = true;

                    // Clean up callback params so refresh/back doesn't re-run.
                    try {
                        if (appDeployWizardRestoreTokenRef.current !== token) return;
                        const url = new URL(window.location.href);
                        const params = url.searchParams;
                        params.delete("vercel");
                        params.delete("flow");
                        params.delete("appId");
                        const qs = params.toString();
                        const next = qs ? `${url.pathname}?${qs}` : url.pathname;
                        router.replace(next, { scroll: false });
                    } catch {
                        // ignore
                    }

                    return;
                }
            }

            let pending: { renderId?: string; projectName?: string } | null = null;
            try {
                const raw = localStorage.getItem("kloner_vercel_pending_deploy");
                if (raw) pending = JSON.parse(raw);
            } catch {
                pending = null;
            }

            if (pending?.renderId) {
                setDeployWizardRenderId(pending.renderId);
                setDeployWizardProjectName(pending.projectName || "");
            }

            // If we were connecting Vercel from App Builder preview, restore that overlay only
            // when there is no pending deploy resume to process.
            if (!pending?.renderId) {
                let pendingApp: { appId?: string } | null = null;
                try {
                    const raw = localStorage.getItem("kloner_vercel_pending_app_preview");
                    if (raw) pendingApp = JSON.parse(raw);
                } catch {
                    pendingApp = null;
                }

                if (pendingApp?.appId) {
                    if (appDeployWizardRestoreTokenRef.current !== token) return;
                    void openAppBuilderWithCookieGate(pendingApp.appId);
                    return;
                }
            }

            autoDeployTriggeredRef.current = false;
            setDeployWizardError(null);
            setDeployWizardBusy(false);
            setDeployWizardRetryCount(0);
            setDeployWizardRetryLockedUntil(0);
            setDeployWizardOpen(true);
            setDeployWizardStep(2);

            // Clean up callback param so refresh/back doesn't re-run.
            try {
                const url = new URL(window.location.href);
                const params = url.searchParams;
                params.delete("vercel");
                const qs = params.toString();
                const next = qs ? `${url.pathname}?${qs}` : url.pathname;
                router.replace(next, { scroll: false });
            } catch {
                // ignore
            }

            try {
                localStorage.removeItem("kloner_vercel_pending_deploy");
            } catch {
                // ignore
            }
        })();
    }, [
        searchParams,
        refreshVercelStatus,
        refreshUserTierNow,
        router,
        openAppBuilderWithCookieGate,
        appDeployWizardOpen,
        appDeployWizardAppId,
        appDeployWizardAppName,
    ]);

    // ───────── on OAuth callback (?appVercel=connected) restore *app* wizard only ─────────

    useEffect(() => {
        const v = searchParams.get("appVercel");
        if (v !== "connected") return;

        const token = ++appDeployWizardRestoreTokenRef.current;

        // Consume the callback URL immediately so a refresh cannot replay the modal.
        try {
            const url = new URL(window.location.href);
            const params = url.searchParams;
            params.delete("appVercel");
            params.delete("flow");
            params.delete("appId");
            const qs = params.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;
            router.replace(next, { scroll: false });
        } catch {
            // ignore
        }

        void (async () => {
            await refreshVercelStatus();
            if (appDeployWizardRestoreTokenRef.current !== token) return;

            const appDeployFlow = searchParams.get("flow") || "";

            // If we connected Vercel from the app deploy wizard, resume that flow (auto-deploy).
            let pendingAppDeploy: { appId?: string | null; appName?: string | null; startedAt?: number | null } | null = null;
            try {
                const raw = localStorage.getItem("kloner_vercel_pending_app_deploy");
                if (raw) pendingAppDeploy = JSON.parse(raw);
            } catch {
                pendingAppDeploy = null;
            }

            const appIdFromQuery = searchParams.get("appId");

            // Ignore very old pending markers (e.g. user aborted OAuth days ago).
            try {
                const startedAt = Number((pendingAppDeploy as any)?.startedAt || 0);
                const MAX_AGE_MS = 15 * 60 * 1000;
                if (startedAt && Number.isFinite(startedAt) && Date.now() - startedAt > MAX_AGE_MS) {
                    pendingAppDeploy = null;
                    localStorage.removeItem("kloner_vercel_pending_app_deploy");
                }
            } catch {
                // ignore
            }

            const isAppDeployFlow = appDeployFlow === "appDeploy" || !!pendingAppDeploy?.appId;

            if (isAppDeployFlow) {
                const nextAppId =
                    (typeof pendingAppDeploy?.appId === "string" && pendingAppDeploy.appId) ||
                    (appDeployFlow === "appDeploy" && typeof appIdFromQuery === "string" ? appIdFromQuery : null) ||
                    null;
                const nextAppName =
                    (typeof pendingAppDeploy?.appName === "string" && pendingAppDeploy.appName) ||
                    "";

                setAppDeployWizardAppId(nextAppId);
                setAppDeployWizardAppName(nextAppName);
                setAppDeployWizardError(null);
                setAppDeployWizardBusy(false);
                setAppDeployWizardConnecting(false);
                setAppDeployWizardLiveUrl(null);
                setAppDeployWizardRetryCount(0);
                setAppDeployWizardRetryLockedUntil(0);
                setAppDeployWizardOpen(true);

                if (appDeployWizardRestoreTokenRef.current !== token) return;

                try {
                    localStorage.removeItem("kloner_vercel_pending_app_deploy");
                } catch {
                    // ignore
                }

                await refreshUserTierNow();
                if (appDeployWizardRestoreTokenRef.current !== token) return;

                setAppDeployWizardStep(3);
                autoAppDeployTriggeredRef.current = true;

                return;
            }

            // We no longer connect Vercel as part of the create-app flow.
            // If a non-deploy callback lands here (e.g. stale cookies), just clean up params.

            // Clean up callback params so refresh/back doesn't reopen flows.
            try {
                const url = new URL(window.location.href);
                const params = url.searchParams;
                params.delete("appVercel");
                params.delete("flow");
                params.delete("appId");
                const qs = params.toString();
                const next = qs ? `${url.pathname}?${qs}` : url.pathname;
                router.replace(next, { scroll: false });
            } catch {
                // ignore
            }
        })();
    }, [searchParams, refreshVercelStatus, refreshUserTierNow, router]);

    // ───────── step 1: start wizard from a render card ─────────

    const startDeployWizard = useCallback(
        (render: { id: string; nameHint?: string | null }) => {
            setDeployWizardRenderId(render.id);
            setDeployWizardProjectName("");
            setDeployWizardStep(1);
            setDeployWizardError(null);
            setDeployWizardOpen(true);
            setDeployWizardRetryCount(0);
            setDeployWizardRetryLockedUntil(0);
            autoDeployTriggeredRef.current = false;
        },
        [],
    );

    const closeDeployWizard = useCallback(() => {
        setDeployWizardOpen(false);
        setDeployWizardBusy(false);
        setDeployWizardError(null);
        setDeployWizardStep(1);
        setDeployWizardProjectName("");
        setDeployWizardRenderId(null);
        setDeployWizardLiveUrl(null);
        setDeployWizardRetryCount(0);
        setDeployWizardRetryLockedUntil(0);
        setShowDeployNextSteps(false);
        setDeployingRenderId(null);
        autoDeployTriggeredRef.current = false;

        try {
            const url = new URL(window.location.href);
            const params = url.searchParams;

            // strip all wizard/billing/vercel flags that could reopen it
            params.delete("wizard");
            params.delete("step");
            params.delete("billing");
            params.delete("render");
            params.delete("vercel");
            params.delete("upgraded");

            const qs = params.toString();
            const next = qs ? `${url.pathname}?${qs}` : url.pathname;

            router.replace(next, { scroll: false });
        } catch (e) {
            console.error("Failed to clear wizard query params on close", e);
        }
    }, [router]);


    // ───────── auto-advance from step 2 → 3 only if we have a render id ─────────

    useEffect(() => {
        if (!deployWizardOpen) return;
        if (deployWizardStep !== 2) return;
        if (vercelChecking) return;
        if (vercelStatus !== "connected") return;
        if (!deployWizardRenderId) return; // no target → do not advance

        const t = setTimeout(() => {
            setDeployWizardStep(3);
        }, 1200); // short “connected” flash

        return () => clearTimeout(t);
    }, [
        deployWizardOpen,
        deployWizardStep,
        vercelStatus,
        vercelChecking,
        deployWizardRenderId,
    ]);

    // ───────── actual deploy call ─────────

    const submitDeployWizard = useCallback(
        async (target: { id: string; html: string; nameHint?: string | null }) => {
            setDeployWizardBusy(true);
            setDeployWizardError(null);

            try {
                await exportToVercel({
                    html: target.html,
                    name: deployWizardProjectName || "Untitled",
                    renderId: target.id,
                });
            } catch (e) {
                console.error("Deploy failed", e);
                setDeployWizardError(
                    "We couldn’t finish the deploy. Please check the error notification, and try again.",
                );
            } finally {
                setDeployWizardBusy(false);
            }
        },
        [deployWizardProjectName, exportToVercel],
    );

    // ───────── auto-deploy exactly once when we land on step 3 ─────────

    useEffect(() => {
        if (!deployWizardOpen) return;
        if (deployWizardStep !== 3) return;
        if (deployWizardBusy) return;
        if (!deployWizardRenderId) return;
        if (!renders || renders.length === 0) return;
        if (autoDeployTriggeredRef.current) return;

        const target = renders.find((r) => r.id === deployWizardRenderId);
        if (!target || !target.html?.trim()) return;

        autoDeployTriggeredRef.current = true;
        void submitDeployWizard(target as any);
    }, [
        deployWizardOpen,
        deployWizardStep,
        deployWizardBusy,
        deployWizardRenderId,
        renders,
        submitDeployWizard,
    ]);


    /* ───────── UI state / labels ───────── */

    const step1Done = !!activeUrlDoc;
    const step2Done = shots.length > 0;
    const step3Done =
        renders.length > 0 && Object.keys(optimisticByKey).length === 0;
    const step4Done =
        step3Done &&
        renders.some((r) => (r as any).lastExportedAt);

    const shouldHighlightCreateWebsiteCta = useMemo(() => {
        const normalizedTarget = validateAndNormalizePublicHttpUrl(targetUrl || "");
        const targetCanonical = normalizedTarget ? normUrl(normalizedTarget) : "";
        const isCurrentUrlSuccessfullyScanned =
            !!targetCanonical && successfulScannedUrls.some((u) => normUrl(u) === targetCanonical);

        if (!isCurrentUrlSuccessfullyScanned) return false;

        const isDev = process.env.NODE_ENV !== "production";
        if (isDev) return true;

        return !hasAnyRenderDoc && !hasAnyAppDoc;
    }, [hasAnyAppDoc, hasAnyRenderDoc, successfulScannedUrls, targetUrl]);

    const shouldPulseCreateWebsitePlus =
        !!targetUrl &&
        captureStatus === "ready" &&
        !nextJsGenerationPendingUrl &&
        !hasAnyRenderDoc &&
        !hasAnyAppDoc;

    const forceTrialPromptInDev = process.env.NODE_ENV !== "production";
    const isPaidOrTrialingTier = hasSubscriptionAccess(billingState);
    const isFreeTierNotTrialing = userTier === "free" && !isPaidOrTrialingTier;
    const isTourEligible = !loading && isPaidOrTrialingTier;
    const shouldForcePreviewTourInDev = process.env.NODE_ENV !== "production";

    useEffect(() => {
        const wasOpen = previousEditorOpenRef.current;
        if (editorOpen && !wasOpen) {
            const eligible = forceTrialPromptInDev
                ? true
                : shouldShowTrialPromptForSession(
                    RENDER_TRIAL_SESSION_STORAGE_KEY,
                    FIRST_GEN_TRIAL_SESSION_INTERVAL,
                );
            setRenderTrialSessionEligible(eligible);
        }
        if (!editorOpen && wasOpen) {
            setRenderTrialSessionEligible(false);
        }
        previousEditorOpenRef.current = editorOpen;
    }, [editorOpen, forceTrialPromptInDev]);

    useEffect(() => {
        const wasOpen = previousAppBuilderOpenRef.current;
        if (appBuilderOpen && !wasOpen) {
            const eligible = forceTrialPromptInDev
                ? true
                : shouldShowTrialPromptForSession(
                    APP_BUILDER_TRIAL_SESSION_STORAGE_KEY,
                    FIRST_GEN_TRIAL_SESSION_INTERVAL,
                );
            setAppBuilderTrialSessionEligible(eligible && !firstGenerationTrialPromptShown);
        }
        if (!appBuilderOpen && wasOpen) {
            setAppBuilderTrialSessionEligible(false);
        }
        previousAppBuilderOpenRef.current = appBuilderOpen;
    }, [appBuilderOpen, forceTrialPromptInDev, firstGenerationTrialPromptShown]);

    const markFirstGenerationTrialPromptAsShown = useCallback(
        async (source: "kloner_app" | "kloner_render") => {
            if (!user || forceTrialPromptInDev) return;
            try {
                await setDoc(
                    doc(db, "kloner_users", user.uid),
                    {
                        offers: {
                            firstGenerationTrialPromptShown: true,
                            firstGenerationTrialPromptSource: source,
                            firstGenerationTrialPromptShownAt: serverTimestamp(),
                        },
                    },
                    { merge: true },
                );
            } catch (err) {
                console.warn("[billing] failed to persist first-generation trial prompt flag", err);
            }
        },
        [user, forceTrialPromptInDev],
    );

    const showUrlAccessInError = useMemo(() => {
        if (!err) return false;
        return /not able to process this url|url failed to process/i.test(err);
    }, [err]);

    const safeErrorUrl = useMemo(() => {
        if (!showUrlAccessInError) return "";
        const normalized = validateAndNormalizePublicHttpUrl(targetUrl || "");
        return normalized ? normUrl(normalized) : "";
    }, [showUrlAccessInError, targetUrl]);

    useEffect(() => {
        if (!err) {
            setUrlGenerationErrorDetails("");
        }
    }, [err]);

    const isUrlProcessingError = Boolean(err) && (
        showActiveUrlIssueWarning ||
        /failed to process|unable to process|couldn't finish capturing this URL|failed to queue URL capture/i.test(err)
    );

    const shouldSuppressCaptureIssueNotice = Boolean(err) || showActiveUrlIssueWarning || isUrlProcessingError;

    const activeUrlProceedableCertainty = Boolean(activeUrlDoc && !activeUrlCannotGenerate && !isUrlProcessingError);

    useEffect(() => {
        const urlKey = targetUrl ? normUrl(targetUrl) : "";
        const prev = capturePrevStatusRef.current;
        capturePrevStatusRef.current = captureStatus;

        // Clear on URL change / navigation.
        if (!urlKey) {
            setSuccess("");
            captureSuccessShownForUrlRef.current = "";
            return;
        }

        if (captureStatus === "queued" || captureStatus === "processing") {
            setSuccess("");
            return;
        }

        if (
            captureStatus !== "ready" ||
            err ||
            info ||
            captureIssueNotice ||
            showActiveUrlIssueWarning ||
            isUrlProcessingError ||
            activeUrlCannotGenerate
        ) {
            return;
        }

        const wasInFlight = prev === "queued" || prev === "processing";
        if (!wasInFlight) return;

        if (captureSuccessShownForUrlRef.current === urlKey) return;
        captureSuccessShownForUrlRef.current = urlKey;
    }, [
        captureStatus,
        targetUrl,
        err,
        info,
        captureIssueNotice,
        showActiveUrlIssueWarning,
        isUrlProcessingError,
        activeUrlCannotGenerate,
    ]);

    /* ───────── collections grouping ───────── */

    const groupedShots = useMemo(() => {
        if (!shots || shots.length === 0) return [];

        const groupsMap = new Map<
            string,
            { snapshotId: string; snapshotCreatedAt?: string; items: Shot[] }
        >();

        for (const s of shots) {
            const id = s.snapshotId || "ungrouped";

            let group = groupsMap.get(id);
            if (!group) {
                group = {
                    snapshotId: id,
                    snapshotCreatedAt: s.snapshotCreatedAt,
                    items: [],
                };
                groupsMap.set(id, group);
            }
            group.items.push(s);
        }

        const groups = Array.from(groupsMap.values());

        // newest snapshot first if we have timestamps
        groups.sort((a, b) => {
            const at = a.snapshotCreatedAt || "";
            const bt = b.snapshotCreatedAt || "";
            if (!at && !bt) return 0;
            if (!at) return 1;
            if (!bt) return -1;
            return at < bt ? 1 : at > bt ? -1 : 0;
        });

        return groups;
    }, [shots]);

    // somewhere above the JSX return in this component:
    const hasGhostPending = !err && groupedShots.some((group, groupIndex) => {
        if (groupIndex > 0) return false;
        return group.items.some((s) => pendingByKey[s.path]);
    });


    // exit offer
    const STEP5_SALE_MS = 15 * 60 * 1000;

    const STEP5_SALE_PREFIX = "kloner_step5_sale_endsAt:";

    function isQuotaExceededError(err: unknown) {
        const anyErr = err as any;
        const name = typeof anyErr?.name === "string" ? anyErr.name : "";
        const code = anyErr?.code;
        return (
            name === "QuotaExceededError" ||
            name === "NS_ERROR_DOM_QUOTA_REACHED" ||
            code === 22 ||
            code === 1014
        );
    }

    function safeLocalStorageGet(key: string) {
        try {
            return window.localStorage.getItem(key);
        } catch {
            return null;
        }
    }

    function cleanupStep5SaleKeys(keepKey?: string) {
        try {
            const now = Date.now();
            for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
                const k = window.localStorage.key(i);
                if (!k) continue;
                if (!k.startsWith(STEP5_SALE_PREFIX)) continue;
                if (keepKey && k === keepKey) continue;

                const raw = safeLocalStorageGet(k);
                const parsed = raw ? Number(raw) : 0;
                // Prefer removing obviously bad/expired entries first.
                if (!parsed || !Number.isFinite(parsed) || parsed < now) {
                    window.localStorage.removeItem(k);
                }
            }

            // If we're still tight on quota, drop all remaining sale keys (they're not critical state).
            for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
                const k = window.localStorage.key(i);
                if (!k) continue;
                if (!k.startsWith(STEP5_SALE_PREFIX)) continue;
                if (keepKey && k === keepKey) continue;
                window.localStorage.removeItem(k);
            }
        } catch {
            // Ignore; cleanup is best-effort.
        }
    }

    function safeLocalStorageSet(key: string, value: string) {
        try {
            window.localStorage.setItem(key, value);
            return true;
        } catch (err) {
            if (isQuotaExceededError(err)) {
                cleanupStep5SaleKeys(key);
                try {
                    window.localStorage.setItem(key, value);
                    return true;
                } catch {
                    return false;
                }
            }
            return false;
        }
    }

    function formatMMSS(totalSeconds: number) {
        const s = Math.max(0, totalSeconds | 0);
        const mm = String(Math.floor(s / 60)).padStart(2, "0");
        const ss = String(s % 60).padStart(2, "0");
        return { mm, ss };
    }

    async function fetchWithTimeout(
        input: RequestInfo | URL,
        init: RequestInit,
        timeoutMs = CHECKOUT_FETCH_TIMEOUT_MS,
    ): Promise<Response> {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetch(input, { ...init, signal: controller.signal });
        } finally {
            clearTimeout(t);
        }
    }

    function getRemainingSec(endsAt: number) {
        return Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    }

    const STEP5_SALE_KEY = (uid?: string, renderId?: string | null) =>
        `kloner_step5_sale_endsAt:${uid || "anon"}:${renderId || "unknown"}`;

    // ---- inside component (near other derived state) ----
    const step5SaleStorageKey = useMemo(() => {
        const uid = user?.uid;
        const rid = deployWizardRenderId || activeRenderId || null;
        return STEP5_SALE_KEY(uid, rid);
    }, [user?.uid, deployWizardRenderId, activeRenderId]);

    const [step5SaleEndsAt, setStep5SaleEndsAt] = useState<number>(() => {
        if (typeof window === "undefined") return Date.now() + STEP5_SALE_MS;

        const raw = safeLocalStorageGet(step5SaleStorageKey);
        const parsed = raw ? Number(raw) : 0;

        if (parsed && Number.isFinite(parsed) && parsed > Date.now()) return parsed;

        const next = Date.now() + STEP5_SALE_MS;
        safeLocalStorageSet(step5SaleStorageKey, String(next));
        return next;
    });

    const [step5SaleRemainingSec, setStep5SaleRemainingSec] = useState<number>(() =>
        getRemainingSec(step5SaleEndsAt),
    );

    const [showExitOffer, setShowExitOffer] = useState(false);
    const [exitOfferReason, setExitOfferReason] = useState<
        "close" | "back" | "nav" | "outside" | "esc" | null
    >(null);
    const [showAppExitOffer, setShowAppExitOffer] = useState(false);
    const [appExitOfferReason, setAppExitOfferReason] = useState<
        "close" | "back" | "nav" | "outside" | "esc" | null
    >(null);
    const [focusMiniUrlInputNonce, setFocusMiniUrlInputNonce] = useState(0);

    useEffect(() => {
        if (search.get("focusUrl") !== "1") return;
        setFocusMiniUrlInputNonce((n) => n + 1);

        try {
            const params = new URLSearchParams(search.toString());
            params.delete("focusUrl");
            const qs = params.toString();
            router.replace(qs ? `/dashboard/view?${qs}` : "/dashboard/view", { scroll: false });
        } catch {
            // ignore URL cleanup failures
        }
    }, [router, search]);

    // ✅ rehydrate when key changes (user/render changes)
    useEffect(() => {
        if (typeof window === "undefined") return;

        const raw = safeLocalStorageGet(step5SaleStorageKey);
        const parsed = raw ? Number(raw) : 0;

        if (parsed && Number.isFinite(parsed) && parsed > Date.now()) {
            setStep5SaleEndsAt(parsed);
            setStep5SaleRemainingSec(getRemainingSec(parsed));
            return;
        }

        const next = Date.now() + STEP5_SALE_MS;
        safeLocalStorageSet(step5SaleStorageKey, String(next));
        setStep5SaleEndsAt(next);
        setStep5SaleRemainingSec(getRemainingSec(next));
    }, [step5SaleStorageKey]);

    // ✅ keep storage synced (ONLY ONCE)
    useEffect(() => {
        if (typeof window === "undefined") return;
        safeLocalStorageSet(step5SaleStorageKey, String(step5SaleEndsAt));
    }, [step5SaleEndsAt, step5SaleStorageKey]);

    useEffect(() => {
        if (deployWizardStep !== 5) return;

        let raf = 0;
        let t: any = null;

        const tick = () => {
            const rem = getRemainingSec(step5SaleEndsAt);
            setStep5SaleRemainingSec(rem);
            if (rem <= 0) return;
            t = setTimeout(() => {
                raf = requestAnimationFrame(tick);
            }, 250);
        };

        tick();

        return () => {
            if (t) clearTimeout(t);
            if (raf) cancelAnimationFrame(raf);
        };
    }, [deployWizardStep, step5SaleEndsAt]);

    const step5Time = formatMMSS(step5SaleRemainingSec);
    const step5SaleActive = step5SaleRemainingSec > 0;
    const allowOfferInDev = process.env.NODE_ENV !== "production";
    const exitOfferDisabled = true; // temporary kill switch for DEPLOY40
    const canUseExitOffer = !exitOfferDisabled && step5SaleActive && (allowOfferInDev || !exitOfferClaimed);
    const websitePaywallShowcaseImages = [
        "/images/showcase/showcase1.jpg",
        "/images/showcase/showcase2.jpg",
        "/images/showcase/showcase3.jpg",
        "/images/showcase/showcase4.jpg",
        "/images/showcase/showcase5.jpg",
    ];

    function openExitOffer(reason: NonNullable<typeof exitOfferReason>) {
        if (!canUseExitOffer) {
            closeDeployWizard();
            return;
        }
        setExitOfferReason(reason);
        setShowExitOffer(true);
    }

    function openAppExitOffer(reason: NonNullable<typeof appExitOfferReason>) {
        if (!canUseExitOffer) {
            closeAppDeployWizard();
            return;
        }
        setAppExitOfferReason(reason);
        setShowAppExitOffer(true);
    }

    function showWebsiteExitOfferPaywall() {
        setShowCreditsPaywall(null);
        setShowProPaywall(false);
        setShowAppExitOffer(false);
        setShowExitOffer(false);
        setExitOfferReason(null);
        setAppExitOfferReason(null);
        if (exitOfferDisabled) {
            return;
        }
    }

    function dismissWebsitePrePaywall() {
        abortUrlGenerationFlow();
        setShowCreditsPaywall(null);
        setShowProPaywall(false);
        setShowAppExitOffer(false);
        setShowExitOffer(false);
        setExitOfferReason(null);
        setAppExitOfferReason(null);
        setShowWebsitePrePaywall(false);
    }

    const startProCheckout = useCallback(
        async (paidOnly = false, forcePaid = false, onCheckoutReady?: (details: { trial: boolean; requestedTrial: boolean; trialReason?: string | null }) => Promise<void> | void) => {
            if (checkoutBusy) return;
            setCheckoutBusy(true);

            try {
                if (recoveryPendingStorageKey) {
                    try {
                        window.sessionStorage.setItem(recoveryPendingStorageKey, String(Date.now()));
                    } catch {
                        // ignore
                    }
                }
                const slug = deployWizardProjectName.trim();
                if (slug && deployWizardRenderId) {
                    try {
                        await saveRenderNameHintNow(deployWizardRenderId, slug);
                    } catch (e) {
                        console.error("Failed to persist project name before checkout", e);
                    }
                }

                const csrfRes = await fetchWithTimeout("/api/auth/csrf", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    credentials: "include",
                    cache: "no-store",
                });

                const csrfData = csrfRes.ok ? await csrfRes.json().catch(() => null) : null;
                const csrf = csrfData?.csrf ?? null;

                const res = await fetchWithTimeout("/api/billing/create-checkout-session", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        ...(csrf ? { "x-csrf": csrf } : {}),
                    },
                    credentials: "include",
                    body: JSON.stringify({
                        plan: "pro",
                        ...(forcePaid ? { purchaseIntent: "paid_only" } : paidOnly ? { purchaseIntent: "code_download" } : {}),
                        returnRenderId: deployWizardRenderId,
                        returnStep: 3,
                    }),
                }, CHECKOUT_SESSION_FETCH_TIMEOUT_MS);

                if (res.status === 401) {
                    const next = encodeURIComponent("/dashboard/view?upgraded=1");
                    window.location.href = `/login?next=${next}`;
                    return;
                }

                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.url) {
                    void showAlert(data?.error || "Unable to start checkout.", "Checkout Error");
                    return;
                }

                try {
                    if (!data.upgradedTrial) await onCheckoutReady?.({
                        trial: data.trial === true,
                        requestedTrial: !forcePaid,
                        trialReason: typeof data.trialReason === "string" ? data.trialReason : null,
                    });
                } catch (alertError) {
                    console.warn("Failed to send checkout redirect Slack alert", alertError);
                }

                if (data.requiresAction) {
                    await showAlert("Your bank requires verification to complete this payment. You will be redirected to your bank now. Your trial and site stay unchanged until payment succeeds.", "Bank verification required");
                }
                window.location.href = data.url;
            } catch (err) {
                console.error("startProCheckout failed", err);
                void showAlert(
                    "Checkout is taking too long. Please try again in a few seconds.",
                    "Checkout Error",
                );
            } finally {
                setCheckoutBusy(false);
            }
        },
        [checkoutBusy, deployWizardRenderId, deployWizardProjectName, recoveryPendingStorageKey, showAlert],
    );

    const startProCheckoutForAppDeploy = useCallback(
        async (opts?: { returnAppId?: string | null; paidOnly?: boolean }) => {
            if (checkoutBusy) return;
            setCheckoutBusy(true);

            try {
                if (recoveryPendingStorageKey) {
                    try {
                        window.sessionStorage.setItem(recoveryPendingStorageKey, String(Date.now()));
                    } catch {
                        // ignore
                    }
                }
                const checkoutReturnAppId =
                    (typeof opts?.returnAppId === "string" && opts.returnAppId.trim()) ||
                    appDeployWizardAppId ||
                    currentAppId ||
                    null;

                if (!checkoutReturnAppId) {
                    void showAlert(
                        "We couldn’t determine which app you’re deploying. Close this modal and click Deploy again, then retry.",
                        "Checkout",
                    );
                    return;
                }

                const csrfRes = await fetchWithTimeout("/api/auth/csrf", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    credentials: "include",
                    cache: "no-store",
                });

                const csrfData = csrfRes.ok ? await csrfRes.json().catch(() => null) : null;
                const csrf = csrfData?.csrf ?? null;

                const res = await fetchWithTimeout("/api/billing/create-checkout-session", {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        ...(csrf ? { "x-csrf": csrf } : {}),
                    },
                    credentials: "include",
                    body: JSON.stringify({
                        plan: "pro",
                        ...(opts?.paidOnly ? { purchaseIntent: "code_download" } : {}),
                        checkoutContext: "dashboard_deploy",
                        returnAppId: checkoutReturnAppId,
                        returnStep: 3,
                    }),
                }, CHECKOUT_SESSION_FETCH_TIMEOUT_MS);

                if (res.status === 401) {
                    const next = encodeURIComponent("/dashboard/view?upgraded=1");
                    window.location.href = `/login?next=${next}`;
                    return;
                }

                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.url) {
                    void showAlert(data?.error || "Unable to start checkout.", "Checkout Error");
                    return;
                }

                if (!data.upgradedTrial) {
                    await sendKlonerSlackEvent("stripe_checkout_redirecting", {
                        email: user?.email,
                        trial: data.trial === true,
                        context: "dashboard_deploy",
                    }).catch((alertError) => console.warn("Failed to send deploy checkout redirect Slack alert", alertError));
                }

                if (data.requiresAction) {
                    await showAlert("Your bank requires verification to complete this payment. You will be redirected to your bank now. Your trial and site stay unchanged until payment succeeds.", "Bank verification required");
                }
                window.location.href = data.url;
            } catch (err) {
                console.error("startProCheckoutForAppDeploy failed", err);
                void showAlert(
                    "Checkout is taking too long. Please try again in a few seconds.",
                    "Checkout Error",
                );
            } finally {
                setCheckoutBusy(false);
            }
        },
        [checkoutBusy, appDeployWizardAppId, currentAppId, recoveryPendingStorageKey, showAlert, user?.email],
    );

    const showDevHydrationLoader = useCallback(() => {
        if (!isDev || typeof window === "undefined") return;
        setShowDevQuickMenu(false);
        window.dispatchEvent(
            new CustomEvent("kloner:debug-show-loader", {
                detail: { durationMs: 2500 },
            }),
        );
    }, [isDev]);

    const urlProcessingWaitLimitReached = (urlProcessingFailure?.message || urlProcessingHandoff?.errorMessage) === ARCHIVE_READINESS_WAIT_MESSAGE;
    const editorOpenFailed = urlProcessingHandoff?.phase === "error" &&
        Boolean(urlProcessingHandoff.errorCode?.startsWith("EDITOR_"));
    const editorOpenFailureMessage = urlProcessingHandoff?.errorMessage ||
        "Your app is ready, but the editor couldn’t open. Retry opening it; you don’t need to scan again.";
    const urlProcessingPopupTitle = editorOpenFailed
        ? "Your website is ready, the editor couldn’t open"
        : urlProcessingWaitLimitReached
        ? "Taking longer than expected"
        : urlProcessingFailure
        ? "URL processing failed"
        : urlProcessingHandoff?.phase === "error"
            ? (String(urlProcessingHandoff.errorMessage || "").toLowerCase().includes("timed out")
                ? "Processing timed out"
                : "URL processing failed")
            : urlProcessingHandoff?.phase === "ready"
                ? (urlProcessingContinueFallbackVisible ? "Continue to editor" : "Redirecting to editor")
                : urlProcessingHandoff?.phase === "navigating"
                    ? (urlProcessingContinueFallbackVisible ? "Continue to editor" : "Redirecting to editor")
                    : formatProcessingUrlTitle(
                        urlProcessingHandoff?.sourceUrl ||
                        pendingCreatedApp?.sourceUrl ||
                        websiteSubmissionPendingUrl ||
                        null,
                    );

    const urlProcessingPopupMessage = editorOpenFailed
        ? editorOpenFailureMessage
        : urlProcessingFailure?.message ||
        (urlProcessingHandoff?.phase === "error"
            ? urlProcessingHandoff.errorMessage || "URL processing failed."
            : null) ||
        (urlProcessingHandoff?.phase === "ready"
            ? (urlProcessingContinueFallbackVisible
                ? "Your app is ready. If nothing happens, continue below."
                : "Your app is ready. Redirecting now.")
            : urlProcessingHandoff?.phase === "navigating"
                ? (urlProcessingContinueFallbackVisible
                    ? "If you're not redirected, continue below."
                    : "Opening your editor...")
                : null) ||
        "This can take a few minutes.";
    const urlProcessingPopupSourceUrl =
        urlProcessingFailure?.url ||
        urlProcessingHandoff?.sourceUrl ||
        pendingCreatedApp?.sourceUrl ||
        websiteSubmissionPendingUrl ||
        null;
    const urlProcessingUpgradeRequired = Boolean(
        urlProcessingFailure?.message &&
        /please upgrade before scanning a website/i.test(urlProcessingFailure.message),
    );
    const openUrlProcessingUpgradePaywall = useCallback(() => {
        setUrlProcessingFailure(null);
        setErr("");
        setUrlProcessingHandoff(null);
        setShowCreditsPaywall("early_generation");
    }, []);
    const shouldShowUrlProcessingContinueAction = Boolean(
        canContinueUrlProcessingSession(urlProcessingHandoff, Boolean(urlProcessingFailure)) &&
        (urlProcessingContinueFallbackVisible || urlProcessingHandoff?.phase === "error") &&
        !urlProcessingPopupSuppressed &&
        urlProcessingHandoff?.appId
    );

    return (
        <main className="min-h-screen bg-white notranslate" translate="no">
            <UrlProcessingPopup
                open={Boolean((urlProcessingHandoff || urlProcessingFailure) && !urlProcessingPopupSuppressed)}
                title={urlProcessingPopupTitle}
                message={urlProcessingPopupMessage}
                error={editorOpenFailed
                    ? null
                    : urlProcessingFailure?.message || (urlProcessingHandoff?.phase === "error" ? urlProcessingHandoff?.errorMessage || "URL processing failed." : null)}
                sourceUrl={urlProcessingPopupSourceUrl}
                errorLabel={urlProcessingWaitLimitReached ? "Please check back shortly" : undefined}
                archiveZipBytes={urlProcessingHandoff?.archiveZipBytes ?? pendingCreatedApp?.archiveZipBytes ?? null}
                stage={
                    urlProcessingFailure || urlProcessingHandoff?.phase === "error"
                        ? "error"
                        : urlProcessingHandoff?.phase === "ready"
                            ? "ready"
                            : urlProcessingHandoff?.phase === "navigating"
                                ? "navigating"
                        : websiteSubmitBusy
                            ? "submitting"
                                : createWebsitePlusBusy
                                    ? "creating"
                                    : "processing"
                }
                onDismiss={handleStopUrlProcessing}
                onPrimaryAction={urlProcessingUpgradeRequired
                    ? openUrlProcessingUpgradePaywall
                    : shouldShowUrlProcessingContinueAction
                        ? handleContinueUrlProcessingEditorOpen
                        : urlProcessingFailure || urlProcessingHandoff?.phase === "error"
                            ? handleReturnToDashboardFromUrlProcessing
                        : undefined}
                primaryActionLabel={urlProcessingUpgradeRequired
                    ? "Upgrade"
                    : shouldShowUrlProcessingContinueAction
                        ? (urlProcessingHandoff?.phase === "error" ? "Retry opening editor" : "Continue to editor")
                        : urlProcessingFailure || urlProcessingHandoff?.phase === "error"
                            ? "Return to dashboard"
                        : null}
            />
            {isDev ? (
                <>
                    <AnimatePresence>
                        {showDevQuickMenu ? (
                            <motion.div
                                key="dev-quick-menu"
                                initial={{ opacity: 0, x: 24 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: 24 }}
                                transition={{ duration: 0.18, ease: "easeOut" }}
                                className="fixed inset-0 z-[25000] flex items-center justify-center p-3"
                            >
                                <motion.aside
                                    className="flex w-[min(92vw,360px)] max-h-[calc(100vh-1.5rem)] flex-col overflow-hidden rounded-3xl border border-neutral-200 bg-white p-4 shadow-[0_24px_80px_rgba(15,23,42,0.22)]"
                                >
                                    <div className="flex shrink-0 items-start justify-between gap-3">
                                        <div>
                                            <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#FF8D21]">
                                                Dev only
                                            </div>
                                            <h3 className="mt-1 text-base font-semibold text-neutral-900">
                                                Quick test menu
                                            </h3>
                                            <p className="mt-1 text-xs leading-5 text-neutral-500">
                                                Use this to open paywalls and replay callback states without going through the full flow.
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setShowDevQuickMenu(false)}
                                            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800"
                                            aria-label="Close dev quick menu"
                                        >
                                            <X className="h-4 w-4" />
                                        </button>
                                    </div>

                                    <div className="mt-4 space-y-2 overflow-y-auto pr-1">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            router.push("/dashboard/view?billing=success&trial=1");
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-neutral-50 px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-100"
                                    >
                                        <span>Replay trial success callback</span>
                                        <ArrowUpRight className="h-4 w-4 text-neutral-400" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={showDevHydrationLoader}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Show loader</span>
                                        <Loader2 className="h-4 w-4 text-neutral-400" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            setShowCreditsPaywall("preview");
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Open preview paywall</span>
                                        <Crown className="h-4 w-4 text-amber-500" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            setShowCreditsPaywall("deploy");
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Open deploy paywall</span>
                                        <Rocket className="h-4 w-4 text-[#FF8D21]" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            setShowTopupSuccessConfetti(true);
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Show top up celebration</span>
                                        <Sparkles className="h-4 w-4 text-[#FF8D21]" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            setShowProPaywall(true);
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Open app paywall</span>
                                        <CrownIcon className="h-4 w-4 text-amber-500" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            setShowWebsitePrePaywall(true);
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Open website pre-paywall</span>
                                        <WrenchIcon className="h-4 w-4 text-neutral-500" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            setPreviewDebugScenario((prev) => ({
                                                mode: 'terminal-error',
                                                nonce: (prev?.nonce || 0) + 1,
                                            }));
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Test terminal error card</span>
                                        <AlertTriangle className="h-4 w-4 text-slate-500" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDevQuickMenu(false);
                                            setPreviewDebugScenario((prev) => ({
                                                mode: 'terminal-error-auto-fix',
                                                nonce: (prev?.nonce || 0) + 1,
                                            }));
                                        }}
                                        className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 text-left text-sm font-medium text-neutral-800 transition hover:bg-neutral-50"
                                    >
                                        <span>Test Fix with AI</span>
                                        <Send className="h-4 w-4 text-slate-500" />
                                    </button>
                                </div>
                                </motion.aside>
                            </motion.div>
                        ) : null}
                    </AnimatePresence>
                </>
            ) : null}
            {checkoutBusy ? (
                <div className="fixed inset-0 z-[13000] flex items-center justify-center bg-black/55 px-4 backdrop-blur-md">
                    <div className="w-full max-w-sm rounded-[28px] border border-white/20 bg-[#302e2b] px-6 py-6 text-center text-white shadow-[0_24px_80px_rgba(0,0,0,0.5),0_0_24px_rgba(255,255,255,0.08)]">
                        <div className="mt-4 flex items-center justify-center gap-2 text-[#FF8D21]">
                            <Loader2 className="h-4 w-4 animate-spin" />
                            <p className="text-sm font-semibold">Opening secure Stripe checkout...</p>
                        </div>
                        <p className="mt-2 text-xs leading-5 text-neutral-300">Please wait while we prepare your session.</p>
                        <div className="mt-4 flex justify-center">
                            <span className="inline-flex items-center gap-2 text-xs font-medium text-neutral-300">
                                <span>powered by</span>
                                <Image src="/images/stripe.png" alt="Stripe" width={160} height={52} className="h-9 w-auto object-contain" />
                            </span>
                        </div>
                    </div>
                </div>
            ) : null}

            <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-10 py-8">
                <section className="mb-10">
                    <MiniDashboardEntry
                        onSubmitUrl={submitMiniUrlWithDuplicateConfirm}
                        stripeStatus={stripeStatus}
                        stripeCancelAtPeriodEnd={stripeCancelAtPeriodEnd}
                        billingState={billingState}
                        userTier={userTier}
                        scanRemaining={scanRemaining}
                        scanLimitDisplay={scanLimitDisplay}
                        editRemaining={editRemaining}
                        editLimitDisplay={editLimitDisplay}
                        onManagePlan={() => {
                            void startProCheckout();
                        }}
                        size={dashboardCompactLayout ? "compact" : "full"}
                        disabled={captureLocked || retryRescanPending}
                        captureStatus={captureStatus}
                        captureIssueNotice={shouldSuppressCaptureIssueNotice ? "" : captureIssueNotice}
                        hideCaptureQueueStatus={hideCaptureQueueStatus}
                        creationBusy={isAppCreationPending || websiteSubmitBusy}
                        queueActive={captureLocked || retryRescanPending}
                        focusUrlInputNonce={focusMiniUrlInputNonce}
                        showDevEarlyGenerationPaywallSwitch={isAdmin}
                        devEarlyGenerationPaywallEnabled={devEarlyGenerationPaywallEnabled}
                        onToggleDevEarlyGenerationPaywall={() => {
                            const nextEnabled = !devEarlyGenerationPaywallEnabled;
                            setDevEarlyGenerationPaywallEnabled(nextEnabled);
                            try {
                                window.localStorage.setItem(
                                    "kloner.dev.forceEarlyGenerationPaywall",
                                    String(nextEnabled),
                                );
                            } catch {
                                // Keep the switch usable when browser storage is unavailable.
                            }
                        }}
                        showSubscriptionAccessPreviewSwitch={isAdmin}
                        subscriptionAccessPreviewEnabled={devSubscriptionAccessPreviewEnabled}
                        onToggleSubscriptionAccessPreview={() => setDevSubscriptionAccessPreviewEnabled((enabled) => !enabled)}
                        showAdminTrialPaywallPreviews={isAdmin}
                        onPreviewTrialSnapshotPaywall={() => { setAdminPaywallPreview(true); setShowCreditsPaywall("trial_snapshot"); }}
                        onPreviewTrialAiPaywall={() => { setAdminPaywallPreview(true); setShowCreditsPaywall("trial_ai"); }}
                    />
                </section>

                {isSubscriptionAccessRevoked ? (
                    <motion.div
                        initial={{ opacity: 0, y: -8, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={{ type: "spring", stiffness: 700, damping: 28, mass: 0.55 }}
                        className="relative mb-4 overflow-hidden rounded-3xl border border-red-300/80 bg-red-50/95 px-4 py-3 text-xs text-red-950 shadow-[0_14px_34px_rgba(185,28,28,0.10)] sm:pr-14"
                    >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-3">
                            <div className="flex min-w-0 flex-1 items-start gap-2 text-left">
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                                <span className="min-w-0 flex-1 whitespace-normal break-words font-semibold leading-5 text-red-950">
                                    {isSimulatedSubscriptionAccessPreview
                                        ? "Preview: your subscription is cancelled and projects are paused. Resume to continue building."
                                        : stripeStatus === "canceled" || stripeStatus === "cancelled"
                                            ? "Your subscription has ended, and projects are paused. Resubscribe to continue building."
                                            : "Your subscription is scheduled to end, and projects are paused. Resume to continue building."}
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={() => void handleResumeSubscription()}
                                disabled={resumeSubscriptionBusy}
                                className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full border border-[#FF8D21] bg-[#FF8D21] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:border-[#e77810] hover:bg-[#e77810] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                {resumeSubscriptionBusy ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <RotateCcw className="h-3.5 w-3.5" />
                                )}
                                {isSimulatedSubscriptionAccessPreview
                                    ? "Resume preview"
                                    : stripeStatus === "canceled" || stripeStatus === "cancelled"
                                        ? "Resubscribe"
                                        : "Resume subscription"}
                            </button>
                        </div>
                    </motion.div>
                ) : null}

                {/* Step 1: URL selection */}
                {err ? (
                    <RedIssueBanner
                        message={err}
                        onDismiss={() => setErr("")}
                        details={urlGenerationErrorDetails ? (
                            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-red-900/90">
                                {urlGenerationErrorDetails}
                            </pre>
                        ) : safeErrorUrl ? (
                            <div className="flex flex-wrap items-center gap-2">
                                <span
                                    className="inline-flex max-w-full items-center rounded-md border border-red-200 bg-white px-2 py-1 font-mono text-[11px] text-red-800"
                                    title={safeErrorUrl}
                                >
                                    {truncateMiddle(safeErrorUrl, 76)}
                                </span>
                                <a
                                    href={safeErrorUrl}
                                    target="_blank"
                                    rel="noopener noreferrer nofollow"
                                    className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-xs font-semibold text-red-700 transition hover:bg-red-100"
                                    title="Open URL in a new tab"
                                >
                                    <span>Open URL</span>
                                    <ExternalLink className="h-3 w-3" />
                                </a>
                            </div>
                        ) : null}
                    />
                ) : null}

                <section
                    ref={createWebsitesSectionRef}
                    className={`mt-10 rounded-3xl ${Object.values(deletingApp).some(Boolean) || Object.values(deletingDraftApp).some(Boolean) ? "border border-transparent" : "border border-neutral-200"} bg-white/70 px-4 py-5 shadow-sm sm:px-5 sm:py-6`}
                >
                    <div className="mb-3 flex items-center gap-3">
                        <div className="inline-flex items-center gap-2 rounded-full border border-neutral-200 bg-white/80 px-3 py-1.5 text-xs sm:text-sm text-neutral-700 shadow-sm">
                            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-500 shadow-sm">
                                <Hammer className="h-3.5 w-3.5" />
                            </span>
                            <div className="flex flex-col leading-tight">
                                <span className="text-[10px] uppercase tracking-[0.18em] text-neutral-400">
                                    CREATE
                                </span>
                                <span className="text-[13px] sm:text-[14px] text-neutral-800">
                                    Websites
                                </span>
                            </div>
                        </div>

                    </div>

                    {/* <p className="mt-1 mb-2 text-sm text-neutral-500">
                        {(renders.length === 0 ? 'This section will host your editable websites'
                            :
                            'These are the website previews generated from your url.')}
                    </p> */}

                    <div className="relative h-0 w-0 overflow-visible" aria-hidden="true">
                        <div className="absolute -left-[9999px] top-0">
                            <GhostGeneratePreviewCard
                                locked={captureLocked}
                                onClick={() => {
                                    setAutoOpenGenerateModalNonce((n: number) => n + 1);
                                }}
                                generationPending={Boolean(
                                    nextJsGenerationPendingUrl === (targetUrl || "").trim() ||
                                    htmlGenerationPendingUrl === (targetUrl || "").trim()
                                )}
                                sourceUrl={targetUrl}
                                sourceUrlCannotGenerate={activeUrlCannotGenerate || isUrlProcessingError}
                                sourceUrlIsBlocked={activeUrlIssueIsBlocked}
                                highlight={shouldHighlightCreateWebsiteCta}
                                autoOpenNonce={autoOpenGenerateModalNonce}
                                isAdmin={isAdmin}
                                user={user}
                                onAppClick={(generationType) => {
                                    if (isFreeTierNotTrialing) {
                                        setShowWebsitePrePaywall(true);
                                        return;
                                    }

                                    if (generationType === "html") {
                                        void runHtmlGhostGeneration(targetUrl || "");
                                        return;
                                    }

                                    void runNextJsGhostGeneration(targetUrl || "");
                                }}
                            />
                        </div>
                    </div>

                    {(draftAppsLoading && !draftAppsInitialLoadComplete) || !appsInitialLoadComplete || !rendersInitialLoadComplete ? (
                        <KlonerLoader
                            inline
                            framed={false}
                        />
                    ) : visibleApps.length === 0 && renders.length === 0 ? (
                        <div className="mt-4 rounded-3xl bg-white/80 px-5 py-6 text-center shadow-sm">
                            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-neutral-200 bg-neutral-50 text-neutral-400 shadow-sm">
                                <Hammer className="h-5 w-5" />
                            </div>
                            <div className="mt-3 text-[15px] font-medium tracking-tight text-neutral-900 sm:text-base">
                                No websites yet
                            </div>
                            <div className="mt-1 text-sm leading-6 text-neutral-600">
                                Your first website will show up here after you add one above.
                            </div>
                            {/* <button
                                type="button"
                                onClick={() => {
                                    setFocusMiniUrlInputNonce((n) => n + 1);
                                }}
                                className="mt-4 inline-flex items-center justify-center rounded-full border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-900 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 focus:outline-none focus:ring-2 focus:ring-[rgba(255,141,33,0.24)] focus:ring-offset-2"
                            >
                                Add website
                            </button> */}
                        </div>
                    ) : null}

                    {visibleApps.length > 0 ? (
                        <div
                            className="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
                            aria-label="Draft websites list"
                        >
                            {visibleAppsWithThumbnails.map((app) => (
                                (() => {
                                    const draftKey = String((app as any).draftId || app.id || "").trim();
                                    const draftPending = Boolean(draftKey && pendingDraftApps[draftKey]);
                                    const draftPromotionScanState = draftKey ? (draftPromotionScanByDraftId[draftKey] || null) : null;
                                    const draftScanPending = isDraftPromotionScanPending(draftPromotionScanState);
                                    return (
                                <AppCard
                                    key={(app as any).draftId || app.id}
                                    app={app}
                                    isDeleting={!!deletingDraftApp[(app as any).draftId || app.id] || !!deletingApp[app.id]}
                                    isArchiving={!!archivingApp[app.id]}
                                    isPendingCreation={draftPending || draftScanPending}
                                    pendingRetryable={false}
                                    pendingStale={false}
                                    onRetryPendingCreation={undefined}
                                    onRetryAppIssue={undefined}
                                    onClearPendingCreation={undefined}
                                    disableActions={isSubscriptionAccessRevoked || websiteSubmitBusy}
                                    accessLocked={isSubscriptionAccessRevoked}
                                    onCustomize={(appId) => {
                                        openAppBuilderFromDashboardCard(appId);
                                    }}
                                    onArchive={handleArchiveApp}
                                    onRename={handleRenameAppCard}
                                    onDeploy={(app) => openAppDeployWizard(app)}
                                    onDelete={handleDeleteApp}
                                    onDeleteDraft={handleDeleteDraft}
                                    onPromoteDraft={promoteDraftToApp}
                                    onUpgradeDraft={() => setShowCreditsPaywall("archive_size")}
                                    appBuilderNavigated={appBuilderOpen}
                                    draftPromotionScanState={draftPromotionScanState}
                                />
                                    );
                                })()
                            ))}
                        </div>
                    ) : null}

                    {renders.length > 0 ? (
                        <div
                            className="mt-4 grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4"
                            aria-label="Editable previews list"
                        >
                            {renders.map((r) => (
                                <RenderCard
                                    key={r.id}
                                    r={r}
                                    isDeleting={!!deletingRender[r.id] || !!archivingRender[r.id]}
                                    isOpening={loading}
                                    hardLocked={
                                        !!lockUntilByRender[r.id] && lockUntilByRender[r.id] > Date.now()
                                    }
                                    isDeploying={deployingRenderId === r.id}
                                    deployLocked={!canDeploy}
                                    accessLocked={isSubscriptionAccessRevoked}
                                    urlHash={(docData?.urlHash as string | undefined) ?? null}
                                    continueRender={continueRender}
                                    discardRender={discardRender}
                                    startDeployWizard={startDeployWizard}
                                    setShowCreditsPaywall={setShowCreditsPaywall}
                                    push={push as any}
                                    archiveRender={handleArchiveRender}
                                    unarchiveRender={handleUnarchiveRender}
                                    onShareWithCommunity={handleShareWithCommunity}
                                    retryRender={retryRender}
                                    onRenameRender={handleRenameRenderCard}
                                />

                            ))}
                        </div>
                    ) : null}
                </section>

                {editorOpen && (
                    <AppPreviewEditorCore
                        initialHtml={editorHtml}
                        sourceImage={editorRefImg}
                        billingState={billingState}
                        accessLocked={isFreeTierNotTrialing || isSubscriptionAccessRevoked}
                        showTour={isTourEligible || shouldForcePreviewTourInDev}
                        initialSeoMetaByPage={activeSeoMetaByPage || undefined}
                        initialArchivedPageIds={activeArchivedPageIds}
                        onArchivedPageIdsChange={
                            handleArchivedPageIdsChange
                        }
                        onClose={() => {
                            setEditorOpen(false);
                            setActiveRenderId(undefined);
                            setActiveSeoMetaByPage(null);
                            setActiveArchivedPageIds([]);
                        }}
                        onExport={(html, name) =>
                            exportToVercel({
                                html,
                                name,
                                renderId: activeRenderId,
                            })
                        }
                        draftId={activeRenderId}
                        saveDraft={saveDraft}
                        onLiveHtml={(html) => {
                            if (!activeRenderId) return;
                            setRenders((prev) =>
                                prev.map((r) =>
                                    r.id === activeRenderId ? { ...r, html } : r
                                )
                            );
                        }}
                        onSaveMeta={async (pageId, meta, fullMap) => {
                            if (!user || !activeRenderId) return;

                            const dref = doc(
                                db,
                                "kloner_users",
                                user.uid,
                                "kloner_renders",
                                activeRenderId
                            );

                            await updateDoc(dref, {
                                seoMetaByPage: fullMap,
                                updatedAt: serverTimestamp(),
                            });

                            setRenders((prev) =>
                                prev.map((r) =>
                                    r.id === activeRenderId
                                        ? { ...r, seoMetaByPage: fullMap }
                                        : r
                                )
                            );

                            setActiveSeoMetaByPage(fullMap);
                        }}
                    />
                )}

                {/* app builder overlay */}
                <AnimatePresence initial={false} mode="wait">
                    {appBuilderOpen && currentAppId && (
                        <motion.div
                            key={currentAppId}
                            className="fixed inset-0 z-[18000]"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.22, ease: "easeOut" }}
                        >
                            <AppBuilderEditor
                                appId={currentAppId}
                                billingState={billingState}
                                initialViewMode={appBuilderInitialViewMode}
                                isDeleting={Boolean(deletingApp[currentAppId])}
                                onCanonicalAppIdResolved={(canonicalAppId: string) => {
                                    const next = String(canonicalAppId || "").trim();
                                    if (!next || next === currentAppId) return;
                                    setCurrentAppId(next);
                                }}
                                onClose={() => {
                                    abortUrlGenerationFlow();
                                    setAppBuilderOpen(false);
                                    setCurrentAppId(null);
                                    setAppBuilderInitialViewMode("ai");
                                }}
                                onDeploy={(app) => openAppDeployWizard(app)}
                                deployLocked={!canDeploy}
                                accessLocked={isFreeTierNotTrialing || isSubscriptionAccessRevoked}
                                showTour={isTourEligible || isFreeTierNotTrialing || shouldForcePreviewTourInDev}
                                onRequestDeployCheckout={() => {
                                    void startProCheckoutForAppDeploy({ returnAppId: currentAppId });
                                }}
                                agentWelcomeContext={agentWelcomeContextByAppId[currentAppId]}
                                trialPromptEnabled={isFreeTierNotTrialing && !firstGenerationTrialPromptShown}
                                trialPromptSessionEligible={appBuilderTrialSessionEligible && !firstGenerationTrialPromptShown}
                                trialCheckoutBusy={checkoutBusy}
                                onTrialPromptShown={() => {
                                    setFirstGenerationTrialPromptShown(true);
                                    void markFirstGenerationTrialPromptAsShown("kloner_app");
                                }}
                                onTrialPromptStartCheckout={(appId) => {
                                    void startProCheckoutForAppDeploy({ returnAppId: appId });
                                }}
                                previewDebugScenario={previewDebugScenario}
                                deployIssue={appBuilderDeployIssue}
                            />
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* web app wizard removed permanently */}
                {/*
                <AnimatePresence>
                    {appWizardOpen && (
                        <motion.div
                            key="app-wizard"
                            className="fixed inset-0 z-[18000]"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                        >
                            <motion.div
                                className="absolute inset-0 bg-black/70 backdrop-blur-sm"
                                onClick={() => {
                                    setAppWizardOpen(false);
                                    setAppWizardError(null);
                                    setAppWizardBusy(false);
                                }}
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                            />
                            <div className="absolute inset-0 flex items-center justify-center p-4">
                                <motion.div
                                    className="w-full max-w-[520px] max-h-[calc(100vh-2rem)] overflow-auto rounded-2xl border border-neutral-200 bg-white shadow-2xl"
                                    initial={{ opacity: 0, y: 10, scale: 0.98 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0, y: 10, scale: 0.98 }}
                                    transition={{ duration: 0.18, ease: "easeOut" }}
                                >
                                    <div className="flex items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4">
                                        <div className="space-y-1">
                                            <div className="text-sm font-semibold text-neutral-900">Create a Website</div>
                                            <div className="text-xs text-neutral-600">
                                                Start building now from a URL. You can customize and deploy it live, all within our platform.
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setAppWizardOpen(false);
                                                setAppWizardError(null);
                                                setAppWizardBusy(false);
                                            }}
                                            className="inline-flex h-9 w-9 min-h-9 min-w-9 shrink-0 aspect-square items-center justify-center rounded-full bg-neutral-100 hover:bg-neutral-200"
                                            title="Close"
                                        >
                                            <svg
                                                xmlns="http://www.w3.org/2000/svg"
                                                viewBox="0 0 20 20"
                                                fill="currentColor"
                                                className="h-4 w-4 text-neutral-700"
                                            >
                                                <path
                                                    fillRule="evenodd"
                                                    d="M4.47 4.47a.75.75 0 011.06 0L10 8.94l4.47-4.47a.75.75 0 111.06 1.06L11.06 10l4.47 4.47a.75.75 0 11-1.06 1.06L10 11.06l-4.47 4.47a.75.75 0 11-1.06-1.06L8.94 10 4.47 5.53a.75.75 0 010-1.06z"
                                                    clipRule="evenodd"
                                                />
                                            </svg>
                                        </button>
                                    </div>

                                    <div className="px-5 py-4">
                                        <div className="space-y-3">
                                            <div className="grid gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setAppWizardSource("website");
                                                        setAppWizardUrl((prev) => (prev || successfulScannedUrls[0] || ""));
                                                        setAppWizardShotsUrl((prev) => (prev || targetUrl || ""));
                                                    }}
                                                    className={`relative w-full rounded-xl border p-4 pb-14 text-left transition ${appWizardSource === "website"
                                                        ? "border-[#FF8D21] bg-[#FF8D21]/5"
                                                        : "border-neutral-200 bg-white hover:bg-neutral-50"
                                                        }`}
                                                >
                                                    <div className="text-sm font-semibold text-neutral-900">Clone from URL</div>
                                                    <div className="mt-1 text-xs text-neutral-600 break-all">
                                                        High-fidelity clone using your saved screenshots when available.
                                                    </div>
                                                    <div className="mt-2">
                                                        <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                                                            URL
                                                        </label>
                                                        <input
                                                            value={appWizardUrl || ""}
                                                            onChange={(e) => {
                                                                const nextValue = e.target.value;
                                                                setAppWizardUrl(nextValue);
                                                                setAppWizardShotsUrl(nextValue);
                                                                setAppWizardError(null);
                                                            }}
                                                            placeholder="https://example.com"
                                                            className="w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-xs text-neutral-800 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#FF8D21]/20"
                                                        />
                                                        <div className="mt-1 text-[11px] leading-4 text-neutral-500">
                                                            Paste any public URL. If we already scanned it, the existing screenshots will be attached automatically.
                                                        </div>
                                                    </div>

                                                </button>
                                            </div>

                                        </div>
                                    </div>

                                    <div className="flex items-center justify-between gap-2 border-t border-neutral-200 px-5 py-4">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setAppWizardOpen(false);
                                                setAppWizardError(null);
                                                setAppWizardBusy(false);
                                            }}
                                            className="rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-50"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                return void submitAppWizardWebsite();
                                            }}
                                            disabled={appWizardBusy || !appWizardSource}
                                            className="rounded-xl px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
                                            style={{ backgroundColor: ACCENT }}
                                        >
                                            {appWizardBusy ? "Creating…" : "Continue"}
                                        </button>
                                    </div>
                                </motion.div>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
                */}

                <AnimatePresence>
                    {urlGenerationRescanModal.open && (
                        <motion.div
                            key="url-generation-rescan-modal"
                            className="fixed inset-0 z-[18125]"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                        >
                            <motion.div
                                className="absolute inset-0 bg-black/70 backdrop-blur-sm"
                                onClick={closeUrlGenerationRescanModal}
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.18 }}
                            />

                            <div className="absolute inset-0 flex items-center justify-center p-4">
                                <motion.div
                                    className="w-full max-w-[520px] rounded-2xl border border-neutral-200 bg-white shadow-2xl"
                                    initial={{ opacity: 0, y: 10, scale: 0.98 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0, y: 10, scale: 0.98 }}
                                    transition={{ duration: 0.18, ease: "easeOut" }}
                                >
                                    <div className="flex items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4">
                                        <div className="space-y-1">
                                            <div className="text-2xl font-semibold tracking-tight text-neutral-900">
                                                Generation failed
                                            </div>
                                            <div className="text-sm leading-6 text-neutral-600">
                                                {urlGenerationRescanModal.message}
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={closeUrlGenerationRescanModal}
                                            className="inline-flex h-9 w-9 min-h-9 min-w-9 shrink-0 aspect-square items-center justify-center rounded-full bg-neutral-100 hover:bg-neutral-200"
                                            title="Close"
                                        >
                                            <svg
                                                xmlns="http://www.w3.org/2000/svg"
                                                viewBox="0 0 20 20"
                                                fill="currentColor"
                                                className="h-4 w-4 text-neutral-700"
                                            >
                                                <path
                                                    fillRule="evenodd"
                                                    d="M4.47 4.47a.75.75 0 011.06 0L10 8.94l4.47-4.47a.75.75 0 111.06 1.06L11.06 10l4.47 4.47a.75.75 0 11-1.06 1.06L10 11.06l-4.47 4.47a.75.75 0 11-1.06-1.06L8.94 10 4.47 5.53a.75.75 0 010-1.06z"
                                                    clipRule="evenodd"
                                                />
                                            </svg>
                                        </button>
                                    </div>

                                    <div className="px-5 py-4">
                                        <p className="text-xs leading-7 text-neutral-700">
                                            This URL needs to be rescanned before it can be used for generation.
                                        </p>
                                    </div>

                                    <div className="flex items-center justify-end gap-2 border-t border-neutral-200 px-5 py-4">
                                        <button
                                            type="button"
                                            onClick={closeUrlGenerationRescanModal}
                                            className="rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-50"
                                        >
                                            Not now
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const nextUrl = urlGenerationRescanModal.url.trim();
                                                setBlockedUrlGenerationAppId(null);
                                                pendingUrlGenerationAppIdRef.current = null;
                                                closeUrlGenerationRescanModal();
                                                if (!nextUrl) return;
                                                void enqueueUrlScanRef.current?.(nextUrl, {
                                                    forceRetry: true,
                                                    clearStartParam: false,
                                                });
                                            }}
                                            className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
                                            style={{ backgroundColor: ACCENT }}
                                        >
                                            <RotateCcw className="h-4 w-4" />
                                            Retry
                                        </button>
                                    </div>
                                </motion.div>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* app deploy wizard */}
                <AnimatePresence>
                    {appDeployWizardOpen && (
                        <motion.div
                            key="app-deploy-wizard"
                            className="fixed inset-0 z-[18050]"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                        >
                            <motion.div
                                className="absolute inset-0 bg-black/70 backdrop-blur-sm"
                                onClick={() => {
                                    closeAppDeployWizard();
                                }}
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.18 }}
                            />

                            <div className="absolute inset-0 flex items-start justify-center overflow-y-auto px-3 py-3 sm:items-center sm:px-6 sm:py-6">
                                <motion.div
                                    className="relative w-full max-w-md max-h-[calc(100dvh-1.5rem)] overflow-y-auto overscroll-contain rounded-2xl border border-neutral-200 bg-white shadow-xl sm:max-h-[calc(100dvh-3rem)]"
                                    initial={{ opacity: 0, y: 24, scale: 0.96 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0, y: 16, scale: 0.96 }}
                                    transition={{ duration: 0.22, ease: [0.23, 0.82, 0.25, 1] }}
                                >
                                    <div className="relative p-4 pt-5 sm:p-5 sm:pt-6">
                                        <div className="mb-3 flex items-center justify-between gap-3">
                                            <div className="flex items-center gap-2">
                                                <div
                                                    className="flex h-8 w-8 items-center justify-center rounded-2xl"
                                                    style={{ background: ACCENT }}
                                                >
                                                    <Rocket className="h-4 w-4 text-white" />
                                                </div>
                                                <div>
                                                    <p className="text-[11px] uppercase tracking-[0.16em] text-neutral-400">
                                                        Website deploy
                                                    </p>
                                                    <p className="text-lg font-semibold text-neutral-900">
                                                        {appDeployWizardAppName ? `Deploy ${appDeployWizardAppName}` : "Deploy your website"}
                                                    </p>
                                                </div>
                                            </div>

                                            <button
                                                type="button"
                                                onClick={() => {
                                                    closeAppDeployWizard();
                                                }}
                                                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-neutral-100 hover:bg-neutral-200"
                                                title="Close"
                                            >
                                                <svg
                                                    xmlns="http://www.w3.org/2000/svg"
                                                    viewBox="0 0 20 20"
                                                    fill="currentColor"
                                                    className="h-4 w-4 text-neutral-700"
                                                >
                                                    <path
                                                        fillRule="evenodd"
                                                        d="M4.47 4.47a.75.75 0 011.06 0L10 8.94l4.47-4.47a.75.75 0 111.06 1.06L11.06 10l4.47 4.47a.75.75 0 11-1.06 1.06L10 11.06l-4.47 4.47a.75.75 0 11-1.06-1.06L8.94 10 4.47 5.53a.75.75 0 010-1.06z"
                                                        clipRule="evenodd"
                                                    />
                                                </svg>
                                            </button>
                                        </div>

                                        {appDeployWizardErrorText ? (
                                            <>
                                            
                                                {/already exists/i.test(appDeployWizardErrorText) ? (
                                                    <div>
                                                        <div className="font-semibold">Project name already exists</div>
                                                        <div className="mt-1 text-sm text-amber-800">
                                                            {appDeployWizardErrorText}
                                                        </div>
                                                        <div className="mt-2 text-[12px] leading-relaxed text-amber-800">
                                                            Fix: open your app in the editor by clicking <span className="font-semibold">Customize app</span> on your project,
                                                            then rename it in the <span className="font-semibold">top left</span>. After that, retry deploy.
                                                        </div>

                                                        <div className="mt-3 flex items-center gap-2">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    const id = appDeployWizardAppId;
                                                                    if (!id) return;
                                                                    closeAppDeployWizard();
                                                                    void openAppBuilderWithCookieGate(id);
                                                                }}
                                                                className="rounded-xl bg-white px-3 py-2 text-sm font-semibold text-neutral-900 shadow-sm hover:bg-neutral-50"
                                                            >
                                                                Customize website
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setAppDeployWizardError(null)}
                                                                className="rounded-xl border border-amber-200 bg-transparent px-3 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-100/60"
                                                            >
                                                                Dismiss
                                                            </button>
                                                        </div>
                                                    </div>
                                                ) : (
                                                     <></>
                                                )}
                                                </>
                                            // </div>
                                        ) : null}

                                        {appDeployWizardStep === 1 ? (
                                            <div className="space-y-4">
                                                <div className="my-2 flex items-start gap-3">
                                                    <div className="mt-0.5 relative h-10 w-10 rounded-xl bg-black overflow-hidden">
                                                        <svg
                                                            viewBox="0 0 24 24"
                                                            className="absolute inset-0 m-auto h-5 w-5 text-white"
                                                            aria-hidden="true"
                                                        >
                                                            <path fill="currentColor" d="M12 4l9 16H3l9-16z" />
                                                        </svg>
                                                        <img
                                                            src="/images/vercel.png"
                                                            alt="Vercel"
                                                            className="absolute inset-0 m-auto h-6 w-6 object-contain"
                                                            onError={(e) => {
                                                                // If the asset isn't present, the SVG fallback stays visible.
                                                                (e.currentTarget as HTMLImageElement).style.display = "none";
                                                            }}
                                                        />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="text-[11px] font-semibold tracking-[0.16em] uppercase text-neutral-500">
                                                            Vercel
                                                        </div>
                                                        <div className="text-sm font-semibold text-neutral-900">Vercel connection</div>
                                                        <div className="text-xs text-neutral-600">
                                                            Required to deploy your website live.
                                                        </div>
                                                    </div>
                                                </div>

                                                {/* <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-[11px] text-neutral-700">
                                                    {isVercelChecking
                                                        ? "Checking connection…"
                                                        : isVercelConnected
                                                            ? ""
                                                            : "Not connected"}
                                                </div> */}

                                                {isVercelConnected && !isVercelChecking ? (
                                                    <div className="flex items-center gap-3 px-0 py-1 text-sm text-neutral-800">
                                                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-orange-500" aria-hidden="true" />
                                                        <div className="min-w-0">
                                                            <p className="text-[13px] font-semibold text-neutral-900">Vercel connected</p>
                                                            <p className="mt-0.5 text-xs text-neutral-600">Continuing to deploy…</p>
                                                        </div>
                                                    </div>
                                                ) : null}

                                                <div className="flex gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            if (isVercelConnected) return;
                                                            if (appDeployWizardConnecting) return;
                                                            void handleConnectVercelForAppDeployWizard();
                                                        }}
                                                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
                                                        style={{ backgroundColor: ACCENT }}
                                                        disabled={isVercelChecking || isVercelConnected || appDeployWizardConnecting}
                                                    >
                                                        {appDeployWizardConnecting ? (
                                                            <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Connecting…</>
                                                        ) : isVercelChecking
                                                            ? "Checking…"
                                                            : isVercelConnected
                                                                ? "Connected"
                                                                : "Connect Vercel"}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={closeAppDeployWizard}
                                                        className="rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-50"
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            </div>
                                        ) : null}

                                        {appDeployWizardStep === 2 && appDeployWizardUpgradePaywallOpen ? (
                                            <WebsitePrePaywall
                                                open={appDeployWizardOpen && appDeployWizardStep === 2 && appDeployWizardUpgradePaywallOpen}
                                                onClose={closeAppDeployWizard}
                                                onStartCheckout={() => void startProCheckoutForAppDeploy({ paidOnly: true })}
                                                checkoutBusy={checkoutBusy}
                                                dismissible={false}
                                                zIndexClassName="z-[18060]"
                                                title="A full account is required to deploy"
                                                description="Deployment requires an active paid subscription and is not included in the free trial. Upgrading starts your paid plan and billing immediately."
                                                primaryLabel="Upgrade now — billing starts today"
                                                secondaryLabel={undefined}
                                                footerNote={billingState === "trialing" ? ONE_CLICK_UPGRADE_CHARGE_NOTE : "Deployment unlocks with an active paid subscription."}
                                            />
                                        ) : null}

                                        {appDeployWizardStep === 3 ? (
                                            <div className="space-y-4">
                                                <p className="text-sm text-neutral-600">
                                                    {appDeployWizardError
                                                        ? "Fix the issues before deploying this."
                                                        : appDeployWizardBusy
                                                            ? "Deploying to Vercel…"
                                                            : appDeployWizardLiveUrl
                                                                ? "Your website is live."
                                                                : "Ready to deploy."}
                                                </p>

                                                <div className={`flex items-start gap-3 text-sm ${appDeployWizardBusy ? "py-1 text-neutral-700" : appDeployWizardError ? "rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-amber-900" : "rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-3 text-neutral-700"}`}>
                                                    <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center">
                                                        {appDeployWizardError ? (
                                                            <AlertTriangle className="h-5 w-5 text-amber-600" />
                                                        ) : appDeployWizardBusy ? (
                                                            <Loader2 className="h-5 w-5 animate-spin text-orange-500" aria-hidden="true" />
                                                        ) : appDeployWizardLiveUrl ? (
                                                            <span className="text-base">🎉</span>
                                                        ) : (
                                                            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                                                        )}
                                                    </div>
                                                    <div className="min-w-0">
                                                        <p className="text-neutral-900">
                                                            {appDeployWizardError
                                                                ? "Deployment blocked"
                                                                : appDeployWizardBusy
                                                                    ? "Deploying…"
                                                                    : appDeployWizardLiveUrl
                                                                        ? "Deployed"
                                                                        : "Ready"}
                                                        </p>
                                                        {appDeployWizardLiveUrl ? (
                                                            <p className="text-[12px] text-neutral-600 break-all">
                                                                {appDeployWizardLiveUrl}
                                                            </p>
                                                        ) : appDeployWizardError ? (
                                                            <p className="text-[13px] mt-2 text-amber-800">
                                                                {appDeployWizardResolvedErrorText}
                                                            </p>
                                                        ) : appDeployWizardBusy ? (
                                                            <p className="text-[12px] text-neutral-600">
                                                                We transfer your project files to your Vercel account. Deployment can take a few minutes, and larger projects may take up to 10 minutes.
                                                            </p>
                                                        ) : (
                                                            <p className="text-[12px] text-neutral-600">
                                                                Deploy creates a production URL in Vercel.
                                                            </p>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="flex items-center justify-between gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={closeAppDeployWizard}
                                                        className="rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-semibold text-neutral-600 hover:bg-neutral-50"
                                                    >
                                                        Close
                                                    </button>

                                                        {appDeployWizardError ? (
                                                            appDeployWizardErrorCode === "VERCEL_RECONNECT_REQUIRED" ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        void handleReconnectVercelForAppDeployWizard();
                                                                    }}
                                                                    disabled={appDeployWizardBusy || appDeployWizardConnecting}
                                                                    className="rounded-full px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                                                                    style={{ backgroundColor: ACCENT }}
                                                                >
                                                                    {appDeployWizardConnecting ? "Reconnecting…" : "Reconnect Vercel"}
                                                                </button>
                                                            ) : (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        if (appDeployWizardUpgradeRequiredError) {
                                                                            openAppDeployUpgradePaywall();
                                                                            return;
                                                                        }

                                                                        setAppDeployWizardError(null);
                                                                        setAppDeployWizardErrorCode(null);
                                                                        void deployAppLive({ force: true });
                                                                    }}
                                                                    disabled={appDeployWizardBusy || (!appDeployWizardUpgradeRequiredError && Date.now() < appDeployWizardRetryLockedUntil)}
                                                                    className="rounded-full px-3 py-1.5 text-xs font-semibold text-white"
                                                                    style={{ backgroundColor: ACCENT }}
                                                                >
                                                                    {appDeployWizardUpgradeRequiredError ? "Upgrade" : "Retry deploy"}
                                                                </button>
                                                            )
                                                        ) : appDeployWizardLiveUrl ? (
                                                        <a
                                                            href={appDeployWizardLiveUrl}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            className="group flex flex-inline items-center gap-1 rounded-full px-3 py-1.5 text-sm text-white"
                                                            style={{ backgroundColor: ACCENT }}
                                                        >
                                                            <span>View site</span>
                                                            <Rocket className="h-4 w-4 transform transition-transform duration-150 group-hover:translate-x-0.5" />
                                                        </a>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            onClick={() => void deployAppLive()}
                                                            disabled={appDeployWizardBusy}
                                                            className="rounded-full px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
                                                            style={{ backgroundColor: ACCENT }}
                                                        >
                                                            {appDeployWizardBusy ? "Deploying…" : "Deploy"}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        ) : null}
                                    </div>
                                </motion.div>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>

                <AnimatePresence>
                    {canUseExitOffer && showAppExitOffer && (
                        <motion.div
                            key="app-exit-offer"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="fixed inset-0 z-[18120] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
                            role="dialog"
                            aria-modal="true"
                        >
                            <motion.div
                                initial={{ opacity: 0, y: 24, scale: 0.96 }}
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={{ opacity: 0, y: 16, scale: 0.96 }}
                                transition={{ duration: 0.22, ease: [0.23, 0.82, 0.25, 1] }}
                                className="relative w-full max-w-md overflow-hidden rounded-[28px] border border-neutral-200 bg-white shadow-[0_24px_80px_rgba(0,0,0,0.20)]"
                            >
                                <div className="h-1 w-full" style={{ backgroundColor: ACCENT }} />

                                <div className="px-4 pb-4 pt-3">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span
                                                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-[0.16em] uppercase"
                                                    style={{
                                                        borderColor: `${ACCENT}33`,
                                                        backgroundColor: `${ACCENT}10`,
                                                        color: ACCENT,
                                                    }}
                                                >
                                                    One-time Deal
                                                </span>

                                                {canUseExitOffer ? (
                                                    <span className="text-[11px] text-neutral-600">
                                                        Ends in {step5Time.mm}:{step5Time.ss}
                                                    </span>
                                                ) : null}
                                            </div>

                                            <div className="mt-6 text-center">
                                                <span className="text-[30px] font-semibold leading-none text-neutral-900">
                                                    Publish your website today
                                                </span>
                                            </div>

                                            <div className="mt-4 flex justify-center items-baseline gap-2">
                                                <span className="text-[32px] font-bold leading-none text-neutral-900">40% off</span>
                                                <span className="text-[12px] font-medium text-neutral-600">your first month</span>
                                            </div>

                                            <div className="mt-1 flex justify-center text-[12px] text-neutral-700 gap-1">
                                                <span className="font-medium">Immediate billing + one-time discount</span>
                                            </div>

                                            <div className="my-5 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-[12px] text-neutral-700">
                                                Build websites with databases, products, and AI integrations, access way more features, then publish them from the same dashboard.
                                            </div>
                                        </div>

                                        <button
                                            type="button"
                                            onClick={() => setShowAppExitOffer(false)}
                                            aria-label="Close"
                                            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-200 bg-white text-[18px] leading-none text-neutral-700 hover:bg-neutral-50"
                                            style={{ aspectRatio: "1 / 1" }}
                                        >
                                            ×
                                        </button>
                                    </div>

                                    <div className="mt-6">
                                        <motion.button
                                            type="button"
                                            onClick={() => {
                                                setShowAppExitOffer(false);
                                                void startProCheckoutForAppDeploy({ returnAppId: appDeployWizardAppId });
                                            }}
                                            disabled={checkoutBusy || !billingResolved}
                                            className="w-full rounded-2xl px-5 py-4 text-[15px] font-extrabold text-white shadow-[0_18px_44px_rgba(0,0,0,0.28)] focus:outline-none focus:ring-2 focus:ring-black/10 disabled:cursor-wait disabled:opacity-70"
                                            style={{ backgroundColor: ACCENT }}
                                            whileHover={{ scale: 1.01 }}
                                            whileTap={{ scale: 0.99 }}
                                            transition={{ duration: 0.16, ease: "easeOut" }}
                                        >
                                            {checkoutBusy ? "Redirecting to Stripe…" : !billingResolved ? "Loading…" : viewerBillsImmediately(billingState, hasSubscriptionHistory) ? "Upgrade now — billing starts today →" : "Start your 7-day free trial & claim 40% off →"}
                                        </motion.button>

                                        <p className="mt-3 text-center text-[11px] text-neutral-500">
                                            {billingState === "trialing" ? ONE_CLICK_UPGRADE_CHARGE_NOTE : "Cancel anytime before renewal."}
                                        </p>
                                    </div>

                                    <div className="mt-4 text-center">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setShowAppExitOffer(false);
                                                closeAppDeployWizard();
                                            }}
                                            className="text-[12px] font-semibold text-neutral-500 hover:text-neutral-700"
                                        >
                                            No thanks, close
                                        </button>
                                    </div>
                                </div>
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* deploy wizard */}
                <AnimatePresence>
                    {deployWizardOpen && (
                        <motion.div
                            key="deploy-wizard"
                            className="fixed inset-0 z-[11500]"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                        >
                            <motion.div
                                className="absolute inset-0 bg-black/70 backdrop-blur-sm"
                                onClick={closeDeployWizard}
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.18 }}
                            />

                            <div className="absolute inset-0 flex items-center justify-center px-4 sm:px-6">
                                <motion.div
                                    className="relative w-full max-w-md overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-xl"
                                    initial={{ opacity: 0, y: 24, scale: 0.96 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0, y: 16, scale: 0.96 }}
                                    transition={{ duration: 0.22, ease: [0.23, 0.82, 0.25, 1] }}
                                >
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (deployWizardStep === 2) {
                                                closeDeployWizard();
                                            } else {
                                                closeDeployWizard();
                                            }
                                        }}
                                        className="absolute right-3 top-3 inline-flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-500 shadow-sm transition hover:bg-neutral-50 hover:text-neutral-900"
                                        aria-label="Close wizard"
                                        title="Close"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                    <div className="relative p-5 pt-6">
                                        <div className="mb-3 flex items-center justify-between gap-3">
                                            <div className="flex items-center gap-2">
                                                <div
                                                    className="flex h-8 w-8 items-center justify-center rounded-2xl"
                                                    style={{ background: ACCENT }}
                                                >
                                                    <Rocket className="h-4 w-4 text-white" />
                                                </div>
                                                <div>
                                                    <p className="text-[11px] uppercase tracking-[0.16em] text-neutral-400">
                                                        First deploy wizard
                                                    </p>
                                                    <p className="text-sm font-semibold text-neutral-900">
                                                        Get this preview ready to go live
                                                    </p>
                                                </div>
                                            </div>
                                            <span className="mt-6 rounded-full border border-neutral-200 bg-neutral-50 px-3 py-1 text-[11px] text-neutral-600">
                                                Step {deployWizardStep === 5 ? "2" : deployWizardStep} of 3
                                            </span>
                                        </div>

                                        <AnimatePresence mode="wait" initial={false}>
                                            {deployWizardStep === 1 && (
                                                <motion.div
                                                    key="step-1"
                                                    initial={{ opacity: 0, x: 20 }}
                                                    animate={{ opacity: 1, x: 0 }}
                                                    exit={{ opacity: 0, x: -20 }}
                                                    transition={{ duration: 0.18, ease: "easeOut" }}
                                                    className="space-y-4"
                                                >
                                                    <p className="text-sm text-neutral-600">
                                                        Name your Website. This becomes the base for your live URL and deployment.
                                                    </p>

                                                    <div className="space-y-1">
                                                        <label className="text-[11px] text-neutral-700">
                                                            Project name
                                                        </label>

                                                        <div className="flex items-center gap-2">
                                                            <input
                                                                autoFocus
                                                                value={deployWizardProjectName}
                                                                onChange={(e) => {
                                                                    const raw = e.target.value;
                                                                    const value = raw.trim();

                                                                    let err: string | null = null;

                                                                    const hasProtocol = /\bhttps?:\/\//i.test(raw);
                                                                    const hasWww = /\bwww\./i.test(raw);
                                                                    const hasDotTld = /\.(com|ca|net|org|io|app|dev|co|uk|us)\b/i.test(raw);
                                                                    const hasAnyDot = /\./.test(raw);
                                                                    const slugOk =
                                                                        value.length > 0 &&
                                                                        /^(?!-)[a-zA-Z0-9-]+(?<!-)$/.test(value); // letters, numbers, dash; no leading/trailing dash

                                                                    if (!value) {
                                                                        err = "Enter a project name.";
                                                                    } else if (hasProtocol) {
                                                                        err = "Remove https:// or http:// – only the project slug.";
                                                                    } else if (hasWww) {
                                                                        err = "Remove www. – only the project slug.";
                                                                    } else if (hasDotTld || hasAnyDot) {
                                                                        err = "Remove .com/.ca and any dots. Use only the slug.";
                                                                    } else if (!slugOk) {
                                                                        err =
                                                                            "Use only letters, numbers, and dashes, no spaces, and do not start or end with a dash.";
                                                                    }

                                                                    setDeployWizardProjectName(raw);
                                                                    setDeployWizardError(err);

                                                                    if (!err && deployWizardRenderId) {
                                                                        persistProjectNameHint(deployWizardRenderId, value);
                                                                    }
                                                                }}
                                                                placeholder="e.g. kloner-landing, client-site-01"
                                                                className={`mt-0.5 w-full rounded-full border px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 ${deployWizardError
                                                                    ? "border-red-500 focus:ring-red-500"
                                                                    : "border-neutral-300 focus:ring-[rgba(255,141,33,0.6)] focus:border-transparent"
                                                                    }`}
                                                            />
                                                            <span className="text-[11px] text-neutral-600">
                                                                .vercel.app
                                                            </span>
                                                        </div>

                                                        <div className="min-h-[14px] mt-0.5">
                                                            {deployWizardError && (
                                                                <p className="text-[11px] text-red-600">
                                                                    {deployWizardError}
                                                                </p>
                                                            )}
                                                        </div>
                                                    </div>

                                                    <div className="mt-4 flex items-center justify-between gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={closeDeployWizard}
                                                            className="rounded-full border border-neutral-200 px-3 py-1.5 text-sm text-neutral-600 hover:bg-neutral-50"
                                                        >
                                                            Close
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={async () => {
                                                                const slug = deployWizardProjectName.trim();
                                                                if (!slug || deployWizardError || deployWizardBusy) return;

                                                                if (deployWizardRenderId) {
                                                                    await saveRenderNameHintNow(deployWizardRenderId, slug);
                                                                }

                                                                setDeployWizardStep(2);
                                                            }}
                                                            disabled={
                                                                !deployWizardProjectName.trim() ||
                                                                !!deployWizardError ||
                                                                deployWizardBusy
                                                            }
                                                            className="rounded-full px-3 py-1.5 text-sm text-white disabled:opacity-60 disabled:cursor-not-allowed"
                                                            style={{ backgroundColor: ACCENT }}
                                                        >
                                                            Continue
                                                        </button>

                                                    </div>
                                                </motion.div>
                                            )}

                                            {deployWizardStep === 2 && (
                                                <motion.div
                                                    key="step-2"
                                                    initial={{ opacity: 0, x: 20 }}
                                                    animate={{ opacity: 1, x: 0 }}
                                                    exit={{ opacity: 0, x: -20 }}
                                                    transition={{ duration: 0.18, ease: "easeOut" }}
                                                    className="space-y-4"
                                                >
                                                    {vercelStatus === "connected" ? (
                                                        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
                                                            <div className="flex h-7 w-7 items-center justify-center rounded-full border border-emerald-200 bg-white">
                                                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                                                            </div>
                                                            <div>
                                                                <p className="text-neutral-900">
                                                                    Vercel successfully connected
                                                                </p>
                                                                {/* <p className="text-[11px] text-emerald-700">
                                                                    You&apos;ll be moved to deploy in a moment…
                                                                </p> */}
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <p className="text-sm text-neutral-600">
                                                                Kloner deploys using your saved Vercel integration. Connect once, then
                                                                future deploys are one click.
                                                            </p>
                                                        </>
                                                    )}

                                                    <div className="mt-4 flex flex-col gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                if (deployWizardBusy) return;
                                                                if (vercelStatus === "connected") {
                                                                    setDeployWizardStep(3);
                                                                    return;
                                                                }
                                                                handleConnectVercelFromWizard();
                                                            }}
                                                            disabled={deployWizardBusy || vercelInlineConnecting}
                                                            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full px-3 py-1.5 text-sm text-white disabled:opacity-50 disabled:cursor-not-allowed"
                                                            style={{ backgroundColor: ACCENT }}
                                                        >
                                                            {vercelInlineConnecting ? (
                                                                <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Connecting…</>
                                                            ) : vercelStatus === "connected" ? "Continue" : "Connect Vercel"}
                                                        </button>

                                                        <button
                                                            type="button"
                                                            onClick={async () => {
                                                                await refreshVercelStatus();
                                                                setShowAppDeployWizardStep2CloseButton(false);
                                                            }}
                                                            disabled={deployWizardBusy}
                                                            className="inline-flex h-auto w-full items-center justify-center rounded-none border-0 bg-transparent px-0 py-1 text-xs font-medium text-neutral-500 transition hover:bg-transparent hover:text-neutral-700 disabled:cursor-not-allowed disabled:opacity-50"
                                                        >
                                                            I already connected
                                                        </button>

                                                        {vercelStatus === "connected" && showAppDeployWizardStep2CloseButton ? (
                                                            <div className="flex items-center justify-center pt-1">
                                                                <button
                                                                    type="button"
                                                                    onClick={closeAppDeployWizard}
                                                                    className="text-[11px] font-medium text-neutral-500 transition hover:text-neutral-700"
                                                                >
                                                                    Close
                                                                </button>
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                </motion.div>
                                            )}

                                            {deployWizardStep === 3 && (
                                                <motion.div
                                                    key="step-3"
                                                    initial={{ opacity: 0, x: 20 }}
                                                    animate={{ opacity: 1, x: 0 }}
                                                    exit={{ opacity: 0, x: -20 }}
                                                    transition={{ duration: 0.18, ease: "easeOut" }}
                                                    className="space-y-4"
                                                >
                                                    <p className="text-sm text-neutral-600">
                                                        We&apos;re sending this preview to Vercel as a new deployment.
                                                    </p>

                                                    <div className={`flex items-start gap-3 rounded-xl border px-3 py-3 text-sm ${deployWizardError ? "border-amber-200 bg-amber-50 text-amber-900" : "border-neutral-200 bg-neutral-50 text-neutral-700"}`}>
                                                        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-white border border-neutral-300">
                                                            {deployWizardError ? (
                                                                <AlertTriangle className="h-5 w-5 text-amber-600" />
                                                            ) : deployWizardBusy ? (
                                                                <div className="h-4 w-4 animate-spin rounded-full border-2 border-neutral-300 border-t-[rgba(255,141,33,0.95)]" />
                                                            ) : (
                                                                <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                                                            )}
                                                        </div>
                                                        <div className="min-w-0">
                                                            <p className="text-neutral-900">
                                                                {deployWizardError
                                                                    ? "Fix the issues before deploying this"
                                                                    : deployWizardBusy
                                                                        ? "Deploying to Vercel…"
                                                                        : autoDeployTriggeredRef.current
                                                                            ? "Deployment created"
                                                                            : "Ready to deploy"}
                                                            </p>
                                                            <p className={`text-[11px] ${deployWizardError ? "text-amber-800" : "text-neutral-600"}`}>
                                                                {deployWizardError
                                                                    ? deployWizardResolvedErrorText
                                                                    : deployWizardBusy
                                                                        ? "This can take up to a minute depending on your project."
                                                                        : autoDeployTriggeredRef.current
                                                                            ? (deployWizardLiveUrl
                                                                                ? "Your site is live. You can open it in a new tab."
                                                                                : "Open the Deployments tab to see build status and your live URL.")
                                                                            : "Connect Vercel and enter a deployable project name to continue."}
                                                            </p>
                                                        </div>
                                                    </div>

                                                    <div className="mt-4 flex items-center justify-between gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={closeDeployWizard}
                                                            className="rounded-full border border-neutral-200 px-3 py-1.5 text-xs font-semibold text-neutral-600 hover:bg-neutral-50"
                                                        >
                                                            Close
                                                        </button>

                                                        {deployWizardError ? (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    if (deployWizardUpgradeRequiredError) {
                                                                        setShowCreditsPaywall("deploy");
                                                                        return;
                                                                    }

                                                                    setDeployWizardError(null);
                                                                    void deployAppLive({ force: true });
                                                                }}
                                                                disabled={deployWizardBusy || (!deployWizardUpgradeRequiredError && Date.now() < deployWizardRetryLockedUntil)}
                                                                className="rounded-full px-3 py-1.5 text-xs font-semibold text-white"
                                                                style={{ backgroundColor: ACCENT }}
                                                            >
                                                                {deployWizardUpgradeRequiredError ? "Upgrade" : "Retry deploy"}
                                                            </button>
                                                        ) : !deployWizardBusy && deployWizardLiveUrl ? (
                                                                <a
                                                                    href={deployWizardLiveUrl}
                                                                    target="_blank"
                                                                    rel="noreferrer"
                                                                    className="group flex flex-inline items-center gap-1 rounded-full px-3 py-1.5 text-sm text-white"
                                                                    style={{ backgroundColor: ACCENT }}
                                                                >
                                                                    <span>View site</span>
                                                                    <Rocket className="h-4 w-4 transform transition-transform duration-150 group-hover:translate-x-0.5" />
                                                                </a>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={() => void deployAppLive()}
                                                                disabled={deployWizardBusy}
                                                                className="rounded-full px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
                                                                style={{ backgroundColor: ACCENT }}
                                                            >
                                                                {deployWizardBusy ? "Deploying…" : "Deploy"}
                                                            </button>
                                                        )}
                                                    </div>
                                                </motion.div>
                                            )}
                                            {deployWizardStep === 5 && (
                                                <motion.div
                                                    key="step-5"
                                                    initial={{ opacity: 0, x: 20 }}
                                                    animate={{ opacity: 1, x: 0 }}
                                                    exit={{ opacity: 0, x: -20 }}
                                                    transition={{ duration: 0.18, ease: "easeOut" }}
                                                    className="w-full"
                                                >
                                                    {/* paywall-style card */}
                                                    <div className="mx-auto w-full max-w-[420px] overflow-hidden rounded-[28px] border border-neutral-200 bg-white shadow-[0_24px_80px_rgba(0,0,0,0.20)]">
                                                        {/* illustration header */}
                                                        <div className="relative bg-neutral-50 px-5 pb-5 pt-5">
                                                            <div className="overflow-hidden rounded-[24px] border border-neutral-200 bg-white shadow-[0_18px_48px_rgba(0,0,0,0.08)]">
                                                                <div className="overflow-hidden py-4">
                                                                    <div className="website-paywall-carousel flex w-max items-stretch gap-4 px-4">
                                                                        {[...websitePaywallShowcaseImages, ...websitePaywallShowcaseImages].map((src, index) => (
                                                                            <div
                                                                                key={`${src}-${index}`}
                                                                                className="relative h-[170px] w-[210px] shrink-0 overflow-hidden rounded-[20px] border border-neutral-200 bg-neutral-100 shadow-[0_16px_36px_rgba(0,0,0,0.12)] sm:h-[190px] sm:w-[235px]"
                                                                            >
                                                                                <Image
                                                                                    src={src}
                                                                                    alt={`Showcase ${index + 1}`}
                                                                                    fill
                                                                                    sizes="(min-width: 640px) 235px, 210px"
                                                                                    className="object-cover"
                                                                                    priority={index < 2}
                                                                                />
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>

                                                        {/* content */}
                                                        <div className="px-7 pb-6 pt-5">
                                                            {/* badge */}
                                                            {billingResolved ? (
                                                                <div className="inline-flex items-center rounded-full border border-neutral-200 bg-white px-3 py-1 text-[11px] font-extrabold tracking-[0.18em] text-neutral-800 uppercase">
                                                                    {viewerBillsImmediately(billingState, hasSubscriptionHistory) ? "Billing starts today" : "Start your free trial"}
                                                                </div>
                                                            ) : null}

                                                            {/* headline */}
                                                            <h2 className="mt-3 text-[34px] font-bold leading-[1.05] text-neutral-900">
                                                                Publish apps and websites in one click
                                                            </h2>

                                                            {/* subcopy */}
                                                            <p className="mt-3 text-[13px] leading-relaxed text-neutral-600">
                                                                Build websites with databases, products, and AI integrations, access way more features, then publish them from the same dashboard.
                                                            </p>

                                                            {/* {canUseExitOffer ? (
                                                                <p className="mt-2 text-[12px] font-semibold text-neutral-700">
                                                                    Limited welcome offer ends in {step5Time.mm}:{step5Time.ss}
                                                                </p>
                                                            ) : null} */}

                                                            {/* feature list */}
                                                            <div className="mt-5 space-y-3">
                                                                <div className="flex items-start gap-3 text-[14px] text-neutral-800">
                                                                    <span className="mt-[2px] inline-flex h-5 w-5 items-center justify-center rounded-full text-[14px] font-black text-accent">
                                                                        ✓
                                                                    </span>
                                                                    <span className="leading-snug">Deploy 40+ websites/mo</span>
                                                                </div>

                                                                <div className="flex items-start gap-3 text-[14px] text-neutral-800">
                                                                    <span className="mt-[2px] inline-flex h-5 w-5 items-center justify-center rounded-full text-[14px] font-black text-accent">
                                                                        ✓
                                                                    </span>
                                                                    <span className="leading-snug">One-click publishing</span>
                                                                </div>

                                                                <div className="flex items-start gap-3 text-[14px] text-neutral-800">
                                                                    <span className="mt-[2px] inline-flex h-5 w-5 items-center justify-center rounded-full text-[14px] font-black text-accent">
                                                                        ✓
                                                                    </span>
                                                                    <span className="leading-snug">AI Agent task-force to help you code</span>
                                                                </div>

                                                                <div className="flex items-start gap-3 text-[14px] text-neutral-800">
                                                                    <span className="mt-[2px] inline-flex h-5 w-5 items-center justify-center rounded-full text-[14px] font-black text-accent">
                                                                        ✓
                                                                    </span>
                                                                    <span className="leading-snug">Highest generation queue priority</span>
                                                                </div>


                                                                <div className="flex items-start gap-3 text-[14px] text-neutral-800">
                                                                    <span className="mt-[2px] inline-flex h-5 w-5 items-center justify-center rounded-full text-[14px] font-black text-accent">
                                                                        ✓
                                                                    </span>
                                                                    <span className="leading-snug">24/7 Human support included</span>
                                                                </div>
                                                            </div>

                                                            {/* small secondary action */}
                                                            <div className="mt-6 text-center">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openExitOffer("close")}
                                                                    className="text-[12px] font-semibold text-neutral-500 hover:text-neutral-700"
                                                                >
                                                                    Not ready to deploy yet
                                                                </button>
                                                            </div>

                                                            {/* primary CTA */}
                                                            <div className="mt-5">
                                                                <motion.button
                                                                    type="button"
                                                                    onClick={() => void startProCheckout()}
                                                                    disabled={checkoutBusy || !billingResolved}
                                                                    className="w-full rounded-2xl px-5 py-4 text-[15px] font-extrabold text-white shadow-[0_18px_44px_rgba(0,0,0,0.28)] focus:outline-none focus:ring-2 focus:ring-black/10 disabled:cursor-wait disabled:opacity-70"
                                                                    style={{ backgroundColor: ACCENT }}
                                                                    whileHover={{ scale: 1.01 }}
                                                                    whileTap={{ scale: 0.99 }}
                                                                    transition={{ duration: 0.16, ease: "easeOut" }}
                                                                >
                                                                    {checkoutBusy ? "Redirecting to Stripe…" : !billingResolved ? "Loading…" : viewerBillsImmediately(billingState, hasSubscriptionHistory) ? "Upgrade now — billing starts today & publish →" : "Start your 7-day free trial & publish →"}
                                                                </motion.button>

                                                                <p className="mt-3 text-center text-[11px] text-neutral-500">
                                                                    {!billingResolved ? "\u00A0" : billingState === "trialing" ? ONE_CLICK_UPGRADE_CHARGE_NOTE : viewerBillsImmediately(billingState, hasSubscriptionHistory) ? "Billed immediately. Cancel anytime before renewal." : `Free for ${STRIPE_TRIAL_DAYS} days, then billed monthly. Cancel anytime before renewal.`}
                                                                </p>
                                                            </div>
                                                        </div>
                                                    </div>

                                                    {/* Exit offer modal (ONLY place you show the discount) */}
                                                    <AnimatePresence>
                                                        {canUseExitOffer && showExitOffer && (
                                                            <motion.div
                                                                key="exit-offer"
                                                                initial={{ opacity: 0 }}
                                                                animate={{ opacity: 1 }}
                                                                exit={{ opacity: 0 }}
                                                                className="fixed inset-0 z-[9999] flex items-start justify-center overflow-y-auto bg-black/70 backdrop-blur-sm p-2 sm:items-center sm:p-4"
                                                                role="dialog"
                                                                aria-modal="true"
                                                            >
                                                                <motion.div
                                                                    initial={{ opacity: 0, y: 24, scale: 0.96 }}
                                                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                                                    exit={{ opacity: 0, y: 16, scale: 0.96 }}
                                                                    transition={{ duration: 0.22, ease: [0.23, 0.82, 0.25, 1] }}
                                                                    className="relative w-full max-w-md max-h-[calc(100dvh-1rem)] overflow-y-auto overscroll-contain rounded-[28px] border border-neutral-200 bg-white shadow-[0_24px_80px_rgba(0,0,0,0.20)] sm:max-h-[calc(100dvh-3rem)]"
                                                                >
                                                                    {/* ultra-minimal header strip */}
                                                                    <div className="h-1 w-full" style={{ backgroundColor: ACCENT }} />

                                                                    {/* tighter padding, more “exclusive” */}
                                                                    <div className="px-3 pb-3 pt-3 sm:px-4 sm:pb-4">
                                                                        <div className="flex items-start justify-between gap-3">
                                                                            <div className="min-w-0">
                                                                                {/* small whisper label */}
                                                                                <div className="flex items-center gap-2">
                                                                                    <span
                                                                                        className="inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-[0.16em] uppercase"
                                                                                        style={{
                                                                                            borderColor: `${ACCENT}33`,
                                                                                            backgroundColor: `${ACCENT}10`,
                                                                                            color: ACCENT,
                                                                                        }}
                                                                                    >
                                                                                        One-time Deal
                                                                                    </span>
                                                                                </div>

                                                                                {/* discount line: big number, not heavy font */}
                                                                                <div className="mt-5 flex justify-center items-baseline gap-2 text-center">
                                                                                    <span className="text-[26px] font-semibold leading-[1.04] text-neutral-900 sm:text-[30px]">Last chance to upgrade</span>
                                                                                </div>

                                                                                <div className="mt-3 flex justify-center items-baseline gap-2 text-center">
                                                                                    <span className="text-[24px] font-bold leading-none text-[#FF8D21] sm:text-[28px]">40% off</span>
                                                                                    <span className="text-[12px] font-medium text-neutral-600 sm:text-[13px]">your first month</span>
                                                                                </div>
                                                                                <div className="mt-3 flex justify-center">
                                                                                    <div className="inline-flex items-center gap-2 rounded-full border border-[#FF8D2133] bg-[#FF8D2110] px-3 py-1.5 text-[12px] font-semibold text-[#c86f1f]">
                                                                                        <span className="inline-flex h-2 w-2 rounded-full bg-[#FF8D21]" />
                                                                                        Offer expires in {step5Time.mm}:{step5Time.ss}
                                                                                    </div>
                                                                                </div>

                                                                                <div className="mt-4 flex items-center gap-3 rounded-2xl px-1 py-1">
                                                                                    <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-full border border-neutral-200 bg-neutral-100 shadow-sm sm:h-14 sm:w-14">
                                                                                        <Image
                                                                                            src="/images/testimonial-avatar.jpg"
                                                                                            alt="Kloner member"
                                                                                            fill
                                                                                            sizes="56px"
                                                                                            className="object-cover"
                                                                                        />
                                                                                    </div>
                                                                                    <div className="min-w-0">
                                                                                        <p className="text-[12px] leading-relaxed text-neutral-700 sm:text-[13px]">
                                                                                            “We launch faster, save money, and don’t need extra tools.”
                                                                                        </p>
                                                                                        <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                                                                                            — Jamie L., Kloner Pro user
                                                                                        </p>

                                                                                        <div className="flex items-center gap-1 text-[11px] text-neutral-600 shrink-0">
                                                                                            <span className="text-amber-500">★★★★★</span>
                                                                                            <span className="text-neutral-500">4.9</span>
                                                                                        </div>
                                                                                    </div>
                                                                                </div>

                                                                                <div className="mt-4 space-y-3">
                                                                                    <div className="rounded-2xl px-0 py-1">
                                                                                        <div className="flex items-baseline justify-between gap-3">
                                                                                            <p className="text-sm font-semibold text-neutral-900">Save time on setup</p>
                                                                                            <p className="text-[12px] font-semibold text-[rgba(255,141,33,1)]">avg 40 hrs</p>
                                                                                        </div>
                                                                                        <p className="mt-1 text-[12px] leading-relaxed text-neutral-600 sm:text-[13px]">
                                                                                            Start from templates instead of blank pages and cut the heavy setup work.
                                                                                        </p>
                                                                                    </div>

                                                                                    <div className="rounded-2xl px-0 py-1">
                                                                                        <div className="flex items-baseline justify-between gap-3">
                                                                                            <p className="text-sm font-semibold text-neutral-900">Save money on builds</p>
                                                                                            <p className="text-[12px] font-semibold text-[rgba(255,141,33,1)]">avg $1000</p>
                                                                                        </div>
                                                                                        <p className="mt-1 text-[12px] leading-relaxed text-neutral-600 sm:text-[13px]">
                                                                                            Ship polished sites without paying premium platform fees for every project.
                                                                                        </p>
                                                                                    </div>

                                                                                    <div className="rounded-2xl px-0 py-1">
                                                                                        <div className="flex items-baseline justify-between gap-3">
                                                                                            <p className="text-sm font-semibold text-neutral-900">Boost your output</p>
                                                                                            {/* <p className="text-[12px] font-semibold text-[rgba(255,141,33,1)]">avg 160 hrs</p> */}
                                                                                        </div>
                                                                                        <p className="mt-1 text-[12px] leading-relaxed text-neutral-600 sm:text-[13px]">
                                                                                            Handle five roles from one place, without extra overhead.
                                                                                        </p>
                                                                                        <p className="mt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-500 sm:text-[11px]">
                                                                                            1 Kloner user = 5 roles
                                                                                        </p>
                                                                                    </div>
                                                                                </div>

                                                                            </div>

                                                                            <button
                                                                                type="button"
                                                                                onClick={() => {
                                                                                    setShowExitOffer(false);
                                                                                    setExitOfferReason(null);
                                                                                }}
                                                                                aria-label="Close"
                                                                                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-200 bg-white text-[18px] leading-none text-neutral-700 hover:bg-neutral-50"
                                                                                style={{ aspectRatio: "1 / 1" }}
                                                                            >
                                                                                ×
                                                                            </button>

                                                                        </div>

                                                                        {/* Primary CTA */}
                                                                        <div className="mt-6">
                                                                            <motion.button
                                                                                type="button"
                                                                                onClick={() => {
                                                                                    setShowExitOffer(false);
                                                                                    void startProCheckout();
                                                                                }}
                                                                                disabled={checkoutBusy || !billingResolved}
                                                                                className="w-full rounded-2xl px-5 py-4 text-[15px] font-extrabold text-white shadow-[0_18px_44px_rgba(0,0,0,0.28)] focus:outline-none focus:ring-2 focus:ring-black/10 disabled:cursor-wait disabled:opacity-70"
                                                                                style={{ backgroundColor: ACCENT }}
                                                                                whileHover={{ scale: 1.01 }}
                                                                                whileTap={{ scale: 0.99 }}
                                                                                transition={{ duration: 0.16, ease: "easeOut" }}
                                                                            >
                                                                                {checkoutBusy ? "Redirecting to Stripe…" : !billingResolved ? "Loading…" : viewerBillsImmediately(billingState, hasSubscriptionHistory) ? "Upgrade now — billing starts today →" : "Start Trial & Claim 40% off now →"}
                                                                            </motion.button>

                                                                            <p className="mt-3 text-center text-[11px] text-neutral-500">
                                                                                {billingState === "trialing" ? ONE_CLICK_UPGRADE_CHARGE_NOTE : "Billed immediately. 40% off applies to your first month."}
                                                                            </p>
                                                                        </div>

                                                                        {/* Secondary action */}
                                                                        <div className="mt-4 text-center">
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => {
                                                                                    setShowExitOffer(false);
                                                                                    closeDeployWizard();
                                                                                }}
                                                                                className="text-[12px] font-semibold text-neutral-500 hover:text-neutral-700"
                                                                            >
                                                                                No, don&apos;t publish my app live
                                                                            </button>
                                                                        </div>
                                                                    </div>
                                                                </motion.div>
                                                            </motion.div>
                                                        )}
                                                    </AnimatePresence>
                                                </motion.div>
                                            )}


                                        </AnimatePresence>
                                    </div>
                                </motion.div>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>



                <Toasts toasts={toasts} />

                <style jsx global>{`
                @keyframes ghost-hammer-swing {
                    0% {
                        transform: rotate(-20deg) translateY(-1px);
                    }
                    25% {
                        transform: rotate(-5deg) translateY(0);
                    }
                    50% {
                        transform: rotate(10deg) translateY(1px);
                    }
                    75% {
                        transform: rotate(-5deg) translateY(0);
                    }
                    100% {
                        transform: rotate(-20deg) translateY(-1px);
                    }
                }
                .ghost-hammer-swing {
                    animation: ghost-hammer-swing 0.8s ease-in-out infinite;
                    transform-origin: 25% 10%;
                }
                @keyframes dashboard-create-plus-pulse {
                    0%, 100% {
                        transform: scale(1);
                        box-shadow: 0 0 0 0 rgba(255, 141, 33, 0.14), 0 14px 36px rgba(255, 141, 33, 0.28);
                    }
                    50% {
                        transform: scale(1.16);
                        box-shadow: 0 0 0 14px rgba(255, 141, 33, 0.05), 0 20px 50px rgba(255, 141, 33, 0.36);
                    }
                }
                .dashboard-create-plus-pulse {
                    animation: dashboard-create-plus-pulse 1.7s ease-in-out infinite;
                    transform-origin: center;
                }
                @keyframes ghost-generate-pulse {
                    0%, 100% {
                        box-shadow: 0 24px 80px rgba(255, 141, 33, 0.20);
                    }
                    50% {
                        box-shadow: 0 30px 95px rgba(255, 141, 33, 0.28);
                    }
                }
            `}</style>

                <style>
                    {`@keyframes spin{to{transform:rotate(360deg)}}`}
                </style>

                {/* screenshot viewer */}
                {
                    viewerOpen && shots[viewerIdx] && (
                        <div className="fixed inset-0 z-[10000]">
                            <div
                                className="absolute inset-0 bg-black/70 backdrop-blur-sm"
                                onClick={closeViewer}
                            />
                            <div className="absolute inset-0 p-4 sm:p-6 md:p-8 grid place-items-center">
                                <div className="relative w-full h-full max-w-[min(95vw,1400px)]">
                                    <div className="absolute top-0 bg-black/70 h-20 left-0 right-0 z-10 flex items-center justify-between gap-2 p-2 sm:p-3">
                                        <div className="text-[11px] sm:text-sm text-white/80 truncate">
                                            {shots[viewerIdx].fileName}
                                        </div>
                                        <button
                                            onClick={closeViewer}
                                            className="rounded-md"
                                            style={{
                                                background: ACCENT,
                                                color: "#fff",
                                                padding: "6px 10px",
                                                fontSize: "12px",
                                            }}
                                        >
                                            Close
                                        </button>
                                    </div>
                                    <div className="absolute inset-0 mt-8 mb-8 overflow-auto rounded-md ring-1 ring-white/10 bg-black/40">
                                        <div className="min-h-full w-full grid place-items-center p-4">
                                            <Image
                                                src={shots[viewerIdx].url}
                                                alt={shots[viewerIdx].fileName}
                                                width={1600}
                                                height={1000}
                                                sizes="(min-width: 1024px) 900px, 100vw"
                                                className="h-auto w-full max-w-full object-contain"
                                            />

                                        </div>
                                    </div>
                                    <button
                                        onClick={prevShot}
                                        className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full text-white h-9 w-9 grid place-items-center shadow ring-1 ring-neutral-200"
                                        style={{ background: ACCENT }}
                                        aria-label="Previous screenshot"
                                    >
                                        ‹
                                    </button>
                                    <button
                                        onClick={nextShot}
                                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full text-white h-9 w-9 grid place-items-center shadow ring-1 ring-neutral-200"
                                        style={{ background: ACCENT }}
                                        aria-label="Next screenshot"
                                    >
                                        ›
                                    </button>
                                </div>
                            </div>
                        </div>
                    )
                }

                {/* generic paywall */}
                {
                    showCreditsPaywall && (
                    <WebsitePrePaywall
                        open={Boolean(showCreditsPaywall)}
                        onClose={() => {
                            if (showCreditsPaywall === "early_generation") {
                                void sendKlonerSlackEvent("early_paywall_closed", { email: user?.email })
                                    .catch((error) => console.warn("Failed to send early paywall close Slack alert", error));
                            }
                            abortUrlGenerationFlow();
                            setShowCreditsPaywall(null);
                            setAdminPaywallPreview(false);
                        }}
                        onStartCheckout={() => {
                            if (adminPaywallPreview) return;
                            setShowCreditsPaywall(null);
                            const isTrialLimitPaywall = showCreditsPaywall === "trial_snapshot" || showCreditsPaywall === "trial_ai";
                            void startProCheckout(showCreditsPaywall === "deploy", isTrialLimitPaywall);
                        }}
                            showTrialChoice={showCreditsPaywall === "early_generation" && STRIPE_TRIAL_DAYS > 0 && !viewerBillsImmediately(billingState, hasSubscriptionHistory)}
                            onTrialChoiceChange={(useTrial) => {
                                if (useTrial) return;
                                void sendKlonerSlackEvent("stripe_trial_option_disabled", {
                                    email: user?.email,
                                    context: "dashboard_scan",
                                }).catch((error) => console.warn("Failed to send trial choice Slack alert", error));
                            }}
                            onStartCheckoutWithChoice={async (useTrial) => {
                                if (adminPaywallPreview) return;
                                const isDeploy = showCreditsPaywall === "deploy";
                                const isEarlyPaywall = showCreditsPaywall === "early_generation";
                                setShowCreditsPaywall(null);
                                await startProCheckout(isDeploy, !useTrial || viewerBillsImmediately(billingState, hasSubscriptionHistory), isEarlyPaywall ? ({ trial, requestedTrial, trialReason }) => sendKlonerSlackEvent("stripe_checkout_redirecting", {
                                        email: user?.email,
                                        trial,
                                        requestedTrial,
                                        trialReason,
                                        context: "dashboard_scan",
                                    }) : undefined);
                            }}
                            checkoutBusy={checkoutBusy}
                            title={
                                adminPaywallPreview
                                    ? `Admin preview: ${showCreditsPaywall === "trial_snapshot" ? "trial scan limit paywall" : "trial AI limit paywall"} (not your account state)`
                                    : showCreditsPaywall === "early_generation"
                                    ? "Ready to build your website?"
                                    : showCreditsPaywall === "trial_snapshot"
                                    ? "You’ve used your monthly trial scans"
                                    : showCreditsPaywall === "trial_ai"
                                    ? "You’ve used your trial AI changes"
                                    : showCreditsPaywall === "archive_size"
                                    ? "Upgrade to capture sites of this size"
                                    : showCreditsPaywall === "deploy"
                                    ? "A full account is required to deploy"
                                    : userTier === "free"
                                        ? "You’ve hit the limit on your free plan"
                                        : `You’ve hit the limit on your ${userTier} plan`
                            }
                            description={
                                showCreditsPaywall === "early_generation"
                                    ? "This generation is paused until your account is upgraded."
                                    : showCreditsPaywall === "trial_snapshot"
                                    ? `Your trial includes ${TRIAL_CREDIT_LIMITS.screenshotMonthly + TRIAL_CREDIT_LIMITS.previewMonthly} scan credits each month. Upgrade to continue scanning.`
                                    : showCreditsPaywall === "trial_ai"
                                    ? `Your trial includes ${TRIAL_AI_EDIT_CHANGE_LIMIT} AI changes. Upgrade to keep using the AI agent.`
                                    : showCreditsPaywall === "screenshot"
                                    ? (
                                        <>
                                            You have used all monthly scan credits.{" "}
                                            <button
                                                type="button"
                                                onClick={() => setShowCreditsPaywall("screenshot")}
                                                className="font-bold underline underline-offset-4 decoration-current"
                                            >
                                                Upgrade
                                            </button>{" "}
                                            to capture more pages and monitor more sites.
                                        </>
                                    )
                                    : showCreditsPaywall === "archive_size"
                                        ? "This website is too large for the Free plan. Upgrade to capture sites of this size."
                                        : showCreditsPaywall === "preview"
                                        ? "You have used all monthly scan credits. Upgrade your plan to create more websites and unlock one-click deployment."
                                        : showCreditsPaywall === "deploy"
                                            ? "Deployment requires an active paid subscription and is not included in the free trial. Upgrading starts your paid plan and billing immediately."
                                            : "Publish your website live from the editor. Upgrade to unlock one-click deploy and higher monthly credits."
                            }
                            benefits={showCreditsPaywall === "trial_snapshot"
                                ? [`${CREDIT_LIMITS.pro.screenshotMonthly + CREDIT_LIMITS.pro.previewMonthly} scan credits per month on Pro`, `${CREDIT_LIMITS.pro.editMonthly} AI edit credits each month`, "Unlock deployments and live URLs", "Download your website code", "Priority rendering and faster queues"]
                                : showCreditsPaywall === "trial_ai"
                                    ? [`${CREDIT_LIMITS.pro.screenshotMonthly + CREDIT_LIMITS.pro.previewMonthly} scan credits per month on Pro`, `${CREDIT_LIMITS.pro.editMonthly} AI edit credits each month`, "Keep using the AI agent to edit your website", "Unlock deployments and live URLs", "Download your website code"]
                                    : undefined}
                            secondaryLabel={showCreditsPaywall === "early_generation" ? "Not now — cancel scan" : undefined}
                            primaryLabel={adminPaywallPreview ? "Preview only — checkout disabled" : showCreditsPaywall === "deploy" || showCreditsPaywall === "trial_snapshot" || showCreditsPaywall === "trial_ai" || viewerBillsImmediately(billingState, hasSubscriptionHistory) ? BILLING_STARTS_TODAY_CTA : TRIAL_CTA_LABEL}
                            billingStartsToday={viewerBillsImmediately(billingState, hasSubscriptionHistory)}
                            billingPending={!billingResolved}
                            footerNote={showCreditsPaywall === "deploy" ? billingState === "trialing" ? ONE_CLICK_UPGRADE_CHARGE_NOTE : "Deployment unlocks with an active paid subscription." : showCreditsPaywall === "trial_snapshot" || showCreditsPaywall === "trial_ai" ? ONE_CLICK_UPGRADE_CHARGE_NOTE : viewerBillsImmediately(billingState, hasSubscriptionHistory) ? BILLING_STARTS_TODAY_NOTE : "Cancel anytime before renewal."}
                            zIndexClassName="z-[12049]"
                        />
                    )
                }

                {
                    showRecoveryCheckoutLoader ? (
                        <div className="fixed inset-0 z-[13000] flex items-center justify-center bg-black/55 px-4 backdrop-blur-md">
                            <div className="w-full max-w-sm rounded-[28px] border border-white/20 bg-[#302e2b] px-6 py-6 text-center text-white shadow-[0_24px_80px_rgba(0,0,0,0.5),0_0_24px_rgba(255,255,255,0.08)]">
                                <div className="mt-4 flex items-center justify-center gap-2 text-[#FF8D21]">
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                    <p className="text-sm font-semibold">Opening secure Stripe checkout...</p>
                                </div>
                                <p className="mt-2 text-xs leading-5 text-neutral-300">Please wait while we prepare your session.</p>
                                <div className="mt-4 flex justify-center">
                                    <span className="inline-flex items-center gap-2 text-xs font-medium text-neutral-300">
                                        <span>powered by</span>
                                        <Image src="/images/stripe.png" alt="Stripe" width={160} height={52} className="h-9 w-auto object-contain" />
                                    </span>
                                </div>
                            </div>
                        </div>
                    ) : null
                }

                {
                    null
                }

                {/* PRO paywall for apps */}
                {
                    showProPaywall && (
                        <div className="fixed inset-0 z-[12000] simple-fade-in">
                            <div className="absolute inset-0 bg-black/60 simple-fade-in" />
                            <div className="absolute inset-0 flex items-center justify-center p-4 simple-fade-in">
                                <div className="w-full max-w-md rounded-2xl bg-white shadow-xl border border-neutral-200 p-6 text-sm text-neutral-800 simple-fade-in">
                                    <div className="flex items-center gap-2 mb-2">
                                        <Crown className="h-4 w-4 text-amber-500" />
                                        <h3 className="text-base font-semibold">
                                            Upgrade to Pro to launch faster
                                        </h3>
                                    </div>
                                    <p className="text-sm text-neutral-600 mb-3">
                                        Pro unlocks app generation, website publishing, and higher monthly scan credits.
                                    </p>
                                    <ul className="mb-4 list-disc list-inside text-sm text-neutral-700 space-y-1">
                                        <li>Create and deploy high performant apps and websites</li>
                                        <li>Publish HTML websites from the same dashboard</li>
                                        <li>Get higher limits and faster queue priority</li>
                                    </ul>
                                    <div className="flex items-center justify-end gap-2">
                                        <button
                                            type="button"
                                            onClick={() => setShowProPaywall(false)}
                                            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm text-neutral-700 hover:bg-neutral-50"
                                        >
                                            Not now
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setShowProPaywall(false);
                                                startProCheckout();
                                            }}
                                            className="rounded-md px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
                                            style={{ backgroundColor: ACCENT }}
                                            disabled={!billingResolved}
                                        >
                                            {!billingResolved ? "Loading…" : viewerBillsImmediately(billingState, hasSubscriptionHistory) ? BILLING_STARTS_TODAY_CTA : "Start your free trial"}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )
                }

                {/* deploy next-steps banner */}
                {
                    showDeployNextSteps && (
                        <div className="fixed bottom-4 left-1/2 z-[9000] -translate-x-1/2 px-4">
                            <div className="max-w-xl rounded-2xl border border-neutral-400 bg-white shadow-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3 text-sm sm:text-sm text-neutral-800">
                                <div className="flex-1">
                                    <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-800">
                                        <CheckCircle2 className="text-green-600" />
                                        <span>New deployment in progress</span>
                                    </div>
                                    <p className="mt-1 text-[11px] sm:text-sm text-neutral-600">
                                        Watch build status, logs, and history on the
                                        Deployments tab. Your latest deploy has just been
                                        created.
                                    </p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowDeployNextSteps(false);
                                            router.push("/dashboard/deployments");
                                        }}
                                        className="rounded-md px-3 py-1.5 text-[11px] sm:text-sm text-white"
                                        style={{ backgroundColor: ACCENT }}
                                    >
                                        Open deployments
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setShowDeployNextSteps(false)}
                                        className="rounded-md border border-neutral-300 px-3 py-1.5 text-[11px] sm:text-sm text-neutral-700 hover:bg-neutral-50"
                                    >
                                        Dismiss
                                    </button>
                                </div>
                            </div>
                        </div>
                    )
                }
                <SuccessConfetti
                    open={showDeploySuccessConfetti}
                    title="Your website is live."
                    message="The deploy finished successfully."
                    onDismiss={() => setShowDeploySuccessConfetti(false)}
                />
                <SuccessConfetti
                    open={showTopupSuccessConfetti}
                    title="Credits added"
                    message="Top-up confirmed and credits were added to your account."
                    onDismiss={() => setShowTopupSuccessConfetti(false)}
                />
                <SuccessConfetti
                    open={showBillingSuccessConfetti}
                    title="Subscription active"
                    message="Your billing update went through. You can keep building now."
                    onDismiss={() => setShowBillingSuccessConfetti(false)}
                    durationMs={6000}
                    plainCheckmark
                />
            </div>
        </main>
    );
}
