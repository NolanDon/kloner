// src/components/AppBuilderEditorAgentChat.tsx
"use client";

import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { Paperclip } from "lucide-react";
import { normalizeAgentImages, type AgentImageAttachment } from "@/src/lib/agentAttachments";
import { WorkspaceAgentLoader, WorkspaceAgentProgress } from "./WorkspaceAgentActivity";
import WorkspaceRestoreControls, { type WorkspaceRestoreState } from "./WorkspaceRestoreControls";
import { Send, Bot, RotateCcw, Database, FileText, RefreshCw, X, AlertTriangle, ChevronDown, ChevronUp, ExternalLink, Copy, Check, Info, ThumbsUp, ThumbsDown, Search } from "lucide-react";
import { ensureSessionAndCsrf } from "@/lib/auth-client";
import { useAuth } from "@/src/hooks/useAuth";
import { db } from "@/lib/firebase";
import { doc, onSnapshot } from "firebase/firestore";
import { useModal } from "@/components/ui/ModalContext";
import EditPlanJobStatusCard from "@/components/EditPlanJobStatusCard";
import { buildPreviewIssueEvidence, type PreviewIssueCounts } from "./previewIssueSummary";
import type { PreviewFailureContract } from "./previewFailureContract";
import {
    applyEditPlanOps,
    extractCompletedEditPlanProposal,
    formatEditPlanBackpressureMessage,
    fetchEmbeddingEditPlan,
    fetchEmbeddingEditPlanJobStatus,
    fetchEmbeddingSearch,
    fetchWorkspaceAutonomyAgentV3,
    revertWorkspaceAutonomyAgentV3,
    getEmbeddingSearchErrorMessage,
    getEmbeddingSearchRefreshQueuedNotice,
    getEditPlanJobPollDelayMs,
    getEditPlanJobQueueAgeSeconds,
    getEditPlanRetryAfterSeconds,
    isEditPlanBackpressureResult,
    normalizeEmbeddingEditPlanResponse,
    normalizeEmbeddingEditPlanJobStatus,
    normalizeEmbeddingSearchResponse,
    isEditPlanJobActiveStatus as isActiveEditPlanJobStatus,
    isEditPlanJobExpiredByQueueAge,
    isEditPlanJobTerminalStatus,
    shouldResumeWorkspaceV3JobPoll,
    canRevertTimelineCheckpoint,
    workspaceV3JobKey,
    type AppEmbeddingEditPlanJobStatus,
    type AppEmbeddingEditPlanProposal,
    type AppEmbeddingEditPlanOp,
    type AppEmbeddingEditPlanResponse,
    type WorkspaceAutonomyRepairContext,
    type WorkspaceAutonomyAgentV3Result,
} from "@/src/lib/appEmbeddingsClient";
import {
    buildProjectFrameworkPrompt,
    chooseFrameworkCurrentFile,
    detectProjectFramework,
    planWouldSwitchFramework,
} from "@/src/lib/projectFramework";
import { BASIC_MONTHLY_PRICE_USD } from "@/src/lib/billingAccess";
import {
    TRIAL_AI_EDIT_CHANGE_LIMIT,
    deriveAiEditCreditsRemaining,
    shouldShowAiCreditsBanner,
    resolveEffectiveTier,
    type UserTier,
} from "@/src/lib/credits";
import { deriveEmbeddingCurrentPath } from "@/src/lib/embeddingCurrentPath";
import {
    buildChatRestorePointRevertSuccessMessage,
    buildChatRestorePointsErrorMessage,
    buildRestorePointEndpointAuditPrompt,
    getLatestChatRestorePoint,
    getPreferredOrLatestChatRestorePoint,
    isRestorePointListEndpointMissing,
    normalizeChatRestorePoints,
    type ChatEmbeddingRestorePoint,
} from "@/src/lib/chatRestorePoints";
import {
    resolveApplyState,
    hasWriteProof,
    buildApplyStateMessage,
    resolveCompletedApplyStateWithWriteFallback,
} from "@/src/lib/editPlanApplyContract";
import { resolveEditPlanCreditCharge } from "@/src/lib/editPlanCreditConsumption";
import { resolveAppBuilderChatRoute, type AppBuilderChatMode, type AppBuilderChatRoute } from "@/src/lib/appBuilderChatIntent";
import CoinLottieBadge from "@/components/tools/CoinLottieBadge";
import { requestPreviewForceFresh, requestWorkspacePreviewRefresh } from "@/components/previewRefresh";
import { isWorkspacePreviewConnectionFailure, workspacePreviewConnectionMessage } from "@/src/lib/workspaceHealth";
import { summarizeRestorePointDiff, buildRestorePointDiffPreview } from "@/src/lib/restorePointDiff";
import { stripWorkspaceInternalSummaryMetadata } from "@/src/lib/workspaceAgentSummary";
import {
    AGENT_LANGUAGES,
    AGENT_LANGUAGE_NATIVE_LABELS,
    detectAgentLanguage,
    detectBrowserAgentLanguage,
    languagePreferenceAnswer,
    languagePreferenceConfirmation,
    languagePreferencePrompt,
    normalizeAgentLanguage,
    type AgentLanguage,
} from "@/src/lib/agentLanguage";
import { requestWithAppScopeRecovery } from "@/src/lib/appScopeRecovery";

type SummarySearchFeedbackContext = {
    appId: string;
    query: string;
    currentPath: string | null;
    requestedAt: number;
    selectedFiles: string[];
    framework?: string | null;
    frameworkLabel?: string | null;
    frameworkConfidence?: string | null;
    frameworkReason?: string | null;
    search?: {
        request?: Record<string, unknown> | null;
        response?: Record<string, unknown> | null;
    } | null;
    jobId?: string | null;
    requestId?: string | null;
    statusUrl?: string | null;
    responseSchemaVersion?: string | null;
    reportCode?: string | null;
    summaryText?: string | null;
    reportPrompt?: string | null;
    traceSummary?: unknown;
    reportRequest?: unknown;
    reportResponse?: unknown;
    reportOutcome?: unknown;
};

type EditPlanRequestMeta = {
    appId: string;
    query: string;
    currentPath: string | null;
    requestedAt: number;
    preflightRestorePointId?: string | null;
    selectedFiles: string[];
    framework?: string | null;
    frameworkLabel?: string | null;
    frameworkConfidence?: string | null;
    frameworkReason?: string | null;
    search?: {
        request?: Record<string, unknown> | null;
        response?: Record<string, unknown> | null;
    } | null;
    statusUrl?: string | null;
    responseSchemaVersion?: string | null;
    reportCode?: string | null;
    summaryText?: string | null;
    reportPrompt?: string | null;
    traceSummary?: unknown;
    reportRequest?: unknown;
    reportResponse?: unknown;
    reportOutcome?: unknown;
};

type Message = {
    attachments?: AgentImageAttachment[];
    acknowledged?: boolean;
    id: string;
    role: "user" | "assistant";
    content: string;
    timestamp: Date;
    type: "text" | "code" | "file-edit";
    debugDetails?: string;
    restorePointId?: string;
    restoreActionLabel?: string;
    workspaceRestore?: WorkspaceRestoreState;
    workspaceProgress?: boolean;
    migrationProposalId?: string;
    migrationSql?: string;
    migrationDestructive?: boolean;
    migrationStatus?: "PENDING" | "APPLYING" | "APPLIED" | "FAILED";
    migrationErrorCode?: string;
    migrationRelationName?: string;
    migrationCanRegenerate?: boolean;
    migrationRetryPrompt?: string;

    stagedBundleId?: string;
    supabaseContinuationPrompt?: string;
    supabaseContinuationStatus?: "PENDING" | "CONTINUE" | "DISMISS";
    dbSetupPrompt?: string;
    dbSetupStatus?: "PENDING" | "CONNECT" | "BASIC" | "DISMISS";
    retryPrompt?: string;
    retryStatus?: number;
    editPlanRetryPrompt?: string;
    editPlanRetryCurrentPath?: string | null;
    editPlanRebuildPrompt?: boolean;
    editPlanFailure?: boolean;
    editPlanFailureCode?: string;
    editPlanFailureJobId?: string;
    editPlanFailureRequestId?: string;
    editPlanFailureHttpStatus?: number;
    restorePointsCard?: boolean;
    restorePointsCardReason?: string;
    summaryFeedbackContext?: SummarySearchFeedbackContext;
    workspaceRepairPrompt?: string;
    workspaceRepairContext?: WorkspaceAutonomyRepairContext;
    workspaceRepairStatus?: "PENDING" | "RUNNING" | "DONE";
};

type StagedBundle = {
    id: string;
    createdAt: number;
    label: string;
    proposalIds: string[];
    appliedProposalIds: Record<string, boolean>;
    ops: AppEmbeddingEditPlanOp[];
    rawPlan: AppEmbeddingEditPlanResponse;
    creditRequestId?: string;
    needsRebuild?: boolean;
};

type Checkpoint = {
    id: string;
    timestamp: Date;
    description: string;
    files: { [path: string]: string };
};

type DatabaseConnection = {
    id: string;
    name: string;
    type: string;
    host: string;
    port: number;
    database: string;
    status: "connected" | "disconnected" | "connecting";
};

const MAX_EDITOR_PROMPT_CHARS = 600;

function getWorkspaceAutonomyV3PollDelayMs(elapsedMs: number): number {
    if (elapsedMs < 10_000) return 3_000;
    if (elapsedMs < 60_000) return 5_000;
    return 8_000;
}

type ChatRequestPageOption = {
    path: string;
    route: string;
    label: string;
};

export type AppBuilderEditorAgentChatProps = {
    appId: string;
    files: { [path: string]: { content: string; lastModified: number } };
    currentFile?: string | null;
    onFileEdit: (path: string, content: string, creditRequestId?: string) => void;
    onFilesReplace?: (files: { [path: string]: { content: string; lastModified: number } }) => void;
    onRestoreApplied?: (args: {
        previousFiles: { [path: string]: { content: string; lastModified: number } };
        restoredFiles: { [path: string]: { content: string; lastModified: number } };
    }) => void | Promise<void>;
    creditError?: string | null;
    previewReady?: boolean;
    previewIssue?: string | null;
    previewIssueCounts?: PreviewIssueCounts | null;
    previewIssueDiagnostics?: string | null;
    previewIssueFailure?: PreviewFailureContract | null;
    previewIssueActionLabel?: string | null;
    onPreviewIssueAction?: () => void;
    onPreviewIssueFixRequest?: () => void;
    onUserMessageSent?: () => void;
    onIntroSequenceComplete?: () => void;
    onRequestUpgradePaywall?: () => void;
    topupModalTrigger?: number;
    welcomeContext?: {
        source?: "prompt" | "url" | "quickstart" | "template" | "sample" | "unknown";
        prompt?: string | null;
        url?: string | null;
        templateName?: string | null;
    };
    agentMode?: "v2" | "v3";
};

function resolveFallbackCurrentFile(files: { [path: string]: { content: string; lastModified: number } }, currentFile?: string | null): string | null {
    const framework = detectProjectFramework(files);
    return chooseFrameworkCurrentFile(files, framework, currentFile);
}

function isChatRequestPageFile(path: string): boolean {
    const value = String(path || "").trim();
    if (!value) return false;
    return (
        /^(?:src\/)?app\/.+\/page\.(tsx|ts|jsx|js|mdx?)$/i.test(value) ||
        /^(?:src\/)?app\/page\.(tsx|ts|jsx|js|mdx?)$/i.test(value) ||
        /^(?:src\/)?pages\/(?:index|.+)\.(tsx|ts|jsx|js|mdx?)$/i.test(value) ||
        /^public\/.+\/index\.html?$/i.test(value) ||
        /^public\/index\.html?$/i.test(value) ||
        /^public\/.+\.html?$/i.test(value)
    );
}

function chatRequestPageToRoute(path: string): string {
    const normalized = String(path || "").replace(/^src\//, "").trim();
    if (!normalized) return "/";

    if (/^app\/page\.[^.]+$/i.test(normalized) || /^pages\/index\.[^.]+$/i.test(normalized)) {
        return "/";
    }

    if (normalized.toLowerCase().startsWith("app/")) {
        const segments = normalized
            .slice(4)
            .replace(/\/page\.[^.]+$/i, "")
            .split("/")
            .filter(Boolean)
            .filter((segment) => !/^\(.+\)$/.test(segment) && !segment.startsWith("@"));
        return `/${segments.join("/")}`.replace(/\/+/g, "/") || "/";
    }

    if (normalized.toLowerCase().startsWith("pages/")) {
        const route = normalized.slice(6).replace(/\.(tsx|ts|jsx|js|mdx?)$/i, "");
        return `/${route.replace(/\/index$/i, "")}`.replace(/\/+/g, "/") || "/";
    }

    if (normalized.toLowerCase().startsWith("public/")) {
        const route = normalized
            .slice(7)
            .replace(/\/index\.html?$/i, "")
            .replace(/\.html?$/i, "");
        if (!route || route.toLowerCase() === "index") return "/";
        return `/${route}`.replace(/\/+/g, "/") || "/";
    }

    return "/";
}

function humanizeChatRequestPageLabel(path: string): string {
    const normalized = String(path || "").replace(/^src\//, "");
    const route = chatRequestPageToRoute(normalized);
    if (!route || route === "/") return "home";
    return route
        .replace(/^\//, "")
        .split("/")
        .filter(Boolean)
        .map((segment) => segment.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toLowerCase()))
        .join(" / ") || path;
}

function normalizeServerFilesMap(
    input: unknown,
): { [path: string]: { content: string; lastModified: number } } {
    const source = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const normalized: { [path: string]: { content: string; lastModified: number } } = {};

    for (const [path, raw] of Object.entries(source)) {
        const cleanPath = String(path || "").trim();
        if (!cleanPath) continue;

        if (typeof raw === "string") {
            normalized[cleanPath] = { content: raw, lastModified: Date.now() };
            continue;
        }

        if (!raw || typeof raw !== "object") {
            normalized[cleanPath] = { content: "", lastModified: Date.now() };
            continue;
        }

        const file = raw as Record<string, unknown>;
        const content = typeof file.content === "string" ? file.content : "";
        const lastModified = typeof file.lastModified === "number" && Number.isFinite(file.lastModified)
            ? file.lastModified
            : Date.now();

        normalized[cleanPath] = { content, lastModified };
    }

    return normalized;
}

type CompileErrorQuickFixContext = {
    appId: string;
    code: string;
    actionType: "quick_fix_compile";
    fixAction?: string;
    currentPath?: string | null;
    metadata?: {
        requestedAssets?: string[];
        missingAssets?: string[];
        availableAssets?: string[];
        previewCode?: string | null;
    } | null;
    previewDiagnostics?: unknown;
    compileError: {
        summary: string;
        detail: string;
        fingerprint: string;
    };
};

type RestorePointItem = {
    id: string;
    label: string;
    kept?: boolean;
    createdAt?: any;
    source?: string;
    paths?: string[];
    undoOf?: string | null;
};

type RestorePointDetail = {
    id: string;
    label: string;
    source?: string;
    kept?: boolean;
    paths?: string[];
    before?: Record<string, string | null>;
    after?: Record<string, string | null>;
};

type EditHistoryRestorePoint = {
    restorePointId: string;
    touchedPaths: string[];
    restorable: boolean;
    summary: string;
    appliedAt: number;
    query: string;
    currentPath: string | null;
};

type EditHistoryState = {
    undoStack: EditHistoryRestorePoint[];
    redoQueue: Array<{ query: string; currentPath: string | null }>;
};

type KeepUndoPromptState = {
    restorePoint: EditHistoryRestorePoint;
    skippedPaths: string[];
    expiresAt: number;
};

type MigrationApplyFailure = {
    errorText: string;
    errorCode: string | null;
    relationName: string | null;
    canRegenerate: boolean;
};

const STRUCTURAL_UI_HINTS = ["app/layout.tsx", "components/Footer.tsx", "footer.html", "header.html", "site-footer.js", "nav.js"];

function looksLikeStructuralUiRequest(message: string): boolean {
    return /(footer|header|navbar|nav\b|navigation|menu|layout|link)/i.test(String(message || ""));
}

function isStructuralSearchResult(chunks: Array<{ path?: string }>): boolean {
    return chunks.some((chunk) => {
        const path = String(chunk?.path || "").toLowerCase();
        return STRUCTURAL_UI_HINTS.some((hint) => path.includes(hint.toLowerCase())) || /layout|footer|header|nav|menu/.test(path);
    });
}

function isBusyEditPlanStatus(status: number | null | undefined, code: string | null | undefined): boolean {
    const normalizedCode = String(code || "").trim().toUpperCase();
    return status === 503 || normalizedCode === "EMBEDDING_MEMORY_PRESSURE" || normalizedCode === "EMBEDDING_QUEUE_FULL" || normalizedCode === "EMBEDDING_QUEUE_TIMEOUT";
}

function parseRetryDelaySeconds(result: { retryAfter?: string | null; data?: unknown }): number | null {
    return getEditPlanRetryAfterSeconds(result);
}

function waitMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildEditPlanPauseMessage(requestId: string | null | undefined, code: string | null | undefined): string {
    const details = [
        "We’re busy processing other requests right now.",
        "Please try again in a moment.",
        "No changes were made yet.",
        requestId ? `Request ID: ${requestId}` : null,
        code ? `Error code: ${code}` : null,
    ].filter(Boolean);
    return details.join("\n");
}

function buildEditPlanTerminalMessage(requestId: string | null | undefined, code: string | null | undefined, reason: string) {
    const lowerCode = String(code || "").trim().toUpperCase();
    const isMissingContext = lowerCode === "MISSING_APP_SCOPE" || lowerCode === "INVALID_APP_SCOPE" || lowerCode === "EMBEDDING_INDEX_STALE";
    const header = isMissingContext
        ? "We need a little more context before we can make this change."
        : "We hit an issue on our side before the update could finish.";
    const detailRows = [
        reason ? `Reason: ${reason}` : null,
        requestId ? `Request ID: ${requestId}` : null,
        code ? `Error code: ${code}` : null,
    ].filter(Boolean);

    return (
        <div className="space-y-4">
            <div className="space-y-1">
                <div className="text-[15px] font-medium leading-6 text-neutral-900">
                    {header}
                </div>
                <div className="text-sm leading-6 text-neutral-600">
                    No changes were made yet. Please try again in a moment.
                </div>
            </div>
            <details className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
                <summary className="cursor-pointer list-none text-sm font-medium text-neutral-800">
                    View details
                </summary>
                <div className="mt-2 space-y-1 text-sm text-neutral-600">
                    {detailRows.length ? detailRows.map((row) => <div key={row}>{row}</div>) : <div>We’re still investigating the issue.</div>}
                </div>
            </details>
        </div>
    );
}

function buildEditPlanTerminalSummary(requestId: string | null | undefined, code: string | null | undefined, reason: string): string {
    const lowerCode = String(code || "").trim().toUpperCase();
    const isMissingContext = lowerCode === "MISSING_APP_SCOPE" || lowerCode === "INVALID_APP_SCOPE" || lowerCode === "EMBEDDING_INDEX_STALE";
    const header = isMissingContext
        ? "We need a little more context before we can make this change."
        : "We hit an issue on our side before the update could finish.";
    return [
        header,
        "No changes were made yet. Please try again in a moment.",
        reason ? `Reason: ${reason}` : null,
        requestId ? `Request ID: ${requestId}` : null,
        code ? `Error code: ${code}` : null,
    ].filter(Boolean).join("\n");
}

function formatEditPlanSeconds(value: number | null | undefined): string | null {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
    if (value < 60) return `${Math.round(value)}s`;
    const minutes = Math.floor(value / 60);
    const seconds = Math.round(value % 60);
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function getEditPlanFailureFriendlyMessage(code: string | null | undefined, fallback: string | null | undefined): string {
    const normalizedCode = String(code || "").trim().toUpperCase();
    const applyContractFailureCodes = new Set([
        "EDIT_PLAN_APPLY_FAILURE_INCOMPLETE",
        "EDIT_PLAN_APPLY_FAILURE_MISSING_CODE",
        "EDIT_PLAN_APPLY_FAILURE_MISSING_REASON",
        "EDIT_PLAN_APPLY_FAILURE_MISSING_CODE_AND_REASON",
        "EDIT_PLAN_APPLY_FAILURE_MALFORMED_PAYLOAD",
        "EDIT_PLAN_APPLY_FAILURE_LEGACY_SHAPE_MISMATCH",
    ]);
    if (applyContractFailureCodes.has(normalizedCode)) {
        return "We could not verify the apply result from the worker. Please click refresh, if your changes do not appear, please retry the edit.";
    }
    if (normalizedCode === "EMBEDDING_EDIT_PLAN_QUEUE_FAILED") {
        return "Edit plan queue is unavailable right now. Please retry.";
    }
    if (normalizedCode === "EMBEDDING_MEMORY_PRESSURE") {
        return "Server is under load. Please retry in a moment.";
    }
    if (normalizedCode === "JOB_LOOKUP_FAILED") {
        return "Could not load edit plan status. Please retry.";
    }

    const safeFallback = String(fallback || "").trim();
    return safeFallback || "Edit plan failed. Please retry.";
}

function getEditPlanPollCadenceMs(elapsedMs: number): number {
    if (elapsedMs < 10_000) return 1_200;
    if (elapsedMs < 60_000) return 2_500;
    return 5_000;
}

function extractJobApplyRetryInfo(job: AppEmbeddingEditPlanJobStatus | null | undefined): {
    state: string | null;
    attempt: number | null;
    maxAttempts: number | null;
    nextRetryAfterSeconds: number | null;
    lastFailureMessage: string | null;
} {
    const rootRetry = job && typeof (job as any)?.applyRetry === "object" ? (job as any).applyRetry : null;
    const resultApply = job && typeof (job as any)?.result?.apply === "object"
        ? (job as any).result.apply
        : job && typeof (job as any)?.job?.result?.apply === "object"
            ? (job as any).job.result.apply
            : null;

    const state = String(rootRetry?.state || resultApply?.state || resultApply?.applyRetryState || "").trim().toLowerCase() || null;
    const attemptRaw = Number(rootRetry?.attempt ?? resultApply?.applyAttempts);
    const maxAttemptsRaw = Number(rootRetry?.maxAttempts ?? resultApply?.applyMaxAttempts);
    const nextRetryAfterRaw = Number(rootRetry?.nextRetryAfterSeconds ?? resultApply?.nextRetryAfterSeconds);
    const lastFailure = rootRetry?.lastFailure && typeof rootRetry.lastFailure === "object" ? rootRetry.lastFailure : null;
    const lastFailureMessage = String(
        lastFailure?.error ||
        lastFailure?.reason ||
        lastFailure?.code ||
        "",
    ).trim() || null;

    return {
        state,
        attempt: Number.isFinite(attemptRaw) && attemptRaw > 0 ? Math.floor(attemptRaw) : null,
        maxAttempts: Number.isFinite(maxAttemptsRaw) && maxAttemptsRaw > 0 ? Math.floor(maxAttemptsRaw) : null,
        nextRetryAfterSeconds: Number.isFinite(nextRetryAfterRaw) && nextRetryAfterRaw > 0 ? Math.ceil(nextRetryAfterRaw) : null,
        lastFailureMessage,
    };
}

function shouldSuggestRebuildFromFailure(code: string | null | undefined, body: string | null | undefined): boolean {
    const haystack = `${String(code || "")} ${String(body || "")}`.toLowerCase();
    return (
        haystack.includes("machine") ||
        haystack.includes("proxy") ||
        haystack.includes("webcontainer") ||
        haystack.includes("preview") ||
        haystack.includes("restart")
    );
}

function buildEditPlanDetailsChatMessage(job: AppEmbeddingEditPlanJobStatus): string {
    const proposalSummary = String(job.result?.proposal?.summary || "").trim();
    const resultSummary = String(job.result?.summary || "").trim();
    const summary = proposalSummary || resultSummary;
    return summary;
}

function getEditPlanJobReportSnapshot(job: AppEmbeddingEditPlanJobStatus | null | undefined) {
    const source = job?.report || job?.job?.report || null;
    const request = source && typeof source === "object" && source.request && typeof source.request === "object"
        ? source.request
        : null;
    const selectedFiles = Array.isArray((request as any)?.selectedFiles)
        ? ((request as any).selectedFiles as unknown[]).map((item) => String(item || "").trim()).filter(Boolean)
        : [];

    return {
        reportCode: String((job as any)?.reportCode || (source as any)?.reportCode || "").trim() || null,
        reportPrompt: String((job as any)?.reportPrompt || (source as any)?.reportPrompt || "").trim() || null,
        summaryText: String((job as any)?.summaryText || (source as any)?.summaryText || "").trim() || null,
        outcome: String((source as any)?.outcome || (source as any)?.reportOutcome || (job as any)?.outcome || "").trim() || null,
        traceSummary: (source as any)?.traceSummary ?? null,
        statusUrl: String(job?.statusUrl || (request as any)?.statusUrl || "").trim() || null,
        responseSchemaVersion: String((job as any)?.responseSchemaVersion || (request as any)?.responseSchemaVersion || "").trim() || null,
        request: {
            appId: String((request as any)?.appId || "").trim() || null,
            query: String((request as any)?.query || "").trim() || null,
            currentPath: String((request as any)?.currentPath || "").trim() || null,
            selectedFiles,
            framework: String((request as any)?.framework || "").trim() || null,
            frameworkLabel: String((request as any)?.frameworkLabel || "").trim() || null,
            frameworkConfidence: String((request as any)?.frameworkConfidence || "").trim() || null,
            frameworkReason: String((request as any)?.frameworkReason || "").trim() || null,
            requestId: String((request as any)?.requestId || job?.requestId || "").trim() || null,
            jobId: String((request as any)?.jobId || job?.jobId || "").trim() || null,
            statusUrl: String((request as any)?.statusUrl || job?.statusUrl || "").trim() || null,
            responseSchemaVersion: String((request as any)?.responseSchemaVersion || job?.responseSchemaVersion || "").trim() || null,
        },
        response: (source as any)?.response ?? null,
    };
}

function buildEditPlanRequestMetaFromSnapshot(
    base: EditPlanRequestMeta | null | undefined,
    job: AppEmbeddingEditPlanJobStatus | null | undefined,
): EditPlanRequestMeta | null {
    if (!base && !job) return null;

    const snapshot = getEditPlanJobReportSnapshot(job);
    const selectedFiles = base?.selectedFiles?.length ? base.selectedFiles : snapshot.request.selectedFiles || [];

    return {
        appId: String(base?.appId || snapshot.request.appId || "").trim(),
        query: String(base?.query || snapshot.request.query || "").trim(),
        currentPath: typeof base?.currentPath === "string" ? base.currentPath : snapshot.request.currentPath || null,
        requestedAt: typeof base?.requestedAt === "number" ? base.requestedAt : Date.now(),
        preflightRestorePointId: base?.preflightRestorePointId ?? null,
        selectedFiles,
        framework: base?.framework ?? snapshot.request.framework ?? null,
        frameworkLabel: base?.frameworkLabel ?? snapshot.request.frameworkLabel ?? null,
        frameworkConfidence: base?.frameworkConfidence ?? snapshot.request.frameworkConfidence ?? null,
        frameworkReason: base?.frameworkReason ?? snapshot.request.frameworkReason ?? null,
        search: base?.search ?? null,
        statusUrl: String(job?.statusUrl || snapshot.statusUrl || base?.statusUrl || "").trim() || null,
        responseSchemaVersion: String(job?.responseSchemaVersion || snapshot.responseSchemaVersion || base?.responseSchemaVersion || "").trim() || null,
        reportCode: String(job?.reportCode || snapshot.reportCode || base?.reportCode || "").trim() || null,
        summaryText: String(job?.summaryText || snapshot.summaryText || base?.summaryText || "").trim() || null,
        reportPrompt: String(job?.reportPrompt || snapshot.reportPrompt || base?.reportPrompt || "").trim() || null,
        traceSummary: snapshot.traceSummary ?? base?.traceSummary ?? null,
        reportRequest: snapshot.request ?? base?.reportRequest ?? null,
        reportResponse: snapshot.response ?? base?.reportResponse ?? null,
        reportOutcome: snapshot.outcome ?? base?.reportOutcome ?? null,
    };
}

function buildEditPlanFeedbackContext(params: {
    appId: string;
    job: AppEmbeddingEditPlanJobStatus | null | undefined;
    requestMeta?: EditPlanRequestMeta | null;
    fallbackSearch?: EditPlanRequestMeta["search"] | null;
    fallbackRequestedAt?: number | null;
}): SummarySearchFeedbackContext | null {
    const report = getEditPlanJobReportSnapshot(params.job);
    const requestMeta = params.requestMeta || null;
    const selectedFiles = requestMeta?.selectedFiles?.length
        ? requestMeta.selectedFiles
        : report.request.selectedFiles || [];
    const query = String(requestMeta?.query || report.request.query || "").trim();
    const currentPath = typeof requestMeta?.currentPath === "string"
        ? requestMeta.currentPath
        : report.request.currentPath || null;

    if (!query && !report.reportPrompt && !report.reportCode && !requestMeta) return null;

    return {
        appId: String(requestMeta?.appId || report.request.appId || params.appId || "").trim(),
        query,
        currentPath,
        requestedAt: typeof requestMeta?.requestedAt === "number"
            ? requestMeta.requestedAt
            : params.fallbackRequestedAt || Date.now(),
        selectedFiles,
        framework: requestMeta?.framework ?? report.request.framework ?? null,
        frameworkLabel: requestMeta?.frameworkLabel ?? report.request.frameworkLabel ?? null,
        frameworkConfidence: requestMeta?.frameworkConfidence ?? report.request.frameworkConfidence ?? null,
        frameworkReason: requestMeta?.frameworkReason ?? report.request.frameworkReason ?? null,
        search: requestMeta?.search || params.fallbackSearch || null,
        jobId: String(params.job?.jobId || report.request.jobId || "").trim() || null,
        requestId: String(params.job?.requestId || report.request.requestId || "").trim() || null,
        statusUrl: String(params.job?.statusUrl || report.statusUrl || "").trim() || null,
        responseSchemaVersion: String(params.job?.responseSchemaVersion || report.responseSchemaVersion || "").trim() || null,
        reportCode: String(params.job?.reportCode || report.reportCode || "").trim() || null,
        summaryText: String(params.job?.summaryText || report.summaryText || buildEditPlanDetailsChatMessage(params.job as AppEmbeddingEditPlanJobStatus) || "").trim() || null,
        reportPrompt: String(params.job?.reportPrompt || report.reportPrompt || "").trim() || null,
        traceSummary: report.traceSummary ?? null,
        reportRequest: report.request ?? null,
        reportResponse: report.response ?? null,
        reportOutcome: report.outcome ?? null,
    };
}

function buildNeedsMoreContextMessage(plan: AppEmbeddingEditPlanResponse, currentFile: string | null): string {
    const questions = [
        ...(Array.isArray(plan.questions) ? plan.questions : []),
        ...(Array.isArray(plan.clarifyingQuestions) ? plan.clarifyingQuestions : []),
    ]
        .map((question) => String(question || "").trim())
        .filter(Boolean)
        .slice(0, 3);

    const intro = currentFile
        ? `I need a bit more detail before I can safely make this change in ${currentFile}.`
        : "I need a bit more detail before I can safely make this change.";

    const guidance = questions.length > 0
        ? ["Please send any of these details:", ...questions.map((question) => `- ${question}`)]
        : ["Please tell me which file, section, or exact text you want changed."];

    return [intro, ...guidance].join("\n");
}

function buildNeedsMoreContextDebugDetails(plan: AppEmbeddingEditPlanResponse): string {
    return JSON.stringify(
        {
            requestId: plan.requestId || null,
            code: plan.code || null,
            reason: plan.reason || null,
            needsMoreContext: Boolean(plan.needsMoreContext),
            questions: Array.isArray(plan.questions) ? plan.questions : [],
            clarifyingQuestions: Array.isArray(plan.clarifyingQuestions) ? plan.clarifyingQuestions : [],
            summary: plan.summary || null,
            opsCount: Array.isArray(plan.ops) ? plan.ops.length : 0,
            searchCount: Array.isArray(plan.search) ? plan.search.length : 0,
            response: plan.response || null,
        },
        null,
        2,
    );
}

function buildEditPlanJobStorageKey(appId: string): string {
    return `kloner:edit-plan-job:${appId}`;
}

function buildEditPlanJobStorageSnapshot(job: AppEmbeddingEditPlanJobStatus): AppEmbeddingEditPlanJobStatus {
    const error = job.error && typeof job.error === "object"
        ? {
            code: typeof job.error.code === "string" ? job.error.code : undefined,
            message: typeof job.error.message === "string" ? job.error.message : undefined,
            retryAfterSeconds: typeof job.error.retryAfterSeconds === "number" ? job.error.retryAfterSeconds : undefined,
        }
        : job.error;

    return {
        status: job.status,
        stage: job.stage ?? null,
        progress: job.progress ?? null,
        queueAgeSeconds: job.queueAgeSeconds ?? null,
        queuedForSeconds: job.queuedForSeconds ?? null,
        runningForSeconds: job.runningForSeconds ?? null,
        leaseRemainingSeconds: job.leaseRemainingSeconds ?? null,
        workerId: job.workerId ?? null,
        attemptCount: job.attemptCount ?? null,
        requestId: job.requestId ?? null,
        jobId: job.jobId ?? null,
        statusUrl: job.statusUrl ?? null,
        responseSchemaVersion: job.responseSchemaVersion ?? null,
        reportCode: job.reportCode ?? null,
        reportPrompt: job.reportPrompt ?? null,
        summaryText: job.summaryText ?? null,
        report: job.report ?? null,
        queued: job.queued,
        error,
    };
}

function safeSetStorageItem(key: string, value: string): void {
    try {
        window.localStorage.setItem(key, value);
    } catch {
        // localStorage failed (quota exceeded or access error) – silently skip.
        // We intentionally do not fall back to sessionStorage here because the
        // session store can also be full, and the job will simply re-poll on
        // next mount instead of crashing the dashboard.
    }
}

function safeRemoveStorageItem(key: string): void {
    try {
        window.localStorage.removeItem(key);
    } catch {
        // ignore
    }

    try {
        window.sessionStorage.removeItem(key);
    } catch {
        // ignore
    }
}

function normalizeAssistantMessageText(value: string): string {
    return String(value || "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

function hasRenderableChatMessageContent(message: Message): boolean {
    return String(message.content || "").trim().length > 0;
}

function extractCompletedEditPlanResult(job: AppEmbeddingEditPlanJobStatus | null | undefined): Record<string, unknown> | null {
    if (!job || typeof job !== "object") return null;
    if (!isEditPlanJobTerminalStatus(job.status) || String(job.status || "").toLowerCase() !== "completed") return null;

    const result = job.result && typeof job.result === "object"
        ? (job.result as Record<string, unknown>)
        : job.job?.result && typeof job.job.result === "object"
            ? (job.job.result as Record<string, unknown>)
            : null;

    return result;
}

function buildMissingApplyContractFulfillmentPrompt(input: {
    jobId: string | null;
    requestId: string | null;
    statusUrl: string | null;
    summary: string | null;
    diagnosis: string | null;
    proposalFileCount: number;
    proposalPaths: string[];
}): string {
    const compactPaths = input.proposalPaths.slice(0, 12);
    const payload = {
        jobId: input.jobId,
        requestId: input.requestId,
        statusUrl: input.statusUrl,
        summary: input.summary,
        diagnosis: input.diagnosis || "empty",
        proposalFileCount: input.proposalFileCount,
        proposalPaths: compactPaths,
        requirement: {
            field: "result.apply",
            reason: "frontend apply-state + restore-point UX needs a canonical apply contract so completed writes are never surfaced as false failures",
            requiredShape: {
                outcome: "confirmed_success | restart_pending | restart_confirmed | uncertain | failed",
                ok: "boolean",
                saved: "boolean | null",
                savedToSource: "boolean | null",
                patchedFileCount: "number",
                machine: {
                    wrote: "number | null",
                    deleted: "number | null",
                    replayed: "boolean",
                },
                restorePoint: {
                    restorePointId: "string",
                    restorable: "boolean",
                    touchedPaths: ["string"],
                    skippedPaths: ["string"],
                },
                userMessage: "string",
                requestId: "string",
                code: "string",
                reason: "string",
                applyRetryState: "string",
                applyAttempts: "number",
                applyMaxAttempts: "number",
                retryable: "boolean",
                retryAfterSeconds: "number",
                recommendedAction: "string",
                idempotentProof: "string",
            },
        },
    };

    return [
        "Backend contract fulfillment request:",
        "For completed edit-plan jobs that write files, include a non-null result.apply object so frontend can reliably surface undo/restore behavior.",
        JSON.stringify(payload, null, 2),
    ].join("\n");
}

function isApplyUncertainResult(payload: unknown): boolean {
    const data = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
    if (!data) return false;

    const code = String(data.code || "").trim().toUpperCase();
    const outcome = String(data.outcome || "").trim().toLowerCase();
    return (
        code === "APPLY_STATE_UNCERTAIN" ||
        data.uncertain === true ||
        data.applyUncertain === true ||
        outcome === "apply_uncertain" ||
        outcome === "saved_source_machine_uncertain"
    );
}

function getApplyUncertainMessage(payload: unknown): string {
    const data = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const backendMessage = typeof data.userMessage === "string" ? data.userMessage.trim() : "";
    if (backendMessage) return backendMessage;

    const savedToSource = data.savedToSource === true;
    if (savedToSource) {
        return "Your changes were saved, but the preview may not have picked them up yet. Perform a rebuild to load the latest version.";
    }

    return "We had a hiccup while reconnecting to the preview. Your changes may have been saved, but the live preview may not be up to date yet. Perform a rebuild to pick up the latest changes.";
}

const PRODUCTION_AGENT_CHAT_BLOCKED = process.env.NEXT_PUBLIC_AGENT_CHAT_BLOCKED === "1";
const PRODUCTION_AGENT_CHAT_BLOCK_MESSAGE = "We’re working on some updates to reduce your token usage. Please check back soon.";
const FORCE_INTRO_REPLAY_IN_DEV = process.env.NODE_ENV !== "production";
const BUILDER_CHAT_INTRO_KEY = "kloner_builder_chat_intro_seen_v1";
const RETURNING_WELCOME_MESSAGE = "Hi, im your personal AI assistant, let me know what changes you want and i'll try my best to make that change for you";
const FIRST_VISIT_INTRO_LINES = [
    "Hi, im your personal ai assistant",
    "I'm here to help with anything you need",
    "I can change styles, help you connect a database, or make small copywriting tweaks. Just send me your request below and i'll try my best to make that change for you",
];
const CHAT_HISTORY_LOAD_TIMEOUT_MS = 12_000;

function stripMarkdownBold(text: string): string {
    // Chat renders content as plain text (not markdown), so remove bold markers.
    return (text || "")
        .replace(/\*\*(.+?)\*\*/g, "$1")
        .replace(/\*\*/g, "");
}

function sanitizeAssistantContent(text: unknown): string {
    const raw = typeof text === "string" ? text : "";
    const lower = raw.toLowerCase();

    if (
        lower.includes("googlegenerativeai error") ||
        lower.includes("candidate was blocked") ||
        lower.includes("recitation") ||
        lower.includes("finishreason")
    ) {
        return "That request couldn’t be completed as written. Try rephrasing it in your own words and avoid pasting large blocks of source text.";
    }

    return raw;
}

function isRetryableAiStatus(status: number | null | undefined): boolean {
    return status === 422 || status === 429 || status === 500 || status === 502 || status === 504;
}

function isUserRetryableAiStatus(status: number | null | undefined): boolean {
    return status === 0 || status === 409 || status === 422 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function renderTextWithLinks(text: string): React.ReactNode {
    const cleaned = stripMarkdownBold(text || "");

    // Linkify full URLs + the key in-app routes we intentionally surface.
    const linkRe = /(https?:\/\/[^\s)\]]+|\/(?:price|topup)(?:#topup)?)/g;
    const parts = cleaned.split(linkRe);

    return parts.map((part, idx) => {
        const isUrl = /^https?:\/\//i.test(part);
        const isPricePath = part === "/price" || part === "/topup";

        if (!isUrl && !isPricePath) {
            return <span key={idx}>{part}</span>;
        }

        const href = part;

        // Make in-app pricing links look like CTAs (not raw URLs).
        if (isPricePath) {
            const isTopup = part === "/topup";
            const label = isTopup ? "Add credits" : "View pricing";
            const classes = isTopup
                ? "inline-flex items-center justify-center gap-1.5 rounded-full bg-[#FF8D21] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#D96E11]"
                : "inline-flex items-center justify-center rounded-full border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-900 hover:bg-neutral-50";

            return (
                <span key={idx} className="block mt-2">
                    <a href={href} className={classes}>
                        {isTopup ? <CoinLottieBadge className="h-8 w-8 shrink-0" /> : null}
                        {label}
                    </a>
                </span>
            );
        }

        // External URLs remain normal link styling.
        return (
            <a
                key={idx}
                href={href}
                className="inline-flex items-center gap-1 underline text-blue-700 hover:text-blue-800"
                target="_blank"
                rel="noopener noreferrer"
            >
                <span>{href}</span>
                <ExternalLink className="h-3.5 w-3.5" />
            </a>
        );
    });
}

function buildCompileFixPrefill(ctx: CompileErrorQuickFixContext): string {
    const immutableContext = {
        appId: ctx.appId,
        code: ctx.code,
        actionType: ctx.actionType,
        fixAction: ctx.fixAction || null,
        currentPath: ctx.currentPath ?? null,
        metadata: ctx.metadata || null,
        compileError: {
            summary: ctx.compileError.summary,
            detail: ctx.compileError.detail,
            fingerprint: ctx.compileError.fingerprint,
        },
    };

    const recoveryHint =
        ctx.metadata?.missingAssets?.length
            ? [
                "The preview is blank and missing chunk assets were observed. Verify whether these failures actually block rendering.",
                "Trace the actual browser failures to source before correcting a required asset. Preserve unrelated scripts and hydration data, then rerun the same preview to verify recovery.",
            ].join(" ")
            : "";

    return [
        recoveryHint || "Please investigate this preview failure using the immutable context below. Establish a rendering blocker before editing source, apply a minimal patch, and rerun the same reproduction before claiming recovery.",
        "",
        "Context (immutable in free-fix mode):",
        JSON.stringify(immutableContext, null, 2),
    ].join("\n");
}

const NEXT_EDIT_SUGGESTION_SETS = [
    ["Polish the mobile layout", "Make the main call to action clearer", "Check for broken links"],
    ["Replace placeholder images with my own", "Make the navigation easier to use", "Improve spacing between sections"],
    ["Make the colors feel more consistent", "Improve the heading and body fonts", "Make buttons easier to spot"],
    ["Simplify the homepage", "Make the footer more useful", "Check that the layout works on small screens"],
    ["Update the page titles and descriptions", "Make the contact details easy to find", "Improve contrast and readability"],
    ["Bring the important content higher up", "Make the forms easier to complete", "Remove leftover placeholder text"],
    ["Give the homepage a clearer first impression", "Make the images fit their sections better", "Add a clear next step to each page"],
    ["Make the menu work better on mobile", "Tidy up inconsistent button styles", "Check for sections that feel crowded"],
];


export default function AppBuilderEditorAgentChat({ appId, files, currentFile, onFileEdit, onFilesReplace, onRestoreApplied, creditError, previewReady, previewIssue, previewIssueCounts, previewIssueDiagnostics, previewIssueFailure, previewIssueActionLabel, onPreviewIssueAction, onPreviewIssueFixRequest, onUserMessageSent, onIntroSequenceComplete, onRequestUpgradePaywall, topupModalTrigger, welcomeContext, agentMode = "v2" }: AppBuilderEditorAgentChatProps) {
    const [dismissedPreviewIssueKey, setDismissedPreviewIssueKey] = useState<string | null>(null);
    const [imageAttachments, setImageAttachments] = useState<AgentImageAttachment[]>([]);
    const [uploadingImage, setUploadingImage] = useState(false);
    const [attachmentError, setAttachmentError] = useState<string | null>(null);
    const [isDraggingImageOverChat, setIsDraggingImageOverChat] = useState(false);
    const chatDragDepthRef = useRef(0);
    const attachmentInputRef = useRef<HTMLInputElement>(null);
    const sendRequestRef = useRef<(options: any) => Promise<void>>(async () => {});
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [suggestionSetIndex, setSuggestionSetIndex] = useState(0);
    const suggestionsDismissed = useRef(false);
    const { user, userTier, isAdmin } = useAuth();
    const { showConfirm, showAlert } = useModal();
    const PRO_MONTHLY_PRICE_USD = BASIC_MONTHLY_PRICE_USD;
    const TOPUP_COMING_SOON = false;
    const allowDatabaseSetupUi = process.env.NODE_ENV !== "production";
    const [aiCreditsRemaining, setAiCreditsRemaining] = useState<number | null>(null);
    // Effective tier from the user doc (override-aware); null until the first
    // snapshot lands or when no recognizable tier is known.
    const [effectiveTier, setEffectiveTier] = useState<UserTier | null>(null);
    const [isTrialing, setIsTrialing] = useState(false);
    const [trialAiChangesRemaining, setTrialAiChangesRemaining] = useState<number | null>(null);
    const [showCreditsAccuracyNotice, setShowCreditsAccuracyNotice] = useState(true);
    const [topupBusy, setTopupBusy] = useState(false);
    const [topupModalOpen, setTopupModalOpen] = useState(false);
    const topupTriggerSeenRef = useRef(0);
    const [topupCredits, setTopupCredits] = useState<number>(500);
    const [topupConfig, setTopupConfig] = useState<
        | {
              currency: string;
              unitPriceCents: number;
              minCredits: number;
              maxCredits: number;
              stepCredits: number;
          }
        | null
    >(null);

    const topupOptions = (() => {
        const cfg = topupConfig;
        const min = cfg?.minCredits ?? 50;
        const max = cfg?.maxCredits ?? 5000;

        const parseEnv = (raw: string | undefined): number[] => {
            const s = (raw || "").trim();
            if (!s) return [];
            const parts = s.split(",").map((p) => p.trim()).filter(Boolean);
            const nums = parts
                .map((p) => Number.parseInt(p, 10))
                .filter((n) => Number.isFinite(n) && n > 0);
            return Array.from(new Set(nums)).sort((a, b) => a - b);
        };

        const override = parseEnv(process.env.NEXT_PUBLIC_AI_EDIT_TOPUP_OPTIONS);
        const base = override.length
            ? override
            : [50, 100, 200, 400, 800, 1200, 2000, 3000, 4000, 5000, 7500, 10000];

        const filtered = base.filter((n) => n >= min && n <= max);
        if (filtered.length) return filtered;

        const step = cfg?.stepCredits ?? 50;
        const values: number[] = [];
        for (let v = min; v <= max && values.length < 20; v += Math.max(1, step)) values.push(v);
        return values.length ? values : [min];
    })();

    const topupUnitCents = topupConfig?.unitPriceCents ?? 10;
    const topupCurrency = (topupConfig?.currency ?? "usd").toLowerCase();
    const selectedTopupAmount = (topupCredits * topupUnitCents) / 100;
    const showProUpgradeAlternative =
        topupCurrency === "usd" && ((effectiveTier ?? userTier) === "free" || (effectiveTier ?? userTier) == null);
    const proSavingsPct =
        selectedTopupAmount > PRO_MONTHLY_PRICE_USD
            ? Math.max(
                  0,
                  Math.round(
                      ((selectedTopupAmount - PRO_MONTHLY_PRICE_USD) / selectedTopupAmount) * 100,
                  ),
              )
            : 0;

    useEffect(() => {
        const trigger = typeof topupModalTrigger === "number" ? topupModalTrigger : 0;
        if (!trigger) return;
        if (trigger === topupTriggerSeenRef.current) return;
        topupTriggerSeenRef.current = trigger;
        setTopupModalOpen(true);
    }, [topupModalTrigger]);

    useEffect(() => {
        if (!topupModalOpen) return;
        if (TOPUP_COMING_SOON) return;
        if (topupConfig) return;

        let cancelled = false;
        void (async () => {
            try {
                const res = await fetch("/api/billing/credit-topup-config", { cache: "no-store" });
                if (!res.ok) return;
                const data = (await res.json().catch(() => null)) as any;
                if (!data || cancelled) return;

                const unitPriceCents =
                    typeof data.unitPriceCents === "number" && Number.isFinite(data.unitPriceCents)
                        ? Math.max(1, Math.floor(data.unitPriceCents))
                        : 10;
                const minCredits =
                    typeof data.minCredits === "number" && Number.isFinite(data.minCredits)
                        ? Math.max(1, Math.floor(data.minCredits))
                        : 50;
                const maxCredits =
                    typeof data.maxCredits === "number" && Number.isFinite(data.maxCredits)
                        ? Math.max(minCredits, Math.floor(data.maxCredits))
                        : 5000;
                const stepCredits =
                    typeof data.stepCredits === "number" && Number.isFinite(data.stepCredits)
                        ? Math.max(1, Math.floor(data.stepCredits))
                        : 50;
                const currency = typeof data.currency === "string" ? data.currency : "usd";

                setTopupConfig({ currency, unitPriceCents, minCredits, maxCredits, stepCredits });

                setTopupCredits((prev) => {
                    const options = topupOptions.length ? topupOptions : [minCredits];
                    const clamped = Math.min(Math.max(prev, minCredits), maxCredits);
                    let best = options[0]!;
                    let bestDist = Math.abs(best - clamped);
                    for (const n of options) {
                        const d = Math.abs(n - clamped);
                        if (d < bestDist) {
                            best = n;
                            bestDist = d;
                        }
                    }
                    return best;
                });
            } catch {
                // ignore
            }
        })();

        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [topupModalOpen]);

    useEffect(() => {
        if (!topupModalOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setTopupModalOpen(false);
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [topupModalOpen]);
    const [messages, setMessages] = useState<Message[]>([]);
    const [showIntroTyping, setShowIntroTyping] = useState(false);
    const [chatHistoryResolved, setChatHistoryResolved] = useState(false);
    const [chatHistoryLoadTimedOut, setChatHistoryLoadTimedOut] = useState(false);
    const [chatHasHistory, setChatHasHistory] = useState(false);
    const [input, setInput] = useState("");
    const agentLanguagePreferenceRef = useRef<AgentLanguage | null>(null);
    const languageProfileLoadedRef = useRef(false);
    const languagePreferencePromptedRef = useRef(false);
    const languagePreferencePendingRef = useRef<AgentLanguage | null>(null);
    // The browser's own language, used only when the user has no saved
    // preference: a French browser means French replies from the first
    // message, instead of English until the user types in French.
    const browserAgentLanguageRef = useRef<AgentLanguage | null>(null);
    // Effective reply language shown in the picker: saved preference, else
    // browser language, else English. State (not just the ref) so picking a
    // language re-renders the control.
    const [agentLanguage, setAgentLanguage] = useState<AgentLanguage>("en");
    const [agentLanguageSaving, setAgentLanguageSaving] = useState(false);
    useEffect(() => {
        if (!user?.uid) return;
        let cancelled = false;
        languageProfileLoadedRef.current = false;
        void fetch("/api/profile/agent-language", { credentials: "include", cache: "no-store" })
            .then(async (response) => response.ok ? response.json() : null)
            .then((profile) => {
                if (cancelled || !profile) return;
                const preference = normalizeAgentLanguage(profile.language);
                agentLanguagePreferenceRef.current = preference;
                languagePreferencePromptedRef.current = profile.prompted === true;
                if (preference) {
                    setAgentLanguage(preference);
                } else {
                    const browserLanguage = detectBrowserAgentLanguage();
                    browserAgentLanguageRef.current = browserLanguage;
                    if (browserLanguage) setAgentLanguage(browserLanguage);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) languageProfileLoadedRef.current = true;
            });
        return () => { cancelled = true; };
    }, [user?.uid]);
    const [requestPageOverrides, setRequestPageOverrides] = useState<string[]>([]);
    const [requestPageSearch, setRequestPageSearch] = useState("");
    const [chatMode, setChatMode] = useState<AppBuilderChatMode>("auto");
    const [freeCompileFixContext, setFreeCompileFixContext] = useState<CompileErrorQuickFixContext | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const trialAiChangeLimitReached = isTrialing && trialAiChangesRemaining === 0 && !isLoading;
    // Out-of-credits banner copy follows the effective tier. Paid tiers get
    // add-credits copy, never "free plan"; unknown tier stays neutral.
    const bannerTier = effectiveTier ?? (userTier === "free" || userTier === "pro" || userTier === "agency" || userTier === "enterprise" ? userTier : null);
    const creditsBanner = isTrialing
        ? {
            title: "You’ve hit the limit on your trial",
            body: "You’ve used all of your trial AI edit credits. Upgrade to keep building inside the editor.",
            actionLabel: "Upgrade now",
            action: () => onRequestUpgradePaywall?.(),
        }
        : bannerTier === "pro" || bannerTier === "agency" || bannerTier === "enterprise"
            ? {
                title: `You’ve hit the limit on your ${bannerTier === "agency" ? "Agency" : bannerTier === "enterprise" ? "Enterprise" : "Pro"} plan`,
                body: "You’ve used all of your AI edit credits for this month. Add credits to keep building, or wait for your monthly credits to reset.",
                actionLabel: "Add credits",
                action: () => setTopupModalOpen(true),
            }
            : bannerTier === "free"
                ? {
                    title: "You’ve hit the limit on your free plan",
                    body: "You’ve used all of your free AI edit credits. Upgrade to keep building inside the editor.",
                    actionLabel: "Upgrade now",
                    action: () => onRequestUpgradePaywall?.(),
                }
                : {
                    title: "You’ve hit your AI edit credit limit",
                    body: "You’ve used all of your AI edit credits. Add credits or upgrade to keep building inside the editor.",
                    actionLabel: "Upgrade now",
                    action: () => onRequestUpgradePaywall?.(),
                };
    const [isHydrated, setIsHydrated] = useState(false);
    const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
    const [currentCheckpoint, setCurrentCheckpoint] = useState<string | null>(null);
    const [databaseConnections, setDatabaseConnections] = useState<DatabaseConnection[]>([]);
    const [restorePoints, setRestorePoints] = useState<RestorePointItem[]>([]);
    const [isRestoreBusy, setIsRestoreBusy] = useState(false);
    const [lastRestorePointId, setLastRestorePointId] = useState<string | null>(null);
    const [selectedRestorePointId, setSelectedRestorePointId] = useState<string | null>(null);
    const [restorePointDetailsById, setRestorePointDetailsById] = useState<Record<string, RestorePointDetail | undefined>>({});
    const [activeRestorePointPreview, setActiveRestorePointPreview] = useState<{ restorePointId: string; path: string } | null>(null);
    const [showDatabaseSetup, setShowDatabaseSetup] = useState(false);
    const [showSupabaseSetup, setShowSupabaseSetup] = useState(false);
    const [showSupabaseAdvanced, setShowSupabaseAdvanced] = useState(false);
    const [isSupabaseConnected, setIsSupabaseConnected] = useState(false);
    const [supabaseProjectName, setSupabaseProjectName] = useState<string | null>(null);
    const [supabaseProjectRef, setSupabaseProjectRef] = useState<string | null>(null);
    const [supabaseDbReachable, setSupabaseDbReachable] = useState<boolean | null>(null);
    const [supabaseDbStatusText, setSupabaseDbStatusText] = useState<string | null>(null);
    const [supabaseDbReason, setSupabaseDbReason] = useState<string | null>(null);
    const [supabaseDbLastCheckedAt, setSupabaseDbLastCheckedAt] = useState<number | null>(null);
    const [pendingSupabaseFollowupPrompt, setPendingSupabaseFollowupPrompt] = useState<string | null>(null);
    const [existingSupabaseProjectRef, setExistingSupabaseProjectRef] = useState("");
    const [existingSupabaseAnonKey, setExistingSupabaseAnonKey] = useState("");
    const [existingSupabaseServiceRoleKey, setExistingSupabaseServiceRoleKey] = useState("");
    const [applyingMigrationIds, setApplyingMigrationIds] = useState<Record<string, boolean>>({});
    const [showMigrationSqlByMessageId, setShowMigrationSqlByMessageId] = useState<Record<string, boolean>>({});
    const compileFixRequestCooldownRef = useRef<{ fingerprint: string; until: number } | null>(null);
    const [migrationReviewMessageId, setMigrationReviewMessageId] = useState<string | null>(null);
    const [migrationAcknowledge, setMigrationAcknowledge] = useState(false);
    const [migrationConfirmText, setMigrationConfirmText] = useState("");
    const [migrationShowSqlInModal, setMigrationShowSqlInModal] = useState(false);
    const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
    const [pendingEditPlan, setPendingEditPlan] = useState<AppEmbeddingEditPlanProposal | null>(null);
    const [isApplyingEditPlan, setIsApplyingEditPlan] = useState(false);
    const [editPlanApplyError, setEditPlanApplyError] = useState<string | null>(null);
    const [editPlanApplyStatusMessage, setEditPlanApplyStatusMessage] = useState<string | null>(null);
    const [editPlanApplyLoaderMessage, setEditPlanApplyLoaderMessage] = useState<string | null>(null);
    const [activeEditPlanJob, setActiveEditPlanJob] = useState<AppEmbeddingEditPlanJobStatus | null>(null);
    const v3ActiveJobRef = useRef<AppEmbeddingEditPlanJobStatus | null>(null);
    const v3RunTokenRef = useRef<string | null>(null);
    const v3PollerJobKeyRef = useRef<string | null>(null);
    const [editPlanStatusMessageId, setEditPlanStatusMessageId] = useState<string | null>(null);
    const [editPlanFilesCardMessageId, setEditPlanFilesCardMessageId] = useState<string | null>(null);
    const [showRestorePointsPanel, setShowRestorePointsPanel] = useState(false);
    const [chatRestorePoints, setChatRestorePoints] = useState<ChatEmbeddingRestorePoint[]>([]);
    const [chatRestorePointsLoading, setChatRestorePointsLoading] = useState(false);
    const [chatRestorePointsError, setChatRestorePointsError] = useState<string | null>(null);
    const [chatRestorePointsRequestId, setChatRestorePointsRequestId] = useState<string | null>(null);
    const [chatRestorePointRevertingId, setChatRestorePointRevertingId] = useState<string | null>(null);
    const [summaryFeedbackStateByMessageId, setSummaryFeedbackStateByMessageId] = useState<Record<string, "up" | "down" | "sending" | "error">>({});
    const [editHistory, setEditHistory] = useState<EditHistoryState>({ undoStack: [], redoQueue: [] });
    const [keepUndoPrompt, setKeepUndoPrompt] = useState<KeepUndoPromptState | null>(null);
    const [keepUndoError, setKeepUndoError] = useState<string | null>(null);
    const [historyToast, setHistoryToast] = useState<string | null>(null);
    const lastAppliedEditPlanRef = useRef<AppEmbeddingEditPlanProposal | null>(null);
    const editPlanApplyIdempotencyKeyRef = useRef<string | null>(null);
    const applyPendingEditPlanInFlightRef = useRef(false);
    const keepUndoTimeoutRef = useRef<number | null>(null);
    const editPlanJobRequestMetaRef = useRef<Record<string, EditPlanRequestMeta>>({});

    const requestPageOptions = useMemo<ChatRequestPageOption[]>(() => {
        const seen = new Set<string>();
        return Object.keys(files || {})
            .filter((path) => isChatRequestPageFile(path))
            .map((path) => ({
                path,
                route: chatRequestPageToRoute(path),
                label: humanizeChatRequestPageLabel(path),
            }))
            .filter((page) => {
                if (!page.route) return false;
                if (seen.has(page.route)) return false;
                seen.add(page.route);
                return true;
            })
            .sort((left, right) => {
                if (left.route === "/") return -1;
                if (right.route === "/") return 1;
                return left.label.localeCompare(right.label) || left.route.localeCompare(right.route);
            });
    }, [files]);

    const autoRequestCurrentPath = useMemo(() => {
        if (currentFile && requestPageOptions.some((page) => page.path === currentFile)) {
            return currentFile;
        }

        return requestPageOptions.find((page) => page.route === "/")?.path ?? requestPageOptions[0]?.path ?? null;
    }, [currentFile, requestPageOptions]);

    const selectedRequestPaths = useMemo(() => {
        const manual = requestPageOverrides
            .map((path) => String(path || "").trim())
            .filter((path) => requestPageOptions.some((page) => page.path === path))
            .slice(0, 3);

        if (manual.length > 0) return manual;
        return autoRequestCurrentPath ? [autoRequestCurrentPath] : [];
    }, [autoRequestCurrentPath, requestPageOptions, requestPageOverrides]);

    const selectedRequestCurrentPath = selectedRequestPaths[0] || null;

    const selectedRequestPage = useMemo(
        () => requestPageOptions.find((page) => page.path === selectedRequestCurrentPath) || null,
        [requestPageOptions, selectedRequestCurrentPath],
    );

    const filteredRequestPageOptions = useMemo(() => {
        const query = requestPageSearch.trim().toLowerCase();
        if (!query) return requestPageOptions;
        return requestPageOptions.filter((page) => {
            const haystack = `${page.label} ${page.route} ${page.path}`.toLowerCase();
            return haystack.includes(query);
        });
    }, [requestPageOptions, requestPageSearch]);

    const selectedRequestPageLabel = useMemo(() => {
        if (!selectedRequestPaths.length) return "Auto";
        if (requestPageOverrides.length === 0) {
            return `Auto: ${selectedRequestPage?.label || "current page"}`;
        }
        if (selectedRequestPaths.length === 1) {
            return selectedRequestPage?.label || "Selected";
        }
        return `${selectedRequestPaths.length} files selected`;
    }, [requestPageOverrides.length, selectedRequestPage, selectedRequestPaths]);

    const requestFileContractPrompt = useMemo(() => {
        const selectedList = selectedRequestPaths.length ? selectedRequestPaths.join(", ") : "(none)";
        return [
            "File selection contract update:",
            "The request may include up to 3 explicitly selected files.",
            "Treat currentPath as the primary visible page and selectedFiles as additional explicitly requested context.",
            `selectedFiles: ${selectedList}`,
            "If multiple files are provided, read them together and do not assume a single-file contract.",
        ].join("\n");
    }, [selectedRequestPaths]);

    const chatModeLabel = useMemo(() => {
        if (chatMode === "ask") return "Ask";
        if (chatMode === "task") return "Task";
        return "Auto";
    }, [chatMode]);

    useEffect(() => {
        if (!requestPageOverrides.length) return;
        const next = requestPageOverrides.filter((path) => requestPageOptions.some((page) => page.path === path)).slice(0, 3);
        if (next.length === requestPageOverrides.length && next.every((path, index) => path === requestPageOverrides[index])) return;
        setRequestPageOverrides(next);
    }, [requestPageOptions, requestPageOverrides]);

    const [stagedBundles, setStagedBundles] = useState<StagedBundle[]>([]);

    const isSupabaseConnectedRef = useRef(false);
    const supabaseDbHealthInFlightRef = useRef(false);
    const lastSupabaseDbHealthAtRef = useRef(0);
    const scopeRecoveryNoticeAtRef = useRef(0);
    const migrationFailureSeenAtRef = useRef<Record<string, number>>({});
    const editPlanJobVersionRef = useRef(0);
    const editPlanJobStableSignatureRef = useRef<string>("");
    const editPlanJobStableReadsRef = useRef(0);
    const editPlanJobPollTimerRef = useRef<number | null>(null);
    const editPlanJobFetchFailureCountRef = useRef(0);
    const editPlanJobPollDelayOverrideMsRef = useRef<number | null>(null);
    const previewReadyRef = useRef(Boolean(previewReady));
    const editPlanAutoApplyJobIdRef = useRef<string | null>(null);
    const lastEditPlanPromptRef = useRef<string | null>(null);
    const editPlanStatusMessageJobKeyRef = useRef<string | null>(null);
    const editPlanStatusMessageIdRef = useRef<string | null>(null);
    const editPlanStatusMessageTextRef = useRef<string | null>(null);
    const editPlanApplyStatusBubbleTextRef = useRef<string | null>(null);
    const editPlanFailureSurfaceKeyRef = useRef<string | null>(null);
    const chatRestorePointsCardKeyRef = useRef<string | null>(null);
    const chatRestorePointsStableSignalRef = useRef<string | null>(null);
    /** Tracks the jobId for which we have already emitted a restart_pending bubble,
     *  so we don't spam the message on every poll tick while waiting for restartConfirmed. */
    const editPlanRestartPendingEmittedJobIdRef = useRef<string | null>(null);
    const editPlanDetailsMessageKeyRef = useRef<string | null>(null);
    const editPlanDetailsMessageIdRef = useRef<string | null>(null);
    const editPlanDetailsMessageTextRef = useRef<string | null>(null);
    const editPlanFilesCardMessageJobKeyRef = useRef<string | null>(null);
    const latestInquiryMetaRef = useRef<EditPlanRequestMeta | null>(null);
    const latestSummaryFeedbackContextRef = useRef<SummarySearchFeedbackContext | null>(null);
    const previewIssueText = String(previewIssue || '').trim();
    const hasPreviewIssue = Boolean(previewIssueText);
    const previewIssueKey = `${appId}:${previewIssueText}`;
    // Certainty gate: never render during Getting ready/Reconnecting or any
    // not-ready transition, and counts alone never render Critical. An
    // in-flight agent job is also a transition: the preview is expected to
    // change under it, so any issue raised mid-edit is unproven until the
    // job settles. If the issue is still present after the job ends, the
    // banner shows then.
    const agentJobActive = isLoading || Boolean(activeEditPlanJob && isActiveEditPlanJobStatus(activeEditPlanJob.status));
    const shouldShowPreviewIssue = hasPreviewIssue && previewReady !== false && !agentJobActive && dismissedPreviewIssueKey !== previewIssueKey;
    const previewIssueSummary = previewIssueText.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "Something went wrong building website.";
    const adminPreviewIssueEvidence = useMemo(
        () => isAdmin ? buildPreviewIssueEvidence(previewIssueDiagnostics, previewIssueCounts) : null,
        [isAdmin, previewIssueCounts, previewIssueDiagnostics],
    );
    const adminPreviewIssueFailure = isAdmin && previewIssueFailure ? {
        code: previewIssueFailure.errorClass,
        message: previewIssueFailure.compileError?.summary || previewIssueFailure.reason || "",
    } : null;
    const formatPreviewIssueEvent = (event: { kind?: string; message?: string; url?: string; status?: number; resourceType?: string }) => {
        const description = String(event.message || "").trim() || String(event.kind || "Preview issue").replaceAll("_", " ");
        const location = String(event.url || "").trim();
        const status = Number(event.status || 0);
        return [description, status ? `HTTP ${status}` : "", location].filter(Boolean).join(" · ").slice(0, 300);
    };
    const formatPreviewIssueReason = (reason: { code: string; message: string }) => {
        const code = String(reason.code || "Preview failure").replaceAll("_", " ");
        const message = String(reason.message || "").trim();
        return `${code}${message ? ` — ${message}` : ""}`.slice(0, 400);
    };
    const showPreviewLoadingNotice = !PRODUCTION_AGENT_CHAT_BLOCKED && previewReady === false && !freeCompileFixContext && !hasPreviewIssue;
    const chatDisabled = PRODUCTION_AGENT_CHAT_BLOCKED;
    // Contract gate is owned by the parent editor; chat only renders Fix with AI
    // when the gated callback is provided.
    const hasPreviewIssueFixRequest = isAdmin && typeof onPreviewIssueFixRequest === "function";

    useEffect(() => {
        setDismissedPreviewIssueKey(null);
    }, [appId, previewIssueText]);

    const dismissPreviewIssue = useCallback(() => {
        setDismissedPreviewIssueKey(previewIssueKey);
    }, [previewIssueKey]);

    const startPreviewIssueFix = useCallback(() => {
        // Hide the actionable card as soon as Fix with AI is selected so a
        // repeated click cannot enqueue another request for this same issue.
        dismissPreviewIssue();
        onPreviewIssueFixRequest?.();
    }, [dismissPreviewIssue, onPreviewIssueFixRequest]);

    useEffect(() => {
        const handlePreviewIssueFixStarted = (event: Event) => {
            const detail = (event as CustomEvent<{ appId?: string; message?: string }>).detail;
            if (detail?.appId !== appId || !detail.message?.trim()) return;
            setMessages((previous) => [
                ...previous,
                {
                    id: `preview_issue_fix_started_${Date.now()}`,
                    role: "user",
                    content: detail.message!.trim(),
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
            onUserMessageSent?.();
        };
        window.addEventListener("kloner:preview-issue-fix-started", handlePreviewIssueFixStarted as EventListener);
        return () => window.removeEventListener("kloner:preview-issue-fix-started", handlePreviewIssueFixStarted as EventListener);
    }, [appId, onUserMessageSent]);

    const didSyncSupabasePreviewEnvRef = useRef(false);

    useEffect(() => {
        previewReadyRef.current = Boolean(previewReady);
    }, [previewReady]);

    useEffect(() => {
        if (keepUndoTimeoutRef.current) {
            window.clearTimeout(keepUndoTimeoutRef.current);
            keepUndoTimeoutRef.current = null;
        }
        if (!keepUndoPrompt || isRestoreBusy) return;

        const msRemaining = Math.max(0, keepUndoPrompt.expiresAt - Date.now());
        keepUndoTimeoutRef.current = window.setTimeout(() => {
            pushRestorePointToUndoStack(keepUndoPrompt.restorePoint);
            setKeepUndoPrompt(null);
            setKeepUndoError(null);
        }, msRemaining);

        return () => {
            if (keepUndoTimeoutRef.current) {
                window.clearTimeout(keepUndoTimeoutRef.current);
                keepUndoTimeoutRef.current = null;
            }
        };
    }, [isRestoreBusy, keepUndoPrompt]);

    useEffect(() => {
        if (!historyToast) return;
        const timer = window.setTimeout(() => setHistoryToast(null), 3200);
        return () => window.clearTimeout(timer);
    }, [historyToast]);

    const buildEditPlanStatusBubbleText = useCallback((job: AppEmbeddingEditPlanJobStatus): string => {
        const status = String(job.status || "queued").toLowerCase();
        const isWorkspaceAutonomyV3 = String((job as any)?.agentMode || "") === "workspace_autonomy_v3";
        // Status copy must match intent (Dec 20 2026): an Ask-mode question
        // said "checking what needs to change". Ask gets checking/answering
        // wording, Task gets edit wording, Auto stays neutral until a stage
        // proves an edit is actually happening. Intent comes from the mode
        // the user selected, never a keyword list.
        const requestIntent = String((job as any)?.requestIntent || "").toLowerCase();
        const isAsk = requestIntent === "ask";
        const isAuto = requestIntent !== "ask" && requestIntent !== "task";
        const applyRetryInfo = extractJobApplyRetryInfo(job);
        const isRetryingApply =
            (status === "working" || status === "processing" || status === "applying")
            && applyRetryInfo.state === "retrying";

        if (isRetryingApply) {
            return "The preview hasn’t updated yet. I’m trying again and will let you know when it’s ready.";
        }

        const narrative = (() => {
            if (isWorkspaceAutonomyV3) {
                const stage = String((job as any)?.stage || "").toLowerCase();
                const requestKey = String(job.jobId || job.requestId || job.statusUrl || "update");
                const pickLine = (lines: string[]) => {
                    const seed = `${requestKey}:${stage || status}`;
                    const hash = Array.from(seed).reduce((value, character) => (Math.imul(value, 31) + character.charCodeAt(0)) >>> 0, 7);
                    return lines[hash % lines.length];
                };
                if (status === "queued") {
                    if (Number((job as any)?.queuedForSeconds || 0) >= 30) {
                        if (isAsk) return "I’m still checking your page. It’s taking a little longer than usual, and I’ll answer here as soon as I have it.";
                        return pickLine([
                            "I’m still here with your request. It’s taking a bit longer than usual to begin, and I’ll keep checking until I can show you what happened.",
                            isAuto ? "This is taking a little longer to get underway. I’m keeping an eye on it and will share the result here." : "Your update is taking a little longer to get underway. I’m keeping an eye on it and will share the result here.",
                            "I haven’t forgotten your request. It’s taking a little longer to get started, so I’m staying with it.",
                        ]);
                    }
                    if (isAsk) return pickLine([
                        "Thanks, I’m checking your page now.",
                        "Got it. I’m looking at the page so I can answer that for you.",
                        "On it. I’ll check and answer here.",
                    ]);
                    if (isAuto) return pickLine([
                        "Thanks, I’m getting started on that now.",
                        "Got your request. I’m looking through the page now.",
                        "On it. I’m getting things ready and will show you the result here.",
                    ]);
                    return pickLine([
                        "Thanks, I’m getting started on that now.",
                        "All right, I’m taking a look at your site and finding the best way to make this change.",
                        "Got your request. I’m looking through the page so the update fits with the rest of your site.",
                        "On it. I’m getting things ready and will show you the result here.",
                        "That sounds good. I’m finding the right place to make the change now.",
                    ]);
                }
                if (stage === "checking_progress") return isAsk
                    ? "I’m still checking your page. It’s taking a little longer to get a clear answer, so I’m checking again."
                    : isAuto
                        ? "I’m still working on that. It’s taking a little longer to get a clear result, so I’m checking again."
                        : "I’m still working on your update. It’s taking a little longer to get a clear result, so I’m checking again.";
                if (stage === "workspace_loaded") return isAsk
                    ? "I’ve got your site open. I’m checking the page to answer your question."
                    : isAuto
                        ? "I’ve got your site open. I’m looking through the page now."
                        : "I’ve got your site open. I’m looking for the best place to make that change.";
                if (stage === "agent_reasoning") return isAsk
                    ? "I’m checking the page to answer your question."
                    : "I’m figuring out how your request fits with the rest of the page.";
                if (stage === "agent_tools") return isAsk
                    ? "I’m checking the page to answer your question."
                    : isAuto
                        ? "I’m reviewing the relevant files to answer or make the change you asked for."
                        : "I’m reviewing the relevant files and checking what needs to change.";
                if (stage === "agent_retry") return isAsk
                    ? "I’m checking again so my answer matches what you asked."
                    : "I’m checking the update and adjusting my approach so it matches what you asked for.";
                if (stage === "recovered_mutation") return "I found another way to make that change, and I’m checking that it looks right.";
                if (stage === "restarting") return "Your changes are saved. I’m refreshing the preview so you can see them.";
                if (stage === "preview_recovery") return "The preview needs a moment to come back. I’m getting it ready and checking the page again.";
                if (stage === "health_checks") return "I’m making sure the updated site still opens and looks right.";
                if (stage === "repairing") return "I spotted something that needs attention. I’m fixing it before I call this done.";
                if (stage === "finalizing") return "The update is nearly ready. I’ve also saved a way to undo it if you prefer the previous version.";
                if (status === "completed") return isAsk ? "I’ve checked your page." : "Your update is finished, and I’ve checked that your site still opens.";
                if (status === "failed") {
                    return isAsk
                        ? "I couldn’t finish checking that. Please ask again."
                        : "I couldn’t finish this update. Please check your preview before trying again.";
                }
                if (status === "expired") return "I couldn’t get started this time. Please send your request again.";
                if (isAsk) return "I’m checking your page to answer your question.";
                if (isAuto) return "I’m working through your request and checking the page.";
                return pickLine([
                    "I’m working through your request and making sure the change feels right.",
                    "I’m putting the finishing touches on your update and checking the result.",
                    "I’m still with you. I’m making the change and will show you how it turned out.",
                ]);
            }

            switch (status) {
                case "queued":
                    return "I’ve received your request and am getting started.";
                case "picked_up":
                    return isAsk ? "I’m checking your page now." : isAuto ? "I’m starting on that now." : "I’m starting your update now.";
                case "working":
                    return isAsk ? "I’m checking your page to answer your question." : isAuto ? "I’m working through your request." : "I’m making your update now.";
                case "processing":
                    return isAsk ? "I’m checking your page to answer your question." : isAuto ? "I’m working through your request." : "I’m making your update now.";
                case "completed":
                    return isAsk ? "I’ve checked your page." : "Your update is finished.";
                case "failed":
                    return isAsk ? "I couldn’t finish checking that. Please ask again." : "I couldn’t finish this update. Please check your preview before trying again.";
                case "expired":
                    return "I couldn’t get started this time. Please send your request again.";
                default:
                    return isAsk ? "I’m checking your page." : isAuto ? "I’m working on that." : "I’m working on your update.";
            }
        })();

        return narrative;
    }, []);

    const dispatchAiAgentEvent = useCallback((kind: string, detail?: Record<string, any>) => {
        if (typeof window === "undefined") return;
        try {
            window.dispatchEvent(
                new CustomEvent("kloner:ai-agent-event", {
                    detail: {
                        kind,
                        ts: Date.now(),
                        ...(detail || {}),
                    },
                }),
            );
        } catch {
            // ignore
        }
    }, []);

    const surfaceEditPlanFailure = useCallback((args: {
        body?: string | null;
        code?: string | null;
        jobStatus?: string | null;
        httpStatus?: number | null;
        jobId?: string | null;
        requestId?: string | null;
        retryable: boolean;
        retryPrompt?: string | null;
        retryCurrentPath?: string | null;
        suggestRebuild?: boolean;
    }) => {
        const code = String(args.code || "").trim() || null;
        const jobStatus = String(args.jobStatus || "").trim().toLowerCase() || null;
        const httpStatus = typeof args.httpStatus === "number" && Number.isFinite(args.httpStatus)
            ? Math.max(0, Math.floor(args.httpStatus))
            : null;
        const jobId = String(args.jobId || "").trim() || null;
        const requestId = String(args.requestId || "").trim() || null;
        const body = getEditPlanFailureFriendlyMessage(code, args.body || null);
        const retryPrompt = String(args.retryPrompt || "").trim() || String(lastEditPlanPromptRef.current || "").trim() || null;
        const retryCurrentPath = typeof args.retryCurrentPath === "string" ? (args.retryCurrentPath.trim() || null) : null;

        const dedupeKey = [
            body,
            code || "",
            jobStatus || "",
            String(httpStatus || ""),
            jobId || "",
            requestId || "",
        ].join("|");
        if (editPlanFailureSurfaceKeyRef.current === dedupeKey) return;
        editPlanFailureSurfaceKeyRef.current = dedupeKey;

        setEditPlanApplyLoaderMessage(null);
        // setEditPlanApplyStatusMessage("Could not apply changes");
        setEditPlanApplyError([
            body,
            requestId ? `Request ID: ${requestId}` : null,
            jobId ? `Job ID: ${jobId}` : null,
        ].filter(Boolean).join("\n"));

        setMessages((prev) => [
            ...prev,
            {
                id: `edit_plan_failure_${Date.now()}`,
                role: "assistant",
                content: body,
                timestamp: new Date(),
                type: "text",
                editPlanFailure: true,
                editPlanFailureCode: code || undefined,
                editPlanFailureJobId: jobId || undefined,
                editPlanFailureRequestId: requestId || undefined,
                editPlanFailureHttpStatus: httpStatus ?? undefined,
                editPlanRetryPrompt: args.retryable ? (retryPrompt || "Retry apply") : undefined,
                editPlanRetryCurrentPath: retryCurrentPath,
                editPlanRebuildPrompt: args.suggestRebuild === true,
            },
        ]);

        dispatchAiAgentEvent("edit_plan_failure_shown", {
            code,
            jobStatus,
            httpStatus,
            jobId,
            requestId,
            retryable: args.retryable,
        });
    }, [dispatchAiAgentEvent]);

    const withCsrfHeaders = useCallback(async () => {
        let csrf: string | null = null;
        try {
            const res = await fetch("/api/auth/csrf", {
                method: "POST",
                headers: { "content-type": "application/json" },
                credentials: "include",
                cache: "no-store",
            });
            if (res.ok) {
                const data = await res.json().catch(() => null);
                csrf = data?.csrf || null;
            }
        } catch (error) {
            console.warn("Failed to fetch CSRF token:", error);
        }

        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        };
        if (csrf) headers["x-csrf"] = String(csrf);
        return headers;
    }, []);

    // Language picker in the editor: saves the choice as the preference
    // right away, so the next reply (and every later one) uses it.
    const changeAgentLanguage = useCallback(async (nextLanguage: AgentLanguage) => {
        if (agentLanguageSaving || nextLanguage === agentLanguagePreferenceRef.current) return;
        setAgentLanguageSaving(true);
        try {
            const response = await fetch("/api/profile/agent-language", {
                method: "PATCH",
                credentials: "include",
                headers: { ...(await withCsrfHeaders()), "content-type": "application/json" },
                body: JSON.stringify({ language: nextLanguage, prompted: true }),
            });
            if (!response.ok) throw new Error("Could not save the language preference.");
            agentLanguagePreferenceRef.current = nextLanguage;
            languagePreferencePromptedRef.current = true;
            languagePreferencePendingRef.current = null;
            setAgentLanguage(nextLanguage);
            setMessages((previous) => [...previous, {
                id: `language_pick_${Date.now()}`,
                role: "assistant",
                content: languagePreferenceConfirmation(nextLanguage),
                timestamp: new Date(),
                type: "text",
            }]);
        } catch {
            setAgentLanguage(agentLanguagePreferenceRef.current || browserAgentLanguageRef.current || "en");
            setMessages((previous) => [...previous, {
                id: `language_pick_error_${Date.now()}`,
                role: "assistant",
                content: "I couldn't save that language preference. Please try again.",
                timestamp: new Date(),
                type: "text",
            }]);
        } finally {
            setAgentLanguageSaving(false);
        }
    }, [agentLanguageSaving, withCsrfHeaders]);

    const formatChatRestorePointTime = useCallback((value: string | null | undefined): string => {
        if (!value) return "Unknown time";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "Unknown time";
        return date.toLocaleString();
    }, []);

    const fetchChatRestorePoints = useCallback(async (opts?: { silent?: boolean; limit?: number }): Promise<{ ok: boolean; points: ChatEmbeddingRestorePoint[]; endpointMissing?: boolean }> => {
        const silent = opts?.silent === true;
        const limit = Math.min(50, Math.max(1, Math.floor(Number(opts?.limit ?? 20) || 20)));

        if (!silent) setChatRestorePointsLoading(true);
        setChatRestorePointsError(null);
        setChatRestorePointsRequestId(null);

        try {
            const headers = await withCsrfHeaders();
            const endpoint = `/api/app-builder/${encodeURIComponent(appId)}/restore-points?limit=${limit}`;
            const res = await fetch(endpoint, {
                method: "GET",
                headers,
                credentials: "include",
                cache: "no-store",
            });
            const data = await res.json().catch(() => ({} as any));
            const requestId = typeof data?.requestId === "string" ? data.requestId : null;
            setChatRestorePointsRequestId(requestId);

            if (res.status === 401) {
                setChatRestorePointsError("Session expired. Please sign in again.");
                return { ok: false, points: [] };
            }

            if (!res.ok || data?.ok === false) {
                const endpointMissing = isRestorePointListEndpointMissing({
                    status: res.status,
                    code: data?.code,
                });

                if (endpointMissing) {
                    const auditPrompt = buildRestorePointEndpointAuditPrompt({
                        endpoint,
                        appId,
                        status: res.status,
                        requestId,
                        expectedResponseShape: {
                            ok: true,
                            restorePoints: [
                                {
                                    restorePointId: "string",
                                    requestId: "string",
                                    reason: "string",
                                    createdAt: "string|null",
                                    updatedAt: "string|null",
                                    fileCount: "number",
                                    touchedPaths: ["string"],
                                    skippedPaths: ["string"],
                                    restorable: "boolean",
                                },
                            ],
                        },
                    });
                    console.warn("[restore-point-endpoint-missing]", auditPrompt);
                    setChatRestorePointsError("Couldn’t load the latest restore point right now. Please retry.");
                    return { ok: false, points: [], endpointMissing: true };
                }

                setChatRestorePointsError(buildChatRestorePointsErrorMessage({
                    status: res.status,
                    code: data?.code,
                    error: data?.error,
                    requestId,
                }));
                return { ok: false, points: [] };
            }

            const points = normalizeChatRestorePoints(data);
            setChatRestorePoints(points);
            return { ok: true, points };
        } catch {
            setChatRestorePointsError("Couldn’t load the latest restore point right now. Please retry.");
            return { ok: false, points: [] };
        } finally {
            setChatRestorePointsLoading(false);
        }
    }, [appId, withCsrfHeaders]);

    const pushRestorePointsCardMessage = useCallback((reason: string) => {
        const normalizedReason = String(reason || "").trim() || "update";
        const cardKey = `${normalizedReason}:${Math.floor(Date.now() / 10_000)}`;
        if (chatRestorePointsCardKeyRef.current === cardKey) return;
        chatRestorePointsCardKeyRef.current = cardKey;

        setMessages((prev) => [
            ...prev,
            {
                id: `restore_points_card_${Date.now()}`,
                role: "assistant",
                    content: "Restore point saved, tap undo to revert if you don't like the change.",
                timestamp: new Date(),
                type: "text",
                restorePointsCard: true,
                restorePointsCardReason: normalizedReason,
            },
        ]);
    }, []);

    const showRestorePointsCard = useCallback(async (reason: string): Promise<{ cardVisible: boolean; hasLatestRestorePoint: boolean }> => {
        pushRestorePointsCardMessage(reason);
        const fetchResult = await fetchChatRestorePoints({ silent: false, limit: 20 });
        return {
            cardVisible: fetchResult.ok,
            hasLatestRestorePoint: fetchResult.ok && fetchResult.points.length > 0,
        };
    }, [fetchChatRestorePoints, pushRestorePointsCardMessage]);

    const revertChatRestorePoint = useCallback(async (restorePointId: string) => {
        const id = String(restorePointId || "").trim();
        if (!id) return;
        if (chatRestorePointRevertingId) return;

        setChatRestorePointRevertingId(id);
        setChatRestorePointsError(null);
        try {
            const headers = await withCsrfHeaders();
            const endpoint = `/api/app-builder/${encodeURIComponent(appId)}/restore-points/${encodeURIComponent(id)}/apply`;
            const res = await fetch(endpoint, {
                method: "POST",
                headers,
                credentials: "include",
                cache: "no-store",
                body: JSON.stringify({}),
            });
            const data = await res.json().catch(() => ({} as any));
            const requestId = typeof data?.requestId === "string" ? data.requestId : null;

            if (res.status === 401) {
                setMessages((prev) => [
                    ...prev,
                    {
                        id: `restore_points_auth_${Date.now()}`,
                        role: "assistant",
                        content: "Session expired. Please sign in again to continue reverting restore points.",
                        timestamp: new Date(),
                        type: "text",
                    },
                ]);
                return;
            }

            if (!res.ok || data?.ok === false) {
                const code = String(data?.code || "").trim().toUpperCase();
                if (isRestorePointListEndpointMissing({ status: res.status, code })) {
                    const auditPrompt = buildRestorePointEndpointAuditPrompt({
                        endpoint,
                        appId,
                        status: res.status,
                        requestId,
                        expectedResponseShape: {
                            ok: true,
                            applied: "number",
                            newRestorePointId: "string",
                        },
                    });
                    console.warn("[restore-point-apply-endpoint-missing]", auditPrompt);
                    setChatRestorePointsError("Couldn’t revert this restore point right now. Please retry.");
                    return;
                }

                if (res.status === 404 || code === "RESTORE_POINT_NOT_FOUND") {
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `restore_points_missing_${Date.now()}`,
                            role: "assistant",
                            content: "That restore point is no longer available. I refreshed the list.",
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);
                    void fetchChatRestorePoints({ silent: false, limit: 20 });
                    return;
                }

                if (res.status === 409 || code === "RESTORE_POINT_NOT_RESTORABLE") {
                    const message = buildChatRestorePointsErrorMessage({
                        status: res.status,
                        code,
                        error: data?.error,
                        requestId,
                    });
                    setChatRestorePointsError(message);
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `restore_points_not_restorable_${Date.now()}`,
                            role: "assistant",
                            content: message,
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);
                    return;
                }

                const withReq = buildChatRestorePointsErrorMessage({
                    status: res.status,
                    code,
                    error: data?.error,
                    requestId,
                });
                setChatRestorePointsError(withReq);
                if (res.status >= 500) {
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `restore_points_server_error_${Date.now()}`,
                            role: "assistant",
                            content: `Restore point revert failed on the server. Please retry.${requestId ? ` Request ID: ${requestId}` : ""}`,
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);
                }
                return;
            }

            const applied = Number.isFinite(Number(data?.applied)) ? Math.max(0, Math.floor(Number(data.applied))) : 0;
            const requiresRestart = data?.requiresRestart === true;
            const requiresRebuild = data?.requiresRebuild === true;

            // False-positive guard: applied must be > 0 for a meaningful revert.
            // The API returns applied=1 even for a single file, so trust it.
            const successMessage = buildChatRestorePointRevertSuccessMessage({
                applied,
                requiresRestart,
                requiresRebuild,
                requestId,
            });

            setMessages((prev) => [
                ...prev,
                {
                    id: `restore_points_reverted_${Date.now()}`,
                    role: "assistant",
                    content: successMessage,
                    timestamp: new Date(),
                    type: "text",
                },
            ]);

            // Restore points already re-apply the diff through the editor; avoid forcing
            // a fresh machine rebuild here so small undo actions stay fast.
            requestPreviewForceFresh({ appId, reason: "restore-point-revert" });

            await fetchChatRestorePoints({ silent: false, limit: 20 });
            pushRestorePointsCardMessage("after_revert");
        } catch {
            setChatRestorePointsError("Could not revert this restore point. Please retry.");
        } finally {
            setChatRestorePointRevertingId(null);
        }
    }, [appId, chatRestorePointRevertingId, fetchChatRestorePoints, pushRestorePointsCardMessage, withCsrfHeaders]);

    const submitSummaryFeedback = useCallback(async (message: Message, vote: "up" | "down") => {
        const messageId = String(message.id || "").trim();
        if (!messageId) return;
        const summaryContext = message.summaryFeedbackContext || latestSummaryFeedbackContextRef.current || null;
        if (vote === "up") {
            setSummaryFeedbackStateByMessageId((prev) => ({ ...prev, [messageId]: "up" }));
            return;
        }

        setSummaryFeedbackStateByMessageId((prev) => ({ ...prev, [messageId]: "sending" }));
        try {
            const headers = await withCsrfHeaders();
            const res = await fetch("/api/support/summary-feedback", {
                method: "POST",
                headers,
                credentials: "include",
                cache: "no-store",
                body: JSON.stringify({
                    messageId,
                    feedback: "down",
                    reportCode: summaryContext?.reportCode || null,
                    jobId: summaryContext?.jobId || null,
                    requestId: summaryContext?.requestId || null,
                    summaryText: summaryContext?.summaryText || null,
                    reportOutcome: summaryContext?.reportOutcome ?? null,
                }),
            });
            const data = await res.json().catch(() => ({} as any));
            if (!res.ok || data?.ok === false) {
                throw new Error(String(data?.error || "Failed to submit feedback."));
            }
            setSummaryFeedbackStateByMessageId((prev) => ({ ...prev, [messageId]: "down" }));
            setMessages((prev) => [
                ...prev,
                {
                    id: `summary_feedback_thanks_${Date.now()}`,
                    role: "assistant",
                    content: "Thanks, this was sent to support for review.",
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
        } catch {
            setSummaryFeedbackStateByMessageId((prev) => ({ ...prev, [messageId]: "error" }));
            setMessages((prev) => [
                ...prev,
                {
                    id: `summary_feedback_error_${Date.now()}`,
                    role: "assistant",
                    content: "Could not send feedback right now. Please try again.",
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
        }
    }, [appId, withCsrfHeaders]);

    useEffect(() => {
        if (!previewReady) return;
        const statusText = String(editPlanApplyStatusMessage || "").trim().toLowerCase();
        if (!statusText) return;

        const looksSettled =
            statusText.includes("preview was refreshed") ||
            statusText.includes("preview is refreshing") ||
            statusText.includes("website was updated") ||
            statusText.includes("restart") ||
            statusText.includes("rebuild");
        if (!looksSettled) return;

        const signal = `${statusText}:${Math.floor(Date.now() / 30_000)}`;
        if (chatRestorePointsStableSignalRef.current === signal) return;
        chatRestorePointsStableSignalRef.current = signal;
        showRestorePointsCard("after_restart_stable");
    }, [editPlanApplyStatusMessage, previewReady, showRestorePointsCard]);

    const startCreditTopup = useCallback(async (credits: number) => {
        if (topupBusy) return;
        if (typeof window === "undefined") return;

        const nextPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;

        const creditsInt = Number.isFinite(credits) ? Math.max(1, Math.floor(credits)) : 0;
        if (!creditsInt) return;

        setTopupBusy(true);
        try {
            const idToken = await user?.getIdToken?.().catch(() => null);
            if (!idToken) {
                const loginUrl = `/login?next=${encodeURIComponent(nextPath)}`;
                await showAlert("Your session expired. Please sign in again to continue checkout.", "Sign in required");
                const loginWindow = window.open(loginUrl, "_blank", "noopener,noreferrer");
                if (!loginWindow) {
                    window.location.href = loginUrl;
                }
                return;
            }

            await ensureSessionAndCsrf().catch(() => null);
            const headers = await withCsrfHeaders();
            headers.Authorization = `Bearer ${idToken}`;

            const response = await fetch("/api/billing/create-credit-topup-session", {
                method: "POST",
                headers,
                credentials: "include",
                body: JSON.stringify({ credits: creditsInt, next: nextPath }),
            });

            const data = (await response.json().catch(() => ({}))) as any;

            if (response.status === 401) {
                const loginUrl = `/login?next=${encodeURIComponent(nextPath)}`;
                await showAlert("Your session expired. Please sign in again to continue checkout.", "Sign in required");
                const loginWindow = window.open(loginUrl, "_blank", "noopener,noreferrer");
                if (!loginWindow) {
                    window.location.href = loginUrl;
                }
                return;
            }

            if (!response.ok || !data?.url) {
                throw new Error(typeof data?.error === "string" && data.error ? data.error : "Could not start the Stripe checkout session.");
            }

            window.location.href = data.url;
        } catch (error) {
            console.error("Failed to start top-up checkout", error);
            await showAlert("We couldn’t start checkout right now. Please try again.", "Top up");
        } finally {
            setTopupBusy(false);
        }
    }, [showAlert, topupBusy, user?.getIdToken, withCsrfHeaders]);

    useEffect(() => {
        if (typeof window === "undefined" || !appId) return;
        const storageKey = buildEditPlanJobStorageKey(appId);
        const raw = window.localStorage.getItem(storageKey) || window.sessionStorage.getItem(storageKey);
        if (!raw) return;
        try {
            const parsed = JSON.parse(raw);
            const normalizedJob = normalizeEmbeddingEditPlanJobStatus(parsed);
            // A V3 editor must never resume a persisted job through the legacy
            // polling/status path. Older snapshots did not always persist the
            // mode, so the editor mode is the safe source of truth here.
            const job = agentMode === "v3"
                ? { ...normalizedJob, agentMode: "workspace_autonomy_v3" }
                : normalizedJob;
            const activeJob = isActiveEditPlanJobStatus(job.status) && job.statusUrl ? job : null;
            if (activeJob) {
                setActiveEditPlanJob(activeJob);
            } else {
                safeRemoveStorageItem(storageKey);
            }
        } catch {
            safeRemoveStorageItem(storageKey);
        }
    }, [agentMode, appId]);

    useEffect(() => {
        if (typeof window === "undefined" || !appId) return;
        const storageKey = buildEditPlanJobStorageKey(appId);
        if (activeEditPlanJob && activeEditPlanJob.statusUrl) {
            if (isActiveEditPlanJobStatus(activeEditPlanJob.status)) {
                safeSetStorageItem(storageKey, JSON.stringify(buildEditPlanJobStorageSnapshot(activeEditPlanJob)));
            } else {
                safeRemoveStorageItem(storageKey);
            }
        } else {
            safeRemoveStorageItem(storageKey);
        }
    }, [activeEditPlanJob, appId]);

    useEffect(() => {
        return () => {
            if (editPlanJobPollTimerRef.current) {
                clearTimeout(editPlanJobPollTimerRef.current);
                editPlanJobPollTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        if (typeof window === "undefined") return;
        if (agentMode === "v3" || String((activeEditPlanJob as any)?.agentMode || "") === "workspace_autonomy_v3") return;
        if (!activeEditPlanJob?.statusUrl || !isActiveEditPlanJobStatus(activeEditPlanJob.status)) return;

        const jobStatusUrl = activeEditPlanJob.statusUrl;
        const jobKey = activeEditPlanJob.jobId || activeEditPlanJob.requestId || jobStatusUrl;
        const requestMeta = editPlanJobRequestMetaRef.current[jobKey]
            || editPlanJobRequestMetaRef.current[`status:${jobStatusUrl}`]
            || (activeEditPlanJob.requestId ? editPlanJobRequestMetaRef.current[`req:${activeEditPlanJob.requestId}`] : undefined)
            || (activeEditPlanJob.jobId ? editPlanJobRequestMetaRef.current[activeEditPlanJob.jobId] : undefined)
            || latestInquiryMetaRef.current
            || null;
        const pollElapsedMs = Math.max(0, Date.now() - Math.max(0, Number(requestMeta?.requestedAt) || Date.now()));
        if (pollElapsedMs >= 120_000) {
            const timeoutCode = "JOB_LOOKUP_TIMEOUT";
            const timeoutMessage = "Edit plan timed out while waiting for a terminal result. Please retry.";
            const timedOutJob = {
                ...activeEditPlanJob,
                status: "failed",
                stage: "failed",
                error: {
                    code: timeoutCode,
                    message: timeoutMessage,
                    retryAfterSeconds: null,
                },
            } as AppEmbeddingEditPlanJobStatus;
            setActiveEditPlanJob(timedOutJob);
            surfaceEditPlanFailure({
                body: timeoutMessage,
                code: timeoutCode,
                jobStatus: "failed",
                httpStatus: null,
                jobId: activeEditPlanJob.jobId || null,
                requestId: activeEditPlanJob.requestId || null,
                retryable: true,
                retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                retryCurrentPath: requestMeta?.currentPath || null,
            });
            editPlanJobVersionRef.current += 1;
            return;
        }

        const pollVersion = ++editPlanJobVersionRef.current;
        const signature = [
            activeEditPlanJob.status,
            activeEditPlanJob.stage || "",
            activeEditPlanJob.progress ?? "",
            activeEditPlanJob.queueAgeSeconds ?? "",
            activeEditPlanJob.queuedForSeconds ?? "",
            activeEditPlanJob.runningForSeconds ?? "",
            activeEditPlanJob.workerId || "",
            activeEditPlanJob.attemptCount ?? "",
        ].join("|");
        if (signature === editPlanJobStableSignatureRef.current) {
            editPlanJobStableReadsRef.current += 1;
        } else {
            editPlanJobStableSignatureRef.current = signature;
            editPlanJobStableReadsRef.current = 0;
        }

        const baseDelayMs = getEditPlanPollCadenceMs(pollElapsedMs);
        const delayOverrideMs = editPlanJobPollDelayOverrideMsRef.current;
        const delayMs = typeof delayOverrideMs === "number" && Number.isFinite(delayOverrideMs)
            ? Math.max(baseDelayMs, Math.max(250, Math.floor(delayOverrideMs)))
            : baseDelayMs;
        editPlanJobPollDelayOverrideMsRef.current = null;

        editPlanJobPollTimerRef.current = window.setTimeout(() => {
            void (async () => {
                const pollToken = await user?.getIdToken?.().catch(() => null);
                const result = await fetchEmbeddingEditPlanJobStatus(jobStatusUrl, pollToken ? { Authorization: `Bearer ${pollToken}` } : {});
                if (pollVersion !== editPlanJobVersionRef.current) return;

                if (!result.ok || !result.data) {
                    const statusCode = result.status;
                    const failureCount = editPlanJobFetchFailureCountRef.current + 1;
                    editPlanJobFetchFailureCountRef.current = failureCount;
                    const retryAfterSeconds = getEditPlanRetryAfterSeconds(result);
                    const retryAfterMs = typeof retryAfterSeconds === "number" ? Math.max(0, Math.ceil(retryAfterSeconds * 1000)) : null;
                    const code = String(result.code || "").trim().toUpperCase();

                    if (statusCode === 409) {
                        const contractFailureMessage = getEditPlanFailureFriendlyMessage(code, result.error || null);
                        const resolvedContractCode = code || "EDIT_PLAN_APPLY_FAILURE_MISSING_CODE_AND_REASON";
                        const contractFailedJob = {
                            ...activeEditPlanJob,
                            status: "failed",
                            stage: "failed",
                            error: {
                                code: resolvedContractCode,
                                message: contractFailureMessage,
                                retryAfterSeconds,
                            },
                        } as AppEmbeddingEditPlanJobStatus;
                        setActiveEditPlanJob(contractFailedJob);
                        surfaceEditPlanFailure({
                            body: contractFailureMessage,
                            code: resolvedContractCode,
                            jobStatus: "failed",
                            httpStatus: statusCode,
                            jobId: activeEditPlanJob.jobId || null,
                            requestId: activeEditPlanJob.requestId || null,
                            retryable: true,
                            retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                            retryCurrentPath: requestMeta?.currentPath || null,
                        });
                        editPlanJobVersionRef.current += 1;
                        return;
                    }

                    const isTransientStatus = statusCode === 0 || statusCode === 408 || statusCode === 425 || statusCode === 429 || statusCode === 500 || statusCode === 502 || statusCode === 503 || statusCode === 504;
                    const isBackpressure = code === "EMBEDDING_EDIT_PLAN_BACKPRESSURE" || code === "JOB_RATE_LIMITED" || statusCode === 429;
                    const shouldRetry = isTransientStatus || isBackpressure;

                    if (shouldRetry && failureCount <= 10) {
                        const exponentialBackoffMs = Math.min(12_000, 1_000 * (2 ** Math.min(failureCount - 1, 4)));
                        editPlanJobPollDelayOverrideMsRef.current = retryAfterMs !== null
                            ? Math.max(exponentialBackoffMs, retryAfterMs)
                            : exponentialBackoffMs;
                        setActiveEditPlanJob((current) => (current ? { ...current } : current));
                        return;
                    }

                    const terminalError =
                        statusCode === 403
                            ? { code: "JOB_FORBIDDEN", message: result.error || "You do not have access to this job.", retryAfterSeconds: null }
                            : statusCode === 404
                                ? { code: "JOB_NOT_FOUND", message: result.error || "We could not find this job.", retryAfterSeconds: null }
                                : failureCount >= 4
                                    ? {
                                        code: result.code || (statusCode === 429 ? "JOB_RATE_LIMITED" : statusCode === 503 ? "JOB_BACKLOG" : statusCode === 504 ? "JOB_TIMEOUT" : "JOB_STATUS_FAILED"),
                                        message: result.error || "We couldn’t refresh this edit-plan job.",
                                        retryAfterSeconds,
                                    }
                                    : null;
                    if (!terminalError) {
                        setActiveEditPlanJob((current) => (current ? { ...current } : current));
                        return;
                    }

                    setActiveEditPlanJob({
                        ...activeEditPlanJob,
                        status: "failed",
                        stage: "failed",
                        error: terminalError,
                    });
                    surfaceEditPlanFailure({
                        body: terminalError.message,
                        code: terminalError.code,
                        jobStatus: "failed",
                        httpStatus: statusCode,
                        jobId: activeEditPlanJob.jobId || null,
                        requestId: activeEditPlanJob.requestId || null,
                        retryable: true,
                        retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                        retryCurrentPath: requestMeta?.currentPath || null,
                    });
                    editPlanJobVersionRef.current += 1;
                    return;
                }

                editPlanJobFetchFailureCountRef.current = 0;
                const nextJob = normalizeEmbeddingEditPlanJobStatus(result.data);
                const retryAfterSeconds = getEditPlanRetryAfterSeconds(result);
                if (typeof retryAfterSeconds === "number") {
                    editPlanJobPollDelayOverrideMsRef.current = Math.max(0, Math.ceil(retryAfterSeconds * 1000));
                }
                const nextJobWithIds = {
                    ...nextJob,
                    enqueueRequestId: (activeEditPlanJob as any)?.enqueueRequestId || activeEditPlanJob.requestId || null,
                    jobRequestId: nextJob.requestId || null,
                } as AppEmbeddingEditPlanJobStatus;
                setActiveEditPlanJob(nextJobWithIds);

                if (isEditPlanJobTerminalStatus(nextJobWithIds.status)) {
                    if (nextJobWithIds.status === "completed") {
                        // Check if restart is still pending — keep polling until confirmed.
                        const rawApply = (nextJobWithIds.result as any)?.apply ?? (nextJobWithIds.job?.result as any)?.apply ?? null;
                        if (rawApply && typeof rawApply === "object") {
                            const restartStillPending = (rawApply as any).restartPending === true && (rawApply as any).restartConfirmed !== true;
                            if (restartStillPending) {
                                const awaitJobId = nextJobWithIds.jobId || nextJobWithIds.requestId || null;
                                if (awaitJobId && editPlanRestartPendingEmittedJobIdRef.current !== awaitJobId) {
                                    editPlanRestartPendingEmittedJobIdRef.current = awaitJobId;
                                    setEditPlanApplyStatusMessage(buildApplyStateMessage("restart_pending", rawApply));
                                }
                                // Synthetic active status keeps the polling effect alive.
                                setActiveEditPlanJob({ ...nextJobWithIds, status: "awaiting_restart", stage: "awaiting_restart" });
                                // Do NOT increment editPlanJobVersionRef — allow polling to continue.
                                return;
                            }
                        }

                        const completedProposal = extractCompletedEditPlanProposal(nextJobWithIds);
                        if (!completedProposal) {
                            setActiveEditPlanJob({
                                ...nextJobWithIds,
                                status: "failed",
                                stage: "failed",
                                error: {
                                    code: "JOB_RESULT_MISSING",
                                    message: "The job finished, but the edit plan payload was missing.",
                                    retryAfterSeconds: null,
                                },
                            });
                            surfaceEditPlanFailure({
                                body: "The job finished, but the proposal payload was missing.",
                                code: "JOB_RESULT_MISSING",
                                jobStatus: "failed",
                                httpStatus: result.status,
                                jobId: nextJobWithIds.jobId || activeEditPlanJob.jobId || null,
                                requestId: nextJobWithIds.requestId || activeEditPlanJob.requestId || null,
                                retryable: true,
                                retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                                retryCurrentPath: requestMeta?.currentPath || null,
                            });
                            editPlanJobVersionRef.current += 1;
                            return;
                        }

                        setPendingEditPlan(completedProposal);
                        setEditPlanApplyError(null);
                        setEditPlanApplyStatusMessage(
                            completedProposal.needsMoreContext || !Array.isArray(completedProposal.files) || completedProposal.files.length === 0
                                ? "I need more context before I can continue. Ensure the necessary page is selected below. \nIf it's a small change, you can also try editing it from the 'Custom' tab button located above this chat."
                                : completedProposal.autoApplyAllowed === false
                                    ? "Proposal ready for review."
                                    : "I’m uploading the changes now.",
                        );
                        editPlanJobVersionRef.current += 1;
                        return;
                    }

                    if (nextJobWithIds.status === "expired") {
                        setActiveEditPlanJob(nextJobWithIds);
                        surfaceEditPlanFailure({
                            body: nextJobWithIds.error && typeof nextJobWithIds.error === "object" && typeof nextJobWithIds.error.message === "string"
                                ? nextJobWithIds.error.message
                                : typeof nextJobWithIds.error === "string"
                                    ? nextJobWithIds.error
                                    : "The job expired before it could finish.",
                            code: nextJobWithIds.error && typeof nextJobWithIds.error === "object" && typeof nextJobWithIds.error.code === "string"
                                ? nextJobWithIds.error.code
                                : "JOB_EXPIRED",
                            jobStatus: "expired",
                            httpStatus: result.status,
                            jobId: nextJobWithIds.jobId || activeEditPlanJob.jobId || null,
                            requestId: nextJobWithIds.requestId || activeEditPlanJob.requestId || null,
                            retryable: true,
                            retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                            retryCurrentPath: requestMeta?.currentPath || null,
                        });
                        editPlanJobVersionRef.current += 1;
                        return;
                    }

                    if (isEditPlanJobExpiredByQueueAge(nextJobWithIds)) {
                        const queuedAgeSeconds = getEditPlanJobQueueAgeSeconds(nextJobWithIds);
                        const expiredJob = {
                            ...nextJobWithIds,
                            status: "expired",
                            stage: "expired",
                            error: {
                                code: "JOB_QUEUE_TIMEOUT",
                                message: queuedAgeSeconds !== null
                                    ? `This job waited in queue for ${Math.floor(queuedAgeSeconds / 60)} minutes and expired before it could be picked up.`
                                    : "This job waited in queue too long and expired before it could be picked up.",
                                retryAfterSeconds: null,
                            },
                        } as AppEmbeddingEditPlanJobStatus;
                        setActiveEditPlanJob(expiredJob);
                        surfaceEditPlanFailure({
                            body: expiredJob.error && typeof expiredJob.error === "object" && typeof expiredJob.error.message === "string"
                                ? expiredJob.error.message
                                : "This job expired before it could be picked up.",
                            code: "JOB_QUEUE_TIMEOUT",
                            jobStatus: "expired",
                            httpStatus: result.status,
                            jobId: nextJobWithIds.jobId || activeEditPlanJob.jobId || null,
                            requestId: nextJobWithIds.requestId || activeEditPlanJob.requestId || null,
                            retryable: true,
                            retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                            retryCurrentPath: requestMeta?.currentPath || null,
                        });
                        editPlanJobVersionRef.current += 1;
                        return;
                    }

                    if (nextJobWithIds.status === "failed") {
                        setActiveEditPlanJob(nextJobWithIds);
                        const failedCode = nextJobWithIds.error && typeof nextJobWithIds.error === "object" && typeof nextJobWithIds.error.code === "string"
                            ? nextJobWithIds.error.code.toUpperCase()
                            : null;
                        const retryInfo = extractJobApplyRetryInfo(nextJobWithIds);
                        const attemptSuffix = retryInfo.attempt !== null && retryInfo.maxAttempts !== null
                            ? ` Failed after ${retryInfo.attempt}/${retryInfo.maxAttempts} apply attempts.`
                            : "";
                        const failedMessage = nextJobWithIds.error && typeof nextJobWithIds.error === "object" && typeof nextJobWithIds.error.message === "string"
                            ? nextJobWithIds.error.message
                            : typeof nextJobWithIds.error === "string"
                                ? nextJobWithIds.error
                                : getEditPlanFailureFriendlyMessage(failedCode, "Edit plan failed. Please retry.");
                        const finalFailureMessage = `${failedMessage}${attemptSuffix}`.trim();
                        surfaceEditPlanFailure({
                            body: finalFailureMessage,
                            code: failedCode,
                            jobStatus: "failed",
                            httpStatus: result.status,
                            jobId: nextJobWithIds.jobId || activeEditPlanJob.jobId || null,
                            requestId: nextJobWithIds.requestId || activeEditPlanJob.requestId || null,
                            retryable: true,
                            retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                            retryCurrentPath: requestMeta?.currentPath || null,
                            suggestRebuild: shouldSuggestRebuildFromFailure(failedCode, finalFailureMessage),
                        });
                        editPlanJobVersionRef.current += 1;
                        return;
                    }
                }
            })().catch((err) => {
                if (pollVersion !== editPlanJobVersionRef.current) return;
                surfaceEditPlanFailure({
                    body: String(err?.message || "Failed to refresh edit-plan job status."),
                    code: "JOB_LOOKUP_FAILED",
                    jobStatus: activeEditPlanJob.status,
                    httpStatus: null,
                    jobId: activeEditPlanJob.jobId || null,
                    requestId: activeEditPlanJob.requestId || null,
                    retryable: true,
                    retryPrompt: requestMeta?.query || lastEditPlanPromptRef.current || null,
                    retryCurrentPath: requestMeta?.currentPath || null,
                });
            });
        }, delayMs);

        return () => {
            if (editPlanJobPollTimerRef.current) {
                clearTimeout(editPlanJobPollTimerRef.current);
                editPlanJobPollTimerRef.current = null;
            }
        };
    }, [activeEditPlanJob, agentMode, surfaceEditPlanFailure]);

    useEffect(() => {
        if (allowDatabaseSetupUi) return;
        // Hard-disable any DB setup UI in production.
        setShowDatabaseSetup(false);
        setShowSupabaseSetup(false);
    }, [allowDatabaseSetupUi]);

    useEffect(() => {
        const onOpen = (ev: Event) => {
            if (!allowDatabaseSetupUi) return;
            const detail = (ev as CustomEvent<any>)?.detail || {};
            const provider = String(detail?.provider || "supabase").toLowerCase();
            if (provider !== "supabase") return;

            // If Supabase is already connected, do NOT show the connect modal or database setup modal.
            if (isSupabaseConnected) {
                setShowDatabaseSetup(false);
                setShowSupabaseAdvanced(false);
                setShowSupabaseSetup(false);
                return;
            }
            setShowDatabaseSetup(false);
            setShowSupabaseAdvanced(false);
            setShowSupabaseSetup(true);
        };

        window.addEventListener("kloner:open-db-connect", onOpen as EventListener);
        return () => window.removeEventListener("kloner:open-db-connect", onOpen as EventListener);
    }, [allowDatabaseSetupUi, isSupabaseConnected]);

    const refreshSupabaseStatusFromApi = useCallback(async (): Promise<boolean> => {
        try {
            const url = appId
                ? `/api/supabase/project-status?appId=${encodeURIComponent(appId)}`
                : "/api/supabase/project-status";
            const res = await fetch(url, {
                method: "GET",
                cache: "no-store",
                credentials: "include",
            });

            if (!res.ok) return false;

            const data: any = await res.json().catch(() => null);
            const connected = !!(data && data.completed && data.ok);

            setIsSupabaseConnected(connected);
            if (connected) {
                const name = typeof data?.project?.name === "string" && data.project.name.trim() ? data.project.name.trim() : null;
                const ref =
                    (typeof data?.project?.ref === "string" && data.project.ref.trim() ? data.project.ref.trim() : null) ||
                    (typeof data?.project?.id === "string" && data.project.id.trim() ? data.project.id.trim() : null);
                setSupabaseProjectName(name);
                setSupabaseProjectRef(ref);
            } else {
                setSupabaseProjectName(null);
                setSupabaseProjectRef(null);
                setSupabaseDbReachable(null);
                setSupabaseDbReason(null);
                setSupabaseDbStatusText(null);
                setSupabaseDbLastCheckedAt(null);
            }

            return connected;
        } catch {
            // Network/offline: do not spam logs; just treat as disconnected.
            setIsSupabaseConnected(false);
            setSupabaseProjectName(null);
            setSupabaseProjectRef(null);
            setSupabaseDbReachable(null);
            setSupabaseDbReason(null);
            setSupabaseDbStatusText(null);
            setSupabaseDbLastCheckedAt(null);
            return false;
        }
    }, []);

    useEffect(() => {
        if (!user?.uid) {
            setIsSupabaseConnected(false);
            setSupabaseProjectName(null);
            setSupabaseProjectRef(null);
            setSupabaseDbReachable(null);
            setSupabaseDbReason(null);
            setSupabaseDbStatusText(null);
            setSupabaseDbLastCheckedAt(null);
            return;
        }

        // If DB setup UI is disabled, don't even check status.
        if (!allowDatabaseSetupUi) {
            setIsSupabaseConnected(false);
            setSupabaseProjectName(null);
            setSupabaseProjectRef(null);
            setSupabaseDbReachable(null);
            setSupabaseDbReason(null);
            setSupabaseDbStatusText(null);
            setSupabaseDbLastCheckedAt(null);
            return;
        }

        let cancelled = false;
        void refreshSupabaseStatusFromApi();

        // Lightweight polling so we update after OAuth completes.
        const t = window.setInterval(() => {
            if (cancelled) return;
            void refreshSupabaseStatusFromApi();
        }, 20_000);

        return () => {
            cancelled = true;
            window.clearInterval(t);
        };
    }, [user?.uid, allowDatabaseSetupUi, refreshSupabaseStatusFromApi]);

    useEffect(() => {
        isSupabaseConnectedRef.current = isSupabaseConnected;
    }, [isSupabaseConnected]);

    useEffect(() => {
        // Self-heal: if the user becomes connected while the modal is open, close it.
        if (!isSupabaseConnected) return;
        setShowDatabaseSetup(false);
        setShowSupabaseSetup(false);
        setShowSupabaseAdvanced(false);
    }, [isSupabaseConnected]);

    useEffect(() => {
        setIsHydrated(true);
    }, []);

    useEffect(() => {
        if (!user?.uid) return;

        const userRef = doc(db, "kloner_users", user.uid);
        let unsub: null | (() => void) = null;

        try {
            unsub = onSnapshot(
                userRef,
                (snap) => {
                    const data = snap.exists() ? (snap.data() as any) : null;
                    const bucket = data?.["credits.aiEdits"] || data?.credits?.aiEdits || null;
                    const trialing = data?.stripeStatus === "trialing" && data?.tierOverrideReason !== "trial_cancelled";
                    const usedChanges = typeof data?.trialAiChangesUsed === "number" && Number.isFinite(data.trialAiChangesUsed)
                        ? Math.max(0, Math.floor(data.trialAiChangesUsed))
                        : 0;
                    // The stored bucket may have been minted under another tier
                    // (e.g. free 2-credit pool, then a Pro override). Derive the
                    // balance from the effective tier instead of trusting it raw.
                    const tier = resolveEffectiveTier(data, userTier);
                    setEffectiveTier(tier);
                    setIsTrialing(trialing);
                    setTrialAiChangesRemaining(trialing ? Math.max(0, TRIAL_AI_EDIT_CHANGE_LIMIT - usedChanges) : null);
                    setAiCreditsRemaining(deriveAiEditCreditsRemaining(bucket, tier, trialing));
                },
                (err) => {
                    console.error("Firestore listener error (ai edits credits)", err);
                    // If Firestore read fails (rules/offline), don't block usage.
                    setAiCreditsRemaining(null);
                },
            );
        } catch (err) {
            console.error("Failed to subscribe to ai edits credits (Firestore)", err);
            setAiCreditsRemaining(null);
        }

        return () => {
            if (!unsub) return;
            try {
                unsub();
            } catch (err) {
                console.warn("Firestore unsubscribe error (ai edits credits)", err);
            }
        };
    }, [user?.uid, userTier]);
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);

    const scrollToBottom = useCallback(() => {
        if (!messagesEndRef.current) return;

        messagesEndRef.current.scrollIntoView({
            behavior: "auto",
            block: "end",
            inline: "nearest",
        });

        const container = messagesEndRef.current.parentElement;
        if (container) {
            container.scrollTop = container.scrollHeight;
        }
    }, []);

    const latestAssistantMessageId = useMemo(() => {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
            if (messages[index]?.role === "assistant") {
                return messages[index].id;
            }
        }
        return null;
    }, [messages]);

    const loadedFromRemoteRef = useRef(false);
    const introCompletionNotifiedRef = useRef<string | null>(null);
    const onIntroCompleteRef = useRef<AppBuilderEditorAgentChatProps["onIntroSequenceComplete"]>(onIntroSequenceComplete);
    const initialLoadCompletedRef = useRef(false);
    const lastSavedPayloadRef = useRef<string | null>(null);
    const debugChatIo = useCallback(() => {
        if (typeof window === "undefined") return false;
        try {
            return localStorage.getItem("kloner_debug_chat_io") === "1";
        } catch {
            return false;
        }
    }, []);

    const checkSupabaseDbHealth = useCallback(async (opts?: { silent?: boolean }) => {
        if (!user?.uid) {
            setSupabaseDbReachable(null);
            setSupabaseDbReason(null);
            setSupabaseDbStatusText(null);
            setSupabaseDbLastCheckedAt(null);
            return { connected: false, reachable: false, reason: "no_user" as const };
        }

        if (!isSupabaseConnectedRef.current) {
            setSupabaseDbReachable(null);
            setSupabaseDbReason(null);
            setSupabaseDbStatusText(null);
            setSupabaseDbLastCheckedAt(null);
            return { connected: false, reachable: false, reason: "not_connected" as const };
        }

        if (supabaseDbHealthInFlightRef.current) {
            return { connected: true, reachable: supabaseDbReachable === true, reason: "in_flight" as const };
        }

        const now = Date.now();
        if (now - lastSupabaseDbHealthAtRef.current < 10_000) {
            return { connected: true, reachable: supabaseDbReachable === true, reason: "throttled" as const };
        }

        lastSupabaseDbHealthAtRef.current = now;
        supabaseDbHealthInFlightRef.current = true;

        try {
            const headers = await withCsrfHeaders();
            const res = await fetch("/api/supabase/db-health", {
                method: "POST",
                headers,
                body: JSON.stringify({ cleanupIfDeleted: true, appId: appId || undefined }),
                cache: "no-store",
            });

            const data: any = await res.json().catch(() => null);
            setSupabaseDbLastCheckedAt(Date.now());

            if (!res.ok || !data?.ok) {
                setSupabaseDbReachable(null);
                setSupabaseDbReason(null);
                setSupabaseDbStatusText("Could not verify database reachability");
                return { connected: true, reachable: false, reason: "request_failed" as const };
            }

            if (data.connected === false) {
                setSupabaseDbReachable(false);
                setSupabaseDbReason(data?.reason || null);
                setSupabaseDbStatusText(
                    data?.reason === "project_deleted"
                        ? "Supabase project was deleted"
                        : data?.reason === "unauthorized"
                          ? "Supabase access unauthorized"
                          : "Supabase not connected",
                );
                setIsSupabaseConnected(false);
                setSupabaseProjectName(null);
                setSupabaseProjectRef(null);

                if (!opts?.silent) {
                    await showAlert(
                        data?.reason === "project_deleted"
                            ? "Your Supabase project no longer exists (it looks like it was deleted). Kloner removed the stale connection."
                            : "Supabase is not reachable right now. Please reconnect.",
                        "Database",
                    );
                }

                return { connected: false, reachable: false, reason: data?.reason || "disconnected" };
            }

            const reachable = Boolean(data.reachable);
            setSupabaseDbReachable(reachable);
            const reason = typeof data?.reason === "string" ? data.reason : "";
            setSupabaseDbReason(reachable ? null : reason || null);
            setSupabaseDbStatusText(
                reachable
                    ? "Database reachable"
                    : reason === "project_paused"
                      ? "Project is paused — resume it in the Supabase dashboard"
                      : reason === "timeout_or_network"
                        ? "Connection timed out — project may still be resuming after a pause"
                        : (typeof data?.error === "string" && data.error.trim())
                          ? data.error.trim()
                          : "Database not reachable (project may be paused or networking is blocked)",
            );
            return { connected: true, reachable, reason: reason || (reachable ? "ok" : "unreachable"), error: (typeof data?.error === "string" && data.error.trim()) ? data.error.trim() : undefined };
        } catch (e: any) {
            setSupabaseDbLastCheckedAt(Date.now());
            setSupabaseDbReachable(null);
            setSupabaseDbReason(null);
            setSupabaseDbStatusText("Could not verify database reachability");
            return { connected: true, reachable: false, reason: "client_error" as const, error: typeof e?.message === "string" ? e.message : undefined };
        } finally {
            supabaseDbHealthInFlightRef.current = false;
        }
    }, [showAlert, supabaseDbReachable, user?.uid, withCsrfHeaders]);

    useEffect(() => {
        if (!isSupabaseConnected) return;
        void checkSupabaseDbHealth({ silent: true });
        const id = window.setInterval(() => {
            void checkSupabaseDbHealth({ silent: true });
        }, 60_000);
        return () => window.clearInterval(id);
    }, [checkSupabaseDbHealth, isSupabaseConnected]);

    useEffect(() => {
        if (!migrationReviewMessageId) return;
        void checkSupabaseDbHealth({ silent: true });
    }, [checkSupabaseDbHealth, migrationReviewMessageId]);

    useEffect(() => {
        // Only sync envs after preview is ready
        if (!appId) return;
        if (!isSupabaseConnected) return;
        if (didSyncSupabasePreviewEnvRef.current) return;
        didSyncSupabasePreviewEnvRef.current = true;

    }, [appId, isSupabaseConnected, previewReady, withCsrfHeaders]);

    const bootstrapAppScope = useCallback(async (): Promise<boolean> => {
        // The app-scope cookie can be missing on fresh sessions (or expire ~30 min),
        // so we (re-)issue it before calling app-scoped routes.
        try {
            await ensureSessionAndCsrf().catch(() => null);
            const res = await fetch(`/api/app-builder/${appId}/scope`, {
                method: "GET",
                credentials: "include",
                cache: "no-store",
            });
            return res.ok;
        } catch {
            return false;
        }
    }, [appId]);

    const notifyScopeRecoveryFailure = useCallback(
        (retryLabel: string) => {
            const now = Date.now();
            if (now - scopeRecoveryNoticeAtRef.current < 60_000) return;
            scopeRecoveryNoticeAtRef.current = now;

            const text = "This app session needs a fresh start. Please reopen the app in App Builder and try again.";
            void showAlert(text, "App connection");
            setMessages((prev) => [
                ...prev,
                {
                    id: `scope_recovery_${now}`,
                    role: "assistant",
                    content: text,
                    timestamp: new Date(),
                    type: "text",
                },
            ]);

            dispatchAiAgentEvent("app_scope_recovery", {
                appId,
                userId: user?.uid || null,
                retryLabel,
                scopeRecovered: false,
            });
        },
        [appId, dispatchAiAgentEvent, showAlert, user?.uid],
    );

    const fetchWithScopeRetry = useCallback(
        async (url: string, init: RequestInit, { retryLabel }: { retryLabel: string }): Promise<Response> => {
            const isScopeSensitiveRoute = /\/api\/app-builder\/[^/]+\/(ai-chat|restore-points)(?:\/|$)/.test(url);
            const doFetch = () =>
                fetch(url, {
                    ...init,
                    credentials: "include",
                    cache: "no-store",
                });

            if (isScopeSensitiveRoute) {
                const warmed = await bootstrapAppScope().catch(() => false);
                dispatchAiAgentEvent("app_scope_recovery", {
                    appId,
                    userId: user?.uid || null,
                    retryLabel,
                    scopeRecovered: warmed,
                    phase: "preflight",
                });
            }

            const res = await doFetch();
            if (res.status !== 403) return res;

            // If scope is missing/expired, re-issue and retry once.
            const data = await res.clone().json().catch(() => null);
            const code = String(data?.code || "").toUpperCase();
            const isScope = code === "MISSING_APP_SCOPE" || code === "INVALID_APP_SCOPE";
            if (!isScope) return res;

            const ok = await bootstrapAppScope();
            dispatchAiAgentEvent("app_scope_recovery", {
                appId,
                userId: user?.uid || null,
                retryLabel,
                scopeRecovered: ok,
                phase: "403_recover",
            });
            if (!ok) {
                notifyScopeRecoveryFailure(retryLabel);
                return res;
            }

            const retryRes = await doFetch();
            if (retryRes.status === 403) {
                console.warn(`[AppBuilderEditorAgentChat] ${retryLabel} still forbidden after scope bootstrap`);
                notifyScopeRecoveryFailure(retryLabel);
            }

            dispatchAiAgentEvent("app_scope_recovery", {
                appId,
                userId: user?.uid || null,
                retryLabel,
                scopeRecovered: retryRes.status !== 403,
                phase: "post_retry",
            });
            return retryRes;
        },
        [appId, bootstrapAppScope, dispatchAiAgentEvent, notifyScopeRecoveryFailure, user?.uid]
    );

    const scopeBootstrappedForAppIdRef = useRef<string | null>(null);
    const [scopeWarmupComplete, setScopeWarmupComplete] = useState(false);

    useEffect(() => {
        loadedFromRemoteRef.current = false;
        initialLoadCompletedRef.current = false;
        introCompletionNotifiedRef.current = null;
        setChatHistoryResolved(false);
        setChatHistoryLoadTimedOut(false);
        setChatHasHistory(false);
        setShowIntroTyping(false);
        setMessages([]);
    }, [appId]);

    useEffect(() => {
        if (chatHistoryResolved) {
            if (chatHistoryLoadTimedOut) setChatHistoryLoadTimedOut(false);
            return;
        }

        const timer = window.setTimeout(() => {
            setChatHistoryLoadTimedOut(true);
        }, CHAT_HISTORY_LOAD_TIMEOUT_MS);

        return () => {
            window.clearTimeout(timer);
        };
    }, [chatHistoryLoadTimedOut, chatHistoryResolved]);

    useEffect(() => {
        onIntroCompleteRef.current = onIntroSequenceComplete;
    }, [onIntroSequenceComplete]);

    // Proactively issue the scope cookie once per appId to avoid noisy 403s.
    useEffect(() => {
        if (!user?.uid || !appId) {
            setScopeWarmupComplete(false);
            return;
        }

        let cancelled = false;
        setScopeWarmupComplete(false);

        const warmScope = async () => {
            if (scopeBootstrappedForAppIdRef.current !== appId) {
                scopeBootstrappedForAppIdRef.current = appId;
                await bootstrapAppScope().catch(() => false);
            }

            if (!cancelled) setScopeWarmupComplete(true);
        };

        void warmScope();

        return () => {
            cancelled = true;
        };
    }, [appId, bootstrapAppScope, user?.uid]);

    // Load chat history from server (firebase-admin) and migrate any legacy localStorage once.
    useEffect(() => {
        if (loadedFromRemoteRef.current) return;
        if (!user?.uid || !appId || !scopeWarmupComplete) return;

        let cancelled = false;
        (async () => {
            try {
                await ensureSessionAndCsrf().catch(() => null);
                const res = await fetchWithScopeRetry(
                    `/api/app-builder/${appId}/ai-chat`,
                    { method: "GET" },
                    { retryLabel: "load ai chat" },
                );
                if (cancelled) return;

                const data = res.ok ? await res.json().catch(() => null) : null;
                const stored = Array.isArray(data?.messages) ? data.messages : null;

                const toMessage = (m: any): Message | null => {
                    if (!m || typeof m !== "object") return null;
                    const id = typeof m.id === "string" ? m.id : "";
                    const role = m.role === "user" || m.role === "assistant" ? m.role : null;
                    const content = typeof m.content === "string" ? m.content : null;
                    const type = m.type === "text" || m.type === "code" || m.type === "file-edit" ? m.type : "text";
                    const ts = typeof m.timestampMs === "number" ? new Date(m.timestampMs) : (m.timestamp ? new Date(m.timestamp) : new Date());
                    if (!id || !role || content == null || Number.isNaN(ts.getTime())) return null;
                    const message: Message = {
                        id,
                        role,
                        content,
                        type,
                        timestamp: ts,
                        attachments: normalizeAgentImages(m.attachments),
                        restorePointId: typeof m.restorePointId === "string" ? m.restorePointId : undefined,
                        restoreActionLabel: typeof m.restoreActionLabel === "string" ? m.restoreActionLabel : undefined,
                        workspaceRestore: m.workspaceRestore && typeof m.workspaceRestore.pointId === "string" ? m.workspaceRestore : undefined,
                        supabaseContinuationPrompt:
                            typeof m.supabaseContinuationPrompt === "string" ? m.supabaseContinuationPrompt : undefined,
                        supabaseContinuationStatus:
                            m.supabaseContinuationStatus === "PENDING" ||
                            m.supabaseContinuationStatus === "CONTINUE" ||
                            m.supabaseContinuationStatus === "DISMISS"
                                ? m.supabaseContinuationStatus
                                : undefined,
                        dbSetupPrompt: typeof m.dbSetupPrompt === "string" ? m.dbSetupPrompt : undefined,
                        dbSetupStatus:
                            m.dbSetupStatus === "PENDING" ||
                            m.dbSetupStatus === "CONNECT" ||
                            m.dbSetupStatus === "BASIC" ||
                            m.dbSetupStatus === "DISMISS"
                                ? m.dbSetupStatus
                                : undefined,
                        editPlanRetryPrompt: typeof m.editPlanRetryPrompt === "string" ? m.editPlanRetryPrompt : undefined,
                        editPlanRetryCurrentPath: typeof m.editPlanRetryCurrentPath === "string" ? m.editPlanRetryCurrentPath : undefined,
                        editPlanRebuildPrompt: typeof m.editPlanRebuildPrompt === "boolean" ? m.editPlanRebuildPrompt : undefined,
                        editPlanFailure: m.editPlanFailure === true,
                        editPlanFailureCode: typeof m.editPlanFailureCode === "string" ? m.editPlanFailureCode : undefined,
                        editPlanFailureJobId: typeof m.editPlanFailureJobId === "string" ? m.editPlanFailureJobId : undefined,
                        editPlanFailureRequestId: typeof m.editPlanFailureRequestId === "string" ? m.editPlanFailureRequestId : undefined,
                        editPlanFailureHttpStatus: typeof m.editPlanFailureHttpStatus === "number" ? m.editPlanFailureHttpStatus : undefined,
                        workspaceRepairPrompt: typeof m.workspaceRepairPrompt === "string" ? m.workspaceRepairPrompt : undefined,
                        workspaceRepairContext: m.workspaceRepairContext && typeof m.workspaceRepairContext === "object" ? m.workspaceRepairContext : undefined,
                        workspaceRepairStatus: m.workspaceRepairStatus === "PENDING" || m.workspaceRepairStatus === "RUNNING" || m.workspaceRepairStatus === "DONE" ? m.workspaceRepairStatus : undefined,
                        restorePointsCard: m.restorePointsCard === true,
                        restorePointsCardReason: typeof m.restorePointsCardReason === "string" ? m.restorePointsCardReason : undefined,
                    };
                    return hasRenderableChatMessageContent(message) ? message : null;
                };

                if (stored) {
                    const loaded = stored.map(toMessage).filter(Boolean) as Message[];
                    if (loaded.length && !FORCE_INTRO_REPLAY_IN_DEV) {
                        setMessages(loaded);
                        setChatHasHistory(true);
                    }
                    loadedFromRemoteRef.current = true;
                    return;
                }

                // No remote history yet; attempt a one-time migration from legacy localStorage
                if (typeof window !== "undefined") {
                    try {
                        const legacy = localStorage.getItem(`chat_history_${appId}`);
                        if (legacy) {
                            const parsed = JSON.parse(legacy);
                            if (Array.isArray(parsed)) {
                                const loaded = parsed
                                    .map((msg: any) => ({
                                        ...msg,
                                        timestamp: new Date(msg.timestamp),
                                    }))
                                    .filter((msg: any) => msg?.id && msg?.role && msg?.content !== undefined && msg?.timestamp instanceof Date)
                                    .map((msg: any) => {
                                        const message: Message = {
                                            id: String(msg.id),
                                            role: msg.role === "user" || msg.role === "assistant" ? msg.role : "user",
                                            content: String(msg.content ?? ""),
                                            timestamp: msg.timestamp as Date,
                                            type: msg.type === "code" || msg.type === "file-edit" ? msg.type : "text",
                                            restorePointId: typeof msg.restorePointId === "string" ? msg.restorePointId : undefined,
                                            restoreActionLabel: typeof msg.restoreActionLabel === "string" ? msg.restoreActionLabel : undefined,
                                            workspaceRestore: msg.workspaceRestore && typeof msg.workspaceRestore.pointId === "string" ? msg.workspaceRestore : undefined,
                                            editPlanRetryPrompt: typeof msg.editPlanRetryPrompt === "string" ? msg.editPlanRetryPrompt : undefined,
                                            editPlanRetryCurrentPath: typeof msg.editPlanRetryCurrentPath === "string" ? msg.editPlanRetryCurrentPath : undefined,
                                            editPlanRebuildPrompt: typeof msg.editPlanRebuildPrompt === "boolean" ? msg.editPlanRebuildPrompt : undefined,
                                            editPlanFailure: msg.editPlanFailure === true,
                                            editPlanFailureCode: typeof msg.editPlanFailureCode === "string" ? msg.editPlanFailureCode : undefined,
                                            editPlanFailureJobId: typeof msg.editPlanFailureJobId === "string" ? msg.editPlanFailureJobId : undefined,
                                            editPlanFailureRequestId: typeof msg.editPlanFailureRequestId === "string" ? msg.editPlanFailureRequestId : undefined,
                                            editPlanFailureHttpStatus: typeof msg.editPlanFailureHttpStatus === "number" ? msg.editPlanFailureHttpStatus : undefined,
                                            restorePointsCard: msg.restorePointsCard === true,
                                            restorePointsCardReason: typeof msg.restorePointsCardReason === "string" ? msg.restorePointsCardReason : undefined,
                                        };
                                        return hasRenderableChatMessageContent(message) ? message : null;
                                    })
                                    .filter(Boolean) as Message[];

                                if (loaded.length) {
                                    if (!FORCE_INTRO_REPLAY_IN_DEV) {
                                        setMessages(loaded);
                                        setChatHasHistory(true);
                                    }
                                    const headers = await withCsrfHeaders();
                                    const migrateRes = await fetchWithScopeRetry(
                                        `/api/app-builder/${appId}/ai-chat`,
                                        {
                                            method: "POST",
                                            headers,
                                            body: JSON.stringify({
                                                messages: loaded.map((m) => ({
                                                    id: m.id,
                                                    role: m.role,
                                                    content: m.content,
                                                    type: m.type,
                                                    timestampMs: m.timestamp.getTime(),
                                                    restorePointId: m.restorePointId ?? null,
                                                    restoreActionLabel: m.restoreActionLabel ?? null,
                                                    editPlanRetryPrompt: m.editPlanRetryPrompt ?? null,
                                                    editPlanRetryCurrentPath: m.editPlanRetryCurrentPath ?? null,
                                                    editPlanRebuildPrompt: m.editPlanRebuildPrompt ?? null,
                                                    editPlanFailure: m.editPlanFailure ?? null,
                                                    editPlanFailureCode: m.editPlanFailureCode ?? null,
                                                    editPlanFailureJobId: m.editPlanFailureJobId ?? null,
                                                    editPlanFailureRequestId: m.editPlanFailureRequestId ?? null,
                                                    editPlanFailureHttpStatus: m.editPlanFailureHttpStatus ?? null,
                                                    restorePointsCard: m.restorePointsCard ?? null,
                                                    restorePointsCardReason: m.restorePointsCardReason ?? null,
                                                })),
                                            }),
                                        },
                                        { retryLabel: "migrate legacy chat" },
                                    ).catch(() => null);

                                    if (migrateRes?.ok) {
                                        try {
                                            localStorage.removeItem(`chat_history_${appId}`);
                                        } catch {
                                            // ignore
                                        }
                                    }
                                }
                            }
                        }
                    } catch {
                        // ignore migration errors
                    }
                }

                loadedFromRemoteRef.current = true;
            } catch (e) {
                // If server read fails, fall back to in-memory only.
                console.warn("Failed to load chat history", e);
                if (debugChatIo()) {
                    console.log("[AppBuilderEditorAgentChat] chat load failed", {
                        appId,
                        uid: user?.uid || null,
                        path: `kloner_users/${user?.uid || "<no-uid>"}/kloner_apps/${appId}/ai_chat/default`,
                    });
                }
                loadedFromRemoteRef.current = true;
            } finally {
                // Allow saving after the first load attempt finishes.
                initialLoadCompletedRef.current = true;
                setChatHistoryResolved(true);
                if (debugChatIo()) console.log("[AppBuilderEditorAgentChat] chat load complete", { appId });
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [appId, debugChatIo, fetchWithScopeRetry, scopeWarmupComplete, user?.uid, withCsrfHeaders]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        if (!chatHistoryResolved) return;
        if (introCompletionNotifiedRef.current === appId) return;

        const notifyIntroCompleteOnce = () => {
            if (introCompletionNotifiedRef.current === appId) return;
            introCompletionNotifiedRef.current = appId;
            onIntroCompleteRef.current?.();
        };

        if (FORCE_INTRO_REPLAY_IN_DEV) {
            let cancelled = false;
            const timers: number[] = [];

            setMessages([]);
            setShowIntroTyping(true);

            FIRST_VISIT_INTRO_LINES.forEach((line, idx) => {
                const delay = idx * 3000;
                const timer = window.setTimeout(() => {
                    if (cancelled) return;

                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `welcome_intro_${idx + 1}`,
                            role: "assistant",
                            content: line,
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);

                    const isLast = idx === FIRST_VISIT_INTRO_LINES.length - 1;
                    setShowIntroTyping(!isLast);

                    if (isLast) {
                        notifyIntroCompleteOnce();
                    }
                }, delay);
                timers.push(timer);
            });

            return () => {
                cancelled = true;
                timers.forEach((timer) => window.clearTimeout(timer));
            };
        }

        if (chatHasHistory) {
            setShowIntroTyping(false);
            notifyIntroCompleteOnce();
            return;
        }

        const hasSeenIntro = window.localStorage.getItem(BUILDER_CHAT_INTRO_KEY) === "1";
        if (hasSeenIntro) {
            setShowIntroTyping(false);
            setMessages([
                {
                    id: "welcome",
                    role: "assistant",
                    content: RETURNING_WELCOME_MESSAGE,
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
            notifyIntroCompleteOnce();
            return;
        }

        let cancelled = false;
        const timers: number[] = [];

        setMessages([]);
        setShowIntroTyping(true);

        FIRST_VISIT_INTRO_LINES.forEach((line, idx) => {
            const delay = idx * 3000;
            const timer = window.setTimeout(() => {
                if (cancelled) return;

                setMessages((prev) => [
                    ...prev,
                    {
                        id: `welcome_intro_${idx + 1}`,
                        role: "assistant",
                        content: line,
                        timestamp: new Date(),
                        type: "text",
                    },
                ]);

                const isLast = idx === FIRST_VISIT_INTRO_LINES.length - 1;
                setShowIntroTyping(!isLast);

                if (isLast) {
                    try {
                        window.localStorage.setItem(BUILDER_CHAT_INTRO_KEY, "1");
                    } catch {
                        // ignore storage failures
                    }
                    notifyIntroCompleteOnce();
                }
            }, delay);
            timers.push(timer);
        });

        return () => {
            cancelled = true;
            timers.forEach((timer) => window.clearTimeout(timer));
        };
    }, [appId, chatHasHistory, chatHistoryResolved]);

    const fetchRestorePoints = useCallback(async () => {
        if (!scopeWarmupComplete) return;
        try {
            await ensureSessionAndCsrf().catch(() => null);
            const res = await fetchWithScopeRetry(
                `/api/app-builder/${appId}/restore-points`,
                { method: "GET" },
                { retryLabel: "fetch restore points" }
            );
            if (!res.ok) return;
            const data = await res.json().catch(() => null);
            if (data?.ok && Array.isArray(data.restorePoints)) {
                setRestorePoints(data.restorePoints);
            }
        } catch {
            // ignore
        }
    }, [appId, fetchWithScopeRetry, scopeWarmupComplete]);

    const fetchRestorePointDetails = useCallback(async (restorePointId: string) => {
        const id = String(restorePointId || "").trim();
        if (!id || !scopeWarmupComplete) return;
        if (restorePointDetailsById[id]) return;

        try {
            await ensureSessionAndCsrf().catch(() => null);
            const res = await fetchWithScopeRetry(
                `/api/app-builder/${appId}/restore-points?restoreId=${encodeURIComponent(id)}`,
                { method: "GET" },
                { retryLabel: "fetch restore point details" }
            );
            if (!res.ok) return;
            const data = await res.json().catch(() => null);
            if (data?.ok && data?.id) {
                setRestorePointDetailsById((prev) => ({
                    ...prev,
                    [id]: {
                        id: String(data.id),
                        label: String(data.label || "Restore point"),
                        source: typeof data.source === "string" ? data.source : undefined,
                        kept: Boolean(data.kept),
                        paths: Array.isArray(data.paths) ? data.paths : undefined,
                        before: data.before && typeof data.before === "object" ? data.before : undefined,
                        after: data.after && typeof data.after === "object" ? data.after : undefined,
                    },
                }));
            }
        } catch {
            // ignore
        }
    }, [appId, fetchWithScopeRetry, restorePointDetailsById, scopeWarmupComplete]);

    const activeRestorePointPreviewData = activeRestorePointPreview
        ? (() => {
            const detail = restorePointDetailsById[activeRestorePointPreview.restorePointId];
            const preview = buildRestorePointDiffPreview(detail, activeRestorePointPreview.path);
            return preview ? { detail, preview, path: activeRestorePointPreview.path } : null;
        })()
        : null;

    useEffect(() => {
        const ids = Array.from(new Set(messages.map((m) => m.restorePointId).filter((id): id is string => Boolean(id))));
        for (const id of ids) {
            if (!restorePointDetailsById[id]) {
                void fetchRestorePointDetails(id);
            }
        }
    }, [fetchRestorePointDetails, messages, restorePointDetailsById]);

    const syncFilesFromServer = useCallback(async ({ applyToState = true }: { applyToState?: boolean } = {}) => {
        try {
            await ensureSessionAndCsrf().catch(() => null);
            const res = await fetchWithScopeRetry(
                `/api/app-builder/${appId}/files`,
                { method: "GET" },
                { retryLabel: "sync files" }
            );
            if (!res.ok) return null;
            const data = await res.json().catch(() => null);
            if (data?.files && typeof data.files === "object") {
                const normalizedFiles = normalizeServerFilesMap(data.files);
                if (applyToState && onFilesReplace) onFilesReplace(normalizedFiles);
                return normalizedFiles;
            }
        } catch {
            // ignore
        }
        return null;
    }, [appId, fetchWithScopeRetry, onFilesReplace]);

    const runPostMigrationRefreshPipeline = useCallback(async () => {
        const runId = Date.now();

        setMessages((prev) => [
            ...prev,
            {
                id: `mig_progress_applied_${runId}`,
                role: "assistant",
                content: "Website updated. Regenerating website…",
                timestamp: new Date(),
                type: "text",
            },
        ]);

        await syncFilesFromServer({ applyToState: true }).catch(() => null);

        setMessages((prev) => [
            ...prev,
            {
                id: `mig_progress_restart_${runId}`,
                role: "assistant",
                content: "Restarting preview…",
                timestamp: new Date(),
                type: "text",
            },
        ]);

        if (typeof window !== "undefined") {
            window.dispatchEvent(
                new CustomEvent("kloner:preview-force-fresh", {
                    detail: { appId, reason: "migration-applied" },
                }),
            );
        }

        await new Promise((resolve) => setTimeout(resolve, 1500));
        const start = Date.now();
        let ready = previewReadyRef.current;
        while (!ready && Date.now() - start < 45_000) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            ready = previewReadyRef.current;
        }
    }, [appId, previewReadyRef, syncFilesFromServer]);

    const projectFramework = useMemo(() => detectProjectFramework(files), [files]);

    const createRestorePointBeforeApply = useCallback(
        async (label: string, paths?: string[]): Promise<string | null> => {
            try {
                const headers = await ensureSessionAndCsrf().then(() => withCsrfHeaders()).catch(() => null);
                if (!headers) return null;

                const uniquePaths = Array.from(new Set((paths || []).map((path) => String(path || "").trim()).filter(Boolean)));

                const res = await fetchWithScopeRetry(
                    `/api/app-builder/${appId}/restore-points`,
                    { method: "POST", headers, body: JSON.stringify({ label, paths: uniquePaths }) },
                    { retryLabel: "create restore point before apply" },
                );
                if (!res.ok) return null;

                const data = await res.json().catch(() => null);
                const restorePointId = typeof data?.restorePointId === "string" ? data.restorePointId.trim() : "";
                return restorePointId || null;
            } catch {
                return null;
            }
        },
        [appId, fetchWithScopeRetry, withCsrfHeaders],
    );

    const applyPendingEditPlan = useCallback(async (proposalArg?: AppEmbeddingEditPlanProposal | null) => {
        if (applyPendingEditPlanInFlightRef.current) return;
        const proposal = proposalArg ?? pendingEditPlan;
        if (!proposal) return;
        lastAppliedEditPlanRef.current = proposal;

        const files = Array.isArray(proposal.files)
            ? proposal.files.filter((file): file is AppEmbeddingEditPlanProposal["files"][number] => Boolean(file && typeof file.path === "string" && file.path.trim()))
            : [];

        if (proposal.needsMoreContext || files.length === 0) {
            setEditPlanApplyStatusMessage(proposal.needsMoreContext
                ? "The worker asked for more context, so I did not send the apply request yet."
                : "The worker did not return any files to apply.");
            return;
        }

        if (proposal.autoApplyAllowed === false) {
            setEditPlanApplyStatusMessage("The worker returned a proposal, but it was not marked safe to auto-apply.");
            return;
        }

        applyPendingEditPlanInFlightRef.current = true;
        setIsApplyingEditPlan(true);
        setEditPlanApplyError(null);
        setEditPlanApplyStatusMessage(null);
        setEditPlanApplyLoaderMessage("Applying changes...");

        const applyMessageId = `edit_plan_apply_${Date.now()}`;
        const upsertApplyMessage = (content: string, extra?: Partial<Message>) => {
            setMessages((prev) => {
                const nextMessage = {
                    id: applyMessageId,
                    role: "assistant" as const,
                    content,
                    timestamp: new Date(),
                    type: "text" as const,
                    ...extra,
                };

                const existingIndex = prev.findIndex((message) => message.id === applyMessageId);
                if (existingIndex === -1) {
                    return [...prev, nextMessage];
                }

                const next = prev.slice();
                next[existingIndex] = { ...next[existingIndex], ...nextMessage };
                return next;
            });
        };

        upsertApplyMessage("Sending the apply request now…");

        try {
            const restoreLabel = String(proposal.summary || "Apply edit plan").trim() || "Apply edit plan";
            const restorePointId = await createRestorePointBeforeApply(restoreLabel, files.map((file) => file.path));
            if (!restorePointId) {
                setEditPlanApplyError("I couldn’t create a restore point for this edit, so I stopped before applying it.");
                setEditPlanApplyStatusMessage("I couldn’t create a restore point, so I stopped before applying it.");
                upsertApplyMessage("I couldn’t create a restore point for this edit, so I stopped before applying it.", {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                });
                return;
            }

            setLastRestorePointId(restorePointId);
            await fetchRestorePoints();

            const headers = await withCsrfHeaders();
            const applyIdempotencyKey = editPlanApplyIdempotencyKeyRef.current || (editPlanApplyIdempotencyKeyRef.current = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
            const applyResult = await applyEditPlanOps({ appId, files, code: null, idempotencyKey: applyIdempotencyKey }, headers);
            const applyData = applyResult.data;
            const applyOutcome = String(applyData?.outcome || "").trim().toLowerCase();
            const applyPhase = String(applyData?.phase || "").trim().toLowerCase();
            const applyReplayed = Boolean(applyData?.replayed);
            const contradictoryStatus = Boolean(applyData?.contradictoryStatus);
            const expectedOps = typeof applyData?.expectedOps === "number" ? applyData.expectedOps : null;
            const machineWrites = typeof (applyData as any)?.machine?.wrote === "number" ? (applyData as any).machine.wrote : null;
            const applyRetryAfterSeconds = typeof applyData?.retryAfterSeconds === "number" ? applyData.retryAfterSeconds : null;
            const applyRestartPending = Boolean(applyData?.restartPending || applyData?.queued || applyData?.outcome === "restart_pending");
            const applyRestartTimedOut = Boolean(applyOutcome === "timeout" || (applyResult.status === 504 && applyData?.retryable));
            const applyRestartConfirmed = Boolean(applyData?.restartConfirmed);
            const applyRestartInProgress = applyRestartPending && !applyRestartConfirmed;

            if (applyPhase === "accepted" || applyPhase === "applying_files" || applyPhase === "files_applied") {
                setEditPlanApplyLoaderMessage("Applying changes...");
            } else if (applyPhase === "restart_pending") {
                setEditPlanApplyLoaderMessage("Queuing restart...");
            } else if (applyPhase === "restarting" || applyRestartInProgress) {
                setEditPlanApplyLoaderMessage("Restarting preview...");
            }

            if (applyReplayed) {
                setEditPlanApplyError(null);
                setEditPlanApplyStatusMessage("This update was already processed. No new apply was started.");
                upsertApplyMessage("This update was already processed. No new apply was started.");
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            if (contradictoryStatus) {
                const warning = "Apply may not have taken effect on the preview machine. Please retry apply.";
                setEditPlanApplyError(warning);
                setEditPlanApplyStatusMessage(warning);
                upsertApplyMessage(warning, {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                });
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            if (isApplyUncertainResult(applyData) || isApplyUncertainResult({
                code: applyResult.code,
                outcome: applyData?.outcome,
                uncertain: (applyData as any)?.uncertain,
                applyUncertain: (applyData as any)?.applyUncertain,
            })) {
                const uncertainMessage = getApplyUncertainMessage({
                    ...(applyData as any),
                    code: (applyData as any)?.code || applyResult.code,
                });
                const recommendedAction = String((applyData as any)?.recommendedAction || "").trim().toLowerCase();
                const retryPrompt = (applyData?.retryable || applyResult.status === 202)
                    ? lastEditPlanPromptRef.current?.trim() || "Retry apply"
                    : undefined;

                setEditPlanApplyError(null);
                setEditPlanApplyStatusMessage(uncertainMessage);
                upsertApplyMessage(uncertainMessage, {
                    editPlanRebuildPrompt: recommendedAction === "rebuild_preview" || Boolean(applyData?.requiresRestart || applyData?.restartPending),
                    editPlanRetryPrompt: retryPrompt,
                });
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            if (applyData?.saved === false && !applyReplayed && (expectedOps === null || expectedOps > 0)) {
                const applyCode = String((applyData as any)?.code || applyResult.code || "").trim().toUpperCase();
                const applyReason = String((applyData as any)?.reason || "").trim().toLowerCase();
                const isProxyApplyFailure = applyCode === "APPLY_PROXY_ERROR" || applyReason === "proxy_request_error";
                const writeFailure = machineWrites === 0
                    ? (isProxyApplyFailure
                        ? "Your changes may not have saved. If your changes are not showing, rebuild first."
                        : "The apply request completed, but no files were written. Please retry apply.")
                    : (isProxyApplyFailure
                        ? "Your changes may not have saved. If your changes are not showing, rebuild first."
                        : "The apply request did not save all file changes. Please retry apply.");
                setEditPlanApplyError(writeFailure);
                setEditPlanApplyStatusMessage(writeFailure);
                upsertApplyMessage(writeFailure, {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                });
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            if (applyOutcome === "failed") {
                const applyCode = String((applyData as any)?.code || applyResult.code || "").trim().toUpperCase();
                const applyReason = String((applyData as any)?.reason || "").trim().toLowerCase();
                const isProxyApplyFailure = applyCode === "APPLY_PROXY_ERROR" || applyReason === "proxy_request_error";
                const failedMessage = isProxyApplyFailure
                    ? "Your changes may not have saved. If your changes are not showing, rebuild first."
                    : "The backend reported that apply failed. Please retry apply.";
                setEditPlanApplyError(failedMessage);
                setEditPlanApplyStatusMessage(failedMessage);
                upsertApplyMessage(failedMessage, {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                });
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            if (applyOutcome === "timeout") {
                const timeoutMessage = "The apply request timed out before restart completed. Please retry in a moment.";
                setEditPlanApplyError(null);
                setEditPlanApplyStatusMessage(timeoutMessage);
                upsertApplyMessage(timeoutMessage, {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                });
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            if (!applyResult.ok && !applyData?.retryable && !applyRestartTimedOut) {
                const requestId = applyResult.requestId || proposal.requestId || null;
                const code = applyResult.code || (applyResult.status === 409 ? "PATCH_RESOLUTION_FAILED" : null);
                const errorText = code === "PROXY_NOT_READY"
                    ? "The preview proxy is not ready yet. Please retry in a moment."
                    : code === "RESTART_ENQUEUE_FAILED"
                        ? "The backend saved files but could not enqueue restart. Please retry apply."
                        : String(applyResult.error || (applyData as any)?.error || "Failed to apply edit plan.");
                setEditPlanApplyError(
                    [
                        "The backend could not apply this edit plan.",
                        errorText,
                        requestId ? `Request ID: ${requestId}` : null,
                        code ? `Error code: ${code}` : null,
                        applyResult.status === 409 ? "Review the anchor details below and refine the request." : null,
                    ].filter(Boolean).join("\n"),
                );
                setEditPlanApplyStatusMessage(null);
                upsertApplyMessage(`The apply request failed: ${errorText}`, {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                });
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            void syncFilesFromServer({ applyToState: true }).catch(() => null);

            if (applyRestartTimedOut || (applyData?.retryable && !applyRestartConfirmed && !applyRestartPending)) {
                const retryHint = applyRetryAfterSeconds !== null ? ` Retry in ${applyRetryAfterSeconds}s.` : "";
                const timeoutMessage = String(applyData?.restartMessage || applyData?.error || "The apply request timed out while waiting for the restart to settle.");

                setEditPlanApplyError(null);
                setEditPlanApplyStatusMessage(`${timeoutMessage}${retryHint}`.trim());
                upsertApplyMessage(`${timeoutMessage}${retryHint}`.trim(), {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                });

                setEditPlanApplyLoaderMessage(null);
                return;
            }

            const applyNeedsRebuild = Boolean(
                applyData?.needsRebuild ??
                    applyData?.requiresRestart ??
                    applyData?.requiresRebuild ??
                    applyData?.touchesPublicAssets ??
                    proposal.needsRebuild,
            );
            if (applyNeedsRebuild) {
                setEditPlanApplyLoaderMessage("Restarting preview...");
                upsertApplyMessage("Files were saved. Preview restart is pending.");

                void syncFilesFromServer({ applyToState: true }).catch(() => null);

                if (typeof window !== "undefined") {
                    window.dispatchEvent(
                        new CustomEvent("kloner:preview-force-fresh", {
                            detail: { appId, reason: "migration-applied" },
                        }),
                    );
                }

                await new Promise((resolve) => setTimeout(resolve, 2000));
            }

            const restartPending = Boolean(applyData?.restartPending || applyData?.restart_pending || applyData?.queued || applyData?.outcome === "restart_pending");
            const restartStatus = String(applyData?.restartStatus || applyData?.restart_status || "").trim().toLowerCase();
            const restartMessage = String(applyData?.restartMessage || applyData?.restart_message || "").trim();
            const restartTimedOut = Boolean(
                applyOutcome === "timeout" ||
                (applyData?.retryable && applyData?.saved !== true && !applyRestartConfirmed && !restartPending && restartStatus === "timeout")
            );

            if (restartTimedOut || restartPending) {
                setEditPlanApplyLoaderMessage(restartPending ? "Queuing restart..." : null);
                const restartContent = restartTimedOut
                    ? restartMessage || "The website update timed out while waiting for the restart to settle. Your files may already be saved."
                    : restartMessage || "The website update is still restarting.";

                setEditPlanApplyError(null);
                setEditPlanApplyStatusMessage(restartContent);
                upsertApplyMessage(restartContent, {
                    editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                    editPlanRebuildPrompt: restartTimedOut,
                });
                setEditPlanApplyLoaderMessage(null);
                return;
            }

            setEditPlanApplyStatusMessage(
                applyNeedsRebuild
                    ? "The website update is running and the preview is refreshing."
                    : "The website was updated and the preview was refreshed."
            );
            queueKeepUndoPrompt({
                restorePointId,
                touchedPaths: files.map((file) => file.path),
                skippedPaths: [],
                restorable: true,
                summary: proposal.summary || "Edit applied",
                query: lastEditPlanPromptRef.current || "",
                currentPath: currentFile || null,
            });
            upsertApplyMessage(
                applyNeedsRebuild
                    ? "The website update is running and the preview is refreshing."
                    : "The website was updated and the updated files were synced.",
                {
                    restorePointId,
                },
            );
            showRestorePointsCard("after_apply");

            if (!restartTimedOut && !restartPending) {
                editPlanApplyIdempotencyKeyRef.current = null;
            }
            setEditPlanApplyLoaderMessage(null);
        } catch (err: any) {
            setEditPlanApplyError(String(err?.message || "Failed to apply edit plan."));
            setEditPlanApplyStatusMessage(String(err?.message || "Failed to apply edit plan."));
            editPlanApplyIdempotencyKeyRef.current = null;
            setEditPlanApplyLoaderMessage(null);
        } finally {
            applyPendingEditPlanInFlightRef.current = false;
            setIsApplyingEditPlan(false);
        }
    }, [appId, createRestorePointBeforeApply, currentFile, fetchRestorePoints, pendingEditPlan, showRestorePointsCard, syncFilesFromServer, withCsrfHeaders]);

    useEffect(() => {
        fetchRestorePoints();
    }, [fetchRestorePoints]);

    useEffect(() => {
        if (restorePoints.length === 0) {
            setSelectedRestorePointId(null);
            return;
        }

        if (selectedRestorePointId && restorePoints.some((item) => item.id === selectedRestorePointId)) {
            return;
        }

        const preferredId = lastRestorePointId && restorePoints.some((item) => item.id === lastRestorePointId)
            ? lastRestorePointId
            : restorePoints[0]?.id || null;
        setSelectedRestorePointId(preferredId);
    }, [lastRestorePointId, restorePoints, selectedRestorePointId]);

    useEffect(() => {
        if (!activeEditPlanJob) return;

        const jobKey = activeEditPlanJob.jobId || activeEditPlanJob.requestId || activeEditPlanJob.statusUrl || null;
        if (!jobKey) return;

        const nextContent = buildEditPlanStatusBubbleText(activeEditPlanJob);
        const isV3Job = agentMode === "v3" || String((activeEditPlanJob as any)?.agentMode || "") === "workspace_autonomy_v3";
        if (isV3Job) {
            if (isEditPlanJobTerminalStatus(String(activeEditPlanJob.status))) return;
            const id = `edit_plan_status_v3_${jobKey}`;
            setMessages((prev) => {
                // Collapse status bubbles created by older V3 builds or by a
                // restored job that briefly entered the legacy path. There is
                // exactly one live progress bubble per V3 job.
                const withoutDuplicateStatusBubbles = prev.filter((item) =>
                    !String(item.id || "").startsWith("edit_plan_status_") || item.id === id,
                );
                const existing = withoutDuplicateStatusBubbles.find((item) => item.id === id);
                if (existing?.content === nextContent && withoutDuplicateStatusBubbles.length === prev.length) return prev;
                return existing
                    ? withoutDuplicateStatusBubbles.map((item) => item.id === id ? { ...item, content: nextContent, workspaceProgress: true } : item)
                    : [...withoutDuplicateStatusBubbles, { id, role: "assistant", content: nextContent, timestamp: new Date(), type: "text", workspaceProgress: true }];
            });
            return;
        }
        const bubbleId = editPlanStatusMessageIdRef.current;
        const lastContent = editPlanStatusMessageTextRef.current;

        if (editPlanStatusMessageJobKeyRef.current !== jobKey || !bubbleId) {
            const nextBubbleId = `edit_plan_status_${Date.now()}`;
            editPlanStatusMessageJobKeyRef.current = jobKey;
            editPlanStatusMessageIdRef.current = nextBubbleId;
            editPlanStatusMessageTextRef.current = nextContent;
            setEditPlanStatusMessageId(nextBubbleId);
            setMessages((prev) => [
                ...prev,
                {
                    id: nextBubbleId,
                    role: "assistant",
                    content: nextContent,
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
            return;
        }

        if (lastContent !== nextContent) {
            editPlanStatusMessageTextRef.current = nextContent;
            setMessages((prev) =>
                prev.map((message) =>
                    message.id === bubbleId
                        ? {
                            ...message,
                            content: nextContent,
                        }
                        : message,
                ),
            );
        }
    }, [activeEditPlanJob, buildEditPlanStatusBubbleText, agentMode]);

    useEffect(() => {
        if (!activeEditPlanJob) return;

        const jobKey = activeEditPlanJob.jobId || activeEditPlanJob.requestId || activeEditPlanJob.statusUrl || null;
        if (!jobKey) return;

        if (agentMode === "v3" || String((activeEditPlanJob as any)?.agentMode || "") === "workspace_autonomy_v3") return;
        const details = buildEditPlanDetailsChatMessage(activeEditPlanJob);
        if (!details) {
            if (editPlanDetailsMessageKeyRef.current !== jobKey) {
                editPlanDetailsMessageKeyRef.current = jobKey;
                editPlanDetailsMessageIdRef.current = null;
                editPlanDetailsMessageTextRef.current = null;
            }
            return;
        }
        const requestMeta = editPlanJobRequestMetaRef.current[jobKey]
            || editPlanJobRequestMetaRef.current[`status:${jobKey}`]
            || (activeEditPlanJob.statusUrl ? editPlanJobRequestMetaRef.current[`status:${activeEditPlanJob.statusUrl}`] : undefined)
            || (activeEditPlanJob.requestId ? editPlanJobRequestMetaRef.current[`req:${activeEditPlanJob.requestId}`] : undefined)
            || (activeEditPlanJob.jobId ? editPlanJobRequestMetaRef.current[activeEditPlanJob.jobId] : undefined)
            || ((activeEditPlanJob as any)?.enqueueRequestId ? editPlanJobRequestMetaRef.current[`req:${String((activeEditPlanJob as any).enqueueRequestId)}`] : undefined)
            || ((activeEditPlanJob as any)?.jobRequestId ? editPlanJobRequestMetaRef.current[`req:${String((activeEditPlanJob as any).jobRequestId)}`] : undefined)
            || latestInquiryMetaRef.current
            || null;
        const mergedRequestMeta = buildEditPlanRequestMetaFromSnapshot(requestMeta, activeEditPlanJob);
        if (mergedRequestMeta) {
            editPlanJobRequestMetaRef.current[jobKey] = mergedRequestMeta;
            if (activeEditPlanJob.statusUrl) editPlanJobRequestMetaRef.current[`status:${activeEditPlanJob.statusUrl}`] = mergedRequestMeta;
            if (activeEditPlanJob.requestId) editPlanJobRequestMetaRef.current[`req:${activeEditPlanJob.requestId}`] = mergedRequestMeta;
            if (activeEditPlanJob.jobId) editPlanJobRequestMetaRef.current[activeEditPlanJob.jobId] = mergedRequestMeta;
        }
        const feedbackContext = buildEditPlanFeedbackContext({
            appId,
            job: activeEditPlanJob,
            requestMeta: mergedRequestMeta,
            fallbackSearch: requestMeta?.search || null,
            fallbackRequestedAt: requestMeta?.requestedAt || null,
        });
        if (feedbackContext) {
            latestSummaryFeedbackContextRef.current = feedbackContext;
        }
        const existingMessageId = editPlanDetailsMessageIdRef.current;
        const existingMessageText = editPlanDetailsMessageTextRef.current;

        if (editPlanDetailsMessageKeyRef.current !== jobKey || !existingMessageId) {
            const nextBubbleId = `edit_plan_details_${Date.now()}`;
            editPlanDetailsMessageKeyRef.current = jobKey;
            editPlanDetailsMessageIdRef.current = nextBubbleId;
            editPlanDetailsMessageTextRef.current = details;

            setMessages((prev) => [
                ...prev,
                {
                    id: nextBubbleId,
                    role: "assistant",
                    content: details,
                    timestamp: new Date(),
                    type: "text",
                    summaryFeedbackContext: feedbackContext || undefined,
                },
            ]);
            return;
        }

        if (existingMessageText !== details) {
            editPlanDetailsMessageTextRef.current = details;
            setMessages((prev) =>
                prev.map((message) =>
                    message.id === existingMessageId
                        ? {
                            ...message,
                            content: details,
                            summaryFeedbackContext: message.summaryFeedbackContext || feedbackContext || undefined,
                        }
                        : message,
                ),
            );
        }
    }, [activeEditPlanJob, agentMode]);

    useEffect(() => {
        if (!activeEditPlanJob) return;

        const proposal = activeEditPlanJob?.result?.proposal ?? activeEditPlanJob?.job?.result?.proposal ?? null;
        const proposalFiles = Array.isArray(proposal?.files) ? proposal.files : [];
        const proposalFileCount =
            typeof proposal?.fileCount === "number" && Number.isFinite(proposal.fileCount)
                ? proposal.fileCount
                : proposalFiles.length;
        const linesAdded =
            typeof proposal?.totalEstimatedLinesAdded === "number" && Number.isFinite(proposal.totalEstimatedLinesAdded)
                ? proposal.totalEstimatedLinesAdded
                : null;
        const linesRemoved =
            typeof proposal?.totalEstimatedLinesRemoved === "number" && Number.isFinite(proposal.totalEstimatedLinesRemoved)
                ? proposal.totalEstimatedLinesRemoved
                : null;
        const hasMeaningfulData =
            String(activeEditPlanJob.status || "").toLowerCase() === "completed"
            && Boolean(proposal)
            && (
                proposalFileCount > 0
                || (typeof linesAdded === "number" && linesAdded > 0)
                || (typeof linesRemoved === "number" && linesRemoved > 0)
                || proposalFiles.some((file) => {
                    const added = typeof file?.estimatedLinesAdded === "number" ? file.estimatedLinesAdded : 0;
                    const removed = typeof file?.estimatedLinesRemoved === "number" ? file.estimatedLinesRemoved : 0;
                    return added > 0 || removed > 0 || Boolean(String(file?.beforePreview || "").trim()) || Boolean(String(file?.afterPreview || "").trim());
                })
            );
        if (!hasMeaningfulData) return;

        const jobKey = activeEditPlanJob.jobId || activeEditPlanJob.requestId || activeEditPlanJob.statusUrl || null;
        if (!jobKey) return;
        if (editPlanFilesCardMessageJobKeyRef.current === jobKey && editPlanFilesCardMessageId) return;

        const nextBubbleId = `edit_plan_files_card_${Date.now()}`;
        editPlanFilesCardMessageJobKeyRef.current = jobKey;
        setEditPlanFilesCardMessageId(nextBubbleId);
        setMessages((prev) => [
            ...prev,
            {
                id: nextBubbleId,
                role: "assistant",
                content: "Files changed",
                timestamp: new Date(),
                type: "text",
            },
        ]);
    }, [activeEditPlanJob, editPlanFilesCardMessageId]);

    useEffect(() => {
        const content = String(editPlanApplyStatusMessage || "").trim();
        if (!content) {
            editPlanApplyStatusBubbleTextRef.current = null;
            return;
        }

        const normalizedContent = normalizeAssistantMessageText(content);
        const recentAssistantMessages = [...messages]
            .reverse()
            .filter((message) => message.role === "assistant")
            .slice(0, 6);

        if (recentAssistantMessages.some((message) => normalizeAssistantMessageText(String(message.content || "")) === normalizedContent)) {
            editPlanApplyStatusBubbleTextRef.current = content;
            return;
        }

        if (messages.some((message) => String(message.id || "").startsWith("edit_plan_apply_status_") && String(message.content || "").trim() === content)) {
            editPlanApplyStatusBubbleTextRef.current = content;
            return;
        }

        if (editPlanApplyStatusBubbleTextRef.current === content) return;
        editPlanApplyStatusBubbleTextRef.current = content;
        const nextBubbleId = `edit_plan_apply_status_${Date.now()}`;
        setMessages((prev) => [
            ...prev,
            {
                id: nextBubbleId,
                role: "assistant",
                content,
                timestamp: new Date(),
                type: "text",
            },
        ]);
    }, [editPlanApplyStatusMessage, messages]);

    useEffect(() => {
        if (!activeEditPlanJob) return;
        const jobId = activeEditPlanJob.jobId || activeEditPlanJob.requestId || null;
        if (!jobId) return;
        if (!isEditPlanJobTerminalStatus(activeEditPlanJob.status) || String(activeEditPlanJob.status || "").toLowerCase() !== "completed") return;
        if (editPlanAutoApplyJobIdRef.current === jobId) return;
        if (isApplyingEditPlan) return;

        editPlanAutoApplyJobIdRef.current = jobId;

        const completedResult = extractCompletedEditPlanResult(activeEditPlanJob);
        const backendApplyResult = completedResult?.apply ?? null;
        const requestMeta = editPlanJobRequestMetaRef.current[jobId]
            || (activeEditPlanJob.requestId ? editPlanJobRequestMetaRef.current[`req:${activeEditPlanJob.requestId}`] : undefined)
            || null;

        const completedProposal = completedResult && typeof completedResult === "object"
            ? (((completedResult as any).proposal && typeof (completedResult as any).proposal === "object")
                ? (completedResult as any).proposal
                : null)
            : null;
        const completedProposalFiles = Array.isArray(completedProposal?.files) ? completedProposal.files : [];
        const completedProposalFileCount =
            typeof completedProposal?.fileCount === "number" && Number.isFinite(completedProposal.fileCount)
                ? completedProposal.fileCount
                : completedProposalFiles.length;
        const completedLinesAdded =
            typeof completedProposal?.totalEstimatedLinesAdded === "number" && Number.isFinite(completedProposal.totalEstimatedLinesAdded)
                ? completedProposal.totalEstimatedLinesAdded
                : null;
        const completedLinesRemoved =
            typeof completedProposal?.totalEstimatedLinesRemoved === "number" && Number.isFinite(completedProposal.totalEstimatedLinesRemoved)
                ? completedProposal.totalEstimatedLinesRemoved
                : null;
        const hasMeaningfulCompletedWrite = Boolean(
            completedProposal
            && (
                completedProposalFileCount > 0
                || (typeof completedLinesAdded === "number" && completedLinesAdded > 0)
                || (typeof completedLinesRemoved === "number" && completedLinesRemoved > 0)
                || (() => {
                    for (const file of completedProposalFiles as Array<Record<string, unknown>>) {
                        const added = typeof file?.estimatedLinesAdded === "number" ? file.estimatedLinesAdded : 0;
                        const removed = typeof file?.estimatedLinesRemoved === "number" ? file.estimatedLinesRemoved : 0;
                        if (added > 0 || removed > 0 || Boolean(String(file?.beforePreview || "").trim()) || Boolean(String(file?.afterPreview || "").trim())) {
                            return true;
                        }
                    }
                    return false;
                })()
            ),
        );

        if (backendApplyResult && typeof backendApplyResult === "object") {
            // Backend applied as part of the job — surface the result using the apply contract.
            setEditPlanApplyLoaderMessage(null);
            void syncFilesFromServer({ applyToState: true }).catch(() => null);

            const restorePointPayload = (backendApplyResult as any).restorePoint && typeof (backendApplyResult as any).restorePoint === "object"
                ? (backendApplyResult as any).restorePoint
                : null;
            const jobRestorePointId: string | null =
                typeof restorePointPayload?.restorePointId === "string"
                    ? String(restorePointPayload.restorePointId).trim()
                    : null;
            const jobRestorable = restorePointPayload?.restorable !== false;
            const jobTouchedPaths = Array.isArray(restorePointPayload?.touchedPaths)
                ? restorePointPayload.touchedPaths.map((path: unknown) => String(path || "").trim()).filter(Boolean)
                : [];
            const jobSkippedPaths = Array.isArray(restorePointPayload?.skippedPaths)
                ? restorePointPayload.skippedPaths.map((path: unknown) => String(path || "").trim()).filter(Boolean)
                : [];
            if (jobRestorePointId) {
                setLastRestorePointId(jobRestorePointId);
                void fetchRestorePoints().catch(() => null);

                queueKeepUndoPrompt({
                    restorePointId: jobRestorePointId,
                    touchedPaths: jobTouchedPaths,
                    skippedPaths: jobSkippedPaths,
                    restorable: jobRestorable,
                    summary: pendingEditPlan?.summary || (completedResult?.summary as string) || "Edit applied",
                    query: requestMeta?.query || lastEditPlanPromptRef.current || "",
                    currentPath: requestMeta?.currentPath || null,
                });
            }

            // Determine apply state using the backend contract.
            const backendApplyState = resolveApplyState(backendApplyResult);
            const applyState = resolveCompletedApplyStateWithWriteFallback(backendApplyResult, hasMeaningfulCompletedWrite);
            const applyRetryState = String((backendApplyResult as any)?.applyRetryState || "").trim().toLowerCase();
            const applyAttempts = Number((backendApplyResult as any)?.applyAttempts);
            const applyMaxAttempts = Number((backendApplyResult as any)?.applyMaxAttempts);
            const retrySuccessNotice =
                applyRetryState === "succeeded_after_retry" && Number.isFinite(applyAttempts) && applyAttempts > 1
                    ? `Applied after retry (${Math.floor(applyAttempts)} attempts).`
                    : null;
            // Prefer pendingEditPlan summary as userMessage fallback for success states.
            const applyResultForMsg = {
                ...(backendApplyResult as Record<string, unknown>),
                userMessage: (backendApplyResult as any).userMessage
                    || (applyState === "confirmed_success" || applyState === "restart_pending" || applyState === "restart_confirmed"
                        ? pendingEditPlan?.summary?.trim() || null
                        : null),
            };
            const applyMsg = buildApplyStateMessage(applyState, applyResultForMsg);

            if (backendApplyState !== applyState && applyState === "confirmed_success") {
                const contractPrompt = buildMissingApplyContractFulfillmentPrompt({
                    jobId: activeEditPlanJob.jobId || null,
                    requestId: activeEditPlanJob.requestId || null,
                    statusUrl: activeEditPlanJob.statusUrl || null,
                    summary: typeof (completedResult as any)?.summary === "string" ? (completedResult as any).summary : null,
                    diagnosis: typeof (completedResult as any)?.diagnosis === "string" ? (completedResult as any).diagnosis : null,
                    proposalFileCount: completedProposalFileCount,
                    proposalPaths: completedProposalFiles.map((file: any) => String(file?.path || "").trim()).filter(Boolean),
                });

                dispatchAiAgentEvent("edit_plan_apply_contract_missing", {
                    appId,
                    userId: user?.uid || null,
                    jobId: activeEditPlanJob.jobId || null,
                    requestId: activeEditPlanJob.requestId || null,
                    statusUrl: activeEditPlanJob.statusUrl || null,
                    proposalFileCount: completedProposalFileCount,
                });

                console.warn("[edit-plan] backend result.apply missing or legacy-shaped for completed write", {
                    jobId: activeEditPlanJob.jobId || null,
                    requestId: activeEditPlanJob.requestId || null,
                    statusUrl: activeEditPlanJob.statusUrl || null,
                    proposalFileCount: completedProposalFileCount,
                    proposalPaths: completedProposalFiles.map((file: any) => String(file?.path || "").trim()).filter(Boolean),
                    prompt: contractPrompt,
                });
            }

            switch (applyState) {
                case "confirmed_success": {
                    const pfc = (backendApplyResult as any).patchedFileCount;
                    const patchedChip = typeof pfc === "number" && pfc > 0 ? `${pfc} file${pfc !== 1 ? "s" : ""} patched` : null;
                    const contentBase = patchedChip ? `${applyMsg} (${patchedChip})` : applyMsg;
                    const content = retrySuccessNotice ? `${contentBase}\n${retrySuccessNotice}` : contentBase;
                    setEditPlanApplyError(null);
                    setEditPlanApplyStatusMessage(content);
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_apply_success_${Date.now()}`,
                            role: "assistant" as const,
                            content,
                            timestamp: new Date(),
                            type: "text" as const,
                            restorePointId: jobRestorePointId || undefined,
                        },
                    ]);
                    showRestorePointsCard("after_apply");
                    break;
                }
                case "restart_pending": {
                    const content = retrySuccessNotice ? `${applyMsg}\n${retrySuccessNotice}` : applyMsg;
                    setEditPlanApplyError(null);
                    setEditPlanApplyStatusMessage(content);
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_apply_restart_pending_${Date.now()}`,
                            role: "assistant" as const,
                            content,
                            timestamp: new Date(),
                            type: "text" as const,
                            restorePointId: jobRestorePointId || undefined,
                            editPlanRebuildPrompt: true,
                        },
                    ]);
                    showRestorePointsCard("after_apply");
                    break;
                }
                case "restart_confirmed": {
                    const content = retrySuccessNotice ? `${applyMsg}\n${retrySuccessNotice}` : applyMsg;
                    setEditPlanApplyError(null);
                    setEditPlanApplyStatusMessage(content);
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_apply_restart_confirmed_${Date.now()}`,
                            role: "assistant" as const,
                            content,
                            timestamp: new Date(),
                            type: "text" as const,
                            restorePointId: jobRestorePointId || undefined,
                        },
                    ]);
                    showRestorePointsCard("after_apply");
                    break;
                }
                case "uncertain": {
                    const recommendedAction = String((backendApplyResult as any)?.recommendedAction || "").trim().toLowerCase();
                    const retryable = (backendApplyResult as any)?.retryable === true || typeof (backendApplyResult as any)?.retryAfterSeconds === "number";
                    setEditPlanApplyError(null);
                    setEditPlanApplyStatusMessage(applyMsg);
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_apply_uncertain_${Date.now()}`,
                            role: "assistant" as const,
                            content: applyMsg,
                            timestamp: new Date(),
                            type: "text" as const,
                            restorePointId: jobRestorePointId || undefined,
                            editPlanRebuildPrompt: recommendedAction === "rebuild_preview" || Boolean((backendApplyResult as any)?.requiresRestart || (backendApplyResult as any)?.restartPending),
                            editPlanRetryPrompt: retryable ? (lastEditPlanPromptRef.current?.trim() || "Retry apply") : undefined,
                        },
                    ]);
                    // Show restore points if a restore point was created (partial write may have occurred).
                    if (jobRestorePointId) showRestorePointsCard("after_uncertain_apply");
                    break;
                }
                case "failed": {
                    const patchErrors: Array<{ path?: string | null; message?: string | null; code?: string | null }> =
                        Array.isArray((backendApplyResult as any).patchErrors) ? (backendApplyResult as any).patchErrors : [];
                    const machineError: string | null =
                        typeof (backendApplyResult as any).machineError === "string" ? (backendApplyResult as any).machineError : null;
                    const errorLines: string[] = [applyMsg];
                    if (machineError) errorLines.push(machineError);
                    if (patchErrors.length > 0) {
                        errorLines.push(`Patch errors:\n${patchErrors.map((e) => `- ${e.path || "?"}: ${e.message || e.code || "error"}`).join("\n")}`);
                    }
                    if (applyRetryState === "exhausted") {
                        if (Number.isFinite(applyAttempts) && Number.isFinite(applyMaxAttempts) && applyAttempts > 0 && applyMaxAttempts > 0) {
                            errorLines.push(`Failed after ${Math.floor(applyAttempts)}/${Math.floor(applyMaxAttempts)} apply attempts.`);
                        } else if (Number.isFinite(applyAttempts) && applyAttempts > 0) {
                            errorLines.push(`Failed after ${Math.floor(applyAttempts)} apply attempts.`);
                        }
                    }
                    const errorContent = errorLines.join("\n");
                    setEditPlanApplyError(errorContent);
                    setEditPlanApplyStatusMessage(applyMsg);
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_apply_failed_${Date.now()}`,
                            role: "assistant" as const,
                            content: errorContent,
                            timestamp: new Date(),
                            type: "text" as const,
                            restorePointId: jobRestorePointId || undefined,
                            editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry apply",
                            editPlanRetryCurrentPath: requestMeta?.currentPath || null,
                            editPlanRebuildPrompt: shouldSuggestRebuildFromFailure(String((backendApplyResult as any)?.code || ""), errorContent),
                        },
                    ]);
                    break;
                }
            }

            return;
        }

        if (hasMeaningfulCompletedWrite) {
            setEditPlanApplyLoaderMessage(null);
            void syncFilesFromServer({ applyToState: true }).catch(() => null);
            void fetchRestorePoints().catch(() => null);
            if (requestMeta?.preflightRestorePointId) {
                setLastRestorePointId(requestMeta.preflightRestorePointId);
            }

            const contractPrompt = buildMissingApplyContractFulfillmentPrompt({
                jobId: activeEditPlanJob.jobId || null,
                requestId: activeEditPlanJob.requestId || null,
                statusUrl: activeEditPlanJob.statusUrl || null,
                summary: typeof (completedResult as any)?.summary === "string" ? (completedResult as any).summary : null,
                diagnosis: typeof (completedResult as any)?.diagnosis === "string" ? (completedResult as any).diagnosis : null,
                proposalFileCount: completedProposalFileCount,
                proposalPaths: completedProposalFiles.map((file: any) => String(file?.path || "").trim()).filter(Boolean),
            });

            dispatchAiAgentEvent("edit_plan_apply_contract_missing", {
                appId,
                userId: user?.uid || null,
                jobId: activeEditPlanJob.jobId || null,
                requestId: activeEditPlanJob.requestId || null,
                statusUrl: activeEditPlanJob.statusUrl || null,
                proposalFileCount: completedProposalFileCount,
            });

            console.warn("[edit-plan] backend result.apply missing for completed write", {
                jobId: activeEditPlanJob.jobId || null,
                requestId: activeEditPlanJob.requestId || null,
                statusUrl: activeEditPlanJob.statusUrl || null,
                proposalFileCount: completedProposalFileCount,
                proposalPaths: completedProposalFiles.map((file: any) => String(file?.path || "").trim()).filter(Boolean),
                prompt: contractPrompt,
            });

            const recoveredSuccessContent = pendingEditPlan?.summary?.trim()
                || (completedResult as any)?.summary?.trim?.()
                || "Changes applied successfully.";
            setEditPlanApplyError(null);
            setEditPlanApplyStatusMessage(recoveredSuccessContent);
            setMessages((prev) => [
                ...prev,
                {
                    id: `edit_plan_apply_success_missing_contract_${Date.now()}`,
                    role: "assistant" as const,
                    content: recoveredSuccessContent,
                    timestamp: new Date(),
                    type: "text" as const,
                    restorePointId: requestMeta?.preflightRestorePointId || undefined,
                },
            ]);
            void showRestorePointsCard("after_apply_missing_contract");
            return;
        }

        // Do not call /api/v1/webcontainer/apply from the frontend in this flow.
        // Backend workers now own preview-machine apply and restart orchestration.
        if (!pendingEditPlan) return;
        if (pendingEditPlan.needsMoreContext || pendingEditPlan.autoApplyAllowed === false) return;
        if (!Array.isArray(pendingEditPlan.files) || pendingEditPlan.files.length === 0) return;

        // No user-facing message here: apply/restart ownership is server-side.
        return;
    }, [activeEditPlanJob, fetchRestorePoints, isApplyingEditPlan, pendingEditPlan, setLastRestorePointId, setMessages, showRestorePointsCard, surfaceEditPlanFailure, syncFilesFromServer]);

    // Scroll whenever the chat grows so new messages stay in view.
    useLayoutEffect(() => {
        scrollToBottom();
    }, [messages, scrollToBottom]);

    const renderedMessages = useMemo(() => {
        const suppressedTexts = [
            "preview restart failed or timed out. you can retry apply, or refresh/rebuild the preview.",
            "I created you a restore point above, so you can undo this change if needed.",
        ];
        const visibleMessages = messages
            .map((message, index) => ({ message, index }))
            .filter(({ message }) => !suppressedTexts.includes(String(message.content || "").trim().toLowerCase()))
            .sort((a, b) => {
                const aTime = a.message.timestamp instanceof Date ? a.message.timestamp.getTime() : new Date(a.message.timestamp).getTime();
                const bTime = b.message.timestamp instanceof Date ? b.message.timestamp.getTime() : new Date(b.message.timestamp).getTime();
                if (aTime !== bTime) return aTime - bTime;
                return a.index - b.index;
            })
            .map((entry) => entry.message);

        let assistantHasReplied = false;
        return [...visibleMessages]
            .reverse()
            .map((message) => {
                if (message.role === "assistant") {
                    assistantHasReplied = true;
                    return message;
                }
                return { ...message, acknowledged: assistantHasReplied };
            })
            .reverse();
    }, [messages]);

    const activeEditPlanProposal = activeEditPlanJob?.result?.proposal
        ?? activeEditPlanJob?.job?.result?.proposal
        ?? null;
    const activeEditPlanProposalFiles = Array.isArray(activeEditPlanProposal?.files) ? activeEditPlanProposal.files : [];
    const activeEditPlanProposalFileCount =
        typeof activeEditPlanProposal?.fileCount === "number" && Number.isFinite(activeEditPlanProposal.fileCount)
            ? activeEditPlanProposal.fileCount
            : activeEditPlanProposalFiles.length;
    const activeEditPlanLinesAdded =
        typeof activeEditPlanProposal?.totalEstimatedLinesAdded === "number" && Number.isFinite(activeEditPlanProposal.totalEstimatedLinesAdded)
            ? activeEditPlanProposal.totalEstimatedLinesAdded
            : null;
    const activeEditPlanLinesRemoved =
        typeof activeEditPlanProposal?.totalEstimatedLinesRemoved === "number" && Number.isFinite(activeEditPlanProposal.totalEstimatedLinesRemoved)
            ? activeEditPlanProposal.totalEstimatedLinesRemoved
            : null;
    const hasMeaningfulFileChangeData =
        activeEditPlanProposalFileCount > 0
        || (typeof activeEditPlanLinesAdded === "number" && activeEditPlanLinesAdded > 0)
        || (typeof activeEditPlanLinesRemoved === "number" && activeEditPlanLinesRemoved > 0)
        || activeEditPlanProposalFiles.some((file) => {
            const added = typeof file?.estimatedLinesAdded === "number" ? file.estimatedLinesAdded : 0;
            const removed = typeof file?.estimatedLinesRemoved === "number" ? file.estimatedLinesRemoved : 0;
            return added > 0 || removed > 0 || Boolean(String(file?.beforePreview || "").trim()) || Boolean(String(file?.afterPreview || "").trim());
        });
    const activeEditPlanStatus = String(activeEditPlanJob?.status || "").toLowerCase();
    const showFileChangesCardBubble = Boolean(
        activeEditPlanJob
        && activeEditPlanStatus === "completed"
        && activeEditPlanProposal
        && hasMeaningfulFileChangeData,
    )
        && !isLoading;
    const latestChatRestorePoint = getLatestChatRestorePoint(chatRestorePoints);
    const preferredChatRestorePoint = getPreferredOrLatestChatRestorePoint(chatRestorePoints, lastRestorePointId);

    const selectedRestorePoint = restorePoints.find((item) => item.id === selectedRestorePointId) ?? restorePoints[0] ?? null;

    const formatHistoryRelativeTime = useCallback((appliedAt: number): string => {
        const deltaMs = Math.max(0, Date.now() - Math.max(0, appliedAt || 0));
        const seconds = Math.floor(deltaMs / 1000);
        if (seconds < 45) return "just now";
        if (seconds < 120) return "1 min ago";
        if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
        if (seconds < 7200) return "1 hour ago";
        if (seconds < 86_400) return `${Math.floor(seconds / 3600)} hours ago`;
        return `${Math.floor(seconds / 86_400)} days ago`;
    }, []);

    const pushRestorePointToUndoStack = useCallback((restorePoint: EditHistoryRestorePoint) => {
        setEditHistory((prev) => ({
            ...prev,
            undoStack: [
                restorePoint,
                ...prev.undoStack.filter((entry) => entry.restorePointId !== restorePoint.restorePointId),
            ],
        }));
    }, []);

    const queueKeepUndoPrompt = useCallback((input: {
        restorePointId: string;
        touchedPaths?: string[] | null;
        skippedPaths?: string[] | null;
        restorable?: boolean | null;
        summary?: string | null;
        query?: string | null;
        currentPath?: string | null;
    }) => {
        const restorePointId = String(input.restorePointId || "").trim();
        if (!restorePointId) return;

        setKeepUndoError(null);

        const restorePoint: EditHistoryRestorePoint = {
            restorePointId,
            touchedPaths: Array.isArray(input.touchedPaths)
                ? Array.from(new Set(input.touchedPaths.map((path) => String(path || "").trim()).filter(Boolean)))
                : [],
            restorable: input.restorable !== false,
            summary: String(input.summary || "Edit applied").trim() || "Edit applied",
            appliedAt: Date.now(),
            query: String(input.query || "").trim(),
            currentPath: typeof input.currentPath === "string" && input.currentPath.trim() ? input.currentPath.trim() : null,
        };

        setKeepUndoPrompt({
            restorePoint,
            skippedPaths: Array.isArray(input.skippedPaths)
                ? Array.from(new Set(input.skippedPaths.map((path) => String(path || "").trim()).filter(Boolean)))
                : [],
            expiresAt: Date.now() + 60_000,
        });
    }, []);

    const getRestoreErrorMessage = useCallback((status: number, code: string | null | undefined, fallback: string): string => {
        const normalized = String(code || "").trim().toUpperCase();
        if (status === 404 || normalized === "RESTORE_POINT_NOT_FOUND") return "This restore point no longer exists.";
        if (status === 409 || normalized === "RESTORE_POINT_NOT_RESTORABLE") return "Undo unavailable — one or more files were too large to snapshot.";
        if (status === 401 || normalized === "UNAUTHORIZED") return "Your session expired. Please sign in again.";
        if (status >= 500 || normalized === "REVERT_FAILED") return "Could not restore files. Please try again.";
        return fallback || "Could not undo — try again.";
    }, []);

    const formatRestorePointCreatedAt = useCallback((value: any): string => {
        if (!value) return "Just now";
        if (typeof value?.toDate === "function") {
            const date = value.toDate();
            return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : "Just now";
        }
        if (typeof value?.seconds === "number") {
            const date = new Date(value.seconds * 1000);
            return Number.isNaN(date.getTime()) ? "Just now" : date.toLocaleString();
        }
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? "Just now" : date.toLocaleString();
    }, []);

    const isPersistableChatMessage = useCallback((message: Message) => {
        const id = String(message.id || "");
        return ![
            "edit_plan_status_",
            "mig_progress_",
            "staged_",
            "creating_project_",
            "supabase_oauth_popup_blocked_",
            "supabase_restart_",
            "project_created_",
            "create_error_",
        ].some((prefix) => id.startsWith(prefix));
    }, []);

    const saveTimerRef = useRef<number | null>(null);

    const buildChatPayload = useCallback((input: Message[]) => {
        // Keep a reasonable tail to prevent doc bloat.
        const tailMax = 120;
        const base = input
            .filter(isPersistableChatMessage)
            .filter(hasRenderableChatMessageContent)
            .slice(-tailMax)
            .map((m) => ({
                id: m.id,
                role: m.role,
                content: m.content,
                type: m.type,
                timestampMs: m.timestamp.getTime(),
                restorePointId: m.restorePointId ?? null,
                restoreActionLabel: m.restoreActionLabel ?? null,
                workspaceRestore: m.workspaceRestore ?? null,
                attachments: m.attachments || [],
                supabaseContinuationPrompt: m.supabaseContinuationPrompt ?? null,
                supabaseContinuationStatus: m.supabaseContinuationStatus ?? null,
                dbSetupPrompt: m.dbSetupPrompt ?? null,
                dbSetupStatus: m.dbSetupStatus ?? null,
                editPlanRetryPrompt: m.editPlanRetryPrompt ?? null,
                editPlanRetryCurrentPath: m.editPlanRetryCurrentPath ?? null,
                editPlanRebuildPrompt: m.editPlanRebuildPrompt ?? null,
                editPlanFailure: m.editPlanFailure ?? null,
                editPlanFailureCode: m.editPlanFailureCode ?? null,
                editPlanFailureJobId: m.editPlanFailureJobId ?? null,
                editPlanFailureRequestId: m.editPlanFailureRequestId ?? null,
                editPlanFailureHttpStatus: m.editPlanFailureHttpStatus ?? null,
                workspaceRepairPrompt: m.workspaceRepairPrompt ?? null,
                workspaceRepairContext: m.workspaceRepairContext ?? null,
                workspaceRepairStatus: m.workspaceRepairStatus ?? null,
                restorePointsCard: m.restorePointsCard ?? null,
                restorePointsCardReason: m.restorePointsCardReason ?? null,
                summaryFeedbackContext: m.summaryFeedbackContext ?? null,
            }));

        const encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
        const sizeBytes = (payload: any) => {
            const raw = JSON.stringify(payload);
            return encoder ? encoder.encode(raw).length : raw.length;
        };

        let payload = base;
        // Firestore doc limit is ~1MB. Keep a safe margin.
        const MAX_BYTES = 800_000;
        if (sizeBytes(payload) > MAX_BYTES) payload = base.slice(-60);
        if (sizeBytes(payload) > MAX_BYTES) payload = base.slice(-30);

        return payload;
    }, [isPersistableChatMessage]);

    const saveChatNow = useCallback(
        async (nextMessages: Message[]) => {
            if (!isHydrated) return;
            if (!initialLoadCompletedRef.current) return;
            if (!user?.uid || !appId) return;

            try {
                const payload = buildChatPayload(nextMessages);
                const raw = JSON.stringify(payload);

                // Skip writes if nothing changed since last successful save.
                if (lastSavedPayloadRef.current === raw) {
                    if (debugChatIo()) console.log("[AppBuilderEditorAgentChat] chat save skipped (unchanged)", { appId });
                    return;
                }

                await ensureSessionAndCsrf().catch(() => null);
                const headers = await withCsrfHeaders();
                const res = await fetchWithScopeRetry(
                    `/api/app-builder/${appId}/ai-chat`,
                    { method: "POST", headers, body: JSON.stringify({ messages: payload }) },
                    { retryLabel: "save ai chat now" },
                );
                if (!res.ok) {
                    throw new Error(`Chat save failed: ${res.status}`);
                }

                lastSavedPayloadRef.current = raw;
                if (debugChatIo()) console.log("[AppBuilderEditorAgentChat] chat saved", { appId, messages: payload.length });
            } catch (e) {
                console.warn("Failed to save chat history", e);
                if (debugChatIo()) {
                    console.log("[AppBuilderEditorAgentChat] chat save failed", {
                        appId,
                        uid: user?.uid || null,
                        path: `kloner_users/${user?.uid || "<no-uid>"}/kloner_apps/${appId}/ai_chat/default`,
                    });
                }
            }
        },
        [appId, buildChatPayload, debugChatIo, fetchWithScopeRetry, isHydrated, user?.uid, withCsrfHeaders],
    );

    const dismissMessage = useCallback(
        (messageId: string) => {
            if (!messageId) return;

            // Cancel pending debounce and persist immediately.
            if (saveTimerRef.current) {
                window.clearTimeout(saveTimerRef.current);
                saveTimerRef.current = null;
            }

            setMessages((prev) => {
                const next = prev.filter((m) => m.id !== messageId);
                void saveChatNow(next);
                return next;
            });
        },
        [saveChatNow],
    );

    const updateWorkspaceRestoreState = useCallback((messageId: string, workspaceRestore: WorkspaceRestoreState) => {
        if (!messageId) return;
        setMessages((prev) => {
            const next = prev.map((item) => item.id === messageId ? { ...item, workspaceRestore } : item);
            // Persist restore-state transitions immediately. The debounced chat
            // save can otherwise lose the Reapply state during a rerender or
            // before the user navigates away from the editor.
            void saveChatNow(next);
            return next;
        });
    }, [saveChatNow]);

    const updateWorkspaceRestoreProgress = useCallback((sourceMessageId: string, phase: "progress" | "success" | "failure", content: string, operationId: string) => {
        const progressId = `workspace_restore_${sourceMessageId}_${operationId}`;
        setMessages((prev) => {
            const existing = prev.some((item) => item.id === progressId);
            const next = existing
                ? prev.map((item) => item.id === progressId
                    ? { ...item, content, workspaceProgress: phase === "progress" }
                    : item)
                : [...prev, {
                    id: progressId,
                    role: "assistant" as const,
                    content,
                    timestamp: new Date(),
                    type: "text" as const,
                    workspaceProgress: phase === "progress",
                }];
            // Keep the final result in the conversation if the user leaves the editor.
            if (phase !== "progress") void saveChatNow(next);
            return next;
        });
    }, [saveChatNow]);

    const copyTextToClipboard = useCallback(async (text: string): Promise<boolean> => {
        const value = String(text || "").trim();
        if (!value) return false;

        try {
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(value);
                return true;
            }
            if (typeof document !== "undefined") {
                const textarea = document.createElement("textarea");
                textarea.value = value;
                textarea.setAttribute("readonly", "true");
                textarea.style.position = "fixed";
                textarea.style.opacity = "0";
                document.body.appendChild(textarea);
                textarea.focus();
                textarea.select();
                document.execCommand("copy");
                document.body.removeChild(textarea);
                return true;
            }
        } catch {
            return false;
        }

        return false;
    }, []);

    const copyMessageText = useCallback(
        async (message: Message) => {
            const text = String(message.content || "").trim();
            if (!text) return;

            const copied = await copyTextToClipboard(text);
            if (!copied) {
                void showAlert("Could not copy this message. Please copy it manually.", "Copy failed");
                return;
            }

            setCopiedMessageId(message.id);
            window.setTimeout(() => {
                setCopiedMessageId((current) => (current === message.id ? null : current));
            }, 1500);
        },
        [copyTextToClipboard, showAlert],
    );

    // Save chat history via server (debounced)
    useEffect(() => {
        if (!isHydrated) return;
        if (!initialLoadCompletedRef.current) return;
        if (!user?.uid || !appId) return;

        if (saveTimerRef.current) {
            window.clearTimeout(saveTimerRef.current);
        }

        saveTimerRef.current = window.setTimeout(async () => {
            try {
                const payload = buildChatPayload(messages);

                // Skip writes if nothing changed since last successful save.
                const raw = JSON.stringify(payload);
                if (lastSavedPayloadRef.current === raw) {
                    if (debugChatIo()) console.log("[AppBuilderEditorAgentChat] chat save skipped (unchanged)", { appId });
                    return;
                }

                await ensureSessionAndCsrf().catch(() => null);
                const headers = await withCsrfHeaders();
                const res = await fetchWithScopeRetry(
                    `/api/app-builder/${appId}/ai-chat`,
                    { method: "POST", headers, body: JSON.stringify({ messages: payload }) },
                    { retryLabel: "save ai chat debounced" },
                );
                if (!res.ok) {
                    throw new Error(`Chat save failed: ${res.status}`);
                }

                lastSavedPayloadRef.current = raw;
                if (debugChatIo()) console.log("[AppBuilderEditorAgentChat] chat saved", { appId, messages: payload.length });
            } catch (e) {
                // Non-fatal: chat still works, just won't persist.
                console.warn("Failed to save chat history", e);
                if (debugChatIo()) {
                    console.log("[AppBuilderEditorAgentChat] chat save failed", {
                        appId,
                        uid: user?.uid || null,
                        path: `kloner_users/${user?.uid || "<no-uid>"}/kloner_apps/${appId}/ai_chat/default`,
                    });
                }
            }
        }, 750);

        return () => {
            if (saveTimerRef.current) {
                window.clearTimeout(saveTimerRef.current);
                saveTimerRef.current = null;
            }
        };
    }, [appId, buildChatPayload, debugChatIo, fetchWithScopeRetry, isHydrated, messages, user?.uid, withCsrfHeaders]);

    useEffect(() => {
        if (!initialLoadCompletedRef.current) return;
        setMessages((prev) => {
            const next = prev.filter(hasRenderableChatMessageContent);
            return next.length === prev.length ? prev : next;
        });
    }, [messages]);

    const createCheckpoint = useCallback((description: string) => {
        const checkpointId = `checkpoint_${Date.now()}`;
        const checkpoint: Checkpoint = {
            id: checkpointId,
            timestamp: new Date(),
            description,
            files: Object.fromEntries(
                Object.entries(files).map(([path, file]) => [path, file.content])
            ),
        };
        setCheckpoints(prev => [...prev, checkpoint]);
        setCurrentCheckpoint(checkpointId);
    }, [files]);

    const applyStagedBundle = useCallback(async (bundleId: string, options?: { unsafe?: boolean }) => {
        const bundle = stagedBundles.find((entry) => entry.id === bundleId);
        if (!bundle) return;

        const restorePointId = await createRestorePointBeforeApply(
            bundle.label || "Apply staged edits",
            bundle.ops.map((op) => op.path),
        );

        if (!restorePointId) {
            setMessages((msgs) => [
                ...msgs,
                {
                    id: `staged_restore_failed_${Date.now()}`,
                    role: "assistant",
                    content:
                        "I couldn’t create a restore point for this change, so I stopped before applying the staged edits.",
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
            return;
        }

        setLastRestorePointId(restorePointId);
        void fetchRestorePoints();

        // Always create a local checkpoint right before applying.
        createCheckpoint(bundle.label || "Apply staged edits");

        const headers = await withCsrfHeaders();
        const applyResult = await applyEditPlanOps({ appId, ops: bundle.ops, code: null }, headers);
        if (!applyResult.ok) {
            setMessages((msgs) => [
                ...msgs,
                {
                    id: `staged_apply_failed_${Date.now()}`,
                    role: "assistant",
                    content: String(applyResult.error || "Failed to apply staged code changes."),
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
            return;
        }

        await syncFilesFromServer({ applyToState: true }).catch(() => null);

        if (bundle.needsRebuild) {
            await runPostMigrationRefreshPipeline();
        }

        // Clear linkage so the modal doesn't keep showing staged actions.
        setMessages((msgs) =>
            msgs.map((m) => (m.stagedBundleId === bundleId ? { ...m, stagedBundleId: undefined } : m))
        );

        // Emit a small chat note.
        setMessages((msgs) => [
            ...msgs,
            {
                id: `staged_applied_${Date.now()}`,
                role: "assistant",
                content: options?.unsafe
                    ? "Applied the staged code changes (without waiting for the database update). If something breaks, you can undo via the restore point/checkpoint."
                    : "Applied the staged code changes now that the database update is applied.",
                timestamp: new Date(),
                type: "text",
                restorePointId,
                restoreActionLabel: "Undo",
            },
        ]);

        setStagedBundles((prev) => prev.filter((b) => b.id !== bundleId));
    }, [appId, createCheckpoint, createRestorePointBeforeApply, fetchRestorePoints, runPostMigrationRefreshPipeline, stagedBundles, syncFilesFromServer, setLastRestorePointId, withCsrfHeaders]);

    const discardStagedBundle = useCallback((bundleId: string) => {
        setStagedBundles((prev) => prev.filter((b) => b.id !== bundleId));
        setMessages((msgs) => msgs.map((m) => (m.stagedBundleId === bundleId ? { ...m, stagedBundleId: undefined } : m)));
        setMessages((msgs) => [
            ...msgs,
            {
                id: `staged_discarded_${Date.now()}`,
                role: "assistant",
                content: "Discarded the staged code changes. Your app will keep using the last working version.",
                timestamp: new Date(),
                type: "text",
            },
        ]);
    }, []);

    const markMigrationApplied = useCallback((proposalId: string) => {
        setStagedBundles((prev) => {
            if (!proposalId) return prev;
            const next = prev.map((b) =>
                b.proposalIds.includes(proposalId)
                    ? { ...b, appliedProposalIds: { ...b.appliedProposalIds, [proposalId]: true } }
                    : b
            );

            // Auto-apply any bundle that is now fully satisfied.
            const ready = next.filter((b) => b.proposalIds.length > 0 && b.proposalIds.every((id) => b.appliedProposalIds[id]));
            if (ready.length === 0) return next;

            // Apply outside of this setter tick.
            queueMicrotask(() => {
                for (const b of ready) {
                    applyStagedBundle(b.id);
                }
            });

            // Keep bundles until applyStagedBundle removes them.
            return next;
        });
    }, [applyStagedBundle]);

    const buildMigrationRetryPrompt = useCallback(
        (relationName: string | null, errorCode: string | null): string => {
            const relationText = relationName ? `missing relation: ${relationName}` : "missing database relation";
            const codeText = errorCode ? ` (error code ${errorCode})` : "";
            return [
                "Regenerate the migration for the current schema and then prepare it for apply again.",
                `Previous apply failed due to ${relationText}${codeText}.`,
                "Re-check current schema first, then produce corrected SQL and matching app code updates.",
            ].join(" ");
        },
        [],
    );

    const parseMigrationApplyFailure = useCallback((payload: any): MigrationApplyFailure => {
        const errorCode =
            typeof payload?.errorCode === "string" && payload.errorCode.trim()
                ? payload.errorCode.trim().toUpperCase()
                : null;
        const relationName =
            typeof payload?.relationName === "string" && payload.relationName.trim()
                ? payload.relationName.trim()
                : null;
        const code = typeof payload?.code === "string" ? payload.code.trim().toUpperCase() : "";
        const canRegenerate =
            Boolean(payload?.canRegenerateMigration) ||
            code === "SUPABASE_RELATION_MISSING" ||
            errorCode === "42P01" ||
            Boolean(relationName);

        return {
            errorText:
                typeof payload?.error === "string" && payload.error.trim()
                    ? payload.error.trim()
                    : "Could not apply this database update.",
            errorCode,
            relationName,
            canRegenerate,
        };
    }, []);

    const formatMigrationFailureContent = useCallback((failure: MigrationApplyFailure): string => {
        const details: string[] = [];
        if (failure.relationName) {
            details.push(`Missing database item: ${failure.relationName}.`);
        }
        if (failure.errorCode) {
            details.push(`Error code: ${failure.errorCode}.`);
        }
        if (failure.canRegenerate) {
            details.push("Use Regenerate update to rebuild this for your current database.");
        }
        if (!details.length) {
            details.push(failure.errorText || "Please retry.");
        }
        return `Update failed. ${details.join(" ")}`;
    }, []);

    const shouldDedupeMigrationFailure = useCallback(
        (proposalId: string, failure: MigrationApplyFailure): boolean => {
            const key = `${proposalId}:${failure.errorCode || "none"}:${failure.relationName || "none"}`;
            const now = Date.now();
            const last = migrationFailureSeenAtRef.current[key] || 0;
            migrationFailureSeenAtRef.current[key] = now;
            return now - last < 60_000;
        },
        [],
    );

    const handleDatabaseConnect = useCallback((connection: DatabaseConnection) => {
        setDatabaseConnections(prev => [...prev.filter(c => c.id !== connection.id), connection]);
    }, []);

    const handleDatabaseDisconnect = useCallback((id: string) => {
        setDatabaseConnections(prev => prev.filter(c => c.id !== id));
    }, []);

    const enqueueSupabaseContinuationPrompt = useCallback((rawPrompt: string) => {
        const prompt = String(rawPrompt || "").replace(/\s+/g, " ").trim();
        if (!prompt) return;

        setMessages((prev) => {
            const exists = prev.some(
                (m) =>
                    m.supabaseContinuationStatus === "PENDING" &&
                    String(m.supabaseContinuationPrompt || "") === prompt,
            );
            if (exists) return prev;

            return [
                ...prev,
                {
                    id: `supabase_continue_${Date.now()}`,
                    role: "assistant",
                    content:
                        `Supabase is connected successfully.\n\nDo you want me to continue with your original request?\n\n“${prompt}”`,
                    timestamp: new Date(),
                    type: "text",
                    supabaseContinuationPrompt: prompt,
                    supabaseContinuationStatus: "PENDING",
                },
            ];
        });
    }, []);

    const enqueueDatabaseSetupChoicePrompt = useCallback((rawPrompt: string) => {
        const prompt = String(rawPrompt || "").replace(/\s+/g, " ").trim();
        if (!prompt) return;

        setMessages((prev) => {
            const exists = prev.some(
                (m) => m.dbSetupStatus === "PENDING" && String(m.dbSetupPrompt || "") === prompt,
            );
            if (exists) return prev;

            return [
                ...prev,
                {
                    id: `db_setup_choice_${Date.now()}`,
                    role: "assistant",
                    content:
                        "This request usually works best with a database. You can connect Supabase, or continue now with a basic version that skips database persistence.",
                    timestamp: new Date(),
                    type: "text",
                    dbSetupPrompt: prompt,
                    dbSetupStatus: "PENDING",
                },
            ];
        });
    }, []);

    const handleCreateSupabaseProject = useCallback(async () => {
        // Popups opened after an await are often blocked by browsers.
        // Open a blank tab/window synchronously (while we still have the click gesture),
        // then navigate it once we have the OAuth URL.
        let popup: Window | null = null;
        try {
            popup = window.open("about:blank", "_blank", "width=600,height=700");
        } catch {
            popup = null;
        }

        try {
            setShowSupabaseSetup(false);
            setMessages(prev => [...prev, {
                id: `creating_project_${Date.now()}`,
                role: "assistant",
                content: "🔄 **Creating your Supabase project...**\n\nRedirecting you to Supabase to authorize project creation. This will open in a new tab.",
                timestamp: new Date(),
                type: "text"
            }]);

            await ensureSessionAndCsrf().catch(() => null);
            const headers = await withCsrfHeaders();

            // Initiate OAuth flow
            const response = await fetch('/api/supabase/create-project', {
                method: 'POST',
                headers,
                credentials: "include",
                cache: "no-store",
                body: JSON.stringify({ appId }),
            });

            if (!response.ok) {
                const error = await response.json().catch(() => ({} as any));
                const message =
                    typeof error?.message === "string"
                        ? error.message
                        : response.status === 401 || response.status === 403
                            ? "Your session expired. Please refresh the page, log in again, and retry."
                            : "Supabase project creation isn’t configured yet. Ask the admin to set SUPABASE_CLIENT_ID + SUPABASE_CLIENT_SECRET, then retry.";
                throw new Error(message);
            }

            const { authUrl } = await response.json();

            // Navigate the already-opened popup if possible; otherwise fall back to a direct link.
            if (popup && !popup.closed) {
                try {
                    popup.location.href = authUrl;
                    popup.focus();
                } catch {
                    // If navigation is blocked for any reason, fall back to a direct link.
                    popup.close();
                    popup = null;
                }
            }

            if (!popup || popup.closed) {
                setMessages(prev => [...prev, {
                    id: `supabase_oauth_popup_blocked_${Date.now()}`,
                    role: "assistant",
                    content: `⚠️ **Your browser blocked the popup.**\n\nOpen this link to continue:\n${authUrl}\n\n(After approving, come back here and I’ll detect the connection.)`,
                    timestamp: new Date(),
                    type: "text"
                }]);
            }

            // Listen for the OAuth callback via window message or polling
            // We poll for completion and also listen for postMessage from the popup.
            let isDone = false;

            const rebuildPreviewAfterSupabase = async (): Promise<{ ok: boolean; error?: string }> => {
                try {
                    await ensureSessionAndCsrf().catch(() => null);
                    // Pull the latest files from Firestore so the rebuild starts with the updated `.env.local`.
                    await syncFilesFromServer({ applyToState: true }).catch(() => null);

                    if (typeof window !== "undefined") {
                        window.dispatchEvent(
                            new CustomEvent("kloner:preview-force-fresh", {
                                detail: { appId, reason: "supabase" },
                            }),
                        );
                    }

                    return { ok: true };
                } catch (e) {
                    const msg = e instanceof Error ? e.message : "Failed to start preview rebuild";
                    console.warn("Failed to start preview rebuild after Supabase connect", e);
                    return { ok: false, error: msg };
                }
            };

            const promptRestartAfterSupabase = async () => {
                const confirmed = await showConfirm(
                    "Database is connected.\n\nTo finish setup, we need to restart your environment. This can take a minute or two. Restart now?",
                    "Restart Required",
                );

                if (!confirmed) {
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `supabase_restart_skipped_${Date.now()}`,
                            role: "assistant",
                            content:
                                "⚠️ **Supabase is connected, but your preview is still running with the old env vars.**\n\nWhen you’re ready, click **Rebuild app** so it restarts on a fresh machine and loads the new `.env.local` values.",
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);
                    return;
                }

                setMessages((prev) => [
                    ...prev,
                    {
                        id: `supabase_restart_start_${Date.now()}`,
                        role: "assistant",
                        content: "🧱 Rebuilding preview from scratch so your new database can take effect…",
                        timestamp: new Date(),
                        type: "text",
                    },
                ]);

                const result = await rebuildPreviewAfterSupabase();
                if (!result.ok) {
                    await showAlert(
                        `Supabase is connected, but starting a fresh rebuild failed.\n\n${result.error || "unknown_error"}\n\nTry clicking **Rebuild app** in the editor header.`,
                        "Rebuild failed",
                    );

                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `supabase_restart_failed_${Date.now()}`,
                            role: "assistant",
                            content:
                                `❌ **Couldn’t start a fresh rebuild automatically.**\n\n${result.error || "unknown_error"}\n\nClick **Rebuild app** to restart on a fresh machine and load the Supabase env vars.`,
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);
                    return;
                }

                setMessages((prev) => [
                    ...prev,
                    {
                        id: `supabase_restart_ok_${Date.now()}`,
                        role: "assistant",
                        content: "✅ Rebuild started. You should see the preview reload; once it’s back up, your database should be fully connected and receive for your next request.",
                        timestamp: new Date(),
                        type: "text",
                    },
                ]);
            };

            const onMessage = async (event: MessageEvent) => {
                try {
                    if (event.origin !== window.location.origin) return;
                    const data: any = event.data;
                    if (!data || data.type !== "kloner:supabase-oauth-result") return;

                    isDone = true;
                    clearInterval(checkCompletion);
                    window.removeEventListener("message", onMessage);

                    if (data.ok) {
                        setMessages(prev => [...prev, {
                            id: `project_created_${Date.now()}`,
                            role: "assistant",
                            content: "✅ **Supabase project created successfully!**\n\nYour new database is ready. I’ve connected it and you can start asking for schema changes safely (propose → confirm → apply).",
                            timestamp: new Date(),
                            type: "text"
                        }]);

                        await promptRestartAfterSupabase();
                        if (pendingSupabaseFollowupPrompt) {
                            enqueueSupabaseContinuationPrompt(pendingSupabaseFollowupPrompt);
                            setPendingSupabaseFollowupPrompt(null);
                        }
                    } else {
                        const details = typeof data.details === "string" ? data.details : "Supabase setup failed";
                        setMessages(prev => [...prev, {
                            id: `create_error_${Date.now()}`,
                            role: "assistant",
                            content: `❌ **Supabase setup failed**\n\n${details}`,
                            timestamp: new Date(),
                            type: "text"
                        }]);
                    }
                } catch {
                    // ignore
                }
            };

            window.addEventListener("message", onMessage);

            const checkCompletion = setInterval(async () => {
                try {
                    const statusResponse = await fetch(`/api/supabase/project-status?appId=${encodeURIComponent(appId)}`, {
                        method: 'GET',
                        credentials: "include",
                        cache: "no-store",
                    });

                    if (statusResponse.ok) {
                        const status = await statusResponse.json();
                        if (status.completed && status.ok === false) {
                            isDone = true;
                            clearInterval(checkCompletion);
                            window.removeEventListener("message", onMessage);
                            setMessages(prev => [...prev, {
                                id: `create_error_${Date.now()}`,
                                role: "assistant",
                                content: `❌ **Supabase setup failed**\n\n${typeof status.error === "string" ? status.error : "Unknown error"}`,
                                timestamp: new Date(),
                                type: "text"
                            }]);
                            return;
                        }
                        if (status.completed) {
                            isDone = true;
                            clearInterval(checkCompletion);
                            window.removeEventListener("message", onMessage);
                            setMessages(prev => [...prev, {
                                id: `project_created_${Date.now()}`,
                                role: "assistant",
                                content: "**Project created successfully!**\n\nEverything is ready to use. Your new system is set up and connected so I can help you manage it automatically.\n\n**What’s ready for you:**\n- A secure place to store your data\n- User access and sign-in support\n- Ready to start adding information\n\nYou can now ask me to add information, organize it, or help with anything you want to build!",
                                timestamp: new Date(),
                                type: "text"
                            }]);

                            await promptRestartAfterSupabase();
                            if (pendingSupabaseFollowupPrompt) {
                                enqueueSupabaseContinuationPrompt(pendingSupabaseFollowupPrompt);
                                setPendingSupabaseFollowupPrompt(null);
                            }
                        }
                    }
                } catch (error) {
                    // Continue polling
                }
            }, 5000); // Check every 5 seconds

            // Stop polling after 5 minutes
            setTimeout(() => {
                if (isDone) return;
                clearInterval(checkCompletion);
                window.removeEventListener("message", onMessage);
            }, 5 * 60 * 1000);

        } catch (error) {
            if (popup && !popup.closed) {
                try {
                    popup.close();
                } catch {
                    // ignore
                }
            }
            console.error('Failed to create Supabase project:', error);
            setMessages(prev => [...prev, {
                id: `create_error_${Date.now()}`,
                role: "assistant",
                content: `❌ **Project creation failed**\n\n${error instanceof Error ? error.message : 'Unknown error occurred'}\n\nPlease try again or create a project manually at [supabase.com](https://supabase.com).`,
                timestamp: new Date(),
                type: "text"
            }]);
        }
    }, [appId, enqueueSupabaseContinuationPrompt, pendingSupabaseFollowupPrompt, showAlert, showConfirm, withCsrfHeaders]);

    const handleConnectExistingSupabaseProject = useCallback(async () => {
        try {
            if (!user?.uid) throw new Error("Not signed in");

            const projectRef = existingSupabaseProjectRef.trim();
            const anonKey = existingSupabaseAnonKey.trim();
            const serviceRoleKey = existingSupabaseServiceRoleKey.trim();

            if (!projectRef) throw new Error("Please enter your Project Reference ID (or Supabase URL).");
            if (!anonKey) throw new Error("Please enter your Supabase anon key.");

            const headers = await withCsrfHeaders();

            const response = await fetch("/api/supabase/connect-existing", {
                method: "POST",
                headers,
                credentials: "include",
                cache: "no-store",
                body: JSON.stringify({
                    projectRef,
                    anonKey,
                    serviceRoleKey: serviceRoleKey || null,
                    // Bind to this specific Kloner app (1:1 guarantee).
                    appId: appId || undefined,
                }),
            });

            const data = await response.json().catch(() => ({} as any));
            if (!response.ok || !data?.ok) {
                throw new Error(data?.error || `Failed to connect (HTTP ${response.status})`);
            }

            setShowSupabaseSetup(false);
            setShowSupabaseAdvanced(false);
            setExistingSupabaseProjectRef("");
            setExistingSupabaseAnonKey("");
            setExistingSupabaseServiceRoleKey("");

            setMessages((prev) => [
                ...prev,
                {
                    id: `supabase_connected_existing_${Date.now()}`,
                    role: "assistant",
                    content:
                        "✅ **Supabase connected**\n\nI saved your existing Supabase project connection.\n\nNote: manual connections don’t support one-click migrations via the Supabase Platform API. If you want the safe propose→confirm→apply DB workflow, use **Create New Supabase Project** (OAuth).",
                    timestamp: new Date(),
                    type: "text",
                },
            ]);

            if (pendingSupabaseFollowupPrompt) {
                enqueueSupabaseContinuationPrompt(pendingSupabaseFollowupPrompt);
                setPendingSupabaseFollowupPrompt(null);
            }
        } catch (error) {
            console.error("Failed to connect existing Supabase project:", error);
            setMessages((prev) => [
                ...prev,
                {
                    id: `supabase_existing_connect_error_${Date.now()}`,
                    role: "assistant",
                    content: `❌ **Couldn’t connect Supabase**\n\n${error instanceof Error ? error.message : "Unknown error"}`,
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
        }
    }, [enqueueSupabaseContinuationPrompt, existingSupabaseAnonKey, existingSupabaseProjectRef, existingSupabaseServiceRoleKey, pendingSupabaseFollowupPrompt, user?.uid, withCsrfHeaders]);

    const applyRestorePoint = useCallback(async (
        restoreId: string,
        options?: {
            statusMessage?: string;
            redoQuery?: string | null;
            redoCurrentPath?: string | null;
            rollbackToCheckpoint?: boolean;
        },
    ): Promise<{ ok: boolean; errorMessage?: string }> => {
        if (!restoreId || isRestoreBusy) return { ok: false, errorMessage: "Could not undo — try again." };
        if (!canRevertTimelineCheckpoint({ isLoading, activeJobStatus: activeEditPlanJob?.status })) {
            const errorMessage = "Wait for the current AI update to finish before reverting. Reverting now could be overwritten when it applies.";
            setMessages(prev => [...prev, { id: `restore_blocked_${Date.now()}`, role: "assistant", content: errorMessage, timestamp: new Date(), type: "text" }]);
            return { ok: false, errorMessage };
        }
        setIsRestoreBusy(true);

        const previousFiles: { [path: string]: { content: string; lastModified: number } } = {};
        for (const [p, v] of Object.entries(files || {})) {
            if (v && typeof v.content === "string" && typeof v.lastModified === "number") {
                previousFiles[p] = { content: v.content, lastModified: v.lastModified };
            }
        }

        try {
            const headers = await withCsrfHeaders();
            const idToken = await user?.getIdToken?.().catch(() => null);
            if (idToken) {
                headers.Authorization = `Bearer ${idToken}`;
            }

            // The app-builder apply route is the one real entry point: it
            // forwards workspace (V3/manual) points to the backend revert
            // and applies legacy points itself. The old first call to
            // /api/v1/app-embeddings/restore-points/:id/revert had no route
            // anywhere and always burned a 404 through the Firebase
            // fallback rewrite before this call ran.
            const res = await fetchWithScopeRetry(
                `/api/app-builder/${appId}/restore-points/${encodeURIComponent(restoreId)}/apply`,
                { method: "POST", headers, body: JSON.stringify(options?.rollbackToCheckpoint ? { rollbackToCheckpoint: true } : {}) },
                { retryLabel: "apply restore point" }
            );
            const data = await res.json().catch(() => null);

            if (!res.ok || !data?.ok) {
                const normalizedError = getRestoreErrorMessage(
                    res.status,
                    typeof data?.code === "string" ? data.code : null,
                    typeof data?.error === "string" ? data.error : "Could not undo — try again.",
                );
                throw new Error(normalizedError);
            }

            const newId = typeof data?.newRestorePointId === "string"
                ? data.newRestorePointId
                : typeof data?.inverseRestorePointId === "string"
                    ? data.inverseRestorePointId
                : typeof data?.restorePointId === "string"
                    ? data.restorePointId
                    : null;
            if (!newId) {
                // Both apply paths return the inverse restore point id on a
                // real apply. An ok without one is not proof anything was
                // restored; surface it instead of a false success toast.
                throw new Error("Restore could not be confirmed. Your project was not changed; please try again.");
            }
            setLastRestorePointId(newId);

            setEditHistory((prev) => {
                const nextUndoStack = prev.undoStack.filter((entry) => entry.restorePointId !== restoreId);
                const redoQuery = String(options?.redoQuery || "").trim();
                const nextRedoQueue = redoQuery
                    ? [{ query: redoQuery, currentPath: options?.redoCurrentPath || null }, ...prev.redoQueue]
                    : prev.redoQueue;

                return {
                    undoStack: nextUndoStack,
                    redoQueue: nextRedoQueue,
                };
            });
            setKeepUndoPrompt((prev) => (prev?.restorePoint.restorePointId === restoreId ? null : prev));
            setKeepUndoError(null);
            setHistoryToast("Edit undone. Your project has been restored.");

            setMessages(prev => [
                ...prev,
                {
                    id: `restore_${Date.now()}`,
                    role: "assistant",
                    content: options?.statusMessage || "Edit undone. Your project has been restored.",
                    timestamp: new Date(),
                    type: "text",
                    restorePointId: newId || undefined,
                    restoreActionLabel: newId ? "Redo" : undefined,
                },
            ]);

            const restoredFiles = await syncFilesFromServer({ applyToState: false });
            if (!restoredFiles) {
                throw new Error("Restore applied, but failed to fetch restored files.");
            }

            // Important ordering:
            // 1) Let the editor suppress its normal onFilesReplace auto-apply.
            // 2) Apply an explicit diff to the running webcontainer.
            // 3) Then replace editor state with restored files.
            try {
                await onRestoreApplied?.({ previousFiles, restoredFiles });
            } catch (e) {
                console.error("onRestoreApplied failed", e);
            }

            if (onFilesReplace) onFilesReplace(restoredFiles);

            // Explicit post-undo rehydrate to pick up any delayed backend writes
            // and keep index html style entry files aligned with server state.
            await syncFilesFromServer({ applyToState: true }).catch(() => null);

            // The editor will reconcile the restored files in place. Do not force a rebuild.
            requestPreviewForceFresh({ appId, reason: "restore-point-revert" });

            if (data?.requiresRestart) {
                setEditPlanApplyStatusMessage("Restore applied. Preview restart is required.");
            }

            await fetchRestorePoints();
            return { ok: true };
        } catch (err) {
            console.error("Apply restore point failed", err);
            const errorMessage = String((err as any)?.message || "Could not undo — try again.");
            setMessages(prev => [
                ...prev,
                {
                    id: `restore_err_${Date.now()}`,
                    role: "assistant",
                    content: errorMessage,
                    timestamp: new Date(),
                    type: "text",
                },
            ]);
            return { ok: false, errorMessage };
        } finally {
            setIsRestoreBusy(false);
        }
    }, [activeEditPlanJob?.status, appId, fetchRestorePoints, fetchWithScopeRetry, files, getRestoreErrorMessage, isLoading, isRestoreBusy, onFilesReplace, onRestoreApplied, syncFilesFromServer, user?.getIdToken, withCsrfHeaders]);

    const getStatusMessageForAction = useCallback((label?: string) => {
        const v = (label || "").toLowerCase();
        if (v === "undo") return "Undid change";
        if (v === "redo") return "Redid change";
        return "Applied restore point";
    }, []);

    const keepRestorePoint = useCallback(async (restoreId: string) => {
        if (!restoreId || isRestoreBusy) return;
        setIsRestoreBusy(true);
        try {
            const headers = await withCsrfHeaders();
            const res = await fetchWithScopeRetry(
                `/api/app-builder/${appId}/restore-points/${restoreId}/keep`,
                { method: "POST", headers, body: JSON.stringify({}) },
                { retryLabel: "keep restore point" }
            );
            if (!res.ok) throw new Error("Failed to keep restore point");
            await fetchRestorePoints();
        } catch (err) {
            console.error("Keep restore point failed", err);
        } finally {
            setIsRestoreBusy(false);
        }
    }, [appId, fetchRestorePoints, fetchWithScopeRetry, isRestoreBusy, withCsrfHeaders]);

    const createManualRestorePoint = useCallback(async () => {
        if (isRestoreBusy) return;
        setIsRestoreBusy(true);
        try {
            const headers = await withCsrfHeaders();
            const res = await fetchWithScopeRetry(
                `/api/app-builder/${appId}/restore-points`,
                { method: "POST", headers, body: JSON.stringify({ label: "Manual restore point" }) },
                { retryLabel: "create restore point" }
            );
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.ok) throw new Error(data?.error || "Failed to create restore point");
            const rid = typeof data?.restorePointId === "string" ? data.restorePointId : null;
            if (rid) setLastRestorePointId(rid);

            setMessages(prev => [
                ...prev,
                {
                    id: `manual_restore_${Date.now()}`,
                    role: "assistant",
                    content: "Saved a restore point.",
                    timestamp: new Date(),
                    type: "text",
                    restorePointId: rid || undefined,
                    restoreActionLabel: "Undo",
                },
            ]);

            await fetchRestorePoints();
        } catch (err) {
            console.error("Create restore point failed", err);
        } finally {
            setIsRestoreBusy(false);
        }
    }, [appId, fetchRestorePoints, fetchWithScopeRetry, isRestoreBusy, withCsrfHeaders]);

    const keepCurrentEdit = useCallback(() => {
        if (!keepUndoPrompt) return;
        pushRestorePointToUndoStack(keepUndoPrompt.restorePoint);
        setKeepUndoPrompt(null);
        setKeepUndoError(null);
    }, [keepUndoPrompt, pushRestorePointToUndoStack]);

    const undoCurrentEdit = useCallback(async () => {
        if (!keepUndoPrompt) return;
        if (!keepUndoPrompt.restorePoint.restorable) {
            setKeepUndoError("Undo unavailable — one or more files were too large to snapshot.");
            return;
        }
        setKeepUndoError(null);

        const result = await applyRestorePoint(keepUndoPrompt.restorePoint.restorePointId, {
            statusMessage: "Edit undone. Your project has been restored.",
            redoQuery: keepUndoPrompt.restorePoint.query,
            redoCurrentPath: keepUndoPrompt.restorePoint.currentPath,
        });

        if (result.ok) {
            setKeepUndoPrompt(null);
            return;
        }

        setKeepUndoError(result.errorMessage || "Could not undo — try again.");
    }, [applyRestorePoint, keepUndoPrompt]);

    const redoLastUndo = useCallback(async () => {
        if (isLoading) return;
        const item = editHistory.redoQueue[0];
        if (!item || !String(item.query || "").trim()) return;

        setEditHistory((prev) => ({
            ...prev,
            redoQueue: prev.redoQueue.slice(1),
        }));
        setHistoryToast("Redo queued. Re-running the previous edit request.");

        await sendMessage({
            forcedInput: item.query,
            forcedCurrentPath: item.currentPath,
        });
    }, [editHistory.redoQueue, isLoading]);

    const undoLastChange = useCallback(() => {
        if (lastRestorePointId) {
            void applyRestorePoint(lastRestorePointId, {
                statusMessage: "Undid last change",
                redoQuery: lastEditPlanPromptRef.current || "",
                redoCurrentPath: currentFile || null,
            });
            return;
        }
        if (checkpoints.length > 1) {
            const lastCheckpoint = checkpoints[checkpoints.length - 2];
            setCurrentCheckpoint(lastCheckpoint.id);
            Object.entries(lastCheckpoint.files).forEach(([path, content]) => {
                onFileEdit(path, content);
            });
            setCheckpoints(prev => prev.slice(0, -1));
        }
    }, [applyRestorePoint, checkpoints, currentFile, lastRestorePointId, onFileEdit]);

    const commitV3TerminalMessage = useCallback((message: Record<string, any>) => {
        const content = String(message.content || '').trim();
        const nextBubbleId = String(message.id || `v3_message_${Date.now()}`);
        // V3 is intentionally a conversational timeline: a stage update is a
        // new assistant message, not an in-place replacement of prior progress.
        // Keep the refs aligned so the status effect does not immediately
        // duplicate this terminal/background message on its next render.
        editPlanStatusMessageIdRef.current = nextBubbleId;
        editPlanStatusMessageTextRef.current = content;
        setEditPlanStatusMessageId(nextBubbleId);
        setMessages((prev) => {
            if (prev.some((item) => item.id === nextBubbleId)) return prev;
            return [...prev, { ...message, content, id: nextBubbleId, role: 'assistant', timestamp: new Date(), type: 'text' }];
        });
    }, []);

    const refreshV3Preview = useCallback(async (revision: string) => {
        // Ask the preview to reload as soon as the backend confirms the update.
        // Fetching the editor's full file list can be slow for larger projects,
        // so keep that sync from delaying the visible preview refresh.
        requestWorkspacePreviewRefresh(appId, revision);
        const response = await fetch(`/api/app-builder/${encodeURIComponent(appId)}/files`, {
            credentials: "include",
            cache: "no-store",
        }).catch(() => null);
        if (!response?.ok) return;
        const json = await response.json().catch(() => null);
        if (json?.files) onFilesReplace?.(json.files);
    }, [appId, onFilesReplace]);

    const restoreV3Change = useCallback(async (pointId: string): Promise<string> => {
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 8; attempt += 1) {
            const response = await revertWorkspaceAutonomyAgentV3(appId, pointId, await withCsrfHeaders());
            const result = response.data;
            if (response.ok && result?.ok === true && typeof result.inverseRestorePointId === "string") {
                // The backend has already verified the restored preview. Start
                // the iframe and file-list refresh immediately without making
                // the chat wait for the larger file-list request to finish.
                void refreshV3Preview(`restore:${pointId}`).catch(() => {});
                return result.inverseRestorePointId;
            }
            lastError = Object.assign(new Error(String(result?.error || response.error || "Undo could not be confirmed.")), {
                code: result?.code || response.code,
                requestId: result?.requestId || response.requestId,
                status: response.status,
            });

            // Restore requests are idempotent: the server replays a completed
            // restore point, and an incomplete restore can safely be applied
            // again. Retry timeouts, server errors, and an in-flight lease.
            const retryable = response.status === 0 || response.status >= 500 || response.status === 504
                || (result?.code || response.code) === "RESTORE_IN_PROGRESS"
                || (result?.code || response.code) === "RESTORE_PREVIEW_FAILED";
            const retryLimit = (result?.code || response.code) === "RESTORE_PREVIEW_FAILED" ? 3 : 8;
            if (!retryable || attempt + 1 >= retryLimit) break;
            await new Promise((resolve) => window.setTimeout(resolve, Math.min(10_000, 1800 * (attempt + 1))));
        }
        throw lastError instanceof Error ? lastError : new Error("Undo could not be confirmed.");
    }, [appId, refreshV3Preview, withCsrfHeaders]);

    const runWorkspaceAutonomyAgentV3 = useCallback(async (params: { query: string; requestIntent?: AppBuilderChatMode; currentPath: string | null; responseLanguage?: AgentLanguage; repairContext?: WorkspaceAutonomyRepairContext | null; conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>; attachments?: AgentImageAttachment[]; paletteChangeId?: string }) => {
        v3ActiveJobRef.current = null;
        const requestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `v3_${Date.now()}`;
        const runToken = `${requestId}:${Date.now()}`;
        v3RunTokenRef.current = runToken;
        const isCurrentRun = () => v3RunTokenRef.current === runToken;
        const headers = await withCsrfHeaders();
        await bootstrapAppScope();
        const requestAgent = () => fetchWorkspaceAutonomyAgentV3(
            {
                appId,
                query: params.query,
                responseLanguage: params.responseLanguage || "en",
                currentPath: params.currentPath,
                repairContext: params.repairContext || null,
                conversationHistory: params.conversationHistory || [],
                attachments: params.attachments || [],
                paletteChangeId: params.paletteChangeId,
            },
            { ...headers, "x-request-id": requestId, "x-client-request-id": requestId },
        );
        const recovery = await requestWithAppScopeRecovery(requestAgent, bootstrapAppScope);
        const queued = recovery.result;
        if (recovery.attemptedRecovery) {
            dispatchAiAgentEvent("app_scope_recovery", {
                appId,
                userId: user?.uid || null,
                retryLabel: "workspace agent request",
                scopeRecovered: recovery.recovered,
                phase: "v3_request_recover",
            });
        }
        if (queued.status === 403 && ["MISSING_APP_SCOPE", "INVALID_APP_SCOPE"].includes(String(queued.code || "").toUpperCase())) {
            throw new Error("I couldn't reconnect this project session, so I didn't start the requested change. Click Refresh to reconnect the editor, then send it again.");
        }
        if (!queued.ok || !queued.data) {
            // [F] Keep the backend's error code on the thrown error, but
            // only when the message is the backend's own text, so the
            // catch below can show it instead of the generic line.
            const startError = new Error(queued.error || "Workspace Autonomy V3 could not start.");
            if (queued.code === "WORKSPACE_AUTONOMY_V3_NO_CHANGES" && queued.error && queued.error !== "Request failed") {
                (startError as Error & { code?: string }).code = queued.code;
            }
            throw startError;
        }

        const statusUrl = queued.data.statusUrl || queued.data.job?.statusUrl;
        if (!statusUrl) throw new Error("Workspace Autonomy V3 did not return a job status URL.");

        const setV3Job = (raw: unknown) => {
            if (!isCurrentRun()) return null;
            const normalized = normalizeEmbeddingEditPlanJobStatus(raw);
            const v3Job = { ...normalized, agentMode: "workspace_autonomy_v3", requestIntent: params.requestIntent || "auto" } as AppEmbeddingEditPlanJobStatus;
            v3ActiveJobRef.current = v3Job;
            setActiveEditPlanJob(v3Job);
            return v3Job;
        };

        setV3Job(queued.data);
        v3PollerJobKeyRef.current = workspaceV3JobKey(normalizeEmbeddingEditPlanJobStatus(queued.data)) || statusUrl;
        const startedAt = Date.now();
        let runtimeVerificationPreviewRefreshes = 0;
        let statusReadFailures = 0;
        // A restart can take up to 60s and the bounded project health command
        // can take up to 120s. Keep the execution window above that sum. A
        // temporary failure to read progress must not be treated as a failed edit.
        const pollUntilTerminal = async () => {
            while (Date.now() - startedAt < 900_000) {
                if (!isCurrentRun()) return;
                const pollToken = await user?.getIdToken?.().catch(() => null);
                const snapshot = await fetchEmbeddingEditPlanJobStatus(statusUrl, pollToken ? { Authorization: `Bearer ${pollToken}` } : {});
                if (!snapshot.ok || !snapshot.data) {
                    statusReadFailures += 1;
                    const currentJob = v3ActiveJobRef.current;
                    if (currentJob && String(currentJob.stage || "").toLowerCase() !== "checking_progress") {
                        setV3Job({ ...currentJob, stage: "checking_progress" });
                    }
                    // A missed progress check does not mean the edit failed.
                    // Keep the pending state and retry with a short backoff.
                    const retryDelayMs = Math.min(15_000, 3_000 * (2 ** Math.min(statusReadFailures - 1, 2)));
                    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
                    continue;
                }
                statusReadFailures = 0;

                const job = setV3Job(snapshot.data);
                if (!job) return;
                const status = String(job.status || "queued").toLowerCase();
                const verificationStage = String(job.stage || "").toLowerCase();
                const shouldRefreshForVerification = (verificationStage === "runtime_verification" && runtimeVerificationPreviewRefreshes === 0)
                    || (verificationStage === "runtime_verification_retry" && runtimeVerificationPreviewRefreshes === 1);
                if (shouldRefreshForVerification) {
                    // Reload once after each applied repair so the backend can
                    // collect fresh, unblocked evidence for that exact revision.
                    runtimeVerificationPreviewRefreshes += 1;
                    void refreshV3Preview(`runtime-verification:${runtimeVerificationPreviewRefreshes}:${job.jobId || requestId}`).catch(() => {});
                }
                if (isEditPlanJobTerminalStatus(status)) {
                    const rawJob = snapshot.data as any;
                    const terminalResult = rawJob?.result || rawJob?.job?.result;
                    if (typeof terminalResult?.billing?.remaining === "number") setAiCreditsRemaining(terminalResult.billing.remaining);
                    if (status === "expired") {
                        commitV3TerminalMessage({
                            id: `v3_expired_${job.jobId || Date.now()}`,
                            content: "I couldn’t get started this time, so no changes were made. Please send your request again.",
                            editPlanRetryPrompt: lastEditPlanPromptRef.current?.trim() || "Retry change",
                        });
                        return;
                    }
                    if (status !== "completed") {
                    const failedResult = rawJob?.result || rawJob?.job?.result || null;
                    const failedFiles = Array.isArray(failedResult?.changedFiles) ? failedResult.changedFiles : [];
                    const failedPreview = failedResult?.preview && typeof failedResult.preview === "object" ? failedResult.preview : null;
                    const failedPreviewAttempts = Array.isArray(failedPreview?.applyAttempts) ? failedPreview.applyAttempts.length : 0;
                    const failedPreviewCode = String(failedPreview?.applyFailureCode || (failedPreview?.ok === false && failedPreview?.code !== failedPreview?.previewCode ? failedPreview?.code : "") || "").trim();
                    const failedPreviewDiagnostic = failedPreview?.ok === false
                        ? `Preview apply failed${failedPreviewCode ? ` (${failedPreviewCode})` : ""}${failedPreviewAttempts ? ` after ${failedPreviewAttempts} attempt${failedPreviewAttempts === 1 ? "" : "s"}` : ""}: ${String(failedPreview.error || "The preview machine did not return an error detail.")}`
                        : "";
                    const failedDetail = failedPreviewDiagnostic || failedPreview?.error || failedResult?.health?.error || failedResult?.restart?.error || "";
                    const failedHealth = failedResult?.health && typeof failedResult.health === "object"
                        ? failedResult.health
                        : null;
                    const terminalRuntimeVerificationFailed = /^PREVIEW_RUNTIME_(?:VERIFICATION|EVIDENCE)_/.test(String(failedResult?.code || ''));
                    if (failedFiles.length > 0 && (runtimeVerificationPreviewRefreshes === 0 || terminalRuntimeVerificationFailed)) {
                        // Card 131: after a repair that still leaves the preview
                        // blank, reload once more so the settled preview is
                        // re-probed instead of staying blank with no fresh check.
                        await refreshV3Preview(`saved-failure:${job.jobId || requestId}`).catch(() => {});
                    }
                    if (failedHealth && failedHealth.ok === false) {
                        const repairContext: WorkspaceAutonomyRepairContext = {
                            code: typeof failedHealth.code === "string" ? failedHealth.code : "HEALTH_CHECK_FAILED",
                            message: failedPreviewDiagnostic || (typeof failedHealth.error === "string" ? failedHealth.error : failedDetail),
                            command: typeof failedHealth.command === "string" ? failedHealth.command : "",
                            stdout: typeof failedHealth.stdout === "string" ? failedHealth.stdout : "",
                            stderr: typeof failedHealth.stderr === "string" ? failedHealth.stderr : "",
                            changedFiles: failedFiles,
                            restorePointId: typeof failedResult?.restorePointId === "string" ? failedResult.restorePointId : "",
                        };
                        const technicalOutput = [
                            repairContext.message,
                            repairContext.stdout,
                            repairContext.stderr,
                        ].filter((value) => String(value || "").trim()).join("\n").trim();
                        const repairPrompt = [
                            "Fix the current project compilation or health-check failure in my workspace.",
                            "Inspect the project and make the smallest safe repair. Preserve the requested feature change and do not merely explain the error.",
                            `Exact diagnostic code: ${repairContext.code}`,
                            `Exact diagnostic:\n${technicalOutput || "The health check failed without additional output."}`,
                        ].join("\n\n");
                        const infrastructureFailure = isWorkspacePreviewConnectionFailure(repairContext.code);
                        commitV3TerminalMessage({
                            id: `v3_health_failed_${job.jobId || Date.now()}`,
                            workspaceRestore: failedResult?.restorePointId ? { pointId: failedResult.restorePointId } : undefined,
                            content: infrastructureFailure
                                ? workspacePreviewConnectionMessage(failedFiles.length > 0)
                                : (failedFiles.length > 0
                                    ? "Your changes are saved and I requested a preview reload, but the project check failed, so I can’t confirm the page is working yet. You can retry the repair or undo this edit."
                                    : "I couldn’t verify the project after trying to repair it. You can retry the repair."),
                            ...(infrastructureFailure ? {
                                restorePointId: repairContext.restorePointId || undefined,
                                workspaceRepairPrompt: "Reconnect the saved preview.",
                                workspaceRepairContext: repairContext,
                                workspaceRepairStatus: "PENDING",
                            } : {
                                restorePointId: repairContext.restorePointId || undefined,
                                workspaceRepairPrompt: repairPrompt,
                                workspaceRepairContext: repairContext,
                                workspaceRepairStatus: "PENDING",
                            }),
                        });
                        return;
                    }
                    const runtimeVerificationFailed = /^PREVIEW_RUNTIME_(?:VERIFICATION|EVIDENCE)_/.test(String(failedResult?.code || ''))
                        || Boolean(failedResult?.runtimeVerification?.normalBrowserEvidenceFresh);
                    const previewReloadConfirmed = Boolean(failedResult?.runtimeVerification?.normalBrowserEvidenceFresh);
                    const rawError = String((job as any)?.error?.message || (job as any)?.error || failedDetail || "").trim();
                    const failedSummary = String(failedResult?.summary || failedResult?.error || "").trim();
                    // Card 131: a blank preview after repair must never be a
                    // dead end. Offer the same Retry repair the health-check
                    // failure path offers, wired to the existing repair flow
                    // (the backend re-inspects live browser evidence first),
                    // instead of leaving only undo under a blank preview.
                    const blankRepairContext: WorkspaceAutonomyRepairContext | null = runtimeVerificationFailed ? {
                        code: String(failedResult?.code || "PREVIEW_RUNTIME_VERIFICATION_FAILED"),
                        fixAction: "preview_issue_fix",
                        message: failedSummary || rawError || "The preview stayed blank after the repair pass.",
                        previewDiagnostics: failedResult?.diagnostic || failedResult?.runtimeVerification || undefined,
                        changedFiles: failedFiles,
                        restorePointId: typeof failedResult?.restorePointId === "string" ? failedResult.restorePointId : "",
                    } : null;

                    // [F] A failed job that changed no files still carries
                    // the backend's plain-words reason in failedSummary (for
                    // example the named missing target). Show it instead of
                    // the generic line; the generic line is only the fallback
                    // when the backend said nothing usable.
                    commitV3TerminalMessage({
                        id: `v3_failed_${job.jobId || Date.now()}`,
                        content: runtimeVerificationFailed
                            ? failedSummary || 'I saved the changes and reloaded the preview, but the browser check could not confirm the page is rendering correctly. I captured the latest browser details for another repair attempt.'
                            : failedFiles.length > 0
                            ? `I saved your changes${previewReloadConfirmed ? ' and reloaded the preview' : runtimeVerificationPreviewRefreshes > 0 ? ' and requested a preview reload' : ''}, but the update did not pass verification. ${failedSummary || 'Check the preview before keeping the change; you can undo it below.'}`
                            : failedSummary || "I couldn’t finish this update, and no changes were saved. Please try again.",
                        workspaceRestore: failedResult?.restorePointId ? { pointId: failedResult.restorePointId } : undefined,
                        debugDetails: rawError || undefined,
                        ...(blankRepairContext ? {
                            restorePointId: blankRepairContext.restorePointId || undefined,
                            workspaceRepairPrompt: "Fix the blank preview in my workspace. The preview stayed blank after the last repair pass. Inspect the current project and the latest browser evidence, make the smallest safe repair, and preserve the requested change.",
                            workspaceRepairContext: blankRepairContext,
                            workspaceRepairStatus: "PENDING" as const,
                        } : {}),
                    });
                    return;
                }
                const rawResult = rawJob?.result || rawJob?.job?.result || null;
                if (!rawResult || !Array.isArray(rawResult.changedFiles)) {
                    const reportCode = String(job.reportCode || rawJob?.reportCode || "").trim();
                    commitV3TerminalMessage({
                        id: `v3_incomplete_${job.jobId || Date.now()}`,
                        content: "I couldn’t confirm whether your update finished. Check the preview before sending the request again. If it hasn’t changed, refresh the editor and try once more.",
                        debugDetails: reportCode ? `Result report: ${reportCode}` : undefined,
                    });
                    return;
                }
                const result = rawResult as WorkspaceAutonomyAgentV3Result;
                const changedFiles = Array.isArray(result.changedFiles) ? result.changedFiles : [];
                const hasChanges = changedFiles.length > 0;
                const summary = stripWorkspaceInternalSummaryMetadata(String(result.summary || ""));
                const friendlySummary = !summary || /^Updated\s+\d+\s+file/i.test(summary)
                    ? `I’ve finished your update: “${params.query}”. Take a look and let me know what you think.`
                    : summary;
                if (hasChanges && runtimeVerificationPreviewRefreshes === 0) await refreshV3Preview(`job:${job.jobId || requestId}`).catch(() => {});
                // A no-change completion can still carry the answer: the
                // backend returns the model's reply as result.summary for
                // informational requests. Show it instead of the generic
                // deflection; keep the deflection only when there is no
                // substantive summary to show (the backend's "No changes
                // were made." means the model produced no answer text).
                const noChangeSummary = summary && summary !== "No changes were made." ? summary : "";
                const completionText = hasChanges
                    ? `${friendlySummary}\n\nThe project checks passed and I refreshed the preview. Those checks do not confirm the page’s appearance, so please take a look at the preview. You can undo this change below.`
                    : noChangeSummary || "I finished reviewing your request, but no files changed. The requested result may already be in place—please check the preview. If it isn’t, tell me what should look different and I’ll try a more specific update.";

                commitV3TerminalMessage({
                    id: `v3_completed_${job.jobId || Date.now()}`,
                    content: completionText,
                    workspaceRestore: result.restorePointId ? { pointId: result.restorePointId } : undefined,
                    debugDetails: `Files: ${changedFiles.join(", ")}\nRestore point: ${result.restorePointId || "none"}`,
                });
                // [F] The restore point was created before the edit applied,
                // but the timeline panel only shows the list fetched at
                // mount: refresh it so the new checkpoint appears without
                // a reload.
                void fetchRestorePoints().catch(() => null);
                    return;
                }

                await new Promise((resolve) => setTimeout(resolve, getWorkspaceAutonomyV3PollDelayMs(Date.now() - startedAt)));
            }

            throw new Error("I couldn’t confirm whether your update finished. Check the preview before sending the request again. If it hasn’t changed, refresh the editor and try once more.");
        };

        let detachedFromChat = false;
        const backgroundPoll = pollUntilTerminal().finally(() => {
            if (v3PollerJobKeyRef.current === (workspaceV3JobKey(v3ActiveJobRef.current) || statusUrl)) {
                v3PollerJobKeyRef.current = null;
            }
        }).catch((error) => {
            if (!isCurrentRun()) return;
            if (!detachedFromChat) throw error;
            const message = String(error?.message || error || "Workspace Autonomy V3 failed while finishing in the background.");
            v3ActiveJobRef.current = null;
            setActiveEditPlanJob(null);
            commitV3TerminalMessage({
                id: `v3_background_failed_${requestId}`,
                content: "I couldn’t confirm whether your update finished. Check the preview before sending the request again. If it hasn’t changed, refresh the editor and try once more.",
                debugDetails: message,
            });
        });

        // Keep the chat responsive even when a preview restart/health probe is
        // slow. The poll continues in the background and the status bubble
        // remains visible, so this is not a success or a cancellation.
        const userWaitBudgetMs = 90_000;
        const waitResult = await Promise.race([
            backgroundPoll.then(() => "terminal" as const),
            new Promise<"background">((resolve) => window.setTimeout(() => resolve("background"), userWaitBudgetMs)),
        ]);
        if (waitResult === "background") {
            detachedFromChat = true;
            commitV3TerminalMessage({
                id: `v3_background_${requestId}`,
                content: "This is taking longer than expected. I’m still working on your update and will show the result here. Please keep this editor open.",
            });
        }
    // [F] fetchRestorePoints must be a dep: it early-returns while
    // scope warmup is incomplete, so its identity changes once warmup
    // completes. Without it here the runner keeps the pre-warmup
    // instance forever and the post-edit timeline refresh silently
    // no-ops.
    }, [appId, bootstrapAppScope, commitV3TerminalMessage, dispatchAiAgentEvent, fetchRestorePoints, refreshV3Preview, user?.uid, withCsrfHeaders]);

    // Resume polling a V3 job restored from storage after a reload. Without
    // this, the restored non-terminal job shows the working loader forever:
    // the legacy poll effect skips V3 and the original background poll died
    // with the previous page (Dec 19 2026 retest).
    useEffect(() => {
        if (!shouldResumeWorkspaceV3JobPoll({ agentMode, job: activeEditPlanJob, livePollerJobKey: v3PollerJobKeyRef.current })) return;
        const statusUrl = String(activeEditPlanJob?.statusUrl || "");
        const jobKey = workspaceV3JobKey(activeEditPlanJob) || statusUrl;
        v3PollerJobKeyRef.current = jobKey;
        let cancelled = false;
        let verificationRefreshes = 0;
        const startedAt = Date.now();
        void (async () => {
            try {
                while (!cancelled && Date.now() - startedAt < 900_000) {
                    const pollToken = await user?.getIdToken?.().catch(() => null);
                    const snapshot = await fetchEmbeddingEditPlanJobStatus(statusUrl, pollToken ? { Authorization: `Bearer ${pollToken}` } : {});
                    if (cancelled) return;
                    if (!snapshot.ok || !snapshot.data) {
                        await new Promise((resolve) => setTimeout(resolve, 5_000));
                        continue;
                    }
                    const job = { ...snapshot.data, agentMode: "workspace_autonomy_v3", requestIntent: (activeEditPlanJob as any)?.requestIntent || "auto" } as AppEmbeddingEditPlanJobStatus;
                    v3ActiveJobRef.current = job;
                    setActiveEditPlanJob(job);
                    const stage = String(job.stage || "").toLowerCase();
                    if ((stage === "runtime_verification" && verificationRefreshes === 0)
                        || (stage === "runtime_verification_retry" && verificationRefreshes === 1)) {
                        verificationRefreshes += 1;
                        void refreshV3Preview(`runtime-verification-resume:${verificationRefreshes}:${job.jobId || jobKey}`).catch(() => {});
                    }
                    if (!isEditPlanJobTerminalStatus(job.status)) {
                        await new Promise((resolve) => setTimeout(resolve, getWorkspaceAutonomyV3PollDelayMs(Date.now() - startedAt)));
                        continue;
                    }
                    const result: any = (snapshot.data as any)?.result || (snapshot.data as any)?.job?.result || null;
                    if (typeof result?.billing?.remaining === "number") setAiCreditsRemaining(result.billing.remaining);
                    const changedFiles = Array.isArray(result?.changedFiles) ? result.changedFiles : [];
                    if (job.status === "completed" && result && Array.isArray(result.changedFiles)) {
                        if (changedFiles.length > 0 && verificationRefreshes === 0) {
                            await refreshV3Preview(`job-resume:${job.jobId || jobKey}`).catch(() => {});
                        }
                        const summary = stripWorkspaceInternalSummaryMetadata(String(result.summary || ""));
                        commitV3TerminalMessage({
                            id: `v3_completed_${job.jobId || jobKey}`,
                            content: changedFiles.length > 0
                                ? `${summary && !/^Updated\s+\d+\s+file/i.test(summary) ? summary : "I’ve finished your update. Take a look and let me know what you think."}\n\nThe project checks passed and I refreshed the preview. You can undo this change below.`
                                : summary && summary !== "No changes were made."
                                    ? summary
                                    : "I finished reviewing your request, but no files changed. The requested result may already be in place—please check the preview.",
                            workspaceRestore: result.restorePointId ? { pointId: result.restorePointId } : undefined,
                            debugDetails: `Files: ${changedFiles.join(", ")}\nRestore point: ${result.restorePointId || "none"}`,
                        });
                        void fetchRestorePoints().catch(() => null);
                    } else if (job.status === "expired") {
                        commitV3TerminalMessage({
                            id: `v3_expired_${job.jobId || jobKey}`,
                            content: "I couldn’t get started this time, so no changes were made. Please send your request again.",
                        });
                    } else {
                        const failedSummary = String(result?.summary || result?.error || "").trim();
                        // Card 131: resumed jobs get the same guard as the main
                        // poll: reload the settled preview once and offer Retry
                        // repair when the preview stayed blank after repair.
                        const resumedRuntimeVerificationFailed = /^PREVIEW_RUNTIME_(?:VERIFICATION|EVIDENCE)_/.test(String(result?.code || ''));
                        if (changedFiles.length > 0) {
                            await refreshV3Preview(`saved-failure-resume:${job.jobId || jobKey}`).catch(() => {});
                        }
                        commitV3TerminalMessage({
                            id: `v3_failed_${job.jobId || jobKey}`,
                            content: changedFiles.length > 0
                                ? `I saved your changes, but the update did not pass verification. ${failedSummary || "Check the preview before keeping the change; you can undo it below."}`
                                : failedSummary || "I couldn’t finish this update, and no changes were saved. Please try again.",
                            workspaceRestore: result?.restorePointId ? { pointId: result.restorePointId } : undefined,
                            ...(resumedRuntimeVerificationFailed ? {
                                restorePointId: typeof result?.restorePointId === "string" ? result.restorePointId : undefined,
                                workspaceRepairPrompt: "Fix the blank preview in my workspace. The preview stayed blank after the last repair pass. Inspect the current project and the latest browser evidence, make the smallest safe repair, and preserve the requested change.",
                                workspaceRepairContext: {
                                    code: String(result?.code || "PREVIEW_RUNTIME_VERIFICATION_FAILED"),
                                    fixAction: "preview_issue_fix",
                                    message: failedSummary || "The preview stayed blank after the repair pass.",
                                    previewDiagnostics: result?.diagnostic || result?.runtimeVerification || undefined,
                                    changedFiles,
                                    restorePointId: typeof result?.restorePointId === "string" ? result.restorePointId : "",
                                },
                                workspaceRepairStatus: "PENDING" as const,
                            } : {}),
                        });
                        if (changedFiles.length > 0) void refreshV3Preview(`saved-failure-resume:${job.jobId || jobKey}`).catch(() => {});
                    }
                    return;
                }
                if (!cancelled) {
                    commitV3TerminalMessage({
                        id: `v3_resume_timeout_${jobKey}`,
                        content: "I couldn’t confirm whether your update finished. Check the preview before sending the request again. If it hasn’t changed, refresh the editor and try once more.",
                    });
                    v3ActiveJobRef.current = null;
                    setActiveEditPlanJob(null);
                }
            } finally {
                if (v3PollerJobKeyRef.current === jobKey) v3PollerJobKeyRef.current = null;
            }
        })();
        return () => { cancelled = true; };
        // activeEditPlanJob identity changes on every poll tick; keying this
        // effect on it would restart the loop. It runs once per restored job.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [agentMode, activeEditPlanJob?.jobId, activeEditPlanJob?.statusUrl]);

    const uploadChatImages = async (images: File[]) => {
        if (uploadingImage || isLoading || chatDisabled) return;
        setUploadingImage(true); setAttachmentError(null);
        try {
            await bootstrapAppScope();
            const headers = new Headers(await withCsrfHeaders()); headers.delete("content-type");
            for (const image of images.slice(0, Math.max(0, 3 - imageAttachments.length))) {
                const form = new FormData(); form.append("image", image);
                const response = await fetchWithScopeRetry(`/api/app-builder/${appId}/chat-attachments`, { method: "POST", headers, body: form }, { retryLabel: "attach image" });
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || "The image could not be uploaded.");
                setImageAttachments(current => [...current, ...normalizeAgentImages([result])].slice(0, 3));
            }
        } catch (error) { setAttachmentError(error instanceof Error ? error.message : "The image could not be uploaded."); }
        finally { setUploadingImage(false); }
    };

    const sendMessage = async (opts?: {
        forcedInput?: string;
        forcedCurrentPath?: string | null;
        forcedCompileFixContext?: CompileErrorQuickFixContext;
        forcedWorkspaceRepairContext?: WorkspaceAutonomyRepairContext | null;
        allowWhenChatDisabled?: boolean;
        hideUserMessage?: boolean;
        bypassInitialSearch?: boolean;
        paletteChangeId?: string;
    }) => {
        const rawMessageInput = (typeof opts?.forcedInput === "string" ? opts.forcedInput : input) || (imageAttachments.length ? "Inspect this image and describe the issue or intended change. Ask whether I want it fixed before editing." : "");
        const isCompileFixPrompt = Boolean(opts?.forcedCompileFixContext);
        const messageInput = !isCompileFixPrompt && rawMessageInput.length > MAX_EDITOR_PROMPT_CHARS
            ? rawMessageInput.slice(0, MAX_EDITOR_PROMPT_CHARS)
            : rawMessageInput;
        const activeCompileFixContext = opts?.forcedCompileFixContext ?? freeCompileFixContext;
        const allowWhenChatDisabled = opts?.allowWhenChatDisabled === true;
        const hideUserMessage = opts?.hideUserMessage === true;
        const bypassInitialSearch = opts?.bypassInitialSearch === true;
        const explicitRoute: AppBuilderChatRoute | null = chatMode === "ask" ? "ask" : chatMode === "task" ? "task" : null;
        const shouldRestoreInput = typeof opts?.forcedInput !== "string";

        if (chatDisabled && !allowWhenChatDisabled) return;
        if (!isCompileFixPrompt && trialAiChangeLimitReached) {
            onRequestUpgradePaywall?.();
            return;
        }
        if (!messageInput.trim() || isLoading) return;
        if (!isCompileFixPrompt && messageInput !== rawMessageInput) {
            setHistoryToast(`Prompt trimmed to ${MAX_EDITOR_PROMPT_CHARS} characters.`);
            if (typeof opts?.forcedInput !== "string") {
                setInput(messageInput);
            }
        }

        if (user?.uid && !languageProfileLoadedRef.current) {
            const profileResponse = await fetch("/api/profile/agent-language", { credentials: "include", cache: "no-store" }).catch(() => null);
            const profile = profileResponse?.ok ? await profileResponse.json().catch(() => null) : null;
            if (profile) {
                const preference = normalizeAgentLanguage(profile.language);
                agentLanguagePreferenceRef.current = preference;
                languagePreferencePromptedRef.current = profile.prompted === true;
            }
            languageProfileLoadedRef.current = true;
        }

        const pendingLanguage = languagePreferencePendingRef.current;
        const languageAnswer = pendingLanguage ? languagePreferenceAnswer(messageInput) : null;
        if (pendingLanguage && languageAnswer) {
            setInput("");
            setMessages((previous) => [...previous,
                { id: `user_${Date.now()}`, role: "user", content: messageInput, timestamp: new Date(), type: "text" },
            ]);
            try {
                const nextLanguage: AgentLanguage = languageAnswer === "yes" ? pendingLanguage : "en";
                const response = await fetch("/api/profile/agent-language", {
                    method: "PATCH",
                    credentials: "include",
                    headers: { ...(await withCsrfHeaders()), "content-type": "application/json" },
                    body: JSON.stringify({ language: nextLanguage, prompted: true }),
                });
                if (!response.ok) throw new Error("Could not save the language preference.");
                agentLanguagePreferenceRef.current = nextLanguage;
                languagePreferencePromptedRef.current = true;
                languagePreferencePendingRef.current = null;
                const yesConfirmation: Partial<Record<AgentLanguage, string>> = {
                    ko: "좋아요. 앞으로 한국어로 답변할게요.", ja: "わかりました。今後は日本語で返信します。", zh: "好的，之后我会用中文回复。",
                    es: "De acuerdo. A partir de ahora responderé en español.", fr: "D’accord. Je vous répondrai désormais en français.", de: "Alles klar. Ich antworte künftig auf Deutsch.",
                    pt: "Combinado. Vou responder em português daqui em diante.", ru: "Хорошо, теперь я буду отвечать по-русски.", ar: "حسنًا، سأجيبك بالعربية من الآن فصاعدًا.", hi: "ठीक है, अब मैं हिंदी में जवाब दूँगा।",
                };
                const noConfirmation: Partial<Record<AgentLanguage, string>> = {
                    ko: "알겠습니다. 앞으로는 영어로 답변할게요.", ja: "わかりました。今後は英語で返信します。", zh: "好的，之后我会用英语回复。",
                    es: "Entendido. A partir de ahora responderé en inglés.", fr: "Compris. Je répondrai en anglais à partir de maintenant.", de: "Verstanden. Ich antworte künftig auf Englisch.",
                    pt: "Entendido. Vou responder em inglês daqui em diante.", ru: "Понял. Теперь я буду отвечать по-английски.", ar: "حسنًا، سأجيبك بالإنجليزية من الآن فصاعدًا.", hi: "ठीक है, अब मैं अंग्रेज़ी में जवाब दूँगा।",
                };
                const confirmation = languageAnswer === "yes"
                    ? yesConfirmation[pendingLanguage] || "Got it. I’ll reply in your preferred language from now on."
                    : noConfirmation[pendingLanguage] || "Got it. I’ll keep replying in English.";
                setMessages((previous) => [...previous, { id: `language_pref_${Date.now()}`, role: "assistant", content: confirmation, timestamp: new Date(), type: "text" }]);
            } catch {
                setMessages((previous) => [...previous, { id: `language_pref_error_${Date.now()}`, role: "assistant", content: pendingLanguage === "ko" ? "언어 설정을 저장하지 못했어요. 잠시 후 다시 답해 주세요." : "I couldn't save that language preference. Please try again." , timestamp: new Date(), type: "text" }]);
            }
            return;
        }

        const compileFixPrefill = activeCompileFixContext ? buildCompileFixPrefill(activeCompileFixContext) : "";
        const isFreeCompileFixMode = Boolean(activeCompileFixContext && messageInput === compileFixPrefill);

        // Special-case: applying a previously proposed migration.
        // This should not spend AI credits and should not hit /api/ai-agent.
        const applyMatch = messageInput.trim().match(/^APPLY\s+([0-9a-fA-F-]{36})$/);
        if (applyMatch) {
            const proposalId = applyMatch[1];
            const userMessage: Message = {
                id: `user_${Date.now()}`,
                role: "user",
                content: messageInput.trim(),
                timestamp: new Date(),
                type: "text",
            };

            if (!hideUserMessage) {
                setMessages((prev) => [...prev, userMessage]);
                onUserMessageSent?.();
            }
            setInput("");
            setIsLoading(true);

            try {
                const headers = await withCsrfHeaders();

                const health = await checkSupabaseDbHealth({ silent: true });
                if (!health.reachable) {
                    const detail = health?.error || supabaseDbStatusText || "Database not reachable";
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `mig_blocked_${Date.now()}`,
                            role: "assistant",
                            content:
                                `I can’t apply that migration right now because Supabase isn’t reachable.\n\n${detail}\n\nOpen **Connect Database** and reconnect Supabase (your project may have been paused/deleted).`,
                            timestamp: new Date(),
                            type: "text",
                            migrationProposalId: proposalId,
                            migrationStatus: "FAILED",
                        },
                    ]);
                    return;
                }

                setApplyingMigrationIds((prev) => ({ ...prev, [proposalId]: true }));

                const res = await fetch("/api/supabase/migrations/apply", {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ proposalId, confirm: `APPLY ${proposalId}`, appId }),
                });

                const json = await res.json().catch(() => ({} as any));

                if (!res.ok || json?.ok === false) {
                    const failure = parseMigrationApplyFailure(json);
                    const deduped = shouldDedupeMigrationFailure(proposalId, failure);
                    if (!deduped) {
                        setMessages((prev) => [
                            ...prev,
                            {
                                id: `mig_fail_${Date.now()}`,
                                role: "assistant",
                                content: formatMigrationFailureContent(failure),
                                timestamp: new Date(),
                                type: "text",
                                migrationProposalId: proposalId,
                                migrationStatus: "FAILED",
                                migrationErrorCode: failure.errorCode || undefined,
                                migrationRelationName: failure.relationName || undefined,
                                migrationCanRegenerate: failure.canRegenerate || undefined,
                                migrationRetryPrompt: failure.canRegenerate
                                    ? buildMigrationRetryPrompt(failure.relationName, failure.errorCode)
                                    : undefined,
                            },
                        ]);
                    }
                    return;
                }

                setMessages((prev) => [
                    ...prev,
                    {
                        id: `mig_ok_${Date.now()}`,
                        role: "assistant",
                        content: "Migration applied.",
                        timestamp: new Date(),
                        type: "text",
                        migrationProposalId: proposalId,
                        migrationStatus: "APPLIED",
                    },
                ]);

                // If we staged code edits behind this migration, apply them now.
                markMigrationApplied(proposalId);
                await runPostMigrationRefreshPipeline();
            } catch (err) {
                console.error("Migration apply error:", err);
                const failure: MigrationApplyFailure = {
                    errorText: "Sorry, I couldn’t apply that migration. Please retry.",
                    errorCode: null,
                    relationName: null,
                    canRegenerate: false,
                };
                if (!shouldDedupeMigrationFailure(proposalId, failure)) {
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `mig_err_${Date.now()}`,
                            role: "assistant",
                            content: formatMigrationFailureContent(failure),
                            timestamp: new Date(),
                            type: "text",
                            migrationProposalId: proposalId,
                            migrationStatus: "FAILED",
                        },
                    ]);
                }
            } finally {
                setApplyingMigrationIds((prev) => {
                    const next = { ...prev };
                    delete next[proposalId];
                    return next;
                });
                setIsLoading(false);
            }
            return;
        }

        // If we can see the remaining balance and it's exhausted, block early.
        if (!isFreeCompileFixMode && trialAiChangeLimitReached) {
            onRequestUpgradePaywall?.();
            return;
        }
        // Ask mode never consumes edit credits, and paid tiers are decided
        // by the server consume route (it repairs poisoned buckets), so the
        // client balance alone must not block either. Free tier keeps the
        // early block and upgrade modal.
        const paidTierGate = bannerTier === "pro" || bannerTier === "agency" || bannerTier === "enterprise";
        if (!isFreeCompileFixMode && chatMode !== "ask" && !paidTierGate && typeof aiCreditsRemaining === "number" && aiCreditsRemaining <= 0) {
            onRequestUpgradePaywall?.();
            const topup = "/topup";
            const errorMessage: Message = {
                id: `error_${Date.now()}`,
                role: "assistant",
                content:
                    `You have used all AI edit credits for this month.\nAdd credits: ${topup}`,
                timestamp: new Date(),
                type: "text",
            };
            setMessages((prev) => [...prev, errorMessage]);
            return;
        }

        const userMessage: Message = {
            id: `user_${Date.now()}`,
            role: "user",
            content: typeof opts?.forcedInput === "string" ? messageInput : input.trim() || "Can you take a look at this image?",
            timestamp: new Date(),
            type: "text",
            attachments: imageAttachments,
        };
        // Attachments belong to this request only. Keep the uploaded image on
        // the sent message, but remove it from the composer before the next turn.
        const requestAttachments = imageAttachments;
        setImageAttachments([]);

        if (!hideUserMessage) {
            setMessages(prev => [...prev, userMessage]);
            onUserMessageSent?.();
        }
        setInput("");
        setIsLoading(true);
        lastEditPlanPromptRef.current = messageInput;

        if (agentMode === "v3") {
            try {
                const conversationHistory = messages
                    .filter((entry) => !entry.workspaceProgress)
                    .slice(-12)
                    .map((entry) => ({
                        role: entry.role,
                        content: String(entry.content || "").trim().slice(0, 2400),
                    }))
                    .filter((entry) => entry.content.length > 0);
                const detectedLanguage = detectAgentLanguage(messageInput);
                // Preference first, then what the user just typed, then the
                // browser's language, then English. A French browser means a
                // French reply from the first message, not English until the
                // user happens to type in French.
                const askLanguage = detectedLanguage ?? browserAgentLanguageRef.current;
                const responseLanguage = agentLanguagePreferenceRef.current || detectedLanguage || browserAgentLanguageRef.current || "en";
                // Never ask about English: an English browser is the default,
                // not a preference worth confirming.
                const shouldAskLanguagePreference = !agentLanguagePreferenceRef.current
                    && !languagePreferencePromptedRef.current
                    && askLanguage != null
                    && askLanguage !== "en";
                await runWorkspaceAutonomyAgentV3({
                    query: messageInput,
                    requestIntent: chatMode,
                    responseLanguage,
                    currentPath: typeof opts?.forcedCurrentPath === "string"
                        ? (opts.forcedCurrentPath.trim() || null)
                        : selectedRequestCurrentPath,
                    repairContext: opts?.forcedWorkspaceRepairContext || (isFreeCompileFixMode && activeCompileFixContext ? {
                        previewCode: activeCompileFixContext.metadata?.previewCode || "",
                        code: activeCompileFixContext.compileError.fingerprint.startsWith('white_screen:') ? 'PREVIEW_WHITE_SCREEN' : 'PREVIEW_COMPILE_ERROR',
                        fixAction: activeCompileFixContext.fixAction || 'preview_issue_fix',
                        message: activeCompileFixContext.compileError.summary,
                        stderr: activeCompileFixContext.compileError.detail,
                        previewDiagnostics: activeCompileFixContext.previewDiagnostics || null,
                    } : null),
                    conversationHistory,
                    attachments: requestAttachments,
                    paletteChangeId: opts?.paletteChangeId,
                });
                if (shouldAskLanguagePreference && askLanguage) {
                    languagePreferencePendingRef.current = askLanguage;
                    languagePreferencePromptedRef.current = true;
                    setMessages((previous) => [...previous, {
                        id: `language_prompt_${Date.now()}`,
                        role: "assistant",
                        content: languagePreferencePrompt(askLanguage),
                        timestamp: new Date(),
                        type: "text",
                    }]);
                    const headers = await withCsrfHeaders();
                    await fetch("/api/profile/agent-language", {
                        method: "PATCH",
                        credentials: "include",
                        headers: { ...headers, "content-type": "application/json" },
                        body: JSON.stringify({ prompted: true }),
                    }).catch(() => null);
                }
            } catch (error: any) {
                const errorMessage = String(error?.message || error || "Workspace Autonomy V3 failed.");
                const activeV3Job = v3ActiveJobRef.current;
                const friendlyError = errorMessage.startsWith("I couldn't reconnect this project session")
                    ? errorMessage
                    : error?.code === "WORKSPACE_AUTONOMY_V3_NO_CHANGES"
                        // [F] The backend already said in plain words why
                        // nothing changed (for example the named missing
                        // target). Show that instead of the generic line.
                        ? errorMessage
                        : activeV3Job?.statusUrl
                        ? "I couldn’t confirm whether your update finished. Check the preview before sending the request again. If it hasn’t changed, refresh the editor and try once more."
                        : "I couldn’t start that update. Please check your connection and try again.";
                if (activeV3Job?.statusUrl) {
                    // The polling status bubble is already the user-facing
                    // progress surface. Replace it once with the terminal
                    // error instead of leaving the failed job active and
                    // letting the status effect append/re-render duplicates.
                    v3ActiveJobRef.current = null;
                    setActiveEditPlanJob(null);
                    commitV3TerminalMessage({
                        id: `v3_failed_${activeV3Job.jobId || Date.now()}`,
                        content: friendlyError,
                        debugDetails: errorMessage,
                    });
                } else {
                    commitV3TerminalMessage({
                        id: `v3_failed_${Date.now()}`,
                        content: friendlyError,
                        debugDetails: errorMessage,
                    });
                }
            } finally {
                setIsLoading(false);
            }
            return;
        }

        try {
            const headers = await withCsrfHeaders();
            const searchRequestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID()
                : `search_${Date.now()}_${Math.random().toString(16).slice(2)}`;
            const requestHeaders = {
                ...headers,
                "x-request-id": searchRequestId,
                "x-client-request-id": searchRequestId,
            };
            const selectedCurrentFile = typeof opts?.forcedCurrentPath === "string"
                ? (opts.forcedCurrentPath.trim() || null)
                : selectedRequestCurrentPath;
            const visualCurrentFile = selectedCurrentFile;
            const currentPathDecision = deriveEmbeddingCurrentPath({
                selectedFile: selectedCurrentFile,
                query: messageInput,
                files,
                frameworkInfo: projectFramework,
            });
            const currentPathDebug = {
                selectedFile: visualCurrentFile,
                derivedCurrentPath: visualCurrentFile,
                intentClassification: currentPathDecision.intentClassification,
                reason: currentPathDecision.reason,
            };
            const conversationTail = messages
                .slice(-8)
                .map((entry) => `${entry.role}: ${String(entry.content || "").trim()}`)
                .filter(Boolean)
                .join("\n");
            const routeDecision = resolveAppBuilderChatRoute({
                mode: chatMode,
                message: messageInput,
                conversation: conversationTail,
            });
            console.info("[AppBuilderEditorAgentChat] embedding currentPath decision", {
                appId,
                queryPreview: messageInput.slice(0, 200),
                ...currentPathDebug,
            });
            const inquiryRequestedAt = Date.now();
            latestInquiryMetaRef.current = {
                appId,
                query: messageInput,
                currentPath: visualCurrentFile || null,
                requestedAt: inquiryRequestedAt,
                selectedFiles: selectedRequestPaths,
                search: bypassInitialSearch
                    ? {
                        request: {
                            skipped: true,
                            reason: "bypassInitialSearch",
                            query: messageInput,
                            currentPath: visualCurrentFile || null,
                            debugCurrentPath: currentPathDebug,
                        },
                        response: {
                            skipped: true,
                            reason: "bypassInitialSearch",
                        },
                    }
                    : null,
            };
            const frameworkPrompt = buildProjectFrameworkPrompt(projectFramework, messageInput);
            let scopeRecoveryDuringRun = false;
            let scopeRecoveryRecoveredDuringRun = false;
            const isScopeErrorResult = <T,>(result: { status: number; code?: string | null }) => {
                const code = String(result.code || "").trim().toUpperCase();
                return result.status === 403 && (code === "MISSING_APP_SCOPE" || code === "INVALID_APP_SCOPE");
            };
            const recoverAppScopeForAiRequest = async <T,>(retryLabel: string, request: () => Promise<{ ok: boolean; status: number; code?: string | null } & T>): Promise<{ ok: boolean; status: number; code?: string | null } & T> => {
                const firstResult = await request();
                if (!isScopeErrorResult(firstResult)) return firstResult;

                scopeRecoveryDuringRun = true;

                const warmed = await bootstrapAppScope().catch(() => false);
                dispatchAiAgentEvent("app_scope_recovery", {
                    appId,
                    userId: user?.uid || null,
                    retryLabel,
                    scopeRecovered: warmed,
                    phase: "ai_request_recover",
                });

                if (warmed) {
                    const retryResult = await request();
                    if (!isScopeErrorResult(retryResult)) {
                        scopeRecoveryRecoveredDuringRun = true;
                        return retryResult;
                    }
                }

                notifyScopeRecoveryFailure(retryLabel);
                return firstResult;
            };
            dispatchAiAgentEvent("request", {
                appId,
                userId: user?.uid || null,
                messageLen: messageInput.length,
                messagePreview: messageInput.slice(0, 280),
                historyCount: Math.min(messages.length + 1, 11),
                freeCompileFixMode: isFreeCompileFixMode,
                route: routeDecision.route,
                chatMode,
                routeReason: routeDecision.reason,
            });

            if (routeDecision.route === "ask") {
                dispatchAiAgentEvent("quick_question_routed", {
                    appId,
                    userId: user?.uid || null,
                    reason: routeDecision.reason,
                    queryLen: messageInput.length,
                    mode: chatMode,
                });

                const headers = await withCsrfHeaders();
                // Hard 60s cap: without it a hung Ask request left the chat
                // loading forever. The timer covers the body read too.
                const askController = new AbortController();
                let askTimedOut = false;
                const askTimeoutId = window.setTimeout(() => {
                    askTimedOut = true;
                    askController.abort();
                }, 60_000);
                let quickResponse: Response;
                let quickJson: any;
                try {
                    quickResponse = await fetch(`/api/app-builder/${appId}/ask`, {
                        method: "POST",
                        headers,
                        signal: askController.signal,
                        body: JSON.stringify({
                            appId,
                            question: messageInput,
                            currentFile: selectedCurrentFile || null,
                            currentFileContent: selectedCurrentFile ? files[selectedCurrentFile]?.content || null : null,
                            recentConversation: conversationTail,
                            conversationHistory: messages.slice(-12).map((entry) => ({
                                role: entry.role,
                                content: entry.content,
                            })),
                        }),
                    });

                    quickJson = await quickResponse.json().catch(() => ({} as any));
                } catch (askError) {
                    if (!askTimedOut) throw askError;
                    dispatchAiAgentEvent("quick_question_timeout", {
                        appId,
                        userId: user?.uid || null,
                        timeoutMs: 60_000,
                    });
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `quick_timeout_${Date.now()}`,
                            role: "assistant",
                            content: "That question took too long to answer, so I stopped waiting. Please try asking again.",
                            timestamp: new Date(),
                            type: "text",
                            retryPrompt: messageInput,
                            retryStatus: 504,
                        },
                    ]);
                    setIsLoading(false);
                    return;
                } finally {
                    window.clearTimeout(askTimeoutId);
                }
                if (!quickResponse.ok) {
                    throw Object.assign(new Error(quickJson?.error || quickJson?.message || getEmbeddingSearchErrorMessage(quickResponse.status, quickJson?.code || null, quickJson?.error || quickJson?.message || null)), {
                        status: quickResponse.status,
                        code: quickJson?.code || "AI_QUICK_QUESTION_FAILED",
                        retryPrompt: messageInput,
                    });
                }

                const quickContent = sanitizeAssistantContent(quickJson?.response || quickJson?.message || "I can help with that, but I need a bit more detail.");
                setMessages((prev) => [
                    ...prev,
                    {
                        id: `quick_answer_${Date.now()}`,
                        role: "assistant",
                        content: quickContent,
                        timestamp: new Date(),
                        type: "text",
                    },
                ]);
                setIsLoading(false);
                return;
            }

            if (isFreeCompileFixMode && activeCompileFixContext) {
                dispatchAiAgentEvent("compile_error_fix_sent", {
                    appId,
                    code: activeCompileFixContext.code,
                    fingerprint: activeCompileFixContext.compileError.fingerprint,
                    actionType: activeCompileFixContext.actionType,
                    fixAction: activeCompileFixContext.fixAction || null,
                });
            }
            let normalizedSearch = normalizeEmbeddingSearchResponse({});
            let refreshQueuedNotice: string | null = null;
            let summarySearchContext: { request?: Record<string, unknown> | null; response?: Record<string, unknown> | null } | null = null;
            if (!bypassInitialSearch) {
                const searchRequestBody = {
                    appId,
                    query: messageInput,
                    requestText: `${frameworkPrompt}\n\n${requestFileContractPrompt}`,
                    currentPath: visualCurrentFile,
                    debugCurrentPath: currentPathDebug,
                    selectedFiles: selectedRequestPaths,
                    maxChunks: 10,
                    framework: projectFramework.key,
                    frameworkLabel: projectFramework.label,
                    frameworkConfidence: projectFramework.confidence,
                    frameworkReason: projectFramework.reason,
                };
                const searchRequestBodyBytes = new TextEncoder().encode(JSON.stringify(searchRequestBody)).length;
                const searchStartedAt = Date.now();

                dispatchAiAgentEvent("search_request_start", {
                    appId,
                    userId: user?.uid || null,
                    requestId: searchRequestId,
                    bodySizeBytes: searchRequestBodyBytes,
                    currentPath: visualCurrentFile,
                    selectedFile: currentPathDebug.selectedFile,
                    intentClassification: currentPathDebug.intentClassification,
                    currentPathReason: currentPathDebug.reason,
                    maxChunks: 10,
                    queryLen: messageInput.length,
                });

                const searchResult = await recoverAppScopeForAiRequest(
                    "embedding search",
                    () => fetchEmbeddingSearch(searchRequestBody, requestHeaders),
                );

                if (scopeRecoveryDuringRun) {
                    const scopeMessage = scopeRecoveryRecoveredDuringRun
                        ? "I had to refresh this app session before searching files. Please run your request again so I can continue safely."
                        : "This app session needs a fresh start. Please click Refresh and try again.";
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `scope_recovery_search_${Date.now()}`,
                            role: "assistant",
                            content: scopeMessage,
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);
                    return;
                }

                if (isScopeErrorResult(searchResult)) {
                    return;
                }

                normalizedSearch = normalizeEmbeddingSearchResponse(searchResult.data);
                let searchElapsedMs = Date.now() - searchStartedAt;

                const shouldRetrySearchForStructuralUi =
                    looksLikeStructuralUiRequest(messageInput) &&
                    !isStructuralSearchResult(normalizedSearch.chunks);

                if (searchResult.ok && shouldRetrySearchForStructuralUi) {
                    const structuralHintText = `Prefer structural targets like ${STRUCTURAL_UI_HINTS.join(", ")}.`;
                    const structuralSearchBody = {
                        ...searchRequestBody,
                        requestText: `${frameworkPrompt}\n\n${structuralHintText}`,
                        query: `${messageInput}\n\n${structuralHintText}`,
                    };
                    const structuralSearchResult = await recoverAppScopeForAiRequest(
                        "structural embedding search",
                        () => fetchEmbeddingSearch(structuralSearchBody, requestHeaders),
                    );

                    if (isScopeErrorResult(structuralSearchResult)) {
                        return;
                    }

                    if (structuralSearchResult.ok) {
                        const structuralNormalizedSearch = normalizeEmbeddingSearchResponse(structuralSearchResult.data);
                        if (structuralNormalizedSearch.chunks.length > 0 && isStructuralSearchResult(structuralNormalizedSearch.chunks)) {
                            dispatchAiAgentEvent("search_request_retry", {
                                appId,
                                userId: user?.uid || null,
                                requestId: searchRequestId,
                                reason: "structural_hints",
                                initialChunkCount: normalizedSearch.chunks.length,
                                retryChunkCount: structuralNormalizedSearch.chunks.length,
                            });
                            normalizedSearch.chunks.splice(0, normalizedSearch.chunks.length, ...structuralNormalizedSearch.chunks);
                            normalizedSearch.refreshQueued = structuralNormalizedSearch.refreshQueued;
                            searchElapsedMs = Date.now() - searchStartedAt;
                        }
                    }
                }

                summarySearchContext = {
                    request: searchRequestBody as Record<string, unknown>,
                    response: {
                        ok: searchResult.ok,
                        status: searchResult.status,
                        code: searchResult.code || null,
                        requestId: searchResult.requestId || null,
                        retryAfter: searchResult.retryAfter || null,
                        refreshQueued: normalizedSearch.refreshQueued === true,
                        returned: typeof (searchResult.data as any)?.returned === "number" ? (searchResult.data as any).returned : null,
                        candidates: Array.isArray((searchResult.data as any)?.candidates)
                            ? (searchResult.data as any).candidates.length
                            : null,
                        chunks: normalizedSearch.chunks.slice(0, 10).map((chunk) => ({
                            path: chunk.path,
                            lineRange: chunk.lineRange,
                            chunkIndex: chunk.chunkIndex,
                            similarity: chunk.similarity,
                        })),
                    },
                };
                latestInquiryMetaRef.current = {
                    appId,
                    query: messageInput,
                    currentPath: visualCurrentFile || null,
                    requestedAt: inquiryRequestedAt,
                    selectedFiles: selectedRequestPaths,
                    search: summarySearchContext,
                };

                dispatchAiAgentEvent("search_request_end", {
                    appId,
                    userId: user?.uid || null,
                    requestId: searchRequestId,
                    ok: searchResult.ok,
                    status: searchResult.status,
                    code: searchResult.code || null,
                    elapsedMs: searchElapsedMs,
                    chunksLength: normalizedSearch.chunks.length,
                    refreshQueued: normalizedSearch.refreshQueued === true,
                    returned: typeof (searchResult.data as any)?.returned === "number" ? (searchResult.data as any).returned : null,
                    candidates: Array.isArray((searchResult.data as any)?.candidates)
                        ? (searchResult.data as any).candidates.length
                        : null,
                });

                if (!searchResult.ok) {
                    if (searchResult.status === 409 && normalizedSearch.chunks.length === 0) {
                        const normalizedSearchCode = String(searchResult.code || "").trim().toUpperCase();
                        const retryAfterSeconds = (() => {
                            const fromBody = Number((searchResult.data as any)?.retryAfterSeconds);
                            if (Number.isFinite(fromBody) && fromBody >= 0) return Math.max(0, Math.ceil(fromBody));
                            const fromHeader = Number(searchResult.retryAfter);
                            if (Number.isFinite(fromHeader) && fromHeader >= 0) return Math.max(0, Math.ceil(fromHeader));
                            return null;
                        })();
                        const reqId = searchResult.requestId || (searchResult.data as any)?.requestId || (searchResult.data as any)?.reqId || null;
                        const retryHint = retryAfterSeconds !== null
                            ? ` Please retry in about ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}.`
                            : " Please retry in a moment.";
                        const softStopMessage = normalizedSearchCode === "EMBEDDING_CHUNK_FETCH_INCOMPLETE"
                            ? `I couldn’t finish fetching enough file context for this request.${retryHint}`
                            : "The file search is still updating. I don’t have grounded context yet, so try again in a moment.";

                        dispatchAiAgentEvent("search_request_soft_stop", {
                            appId,
                            userId: user?.uid || null,
                            requestId: searchRequestId,
                            status: searchResult.status,
                            code: searchResult.code || null,
                            retryAfterSeconds,
                            elapsedMs: searchElapsedMs,
                            chunksLength: 0,
                        });

                        setMessages(prev => [
                            ...prev,
                            {
                                id: `search_note_${Date.now()}`,
                                role: "assistant",
                                content: [
                                    softStopMessage,
                                    reqId ? `Request ID: ${reqId}` : null,
                                ].filter(Boolean).join("\n"),
                                timestamp: new Date(),
                                type: "text",
                            },
                        ]);
                        return;
                    }

                    dispatchAiAgentEvent("response_error", {
                        appId,
                        userId: user?.uid || null,
                        status: searchResult.status,
                    });
                    const errorCode =
                        searchResult.code ||
                        (searchResult.status === 409
                            ? "EMBEDDING_INDEX_STALE"
                            : searchResult.status === 503
                                ? "EMBEDDING_MEMORY_PRESSURE"
                                : searchResult.status === 504
                                    ? "EMBEDDING_SEARCH_TIMEOUT"
                                    : searchResult.status === 429
                                        ? "EMBEDDING_SEARCH_RATE_LIMITED"
                                        : "EMBEDDING_SEARCH_FAILED");
                    const searchError = new Error(
                        getEmbeddingSearchErrorMessage(searchResult.status, searchResult.code, searchResult.error),
                    );
                    (searchError as any).status = searchResult.status;
                    (searchError as any).code = errorCode;
                    (searchError as any).retryPrompt = messageInput;
                    throw searchError;
                }

                refreshQueuedNotice = getEmbeddingSearchRefreshQueuedNotice(normalizedSearch);
            }

            let editPlanResult = await recoverAppScopeForAiRequest(
                "edit plan",
                () => fetchEmbeddingEditPlan(
                    {
                        appId,
                        query: messageInput,
                        requestText: `${frameworkPrompt}\n\n${requestFileContractPrompt}`,
                        currentPath: visualCurrentFile,
                        debugCurrentPath: currentPathDebug,
                        selectedFiles: selectedRequestPaths,
                        maxChunks: 10,
                    },
                    requestHeaders,
                ),
            );

            if (isScopeErrorResult(editPlanResult)) {
                return;
            }

            if (!editPlanResult.ok) {
                dispatchAiAgentEvent("response_error", {
                    appId,
                    userId: user?.uid || null,
                    status: editPlanResult.status,
                });

                if (isEditPlanBackpressureResult(editPlanResult)) {
                    const backpressureMessage = formatEditPlanBackpressureMessage(editPlanResult);
                    if (shouldRestoreInput) {
                        setInput(messageInput);
                    }
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_backpressure_${Date.now()}`,
                            role: "assistant",
                            content: backpressureMessage,
                            timestamp: new Date(),
                            type: "text",
                            retryPrompt: messageInput,
                            retryStatus: 429,
                            editPlanRetryPrompt: messageInput,
                            editPlanRetryCurrentPath: visualCurrentFile || null,
                        },
                    ]);
                    return;
                }

                const editPlanErrorCode =
                    editPlanResult.code ||
                    (editPlanResult.status === 409
                        ? "EMBEDDING_INDEX_STALE"
                        : editPlanResult.status === 503
                            ? "EMBEDDING_MEMORY_PRESSURE"
                            : editPlanResult.status === 504
                                ? "EMBEDDING_SEARCH_TIMEOUT"
                                : editPlanResult.status === 429
                                    ? "EDIT_PLAN_RATE_LIMITED"
                                    : "EDIT_PLAN_FAILED");
                const editPlanRequestId = editPlanResult.requestId || null;
                const retryDelaySeconds = parseRetryDelaySeconds(editPlanResult);
                const isBusy = isBusyEditPlanStatus(editPlanResult.status, editPlanErrorCode);
                const hasRetryDelay = typeof retryDelaySeconds === "number" && retryDelaySeconds > 0;
                const isRetryablePause = isBusy && hasRetryDelay;

                if (isBusy && !isRetryablePause) {
                    const pauseMessage = buildEditPlanPauseMessage(editPlanRequestId, editPlanErrorCode);
                    await showAlert(pauseMessage, "We’re busy right now");
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_busy_${Date.now()}`,
                            role: "assistant",
                            content: pauseMessage,
                            timestamp: new Date(),
                            type: "text",
                            retryPrompt: messageInput,
                            retryStatus: 503,
                            editPlanRetryPrompt: messageInput,
                            editPlanRetryCurrentPath: visualCurrentFile || null,
                        },
                    ]);
                    return;
                }

                if (isRetryablePause) {
                    const pauseMessage = buildEditPlanPauseMessage(editPlanRequestId, editPlanErrorCode);
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_busy_${Date.now()}`,
                            role: "assistant",
                            content: pauseMessage,
                            timestamp: new Date(),
                            type: "text",
                            retryPrompt: messageInput,
                            retryStatus: 503,
                            editPlanRetryPrompt: messageInput,
                            editPlanRetryCurrentPath: visualCurrentFile || null,
                        },
                    ]);
                    setIsLoading(false);
                    await waitMs(Math.min(retryDelaySeconds * 1000, 45_000));
                    setIsLoading(true);

                    const retryEditPlanResult = await recoverAppScopeForAiRequest(
                        "edit plan retry",
                        () => fetchEmbeddingEditPlan(
                            {
                                appId,
                                query: messageInput,
                                requestText: `${frameworkPrompt}\n\n${requestFileContractPrompt}`,
                                currentPath: visualCurrentFile,
                                debugCurrentPath: currentPathDebug,
                                selectedFiles: selectedRequestPaths,
                                maxChunks: 10,
                            },
                            requestHeaders,
                        ),
                    );

                    if (isScopeErrorResult(retryEditPlanResult)) {
                        return;
                    }

                    if (!retryEditPlanResult.ok) {
                        const retryCode = retryEditPlanResult.code || editPlanErrorCode;
                        const retryRequestId = retryEditPlanResult.requestId || editPlanRequestId || null;
                        const retryReason = retryEditPlanResult.error || "We’re busy processing other requests right now.";
                        const terminalMessage = buildEditPlanTerminalMessage(retryRequestId, retryCode, retryReason);
                        const terminalMessageText = buildEditPlanTerminalSummary(retryRequestId, retryCode, retryReason);

                        await showAlert(terminalMessage, "Update couldn’t finish");
                        dispatchAiAgentEvent("edit_plan_failure_shown", {
                            code: retryCode,
                            jobStatus: null,
                            httpStatus: retryEditPlanResult.status,
                            jobId: null,
                            requestId: retryRequestId,
                            retryable: true,
                        });
                        setMessages((prev) => [
                            ...prev,
                            {
                                id: `edit_plan_terminal_${Date.now()}`,
                                role: "assistant",
                                content: terminalMessageText,
                                timestamp: new Date(),
                                type: "text",
                                retryPrompt: messageInput,
                                retryStatus: 503,
                                editPlanRetryPrompt: messageInput,
                                editPlanRetryCurrentPath: visualCurrentFile || null,
                                editPlanFailure: true,
                                editPlanFailureCode: retryCode,
                                editPlanFailureRequestId: retryRequestId || undefined,
                                editPlanFailureHttpStatus: retryEditPlanResult.status,
                            },
                        ]);
                        return;
                    }

                    editPlanResult = retryEditPlanResult;
                }

                const isMissingContext = editPlanResult.status === 409 || editPlanErrorCode === "EMBEDDING_INDEX_STALE";
                const isTerminalEditPlanFailure =
                    isMissingContext ||
                    editPlanResult.status === 502 ||
                    editPlanResult.status === 504 ||
                    editPlanErrorCode === "EMBEDDING_EDIT_PLAN_FAILED" ||
                    (editPlanResult.status === 500 && !editPlanResult.retryAfter && !(editPlanResult.data as any)?.retryAfterSeconds);

                if (isTerminalEditPlanFailure) {
                    const requestIdText = editPlanResult.requestId || editPlanRequestId || "unknown";
                    const reasonText = editPlanResult.error || "The update could not be completed.";
                    const terminalMessage = buildEditPlanTerminalMessage(requestIdText, editPlanErrorCode, reasonText);
                    const terminalMessageText = buildEditPlanTerminalSummary(requestIdText, editPlanErrorCode, reasonText);

                    await showAlert(terminalMessage, "Update couldn’t finish");
                    dispatchAiAgentEvent("edit_plan_failure_shown", {
                        code: editPlanErrorCode,
                        jobStatus: null,
                        httpStatus: editPlanResult.status,
                        jobId: null,
                        requestId: requestIdText,
                        retryable: true,
                    });
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `edit_plan_failed_${Date.now()}`,
                            role: "assistant",
                            content: terminalMessageText,
                            timestamp: new Date(),
                            type: "text",
                            retryPrompt: messageInput,
                            retryStatus: 503,
                            editPlanRetryPrompt: messageInput,
                            editPlanRetryCurrentPath: visualCurrentFile || null,
                            editPlanFailure: true,
                            editPlanFailureCode: editPlanErrorCode,
                            editPlanFailureRequestId: requestIdText,
                            editPlanFailureHttpStatus: editPlanResult.status,
                        },
                    ]);
                    return;
                }

                const editPlanError = new Error(
                    getEmbeddingSearchErrorMessage(editPlanResult.status, editPlanResult.code, editPlanResult.error),
                );
                (editPlanError as any).status = editPlanResult.status;
                (editPlanError as any).code = editPlanErrorCode;
                (editPlanError as any).retryPrompt = messageInput;
                (editPlanError as any).requestId = editPlanResult.requestId || null;
                (editPlanError as any).phase = "edit-plan";
                throw editPlanError;
            }

            const rawPlan = normalizeEmbeddingEditPlanResponse(editPlanResult.data);
            const queuedResponseLike = editPlanResult.status === 202 || rawPlan.queued === true || Boolean(rawPlan.statusUrl) || Boolean(rawPlan.jobId) || Boolean(rawPlan.job?.statusUrl) || Boolean(rawPlan.job?.jobId);
            const queuedJob = queuedResponseLike ? normalizeEmbeddingEditPlanJobStatus(rawPlan.job || rawPlan) : null;
            const queuedStatusUrl = rawPlan.statusUrl || queuedJob?.statusUrl || null;
            if (queuedResponseLike && (!queuedJob || !queuedStatusUrl)) {
                const queuedErrorMessage = "The edit-plan job was accepted, but the backend did not return a status URL to poll.";
                await showAlert(
                    <div className="space-y-2">
                        <div className="text-sm text-neutral-800">{queuedErrorMessage}</div>
                        <div className="text-xs text-neutral-600">Request ID: {rawPlan.requestId || editPlanResult.requestId || "unknown"}</div>
                    </div>,
                    "Edit plan queue error",
                );
                setMessages((prev) => [
                    ...prev,
                    {
                        id: `edit_plan_queued_missing_status_${Date.now()}`,
                        role: "assistant",
                        content: `${queuedErrorMessage}\nRequest ID: ${rawPlan.requestId || editPlanResult.requestId || "unknown"}\nJob ID: ${rawPlan.jobId || "unknown"}`,
                        timestamp: new Date(),
                        type: "text",
                        retryPrompt: messageInput,
                        retryStatus: 503,
                    },
                ]);
                return;
            }

            if (queuedJob && queuedStatusUrl && isActiveEditPlanJobStatus(queuedJob.status)) {
                editPlanJobVersionRef.current += 1;
                editPlanJobStableSignatureRef.current = "";
                editPlanJobStableReadsRef.current = 0;
                editPlanJobFetchFailureCountRef.current = 0;
                editPlanJobPollDelayOverrideMsRef.current = null;
                editPlanFilesCardMessageJobKeyRef.current = null;
                setEditPlanFilesCardMessageId(null);
                const preflightRestorePointId = await createRestorePointBeforeApply(
                    messageInput,
                    visualCurrentFile ? [visualCurrentFile] : undefined,
                );
                if (preflightRestorePointId) {
                    setLastRestorePointId(preflightRestorePointId);
                }
                const enqueueRequestId = rawPlan.requestId || editPlanResult.requestId || null;
                const queuedJobId = queuedJob.jobId || rawPlan.jobId || null;
                const requestMeta: EditPlanRequestMeta = {
                    appId,
                    query: messageInput,
                    currentPath: visualCurrentFile || null,
                    requestedAt: inquiryRequestedAt,
                    preflightRestorePointId: preflightRestorePointId || null,
                    selectedFiles: selectedRequestPaths,
                    framework: projectFramework.key || null,
                    frameworkLabel: projectFramework.label || null,
                    frameworkConfidence: projectFramework.confidence || null,
                    frameworkReason: projectFramework.reason || null,
                    search: summarySearchContext || latestInquiryMetaRef.current?.search || null,
                    statusUrl: queuedStatusUrl || null,
                    responseSchemaVersion: rawPlan.responseSchemaVersion || queuedJob.responseSchemaVersion || rawPlan.job?.responseSchemaVersion || null,
                    reportCode: rawPlan.reportCode || queuedJob.reportCode || rawPlan.job?.reportCode || null,
                    summaryText: rawPlan.summaryText || queuedJob.summaryText || rawPlan.report?.summaryText || null,
                    reportPrompt: rawPlan.reportPrompt || queuedJob.reportPrompt || rawPlan.report?.reportPrompt || null,
                    traceSummary: rawPlan.report?.traceSummary || queuedJob.report?.traceSummary || null,
                };
                if (queuedJobId) {
                    editPlanJobRequestMetaRef.current[queuedJobId] = requestMeta;
                }
                if (enqueueRequestId) {
                    editPlanJobRequestMetaRef.current[`req:${enqueueRequestId}`] = requestMeta;
                }
                if (queuedStatusUrl) {
                    editPlanJobRequestMetaRef.current[`status:${queuedStatusUrl}`] = requestMeta;
                }

                const planMeta = rawPlan as any;
                const planOps = Array.isArray(rawPlan?.ops)
                    ? rawPlan.ops.filter((op): op is AppEmbeddingEditPlanOp => Boolean(op && typeof op.path === "string" && op.path.trim()))
                    : [];
                const chargeDecision = resolveEditPlanCreditCharge({
                    isFreeCompileFixMode,
                    requestId: rawPlan.requestId || editPlanResult.requestId || null,
                    creditCost: planMeta?.creditCost,
                    ops: rawPlan?.ops,
                    dbMigrations: rawPlan?.dbMigrations,
                    needsMoreContext: Boolean(rawPlan.needsMoreContext || rawPlan.result?.needsMoreContext || rawPlan.job?.result?.needsMoreContext),
                });
                const planRequestId = chargeDecision.requestId;
                const hasChargeableWork = chargeDecision.hasChargeableWork;

                if (chargeDecision.shouldConsume) {
                    const headers2 = await withCsrfHeaders();
                    const consumeRes = await fetch("/api/credits/ai-edits/consume", {
                        method: "POST",
                        headers: headers2,
                        body: JSON.stringify({ requestId: planRequestId }),
                    });
                    const consumeJson = await consumeRes.json().catch(() => ({} as any));
                    if (!consumeRes.ok || consumeJson?.ok === false) {
                        if (typeof consumeJson?.remainingChanges === "number") setTrialAiChangesRemaining(consumeJson.remainingChanges);
                        if (consumeJson?.code === "AI_EDIT_CREDITS_EXHAUSTED" || consumeJson?.code === "TRIAL_AI_CHANGE_LIMIT_REACHED") onRequestUpgradePaywall?.();
                        const topup = "/topup";
                        const messageText = typeof consumeJson?.error === "string" && consumeJson.error.trim()
                            ? consumeJson.error
                            : "You have used all AI edit credits for this month.";
                        setMessages((prev) => [
                            ...prev,
                            {
                                id: `error_${Date.now()}`,
                                role: "assistant",
                                content: `${messageText}\nAdd credits: ${topup}`,
                                timestamp: new Date(),
                                type: "text",
                            },
                        ]);
                        setIsLoading(false);
                        return;
                    }
                    if (typeof consumeJson?.remainingChanges === "number") setTrialAiChangesRemaining(consumeJson.remainingChanges);
                    if (typeof consumeJson?.remaining === "number" && Number.isFinite(consumeJson.remaining)) {
                        setAiCreditsRemaining(consumeJson.remaining);
                    }
                } else if (!isFreeCompileFixMode && planRequestId && !hasChargeableWork) {
                    dispatchAiAgentEvent("response_noop", {
                        appId,
                        userId: user?.uid || null,
                        requestId: planRequestId,
                        reason: "no_chargeable_changes_returned",
                        hasFileEdits: planOps.length > 0,
                        fileEditsCount: planOps.length,
                        hasDbMigrations: Array.isArray(rawPlan?.dbMigrations) && rawPlan.dbMigrations.length > 0,
                        dbMigrationsCount: Array.isArray(rawPlan?.dbMigrations) ? rawPlan.dbMigrations.length : 0,
                    });
                }

                setActiveEditPlanJob({
                    ...queuedJob,
                    statusUrl: queuedStatusUrl,
                    requestId: queuedJob.requestId || enqueueRequestId,
                    jobId: queuedJobId,
                    enqueueRequestId,
                    jobRequestId: queuedJob.requestId || null,
                } as AppEmbeddingEditPlanJobStatus);
                setIsLoading(false);
                return;
            }

            if (queuedResponseLike) {
                const queuedErrorMessage = `The edit-plan job was accepted, but it came back in an unexpected state: ${String(queuedJob?.status || rawPlan.status || editPlanResult.status)}.`;
                await showAlert(
                    <div className="space-y-2">
                        <div className="text-sm text-neutral-800">{queuedErrorMessage}</div>
                        <div className="text-xs text-neutral-600">Request ID: {rawPlan.requestId || editPlanResult.requestId || "unknown"}</div>
                    </div>,
                    "Edit plan queue error",
                );
                setMessages((prev) => [
                    ...prev,
                    {
                        id: `edit_plan_queued_unexpected_${Date.now()}`,
                        role: "assistant",
                        content: `${queuedErrorMessage}\nRequest ID: ${rawPlan.requestId || editPlanResult.requestId || "unknown"}\nJob ID: ${rawPlan.jobId || "unknown"}`,
                        timestamp: new Date(),
                        type: "text",
                        retryPrompt: messageInput,
                        retryStatus: 503,
                    },
                ]);
                return;
            }

            const planMeta = rawPlan as any;
            const chargeDecision = resolveEditPlanCreditCharge({
                isFreeCompileFixMode,
                requestId: rawPlan.requestId || editPlanResult.requestId || null,
                creditCost: planMeta?.creditCost,
                ops: rawPlan?.ops,
                dbMigrations: rawPlan?.dbMigrations,
                needsMoreContext: Boolean(rawPlan.needsMoreContext || rawPlan.result?.needsMoreContext || rawPlan.job?.result?.needsMoreContext),
            });
            const planRequestId = chargeDecision.requestId;
            const planOps = Array.isArray(rawPlan?.ops)
                ? rawPlan.ops.filter((op): op is AppEmbeddingEditPlanOp => Boolean(op && typeof op.path === "string" && op.path.trim()))
                : [];
            const hasChargeableWork = chargeDecision.hasChargeableWork;

            if (chargeDecision.shouldConsume) {
                const headers2 = await withCsrfHeaders();
                const consumeRes = await fetch("/api/credits/ai-edits/consume", {
                    method: "POST",
                    headers: headers2,
                    body: JSON.stringify({ requestId: planRequestId }),
                });
                const consumeJson = await consumeRes.json().catch(() => ({} as any));
                if (!consumeRes.ok || consumeJson?.ok === false) {
                    if (typeof consumeJson?.remainingChanges === "number") setTrialAiChangesRemaining(consumeJson.remainingChanges);
                    if (consumeJson?.code === "AI_EDIT_CREDITS_EXHAUSTED" || consumeJson?.code === "TRIAL_AI_CHANGE_LIMIT_REACHED") onRequestUpgradePaywall?.();
                    const topup = "/topup";
                    const messageText = typeof consumeJson?.error === "string" && consumeJson.error.trim()
                        ? consumeJson.error
                        : "You have used all AI edit credits for this month.";
                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `error_${Date.now()}`,
                            role: "assistant",
                            content: `${messageText}\nAdd credits: ${topup}`,
                            timestamp: new Date(),
                            type: "text",
                        },
                    ]);
                    return;
                }
                if (typeof consumeJson?.remainingChanges === "number") setTrialAiChangesRemaining(consumeJson.remainingChanges);
                if (typeof consumeJson?.remaining === "number" && Number.isFinite(consumeJson.remaining)) {
                    setAiCreditsRemaining(consumeJson.remaining);
                }
            } else if (!isFreeCompileFixMode && planRequestId && !hasChargeableWork) {
                dispatchAiAgentEvent("response_noop", {
                    appId,
                    userId: user?.uid || null,
                    requestId: planRequestId,
                    reason: "no_chargeable_changes_returned",
                    hasFileEdits: planOps.length > 0,
                    fileEditsCount: planOps.length,
                    hasDbMigrations: Array.isArray(rawPlan?.dbMigrations) && rawPlan.dbMigrations.length > 0,
                    dbMigrationsCount: Array.isArray(rawPlan?.dbMigrations) ? rawPlan.dbMigrations.length : 0,
                });
            }

            dispatchAiAgentEvent("response_ok", {
                appId,
                userId: user?.uid || null,
                hasFileEdits: planOps.length > 0,
                fileEditsCount: planOps.length,
                hasDbMigrations: Array.isArray(rawPlan?.dbMigrations) && rawPlan.dbMigrations.length > 0,
                dbMigrationsCount: Array.isArray(rawPlan?.dbMigrations) ? rawPlan.dbMigrations.length : 0,
                restorePointId: typeof planMeta?.restorePointId === "string" ? planMeta.restorePointId : null,
                responseLen: typeof rawPlan?.summary === "string" ? rawPlan.summary.length : null,
            });

            // If the edit plan indicates a rebuild is required, keep the current UX note.
            let aiContent = sanitizeAssistantContent(rawPlan.summary || rawPlan.response || "I've prepared an edit plan.");
            if (refreshQueuedNotice) {
                aiContent = `${aiContent}\n\n${refreshQueuedNotice}`;
            }
            if (Array.isArray(rawPlan.notes) && rawPlan.notes.length > 0) {
                const noteText = rawPlan.notes.filter((note) => typeof note === "string" && note.trim()).slice(0, 5).join("\n- ");
                if (noteText) {
                    aiContent = `${aiContent}\n\nNotes:\n- ${noteText}`;
                }
            }
            if (rawPlan.needsRebuild) {
                aiContent += "\n\nThis plan needs a rebuild before the changes are fully visible.";
            }
            const clarifyingQuestions: string[] = Array.isArray(planMeta?.clarifyingQuestions)
                ? planMeta.clarifyingQuestions
                      .filter((q: unknown) => typeof q === "string" && q.trim())
                      .map((q: string) => q.trim())
                      .slice(0, 3)
                : [];
            if (clarifyingQuestions.length > 0 && !clarifyingQuestions.some((q) => aiContent.includes(q))) {
                aiContent = [
                    aiContent,
                    "",
                    "A few details would help me target the right file:",
                    ...clarifyingQuestions.map((q) => `- ${q}`),
                ].join("\n");
            }
            if (typeof aiContent === "string" && /restart|server.*restart|refresh.*server|database credentials|should work in a moment/i.test(aiContent)) {
                aiContent +=
                    "\n\nIf you just updated your database credentials or made a major config change, you may need to click the **Rebuild app** button in the top right to fully restart your app server.";
            }
            const aiMessage: Message = {
                id: `ai_${Date.now()}`,
                role: "assistant",
                content: aiContent,
                timestamp: new Date(),
                type: "text"
            };

            setMessages(prev => [...prev, aiMessage]);

            const hasDbMigrations = Array.isArray(rawPlan.dbMigrations) && rawPlan.dbMigrations.length > 0;
            const planHasDeleteOps = planOps.some((op) => String(op.op || "").toLowerCase() === "delete");
            const planSwitchesFramework = planWouldSwitchFramework(planOps.map((op) => op.path), projectFramework);

            if (planSwitchesFramework) {
                setMessages((prev) => [
                    ...prev,
                    {
                        id: `framework_mismatch_${Date.now()}`,
                        role: "assistant",
                        content:
                            projectFramework.key === "html-js"
                                ? "I detected a plain HTML/JS project, so I won’t apply Next.js scaffold files. I can keep this change in the current framework, or you can ask for a migration explicitly."
                                : "This plan would switch frameworks, which I won’t do automatically. I can keep the current file pattern, or you can ask me to migrate it explicitly.",
                        timestamp: new Date(),
                        type: "text",
                    },
                ]);
                return;
            }

            // Handle database migrations (propose -> ask user -> apply)
            const proposalIdsForThisResponse: string[] = [];
            if (hasDbMigrations) {
                const headers2 = await withCsrfHeaders();
                for (const mig of rawPlan.dbMigrations as Array<any>) {
                    const sql = typeof mig?.sql === "string" ? mig.sql : "";
                    const messageText = typeof mig?.message === "string" ? mig.message : "Database schema change";
                    const destructive = Boolean(mig?.destructive);

                    if (!sql.trim()) continue;

                    const proposeRes = await fetch("/api/supabase/migrations/propose", {
                        method: "POST",
                        headers: headers2,
                        body: JSON.stringify({ sql, message: messageText, destructive, appId }),
                    });

                    const proposeJson = await proposeRes.json().catch(() => ({} as any));
                    if (!proposeRes.ok || proposeJson?.ok === false) {
                        const msg = typeof proposeJson?.error === "string" ? proposeJson.error : "Failed to create migration proposal.";
                        if (msg.toLowerCase().includes("supabase is not connected")) {
                            if (!isSupabaseConnectedRef.current) {
                                setShowDatabaseSetup(true);
                            }
                            setMessages((prev) => [
                                ...prev,
                                {
                                    id: `mig_need_db_${Date.now()}`,
                                    role: "assistant",
                                    content:
                                        "I can’t update the database yet because it isn’t connected. " +
                                        "Please connect Supabase first (click \"Connect database\" in the editor header), then I’ll retry the database update.",
                                    timestamp: new Date(),
                                    type: "text",
                                },
                            ]);
                        }
                        setMessages((prev) => [
                            ...prev,
                            {
                                id: `mig_prop_fail_${Date.now()}`,
                                role: "assistant",
                                content: `Couldn’t create a migration proposal: ${msg}`,
                                timestamp: new Date(),
                                type: "text",
                            },
                        ]);
                        continue;
                    }

                    const proposalId = String(proposeJson.proposalId || "");
                    const destructiveFinal = Boolean(proposeJson.destructive);

                    if (proposalId) proposalIdsForThisResponse.push(proposalId);

                    setMessages((prev) => [
                        ...prev,
                        {
                            id: `mig_prop_${Date.now()}`,
                            role: "assistant",
                            content:
                                `${messageText}\n\nI prepared a database update for this. ` +
                                `Please review it carefully and click “Review & Apply” below to continue. ` +
                                `If you’re unsure, don’t apply it — ask me to explain in plain English first.`,
                            timestamp: new Date(),
                            type: "text",
                            migrationProposalId: proposalId,
                            migrationSql: sql,
                            migrationDestructive: destructiveFinal,
                            migrationStatus: "PENDING",
                        },
                    ]);
                }
            }

            // Handle database setup request
            if (rawPlan.setupDatabase) {
                const followupPrompt = messageInput.trim();
                if (followupPrompt) {
                    setPendingSupabaseFollowupPrompt(followupPrompt);
                    enqueueDatabaseSetupChoicePrompt(followupPrompt);
                }
                if (allowDatabaseSetupUi) {
                    setTimeout(() => {
                        if (isSupabaseConnectedRef.current) return;
                        setShowDatabaseSetup(true);
                    }, 1000); // Small delay for better UX
                }
            }

            // Handle file edits if any
            if (planOps.length > 0) {
                dispatchAiAgentEvent("file_edits_received", {
                    appId,
                    userId: user?.uid || null,
                    count: planOps.length,
                    creditRequestId:
                        (typeof planMeta?.restorePointId === "string" && planMeta.restorePointId) ||
                        `ai_agent_${appId}_${userMessage.id}`,
                });
                const creditRequestId =
                    (typeof planMeta?.restorePointId === "string" && planMeta.restorePointId) ||
                    `ai_agent_${appId}_${userMessage.id}`;

                // Safety: if the agent also proposed DB changes, don't persist/apply code changes yet.
                // This prevents the preview from breaking on missing schema until the user confirms the migration.
                if (hasDbMigrations) {
                    const bundleId = `staged_${Date.now()}`;
                    const label = `AI edit plan (staged): ${(rawPlan.summary || messageInput).slice(0, 50)}...`;

                    if (planHasDeleteOps) {
                        console.warn("[AppBuilderEditorChat] edit plan includes delete operations while DB migration staging is active; delete ops will be deferred until the next non-staged apply.");
                    }

                    setStagedBundles((prev) => [
                        ...prev,
                        {
                            id: bundleId,
                            createdAt: Date.now(),
                            label,
                            proposalIds: proposalIdsForThisResponse,
                            appliedProposalIds: {},
                            ops: planOps,
                            rawPlan,
                            creditRequestId,
                            needsRebuild: Boolean(rawPlan.needsRebuild),
                        },
                    ]);

                    // Link the staged code bundle to one migration message so we keep a single DB confirmation modal.
                    if (proposalIdsForThisResponse.length > 0) {
                        const attachTo = proposalIdsForThisResponse[0];
                        setMessages((prev) =>
                            prev.map((m) =>
                                m.migrationProposalId === attachTo
                                    ? {
                                        ...m,
                                        stagedBundleId: bundleId,
                                        content: `${m.content}\n\n(Your related code changes are staged and will apply automatically after this database update.)`,
                                    }
                                    : m
                            )
                        );
                    } else {
                        // Fallback: no proposal ID to attach to (e.g. DB not connected). Keep a single message with actions.
                        setMessages((prev) => [
                            ...prev,
                            {
                                id: `staged_note_${Date.now()}`,
                                role: "assistant",
                                content:
                                    "I staged the code changes for this request because it requires a database update, but I couldn’t create a migration proposal yet. Connect your database and ask me to retry, or discard the staged code changes.",
                                timestamp: new Date(),
                                type: "text",
                                stagedBundleId: bundleId,
                            },
                        ]);
                    }

                } else {
                    if (rawPlan.needsMoreContext) {
                        const assistantMessage = buildNeedsMoreContextMessage(rawPlan, currentFile || null);
                        const debugDetails = process.env.NODE_ENV !== "production" ? buildNeedsMoreContextDebugDetails(rawPlan) : undefined;

                        setMessages((prev) => [
                            ...prev,
                            {
                                id: `edit_plan_more_context_${Date.now()}`,
                                role: "assistant",
                                content: assistantMessage,
                                timestamp: new Date(),
                                type: "text",
                                debugDetails,
                            },
                        ]);
                        setPendingEditPlan(null);
                        setEditPlanApplyError(null);
                        setEditPlanApplyStatusMessage("The worker asked for more context, so I did not apply anything.");
                        setIsApplyingEditPlan(false);
                        return;
                    }

                    setPendingEditPlan(null);
                    setEditPlanApplyError(null);
                    setEditPlanApplyStatusMessage("The worker did not return a proposal in this response yet.");
                    return;
                }
            }

            if (isFreeCompileFixMode) {
                setFreeCompileFixContext(null);
            }
        } catch (err: any) {
            dispatchAiAgentEvent("client_error", {
                appId,
                userId: user?.uid || null,
                error: err?.message || String(err),
            });
            console.error("AI chat error:", err);
            const status = typeof err?.status === "number" ? err.status : null;
            const retryable = isRetryableAiStatus(status);
            const userRetryable = isUserRetryableAiStatus(status);
            const retryPrompt = typeof err?.retryPrompt === "string" && err.retryPrompt.trim() ? err.retryPrompt : input;
            const userFacingErrorMessage = status !== null
                ? getEmbeddingSearchErrorMessage(status, typeof err?.code === "string" ? err.code : null, typeof err?.message === "string" ? err.message : null)
                : "Sorry, I couldn’t complete that request right now. Please try again in a few minutes.";
            const errorMessage: Message = {
                id: `error_${Date.now()}`,
                role: "assistant",
                content: retryable
                    ? status === 422
                        ? "I found the page and searched nearby files, but I couldn’t make a safe edit from the request as written. Tell me the exact section, file, or text you want changed, and I’ll apply that directly."
                        : status === 504
                            ? userFacingErrorMessage
                            : "That request failed temporarily. Use retry to try again."
                    : userRetryable
                        ? userFacingErrorMessage
                        : "Sorry, I couldn’t complete that request right now. Please try again in a few minutes.",
                timestamp: new Date(),
                type: "text",
                retryPrompt: userRetryable ? retryPrompt : undefined,
                retryStatus: userRetryable ? status ?? undefined : undefined,
            };
            setMessages(prev => [...prev, errorMessage]);
        } finally {
            setIsLoading(false);
        }
    };

    sendRequestRef.current = sendMessage;
    useEffect(() => {
        const handler = (event: Event) => {
            const detail = (event as CustomEvent).detail;
            if (detail?.appId !== appId || agentMode !== "v3") return;
            // The preset request is an internal implementation detail. Apply it
            // through the normal agent pipeline without echoing its prompt into chat.
            void sendRequestRef.current({ forcedInput: detail.summary, paletteChangeId: detail.paletteChangeId, hideUserMessage: true });
        };
        window.addEventListener("kloner:palette-apply", handler);
        return () => window.removeEventListener("kloner:palette-apply", handler);
    }, [appId, agentMode]);
    useEffect(() => {
        window.dispatchEvent(new CustomEvent("kloner:agent-busy", { detail: { appId, busy: isLoading || Boolean(activeEditPlanJob && isActiveEditPlanJobStatus(activeEditPlanJob.status)) } }));
    }, [appId, isLoading, activeEditPlanJob]);
    useEffect(() => {
        setShowSuggestions(false);
        if (isLoading || chatDisabled || input.trim() || suggestionsDismissed.current) return;
        const timer = window.setTimeout(() => setShowSuggestions(true), 75_000);
        return () => window.clearTimeout(timer);
    }, [messages.length, input, isLoading, chatDisabled]);

    useEffect(() => {
        if (!showSuggestions) return;
        const timer = window.setInterval(() => {
            setSuggestionSetIndex(index => (index + 1) % NEXT_EDIT_SUGGESTION_SETS.length);
        }, 8000);
        return () => window.clearInterval(timer);
    }, [showSuggestions]);

    useEffect(() => {
        if (typeof window === "undefined") return;

        const onCompileFix = (event: Event) => {
            const detail = (event as CustomEvent<any>)?.detail || {};
            const autoSend = detail?.autoSend === true;
            const code = typeof detail?.code === "string" ? detail.code.trim() : "";
            const actionType = String(detail?.actionType || "").toLowerCase();
            const summary = typeof detail?.compileError?.summary === "string" ? detail.compileError.summary.trim() : "";
            const detailText = typeof detail?.compileError?.detail === "string" ? detail.compileError.detail : "";
            const fingerprint = typeof detail?.compileError?.fingerprint === "string" ? detail.compileError.fingerprint.trim() : "";
            if (!code || actionType !== "quick_fix_compile" || !summary || !fingerprint) return;

            const ctx: CompileErrorQuickFixContext = {
                appId: String(detail?.appId || appId),
                code,
                actionType: "quick_fix_compile",
                fixAction: typeof detail?.fixAction === "string" ? detail.fixAction : undefined,
                currentPath: null,
                metadata: detail?.metadata && typeof detail.metadata === "object" ? {
                    requestedAssets: Array.isArray(detail.metadata.requestedAssets) ? detail.metadata.requestedAssets.map((value: unknown) => String(value || "").trim()).filter(Boolean) : undefined,
                    missingAssets: Array.isArray(detail.metadata.missingAssets) ? detail.metadata.missingAssets.map((value: unknown) => String(value || "").trim()).filter(Boolean) : undefined,
                    availableAssets: Array.isArray(detail.metadata.availableAssets) ? detail.metadata.availableAssets.map((value: unknown) => String(value || "").trim()).filter(Boolean) : undefined,
                    previewCode: typeof detail.metadata.previewCode === "string" ? detail.metadata.previewCode.trim() : null,
                } : null,
                previewDiagnostics: detail?.previewDiagnostics && typeof detail.previewDiagnostics === "object" ? detail.previewDiagnostics : null,
                compileError: {
                    summary,
                    detail: detailText,
                    fingerprint,
                },
            };

            const prefill = buildCompileFixPrefill(ctx);
            const lockKey = `${ctx.appId}:${ctx.code}:${ctx.compileError.fingerprint}`;
            const now = Date.now();
            const cooldown = compileFixRequestCooldownRef.current;
            const cooldownMs = 5_000;
            if (cooldown && cooldown.fingerprint === lockKey && now < cooldown.until) return;
            compileFixRequestCooldownRef.current = { fingerprint: lockKey, until: now + cooldownMs };

            if (autoSend) {
                setTimeout(() => {
                    void (async () => {
                        try {
                            await sendMessage({
                                forcedInput: prefill,
                                forcedCompileFixContext: ctx,
                                hideUserMessage: true,
                                allowWhenChatDisabled: true,
                            });
                        } finally {
                            // cooldown persists until expiry
                        }
                    })();
                }, 0);
                return;
            }
        };

        window.addEventListener("kloner:compile-error-fix-request", onCompileFix as EventListener);
        return () => {
            window.removeEventListener("kloner:compile-error-fix-request", onCompileFix as EventListener);
        };
    }, [appId, sendMessage]);

    const handleKeyPress = (e: React.KeyboardEvent) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (!chatDisabled) sendMessage();
        }
    };

    const showInitialChatLoader = !chatHistoryResolved && !chatHistoryLoadTimedOut;
    const showChatEmptyState = (chatHistoryResolved || chatHistoryLoadTimedOut) && !showIntroTyping && messages.length === 0 && !isLoading;

    return (
        <div className="app-builder-chat-theme relative flex h-full min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden bg-gray-50">
            {/* Header */}
            <div className="flex items-center justify-between p-3 border-b bg-white flex-shrink-0">
                <div className="flex items-center gap-2">
                    <Bot className="w-5 h-6 text-accent" />
                    <h3
                        className="font-medium text-sm"
                    >
                        Agent
                    </h3>

                    {creditError ? (
                        <div className="ml-2 text-[11px] text-red-600 max-w-[220px] truncate" title={creditError}>
                            {creditError}
                        </div>
                    ) : null}
                </div>
                <div className="flex items-center gap-2">
                    {isTrialing ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-neutral-200 px-2 py-1 text-xs font-medium text-neutral-700 sm:hidden" aria-label={`${trialAiChangesRemaining ?? "Loading"} of ${TRIAL_AI_EDIT_CHANGE_LIMIT} AI changes remaining during trial`}>
                            <CoinLottieBadge className="h-5 w-5" />
                            <span>{trialAiChangesRemaining ?? "—"}/{TRIAL_AI_EDIT_CHANGE_LIMIT}</span>
                            <span>tokens remaining</span>
                        </span>
                    ) : <button
                        type="button"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-neutral-200 px-2 py-1 text-xs font-medium text-neutral-700 sm:hidden"
                        onClick={() => setTopupModalOpen(true)}
                        disabled={topupBusy}
                        aria-label={`AI credits: ${aiCreditsRemaining ?? "loading"}. Add credits`}
                    >
                        <CoinLottieBadge className="h-5 w-5" />
                        <span>{aiCreditsRemaining ?? "—"}</span>
                        <span aria-hidden="true">+</span>
                    </button>}
                    <button
                        type="button"
                        onClick={() => setShowRestorePointsPanel((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2 py-1.5 text-xs font-medium text-neutral-700 shadow-sm transition hover:bg-neutral-50 sm:px-3"
                        aria-expanded={showRestorePointsPanel}
                        aria-label="Toggle timeline"
                        title="Timeline"
                    >
                        <FileText className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Timeline</span>
                        {restorePoints.length > 0 ? (
                            <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-neutral-100 px-1.5 text-[10px] text-neutral-600">
                                {restorePoints.length}
                            </span>
                        ) : null}
                        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showRestorePointsPanel ? "rotate-180" : ""}`} />
                    </button>
                    <button
                        onClick={createManualRestorePoint}
                        className="p-1 hover:bg-gray-200 rounded"
                        title="Save restore point"
                        disabled={isRestoreBusy}
                    >
                        <FileText className="w-4 h-4" />
                    </button>
                    {editHistory.redoQueue.length > 0 ? (
                        <button
                            type="button"
                            onClick={() => {
                                void redoLastUndo();
                            }}
                            className="p-1 hover:bg-gray-200 rounded"
                            title="Redo last undone edit"
                            disabled={isRestoreBusy || isLoading}
                        >
                            <RefreshCw className="w-4 h-4" />
                        </button>
                    ) : null}
                </div>
            </div>

            {showRestorePointsPanel ? (
                <div className="relative z-20 flex-shrink-0">
                    <div className="absolute left-2 right-2 top-2 max-h-[65vh] overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-3 shadow-[0_20px_50px_rgba(15,23,42,0.12)] sm:left-3 sm:right-3 sm:p-4">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <div className="text-sm font-medium text-neutral-900">Timeline</div>
                                <div className="mt-1 text-[11px] text-neutral-500">Revert to any restore point. This rolls back changes made after that point.</div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowRestorePointsPanel(false)}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-neutral-100 text-neutral-600 transition hover:bg-neutral-200"
                                aria-label="Close timeline"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="mt-3 space-y-2">
                            {restorePoints.length === 0 ? (
                                <div className="timeline-empty-state min-w-0 rounded-lg border border-dashed border-[#FF8D21]/20 bg-[#FFF8F5] px-3 py-2 text-xs text-neutral-600">
                                    No timeline checkpoints yet. A restore point is created automatically before AI applies edits.
                                </div>
                            ) : (
                                restorePoints.map((rp) => {
                                    const rpLabel = String(rp.label || "Restore point").trim() || "Restore point";
                                    const rpTime = formatRestorePointCreatedAt(rp.createdAt);
                                    const canRevert = canRevertTimelineCheckpoint({ isRestoreBusy, isLoading, activeJobStatus: activeEditPlanJob?.status });
                                    return (
                                        <div key={rp.id} className="rounded-xl border border-neutral-200 bg-white px-3 py-2.5 shadow-sm">
                                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                                <div className="min-w-0 flex-1">
                                                    <div className="truncate text-xs font-medium text-neutral-900">{rpLabel}</div>
                                                    <div className="mt-0.5 text-[11px] text-neutral-500">
                                                        {rpTime}{rp.kept ? " · kept" : ""}
                                                    </div>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const confirmRollback = window.confirm(
                                                            "Revert to this timeline checkpoint?\n\nYour project will roll back to this point and all changes made after it will be lost.",
                                                        );
                                                        if (!confirmRollback) return;
                                                        void applyRestorePoint(rp.id, {
                                                            statusMessage: "Project rolled back to the selected timeline checkpoint. Rebuilding preview now.",
                                                            rollbackToCheckpoint: true,
                                                        });
                                                    }}
                                                    disabled={!canRevert}
                                                    title={canRevert ? undefined : "Wait for the current AI update to finish before reverting"}
                                                    className="inline-flex items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 shadow-sm transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
                                                >
                                                    Revert
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </div>
            ) : null}

            {historyToast ? (
                <div className="mx-4 mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                    {historyToast}
                </div>
            ) : null}

            {keepUndoPrompt ? (
                <div className="mx-4 mt-3 rounded-2xl border border-emerald-200 bg-[linear-gradient(180deg,rgba(236,253,245,0.98),rgba(255,255,255,1))] px-4 py-3 shadow-[0_10px_24px_rgba(5,150,105,0.08)]">
                    <div className="text-sm text-emerald-900">Edit applied to {keepUndoPrompt.restorePoint.touchedPaths[0] || "your project"}</div>
                    <div className="mt-1 text-xs text-emerald-800">Looks good? You can undo this change at any time.</div>
                    {keepUndoPrompt.restorePoint.restorable ? null : (
                        <div className="mt-2 text-xs text-amber-700">
                            Undo unavailable (file too large to snapshot).
                        </div>
                    )}
                    {keepUndoPrompt.skippedPaths.length > 0 ? (
                        <div className="mt-1 text-[11px] text-amber-700">
                            Skipped files: {keepUndoPrompt.skippedPaths.slice(0, 3).join(", ")}{keepUndoPrompt.skippedPaths.length > 3 ? " ..." : ""}
                        </div>
                    ) : null}
                    {keepUndoError ? (
                        <div className="mt-2 text-xs text-rose-700">{keepUndoError}</div>
                    ) : null}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={keepCurrentEdit}
                            className="rounded-full border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 transition hover:bg-emerald-50"
                            disabled={isRestoreBusy}
                        >
                            Keep Changes
                        </button>
                        {keepUndoPrompt.restorePoint.restorable ? (
                            <button
                                type="button"
                                onClick={() => {
                                    void undoCurrentEdit();
                                }}
                                className="rounded-full border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 transition hover:bg-emerald-50"
                                disabled={isRestoreBusy}
                            >
                                ↩ Undo Edit
                            </button>
                        ) : null}
                    </div>
                </div>
            ) : null}

            {/* Messages */}
            <div
                data-app-builder-chat-scroll="true"
                onDragEnter={(event) => {
                    if (agentMode !== "v3" || !Array.from(event.dataTransfer.types).includes("Files")) return;
                    event.preventDefault();
                    chatDragDepthRef.current += 1;
                    setIsDraggingImageOverChat(true);
                }}
                onDragOver={(event) => {
                    if (agentMode !== "v3" || !Array.from(event.dataTransfer.types).includes("Files")) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                }}
                onDragLeave={(event) => {
                    if (agentMode !== "v3") return;
                    chatDragDepthRef.current = Math.max(0, chatDragDepthRef.current - 1);
                    if (chatDragDepthRef.current === 0 && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        setIsDraggingImageOverChat(false);
                    }
                }}
                onDrop={(event) => {
                    if (agentMode !== "v3") return;
                    const droppedFiles = Array.from(event.dataTransfer.files || []);
                    if (!droppedFiles.length) return;
                    event.preventDefault();
                    event.stopPropagation();
                    chatDragDepthRef.current = 0;
                    setIsDraggingImageOverChat(false);
                    const images = droppedFiles.filter((file) => file.type.startsWith("image/"));
                    if (!images.length) {
                        setAttachmentError("Please drop an image to attach it to the chat.");
                        return;
                    }
                    void uploadChatImages(images);
                }}
                className={`app-builder-chat-scroll relative min-w-0 w-full max-w-full flex-1 min-h-0 overflow-y-auto px-4 py-5 pb-4 space-y-4 bg-[radial-gradient(circle_at_top,_rgba(255,141,33,0.10),_transparent_36%),linear-gradient(180deg,rgba(255,250,247,0.96),rgba(255,255,255,1))] ${isDraggingImageOverChat ? "ring-2 ring-inset ring-[#FF8D21]" : ""}`}
            >
                {isDraggingImageOverChat ? (
                    <div className="sticky top-0 z-30 mx-auto w-fit rounded-full border border-[#FF8D21]/40 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 shadow-lg" role="status">
                        Drop image to attach it
                    </div>
                ) : null}
                {showInitialChatLoader ? (
                    <div className="flex min-h-[220px] items-center justify-center px-4 py-10">
                        <div className="w-full max-w-sm rounded-3xl border border-[#FF8D21]/15 bg-white/90 px-5 py-5 text-left shadow-[0_16px_40px_rgba(15,23,42,0.08)] backdrop-blur-sm">
                            <div className="flex items-center gap-3">
                                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[linear-gradient(135deg,rgba(255,141,33,0.12),rgba(255,141,33,0.04))] text-[#FF8D21]">
                                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#FF8D21]/20 border-t-[#FF8D21]" />
                                </div>
                                <div className="min-w-0">
                                    <div className="text-sm font-semibold text-neutral-900">Loading chat</div>
                                    <div className="text-xs leading-5 text-neutral-500">Preparing your conversation…</div>
                                </div>
                            </div>
                        </div>
                    </div>
                ) : showChatEmptyState ? (
                    <div className="rounded-2xl border border-dashed border-[#FF8D21]/20 bg-white/80 px-4 py-10 text-center text-sm text-neutral-500 shadow-[0_10px_24px_rgba(15,23,42,0.05)]">
                        No messages yet. Start by typing what you want to change.
                    </div>
                ) : null}

                {renderedMessages.map((message) => {
                    const isFilesCardPlaceholderBubble = Boolean(
                        message.role === "assistant"
                        && message.id === editPlanFilesCardMessageId
                        && !showFileChangesCardBubble,
                    );
                    if (isFilesCardPlaceholderBubble) {
                        return null;
                    }

                    const connectionFailure = isWorkspacePreviewConnectionFailure(message.workspaceRepairContext?.code);
                    const messageText = connectionFailure && message.workspaceRepairPrompt
                        ? workspacePreviewConnectionMessage(Boolean(message.workspaceRestore || message.restorePointId))
                        : String(message.content || "").trim();
                    const hasStructuredBody = Boolean(
                        message.debugDetails ||
                        message.migrationProposalId ||
                        message.migrationSql ||
                        message.stagedBundleId ||
                        message.supabaseContinuationPrompt ||
                        message.dbSetupPrompt ||
                        message.restorePointsCard ||
                        message.summaryFeedbackContext ||
                        message.editPlanFailure ||
                        message.editPlanRetryPrompt ||
                        message.editPlanRebuildPrompt
                    );

                    if (!messageText && !hasStructuredBody) {
                        return null;
                    }

                    return (
                    <div
                        key={message.id}
                        className={`flex min-w-0 ${message.role === "user" ? "justify-end" : "justify-start"}`}
                    >

                        <div
                            data-chat-role={message.role}
                            className={`relative min-w-0 max-w-[82%] rounded-[1.35rem] px-4 py-3 shadow-[0_12px_28px_rgba(15,23,42,0.08)] ${message.role === "user"
                                ? "app-builder-chat-bubble border border-[#FF8D21]/20 bg-[linear-gradient(135deg,#FF8D21_0%,#FF8A5C_100%)] text-white"
                                : "app-builder-chat-bubble border border-[#FF8D21]/14 bg-[linear-gradient(180deg,rgba(255,251,248,0.98),rgba(255,255,255,0.95))] text-neutral-900"
                                }`}
                        >
                            {message.role === "user" && message.acknowledged ? (
                                <span
                                    className="absolute -bottom-2 -right-2 z-10 inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-[#252525] px-1 text-[15px] leading-none shadow-[0_2px_8px_rgba(0,0,0,0.28)]"
                                    title="AI replied"
                                    aria-label="AI replied to this message"
                                >
                                    👍
                                </span>
                            ) : null}
                            {message.attachments?.length ? <div className="mb-3 flex flex-wrap gap-2">{message.attachments.map(image => <a key={image.id} href={`/api/app-builder/${appId}/chat-attachments?id=${image.id}`} target="_blank" rel="noopener noreferrer"><img src={`/api/app-builder/${appId}/chat-attachments?id=${image.id}`} alt={image.name} className="max-h-40 max-w-[220px] rounded-xl object-contain" /></a>)}</div> : null}
                            {message.editPlanFailure ? (
                                <div className="space-y-2">
                                    <div className="inline-flex items-center gap-2 text-sm font-semibold text-neutral-900">
                                        <AlertTriangle className="h-4 w-4 text-amber-600" />
                                        <span>Could not apply changes</span>
                                    </div>
                                    <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-neutral-900">
                                        {messageText || "This step could not be completed."}
                                    </div>
                                </div>
                            ) : (
                                <div className={`whitespace-pre-wrap break-words text-sm leading-relaxed ${message.role === "user" ? "text-white/95" : "text-neutral-900"}`}>
                                    {message.workspaceProgress ? <WorkspaceAgentProgress text={messageText} /> : renderTextWithLinks(messageText)}
                                </div>
                            )}

                            {message.workspaceRestore ? <WorkspaceRestoreControls
                                state={message.workspaceRestore}
                                disabled={isLoading || Boolean(activeEditPlanJob && !isEditPlanJobTerminalStatus(String(activeEditPlanJob.status)))}
                                restore={restoreV3Change}
                                onChange={(state) => updateWorkspaceRestoreState(message.id, state)}
                                onProgress={(phase, content, operationId) => updateWorkspaceRestoreProgress(message.id, phase, content, operationId)}
                            /> : null}
                            {message.role === "assistant" && message.workspaceRepairPrompt ? (
                                <div className="app-builder-workspace-repair mt-3 rounded-2xl border border-amber-200 bg-amber-50/80 p-3">
                                    <div className="flex items-start gap-2">
                                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                                        <div className="min-w-0 flex-1">
                                            <div className="text-xs font-semibold text-amber-950">{connectionFailure ? "Preview connection interrupted" : "The repair could not be verified"}</div>
                                            <div className="mt-1 text-xs leading-5 text-amber-900">
                                                {connectionFailure ? "Your project changes are saved, but the preview may still show the previous version. Retry the preview to load your saved changes." : "I already tried to repair the project. You can retry that repair or undo the saved change."}
                                            </div>
                                            {message.workspaceRepairContext ? (
                                                <details className="mt-2 rounded-xl border border-amber-200 bg-white/70 px-2.5 py-2">
                                                    <summary className="cursor-pointer list-none text-[11px] font-semibold text-amber-900">
                                                        View technical details
                                                    </summary>
                                                    <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-neutral-700">
                                                        {[
                                                            message.workspaceRepairContext.code ? `Code: ${message.workspaceRepairContext.code}` : "",
                                                            message.workspaceRepairContext.message || "",
                                                            message.workspaceRepairContext.stdout || "",
                                                            message.workspaceRepairContext.stderr || "",
                                                        ].filter(Boolean).join("\n")}
                                                    </pre>
                                                </details>
                                            ) : null}
                                            <div className="mt-3 flex flex-wrap items-center gap-2">
                                                {message.workspaceRepairStatus === "RUNNING" ? (
                                                    <span className="text-xs font-semibold text-amber-800">{connectionFailure ? "Reconnecting the preview…" : "I’m inspecting and repairing the project…"}</span>
                                                ) : message.workspaceRepairStatus === "DONE" ? (
                                                    <span className="text-xs font-semibold text-emerald-700">{connectionFailure ? "Preview restart requested." : "Repair request sent."}</span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        disabled={isLoading}
                                                        onClick={() => {
                                                            if (isLoading) return;
                                                            if (connectionFailure) {
                                                                requestPreviewForceFresh({ appId, reason: "agent-preview-connection-recovery" });
                                                                setMessages((prev) => prev.map((item) => item.id === message.id ? { ...item, workspaceRepairStatus: "DONE" as const } : item));
                                                                return;
                                                            }
                                                            const prompt = String(message.workspaceRepairPrompt || "").trim();
                                                            if (!prompt) return;
                                                            setMessages((prev) => prev.map((item) => item.id === message.id
                                                                ? { ...item, workspaceRepairStatus: "RUNNING" as const }
                                                                : item));
                                                            void sendMessage({
                                                                forcedInput: prompt,
                                                                forcedWorkspaceRepairContext: message.workspaceRepairContext || null,
                                                                allowWhenChatDisabled: true,
                                                                hideUserMessage: true,
                                                            }).finally(() => {
                                                                setMessages((prev) => prev.map((item) => item.id === message.id
                                                                    ? { ...item, workspaceRepairStatus: "DONE" as const }
                                                                    : item));
                                                            });
                                                        }}
                                                        className="inline-flex items-center rounded-full bg-[#FF8D21] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#D96E11] disabled:cursor-not-allowed disabled:opacity-50"
                                                    >
                                                        {connectionFailure ? "Retry preview" : "Retry repair"}
                                                    </button>
                                                )}
                                                {message.restorePointId ? (
                                                    <span className="text-[11px] text-amber-800">Your saved change can still be reverted.</span>
                                                ) : null}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            ) : null}

                            {message.role === "assistant" && String(message.id || "").startsWith("edit_plan_details_") ? (
                                (() => {
                                    const feedbackState = summaryFeedbackStateByMessageId[message.id] || null;
                                    const hasCopyablePrompt = Boolean(message.summaryFeedbackContext || latestSummaryFeedbackContextRef.current);
                                    if (feedbackState === "up" || feedbackState === "down") return null;
                                    return (
                                        <div className="mt-3 flex flex-col items-center justify-center gap-2 text-center">
                                            <div className="text-[11px] font-medium text-neutral-500">How was this response?</div>
                                            <div className="flex items-center justify-center gap-4">
                                                <button
                                                    type="button"
                                                    title="Good response"
                                                    aria-label="Good response"
                                                    disabled={feedbackState === "sending"}
                                                    onClick={() => {
                                                        void submitSummaryFeedback(message, "up");
                                                    }}
                                                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-600 transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
                                                >
                                                    <ThumbsUp className="h-4 w-4" />
                                                </button>
                                                <button
                                                    type="button"
                                                    title="Needs improvement"
                                                    aria-label="Needs improvement"
                                                    disabled={feedbackState === "sending"}
                                                    onClick={() => {
                                                        void submitSummaryFeedback(message, "down");
                                                    }}
                                                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-600 transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
                                                >
                                                    <ThumbsDown className="h-4 w-4" />
                                                </button>
                                            </div>
                                            {feedbackState === "sending" ? (
                                                <div className="text-[10px] text-neutral-400">Sending feedback...</div>
                                            ) : feedbackState === "error" ? (
                                                <div className="text-[10px] text-red-500">Could not send feedback. Try again.</div>
                                            ) : null}
                                        </div>
                                    );
                                })()
                            ) : null}

                            {message.role === "assistant" && message.debugDetails && process.env.NODE_ENV !== "production" ? (
                                <details className="mt-3 rounded-2xl border border-neutral-200 bg-white/90 px-3 py-2 text-left">
                                    <summary className="inline-flex cursor-pointer list-none items-center justify-center rounded-full border border-blue-200 bg-blue-50 p-1 text-blue-600 hover:bg-blue-100">
                                        <Info className="h-3.5 w-3.5" />
                                    </summary>
                                    <pre className="mt-2 whitespace-pre-wrap break-words text-[11px] leading-5 text-neutral-600">
                                        {message.debugDetails}
                                    </pre>
                                </details>
                            ) : null}

                            {message.supabaseContinuationPrompt && message.supabaseContinuationStatus === "PENDING" ? (
                                <div className="mt-3 flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        disabled={isLoading}
                                        onClick={() => {
                                            const prompt = String(message.supabaseContinuationPrompt || "").trim();
                                            const blocked = isLoading;
                                            if (!prompt || blocked) return;

                                            setMessages((prev) =>
                                                prev.map((m) =>
                                                    m.id === message.id
                                                        ? { ...m, supabaseContinuationStatus: "CONTINUE" as const }
                                                        : m,
                                                ),
                                            );

                                            void sendMessage({ forcedInput: prompt, allowWhenChatDisabled: true });
                                        }}
                                        className="inline-flex items-center rounded-full bg-[#FF8D21] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#D96E11] disabled:opacity-50"
                                    >
                                        Continue request
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isLoading}
                                        onClick={() => {
                                            if (isLoading) return;
                                            setMessages((prev) => [
                                                ...prev.map((m) =>
                                                    m.id === message.id
                                                        ? { ...m, supabaseContinuationStatus: "DISMISS" as const }
                                                        : m,
                                                ),
                                                {
                                                    id: `supabase_continue_dismiss_${Date.now()}`,
                                                    role: "assistant",
                                                    content: "No problem, I won’t continue that request unless you ask.",
                                                    timestamp: new Date(),
                                                    type: "text",
                                                },
                                            ]);
                                        }}
                                        className="inline-flex items-center rounded-full border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 transition hover:bg-black/5 disabled:opacity-50"
                                    >
                                        Dismiss
                                    </button>
                                </div>
                            ) : null}

                            {message.dbSetupPrompt && message.dbSetupStatus === "PENDING" ? (
                                <div className="mt-3 flex flex-wrap gap-2">
                                    {allowDatabaseSetupUi ? (
                                        <button
                                            type="button"
                                            disabled={isLoading}
                                            onClick={() => {
                                                const blocked = isLoading;
                                                if (blocked) return;

                                                setMessages((prev) =>
                                                    prev.map((m) =>
                                                        m.id === message.id
                                                            ? { ...m, dbSetupStatus: "CONNECT" as const }
                                                            : m,
                                                    ),
                                                );

                                                // Always open the Supabase integration popup from this CTA,
                                                // even if already connected, so users can immediately manage/reconnect.
                                                setShowDatabaseSetup(true);
                                                setShowSupabaseAdvanced(false);
                                                setShowSupabaseSetup(true);
                                            }}
                                            className="inline-flex items-center rounded-full bg-[#FF8D21] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#D96E11] disabled:opacity-50"
                                        >
                                            Connect Supabase
                                        </button>
                                    ) : null}

                                    <button
                                        type="button"
                                        disabled={isLoading}
                                        onClick={() => {
                                            const blocked = isLoading;
                                            if (blocked) return;

                                            const prompt = String(message.dbSetupPrompt || "").trim();
                                            if (!prompt) return;

                                            setMessages((prev) =>
                                                prev.map((m) =>
                                                    m.id === message.id
                                                        ? { ...m, dbSetupStatus: "BASIC" as const }
                                                        : m,
                                                ),
                                            );

                                            const forcedInput = `${prompt}\n\nContinue without Supabase or any database setup. Build a basic version that does not require database persistence. Use UI/in-memory behavior only, and do not store auth credentials or passwords.`;
                                            void sendMessage({ forcedInput, allowWhenChatDisabled: true });
                                        }}
                                        className="inline-flex items-center rounded-full bg-[#111827] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-black disabled:opacity-50"
                                    >
                                        Continue with basic version
                                    </button>

                                    <button
                                        type="button"
                                        disabled={isLoading}
                                        onClick={() => {
                                            const blocked = isLoading;
                                            if (blocked) return;

                                            setMessages((prev) => [
                                                ...prev.map((m) =>
                                                    m.id === message.id
                                                        ? { ...m, dbSetupStatus: "DISMISS" as const }
                                                        : m,
                                                ),
                                                {
                                                    id: `db_setup_choice_dismiss_${Date.now()}`,
                                                    role: "assistant",
                                                    content: "No problem. Ask anytime if you want to connect a database or continue with a basic version.",
                                                    timestamp: new Date(),
                                                    type: "text",
                                                },
                                            ]);
                                        }}
                                        className="inline-flex items-center rounded-full border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 transition hover:bg-black/5 disabled:opacity-50"
                                    >
                                        Dismiss
                                    </button>
                                </div>
                            ) : null}

                            {message.restorePointsCard ? (
                                <div className="mt-2 space-y-4 p-1">
                                    {chatRestorePointsLoading ? (
                                        <div className="text-xs text-neutral-500">Loading latest restore point...</div>
                                    ) : null}

                                    {chatRestorePointsError ? (
                                        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                                            {chatRestorePointsError}
                                        </div>
                                    ) : null}

                                    {!chatRestorePointsLoading && chatRestorePoints.length === 0 ? (
                                        <div className="text-xs text-neutral-500">No restore point available yet.</div>
                                    ) : null}

                                    {preferredChatRestorePoint ? (
                                        (() => {
                                            const point = preferredChatRestorePoint;
                                            const isUndoBusy = chatRestorePointRevertingId === point.restorePointId;
                                            const reasonText = String(point.reason || "").trim();
                                            return (
                                                <div className="text-sm text-neutral-800 space-y-4">
                                                    {reasonText ? (
                                                        <details className="group w-full rounded-3xl border border-neutral-200 bg-white/90 shadow-lg shadow-black/5">
                                                            <summary className="flex w-full cursor-pointer list-none items-center gap-2 px-4 py-4">
                                                                <div className="min-w-0 flex-1 truncate font-medium text-neutral-900 text-sm">
                                                                    {reasonText}
                                                                </div>
                                                                <ChevronDown className="h-4 w-4 shrink-0 text-neutral-500 transition-transform group-open:rotate-180" />
                                                            </summary>
                                                            <div className="border-t border-neutral-200 bg-neutral-50/40 px-4 py-4">
                                                                <p className="text-sm text-neutral-800 whitespace-pre-wrap break-words">{reasonText}</p>
                                                            </div>
                                                        </details>
                                                    ) : null}
                                                    <div className="flex items-center gap-2">
                                                        <button
                                                            type="button"
                                                            disabled={!point.restorable || isUndoBusy || isRestoreBusy}
                                                            onClick={() => void revertChatRestorePoint(point.restorePointId)}
                                                            className="rounded-full bg-[#FF8D21] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#D96E11] disabled:cursor-not-allowed disabled:opacity-50"
                                                        >
                                                            {isUndoBusy ? "Undoing..." : "Undo"}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={isRestoreBusy}
                                                            onClick={() => void keepRestorePoint(point.restorePointId)}
                                                            className="rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 transition hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
                                                        >
                                                            Keep
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })()
                                    ) : null}
                                </div>
                            ) : null}

                            {message.stagedBundleId ? (
                                <div className="mt-2 text-[11px] text-gray-600">
                                    Code changes are staged (not saved) and will apply after the database update.
                                </div>
                            ) : null}
                            {/* Prominent warning/info for risky or pending migrations */}
                            {message.migrationProposalId && message.migrationSql && (message.migrationStatus === "PENDING" || message.migrationStatus === "APPLYING") && (
                                <div className={`my-3 flex items-center gap-2 ${message.migrationDestructive ? "text-amber-700" : "text-blue-700"}`}>
                                    {message.migrationDestructive ? (
                                        <AlertTriangle className="h-5 w-5" />
                                    ) : (
                                        <Database className="h-5 w-5" />
                                    )}
                                    <span className="font-bold text-base">
                                        Database update required
                                    </span>
                                </div>
                            )}

                            {message.role === "assistant" && message.id === editPlanFilesCardMessageId && activeEditPlanJob && showFileChangesCardBubble ? (
                                <div className="mt-3 flex justify-start">
                                    <div className="w-full max-w-none px-0 py-0 shadow-none">
                                        <EditPlanJobStatusCard
                                            job={activeEditPlanJob}
                                            applyStatusMessage={editPlanApplyStatusMessage}
                                            onRetry={
                                                (activeEditPlanJob.status === "failed" || activeEditPlanJob.status === "expired") && lastEditPlanPromptRef.current?.trim()
                                                    ? () => {
                                                        const jobKey = activeEditPlanJob.jobId || activeEditPlanJob.requestId || activeEditPlanJob.statusUrl || "";
                                                        const requestMeta = editPlanJobRequestMetaRef.current[jobKey]
                                                            || (activeEditPlanJob.statusUrl ? editPlanJobRequestMetaRef.current[`status:${activeEditPlanJob.statusUrl}`] : undefined)
                                                            || (activeEditPlanJob.requestId ? editPlanJobRequestMetaRef.current[`req:${activeEditPlanJob.requestId}`] : undefined)
                                                            || (activeEditPlanJob.jobId ? editPlanJobRequestMetaRef.current[activeEditPlanJob.jobId] : undefined)
                                                            || null;
                                                        const retryPrompt = String(requestMeta?.query || lastEditPlanPromptRef.current || "").trim();
                                                        const retryCurrentPath = typeof requestMeta?.currentPath === "string"
                                                            ? (requestMeta.currentPath.trim() || null)
                                                            : null;
                                                        if (!retryPrompt) return;
                                                        void sendMessage({
                                                            forcedInput: retryPrompt,
                                                            forcedCurrentPath: retryCurrentPath,
                                                            allowWhenChatDisabled: true,
                                                            hideUserMessage: true,
                                                            bypassInitialSearch: true,
                                                        });
                                                    }
                                                    : undefined
                                            }
                                            onDismiss={
                                                isActiveEditPlanJobStatus(activeEditPlanJob.status)
                                                    ? undefined
                                                    : () => {
                                                        editPlanJobVersionRef.current += 1;
                                                        setActiveEditPlanJob(null);
                                                    }
                                            }
                                        />
                                    </div>
                                </div>
                            ) : null}

                            {message.migrationProposalId && message.migrationSql ? (
                                <div className="mt-3 space-y-2">
                                    <div className="rounded border border-gray-200 bg-white/70 p-3">
                                        {/* <div className="flex items-center justify-between gap-3"> */}
                                        {/* <div className="min-w-0"> */}
                                        {/* <div className="flex items-center gap-2 text-xs font-semibold text-gray-800">
                                                    {message.migrationDestructive ? (
                                                        <AlertTriangle className="h-4 w-4 text-amber-600" />
                                                    ) : null}
                                                    <span>
                                                        Database update
                                                    </span>
                                                </div> */}
                                        {/* </div> */}
                                        <div className="flex items-center gap-2 flex-shrink-0">
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    setShowMigrationSqlByMessageId((prev) => ({
                                                        ...prev,
                                                        [message.id]: !prev[message.id],
                                                    }))
                                                }
                                                className="px-2 py-1 text-xs bg-white border border-gray-300 rounded hover:bg-gray-50"
                                                title="Show advanced SQL"
                                            >
                                                {showMigrationSqlByMessageId[message.id] ? (
                                                    <span className="inline-flex items-center gap-1">
                                                        <ChevronUp className="h-3 w-3" /> Hide SQL
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-1">
                                                        <ChevronDown className="h-3 w-3" /> Show SQL
                                                    </span>
                                                )}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setMigrationReviewMessageId(message.id);
                                                    setMigrationAcknowledge(false);
                                                    setMigrationConfirmText("");
                                                    setMigrationShowSqlInModal(false);
                                                }}
                                                disabled={Boolean(message.migrationStatus === "APPLIED")}
                                                className="px-2 py-1 text-xs bg-white border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50"
                                                title={message.migrationDestructive ? "Review & apply (risky)" : "Review & apply"}
                                            >
                                                {message.migrationStatus === "APPLIED" ? "Applied" : "Review & Apply"}
                                            </button>
                                        </div>
                                        {/* </div> */}

                                        {showMigrationSqlByMessageId[message.id] && (
                                            <pre className="mt-2 max-h-56 overflow-auto rounded bg-white border border-gray-200 p-2 text-[11px] leading-relaxed whitespace-pre-wrap">
                                                {message.migrationSql}
                                            </pre>
                                        )}

                                        {message.migrationStatus === "FAILED" ? (
                                            <div className="mt-3 rounded border border-red-200 bg-red-50 p-2 text-xs text-red-900">
                                                <div className="font-semibold">Database update failed</div>
                                                {message.migrationRelationName ? (
                                                    <div className="mt-1">Missing item: {message.migrationRelationName}</div>
                                                ) : null}
                                                {message.migrationErrorCode ? (
                                                    <div className="mt-1">Error code: {message.migrationErrorCode}</div>
                                                ) : null}
                                                <div className="mt-2 flex flex-wrap items-center gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setMigrationReviewMessageId(message.id);
                                                            setMigrationAcknowledge(false);
                                                            setMigrationConfirmText("");
                                                            setMigrationShowSqlInModal(false);
                                                        }}
                                                        className="px-2 py-1 text-xs bg-white border border-red-300 rounded hover:bg-red-100"
                                                    >
                                                        Retry apply
                                                    </button>
                                                    {message.migrationCanRegenerate && message.migrationRetryPrompt ? (
                                                        <button
                                                            type="button"
                                                            disabled={isLoading}
                                                            onClick={() => {
                                                                void sendMessage({ forcedInput: message.migrationRetryPrompt });
                                                            }}
                                                            className="px-2 py-1 text-xs bg-white border border-red-300 rounded hover:bg-red-100 disabled:opacity-50"
                                                        >
                                                            Regenerate update
                                                        </button>
                                                    ) : null}
                                                </div>
                                            </div>
                                        ) : null}
                                    </div>
                                </div>
                            ) : null}

                            {message.restorePointId && !message.editPlanRetryPrompt && (
                                <div className="mt-2 space-y-2">
                                    {(() => {
                                        const detail = restorePointDetailsById[message.restorePointId!];
                                        const summary = summarizeRestorePointDiff(detail);
                                        if (summary.length === 0) return null;

                                        return (
                                            <div className="rounded-2xl bg-white p-4 shadow-sm">
                                                <div className="space-y-3">
                                                    {summary.map((entry) => (
                                                        <button
                                                            key={entry.path}
                                                            type="button"
                                                            onClick={() => setActiveRestorePointPreview({ restorePointId: message.restorePointId!, path: entry.path })}
                                                            className="w-full rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-left shadow-sm transition hover:border-[#FF8D21]/25 hover:bg-neutral-50 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21]/30"
                                                        >
                                                            <div className="flex items-center justify-between gap-3">
                                                                <div className="min-w-0 text-sm font-semibold text-neutral-900 truncate">{entry.path}</div>
                                                                <div className="flex shrink-0 items-center gap-2 text-[11px] font-semibold">
                                                                    <span className="text-emerald-700">+{entry.added}</span>
                                                                    <span className="text-rose-700">-{entry.removed}</span>
                                                                </div>
                                                            </div>
                                                            <div className="mt-1 text-[11px] text-neutral-500">
                                                                {entry.beforeLines} lines before • {entry.afterLines} lines after
                                                            </div>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                </div>
                            )}
                            <div className="mt-2 flex items-center justify-between gap-2">
                                <div className="text-xs opacity-70">
                                    {isHydrated && message.timestamp.toLocaleTimeString()}
                                </div>
                                <div className="flex items-center gap-1">
                                    <button
                                        type="button"
                                        onClick={() => void copyMessageText(message)}
                                        className={`rounded p-1 transition-colors ${message.role === "user" ? "text-white/90 hover:text-white hover:bg-white/15" : "text-gray-500 hover:text-gray-900 hover:bg-black/5"}`}
                                        title={copiedMessageId === message.id ? "Copied" : "Copy message"}
                                        aria-label={copiedMessageId === message.id ? "Copied" : "Copy message"}
                                    >
                                        {copiedMessageId === message.id ? (
                                            <Check className="h-3.5 w-3.5" />
                                        ) : (
                                            <Copy className="h-3.5 w-3.5" />
                                        )}
                                    </button>
                                    {message.role === "assistant" && message.retryPrompt && isRetryableAiStatus(message.retryStatus) ? (
                                        <button
                                            type="button"
                                            disabled={isLoading}
                                            onClick={() => {
                                                const prompt = String(message.retryPrompt || "").trim();
                                                if (!prompt || isLoading) return;
                                                void sendMessage({ forcedInput: prompt });
                                            }}
                                            className="rounded p-1 transition-colors text-gray-500 hover:text-gray-900 hover:bg-black/5 disabled:opacity-50"
                                            title={message.retryStatus === 422 ? "Retry with broader search" : "Retry request"}
                                            aria-label={message.retryStatus === 422 ? "Retry with broader search" : "Retry request"}
                                        >
                                            <RotateCcw className="h-3.5 w-3.5" />
                                        </button>
                                    ) : null}
                                    {message.role === "assistant" && message.editPlanRetryPrompt ? (
                                        <button
                                            type="button"
                                            disabled={isLoading}
                                            onClick={() => {
                                                if (isLoading) return;
                                                const retryPrompt = String(message.editPlanRetryPrompt || "").trim();
                                                const prompt = retryPrompt && retryPrompt.toLowerCase() !== "retry apply"
                                                    ? retryPrompt
                                                    : String(lastEditPlanPromptRef.current || "").trim();
                                                const retryCurrentPath = typeof message.editPlanRetryCurrentPath === "string"
                                                    ? (message.editPlanRetryCurrentPath.trim() || null)
                                                    : null;
                                                if (!prompt) return;
                                                void sendMessage({
                                                    forcedInput: prompt,
                                                    forcedCurrentPath: retryCurrentPath,
                                                    allowWhenChatDisabled: true,
                                                    hideUserMessage: true,
                                                    bypassInitialSearch: true,
                                                });
                                            }}
                                            className="rounded p-1 transition-colors text-gray-500 hover:text-gray-900 hover:bg-black/5 disabled:opacity-50"
                                            title="Retry apply"
                                            aria-label="Retry apply"
                                        >
                                            <RotateCcw className="h-3.5 w-3.5" />
                                        </button>
                                    ) : null}
                                    {message.role === "assistant" && message.editPlanRebuildPrompt && hasPreviewIssueFixRequest ? (
                                        <button
                                            type="button"
                                            disabled={isLoading}
                                            onClick={() => {
                                                if (isLoading) return;
                                                onPreviewIssueFixRequest?.();
                                            }}
                                            className="rounded p-1 transition-colors text-gray-500 hover:text-gray-900 hover:bg-black/5 disabled:opacity-50"
                                            title="Rebuild app"
                                            aria-label="Rebuild app"
                                        >
                                            <RefreshCw className="h-3.5 w-3.5" />
                                        </button>
                                    ) : null}
                                    <button
                                        type="button"
                                        onClick={() => dismissMessage(message.id)}
                                        className={`rounded p-1 transition-colors ${message.role === "user" ? "text-white/90 hover:text-white hover:bg-white/15" : "text-gray-500 hover:text-gray-900 hover:bg-black/5"}`}
                                        title="Dismiss message"
                                        aria-label="Dismiss message"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                    );
                })}
                {showSuggestions ? (
                    <div className="hidden justify-start md:flex">
                        <div data-chat-role="assistant" className="app-builder-chat-bubble relative max-w-[82%] rounded-[1.35rem] border border-[#FF8D21]/14 bg-[linear-gradient(180deg,rgba(255,251,248,0.98),rgba(255,255,255,0.95))] px-4 py-3 text-neutral-900 shadow-[0_12px_28px_rgba(15,23,42,0.08)]">
                            <div className="mb-2 flex items-center justify-between gap-4 text-sm font-medium" style={{ color: "var(--text-primary)" }}>
                                <span>A few ideas for your next edit</span>
                                <button type="button" aria-label="Dismiss suggestions" onClick={() => { suggestionsDismissed.current = true; setShowSuggestions(false); }} className="rounded p-1 text-neutral-500 transition hover:bg-black/5 hover:text-neutral-900">
                                    <X className="h-3.5 w-3.5" />
                                </button>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {NEXT_EDIT_SUGGESTION_SETS[suggestionSetIndex].map((suggestion) => (
                                    <button key={suggestion} type="button" onClick={() => { setInput(suggestion); setShowSuggestions(false); inputRef.current?.focus(); }} className="rounded-full border px-2.5 py-1.5 text-xs transition hover:border-[#FF8D21]" style={{ borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}>
                                        {suggestion}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                ) : null}
                {agentMode === "v3" && (isLoading || Boolean(activeEditPlanJob && !isEditPlanJobTerminalStatus(String(activeEditPlanJob.status)))) && (
                    <div className="pl-4">
                        <WorkspaceAgentLoader />
                    </div>
                )}
                {agentMode !== "v3" && isLoading && !activeEditPlanJob && (
                    <div className="flex justify-start">
                        <div className="app-builder-agent-loader-bubble max-w-[82%] rounded-2xl border border-gray-200 bg-white p-3 shadow-[0_10px_24px_rgba(15,23,42,0.05)]">
                            <div className="flex items-center gap-2">
                                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-accent"></div>
                                <span className="text-sm text-gray-700">Working on it</span>
                            </div>
                        </div>
                    </div>
                )}
                {editPlanApplyLoaderMessage && !isLoading && (
                    <div className="flex justify-start">
                        <div className="app-builder-agent-loader-bubble max-w-[82%] rounded-2xl border border-gray-200 bg-white p-3 shadow-[0_10px_24px_rgba(15,23,42,0.05)]">
                            <div className="flex items-center gap-2">
                                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-accent"></div>
                                <span className="text-sm text-gray-700">{editPlanApplyLoaderMessage}</span>
                            </div>
                        </div>
                    </div>
                )}
                {showIntroTyping && messages.length > 0 ? (
                    <div className="flex justify-start">
                        <div className="app-builder-agent-loader-bubble rounded-[1.35rem] border border-[#FF8D21]/14 bg-[linear-gradient(180deg,rgba(255,251,248,0.98),rgba(255,255,255,0.95))] px-4 py-2 text-sm text-neutral-700 shadow-[0_12px_28px_rgba(15,23,42,0.08)]">
                            typing...
                        </div>
                    </div>
                ) : null}
                <div ref={messagesEndRef} />
            </div>
                            {activeRestorePointPreviewData && typeof document !== "undefined" ? createPortal(
                                <div
                                    className="fixed inset-0 z-[17000] flex items-center justify-center bg-black/30 p-3 sm:p-6"
                                    onMouseDown={(e) => {
                                        if (e.target === e.currentTarget) setActiveRestorePointPreview(null);
                                    }}
                                >
                                    <div className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-[0_28px_80px_rgba(15,23,42,0.25)] sm:max-h-[calc(100dvh-3rem)] sm:rounded-3xl">
                                        <div className="flex items-start justify-between gap-3 border-b border-neutral-200 px-4 py-3 sm:px-5 sm:py-4">
                                            <div className="min-w-0">
                                                <div className="text-sm font-semibold text-neutral-900">File diff preview</div>
                                                <div className="mt-0.5 break-all text-[11px] sm:text-xs text-neutral-500">{activeRestorePointPreviewData.path}</div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setActiveRestorePointPreview(null)}
                                                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"
                                                aria-label="Close diff preview"
                                            >
                                                <X className="h-4 w-4" />
                                            </button>
                                        </div>
                                        <div className="grid min-h-0 gap-0 overflow-y-auto md:grid-cols-2">
                                            <div className="border-b border-neutral-200 md:border-b-0 md:border-r md:border-neutral-200">
                                                <div className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700">Replaced / removed</div>
                                                <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words bg-[#fffafa] px-4 py-4 text-[11px] leading-5 text-rose-950 sm:text-[12px] sm:leading-6">
                                                    <span className="text-rose-700">{activeRestorePointPreviewData.preview.before || "(empty)"}</span>
                                                </pre>
                                            </div>
                                            <div>
                                                <div className="border-b border-emerald-100 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-700">New / added</div>
                                                <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words bg-[#fbfffb] px-4 py-4 text-[11px] leading-5 text-emerald-950 sm:text-[12px] sm:leading-6">
                                                    <span className="text-emerald-700">{activeRestorePointPreviewData.preview.after || "(empty)"}</span>
                                                </pre>
                                            </div>
                                        </div>
                                    </div>
                                </div>,
                                document.body,
                            ) : null}
            {databaseConnections.length > 0 && (
                <div className="px-4 py-2 border-t bg-white flex-shrink-0">
                    <div className="flex items-center gap-2 text-sm text-gray-600">
                        <Database className="w-4 h-4" />
                        <span>Connected databases:</span>
                        {databaseConnections.map((db) => (
                            <span key={db.id} className="bg-black/5 text-gray-800 px-2 py-1 rounded text-xs">
                                {db.name}
                            </span>
                        ))}
                    </div>
                </div>
            )}

            {/* Database Setup */}
            {allowDatabaseSetupUi && showDatabaseSetup && (
                <div className="px-4 py-3 border-t bg-black/5 rounded-lg flex-shrink-0">
                    <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                            <Database className="w-4 h-4 text-[#FF8D21]" />
                            <span className="font-medium text-gray-900">Connect a Database</span>
                        </div>
                        <button
                            onClick={() => setShowDatabaseSetup(false)}
                            className="text-gray-600 hover:text-gray-900"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                    <p className="text-sm text-gray-700 mb-3">
                        Add a database connection to enable data persistence, user accounts, and dynamic content.
                    </p>
                    <div className="grid grid-cols-1 gap-2">
                        <button
                            onClick={() => {
                                if (isSupabaseConnected) return;
                                setShowSupabaseAdvanced(false);
                                setShowSupabaseSetup(true);
                            }}
                            disabled={isSupabaseConnected}
                            className="flex items-center gap-3 px-4 py-3 bg-white rounded-lg text-sm hover:bg-black/5 transition-colors"
                        >
                            <div className="w-8 h-8 rounded-lg overflow-hidden bg-white flex items-center justify-center">
                                <img
                                    src="/images/supabase.webp"
                                    alt="Supabase"
                                    className="w-full h-full object-cover"
                                    draggable={false}
                                />
                            </div>
                            <div className="text-left">
                                <div className="font-semibold text-gray-900">Supabase</div>
                                <div className="text-xs text-gray-600">
                                    {isSupabaseConnected
                                        ? (
                                            <>
                                                <span className={supabaseDbReachable === false ? "text-red-600" : supabaseDbReachable === true ? "text-green-700" : "text-gray-600"}>
                                                    {supabaseDbReachable === false ? "Unreachable" : supabaseDbReachable === true ? "Healthy" : "Connected"}
                                                </span>
                                                {(supabaseProjectName || supabaseProjectRef) ? (
                                                    <span className="ml-1 font-medium text-gray-800">
                                                        &mdash; {supabaseProjectName || supabaseProjectRef}
                                                    </span>
                                                ) : null}
                                            </>
                                        )
                                        : "PostgreSQL with auth & real-time. Click here to get started."}
                                </div>
                            </div>
                        </button>
                    </div>
                </div>
            )}

            {/* Supabase Setup Modal */}
            {allowDatabaseSetupUi && showSupabaseSetup && (
                <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
                    <div className="bg-white rounded-2xl border border-black/10 shadow-xl p-6 max-w-md w-full mx-4">
                        <div className="flex items-center justify-between mb-4">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg overflow-hidden bg-white flex items-center justify-center">
                                    <img
                                        src="/images/supabase.webp"
                                        alt="Supabase"
                                        className="w-full h-full object-cover"
                                        draggable={false}
                                    />
                                </div>
                                <h3 className="text-lg font-semibold">Connect Database</h3>
                            </div>
                            <button
                                onClick={() => {
                                    setShowSupabaseSetup(false);
                                    setShowSupabaseAdvanced(false);
                                }}
                                className="text-gray-400 hover:text-gray-600"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="space-y-4">
                            <div className="rounded-xl border border-black/10 bg-white p-3">
                                <div className="text-sm font-semibold text-gray-900">Recommended</div>
                                <div className="text-sm text-gray-700 mt-1">
                                    Create a new database. This enables you to begin storing user or product data.
                                </div>
                            </div>

                            <div className="flex gap-3">
                                <button
                                    onClick={handleCreateSupabaseProject}
                                    className="flex-1 bg-[#FF8D21] text-white py-2 px-4 rounded-full hover:bg-[#D96E11] text-sm transition-colors"
                                >
                                    Create
                                </button>
                                <a
                                    href="https://supabase.com/dashboard"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="shrink-0 px-3 py-2 rounded-full border border-black/10 hover:bg-gray-50 text-sm text-gray-700 flex items-center gap-2"
                                >
                                    Dashboard <ExternalLink className="w-4 h-4" />
                                </a>
                            </div>

                            <button
                                onClick={() => setShowSupabaseAdvanced((v) => !v)}
                                className="w-full text-left px-3 py-2 rounded-xl border border-black/10 hover:bg-gray-50 text-sm text-gray-800 flex items-center justify-between"
                            >
                                <span className="font-semibold">I already have a database</span>
                                {showSupabaseAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>

                            {showSupabaseAdvanced ? (
                                <div className="space-y-3 rounded-xl border border-black/10 bg-white p-3">
                                    <div className="text-xs text-gray-600">
                                        Manual connections require pasting keys. Use only if you already have a Supabase project.
                                    </div>

                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">
                                            Project Reference ID (or Supabase URL)
                                        </label>
                                        <input
                                            type="text"
                                            value={existingSupabaseProjectRef}
                                            onChange={(e) => setExistingSupabaseProjectRef(e.target.value)}
                                            placeholder="abcdefghijklmnopqrst  or  https://abcdefghijklmnopqrst.supabase.co"
                                            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#FF8D21]"
                                        />
                                        <p className="text-xs text-gray-500 mt-1">
                                            In the URL: <span className="font-mono">https://&lt;project-ref&gt;.supabase.co</span>
                                        </p>
                                    </div>

                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Anon Key</label>
                                        <input
                                            type="password"
                                            value={existingSupabaseAnonKey}
                                            onChange={(e) => setExistingSupabaseAnonKey(e.target.value)}
                                            placeholder="eyJhbGciOi..."
                                            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#FF8D21]"
                                        />
                                        <p className="text-xs text-gray-500 mt-1">
                                            Supabase Dashboard → Settings → API → Project API keys
                                        </p>
                                    </div>

                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Service Role Key (optional)</label>
                                        <input
                                            type="password"
                                            value={existingSupabaseServiceRoleKey}
                                            onChange={(e) => setExistingSupabaseServiceRoleKey(e.target.value)}
                                            placeholder="eyJhbGciOi..."
                                            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#FF8D21]"
                                        />
                                        <p className="text-xs text-gray-500 mt-1">
                                            Only if you need server-side admin access. Keep this secret.
                                        </p>
                                    </div>

                                    <button
                                        onClick={handleConnectExistingSupabaseProject}
                                        className="w-full bg-black text-white py-2 px-4 rounded-full hover:bg-black/90 transition-colors font-semibold"
                                    >
                                        Connect Existing Project
                                    </button>
                                </div>
                            ) : null}
                        </div>
                    </div>
                </div>
            )}

            {/* Migration Review & Apply Modal (non-coder friendly guardrails) */}
            {migrationReviewMessageId ? (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
                    <div className="bg-white rounded-lg p-6 max-w-lg w-full mx-4">
                        {(() => {
                            const msg = messages.find((m) => m.id === migrationReviewMessageId);
                            const proposalId = msg?.migrationProposalId || "";
                            const destructive = Boolean(msg?.migrationDestructive);
                            const isApplying = proposalId ? Boolean(applyingMigrationIds[proposalId]) : false;
                            const typedOk = destructive ? migrationConfirmText.trim().toLowerCase() === "apply" : true;
                            const dbBlocksApply = isSupabaseConnected && supabaseDbReachable === false;
                            const canApply = Boolean(proposalId) && migrationAcknowledge && typedOk && !isApplying && !dbBlocksApply;

                            return (
                                <>
                                    <div className="flex items-start justify-between gap-3 mb-4">
                                        <div className="flex items-start gap-3">
                                            <div className={`mt-0.5 h-9 w-9 rounded-lg flex items-center justify-center ${destructive ? "bg-amber-50" : "bg-green-50"}`}>
                                                {destructive ? (
                                                    <AlertTriangle className="h-5 w-5 text-amber-700" />
                                                ) : (
                                                    <Database className="h-5 w-5 text-green-700" />
                                                )}
                                            </div>
                                            <div>
                                                <h3 className="text-lg font-semibold text-gray-900">
                                                    Review database update
                                                </h3>
                                                <div className="text-sm text-gray-600">
                                                    This may change your database schema or data. Proceed carefully.
                                                </div>
                                                {proposalId ? (
                                                    <div className="mt-1 text-xs text-gray-500">ID: {proposalId}</div>
                                                ) : null}
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => setMigrationReviewMessageId(null)}
                                            className="text-gray-400 hover:text-gray-600"
                                            type="button"
                                            aria-label="Close"
                                        >
                                            <X className="w-5 h-5" />
                                        </button>
                                    </div>

                                    {isSupabaseConnected ? (
                                        supabaseDbReachable === false ? (
                                            <div className={`mt-4 rounded-md border p-3 text-sm ${
                                                supabaseDbReason === "project_paused" || supabaseDbReason === "timeout_or_network"
                                                    ? "border-amber-200 bg-amber-50 text-amber-900"
                                                    : "border-red-200 bg-red-50 text-red-800"
                                            }`}>
                                                <div className="font-semibold">
                                                    {supabaseDbReason === "project_paused"
                                                        ? "Supabase project is paused"
                                                        : supabaseDbReason === "timeout_or_network"
                                                          ? "Database still resuming…"
                                                          : "Supabase is connected, but the database is unreachable"}
                                                </div>
                                                <div className={`mt-1 text-sm whitespace-pre-wrap ${
                                                    supabaseDbReason === "project_paused" || supabaseDbReason === "timeout_or_network"
                                                        ? "text-amber-800"
                                                        : "text-red-700"
                                                }`}>
                                                    {supabaseDbStatusText || "Database not reachable (project may be paused or deleted)."}
                                                </div>
                                                <div className="mt-2 flex items-center gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => void checkSupabaseDbHealth({ silent: true })}
                                                        className={`px-2 py-1 text-xs bg-white rounded ${
                                                            supabaseDbReason === "project_paused" || supabaseDbReason === "timeout_or_network"
                                                                ? "border border-amber-200 hover:bg-amber-50"
                                                                : "border border-red-200 hover:bg-red-50"
                                                        }`}
                                                    >
                                                        Re-check
                                                    </button>
                                                    {supabaseDbLastCheckedAt ? (
                                                        <span className={`text-[11px] ${
                                                            supabaseDbReason === "project_paused" || supabaseDbReason === "timeout_or_network"
                                                                ? "text-amber-700/80"
                                                                : "text-red-700/80"
                                                        }`}>
                                                            Last checked {Math.max(1, Math.round((Date.now() - supabaseDbLastCheckedAt) / 1000))}s ago
                                                        </span>
                                                    ) : null}
                                                </div>
                                            </div>
                                        ) : supabaseDbReachable === null ? (
                                            <div className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800">
                                                Checking Supabase database reachability…
                                            </div>
                                        ) : null
                                    ) : null}

                                    {/* <div className="rounded-md border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800">
                                        <div className="font-semibold">What this is for</div>
                                        <div className="mt-1 text-sm text-gray-700 whitespace-pre-wrap">
                                            {msg?.content || "Database update"}
                                        </div>
                                        <div className="mt-2 text-xs text-gray-600">
                                            Note: App “restore points” do not automatically undo database changes.
                                        </div>
                                    </div> */}
                                    {msg?.stagedBundleId ? (
                                        <div className="rounded-md border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800">
                                            <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3">
                                                <div className="text-sm font-semibold text-amber-900">Code changes are staged</div>
                                                <div className="mt-1 text-xs text-amber-900/80">
                                                    These code changes have not been saved yet to avoid breaking the app before the database update.
                                                    After you apply this migration, the code changes will apply automatically.
                                                </div>
                                                <div className="mt-3 flex flex-wrap gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const ok = window.confirm(
                                                                "Discard the staged code changes?\n\nThis will keep your app on the last working version."
                                                            );
                                                            if (!ok) return;
                                                            discardStagedBundle(msg.stagedBundleId!);
                                                        }}
                                                        className="px-3 py-1.5 text-xs font-semibold rounded border border-amber-200 bg-white text-amber-900 hover:bg-amber-100/60"
                                                    >
                                                        Discard staged code
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const ok = window.confirm(
                                                                "Apply the staged code changes now (without waiting for the database update)?\n\nThis can break the app if the schema isn’t updated yet."
                                                            );
                                                            if (!ok) return;
                                                            applyStagedBundle(msg.stagedBundleId!, { unsafe: true });
                                                        }}
                                                        className="px-3 py-1.5 text-xs font-semibold rounded border border-amber-200 bg-white text-amber-900 hover:bg-amber-100/60"
                                                        title="Unsafe: apply code before DB update"
                                                    >
                                                        Apply staged code (unsafe)
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    ) : null}

                                    <div className="mt-4 space-y-3">
                                        <label className="flex items-start gap-2 text-sm text-gray-800">
                                            <input
                                                type="checkbox"
                                                className="mt-1"
                                                checked={migrationAcknowledge}
                                                onChange={(e) => setMigrationAcknowledge(e.target.checked)}
                                            />
                                            <span>
                                                I understand this will change my database.
                                                {destructive ? " It could permanently affect existing data." : ""}
                                            </span>
                                        </label>

                                        {destructive ? (
                                            <div>
                                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                                    Type APPLY to continue
                                                </label>
                                                <input
                                                    type="text"
                                                    value={migrationConfirmText}
                                                    onChange={(e) => setMigrationConfirmText(e.target.value)}
                                                    placeholder="APPLY"
                                                    className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-500"
                                                />
                                                <div className="mt-1 text-xs text-gray-500">
                                                    This extra step is here to prevent accidents.
                                                </div>
                                            </div>
                                        ) : null}

                                        <button
                                            type="button"
                                            onClick={() => setMigrationShowSqlInModal((v) => !v)}
                                            className="text-xs text-gray-700 underline"
                                        >
                                            {migrationShowSqlInModal ? "Hide advanced SQL" : "Show advanced SQL"}
                                        </button>

                                        {migrationShowSqlInModal && msg?.migrationSql ? (
                                            <pre className="max-h-64 overflow-auto rounded bg-white border border-gray-200 p-2 text-[11px] leading-relaxed whitespace-pre-wrap">
                                                {msg.migrationSql}
                                            </pre>
                                        ) : null}
                                    </div>

                                    <div className="mt-5 flex gap-3">
                                        <button
                                            type="button"
                                            onClick={() => setMigrationReviewMessageId(null)}
                                            className="flex-1 bg-gray-100 text-gray-900 py-2 px-4 rounded-md hover:bg-gray-200 transition-colors"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            disabled={!canApply}
                                            onClick={async () => {
                                                if (!proposalId) return;
                                                if (applyingMigrationIds[proposalId]) return;
                                                setApplyingMigrationIds((prev) => ({ ...prev, [proposalId]: true }));
                                                try {
                                                    const health = await checkSupabaseDbHealth({ silent: true });
                                                    if (!health.reachable) {
                                                        const detail = health?.error || supabaseDbStatusText || "Database not reachable";
                                                        setMessages((prev) =>
                                                            prev.map((m) =>
                                                                m.id === migrationReviewMessageId
                                                                    ? { ...m, migrationStatus: "FAILED", content: `${m.content}\n\nMigration failed: Supabase is unreachable.\n${detail}` }
                                                                    : m
                                                            )
                                                        );
                                                        return;
                                                    }

                                                    const headers = await withCsrfHeaders();
                                                    const res = await fetch("/api/supabase/migrations/apply", {
                                                        method: "POST",
                                                        headers,
                                                        body: JSON.stringify({ proposalId, confirm: `APPLY ${proposalId}`, appId }),
                                                    });
                                                    const json = await res.json().catch(() => ({} as any));
                                                    if (!res.ok || json?.ok === false) {
                                                        const failure = parseMigrationApplyFailure(json);
                                                        const failureText = formatMigrationFailureContent(failure);
                                                        shouldDedupeMigrationFailure(proposalId, failure);
                                                        setMessages((prev) =>
                                                            prev.map((m) =>
                                                                m.id === migrationReviewMessageId
                                                                    ? {
                                                                          ...m,
                                                                          migrationStatus: "FAILED",
                                                                          migrationErrorCode: failure.errorCode || undefined,
                                                                          migrationRelationName: failure.relationName || undefined,
                                                                          migrationCanRegenerate: failure.canRegenerate || undefined,
                                                                          migrationRetryPrompt: failure.canRegenerate
                                                                              ? buildMigrationRetryPrompt(failure.relationName, failure.errorCode)
                                                                              : undefined,
                                                                          content: String(m.content || "").includes(failureText)
                                                                              ? m.content
                                                                              : `${m.content}\n\n${failureText}`,
                                                                      }
                                                                    : m
                                                            )
                                                        );
                                                        return;
                                                    }
                                                    setMessages((prev) =>
                                                        prev.map((m) =>
                                                            m.id === migrationReviewMessageId
                                                                ? { ...m, migrationStatus: "APPLIED", content: `${m.content}\n\nMigration applied.` }
                                                                : m
                                                        )
                                                    );

                                                    // If we staged code edits behind this migration, apply them now.
                                                    markMigrationApplied(proposalId);
                                                    await runPostMigrationRefreshPipeline();
                                                    setMigrationReviewMessageId(null);
                                                } catch (e) {
                                                    console.error("Migration apply error:", e);
                                                    setMessages((prev) =>
                                                        prev.map((m) =>
                                                            m.id === migrationReviewMessageId
                                                                ? {
                                                                      ...m,
                                                                      migrationStatus: "FAILED",
                                                                      content: String(m.content || "").includes("Update failed.")
                                                                          ? m.content
                                                                          : `${m.content}\n\nUpdate failed. Please retry.`,
                                                                  }
                                                                : m
                                                        )
                                                    );
                                                } finally {
                                                    setApplyingMigrationIds((prev) => {
                                                        const next = { ...prev };
                                                        delete next[proposalId];
                                                        return next;
                                                    });
                                                }
                                            }}
                                            className={`flex-1 text-white py-2 px-4 rounded-md transition-colors disabled:opacity-50 ${destructive ? "bg-amber-600 hover:bg-amber-700" : "bg-green-600 hover:bg-green-700"
                                                }`}
                                        >
                                            {isApplying ? "Applying…" : "Apply"}
                                        </button>
                                    </div>
                                </>
                            );
                        })()}
                    </div>
                </div>
            ) : null}

            {/* Input */}
            <div className="app-builder-chat-composer p-2.5 sm:p-4 border-t bg-white rounded-lg flex-shrink-0">
                {/* {showCreditsAccuracyNotice ? (
                    <div className="mb-2 flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2">
                        <div className="text-sm leading-5 text-amber-800">
                            <span>We make daily accuracy improvements. Please use </span>
                            <span className="inline-flex items-center gap-1 align-middle">
                                <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>/</span>
                                <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                            </span>
                            <span> feedback to help us improve your experience.</span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setShowCreditsAccuracyNotice(false)}
                            className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-amber-700 transition hover:bg-amber-100"
                            aria-label="Dismiss credit accuracy notice"
                            title="Dismiss"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                ) : null} */}

                <div className="mb-2 hidden items-center justify-between sm:flex">
                    <div className="inline-flex items-center gap-1.5 text-[12px] text-gray-700">
                        {isTrialing ? (
                            <><CoinLottieBadge className="h-8 w-8 shrink-0" /><span>{trialAiChangesRemaining ?? "—"}/{TRIAL_AI_EDIT_CHANGE_LIMIT}</span><span className="text-gray-500">tokens remaining</span></>
                        ) : <><CoinLottieBadge className="h-8 w-8 shrink-0" />{aiCreditsRemaining == null ? "Credits remaining: —" : `Credits remaining: ${aiCreditsRemaining}`}</>}
                    </div>
                    {!isTrialing ? <button
                        type="button"
                        className="px-2 text-xs font-semibold bg-accent text-white rounded-full hover:bg-accent-dark disabled:opacity-60 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
                        onClick={() => {
                            if (topupBusy) return;
                            setTopupModalOpen(true);
                        }}
                        disabled={topupBusy}
                    >
                        <span className="inline-flex items-center">
                            {!topupBusy ? <CoinLottieBadge className="h-8 w-8 shrink-0" /> : null}
                            <span>{topupBusy ? "Opening checkout…" : "Add credits"}</span>
                        </span>
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button> : null}
                </div>

                {shouldShowAiCreditsBanner(isTrialing, trialAiChangesRemaining, aiCreditsRemaining) ? (
                    <div className="mb-3 rounded-2xl border border-[#FF8D21]/20 bg-[#FF8D21]/8 px-4 py-3 shadow-sm">
                        <div className="text-sm font-semibold text-neutral-900">{creditsBanner.title}</div>
                        <p className="mt-1 text-xs leading-5 text-neutral-600">
                            {creditsBanner.body}
                        </p>
                        <button
                            type="button"
                            onClick={creditsBanner.action}
                            className="mt-3 inline-flex items-center justify-center rounded-full bg-[#FF8D21] px-4 py-2 text-xs font-semibold text-white shadow-[0_10px_24px_rgba(255,141,33,0.18)] transition hover:bg-[#D96E11]"
                        >
                            {creditsBanner.actionLabel}
                        </button>
                    </div>
                ) : null}

                {topupModalOpen && typeof document !== "undefined" ? createPortal(
                    <div className="fixed inset-0 z-[2147483647] flex items-start justify-center overflow-y-auto overscroll-contain bg-black/50 px-4 py-4 sm:items-center sm:py-8" role="dialog" aria-modal="true" aria-label="Top up AI credits">
                        <div className="relative my-auto max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-black/10 bg-white shadow-xl sm:max-h-[calc(100dvh-4rem)]">
                            <button
                                type="button"
                                onClick={() => setTopupModalOpen(false)}
                                className="absolute right-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:bg-neutral-50 hover:text-neutral-900"
                                aria-label="Close"
                            >
                                <X className="h-4 w-4" />
                            </button>

                            <div className="border-b px-6 py-5 pr-16">
                                <div>
                                    <div className="flex items-center gap-2 text-lg font-semibold text-neutral-900">
                                        <CoinLottieBadge className="h-10 w-10 shrink-0" />
                                        <span>Top up AI credits</span>
                                    </div>
                                    <div className="mt-0.5 text-xs leading-5 text-neutral-600">
                                        AI edit credits let you ask the editor to generate changes, apply code edits, fix issues, and update content inside your project.
                                    </div>
                                </div>
                            </div>

                            <div className="px-6 py-5">
                                {TOPUP_COMING_SOON ? (
                                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                                        Credit top-ups are currently disabled.
                                    </div>
                                ) : null}

                                <div className="grid gap-4 sm:grid-cols-2">
                                    <div>
                                        <label className="block text-[11px] font-semibold text-neutral-600">Credits</label>
                                        <select
                                            value={topupCredits}
                                            onChange={(e) => setTopupCredits(Number(e.target.value))}
                                            className="mt-2 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-sm font-semibold text-neutral-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                                            disabled={TOPUP_COMING_SOON || topupBusy}
                                        >
                                            {topupOptions.map((n) => (
                                                <option key={n} value={n}>
                                                    {n.toLocaleString()} credits
                                                </option>
                                            ))}
                                        </select>

                                        <div className="mt-2 text-[12px] text-neutral-700">
                                            Unused credits remain in your account and carry over month to month. You won&apos;t lose any credits you purchase.
                                        </div>
                                    </div>

                                    <div className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                                            Total
                                        </div>
                                        <div className="mt-2 text-2xl font-semibold text-neutral-900">
                                            {(() => {
                                                const unit = topupConfig?.unitPriceCents ?? 10;
                                                const currency = (topupConfig?.currency ?? "usd").toLowerCase();
                                                const amount = ((topupCredits * unit) / 100).toFixed(2);
                                                return currency === "usd" ? `$${amount}` : `${currency.toUpperCase()} ${amount}`;
                                            })()}
                                        </div>
                                        <div className="mt-2 text-[11px] text-neutral-600">
                                            Top-ups never expire. Applied after Stripe confirms payment.
                                        </div>
                                    </div>
                                </div>

                                {showProUpgradeAlternative ? (
                                    <div className="mt-4 rounded-2xl border border-accent/20 bg-accent/5 p-4">
                                        <div className="text-[12px] font-semibold uppercase tracking-[0.08em] text-accent">
                                            Pro alternative
                                        </div>
                                        <div className="mt-1 text-sm font-semibold text-neutral-900">
                                            Upgrade to Pro for ${PRO_MONTHLY_PRICE_USD.toFixed(2)}/month
                                        </div>
                                        <div className="mt-1 text-[12px] text-neutral-700">
                                            {proSavingsPct > 0
                                                ? `Save roughly ${proSavingsPct}% on this purchase by upgrading your account to Pro instead.`
                                                : "Pro can be better value than repeated top-ups as usage grows."}
                                        </div>

                                        <button
                                            type="button"
                                            onClick={() => {
                                                setTopupModalOpen(false);
                                                window.location.href = "/price";
                                            }}
                                            className="mt-3 inline-flex rounded-full border border-accent/30 bg-white px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/5"
                                        >
                                            Upgrade to Pro Instead
                                        </button>
                                    </div>
                                ) : null}

                                <div className="mt-5 flex flex-col gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                                if (topupBusy) return;
                                            setTopupModalOpen(false);
                                                void (async () => {
                                                    if (typeof window === "undefined") return;

                                                    const nextPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
                                                    const creditsInt = Number.isFinite(topupCredits) ? Math.max(1, Math.floor(topupCredits)) : 0;
                                                    if (!creditsInt) return;

                                                    setTopupBusy(true);
                                                    try {
                                                        const idToken = await user?.getIdToken?.().catch(() => null);
                                                        if (!idToken) {
                                                            const loginUrl = `/login?next=${encodeURIComponent(nextPath)}`;
                                                            await showAlert("Your session expired. Please sign in again to continue checkout.", "Sign in required");
                                                            const loginWindow = window.open(loginUrl, "_blank", "noopener,noreferrer");
                                                            if (!loginWindow) {
                                                                window.location.href = loginUrl;
                                                            }
                                                            return;
                                                        }

                                                        await ensureSessionAndCsrf().catch(() => null);
                                                        const headers = await withCsrfHeaders();
                                                        headers.Authorization = `Bearer ${idToken}`;

                                                        const response = await fetch("/api/billing/create-credit-topup-session", {
                                                            method: "POST",
                                                            headers,
                                                            credentials: "include",
                                                            body: JSON.stringify({ credits: creditsInt, next: nextPath }),
                                                        });

                                                        const data = (await response.json().catch(() => ({}))) as any;

                                                        if (response.status === 401) {
                                                            const loginUrl = `/login?next=${encodeURIComponent(nextPath)}`;
                                                            await showAlert("Your session expired. Please sign in again to continue checkout.", "Sign in required");
                                                            const loginWindow = window.open(loginUrl, "_blank", "noopener,noreferrer");
                                                            if (!loginWindow) {
                                                                window.location.href = loginUrl;
                                                            }
                                                            return;
                                                        }

                                                        if (!response.ok || !data?.url) {
                                                            throw new Error(typeof data?.error === "string" && data.error ? data.error : "Could not start the Stripe checkout session.");
                                                        }

                                                        window.location.href = data.url;
                                                    } catch (error) {
                                                        console.error("Failed to start top-up checkout", error);
                                                        await showAlert("We couldn’t start checkout right now. Please try again.", "Top up");
                                                    } finally {
                                                        setTopupBusy(false);
                                                    }
                                                })();
                                        }}
                                        className="w-full rounded-full bg-accent text-white px-4 py-3 text-sm font-semibold hover:bg-accent-dark disabled:opacity-60 disabled:cursor-not-allowed"
                                        disabled={TOPUP_COMING_SOON || topupBusy}
                                    >
                                        Continue to Stripe
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            setTopupModalOpen(false);
                                            window.location.href = "/topup";
                                        }}
                                        className="w-full px-4 py-3 text-sm text-neutral-900 underline"
                                    >
                                        View pricing
                                    </button>
                                </div>

                                <div className="mt-5 flex items-center justify-center gap-3 text-xs font-medium tracking-wide text-neutral-700">
                                    <span>powered by</span>
                                    <Image src="/images/stripe.png" alt="Stripe" width={120} height={40} className="h-10 w-auto shrink-0 object-contain" />
                                </div>
                            </div>
                        </div>
                    </div>,
                    document.body,
                ) : null}

                {PRODUCTION_AGENT_CHAT_BLOCKED ? (
                    <div className="app-builder-chat-notice app-builder-chat-notice-paused mb-3 rounded-[1.5rem] border border-slate-200 bg-[linear-gradient(180deg,rgba(248,250,252,0.98),rgba(255,255,255,1))] px-4 py-4 shadow-[0_12px_32px_rgba(15,23,42,0.08)]">
                        <div className="flex items-start gap-3">
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-slate-100 text-slate-700 ring-1 ring-slate-200">
                                <AlertTriangle className="h-5 w-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                    <p className="text-sm font-semibold text-neutral-900">Agent chat is temporarily paused</p>
                                    <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600">
                                        Paused
                                    </span>
                                </div>
                                <p className="mt-1 text-sm leading-relaxed text-neutral-700">
                                    {PRODUCTION_AGENT_CHAT_BLOCK_MESSAGE}
                                </p>
                            </div>
                        </div>
                    </div>
                ) : showPreviewLoadingNotice ? (
                    <div role="status" className="app-builder-chat-notice app-builder-chat-notice-loading mb-2 w-full min-w-0 max-w-full rounded-xl border border-amber-200 bg-[linear-gradient(180deg,rgba(255,247,237,0.98),rgba(255,255,255,1))] px-2.5 py-2 shadow-[0_12px_32px_rgba(251,146,60,0.10)] sm:mb-3 sm:rounded-[1.5rem] sm:px-4 sm:py-4">
                        <div className="flex items-center gap-2 sm:items-start sm:gap-3">
                            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700 ring-1 ring-amber-200 sm:h-11 sm:w-11 sm:rounded-2xl">
                                <AlertTriangle className="h-4 w-4 sm:h-5 sm:w-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <p className="text-xs text-neutral-700 sm:hidden">Preview loading · You can keep chatting.</p>
                                <div className="hidden flex-wrap items-center gap-2 sm:flex">
                                    <p className="text-sm font-semibold text-neutral-900">Preview not ready yet</p>
                                </div>
                                <p className="mt-1 hidden text-sm leading-relaxed text-neutral-700 sm:block">
                                    Preview is still loading. You can keep chatting while it hydrates
                                </p>
                            </div>
                        </div>
                    </div>
                ) : shouldShowPreviewIssue ? (
                    <div className="app-builder-chat-notice app-builder-chat-notice-error relative mb-2 rounded-xl border border-rose-200 bg-[linear-gradient(180deg,rgba(255,241,242,0.98),rgba(255,255,255,1))] px-2.5 py-2 pr-8 shadow-[0_8px_20px_rgba(244,63,94,0.08)] sm:px-3 sm:py-2.5">
                        <button
                            type="button"
                            onClick={dismissPreviewIssue}
                            aria-label="Close preview error"
                            className="absolute right-2 top-2 rounded-full p-1 text-neutral-500 transition hover:text-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                        <div className="flex items-center gap-2">
                            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-100 text-rose-700 ring-1 ring-rose-200 sm:h-8 sm:w-8">
                                <AlertTriangle className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <p className="text-xs font-semibold leading-tight text-rose-950 sm:text-sm">Preview hit an error</p>
                                    <span className="inline-flex items-center rounded-full border border-rose-200 bg-white px-1.5 py-0.5 text-[10px] font-medium leading-none text-rose-700">
                                        Error
                                    </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                                    <p className="min-w-0 truncate text-[10px] leading-tight text-neutral-600 sm:text-xs">{previewIssueCounts ? `Critical (${previewIssueCounts.critical}) · Warnings (${previewIssueCounts.warnings})` : previewIssueSummary}</p>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => onPreviewIssueAction?.()}
                                        className="inline-flex shrink-0 items-center rounded-full border border-rose-600 bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-700 sm:px-3 sm:text-xs"
                                    >
                                        {previewIssueActionLabel || "Rebuild"}
                                    </button>
                                    {hasPreviewIssueFixRequest ? (
                                        <button
                                            type="button"
                                            onClick={startPreviewIssueFix}
                                            className="inline-flex shrink-0 items-center justify-center rounded-full border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-50 sm:px-3 sm:text-xs"
                                        >
                                            Fix with AI
                                        </button>
                                    ) : null}
                                    </div>
                                </div>
                                {isAdmin && adminPreviewIssueEvidence && (adminPreviewIssueEvidence.counts.critical > 0 || adminPreviewIssueEvidence.counts.warnings > 0) ? (
                                    <div className="mt-2 space-y-1 border-t border-rose-200/80 pt-2 text-[11px] leading-snug text-neutral-700 sm:text-xs" aria-label="Preview diagnostic details">
                                        {adminPreviewIssueEvidence.counts.critical > 0 ? (
                                            <p><span className="font-semibold text-rose-800">Critical:</span> {[
                                                ...(adminPreviewIssueFailure ? [formatPreviewIssueReason(adminPreviewIssueFailure)] : adminPreviewIssueEvidence.criticalReasons.map(formatPreviewIssueReason)),
                                                ...adminPreviewIssueEvidence.criticalEvents.slice(0, 3).map(formatPreviewIssueEvent),
                                            ].join("; ") || (adminPreviewIssueEvidence.confirmedBlank
                                                ? "The iframe was detected as blank, but no specific browser error was captured."
                                                : "A preview failure was detected, but no browser error details were captured.")}</p>
                                        ) : null}
                                        {adminPreviewIssueEvidence.counts.warnings > 0 ? (
                                            <p><span className="font-semibold text-amber-800">Warnings:</span> {[...adminPreviewIssueEvidence.warningReasons.map(formatPreviewIssueReason), ...adminPreviewIssueEvidence.warningEvents.slice(0, 3).map(formatPreviewIssueEvent)].join("; ") || "A warning marker was recorded, but no separate warning event was captured."}</p>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        </div>
                    </div>
                ) : null}

                {requestPageOptions.length > 0 ? (
                    <div className="mb-2 flex w-full min-w-0 max-w-full flex-wrap items-center gap-2">
                        <details className="group relative max-w-full shrink-0">
                            <summary className="request-page-picker-trigger flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 text-[12px] font-semibold text-neutral-700 shadow-sm transition hover:bg-neutral-50">
                                <Search className="h-3.5 w-3.5 text-neutral-500" aria-hidden="true" />
                                <span className="max-w-[10rem] truncate">{selectedRequestPageLabel}</span>
                                <ChevronDown className="h-3.5 w-3.5 text-neutral-400 transition group-open:rotate-180" aria-hidden="true" />
                            </summary>

                            <div className="request-page-picker-menu absolute bottom-full left-0 z-20 mb-2 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-neutral-200 bg-white p-2 shadow-[0_18px_48px_rgba(15,23,42,0.12)]">
                                <div className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-2.5 py-2">
                                    <Search className="h-3.5 w-3.5 shrink-0 text-neutral-400" aria-hidden="true" />
                                    <input
                                        value={requestPageSearch}
                                        onChange={(e) => setRequestPageSearch(e.target.value)}
                                        placeholder="Search pages"
                                        className="min-w-0 flex-1 bg-transparent text-sm text-neutral-900 placeholder:text-neutral-400 focus:outline-none"
                                    />
                                    {requestPageSearch ? (
                                        <button
                                            type="button"
                                            onClick={() => setRequestPageSearch("")}
                                            className="inline-flex h-5 w-5 items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-200 hover:text-neutral-600"
                                            aria-label="Clear page search"
                                        >
                                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                                        </button>
                                    ) : null}
                                </div>

                                <div className="mt-2 max-h-56 overflow-auto pr-1">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setRequestPageOverrides([]);
                                            setRequestPageSearch("");
                                        }}
                                        className={`request-page-picker-option mb-1 flex w-full items-start justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm transition ${requestPageOverrides.length === 0 ? "request-page-picker-option-active bg-orange-50 text-neutral-900" : "hover:bg-neutral-50"}`}
                                    >
                                        <div className="min-w-0">
                                            <div className="font-semibold">Auto: current page</div>
                                            <div className="mt-0.5 truncate text-[11px] text-neutral-500">
                                                {selectedRequestPage?.path || currentFile || "Current visible page"}
                                            </div>
                                        </div>
                                        {requestPageOverrides.length === 0 ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#FF8D21]" aria-hidden="true" /> : null}
                                    </button>

                                    {filteredRequestPageOptions.map((page) => {
                                        const active = selectedRequestPaths.includes(page.path);
                                        const atLimit = requestPageOverrides.length >= 3;
                                        return (
                                            <button
                                                key={page.path}
                                                type="button"
                                                onClick={() => {
                                                    setRequestPageOverrides((prev) => {
                                                        const isActive = prev.includes(page.path);
                                                        if (isActive) return prev.filter((path) => path !== page.path);
                                                        if (prev.length >= 3) return prev;
                                                        return [...prev, page.path];
                                                    });
                                                    setRequestPageSearch("");
                                                }}
                                                disabled={!active && atLimit}
                                                className={`request-page-picker-option flex w-full items-start justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm transition ${active ? "request-page-picker-option-active bg-orange-50 text-neutral-900" : "hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-60"}`}
                                            >
                                                <div className="min-w-0">
                                                    <div className="font-semibold">{page.label}</div>
                                                    <div className="mt-0.5 truncate text-[11px] text-neutral-500">{page.path}</div>
                                                </div>
                                                {active ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#FF8D21]" aria-hidden="true" /> : null}
                                            </button>
                                        );
                                    })}

                                    {!filteredRequestPageOptions.length ? (
                                        <div className="px-3 py-3 text-sm text-neutral-500">No matching pages.</div>
                                    ) : null}

                                    <div className="request-page-picker-help px-3 pb-1 pt-2 text-[11px] text-neutral-500">
                                        Select up to 3 pages. Auto uses the visible page.
                                    </div>
                                </div>
                            </div>
                        </details>

                        {/* <div className="min-w-0 text-[11px] text-neutral-500 hidden sm:inline">
                            Overrides the page sent with each request.
                        </div> */}

                        <div className="ml-auto inline-flex max-w-full shrink-0 rounded-full border border-neutral-200 bg-neutral-100 p-0.5 text-[11px] font-medium text-neutral-600">
                            {(["auto", "ask", "task"] as AppBuilderChatMode[]).map((mode) => {
                                const active = chatMode === mode;
                                const label = mode === "auto" ? "Auto" : mode === "ask" ? "Ask" : "Task";
                                return (
                                    <button
                                        key={mode}
                                        type="button"
                                        onClick={() => setChatMode(mode)}
                                        aria-pressed={active}
                                        className={`rounded-full px-2.5 py-1 transition ${active ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500 hover:text-neutral-700"}`}
                                        title={mode === "auto" ? "Let the app decide" : mode === "ask" ? "Answer using RAG docs" : "Make an edit request"}
                                    >
                                        {label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ) : null}

                {requestPageOptions.length === 0 ? (
                    <div className="mb-3 inline-flex rounded-full border border-neutral-200 bg-neutral-100 p-0.5 text-[11px] font-medium text-neutral-600">
                        {(["auto", "ask", "task"] as AppBuilderChatMode[]).map((mode) => {
                            const active = chatMode === mode;
                            const label = mode === "auto" ? "Auto" : mode === "ask" ? "Ask" : "Task";
                            return (
                                <button
                                    key={mode}
                                    type="button"
                                    onClick={() => setChatMode(mode)}
                                    aria-pressed={active}
                                    className={`rounded-full px-2.5 py-1 transition ${active ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500 hover:text-neutral-700"}`}
                                    title={mode === "auto" ? "Let the app decide" : mode === "ask" ? "Answer using RAG docs" : "Make an edit request"}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                ) : null}

                <div className="mb-3 flex items-center gap-2">
                    <label htmlFor="agent-language-picker" className="shrink-0 text-[11px] font-medium text-neutral-500">Reply language</label>
                    <select
                        id="agent-language-picker"
                        value={agentLanguage}
                        disabled={agentLanguageSaving}
                        onChange={(e) => { void changeAgentLanguage(normalizeAgentLanguage(e.target.value) ?? "en"); }}
                        aria-label="Reply language"
                        className="rounded-full border border-neutral-200 bg-white px-2 py-1 text-[11px] font-medium text-neutral-600 focus:outline-none disabled:opacity-50"
                    >
                        {(Object.keys(AGENT_LANGUAGES) as AgentLanguage[]).map((code) => (
                            <option key={code} value={code}>{AGENT_LANGUAGE_NATIVE_LABELS[code]}</option>
                        ))}
                    </select>
                    {agentLanguageSaving ? <span className="text-[11px] text-neutral-400">Saving…</span> : null}
                </div>

                {attachmentError ? <p role="alert" className="mb-2 text-sm text-red-600">{attachmentError}</p> : null}
                {imageAttachments.length ? <div className="mb-2 flex gap-2">{imageAttachments.map(image => <div key={image.id} className="relative"><img alt={image.name} src={`/api/app-builder/${appId}/chat-attachments?id=${image.id}`} className="h-16 w-20 rounded-xl border object-cover" /><button type="button" aria-label={`Remove ${image.name}`} className="absolute -right-1 -top-1 rounded-full bg-neutral-800 p-1 text-white" onClick={() => setImageAttachments(current => current.filter(item => item.id !== image.id))}><X className="h-3 w-3" /></button></div>)}</div> : null}
                <div
                    onDragOver={(event) => { if (agentMode === "v3" && Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault(); }}
                    onDrop={(event) => {
                        if (agentMode !== "v3") return;
                        const droppedFiles = Array.from(event.dataTransfer.files || []);
                        if (!droppedFiles.length) return;
                        event.preventDefault();
                        event.stopPropagation();
                        const images = droppedFiles.filter((file) => file.type.startsWith("image/"));
                        if (!images.length) setAttachmentError("Please drop an image to attach it to the chat.");
                        else void uploadChatImages(images);
                    }}
                    onPaste={event => { const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/")); if (agentMode === "v3" && images.length) { event.preventDefault(); void uploadChatImages(images); } }}
                    className="relative flex w-full min-w-0 max-w-full items-stretch overflow-hidden rounded-[1.35rem] border border-[#FF8D21]/18 bg-white shadow-[0_12px_30px_rgba(15,23,42,0.08)]"
                >
                    {agentMode === "v3" ? <><input ref={attachmentInputRef} type="file" multiple accept="image/png,image/jpeg,image/webp,image/avif" className="hidden" onChange={event => { void uploadChatImages(Array.from(event.target.files || [])); event.target.value = ""; }} /><button type="button" title="Attach an image, or drop one here" aria-label="Attach an image" disabled={uploadingImage || isLoading || chatDisabled || imageAttachments.length >= 3} onClick={() => attachmentInputRef.current?.click()} className="absolute bottom-2.5 left-2.5 z-10 p-1 text-neutral-500 hover:text-[#FF8D21] disabled:opacity-40"><Paperclip className={`h-5 w-5 ${uploadingImage ? "animate-pulse" : ""}`} /></button></> : null}
                    <div className="relative min-w-0 flex-1">
                    <textarea
                        ref={inputRef}
                        value={input}
                        onChange={(e) => {
                            const nextValue = e.target.value;
                            if (freeCompileFixContext) {
                                const lockedValue = buildCompileFixPrefill(freeCompileFixContext);
                                if (nextValue !== lockedValue) {
                                    const notice = "Free compile-fix mode was disabled because the immutable context was edited. This request now uses normal billed mode.";
                                    setFreeCompileFixContext(null);
                                    setInput(nextValue);
                                    setMessages((prev) => [
                                        ...prev,
                                        {
                                            id: `compile_fix_unlocked_${Date.now()}`,
                                            role: "assistant",
                                            content: notice,
                                            timestamp: new Date(),
                                            type: "text",
                                        },
                                    ]);
                                    return;
                                }
                            }
                            setInput(nextValue.slice(0, MAX_EDITOR_PROMPT_CHARS));
                        }}
                        onKeyPress={handleKeyPress}
                        placeholder="Ask me to change something..."
                        className="block w-full min-h-[76px] resize-none bg-transparent px-3 pt-2.5 pb-6 text-base text-neutral-900 placeholder:text-neutral-400 focus:outline-none sm:min-h-[104px] sm:px-4 sm:pt-3 sm:text-sm"
                        rows={2}
                        maxLength={MAX_EDITOR_PROMPT_CHARS}
                        disabled={isLoading || chatDisabled || trialAiChangeLimitReached}
                    />
                    <span className="pointer-events-none absolute bottom-1.5 right-3 text-[10px] leading-4 text-neutral-500" aria-label="Character count">{input.length}/{MAX_EDITOR_PROMPT_CHARS}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => {
                            void sendMessage();
                        }}
                        disabled={(!input.trim() && !imageAttachments.length) || uploadingImage || isLoading || chatDisabled || trialAiChangeLimitReached}
                        className="app-builder-chat-send flex w-12 shrink-0 items-center justify-center bg-[#FF8D21] text-white shadow-none transition-colors hover:bg-[#D96E11] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#B95505] disabled:cursor-not-allowed disabled:opacity-50 sm:w-16"
                        aria-label="Send message"
                    >
                        <Send className="h-6 w-6" />
                    </button>
                </div>
                <div className="mt-2 hidden text-xs text-neutral-500 sm:block">
                    <span>Press Enter to send, Shift+Enter for new line</span>
                </div>
            </div>
            {trialAiChangeLimitReached ? (
                <div className="absolute inset-0 z-[80] flex items-center justify-center bg-neutral-950/30 px-5 backdrop-blur-[5px]" role="dialog" aria-modal="true" aria-labelledby="trial-ai-limit-title">
                    <div className="w-full max-w-sm rounded-2xl border border-neutral-200 bg-white p-6 text-center shadow-[0_24px_70px_rgba(0,0,0,0.28)]">
                        <p className="text-xs font-semibold uppercase tracking-wide text-[#C66513]">Free trial limit reached</p>
                        <h3 id="trial-ai-limit-title" className="mt-2 text-xl font-semibold text-neutral-900">You’ve used your {TRIAL_AI_EDIT_CHANGE_LIMIT} AI changes</h3>
                        <p className="mt-2 text-sm leading-6 text-neutral-600">Upgrade to continue making changes with the AI agent.</p>
                        <button type="button" onClick={() => onRequestUpgradePaywall?.()} className="mt-5 inline-flex min-h-11 items-center justify-center rounded-full bg-[#FF8D21] px-6 text-sm font-semibold text-white shadow-sm transition hover:bg-[#D96E11] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21] focus-visible:ring-offset-2">
                            Upgrade to continue
                        </button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
