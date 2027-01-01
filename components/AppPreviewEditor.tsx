// src/components/PreviewEditor.tsx
"use client";

import { instrumentLocalPreview, removeLocalPreviewObserver } from "@/src/lib/localPreviewRuntime";
import { normalizePreviewRuntimeEvidence, type PreviewRuntimeEvidence } from "@/src/lib/previewRuntimeEvidence";
import { ensureSessionAndCsrf } from "@/lib/auth-client";
import { useEffect, useMemo, useRef, useState, useCallback, useLayoutEffect, ChangeEvent, type ComponentProps } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, useDragControls } from "framer-motion";
import Image from 'next/image'
import WebsitePrePaywall from "./WebsitePrePaywall";
import { CONSENT_ACCEPTED_EVENT, trackMixpanel } from "@/lib/mixpanel";
import { useModal } from "@/components/ui/ModalContext";
import { WorkspaceLoadingPanel } from "./KlonerLoader";
import { pickPreferredHtmlPath } from "@/src/lib/htmlEntrypoint";
import { useHtmlDiscoveryFallbackGate } from "@/src/lib/htmlDiscoveryGate";
import AccessLockBadge from "./editor/AccessLockBadge";
import { PreviewEditorTour, hasPreviewEditorTourDontShowAgain } from "./PreviewEditorTour";
import { ensureUserImageStorageRoom, IMAGE_STORAGE_LIMIT_BYTES, loadUserImageStorageUsage, uploadUserImageToFirebase } from "@/src/lib/imageStorage";
import { getResponsiveUiScale } from "@/src/lib/uiScale";

export type Device = "desktop" | "tablet" | "mobile";
export type ViewMode = "code" | "preview" | "screenshot";

export interface SeoMeta {
    title?: string;
    description?: string;
    ogImageUrl?: string;
    faviconUrl?: string;
    jsonLd?: unknown;
}

// Fire-and-forget request to delete assets by their storage paths.
// The dashboard host listens for "kloner:delete-assets" messages.
function requestDeleteAssetsByPaths(paths: string[]) {
    if (!paths.length) return;

    window.postMessage(
        {
            type: "kloner:delete-assets",
            paths,
        },
        "*"
    );
}

function proxyFirebaseStorageUrl(rawUrl: string): string {
    const url = String(rawUrl || "").trim();
    if (!url) return url;
    if (url.startsWith("/api/user-blob/proxy?url=")) {
        const encoded = url.slice("/api/user-blob/proxy?url=".length);
        try {
            return decodeURIComponent(encoded);
        } catch {
            return url;
        }
    }
    if (!/^https?:\/\//i.test(url)) return url;
    if (!/^https?:\/\/(?:firebasestorage|storage)\.googleapis\.com\//i.test(url)) {
        return url;
    }
    return url;
}

function rewriteFirebaseStorageUrlsInHtml(html: string): string {
    const input = String(html || "");
    if (!input) return input;
    return input.replace(
        /https?:\/\/(?:firebasestorage|storage)\.googleapis\.com\/[^\s"'<>)]*/gi,
        (match) => proxyFirebaseStorageUrl(match),
    );
}

type Props = {
    initialHtml: string;
    sourceImage?: string;
    initialArchivedPageIds?: string[];
    onArchivedPageIdsChange?: (ids: string[]) => void;
    onClose: () => Promise<void> | void;
    onRequestExitEditor?: () => Promise<void> | void;
    onExport: (html: string, name?: string, skipBuildFinalExport?: boolean) => Promise<void>;
    draftId?: string;
    isAdmin?: boolean;
    saveDraft?: (payload: {
        draftId?: string;
        html: string;
        meta: {
            nameHint?: string;
            device: Device;
            mode: ViewMode;
            pageId?: string;
            archivedPageIds?: any;
        };
        version: number;
    }) => Promise<void>;

    // optional single-page fallback
    initialSeoMeta?: SeoMeta;

    // full per-page map, keyed by route / page id
    initialSeoMetaByPage?: Record<string, SeoMeta> | null;

    // notify parent with pageId + meta + full map
    onSaveMeta?: (
        pageId: string | null,
        meta: SeoMeta,
        fullMap: Record<string, SeoMeta>
    ) => Promise<void> | void;

    pages?: EditorPage[];
    initialPageId?: string;
    onPageHtmlChange?: (pageId: string, html: string) => void;
    baseHref?: string;
    viewMode?: "ai" | "code" | "images" | "custom";
    onChangeViewMode?: (mode: "ai" | "code" | "images" | "custom") => void;
    isProduction?: boolean;
    billingState?: "free" | "active" | "trialing" | "trial_cancelled";
    hasSubscriptionHistory?: boolean;
    billingAccessLoading?: boolean;
    billingTier?: UserTier;
    appName?: string;
    isRenaming?: boolean;
    tempName?: string;
    onTempNameChange?: (name: string) => void;
    startRename?: () => void;
    cancelRename?: () => void;
    handleRename?: () => Promise<void>;
    onSidebarVisibilityChange?: (open: boolean) => void;
    sharedUiScale?: number;
    onSharedUiScaleChange?: (scale: number) => void;
    editableHtmlPaths?: string[];
    currentHtmlPath?: string;
    preserveRuntimeScripts?: boolean;
    onSelectHtmlPath?: (path: string) => void;
    preferredSidePanelMode?: "style" | "ai-library";
    sourceFiles?: { [path: string]: { content: string; lastModified: number } };
    registerBeforeExitFlush?: (fn: (() => Promise<boolean>) | null) => void;
    onTakeBuilderTour?: () => void;
    isVercelConnected?: boolean;
    onConnectVercel?: () => void;
    hasVercelProject?: boolean;
    onPrepareVercelProject?: () => Promise<boolean> | boolean;
    onLiveHtml?: (html: string, path?: string) => void;
    isFilesHydrated?: boolean;
    filesHydrationProgress?: number | null;
    isPreviewReady?: boolean;
    isFilesHydrationActive?: boolean;
    deployLocked?: boolean;
    accessLocked?: boolean;
    showTour?: boolean;
    previewOpenToken?: number;
    onRequestDeployCheckout?: () => void;
    showRightSidebarToggle?: boolean;
};

const ACCENT = "#FF8D21";
const SAVE_NUDGE_KEY = "kloner_save_nudge_seen";
const PREVIEW_SIDEBAR_KEY = "kloner:preview-sidebar-collapsed";
const PREVIEW_RIGHT_SIDEBAR_KEY = "kloner:preview-right-sidebar-collapsed";
const PREVIEW_SIDEBAR_OPEN_WIDTH = 300;
const PREVIEW_SIDEBAR_COLLAPSED_WIDTH = 56;

export type SelectionMeta = {
    has: boolean;
    tagName?: string;
    path?: string | null;
    rect?: any;
};

export type EditorPage = {
    id: string; // should match data-route when possible
    label: string;
    html: string;
    screenshotUrl?: string;
};

const FONT_OPTIONS = [
    {
        id: "system-sans",
        label: "System Sans",
        css: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "system-serif",
        label: "System Serif",
        css: 'Georgia, "Times New Roman", Times, serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "inter",
        label: "Inter",
        css: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "roboto",
        label: "Roboto",
        css: '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "poppins",
        label: "Poppins",
        css: '"Poppins", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "space-grotesk",
        label: "Space Grotesk",
        css: '"Space Grotesk", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "playfair",
        label: "Playfair Display",
        css: '"Playfair Display", Georgia, "Times New Roman", Times, serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "mono",
        label: "Monospace",
        css: '"SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        sample: "Inter – The quick brown fox",

    },

    // Modern Sans – primary choices
    {
        id: "plus-jakarta-sans",
        label: "Plus Jakarta Sans",
        css: '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "manrope",
        label: "Manrope",
        css: '"Manrope", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "dm-sans",
        label: "DM Sans",
        css: '"DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "nunito-sans",
        label: "Nunito Sans",
        css: '"Nunito Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "work-sans",
        label: "Work Sans",
        css: '"Work Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "urbanist",
        label: "Urbanist",
        css: '"Urbanist", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "outfit",
        label: "Outfit",
        css: '"Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "sora",
        label: "Sora",
        css: '"Sora", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "lexend",
        label: "Lexend",
        css: '"Lexend", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "rubik",
        label: "Rubik",
        css: '"Rubik", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "archivo",
        label: "Archivo",
        css: '"Archivo", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "mulish",
        label: "Mulish",
        css: '"Mulish", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "source-sans-3",
        label: "Source Sans 3",
        css: '"Source Sans 3", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "ibm-plex-sans",
        label: "IBM Plex Sans",
        css: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "open-sans",
        label: "Open Sans",
        css: '"Open Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "lato",
        label: "Lato",
        css: '"Lato", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "montserrat",
        label: "Montserrat",
        css: '"Montserrat", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "raleway",
        label: "Raleway",
        css: '"Raleway", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },

    // Modern Serif / Display
    {
        id: "dm-serif-display",
        label: "DM Serif Display",
        css: '"DM Serif Display", Georgia, "Times New Roman", Times, serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "lora",
        label: "Lora",
        css: '"Lora", Georgia, "Times New Roman", Times, serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "merriweather",
        label: "Merriweather",
        css: '"Merriweather", Georgia, "Times New Roman", Times, serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "fraunces",
        label: "Fraunces",
        css: '"Fraunces", Georgia, "Times New Roman", Times, serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "cormorant-garamond",
        label: "Cormorant Garamond",
        css: '"Cormorant Garamond", Georgia, "Times New Roman", Times, serif',
        sample: "Inter – The quick brown fox",

    },

    // Extra modern sans options
    {
        id: "barlow",
        label: "Barlow",
        css: '"Barlow", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "karla",
        label: "Karla",
        css: '"Karla", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
    {
        id: "cabin",
        label: "Cabin",
        css: '"Cabin", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
        sample: "Inter – The quick brown fox",

    },
];

const TEXT_COLOR_SWATCHES = [
    "#020617",
    "#0f172a",
    "#111827",
    "#1f2937",
    "#27272a",
    "#334155",
    "#4b5563",
    "#6b7280",
    "#9ca3af",
    "#e5e7eb",
    "#FF8D21",
    "#f3b27c",
    "#e09b63",
    "#ef4444",
    "#dc2626",
    "#e11d48",
    "#db2777",
    "#16a34a",
    "#22c55e",
    "#10b981",
    "#2563eb",
    "#3b82f6",
    "#0ea5e9",
    "#4f46e5",
    "#6366f1",
    "#8b5cf6",
    "#a855f7",
    "#f6cc9b",
    "#c89256",
    "#ffffff",
];

const BG_COLOR_SWATCHES = [
    "#ffffff",
    "#f9fafb",
    "#f3f4f6",
    "#e5e7eb",
    "#d1d5db",
    "#111827",
    "#020617",
    "#0b1120",
    "#1f2937",
    "#fef3c7",
    "#ffedd5",
    "#fee2e2",
    "#e0f2fe",
    "#dbeafe",
    "#dcfce7",
    "#f3e8ff",
];

// update your presets
const FONT_SIZE_PRESETS = [
    // body / small text
    { id: "xs", label: "XS", px: 12 },
    { id: "sm", label: "Body S", px: 14 },
    { id: "md", label: "Body", px: 16 },
    { id: "lg", label: "Body L", px: 18 },

    // heading-style presets
    { id: "h6", label: "H6", px: 20 },
    { id: "h5", label: "H5", px: 24 },
    { id: "h4", label: "H4", px: 28 },
    { id: "h3", label: "H3", px: 32 },
    { id: "h2", label: "H2", px: 40 },
    { id: "h1", label: "H1", px: 48 },
];

// 1) strip all runtime <script> tags EXCEPT SEO JSON-LD
export function stripScripts(html: string) {
    if (!html) return html;

    // remove any <script> that is NOT type="application/ld+json"
    return html.replace(
        /<script\b(?![^>]*type\s*=\s*["']application\/ld\+json["'])[^>]*>[\s\S]*?<\/script>/gi,
        ""
    );
}

function normalizePathLike(inputPath: string): string {
    const parts = String(inputPath || "")
        .replace(/\\/g, "/")
        .split("/");
    const stack: string[] = [];
    for (const part of parts) {
        if (!part || part === ".") continue;
        if (part === "..") {
            if (stack.length) stack.pop();
            continue;
        }
        stack.push(part);
    }
    return stack.join("/");
}

function resolveStylesheetFromSourceFiles(
    href: string,
    currentHtmlPath: string | undefined,
    sourceFiles: { [path: string]: { content: string; lastModified: number } } | undefined,
): string | null {
    if (!sourceFiles) return null;
    const rawHref = String(href || "").trim();
    if (!rawHref) return null;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|data:|blob:|javascript:|mailto:|tel:)/i.test(rawHref)) {
        return null;
    }

    const noHash = rawHref.split("#")[0] || "";
    const noQuery = noHash.split("?")[0] || "";
    const hrefPath = normalizePathLike(noQuery.replace(/^\/+/, ""));
    if (!hrefPath) return null;

    const candidates: string[] = [];
    const addCandidate = (p: string) => {
        const normalized = normalizePathLike(p);
        if (!normalized) return;
        if (!candidates.includes(normalized)) candidates.push(normalized);
    };

    addCandidate(hrefPath);
    addCandidate(`public/${hrefPath}`);

    const current = normalizePathLike(String(currentHtmlPath || "").replace(/^\/+/, ""));
    if (current) {
        const slash = current.lastIndexOf("/");
        const dir = slash >= 0 ? current.slice(0, slash) : "";
        const resolvedFromCurrent = normalizePathLike(`${dir}/${noQuery}`);
        addCandidate(resolvedFromCurrent);
        addCandidate(`public/${resolvedFromCurrent}`);
    }

    for (const key of candidates) {
        const hit = sourceFiles[key];
        if (hit && typeof hit.content === "string") return hit.content;
    }

    return null;
}

function resolveScriptFromSourceFiles(
    src: string,
    currentHtmlPath: string | undefined,
    sourceFiles: { [path: string]: { content: string; lastModified: number } } | undefined,
    baseHref?: string,
): string | null {
    if (!sourceFiles) return null;
    const rawSrc = String(src || "").trim();
    if (!rawSrc) return null;
    if (/^(?:#|data:|blob:|javascript:|mailto:|tel:|\/\/)/i.test(rawSrc)) {
        return null;
    }

    let normalizedSrc = rawSrc.split("#")[0] || "";
    normalizedSrc = normalizedSrc.split("?")[0] || "";

    if (/^https?:\/\//i.test(normalizedSrc)) {
        try {
            const parsed = new URL(normalizedSrc);
            const baseParsed = baseHref ? new URL(baseHref) : null;
            const isLocalHost = /^(?:localhost|127\.0\.0\.1)$/i.test(parsed.hostname);
            const sameOrigin = Boolean(baseParsed && parsed.origin === baseParsed.origin);
            if (!isLocalHost && !sameOrigin) return null;
            normalizedSrc = parsed.pathname || "/";
        } catch {
            return null;
        }
    }

    const scriptPath = normalizePathLike(normalizedSrc.replace(/^\/+/, ""));
    if (!scriptPath) return null;

    const candidates: string[] = [];
    const addCandidate = (candidatePath: string) => {
        const normalized = normalizePathLike(candidatePath);
        if (!normalized) return;
        if (!candidates.includes(normalized)) candidates.push(normalized);
    };

    addCandidate(scriptPath);
    addCandidate(`public/${scriptPath}`);

    const current = normalizePathLike(String(currentHtmlPath || "").replace(/^\/+/, ""));
    if (current) {
        const slash = current.lastIndexOf("/");
        const dir = slash >= 0 ? current.slice(0, slash) : "";
        const resolvedFromCurrent = normalizePathLike(`${dir}/${normalizedSrc}`);
        addCandidate(resolvedFromCurrent);
        addCandidate(`public/${resolvedFromCurrent}`);
    }

    for (const key of candidates) {
        const hit = sourceFiles[key];
        if (hit && typeof hit.content === "string") return hit.content;
    }

    return null;
}

function inlineLocalScriptSourcesInHtml(
    html: string,
    currentHtmlPath: string | undefined,
    sourceFiles: { [path: string]: { content: string; lastModified: number } } | undefined,
    baseHref?: string,
): string {
    if (!html || !sourceFiles || typeof window === "undefined") return html;

    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, "text/html");
        const scripts = Array.from(doc.querySelectorAll<HTMLScriptElement>("script[src]"));
        let changed = false;

        scripts.forEach((script) => {
            const src = script.getAttribute("src") || "";
            const resolved = resolveScriptFromSourceFiles(src, currentHtmlPath, sourceFiles, baseHref);
            if (resolved == null) return;

            const inlineScript = doc.createElement("script");
            Array.from(script.attributes).forEach((attr) => {
                if (attr.name.toLowerCase() === "src") return;
                inlineScript.setAttribute(attr.name, attr.value);
            });
            inlineScript.textContent = resolved;
            script.replaceWith(inlineScript);
            changed = true;
        });

        if (!changed) return html;
        return "<!doctype html>\n" + doc.documentElement.outerHTML;
    } catch {
        return html;
    }
}

export function applySeoMetaToHtml(html: string, meta: SeoMetaMap): string {
    if (!html) return html;

    let out = html;

    // Helper: escape double quotes for HTML attribute
    const escapeAttr = (value: string) =>
        value.replace(/"/g, "&quot;").replace(/\s+/g, " ").trim();

    // Regex to find <main ... class="...page-root..." ...>
    out = out.replace(
        /<main([^>]*class="[^"]*page-root[^"]*"[^>]*)>/g,
        (fullMatch, attrs) => {
            // Extract data-route if present
            const routeMatch = attrs.match(/data-route="([^"]*)"/);
            const route = routeMatch ? routeMatch[1] || "/" : "__single__";

            const key = meta[route] ? route : meta["__single__"] ? "__single__" : null;
            if (!key) return fullMatch; // nothing to attach

            const m = meta[key];

            // Remove any existing data-meta-* to avoid duplicates
            let newAttrs = attrs
                .replace(/\sdata-meta-title="[^"]*"/g, "")
                .replace(/\sdata-meta-description="[^"]*"/g, "");

            newAttrs += ` data-meta-title="${escapeAttr(m.title)}"`;
            newAttrs += ` data-meta-description="${escapeAttr(m.description)}"`;

            return `<main${newAttrs}>`;
        }
    );

    return out;
}


export function injectJsonLdGraph(html: string, meta: SeoMetaMap): string {
    if (!html) return html;

    const graph = Object.values(meta)
        .map((m) => m.jsonLd)
        .filter(Boolean);

    if (!graph.length) return html;

    const jsonLd = JSON.stringify(
        {
            "@context": "https://schema.org",
            "@graph": graph,
        },
        null,
        0
    );

    const scriptTag = `<script type="application/ld+json">${jsonLd}</script>`;

    if (html.includes("</head>")) {
        return html.replace("</head>", scriptTag + "\n</head>");
    }

    return scriptTag + "\n" + html;
}


// 2) strip editor/runtime artifacts + localhost origins + unsafe attrs
export function stripEditorArtifacts(html: string): string {
    if (!html) return html;
    let out = removeLocalPreviewObserver(html);

    // 1) remove ONLY the route style block by id (quoted id)
    out = out.replace(
        /<style\b[^>]*\bid\s*=\s*(["'])kloner-active-route\1[^>]*>[\s\S]*?<\/style>/gi,
        ""
    );

    // 2) also catch unquoted id=kloner-active-route (defensive for minified HTML)
    out = out.replace(
        /<style\b[^>]*\bid\s*=\s*kloner-active-route\b[^>]*>[\s\S]*?<\/style>/gi,
        ""
    );

    // 3) extra safety: if a style tag contains the exact preview-only data-route rules,
    //    strip just that <style> as well (covers weird/minified variants)
    out = out.replace(
        /<style\b[^>]*>[\s\S]*?main\.page-root\s*\[\s*data-route\s*\][^{]*\{[^}]*display\s*:\s*none\s*!important[^}]*\}[\s\S]*?main\.page-root\s*\[\s*data-route\s*=\s*["']\/["']\s*\][^{]*\{[^}]*display\s*:\s*block\s*!important[^}]*\}[\s\S]*?<\/style>/gi,
        ""
    );

    // 4) remove only style tags that contain *our* editor markers;
    //    leave all other <style> tags (site CSS) intact
    out = out.replace(
        /<style[^>]*>[\s\S]*?<\/style>/gi,
        (match) => {
            const isEditorStyle = /\[data-kloner-sel\]|\.kloner-toolbar|\.kbtn\b|\.khint\b/.test(
                match
            );
            return isEditorStyle ? "" : match;
        }
    );

    // 5) remove hidden file inputs and their hint blocks
    out = out.replace(
        /<input[^>]+type=["']file["'][^>]*>\s*<div[^>]*class=["']khint["'][^>]*>[\s\S]*?<\/div>/gi,
        ""
    );

    // 6) strip ALL contenteditable attributes (any value) so nothing ships editable
    out = out.replace(
        /\scontenteditable\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        ""
    );

    // 7) strip kloner toolbar markup entirely from export
    out = out.replace(
        /<div[^>]*\bclass=["'][^"']*kloner-toolbar[^"']*["'][^>]*>[\s\S]*?<\/div>/gi,
        ""
    );

    // 8) strip editor data attributes (paths, selection markers, etc.)
    //    e.g. data-kloner-sel, data-kloner-path, data-kloner-*
    out = out.replace(/\sdata-kloner-[a-z0-9_-]+\s*=\s*"[^"]*"/gi, "");
    out = out.replace(/\sdata-kloner-[a-z0-9_-]+\s*=\s*'[^']*'/gi, "");
    out = out.replace(/\sdata-kloner-[a-z0-9_-]+\s*=\s*[^\s>]+/gi, "");

    // 9) strip inline event handlers (onclick, onmouseover, etc.)
    //    static HTML doesn’t need these and they’re a security risk to ship.
    out = out.replace(
        /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        ""
    );

    // 10) strip localhost / 127.0.0.1 origins from href/src, keep path only
    //     so <a href="http://localhost:3000/about"> => <a href="/about">
    out = out.replace(
        /\b(href|src)\s*=\s*(")(https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)(\/[^"']*)?(")/gi,
        (_match, attr, quote, _origin, path = "/", endQuote) =>
            `${attr}=${quote}${path || "/"}${endQuote}`
    );
    out = out.replace(
        /\b(href|src)\s*=\s*(')(https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)(\/[^"']*)?(')/gi,
        (_match, attr, quote, _origin, path = "/", endQuote) =>
            `${attr}=${quote}${path || "/"}${endQuote}`
    );

    // 11) optional: strip blob: and data: URLs from href/src (defensive)
    //     keep this narrow to avoid killing legitimate data-URI favicons if you ever want them
    out = out.replace(
        /\b(href|src)\s*=\s*(")(blob:|data:)[^"]*(")/gi,
        (_m, attr, quote, _scheme, endQuote) => `${attr}=${quote}#${endQuote}`
    );
    out = out.replace(
        /\b(href|src)\s*=\s*(')(blob:|data:)[^']*(')/gi,
        (_m, attr, quote, _scheme, endQuote) => `${attr}=${quote}#${endQuote}`
    );

    return out;
}



function applySeoToHtml(html: string, meta?: SeoMeta): string {
    if (!meta) return html;
    let out = html;

    // <title>
    if (meta.title && typeof meta.title === "string") {
        if (/<title>.*?<\/title>/i.test(out)) {
            out = out.replace(
                /<title>.*?<\/title>/i,
                `<title>${meta.title}</title>`
            );
        } else {
            out = out.replace(
                /<head([^>]*)>/i,
                `<head$1><title>${meta.title}</title>`
            );
        }
    }

    // <meta name="description">
    if (meta.description && typeof meta.description === "string") {
        if (/<meta[^>]+name=["']description["'][^>]*>/i.test(out)) {
            out = out.replace(
                /<meta[^>]+name=["']description["'][^>]*>/i,
                `<meta name="description" content="${meta.description}">`
            );
        } else {
            out = out.replace(
                /<head([^>]*)>/i,
                `<head$1><meta name="description" content="${meta.description}">`
            );
        }
    }

    // favicon
    if (meta.faviconUrl && typeof meta.faviconUrl === "string") {
        if (/<link[^>]+rel=["']icon["'][^>]*>/i.test(out)) {
            out = out.replace(
                /<link[^>]+rel=["']icon["'][^>]*>/i,
                `<link rel="icon" href="${meta.faviconUrl}">`
            );
        } else {
            out = out.replace(
                /<head([^>]*)>/i,
                `<head$1><link rel="icon" href="${meta.faviconUrl}">`
            );
        }
    }

    return out;
}

export function sanitizeExportHtml(html: string, meta?: SeoMeta): string {
    if (!html) return html;
    let out = html;

    out = stripScripts(out);
    out = stripEditorArtifacts(out);

    out = applySeoToHtml(out, meta);

    return out;
}

// imports you need somewhere near the top of the file
import { doc, getDocFromServer, serverTimestamp, updateDoc } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { db, storage } from "@/lib/firebase"; // or wherever your db is
import type { User as FirebaseUser } from "firebase/auth";
import type { RenderDoc } from "@/app/dashboard/view/DashboardView";
import { useAuth } from "@/src/hooks/useAuth";
import { BASIC_MONTHLY_PRICE_USD, BILLING_STARTS_TODAY_CTA, BILLING_STARTS_TODAY_NOTE, ONE_CLICK_UPGRADE_CHARGE_NOTE, TRIAL_CTA_LABEL, viewerBillsImmediately } from "@/src/lib/billingAccess";
import type { UserTier } from "@/src/lib/credits";
import { hasSubscriptionAccess } from "@/src/lib/billingAccess";
import { Camera, Check, ChevronDown, ChevronLeft, ChevronRight, Code2, Eye, EyeOff, FileText, Images, Lock, Loader2, Maximize2, MessageSquare, Minimize2, Monitor, Palette, Pencil, Pipette, Redo2, Rocket, RotateCcw, RotateCw, SlidersHorizontal, Smartphone, Tablet, Trash2Icon, Undo2, X } from "lucide-react";
import { compressImageForUpload } from "@/src/lib/clientImageCompression";
import { EditorSessionCounters, EditorSessionMetrics, EditorSessionUser, ExportAnalyticsUser, recordEditorSessionAnalytics, recordExportAnalytics } from "./analytics";
import { injectEditableOverlay } from "@/src/lib/klonerIframeRuntime";
import { waitForPreviewResources } from "@/src/lib/previewIframeReadiness";
import { MetaSettings, UploadedAsset } from "./MetaSettings";
import { AiImageLibraryPanel } from "./AiImageLibraryPanel";
import { IS_MOBILE, sanitizeImageName } from "./helpers";
import MiniToolbar from "@/src/lib/miniToolbarV2";
import FloatingBlockToolbar from "@/src/lib/floatingToolbarV2";

function formatSnapshotTime(ts: number) {
    try {
        const d = new Date(ts);
        return d.toLocaleTimeString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
        });
    } catch {
        return "";
    }
}

function formatSnapshotLabel(snap: DraftSnapshot): string {
    const when = formatSnapshotTime(snap.createdAt);
    if (snap.source === "auto") return `${when} · Autosave`;
    if (snap.source === "apply") return `${when} · Applied`;
    return `${when} · Manual`;
}


function deriveRootMetaFromSeoMap(
    seo: SeoMetaByPage | null | undefined
): SeoMeta | undefined {
    if (!seo) return undefined;
    const keys = Object.keys(seo);
    if (!keys.length) return undefined;

    const preferredKey =
        keys.find((k) => k === "single" || k === "/" || k === "home") ?? keys[0];

    const base = seo[preferredKey];

    const anyFavicon = Object.values(seo)
        .map((m) => m.faviconUrl?.trim())
        .find((v) => v && v.length > 0);

    if (!anyFavicon || base.faviconUrl?.trim()) {
        return base;
    }

    return {
        ...base,
        faviconUrl: anyFavicon,
    };
}

export function buildSeoMetaMapForExport(
    byPage: SeoMetaByPage | null | undefined
): SeoMetaMap | undefined {
    if (!byPage || !Object.keys(byPage).length) return undefined;

    const out: SeoMetaMap = {};
    for (const [key, value] of Object.entries(byPage)) {
        out[key] = {
            title: value.title ?? "",
            description: value.description ?? "",
            jsonLd: (value as any).jsonLd ?? null,
        };
    }
    return out;
}

// ───────── NEW: buildFinalExport that fetches meta from Firestore ─────────

// same as before, just showing signature and call style

export async function buildFinalExport(opts: {
    html: string;
    user: FirebaseUser | null;
    draftId?: string | null;
    fallbackSeoMetaByPage?: SeoMetaByPage | null;
}): Promise<string> {
    const { html, user, draftId, fallbackSeoMetaByPage } = opts;

    if (!html) return html;

    let seoFromDb: SeoMetaByPage | null = null;

    if (user && draftId) {
        try {
            const ref = doc(db, "kloner_users", user.uid, "kloner_renders", draftId);
            const snap = await getDocFromServer(ref);

            if (snap.exists()) {
                const data = snap.data() as RenderDoc;
                const fromDb = data.seoMetaByPage as SeoMetaByPage | undefined;
                if (fromDb && Object.keys(fromDb).length > 0) {
                    seoFromDb = fromDb;
                }
            }
        } catch (e) {
            console.error(
                "buildFinalExport: failed to load seoMetaByPage from Firestore",
                { draftId, error: e }
            );
        }
    }

    const mergedSeo: SeoMetaByPage | null =
        seoFromDb && Object.keys(seoFromDb).length > 0
            ? seoFromDb
            : fallbackSeoMetaByPage && Object.keys(fallbackSeoMetaByPage).length > 0
                ? fallbackSeoMetaByPage
                : null;

    const rootMeta = deriveRootMetaFromSeoMap(mergedSeo);

    // Only build this if we actually have a map
    const metaByRoute: SeoMetaMap | undefined = mergedSeo
        ? buildSeoMetaMapForExport(mergedSeo)
        : undefined;

    // 1) scrub + apply base SEO (home/global meta + favicon)
    let out = sanitizeExportHtml(html, rootMeta);

    // 2) If we have per-route SEO, attach data-meta-* and JSON-LD
    if (metaByRoute) {
        out = applySeoMetaToHtml(out, metaByRoute);
        out = injectJsonLdGraph(out, metaByRoute);
    }

    // 3) detect multi-page & inject router
    const hasMultiPage =
        out.includes('class="page-root"') &&
        out.includes("data-route=");

    const withRouter = hasMultiPage ? injectClientRouter(out) : out;

    return withRouter;
}


function injectClientRouter(html: string): string {
    if (!html) return html;

    let out = html; // NO stripping here

    const routerCss = `
<style id="kloner-active-route">
  main.page-root { display: none !important; }
  main.page-root.is-active { display: block !important; }
</style>`.trim();

    const routerScript = `
<script>
(function () {
  function normalizePath(path) {
    if (!path) return "/";
    try {
      var url = new URL(path, window.location.origin);
      path = url.pathname;
    } catch (e) {}
    if (path.length > 1 && path.endsWith("/")) {
      path = path.slice(0, -1);
    }
    return path || "/";
  }

  function updateHeadFromPage(pageEl) {
    if (!pageEl) return;

    var metaTitle = pageEl.getAttribute("data-meta-title");
    var metaDesc = pageEl.getAttribute("data-meta-description");

    // Title
    if (metaTitle && typeof metaTitle === "string") {
      document.title = metaTitle;
    }

    // Description
    if (metaDesc && typeof metaDesc === "string") {
      var descTag = document.querySelector('meta[name="description"]');
      if (!descTag) {
        descTag = document.createElement("meta");
        descTag.setAttribute("name", "description");
        document.head.appendChild(descTag);
      }
      descTag.setAttribute("content", metaDesc);
    }
  }

  function setActiveRoute(path) {
    path = normalizePath(path);
    var pages = document.querySelectorAll("main.page-root");
    var found = false;
    var activePage = null;

    pages.forEach(function (el) {
      var route = normalizePath(el.getAttribute("data-route") || "/");
      if (route === path) {
        el.classList.add("is-active");
        found = true;
        activePage = el;
      } else {
        el.classList.remove("is-active");
      }
    });

    if (!found) {
      pages.forEach(function (el) {
        var route = normalizePath(el.getAttribute("data-route") || "/");
        var isHome = route === "/";
        el.classList.toggle("is-active", isHome);
        if (isHome) activePage = el;
      });
    }

    updateHeadFromPage(activePage);
  }

  // Initial load
  setActiveRoute(window.location.pathname);

  document.addEventListener("click", function (e) {
    var link = e.target.closest("a[href]");
    if (!link) return;

    var href = link.getAttribute("href") || "";
    if (!href.startsWith("/")) return;
    if (href.startsWith("//")) return;
    if (href.startsWith("/api")) return;

    e.preventDefault();

    var url = new URL(href, window.location.origin);
    var pathname = normalizePath(url.pathname);
    window.history.pushState({}, "", pathname);
    setActiveRoute(pathname);
  });

  window.addEventListener("popstate", function () {
    setActiveRoute(window.location.pathname);
  });
})();
</script>`.trim();

    if (out.includes("</head>")) {
        out = out.replace("</head>", routerCss + "\n</head>");
    } else if (out.includes("<head>")) {
        out = out.replace("<head>", "<head>\n" + routerCss + "\n");
    } else {
        out = routerCss + "\n" + out;
    }

    if (out.includes("</body>")) {
        out = out.replace("</body>", routerScript + "\n</body>");
    } else {
        out = out + "\n" + routerScript;
    }

    return out;
}

export type SeoMetaMap = Record<
    string,
    {
        title: string;
        description: string;
        jsonLd: any;
    }
>;


type StyleCmd =
    | { kind: "fontFamily"; value: string }
    | { kind: "fontSizePx"; value: number }
    | { kind: "align"; value: "left" | "center" | "right" }
    | { kind: "textColor"; value: string }
    | { kind: "bgColor"; value: string }
    | { kind: "transform"; value: "none" | "uppercase" }
    | { kind: "weight"; value: string | number }
    | { kind: "letterSpacing"; value: string }
    | { kind: "widthPreset"; value: "auto" | "narrow" | "wide" | "full" }
    | { kind: "imageWidthPx"; value: number }          // NEW
    | { kind: "blockAlign"; value: "left" | "center" | "right" }
    | { kind: "marginTop"; value: "none" | "sm" | "md" | "lg" }
    | { kind: "marginBottom"; value: "none" | "sm" | "md" | "lg" }
    | { kind: "wrap"; value: "normal" | "nowrap" | "balance" };


// derive human label from route
function labelFromRoute(route: string): string {
    if (!route || route === "/") return "Home";

    const clean = route.replace(/^\//, "");
    if (!clean) return "Home";

    return clean
        .split(/[/-]/g)
        .filter(Boolean)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join(" ");
}


// derive pages from a monolithic HTML with <main class="page-root" data-route="...">
function derivePagesFromHtml(html: string): EditorPage[] {
    if (typeof window === "undefined") return [];
    try {
        const cleaned = stripScripts(stripEditorArtifacts(html));
        const parser = new DOMParser();
        const doc = parser.parseFromString(cleaned, "text/html");
        const mains = Array.from(
            doc.querySelectorAll("main.page-root[data-route]")
        ) as HTMLElement[];

        if (!mains.length) return [];

        return mains.map((el) => {
            const route = el.getAttribute("data-route") || "/";
            const labelAttr = el.getAttribute("data-label") || "";
            const label = labelAttr || labelFromRoute(route);
            return {
                id: route,
                label,
                html,
            };
        });
    } catch {
        return [];
    }
}

type DerivedTheme = {
    textColors: string[];
    bgColors: string[];
    fontFamilies: string[];
};

type SidePanelMode = "style" | "meta" | "ai-library" | "code" | "revision-chat";


export type SeoMetaByPage = Record<string, SeoMeta>;

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
    let h = hex.replace("#", "").trim();
    if (h.length === 3) {
        h = h
            .split("")
            .map((ch) => ch + ch)
            .join("");
    }
    if (h.length !== 6) return null;
    const num = parseInt(h, 16);
    return {
        r: (num >> 16) & 255,
        g: (num >> 8) & 255,
        b: num & 255,
    };
}

function luminance(hex: string): number {
    const rgb = hexToRgb(hex);
    if (!rgb) return 0;
    const norm = ["r", "g", "b"].map((k) => {
        let v = (rgb as any)[k] / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    // relative luminance
    return 0.2126 * norm[0] + 0.7152 * norm[1] + 0.0722 * norm[2];
}

function deriveThemeFromInitialHtml(html: string | undefined | null): DerivedTheme {
    if (!html) return { textColors: [], bgColors: [], fontFamilies: [] };

    const hexRe = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
    const fontRe = /font-family\s*:\s*([^;]+);?/gi;

    const colorSet = new Set<string>();
    let m: RegExpExecArray | null;

    while ((m = hexRe.exec(html))) {
        const c = m[0].toLowerCase();
        colorSet.add(c);
    }

    const allColors = Array.from(colorSet);

    // classify: darker → text, lighter → background (rough cut)
    const textColors: string[] = [];
    const bgColors: string[] = [];

    for (const c of allColors) {
        const L = luminance(c);
        if (L <= 0.5) textColors.push(c);
        else bgColors.push(c);
    }

    // cap counts so the UI doesn’t explode
    const textColorsTrimmed = textColors.slice(0, 10);
    const bgColorsTrimmed = bgColors.slice(0, 10);

    // fonts
    const fontSet = new Set<string>();
    while ((m = fontRe.exec(html))) {
        const decl = m[1];
        const families = decl.split(",").map((p) =>
            p.trim().replace(/^["']|["']$/g, "")
        );
        for (const fam of families) {
            const lower = fam.toLowerCase();
            if (!fam) continue;
            if (
                lower === "sans-serif" ||
                lower === "serif" ||
                lower === "monospace" ||
                lower === "system-ui"
            ) {
                continue;
            }
            fontSet.add(fam);
        }
    }

    const fontFamilies = Array.from(fontSet).slice(0, 8);

    return {
        textColors: textColorsTrimmed,
        bgColors: bgColorsTrimmed,
        fontFamilies,
    };
}

interface AiEditSuggestion { createdAt: string, afterHtml: string, id: string; renderId: string; prompt: string; summary: string; beforeHtml: string; }

type DraftSnapshotSource = "manual" | "auto" | "before-ai" | "apply" | "ai-edit";

type DraftSnapshot = {
    id: string;
    createdAt: number;
    html: string;
    source: DraftSnapshotSource;
    summary?: string;
    prompt?: string;
};

const SINGLE_PAGE_KEY = "__single__";
export function AppPreviewEditorCore({
    initialHtml,
    sourceImage,
    onClose,
    onRequestExitEditor,
    onExport,
    draftId,
    saveDraft,
    onLiveHtml,
    pages,
    initialPageId,
    onPageHtmlChange,
    initialArchivedPageIds,
    initialSeoMeta,
    onSaveMeta,
    initialSeoMetaByPage,
    onArchivedPageIdsChange,
    isAdmin = false,
    baseHref,
    viewMode = "custom",
    onChangeViewMode,
    isProduction = false,
    billingState = "free",
    hasSubscriptionHistory = false,
    billingAccessLoading = false,
    billingTier,
    appName,
    isRenaming,
    tempName,
    onTempNameChange,
    startRename,
    cancelRename,
    handleRename,
    onSidebarVisibilityChange,
    sharedUiScale,
    onSharedUiScaleChange,
    editableHtmlPaths,
    currentHtmlPath,
    preserveRuntimeScripts,
    onSelectHtmlPath,
    preferredSidePanelMode,
    sourceFiles,
    registerBeforeExitFlush,
    onTakeBuilderTour,
    isVercelConnected = false,
    onConnectVercel,
    hasVercelProject = false,
    onPrepareVercelProject,
    isFilesHydrated = true,
    filesHydrationProgress = null,
    isPreviewReady = true,
    isFilesHydrationActive = false,
    deployLocked = false,
    accessLocked = false,
    showTour,
    previewOpenToken = 0,
    onRequestDeployCheckout,
    showRightSidebarToggle = true,
}: Props) {
    const { user, userTier, loading: authLoading } = useAuth() as { user: FirebaseUser | null; userTier: UserTier; loading: boolean };
    const effectiveUserTier = billingTier ?? userTier;
    const isDevCodeMode = process.env.NODE_ENV === "development";
    const [nameHint, setNameHint] = useState<string>("");
    const [version, setVersion] = useState<number>(1);
    const [mode, setMode] = useState<ViewMode>("preview");
    const [device, setDevice] = useState<Device>("desktop");
    const [dirty, setDirty] = useState(false);
    // Last HTML this editor pushed up via onLiveHtml. The parent writes it
    // into app.files, which flows back down as initialHtml. That echo must
    // not reset the draft/dirty/history (see the initialHtml effect below),
    // or flush-before-exit sees dirty=false and never persists the edit,
    // leaving the AI editor preview showing stale HTML.
    const lastEmittedLiveHtmlRef = useRef<string>("");
    const dirtyRef = useRef(false);
    useEffect(() => {
        dirtyRef.current = dirty;
    }, [dirty]);
    const emitLive = useCallback(
        (html: string) => {
            lastEmittedLiveHtmlRef.current = html;
            onLiveHtml?.(html, currentHtmlPath || undefined);
        },
        [currentHtmlPath, onLiveHtml]
    );
    const [savingDraft, setSavingDraft] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [localTrialCheckoutBusy, setLocalTrialCheckoutBusy] = useState(false);
    const [exportNote, setExportNote] = useState<string>("");
    const [applyingPreview, setApplyingPreview] = useState(false);
    const [closing, setClosing] = useState(false);
    const [closePrompt, setClosePrompt] = useState(false);
    const [exportPrompt, setExportPrompt] = useState(false);
    const [showDeployUpgradePaywall, setShowDeployUpgradePaywall] = useState(false);
    const [showAccessUpgradePaywall, setShowAccessUpgradePaywall] = useState(false);
    // Funnel: preview-editor paywalls had no paywall_viewed. Fire on open
    // and on consent-accepted if already open; lib dedupes per trigger.
    useEffect(() => {
        const fire = () => {
            if (showAccessUpgradePaywall) {
                trackMixpanel("paywall_viewed", { surface: "editor", trigger: "editor_access" });
            }
            if (showDeployUpgradePaywall) {
                trackMixpanel("paywall_viewed", { surface: "editor", trigger: "deploy" });
            }
        };
        fire();
        window.addEventListener(CONSENT_ACCEPTED_EVENT, fire);
        return () => window.removeEventListener(CONSENT_ACCEPTED_EVENT, fire);
    }, [showAccessUpgradePaywall, showDeployUpgradePaywall]);
    const shouldShowTour = typeof showTour === "boolean" ? showTour : true;
    const [hasCompletedPreviewTour, setHasCompletedPreviewTour] = useState(false);
    const [previewTourDontShowAgain, setPreviewTourDontShowAgain] = useState(false);
    const [controlsCollapsed, setControlsCollapsed] = useState<boolean>(false);
    const [sidePanelMode, setSidePanelMode] = useState<
        "style" | "meta" | "code" | "ai-library" | "revision-chat"
    >("style");

    const [prefetchedAiSuggestions, setPrefetchedAiSuggestions] = useState<AiEditSuggestion[] | undefined>(undefined);
    const [prefetchedAiMeta, setPrefetchedAiMeta] = useState<any | null>(null);
    const [prefetchedAiHistoryError, setPrefetchedAiHistoryError] = useState<string | null>(null);
    const [prefetchedAiHistoryLoading, setPrefetchedAiHistoryLoading] = useState<boolean>(false);
    const canUsePremiumImagesTab = effectiveUserTier === "pro" || effectiveUserTier === "agency";
    const shouldLockImagesTab = !billingAccessLoading && !authLoading && !canUsePremiumImagesTab;

    function normalizeAiEditCreatedAt(raw: any): string {
        if (!raw) return "";
        if (typeof raw === "string") return raw;
        if (raw instanceof Date) return raw.toISOString();
        if (typeof raw === "number") {
            const d = new Date(raw);
            return Number.isNaN(d.getTime()) ? "" : d.toISOString();
        }
        if (typeof raw === "object" && typeof raw._seconds === "number") {
            const ms =
                raw._seconds * 1000 +
                (typeof raw._nanoseconds === "number" ? Math.floor(raw._nanoseconds / 1e6) : 0);
            const d = new Date(ms);
            return Number.isNaN(d.getTime()) ? "" : d.toISOString();
        }
        return "";
    }

    useEffect(() => {
        let cancelled = false;

        async function prefetchAiHistory() {
            if (!draftId) {
                setPrefetchedAiSuggestions(undefined);
                setPrefetchedAiMeta(null);
                setPrefetchedAiHistoryError(null);
                setPrefetchedAiHistoryLoading(false);
                return;
            }

            setPrefetchedAiHistoryLoading(true);

            try {
                const res = await fetch(`/api/ai-edit?renderId=${encodeURIComponent(draftId)}`, {
                    credentials: "include",
                });
                const j = await res.json().catch(() => null);
                if (cancelled) return;

                const rawSuggestions: any[] = Array.isArray(j?.suggestions) ? j.suggestions : [];
                const normalized: AiEditSuggestion[] = rawSuggestions.map((s) => ({
                    ...(s as any),
                    createdAt: normalizeAiEditCreatedAt((s as any).createdAt),
                }));

                setPrefetchedAiSuggestions(normalized);
                setPrefetchedAiMeta(j?.meta ?? null);
                setPrefetchedAiHistoryError(
                    res.ok ? null : j?.error || `Failed to load AI edit history (status ${res.status}).`
                );
            } catch {
                if (cancelled) return;
                setPrefetchedAiHistoryError(
                    "Failed to load AI edit history. It will update after your next edit."
                );
            } finally {
                if (!cancelled) setPrefetchedAiHistoryLoading(false);
            }
        }

        prefetchAiHistory();

        return () => {
            cancelled = true;
        };
    }, [draftId]);
    const [htmlDraft, setHtmlDraft] = useState<string>("");
    const [previewHtml, setPreviewHtml] = useState<string>("");
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [iframeReady, setIframeReady] = useState(false);
    const [localRuntimeFailure, setLocalRuntimeFailure] = useState<PreviewRuntimeEvidence | null>(null);
    const [localRuntimeUnavailable, setLocalRuntimeUnavailable] = useState(false);
    // Entry grace (don, Dec 14): this editor stays mounted but hidden in
    // Chat mode, so failure state must never carry across a Custom entry.
    const [localEntryGraceDone, setLocalEntryGraceDone] = useState(false);
    const [localPreviewReload, setLocalPreviewReload] = useState(0);
    const localRuntimeObservedRef = useRef(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const [activePageId, setActivePageId] = useState<string>("");
    const [derivedPages, setDerivedPages] = useState<EditorPage[]>([]);
    const [pageSwitchConfirm, setPageSwitchConfirm] = useState<{ targetId: string } | null>(null);
    const [aiPreviewHtml, setAiPreviewHtml] = useState<string | null>(null);
    const [showSaveNudge, setShowSaveNudge] = useState(false);
    const [saveNudgeArmed, setSaveNudgeArmed] = useState(false);
    const [isPreviewImageHydrating, setIsPreviewImageHydrating] = useState(false);
    const previewDirtyBaselineRef = useRef<string>("");
    const previewImageHydrationRunRef = useRef(0);
    const previewImageHydrationTimeoutRef = useRef<number | null>(null);
    const previewImageHydrationCleanupRef = useRef<(() => void) | null>(null);

    const [aiHistory, setAiHistory] = useState<AiEditSuggestion[]>([]);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [sidebarHidden, setSidebarHidden] = useState(false);
    const [rightSidebarHidden, setRightSidebarHidden] = useState(false);
    const [isCompactLayout, setIsCompactLayout] = useState(false);
    const [mobileTab, setMobileTab] = useState<"preview" | "panel">("preview");
    const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
    // dragging iframe
    const previewDragControls = useDragControls();

    const [isDraggingPreview, setIsDraggingPreview] = useState(false);
    const shouldRunPreviewTour = !isCompactLayout && shouldShowTour;
    const hasCurrentSubscriptionAccess = hasSubscriptionAccess(billingState);
    const shouldLockPreviewEditor = !billingAccessLoading &&
        (accessLocked || (!hasCurrentSubscriptionAccess && effectiveUserTier === "free")) &&
        !isAdmin &&
        !authLoading;
    const shouldAutoOpenAccessPaywallFromTour = shouldRunPreviewTour && previewTourDontShowAgain && shouldLockPreviewEditor;
    const shouldLockPreviewPanels =
        shouldLockPreviewEditor &&
        (!shouldRunPreviewTour || hasCompletedPreviewTour);

    useEffect(() => {
        if (!shouldAutoOpenAccessPaywallFromTour) return;
        setHasCompletedPreviewTour(true);
        setShowAccessUpgradePaywall(true);
    }, [shouldAutoOpenAccessPaywallFromTour]);

    useEffect(() => {
        if (typeof window === "undefined") return;

        try {
            const stored = window.localStorage.getItem(PREVIEW_SIDEBAR_KEY);
            if (stored === "1") setSidebarHidden(true);
            if (stored === "0") setSidebarHidden(false);
            if (stored == null && window.innerHeight < 860) {
                setSidebarHidden(true);
            }
        } catch {
            // Ignore storage access issues.
        }
    }, []);

    useEffect(() => {
        if (typeof window === "undefined") return;

        try {
            const stored = window.localStorage.getItem(PREVIEW_RIGHT_SIDEBAR_KEY);
            if (stored === "1") setRightSidebarHidden(true);
            if (stored === "0") setRightSidebarHidden(false);
        } catch {
            // Ignore storage access issues.
        }
    }, []);

    useEffect(() => {
        if (typeof window === "undefined") return;

        setPreviewTourDontShowAgain(hasPreviewEditorTourDontShowAgain());
    }, []);

    const handlePreviewTourExit = useCallback(() => {
        setHasCompletedPreviewTour(true);
        if (shouldLockPreviewEditor) {
            setShowAccessUpgradePaywall(true);
        }
    }, [shouldLockPreviewEditor]);

    const handlePreviewTourDontShowAgain = useCallback(() => {
        setPreviewTourDontShowAgain(true);
        setHasCompletedPreviewTour(true);
        if (shouldLockPreviewEditor) {
            setShowAccessUpgradePaywall(true);
        }
    }, [shouldLockPreviewEditor]);

    // 1) Per-session counters
    const sessionCountersRef = useRef<EditorSessionCounters>({
        save: 0,
        export: 0,
        autosave: 0,
        pageSwitch: 0,
        deviceSwitch: 0,
        modeSwitch: 0,
        archive: 0,
        restore: 0,
        historyRestore: 0,
        historyClear: 0,
        historyDelete: 0,
        aiEdit: 0,
        aiApply: 0,
        aiMiniToolbar: 0,
    });

    // Debug: see bumps in dev
    function bumpSessionCounter<K extends keyof EditorSessionCounters>(key: K) {
        const prev = sessionCountersRef.current[key] ?? 0;
        const next = prev + 1;
        sessionCountersRef.current[key] = next;
    }

    // 2) Keep the latest user in a ref so we don't depend on [user]
    const sessionUserRef = useRef<EditorSessionUser>(user);
    useEffect(() => {
        sessionUserRef.current = user;
    }, [user]);

    // Tour message listener
    useEffect(() => {
        const handleTourMessage = (event: MessageEvent) => {
            if (event.data?.type === "kloner:tour-show-style-panel") {
                setSidePanelMode("style");
                setSidebarHidden(false);
                setMobileTab("panel");
            } else if (event.data?.type === "kloner:tour-show-ai-panel") {
                // AI chat is handled in AppBuilderEditor; keep preview editor manual-only.
                setSidePanelMode("style");
                setSidebarHidden(false);
                setMobileTab("panel");
            }
        };
        
        window.addEventListener("message", handleTourMessage);
        return () => window.removeEventListener("message", handleTourMessage);
    }, []);

    useEffect(() => {
        if (typeof window === "undefined") return;

        const mq = window.matchMedia("(max-width: 767px)");
        const update = () => setIsCompactLayout(Boolean(mq.matches));
        update();

        if (typeof mq.addEventListener === "function") {
            mq.addEventListener("change", update);
            return () => mq.removeEventListener("change", update);
        }

        const legacyMq = mq as MediaQueryList & {
            addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
            removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
        };
        legacyMq.addListener?.(update);
        return () => legacyMq.removeListener?.(update);
    }, []);

    useEffect(() => {
        if (!isCompactLayout) {
            setMobileControlsOpen(false);
            return;
        }
        setMobileTab("preview");
    }, [isCompactLayout]);

    // 3) Timing + flush guards
    const sessionStartRef = useRef<number | null>(null);
    const sessionFlushedRef = useRef(false);

    // 4) Session timing + flush effect (runs once per mount)
    useEffect(() => {
        // start timing when editor mounts
        sessionStartRef.current = Date.now();
        sessionFlushedRef.current = false;

        // reset counters each mount so this session is isolated
        sessionCountersRef.current = {
            save: 0,
            export: 0,
            autosave: 0,
            pageSwitch: 0,
            deviceSwitch: 0,
            modeSwitch: 0,
            archive: 0,
            restore: 0,

            historyRestore: 0,
            historyClear: 0,
            historyDelete: 0,

            aiEdit: 0,
            aiApply: 0,
            aiMiniToolbar: 0,
        };

        const flushSession = (reason: string) => {
            if (sessionFlushedRef.current) return;
            sessionFlushedRef.current = true;

            const start = sessionStartRef.current ?? Date.now();
            const durationMs = Date.now() - start;
            const counters = sessionCountersRef.current;
            const u = sessionUserRef.current;

            if (!u?.uid) {
                return;
            }

            // fire-and-forget; must not block navigation
            void recordEditorSessionAnalytics(u, durationMs, reason, counters).catch((err) => {
                console.error("AppPreviewEditor session analytics flush failed", err);
            });
        };

        const handleBeforeUnload = () => flushSession("beforeunload");

        const handleVisibilityChange = () => {
            if (document.visibilityState === "hidden") {
                flushSession("visibility_hidden");
            }
        };

        window.addEventListener("beforeunload", handleBeforeUnload);
        document.addEventListener("visibilitychange", handleVisibilityChange);

        return () => {
            window.removeEventListener("beforeunload", handleBeforeUnload);
            document.removeEventListener("visibilitychange", handleVisibilityChange);

            // catch route change / modal close / unmount
            flushSession("unmount");
        };
    }, []); // IMPORTANT: run once per mount, not on [user]


    useEffect(() => {
        const handlePointerUp = () => {
            // Any pointer release ends drag and re-enables iframe events
            setIsDraggingPreview(false);
        };

        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerUp);

        return () => {
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", handlePointerUp);
        };
    }, []);

    useEffect(() => {
        if (!previewDragControls) return;

        const handlePointerUp = (event: PointerEvent | MouseEvent | TouchEvent) => {
            try {
                // Hard stop any active drag on pointer release anywhere
                // DragControls may not expose stop() in the TS type for some versions,
                // so call it dynamically via any to avoid a compile error.
                (previewDragControls as any).stop?.(event as any);
            } catch {
                // ignore – stop() is safe to call even if nothing is dragging
            }
        };

        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerUp);
        window.addEventListener("mouseup", handlePointerUp);
        window.addEventListener("touchend", handlePointerUp);

        return () => {
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", handlePointerUp);
            window.removeEventListener("mouseup", handlePointerUp);
            window.removeEventListener("touchend", handlePointerUp);
        };
    }, [previewDragControls]);


    // Custom colors
    const [customTextColor, setCustomTextColor] = useState<string>("#000000");
    const [customBgColor, setCustomBgColor] = useState<string>("#ffffff");
    const [selectionMeta, setSelectionMeta] = useState<SelectionMeta>({ has: false });
    const [lastSelectedPath, setLastSelectedPath] = useState(null);
    const [archivedPageIds, setArchivedPageIds] = useState<string[]>([]);
    const { showAlert, showConfirm } = useModal();
    const [showPageLayers, setShowPageLayers] = useState(false);
        const [isPageDropdownOpen, setIsPageDropdownOpen] = useState(false);
        const pageDropdownRef = useRef<HTMLDivElement | null>(null);

    // inside your component body
    const [isPreviewFullscreen, setIsPreviewFullscreen] = useState(false);
    const [previewTourStartToken, setPreviewTourStartToken] = useState(0);

    const togglePreviewFullscreen = () => {
        setIsPreviewFullscreen((prev) => !prev);
    };

    const handleTakePreviewTour = useCallback(() => {
        setHasCompletedPreviewTour(false);
        setPreviewTourStartToken((token) => token + 1);
    }, []);

    const previewTourSeededRef = useRef(false);
    useEffect(() => {
        if (typeof window === "undefined") return;
        if (previewTourSeededRef.current) return;
        if (viewMode !== "custom" && viewMode !== "images") return;
        if (hasCompletedPreviewTour) return;

        previewTourSeededRef.current = true;
        setPreviewTourStartToken((token) => token + 1);
    }, [hasCompletedPreviewTour, viewMode]);

    const startTrialCheckout = useCallback(async () => {
        if (localTrialCheckoutBusy) return;
        if (typeof window === "undefined") return;

        setLocalTrialCheckoutBusy(true);
        try {
            await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

            if (onRequestDeployCheckout) {
                await Promise.resolve(onRequestDeployCheckout());
                return;
            }

            if (!draftId) {
                void showAlert("We couldn’t determine which project to upgrade. Please reopen the editor and try again.", "Checkout Error");
                return;
            }

            const csrf = await ensureSessionAndCsrf().catch(() => null);
            const res = await fetch("/api/billing/create-checkout-session", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(typeof csrf === "string" && csrf ? { "x-csrf": csrf } : {}),
                },
                credentials: "include",
                cache: "no-store",
                body: JSON.stringify({
                    plan: "pro",
                    checkoutContext: "editor_deploy",
                    returnRenderId: draftId,
                    returnStep: 3,
                }),
            });

            if (res.status === 401) {
                const next = encodeURIComponent(window.location.pathname + window.location.search);
                window.location.href = `/login?next=${next}`;
                return;
            }

            const data = await res.json().catch(() => ({} as any));
            if (!res.ok || !data?.url) {
                void showAlert(data?.error || "Unable to start checkout.", "Checkout Error");
                return;
            }
            if (data.requiresAction) {
                await showAlert("Your bank requires verification to complete this payment. You will be redirected to your bank now. Your trial and site stay unchanged until payment succeeds.", "Bank verification required");
            }
            window.location.href = data.url;
        } catch (err) {
            console.error("startTrialCheckout failed", err);
            void showAlert("Checkout is taking too long. Please try again in a few seconds.", "Checkout Error");
        } finally {
            setLocalTrialCheckoutBusy(false);
        }
    }, [draftId, localTrialCheckoutBusy, onRequestDeployCheckout, showAlert]);

        useEffect(() => {
            if (!isPageDropdownOpen) return;
            const onPointerDown = (e: MouseEvent) => {
                if (pageDropdownRef.current && !pageDropdownRef.current.contains(e.target as Node)) {
                    setIsPageDropdownOpen(false);
                }
            };
            const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") setIsPageDropdownOpen(false); };
            document.addEventListener("mousedown", onPointerDown);
            document.addEventListener("keydown", onKeyDown);
            return () => {
                document.removeEventListener("mousedown", onPointerDown);
                document.removeEventListener("keydown", onKeyDown);
            };
        }, [isPageDropdownOpen]);

    useEffect(() => {
        const api = getPreviewIframeApi();
        if (!api?.setDevice) return;
        try {
            api.setDevice(device);
        } catch {
            // ignore
        }
    }, [device]);

    useEffect(() => {
        if (Array.isArray(initialArchivedPageIds)) {
            const next = initialArchivedPageIds.filter(
                (v) => typeof v === "string" && v.trim().length > 0
            );
            setArchivedPageIds(next);
        } else {
            setArchivedPageIds([]);
        }
    }, [initialArchivedPageIds]);

    function pushArchivedIds(updater: (prev: string[]) => string[]) {
        setArchivedPageIds((prev) => {
            const next = updater(prev);
            if (onArchivedPageIdsChange) {
                onArchivedPageIdsChange(next);
            }
            return next;
        });
        bumpSessionCounter("archive");
    }

    function archivePageInHtmlById(html: string, pageId: string): string {
        if (!html) return html;
        if (typeof window === "undefined" || typeof DOMParser === "undefined") return html;

        const normalizeRoute = (r: string) => {
            const s = (r || "").trim();
            if (!s) return s;
            return s.startsWith("/") ? s : `/${s}`;
        };

        const archivedRoute = normalizeRoute(pageId);

        const hrefTargetsArchivedRoute = (hrefRaw: string | null) => {
            const href = (hrefRaw || "").trim();
            if (!href) return false;

            if (href.startsWith("#")) return false;
            if (/^(mailto:|tel:|javascript:)/i.test(href)) return false;

            // absolute URL
            if (/^https?:\/\//i.test(href)) {
                try {
                    const u = new URL(href);
                    const p = normalizeRoute(u.pathname || "");
                    return p === archivedRoute || p.startsWith(archivedRoute + "/");
                } catch {
                    return false;
                }
            }

            // relative/path URL
            const clean = href.split(/[?#]/)[0] || href;
            const p = normalizeRoute(clean);
            return p === archivedRoute || p.startsWith(archivedRoute + "/");
        };

        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(html, "text/html");

            // Remove the route-filtering CSS that conflicts with archive display logic
            const routeStyle = doc.querySelector('style#kloner-active-route');
            if (routeStyle) routeStyle.remove();

            // Archive the page content node(s)
            const nodes = doc.querySelectorAll<HTMLElement>(`main.page-root[data-route="${archivedRoute}"]`);
            if (nodes.length === 0) {
                console.warn(`[archivePageInHtmlById] No page found with route: ${archivedRoute}`);
                return html;
            }

            nodes.forEach((node) => {
                node.setAttribute("data-kloner-archived", "1");
                node.style.setProperty("display", "none", "important");
            });

            // Block navigation to the archived route
            const anchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]"));
            anchors.forEach((a) => {
                const href = a.getAttribute("href");
                if (!hrefTargetsArchivedRoute(href)) return;

                if (!a.hasAttribute("data-kloner-orig-href")) {
                    a.setAttribute("data-kloner-orig-href", href || "");
                }

                a.setAttribute("data-kloner-nav-blocked", "1");
                a.setAttribute("data-kloner-blocked-route", archivedRoute);

                a.setAttribute("aria-disabled", "true");
                a.setAttribute("tabindex", "-1");
                a.setAttribute("href", "#");

                a.style.setProperty("pointer-events", "none", "important");
                a.style.setProperty("cursor", "not-allowed", "important");
                a.style.setProperty("opacity", "0.6", "important");
            });

            return "<!doctype html>\n" + doc.documentElement.outerHTML;
        } catch (err) {
            console.warn("[archivePageInHtmlById] failed", err);
            return html;
        }
    }

    function restorePageInHtmlById(html: string, pageId: string): string {
        if (!html) return html;
        if (typeof window === "undefined" || typeof DOMParser === "undefined") return html;

        const normalizeRoute = (r: string) => {
            const s = (r || "").trim();
            if (!s) return s;
            return s.startsWith("/") ? s : `/${s}`;
        };

        const restoredRoute = normalizeRoute(pageId);

        const isLegacyDisabledLinkForRoute = (a: HTMLAnchorElement) => {
            const href = (a.getAttribute("href") || "").trim();
            const ariaDisabled = (a.getAttribute("aria-disabled") || "").trim() === "true";
            const tabindex = (a.getAttribute("tabindex") || "").trim() === "-1";
            const text = (a.textContent || "").trim().toLowerCase();

            // Your current HTML disables nav items by setting href="#" + aria-disabled/tabindex
            // Legacy fallback: only re-enable if it looks like the nav item for this route.
            if (!(href === "#" && ariaDisabled && tabindex)) return false;

            // If archive wrote a blocked-route marker, prefer that.
            const blockedRoute = (a.getAttribute("data-kloner-blocked-route") || "").trim();
            if (blockedRoute) return normalizeRoute(blockedRoute) === restoredRoute;

            // No marker present (your pasted HTML). Infer from label for common routes.
            const routeLabel = restoredRoute.replace(/^\//, "").trim().toLowerCase(); // "community"
            if (!routeLabel) return false;

            // Match exact word or includes (covers "Community", "Community Builds", etc.)
            return text === routeLabel || text.includes(routeLabel);
        };

        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(html, "text/html");

            // Remove the route-filtering CSS that conflicts with restore display logic
            const routeStyle = doc.querySelector('style#kloner-active-route');
            if (routeStyle) routeStyle.remove();

            // Restore the page content node(s)
            const nodes = doc.querySelectorAll<HTMLElement>(`main.page-root[data-route="${restoredRoute}"]`);
            if (nodes.length === 0) {
                console.warn(`[restorePageInHtmlById] No page found with route: ${restoredRoute}`);
                return html;
            }

            nodes.forEach((node) => {
                node.removeAttribute("data-kloner-archived");
                node.style.removeProperty("display");
            });

            // Unblock navigation (new marker-based)
            const blocked = Array.from(
                doc.querySelectorAll<HTMLAnchorElement>(`a[data-kloner-nav-blocked="1"][data-kloner-blocked-route="${restoredRoute}"]`)
            );

            blocked.forEach((a) => {
                const orig = a.getAttribute("data-kloner-orig-href");
                if (orig != null && orig.trim()) {
                    a.setAttribute("href", orig);
                } else {
                    a.setAttribute("href", restoredRoute);
                }

                a.removeAttribute("data-kloner-orig-href");
                a.removeAttribute("data-kloner-nav-blocked");
                a.removeAttribute("data-kloner-blocked-route");

                a.removeAttribute("aria-disabled");
                a.removeAttribute("tabindex");

                a.style.removeProperty("pointer-events");
                a.style.removeProperty("cursor");
                a.style.removeProperty("opacity");
            });

            // Legacy fallback (for HTML like you pasted: disabled links without kloner markers)
            const allAnchors = Array.from(doc.querySelectorAll<HTMLAnchorElement>("a[href]"));
            allAnchors.forEach((a) => {
                if (!isLegacyDisabledLinkForRoute(a)) return;

                a.setAttribute("href", restoredRoute);

                a.removeAttribute("aria-disabled");
                a.removeAttribute("tabindex");

                a.style.removeProperty("pointer-events");
                a.style.removeProperty("cursor");
                a.style.removeProperty("opacity");
            });

            return "<!doctype html>\n" + doc.documentElement.outerHTML;
        } catch (err) {
            console.warn("[restorePageInHtmlById] failed", err);
            return html;
        }
    }

    function archivePage(pageId: string) {
        if (
            !window.confirm(
                "Archive this page? It will be removed from the preview and export, but you can restore it later."
            )
        ) {
            return;
        }

        // update in-editor + propagate up
        pushArchivedIds((prev) =>
            prev.includes(pageId) ? prev : [...prev, pageId]
        );

        setHtmlDraft((prev) => {
            if (!prev) return prev;

            // non-destructive: mark as archived + hide, don't delete
            const next = archivePageInHtmlById(prev, pageId);

            setPreviewHtml(next);
            emitLive(next);
            setDirty(true);

            return next;
        });
    }


    const restorePage = (pageId: string) => {

        // drop from archive list + propagate up
        pushArchivedIds((prev) => prev.filter((id) => id !== pageId));
        bumpSessionCounter("restore");

        setHtmlDraft((prev) => {
            if (!prev) return prev;
            const next = restorePageInHtmlById(prev, pageId);
            setPreviewHtml(next);
            emitLive(next);
            setDirty(true);
            return next;
        });
    };


    function aiSuggestionToSnapshot(s: AiEditSuggestion): DraftSnapshot {
        let createdMs: number | null = null;

        if (s.createdAt) {
            const t = new Date(s.createdAt as any).getTime();
            createdMs = Number.isNaN(t) ? null : t;
        }

        return {
            id: `ai-${s.id}`,
            html: s.afterHtml,
            createdAt: createdMs ?? 0, // or keep 0 so unknown ones sink to the bottom
            source: "ai-edit",
            summary: s.summary,
            prompt: s.prompt,
        };
    }


    function applySnapshotHtml(html: string) {
        let cleanedHtml = html;
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(html, "text/html");
            cleanedHtml = snapshotCleanFromDocument(doc);
        } catch (err) {
            console.warn("[PreviewEditor] failed to clean snapshot HTML", err);
        }

        setHtmlDraft(cleanedHtml);
        setPreviewHtml(cleanedHtml);
        setDirty(true);
        emitLive(cleanedHtml);
    }

    // Dont remove
    const localImageStore: Map<string, File> = new Map();

    // this is used as a “last known good” snapshot for export fallback
    const [activeSeoMetaByPage, setActiveSeoMetaByPage] = useState<
        Record<string, SeoMeta> | null
    >(null);

    function postToEditor(data: any) {
        const iframe = iframeRef.current;
        if (!iframe) return;
        iframe.contentWindow?.postMessage(data, "*");
    }

    function getPreviewIframeApi(): any | null {
        const iframe = iframeRef.current;
        if (!iframe) return null;

        try {
            return iframe.contentWindow?.__klonerApi ?? null;
        } catch {
            return null;
        }
    }

    function getPreviewIframeDocument(): Document | null {
        const iframe = iframeRef.current;
        if (!iframe) return null;

        try {
            return iframe.contentDocument ?? null;
        } catch {
            return null;
        }
    }

    function getSelectedBlockHtml(): string | null {
        const doc = getPreviewIframeDocument();
        if (!doc) return null;

        // prefer live selection path; fall back to lastSelectedPath
        const path =
            (selectionMeta && selectionMeta.path) ||
            lastSelectedPath ||
            null;

        if (path) {
            const elByPath = doc.querySelector(
                `[data-kloner-path="${path}"]`
            ) as HTMLElement | null;
            if (elByPath) return elByPath.outerHTML;
        }

        // final fallback: any hard selection markers you still use
        const el =
            (doc.querySelector("[data-kloner-sel='1']") as HTMLElement | null) ||
            (doc.querySelector("[data-kloner-selected='true']") as HTMLElement | null);

        if (!el) return null;
        return el.outerHTML;
    }

    useEffect(() => {
        if (typeof window === "undefined") return;

        const seen = isDevCodeMode ? false : window.localStorage.getItem(SAVE_NUDGE_KEY) === "1";
        if (!seen) {
            setSaveNudgeArmed(true);
        }
    }, []);


    useEffect(() => {
        if (!saveNudgeArmed) return;
        if (!dirty) return; // no edits yet, nothing to remind

        const timer = window.setTimeout(() => {
            setShowSaveNudge(true);
            setSaveNudgeArmed(false);

            if (typeof window !== "undefined") {
                window.localStorage.setItem(SAVE_NUDGE_KEY, "1");
            }

            // auto-hide after 15s
            window.setTimeout(() => {
                setShowSaveNudge(false);
            }, 10_000); // show for 10 seconds
        }, 120_000); // 2 minutes of editing

        return () => window.clearTimeout(timer);
    }, [dirty, saveNudgeArmed]);


    /**
     * Apply updated block HTML to the currently selected element in the iframe
     * and optionally serialize the full document back to a string.
     *
     * If mutateIframeOnly = true:
     *   - mutate the iframe DOM for visual preview, but do not rely on it as source of truth
     *   - still returns the serialized full HTML so you can feed it into your preview mechanism
     *
     * If mutateIframeOnly = false:
     *   - mutate iframe DOM and use the serialized HTML as new draft + preview
     */
    function applyBlockHtmlToIframeAndSerialize(
        updatedBlockHtml: string,
        mutateIframeOnly: boolean
    ): string | null {
        const iframe = iframeRef.current;
        if (!iframe) return null;

        const doc = getPreviewIframeDocument();
        if (!doc) return null;

        const path =
            (selectionMeta && selectionMeta.path) ||
            lastSelectedPath ||
            null;

        let targetEl: Element | null = null;

        if (path) {
            targetEl = doc.querySelector(
                `[data-kloner-path="${path}"]`
            );
        }

        if (!targetEl) {
            targetEl =
                doc.querySelector("[data-kloner-selected='true']") ||
                doc.querySelector("[data-kloner-sel='1']");
        }

        if (!targetEl) {
            console.warn("[ai-edit] no selected block found in iframe for replacement");
            return null;
        }

        const range = doc.createRange();
        const fragment = range.createContextualFragment(updatedBlockHtml);
        targetEl.replaceWith(fragment);

        // Serialize full document for preview / commit
        const fullHtml = "<!doctype html>\n" + doc.documentElement.outerHTML;

        // `mutateIframeOnly` is kept for compatibility, but we always
        // return the full HTML so caller can decide what to do with it.
        return fullHtml;
    }



    // make mobile a bit wider
    const devicePx =
        device === "desktop" ? 1440 : device === "tablet" ? 1024 : 600;

    // inside PreviewEditor component

    const emptyMeta: SeoMeta = {
        title: "",
        description: "",
        ogImageUrl: "",
        faviconUrl: "",
    };
    // main SEO map stored for this render
    const [seoMetaByPage, setSeoMetaByPage] = useState<SeoMetaByPage>(() => {
        if (initialSeoMetaByPage && Object.keys(initialSeoMetaByPage).length > 0) {
            return { ...initialSeoMetaByPage };
        }

        const baseKey =
            (initialPageId && initialPageId !== "single" && initialPageId) ||
            SINGLE_PAGE_KEY;

        return {
            [baseKey]: initialSeoMeta ?? emptyMeta,
        };
    });

    const theme = useMemo(
        () => deriveThemeFromInitialHtml(initialHtml),
        [initialHtml],
    );

    const mergedThemeColors = useMemo(
        () => Array.from(new Set([...(theme.textColors || []), ...(theme.bgColors || [])])),
        [theme.textColors, theme.bgColors]
    );
    const fallbackThemeColors = useMemo(
        () => [
            "#ffffff",
            "#f8fafc",
            "#e2e8f0",
            "#111827",
            "#FF8D21",
            "#0ea5e9",
            "#22c55e",
            "#a855f7",
        ],
        []
    );
    const activeThemeColors = mergedThemeColors.length > 0 ? mergedThemeColors : fallbackThemeColors;
    const themeColorSectionLabel = mergedThemeColors.length > 0 ? "Theme Colors" : "Default Colors";

    const [uiScale, setUiScale] = useState<number>(() => {
        if (typeof sharedUiScale === "number") return sharedUiScale;
        if (typeof window === "undefined") return 0.55;
        const v = Number(localStorage.getItem("kloner:uiScale"));
        const responsive = getResponsiveUiScale(window.innerWidth);
        return Number.isFinite(v) && v >= 0.5 && v <= 1.25 ? Math.max(v, responsive) : responsive;
    });

    useEffect(() => {
        if (typeof sharedUiScale !== "number") return;
        setUiScale((prev) => (Math.abs(prev - sharedUiScale) > 0.0001 ? sharedUiScale : prev));
    }, [sharedUiScale]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        if (typeof sharedUiScale === "number") return;
        const saved = Number(localStorage.getItem("kloner:uiScale"));
        const responsive = getResponsiveUiScale(window.innerWidth);
        const next =
            Number.isFinite(saved) && saved >= 0.5 && saved <= 1.25
                ? Math.max(saved, responsive)
                : responsive;
        setUiScale((prev) => (Math.abs(prev - next) > 0.0001 ? next : prev));
    }, [sharedUiScale]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        localStorage.setItem("kloner:uiScale", String(uiScale));
        onSharedUiScaleChange?.(uiScale);
    }, [onSharedUiScaleChange, uiScale]);


    // derive pages from initialHtml once
    useEffect(() => {
        if (pages && pages.length) {
            setDerivedPages([]);
            return;
        }
        const derived = derivePagesFromHtml(initialHtml);
        setDerivedPages(derived);
    }, [initialHtml, pages]);




    // keyboard zoom shortcuts
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!(e.metaKey || e.ctrlKey)) return;
            if (e.key === "-" || e.key === "_") {
                e.preventDefault();
                setUiScale((s) => Math.max(0.5, +(s - 0.05).toFixed(2)));
            } else if (e.key === "=" || e.key === "+") {
                e.preventDefault();
                setUiScale((s) => Math.min(1.25, +(s + 0.05).toFixed(2)));
            } else if (e.key === "0") {
                e.preventDefault();
                setUiScale(1);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);


    const tryClearIframeSelection = useCallback(() => {
        const api = getPreviewIframeApi();
        const doc = getPreviewIframeDocument();
        try {
            if (api?.clear) api.clear();
            doc?.defaultView?.getSelection?.()?.removeAllRanges?.();
            (doc?.activeElement as HTMLElement | null)?.blur?.();
        } catch {
            // ignore
        }
    }, []);

    const handleDeviceChange = useCallback(
        (next: Device) => {
            if (device === next) return;

            bumpSessionCounter("deviceSwitch");
            setDevice(next);
            tryClearIframeSelection();
        },
        [device, tryClearIframeSelection],
    );


    // ESC clears iframe selection
    useEffect(() => {
        const esc = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                (document.activeElement as HTMLElement | null)?.blur?.();
                containerRef.current?.focus?.();
                tryClearIframeSelection();
            }
        };
        window.addEventListener("keydown", esc);
        return () => window.removeEventListener("keydown", esc);
    }, [tryClearIframeSelection]);

    // DRAFT STATE (in-memory only)

    const MAX_HISTORY_SNAPSHOTS = 40;

    // --- state ---
    const [history, setHistory] = useState<DraftSnapshot[]>([]);
    const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null);

    useEffect(() => {
        if (typeof window === "undefined") return;
        try {
            const keys = Object.keys(window.localStorage || {});
            for (const key of keys) {
                if (
                    key.startsWith("kloner:render:") ||
                    key.startsWith("kloner:draft:") ||
                    key.startsWith("kloner:draftHistory:")
                ) {
                    window.localStorage.removeItem(key);
                }
            }
        } catch {
            // ignore
        }
    }, []);

    useEffect(() => {
        if (typeof window === "undefined") return;
        if (!draftId) return;
        try {
            window.localStorage.removeItem(`kloner:render:${draftId}:currentHtml`);
            window.localStorage.removeItem(`kloner:render:${draftId}:history`);
            window.localStorage.removeItem(`kloner:draftHistory:${draftId}`);
            window.localStorage.removeItem(`kloner:draft:${draftId}`);
        } catch {
            // ignore
        }
    }, [draftId]);

    useEffect(() => {
        const baseHtml = preserveRuntimeScripts ? stripEditorArtifacts(initialHtml || "") : stripScripts(stripEditorArtifacts(initialHtml || ""));
        // Echo of our own live edit coming back through the parent: the
        // draft already holds this HTML. Resetting here would clear dirty
        // and history, so flush-before-exit would skip persisting and the
        // AI editor preview would stay stale. External changes (AI edits,
        // restores) do not match the last emitted HTML and still reset.
        const lastEmitted = lastEmittedLiveHtmlRef.current;
        // Compare through the SAME strip pipeline as baseHtml. The emitted
        // HTML still carries the local-preview observer script, site
        // scripts, data-kloner-* attributes and inline handlers, all of
        // which baseHtml strips; normalizing the raw emitted HTML kept
        // them (snapshotClean leaves <head> untouched), so the echo never
        // matched, dirty was cleared, flush-before-exit skipped the save,
        // and the edit was lost on switch/reload (Dec 13 live test).
        const emittedBaseHtml = lastEmitted
            ? preserveRuntimeScripts
                ? stripEditorArtifacts(lastEmitted)
                : stripScripts(stripEditorArtifacts(lastEmitted))
            : "";
        if (
            emittedBaseHtml &&
            normalizePreviewHtmlForDirtyCheck(baseHtml) ===
                normalizePreviewHtmlForDirtyCheck(emittedBaseHtml)
        ) {
            return;
        }
        // Never clobber an unsaved local edit with incoming HTML (stale
        // Firestore/hydration echo, external refresh). The local draft
        // wins until it is applied; resetting here silently discards it.
        if (dirtyRef.current) {
            return;
        }
        setHtmlDraft(baseHtml);
        setPreviewHtml(baseHtml);
        setDirty(false);
        previewDirtyBaselineRef.current = normalizePreviewHtmlForDirtyCheck(baseHtml);
        setHistory([]);
        setActiveHistoryId(null);
    }, [draftId, initialHtml, preserveRuntimeScripts]);

    function normalizePreviewHtmlForDirtyCheck(html: string) {
        if (!html) return "";

        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(html, "text/html");
            return snapshotCleanFromDocument(doc).trim();
        } catch {
            return stripScripts(stripEditorArtifacts(html)).trim();
        }
    }

    // ---------- snapshot helper for saving/exporting ----------
    const snapshotFromIframeOrDraft = useCallback(() => {
        if (mode === "code") return htmlDraft;

        const doc = getPreviewIframeDocument();
        if (!doc) return htmlDraft;

        try {
            const htmlEl = doc.documentElement;
            if (!htmlEl) return htmlDraft;
            const raw = "<!doctype html>\n" + htmlEl.outerHTML;
            return stripEditorArtifacts(raw);
        } catch {
            return htmlDraft;
        }
    }, [htmlDraft, mode]);

    function addSnapshot(opts: { html: string; source: DraftSnapshotSource; createdAt?: number }) {
        const trimmed = (opts.html || "").trim();
        if (!trimmed) return;

        const createdAt = typeof opts.createdAt === "number" ? opts.createdAt : Date.now();
        const id =
            typeof crypto !== "undefined" && "randomUUID" in crypto
                ? (crypto as any).randomUUID()
                : `${createdAt}-${Math.random().toString(36).slice(2, 8)}`;

        setHistory((prev): DraftSnapshot[] => {
            const last = prev[0];
            if (last && last.html === trimmed) return prev;

            const next: DraftSnapshot[] = [
                {
                    id,
                    createdAt,
                    source: opts.source,
                    html: trimmed,
                    summary: undefined,
                    prompt: undefined,
                } as any,
                ...prev,
            ];

            const capped =
                next.length > MAX_HISTORY_SNAPSHOTS
                    ? next.slice(0, MAX_HISTORY_SNAPSHOTS)
                    : next;

            setActiveHistoryId(id);

            return capped;
        });
    }

    // ✅ NEW: delete one history item (and keep activeId sane)
    const deleteHistoryItem = useCallback(
        (id: string) => {
            if (!id) return;

            setHistory((prev) => {
                const next = prev.filter((s) => s.id !== id);

                // if you deleted the active one, fall back to newest remaining
                setActiveHistoryId((cur) => {
                    if (cur !== id) return cur;
                    return next[0]?.id || null;
                });

                bumpSessionCounter?.("historyDelete");
                return next;
            });
        },
        [bumpSessionCounter]
    );

    // ✅ NEW: clear all history for this render (optional, but useful)
    const clearHistory = useCallback(() => {
        setHistory([]);
        setActiveHistoryId(null);
        bumpSessionCounter?.("historyClear");
    }, [bumpSessionCounter]);

    // KEEP: snapshotDraft (wrapper that captures html then calls addSnapshot)
    const snapshotDraft = useCallback(
        (source: DraftSnapshotSource) => {
            const html = snapshotFromIframeOrDraft();
            if (!html) return;
            addSnapshot({ html, source });
        },
        [snapshotFromIframeOrDraft]
    );

    // autosave snapshots (fallback revert points)
    useEffect(() => {
        if (!draftId) return;
        if (typeof window === "undefined") return;

        const intervalMs = 60_000;
        const id = window.setInterval(() => {
            snapshotDraft("auto");
            bumpSessionCounter("autosave");
        }, intervalMs);

        return () => window.clearInterval(id);
    }, [draftId, snapshotDraft]);

    // KEEP: restore behavior (this is the whole point of the fallback)
    const handleRestoreSnapshot = useCallback(
        (snap: DraftSnapshot) => {
            if (!snap?.html) return;

            setHtmlDraft(snap.html);
            setPreviewHtml(snap.html);
            emitLive(snap.html);

            setDirty(false);
            setActiveHistoryId(snap.id);

            bumpSessionCounter("historyRestore");
        },
        [emitLive]
    );

    // KEEP: applyDraftToPreview (and snapshot "apply" as a revert point)
    function applyDraftToPreview() {
        if (applyingPreview) return;

        setApplyingPreview(true);

        const nextHtml = htmlDraft;

        setPreviewHtml(nextHtml);
        emitLive(nextHtml);
        setDirty(false);

        snapshotDraft("apply");

        window.setTimeout(() => {
            setApplyingPreview(false);
        }, 450);
    }

    // merge local history only (AI suggestions are shown in the AI panel, not the main history list)
    const mergedHistory: DraftSnapshot[] = useMemo(() => {
        const merged: DraftSnapshot[] = [...history];
        merged.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        return merged;
    }, [history]);

    function HistoryPanel(props: {
        snapshots: DraftSnapshot[];
        onRestore: (snap: DraftSnapshot) => void;
        activeId: string | null;
        onDelete: (id: string) => void;
        onClearAll?: () => void;
    }) {
        const { snapshots, onRestore, activeId, onDelete, onClearAll } = props;

        if (!snapshots.length) {
            return (
                <div className="text-sm text-gray-500 bg-white">
                    No history yet. Autosaves and applied versions will appear here.
                </div>
            );
        }

        const ordered = [...snapshots].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

        return (
            <div className="flex flex-col gap-2 text-md bg-white">
                <div className="flex items-center justify-between px-2">
                    <span className="text-[13px] font-semibold tracking-widest text-gray-500 uppercase">
                        Click to Revert
                    </span>

                    {onClearAll ? (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onClearAll();
                            }}
                            className="text-[13px] font-semibold text-gray-500 hover:text-gray-800"
                            title="Clear history"
                        >
                            Clear
                        </button>
                    ) : null}
                </div>

                {/* Static-height scroll container */}
                <div className="rounded-md border border-gray-200 max-h-[620px] overflow-y-auto overscroll-contain">
                    {ordered.map((snap) => {
                        const isActive = !!activeId && snap.id === activeId;

                        return (
                            <div
                                key={snap.id}
                                className={["border-b px-3 border-gray-100", isActive ? "bg-[#C6F44D]/20" : ""].join(" ")}
                            >
                                <button
                                    type="button"
                                    onClick={() => onRestore(snap)}
                                    className={[
                                        "w-full text-left px-5 py-2 focus:outline-none",
                                        isActive ? "" : "hover:bg-gray-50 focus:bg-gray-100",
                                    ].join(" ")}
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="font-semibold text-[13px] uppercase tracking-wide text-gray-600">
                                            {snap.source === "auto"
                                                ? "Autosave"
                                                : snap.source === "apply"
                                                    ? "Applied"
                                                    : snap.source === "ai-edit"
                                                        ? "AI change"
                                                        : "Manual save"}
                                        </span>

                                        <span className="text-[13px] text-gray-500">
                                            {formatSnapshotTime(snap.createdAt)}
                                        </span>
                                    </div>

                                    <p className="mt-0.5 line-clamp-2 text-[13px] text-gray-500">
                                        {formatSnapshotLabel(snap)}
                                    </p>
                                </button>

                                <div className="flex justify-end px-2 pb-2">
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            onDelete(snap.id);
                                        }}
                                        className="text-[13px] font-semibold text-gray-500 hover:text-red-600"
                                        title="Delete snapshot"
                                    >
                                        Delete
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    }


    const [aiEditing, setAiEditing] = useState(false);

    async function doSave(options?: { applyToPreview?: boolean; persistToSource?: boolean; skipMachineApply?: boolean }): Promise<boolean> {
        if (savingDraft || applyingPreview || exporting) return false;

        if (!draftId) {
            console.error("doSave called without draftId");
            return false;
        }

        try {
            const doc = getPreviewIframeDocument() ?? document;

            // 1) Upload any local-only images and rewrite DOM src/src-path
            const imagesReady = await flushPendingImagesBeforeSave({
                doc,
                draftId,
            });
            if (!imagesReady) {
                return false;
            }

            setSavingDraft(true);
            setApplyingPreview(true);

            // 2) Capture HTML from iframe, without Kloner UI
            const rawHtml = doc
                ? snapshotCleanFromDocument(doc)
                : snapshotFromIframeOrDraft();

            // 3) Apply archive filter: strip all archived pages from the HTML string
            const currentArchivedIds = Array.isArray(archivedPageIds)
                ? archivedPageIds
                : [];

            let nextHtml = rawHtml;
            if (currentArchivedIds.length > 0) {
                for (const pageId of currentArchivedIds) {
                    nextHtml = removePageFromHtmlById(nextHtml, pageId);
                }
            }

            // 4) Update local draft state
            setHtmlDraft(nextHtml);

            // manual snapshot when user hits save
            snapshotDraft("manual");

            if (!saveDraft) {
                setPreviewHtml(nextHtml);
                emitLive(nextHtml);

                const shouldPersistToSource = options?.persistToSource !== false;
                if (shouldPersistToSource) {
                    await onExport(nextHtml, nameHint || undefined, options?.skipMachineApply);
                }

                if (onPageHtmlChange && activePageId) {
                    onPageHtmlChange(activePageId, nextHtml);
                }

                setDirty(false);
                return true;
            }


            // ----- build safe meta (no undefined, correct types) -----
            type SaveDraftMeta = {
                nameHint?: string;
                device: Device;
                mode: ViewMode;
                pageId?: string;
                archivedPageIds?: string[];
            };

            const trimmedNameHint =
                typeof nameHint === "string" ? nameHint.trim() : "";

            const meta: SaveDraftMeta = {
                device: device as Device,
                mode: mode as ViewMode,
            };

            if (trimmedNameHint) {
                meta.nameHint = trimmedNameHint;
            }
            if (activePageId) {
                meta.pageId = activePageId;
            }
            if (currentArchivedIds.length > 0) {
                meta.archivedPageIds = currentArchivedIds;
            }
            // ---------------------------------------------------------

            // 5) Persist to Firestore (or whatever saveDraft does)
            const nextVersion = version + 1;


            await saveDraft({
                draftId,
                html: nextHtml,
                meta,
                version: nextVersion,
            });

            setVersion(nextVersion);
            setPreviewHtml(nextHtml);
            emitLive(nextHtml);

            const shouldPersistToSource = options?.persistToSource !== false;
            if (shouldPersistToSource) {
                await onExport(nextHtml, nameHint || undefined, options?.skipMachineApply);
            }

            if (onPageHtmlChange && activePageId) {
                onPageHtmlChange(activePageId, nextHtml);
            }

            setDirty(false);
            return true;
        } finally {
            setSavingDraft(false);
            setApplyingPreview(false);
        }
    }

    useEffect(() => {
        const flushBeforeExit = async (): Promise<boolean> => {
            if (!dirty) return false;
            // A dirty edit that cannot save must fail loudly: returning
            // true/false here previously let the mode switch proceed and
            // silently discard the edit.
            const saved = await doSave({ persistToSource: true });
            if (!saved) {
                throw new Error("Visual edits could not be saved before switching editors.");
            }
            return true;
        };

        registerBeforeExitFlush?.(flushBeforeExit);

        return () => {
            registerBeforeExitFlush?.(null);
        };
    }, [applyingPreview, dirty, doSave, exporting, registerBeforeExitFlush, savingDraft]);

    const prevBuilderViewModeRef = useRef<"ai" | "code" | "images" | "custom">(viewMode);
    useEffect(() => {
        const prev = prevBuilderViewModeRef.current;
        prevBuilderViewModeRef.current = viewMode;
        // Don't auto-save on mode change. Users should only save via Apply Changes button.
    }, [viewMode]);

    // ----------------------
    // NEW PAGE STATE + LOGIC (patched end-to-end)
    // - slug input (NO leading "/"), UI shows "/" prefix
    // - allow nested paths via "/" inside slug (ex: "blog/post")
    // - live validation error shown automatically under input (no infinite loop)
    // - Create button closes modal, sets aiEditing=true during AI work, then false when finished
    // - created pages injected where other route pages live (not after footer)
    // - prevents AI from adding page-level <header>/<footer>
    // - prevents route filtering from hiding global header/footer by hoisting them outside page-root blocks
    // ----------------------

    const [showNewPageModal, setShowNewPageModal] = useState(false);
    const [newPagePrompt, setNewPagePrompt] = useState("");
    const [newPageUrl, setNewPageUrl] = useState(""); // slug/path only (no leading "/"), allows "/" inside
    const [newPageUrlErr, setNewPageUrlErr] = useState<string | null>(null);
    const [creatingPage, setCreatingPage] = useState(false);
    const [createPageErr, setCreatePageErr] = useState<string | null>(null);
    const [createdPages, setCreatedPages] = useState<EditorPage[]>([]);
    const [aiHistoryRefreshNonce, setAiHistoryRefreshNonce] = useState(0);

    const handlePageSwitch = async (nextId: string) => {
        if (!nextId || nextId === activePageId) return;

        bumpSessionCounter("pageSwitch");

        const doc = getPreviewIframeDocument();
        const hasPendingImages = !!doc?.querySelector("img[data-local-image-id]");

        if (hasPendingImages) {
            setPageSwitchConfirm({ targetId: nextId });
            return;
        }

        setActivePageId(nextId);
    };

    // Merge base pages (pages/derivedPages) + createdPages into one list used by UI
    const allPages = useMemo<EditorPage[] | null>(() => {
        const base =
            pages && pages.length
                ? (pages as EditorPage[])
                : derivedPages.length
                    ? (derivedPages as EditorPage[])
                    : null;

        if ((!base || !base.length) && createdPages.length === 0) return null;

        const seen = new Set<string>();
        const out: EditorPage[] = [];

        const push = (p: EditorPage) => {
            const id = String(p?.id || "").trim();
            if (!id || seen.has(id)) return;
            seen.add(id);
            out.push({ id, html: p?.html ?? null } as any);
        };

        (base || []).forEach(push);
        createdPages.forEach(push);

        return out;
    }, [pages, derivedPages, createdPages]);

    const currentPageKey = useMemo(() => {
        if (!allPages || !activePageId || activePageId === "single") {
            return SINGLE_PAGE_KEY;
        }
        return activePageId;
    }, [allPages, activePageId]);

    const currentSeoMeta: SeoMeta = useMemo(() => {
        const base = seoMetaByPage[currentPageKey] ?? emptyMeta;

        if (typeof base.faviconUrl === "string" && base.faviconUrl.trim() !== "") {
            return base;
        }

        const anyFavicon = Object.values(seoMetaByPage).find((m): m is SeoMeta => {
            if (!m || typeof m !== "object") return false;
            const v = (m as SeoMeta).faviconUrl;
            return typeof v === "string" && v.trim() !== "";
        });

        if (!anyFavicon || !anyFavicon.faviconUrl) return base;

        return { ...base, faviconUrl: anyFavicon.faviconUrl };
    }, [seoMetaByPage, currentPageKey]);

    // pick a single renderId to use for Firestore writes / reads
    const resolvedRenderId = draftId ?? null;

    // this now does BOTH: updates local state AND writes to Firestore
    const handleSaveMetaForCurrentPage = useCallback(
        async (meta: SeoMeta) => {
            const rawPageKey =
                currentPageKey && currentPageKey !== "single" ? currentPageKey : SINGLE_PAGE_KEY;

            const pageKey = rawPageKey === "__single__" ? "single" : rawPageKey || "single";

            const faviconUrl = meta.faviconUrl?.trim() || "";

            let next: SeoMetaByPage = {
                ...(seoMetaByPage || {}),
                [pageKey]: meta,
            };

            if (faviconUrl) {
                next = Object.fromEntries(
                    Object.entries(next).map(([key, val]) => [
                        key,
                        key === pageKey ? val : { ...val, faviconUrl },
                    ]),
                ) as SeoMetaByPage;
            }

            if ("__single__" in next) {
                const anyNext: any = next;
                const singleMeta = anyNext.__single__;
                delete anyNext.__single__;
                if (!anyNext.single && singleMeta) anyNext.single = singleMeta;
                next = anyNext;
            }

            setSeoMetaByPage(next);
            setActiveSeoMetaByPage(next);

            if (user?.uid && resolvedRenderId) {
                try {
                    const dref = doc(db, "kloner_users", user.uid, "kloner_renders", resolvedRenderId);

                    await updateDoc(dref, {
                        seoMetaByPage: next,
                        updatedAt: serverTimestamp(),
                        jsonLd: meta.jsonLd ?? null,
                    });
                } catch (err) {
                    console.error("[handleSaveMetaForCurrentPage] Failed to persist SEO meta to Firestore", {
                        err,
                        resolvedRenderId,
                    });
                }
            }

            if (onSaveMeta) {
                void onSaveMeta(pageKey === "single" ? null : pageKey, meta, next);
            }
        },
        [currentPageKey, seoMetaByPage, user, resolvedRenderId, onSaveMeta],
    );

    // inject created pages + route-specific CSS into the monolithic HTML for iframe preview
    const renderHtml = useMemo(() => {
        let base = preserveRuntimeScripts
            ? stripEditorArtifacts(previewHtml || "")
            : stripScripts(stripEditorArtifacts(previewHtml || ""));
        if (!base) return base;

        base = rewriteFirebaseStorageUrlsInHtml(base);

        // Inject <base href> so relative CSS/JS/image paths resolve when the
        // iframe uses srcdoc (which has no origin by itself).
        if (baseHref) {
            let resolvedBaseHref = baseHref;
            let resolvedOrigin = "";
            try {
                const parsed = new URL(baseHref);
                // Use origin-root so relative assets don't resolve under /dashboard/*
                resolvedBaseHref = `${parsed.origin}/`;
                resolvedOrigin = parsed.origin;
            } catch {
                resolvedBaseHref = baseHref.replace(/\/?$/, "/");
            }
            const tag = `<base href="${resolvedBaseHref}">`;
            if (/<base\b/i.test(base)) {
                base = base.replace(/<base\b[^>]*>/i, tag);
            } else if (base.includes("</head>")) {
                base = base.replace("</head>", `${tag}</head>`);
            } else if (base.includes("<head>")) {
                base = base.replace("<head>", `<head>${tag}`);
            } else {
                base = `${tag}${base}`;
            }

            if (resolvedOrigin) {
                const escapedOrigin = resolvedOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                base = base
                    .replace(/(\b(?:href|src)=['"])https?:\/\/localhost(?::\d+)?\//gi, "$1/")
                    .replace(/(\b(?:href|src)=['"])https?:\/\/127\.0\.0\.1(?::\d+)?\//gi, "$1/")
                    .replace(new RegExp(`(\\b(?:href|src)=['"])${escapedOrigin}/dashboard/`, "gi"), "$1/");
            }
        }

        // Some generated/exported Next HTML uses relative "_next/..." or "./_next/..."
        // paths; inside /dashboard these resolve to /dashboard/_next and 404. Force root.
        base = base
            .replace(/(\b(?:href|src)=['"])(?:\.\/)?_next\//gi, "$1/_next/")
            .replace(/(\bdata-href=['"])(?:\.\/)?_next\//gi, "$1/_next/")
            .replace(/(\b(?:srcset|imagesrcset)=['"][^'"]*?)(?:,\s*)?(?:\.\/)?_next\//gi, "$1/_next/")
            .replace(/(url\((?:['"])?)(?:\.\/)?_next\//gi, "$1/_next/")
            .replace(/(\b(?:href|src)=['"])\/dashboard\//gi, "$1/")
            .replace(/(url\((?:['"])?)\/dashboard\//gi, "$1/");

        // Fallback for editor previews: inline local CSS files from sourceFiles when href paths are brittle.
        base = base.replace(/<link\b[^>]*>/gi, (tag) => {
            const isStylesheet = /\brel\s*=\s*(["'])[^"']*stylesheet[^"']*\1/i.test(tag) || /\brel\s*=\s*stylesheet\b/i.test(tag);
            if (!isStylesheet) return tag;

            const quotedHref = tag.match(/\bhref\s*=\s*(["'])(.*?)\1/i);
            const bareHref = tag.match(/\bhref\s*=\s*([^\s>]+)/i);
            const href = quotedHref ? quotedHref[2] : (bareHref ? bareHref[1] : "");
            if (!href) return tag;

            const css = resolveStylesheetFromSourceFiles(href, currentHtmlPath, sourceFiles);
            if (css == null) return tag;

            const safeHref = href.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
            return `<style data-kloner-inline-href="${safeHref}">\n${css}\n</style>`;
        });

        // Inline local script assets that are present in the project file tree.
        // This keeps captured sites working when their runtime depends on local
        // bundle files such as `_next/static/chunks/*.js`, without exposing
        // external scripts or changing the live preview runner.
        base = inlineLocalScriptSourcesInHtml(base, currentHtmlPath, sourceFiles, baseHref);

        // IMPORTANT: keep global header/footer always visible across routes
        base = hoistGlobalHeaderFooter(base);

        // (A) inject created pages into the document so they actually render (always updates)
        if (createdPages.length) {
            const markerStart = `<!-- kloner:created-pages:start -->`;
            const markerEnd = `<!-- kloner:created-pages:end -->`;
            const markerRe = new RegExp(`${markerStart}[\\s\\S]*?${markerEnd}\\s*`, "m");

            // strip previous injected block first
            base = base.replace(markerRe, "");

            // ensure we never inject AI header/footer into pages
            const blocks = createdPages
                .map((p) => stripHeaderFooterFromPageBlock((p?.html || "").trim()))
                .filter(Boolean);

            if (blocks.length) {
                const payload = `${markerStart}\n${blocks.join("\n\n")}\n${markerEnd}`;

                // insert payload after the last existing page-root block (where the other pages live)
                const pageBlockRe =
                    /<main\b[^>]*\bclass=["'][^"']*\bpage-root\b[^"']*["'][^>]*\bdata-route=["'][^"']+["'][^>]*>[\s\S]*?<\/main>/gi;

                let last: RegExpExecArray | null = null;
                let m: RegExpExecArray | null;
                while ((m = pageBlockRe.exec(base))) last = m;

                if (last) {
                    const at = (last.index ?? 0) + last[0].length;
                    base = base.slice(0, at) + `\n${payload}\n` + base.slice(at);
                } else {
                    // fallback: before footer if exists, otherwise before </body>
                    const footerIdx = base.search(/<footer\b/i);
                    if (footerIdx >= 0) {
                        base = base.slice(0, footerIdx) + `\n${payload}\n` + base.slice(footerIdx);
                    } else if (base.includes("</body>")) {
                        base = base.replace("</body>", `${payload}\n</body>`);
                    } else {
                        base = `${base}\n${payload}`;
                    }
                }
            }
        }

        // (B) page filtering behavior (unchanged)
        if (!allPages || !activePageId || activePageId === "single") return base;

        const styleTag =
            `<style id="kloner-active-route">` +
            `main.page-root[data-route]{display:none!important;}` +
            `main.page-root[data-route="${activePageId}"]{display:block!important;}` +
            `</style>`;

        if (base.includes("</head>")) return base.replace("</head>", `${styleTag}</head>`);
        if (base.includes("<head>")) return base.replace("<head>", `<head>${styleTag}`);
        return styleTag + base;
    }, [previewHtml, activePageId, allPages, createdPages, baseHref, currentHtmlPath, sourceFiles, preserveRuntimeScripts]);

    useEffect(() => {
        if (!allPages || allPages.length === 0) {
            if (!activePageId) setActivePageId("single");
            return;
        }

        const stillExists = activePageId && allPages.some((p) => p.id === activePageId);
        if (stillExists) return;

        if (initialPageId && allPages.some((p) => p.id === initialPageId)) {
            setActivePageId(initialPageId);
            return;
        }

        // Prefer the site root route: allPages[0] can be a duplicate
        // or archived page-root (heading only), which hides the real
        // home content (paragraph) behind the route filter.
        const preferred =
            allPages.find((p) => p.id === "/") ||
            allPages.find((p) => p.id === "/index" || p.id === "/index.html") ||
            allPages[0];
        setActivePageId(preferred.id);
    }, [allPages, activePageId, initialPageId]);

    const activePage = useMemo(
        () => (allPages ? allPages.find((p) => p.id === activePageId) ?? null : null),
        [allPages, activePageId],
    );

    // Set of all IDs across base + created overlay
    const pageIds = useMemo(() => {
        const s = new Set<string>();
        (pages || []).forEach((p: any) => s.add(String(p.id)));
        (derivedPages || []).forEach((p: any) => s.add(String(p.id)));
        createdPages.forEach((p) => s.add(String(p.id)));
        return s;
    }, [pages, derivedPages, createdPages]);

    // Live validation (no loop): only set if value changed
    useEffect(() => {
        const raw = String(newPageUrl || "").trim();
        if (!raw) {
            // don't show an error when the field is empty
            setNewPageUrlErr(null);
            return;
        }

        const v = validatePageSlug(raw);
        const msg = v.ok ? null : v.msg || "Invalid URL.";
        setNewPageUrlErr((prev) => (prev === msg ? prev : msg));
    }, [newPageUrl]);

    const openNewPageModal = useCallback(() => {
        setCreatePageErr(null);
        setNewPagePrompt("");
        setNewPageUrl("");
        setShowNewPageModal(true);
    }, []);

    const closeNewPageModal = useCallback(() => {
        if (creatingPage || aiEditing) return;
        setShowNewPageModal(false);
        setNewPageUrlErr(null)
    }, [creatingPage, aiEditing]);

    const createNewPageWithAi = useCallback(async () => {
        if (creatingPage || aiEditing) return;

        setCreatePageErr(null);

        const promptRaw = (newPagePrompt || "").trim();
        const slugRaw = (newPageUrl || "").trim();


        const v = validatePageSlug(slugRaw);
        if (!v.ok) {
            setCreatePageErr(v.msg || "Invalid URL.");
            return;
        }

        if (!draftId) {
            setCreatePageErr("Missing renderId.");
            return;
        }

        const slug = sanitizePageSlug(slugRaw); // supports nested paths
        const baseId = `/${slug}`;
        const pageId = uniquePageId(baseId, pageIds);

        // required behavior: close modal immediately + aiEditing true
        setShowNewPageModal(false);
        setAiEditing(true);

        setCreatingPage(true);
        try {
            const starterHtml = baseNewPageBlockHtml(pageId);

            // 1) Add new page immediately (starter placeholder)
            setCreatedPages((prev) => [...prev, { id: pageId, html: starterHtml } as any]);

            const csrf = await ensureSessionAndCsrf();

            // 2) Server builds the full expanded prompt (routing + constraints) and generates only the new page block
            const res = await fetch("/api/ai-edit", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(csrf ? { "x-csrf": csrf } : {}),
                },
                credentials: "include",
                body: JSON.stringify({
                    renderId: draftId,
                    html: starterHtml,
                    mode: "code",
                    action: "create_page",
                    pageId,
                    slug,
                    userPrompt: promptRaw, // raw user prompt ONLY (server must store this, not the expanded prompt)
                }),
            });

            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data?.error || `AI failed (${res.status})`);
            }

            const data = await res.json().catch(() => ({}));

            setAiHistoryRefreshNonce((n) => n + 1);

            const suggestion = data?.suggestions && data.suggestions.length ? data.suggestions[0] : null;

            const afterHtml: string | undefined = suggestion?.afterHtml;
            if (!afterHtml || typeof afterHtml !== "string") throw new Error("AI returned no HTML.");

            // 3) Clean model output + hard-enforce same route block
            const cleaned = normalizeAiPageBlock(afterHtml, pageId);

            // 3.1) Enforce minimum structure if model returned hero-only
            // (server already tries to prevent this, but keep client enforcement as a final guard)
            const enforced = enforceMinimumSections(cleaned, pageId);

            // 4) Update only this created page’s HTML (local state)
            setCreatedPages((prev) => {
                const next = prev.slice();
                const idx = next.findIndex((p) => String(p.id) === String(pageId));
                if (idx >= 0) next[idx] = { ...next[idx], html: enforced };
                return next;
            });

            // 4.1) Persist new page into the canonical render doc so refresh works
            // This is the missing piece: without this, your refresh reloads the starter placeholder.
            try {
                // Adjust these imports/paths to match your app
                const [{ auth }, { db }] = await Promise.all([
                    import("@/lib/firebase"), // should export `auth`
                    import("@/lib/firebase"), // should export `db`
                ]);

                const { doc, getDoc, setDoc, updateDoc } = await import("firebase/firestore");

                const uid = auth.currentUser?.uid;
                if (uid) {
                    const renderRef = doc(db as any, "kloner_users", uid, "kloner_renders", draftId);

                    const snap = await getDoc(renderRef);
                    const existing = snap.exists() ? (snap.data() as any) : {};

                    // Canonical storage: pages array
                    const pages: Array<{ id: string; html: string }> = Array.isArray(existing.pages)
                        ? existing.pages
                        : [];

                    const idx = pages.findIndex((p) => String(p?.id) === String(pageId));
                    const nextPages = pages.slice();

                    if (idx >= 0) nextPages[idx] = { ...nextPages[idx], html: enforced };
                    else nextPages.push({ id: pageId, html: enforced });

                    const payload = {
                        pages: nextPages,
                        updatedAt: new Date(),
                    };

                    if (snap.exists()) {
                        await updateDoc(renderRef, payload as any);
                    } else {
                        await setDoc(
                            renderRef,
                            {
                                uid,
                                renderId: draftId,
                                ...payload,
                                createdAt: new Date(),
                            } as any,
                            { merge: true }
                        );
                    }
                }
            } catch (e) {
                // If this fails, UI still updates but refresh will revert to starter placeholder.
                console.error("[createNewPageWithAi] persist failed", e);
            }

            // 5) Navigate to it
            await handlePageSwitch(pageId);

            // 6) Optional save (keep if your app needs it for other state)
            try {
                await doSave?.();
            } catch { }

            // clear inputs for next time
            setNewPagePrompt("");
            setNewPageUrl("");
        } catch (e: any) {
            setCreatePageErr(e?.message || "Failed to create page.");
            // reopen modal so user can see the error + fix inputs
            setShowNewPageModal(true);
        } finally {
            setCreatingPage(false);
            setAiEditing(false);
        }

        function countSectionsInMain(html: string): number {
            const mainMatch = html.match(/<main\b[\s\S]*?<\/main>/i);
            const inside = mainMatch ? mainMatch[0] : html;
            const sections = inside.match(/<section\b/gi);
            return sections ? sections.length : 0;
        }

        function enforceMinimumSections(html: string, pageId: string): string {
            const n = countSectionsInMain(html);
            if (n >= 4) return html;

            const scoped = `main.page-root[data-route="${pageId}"]`;

            const padding = `
<style>
${scoped} .kl-np-wrap{max-width:1100px;margin:0 auto;padding:56px 24px;}
${scoped} .kl-np-hero{padding:48px 0 24px 0;}
${scoped} .kl-np-grid{display:grid;grid-template-columns:repeat(12,1fr);gap:16px;}
${scoped} .kl-np-card{grid-column:span 6;border:1px solid rgba(0,0,0,.08);border-radius:16px;padding:16px;background:rgba(255,255,255,.7);}
${scoped} .kl-np-card h3{margin:0 0 8px 0;font-size:16px;line-height:1.2;}
${scoped} .kl-np-card p{margin:0;color:rgba(0,0,0,.65);font-size:13px;line-height:1.45;}
${scoped} .kl-np-cta{margin-top:22px;border:1px solid rgba(0,0,0,.10);border-radius:18px;padding:18px;background:rgba(255,255,255,.85);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;}
${scoped} .kl-np-btn{display:inline-flex;align-items:center;justify-content:center;border-radius:9999px;padding:10px 14px;font-size:13px;font-weight:700;border:1px solid rgba(0,0,0,.12);background:transparent;}
</style>

<div class="kl-np-wrap">
  <section class="kl-np-hero">
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;">
      <div style="min-width:240px;">
        <h2 style="margin:0;font-size:34px;line-height:1.05;">New page</h2>
        <p style="margin:10px 0 0 0;color:rgba(0,0,0,.65);max-width:720px;font-size:14px;line-height:1.5;">
          A complete page layout with multiple sections, built to match the existing site theme.
        </p>
      </div>
      <div style="display:flex;gap:10px;align-items:center;">
        <a href="#" class="kl-np-btn" style="text-decoration:none;">Get started</a>
        <a href="#" class="kl-np-btn" style="text-decoration:none;">Learn more</a>
      </div>
    </div>
  </section>

  <section>
    <div class="kl-np-grid">
      <div class="kl-np-card">
        <h3>What you get</h3>
        <p>Clear structure, scannable content, and sections that fit the page type.</p>
      </div>
      <div class="kl-np-card">
        <h3>How it works</h3>
        <p>Organized blocks that can be edited, reordered, or expanded as needed.</p>
      </div>
      <div class="kl-np-card">
        <h3>Details</h3>
        <p>Space for your specifics: features, story, services, or FAQs.</p>
      </div>
      <div class="kl-np-card">
        <h3>Next step</h3>
        <p>A simple call-to-action that drives the user forward.</p>
      </div>
    </div>
  </section>

  <section>
    <div class="kl-np-cta">
      <div style="min-width:220px;">
        <div style="font-weight:800;font-size:14px;">Ready to ship this page?</div>
        <div style="color:rgba(0,0,0,.65);font-size:12px;margin-top:4px;">
          Edit the sections and replace placeholder copy with your specifics.
        </div>
      </div>
      <div style="display:flex;gap:10px;align-items:center;">
        <a href="#" class="kl-np-btn" style="text-decoration:none;">Primary action</a>
        <a href="#" class="kl-np-btn" style="text-decoration:none;">Secondary</a>
      </div>
    </div>
  </section>
</div>
        `.trim();

            const re = new RegExp(
                `(<main\\b[^>]*\\bdata-route=["']${escapeRegExp(pageId)}["'][^>]*>)`,
                "i"
            );
            if (re.test(html)) return html.replace(re, `$1\n${padding}\n`);
            return html + "\n" + padding;
        }

        function escapeRegExp(s: string): string {
            return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        }
    }, [
        creatingPage,
        aiEditing,
        newPagePrompt,
        newPageUrl,
        draftId,
        pageIds,
        handlePageSwitch,
        doSave,
    ]);

    const confirmPageSwitch = async () => {
        if (!pageSwitchConfirm) return;
        const nextId = pageSwitchConfirm.targetId;

        try {
            const doc = getPreviewIframeDocument();
            const hasPendingImages = !!doc?.querySelector("img[data-local-image-id]");

            if (hasPendingImages) {
                await doSave({ applyToPreview: true });
            }
        } catch (err) {
            console.error("[confirmPageSwitch] save failed before page switch", err);
        } finally {
            setActivePageId(nextId);
            bumpSessionCounter("pageSwitch");
            setPageSwitchConfirm(null);
        }
    };

    const cancelPageSwitch = () => {
        setPageSwitchConfirm(null);
    };

    // ----------------------
    // helpers (bottom)
    // ----------------------

    function uniquePageId(baseId: string, pageIds: Set<string>): string {
        let id = baseId;
        let i = 2;
        while (pageIds.has(id)) id = `${baseId}-${i++}`;
        return id;
    }

    function baseNewPageBlockHtml(pageId: string): string {
        const safeRoute = String(pageId || "/new-page");
        // No page-level header/footer here. Keep as pure content.
        return `
            <main 
                class="page-root" 
                data-route="${safeRoute}" 
                data-kloner-root="1" 
                style="min-height:100vh;">
            </main>
        `.trim();
    }

    function sanitizePageSlug(input: string): string {
        // allows nested segments with "/"
        let s = String(input || "").trim().toLowerCase();

        // no leading/trailing slashes (input is slug-only)
        s = s.replace(/^\/+/, "").replace(/\/+$/g, "");

        // normalize separators
        s = s.replace(/[\s_]+/g, "-");

        // split by "/", sanitize each segment, then re-join
        const parts = s.split("/").filter(Boolean).map((seg) => {
            let x = seg;
            x = x.replace(/[^a-z0-9-]+/g, "-");
            x = x.replace(/-+/g, "-").replace(/^-+|-+$/g, "");
            return x;
        });

        // drop empty segments
        return parts.filter(Boolean).join("/");
    }

    function validatePageSlug(input: string): { ok: boolean; msg?: string } {
        const raw = String(input || "").trim();

        if (!raw) return { ok: false, msg: "" };
        if (/^\//.test(raw)) return { ok: false, msg: `Do not include "/". Type only the slug.` };
        if (raw.length > 80) return { ok: false, msg: "Too long. Keep it under 80 characters." };

        // allow only letters/numbers/_/- and "/" — no spaces
        if (/[^a-zA-Z0-9\-_/]/.test(raw))
            return { ok: false, msg: "Only letters, numbers, '-', '_', and '/' are allowed." };

        // block spaces explicitly (covers pasted edge cases)
        if (/\s/.test(raw))
            return { ok: false, msg: "Spaces are not allowed." };

        // avoid consecutive slashes
        if (/\/{2,}/.test(raw))
            return { ok: false, msg: "Avoid consecutive '/'." };

        const sanitized = sanitizePageSlug(raw);
        if (!sanitized) return { ok: false, msg: "Invalid slug. Use letters/numbers with optional '-' and '/'." };
        if (sanitized.length < 2) return { ok: false, msg: "" };

        // prevent empty segments after sanitize
        if (sanitized.split("/").some((seg) => !seg)) return { ok: false, msg: "Invalid path segments." };
        if (sanitized.split("/").some((seg) => seg.startsWith("-") || seg.endsWith("-"))) {
            return { ok: false, msg: "Segments cannot start or end with '-'." };
        }

        return { ok: true };
    }

    function stripHeaderFooterFromPageBlock(html: string): string {
        let out = html || "";
        out = out.replace(/<header\b[\s\S]*?<\/header>\s*/gi, "");
        out = out.replace(/<footer\b[\s\S]*?<\/footer>\s*/gi, "");
        return out.trim();
    }

    function normalizeAiPageBlock(afterHtml: string, pageId: string): string {
        let out = (afterHtml || "").trim();

        // strip header/footer even if AI disobeys
        out = stripHeaderFooterFromPageBlock(out);

        // enforce correct wrapper if AI returned partial inner content
        const hasMain = /<main\b[^>]*\bpage-root\b[^>]*>/i.test(out) && /<\/main>/i.test(out);
        if (!hasMain) {
            // wrap the returned content
            const inner = out;
            out = `
<main class="page-root" data-route="${pageId}" data-kloner-root="1" style="min-height:100vh;">
  ${inner}
</main>
`.trim();
        }

        // enforce correct route attribute regardless
        out = out.replace(/data-route=["'][^"']*["']/i, `data-route="${pageId}"`);
        if (!/class=["'][^"']*\bpage-root\b[^"']*["']/i.test(out)) {
            // ensure page-root class exists on main
            out = out.replace(/<main\b([^>]*)>/i, (m, g1) => {
                if (/class=["']/.test(g1)) {
                    return `<main${g1.replace(/class=["']([^"']*)["']/, (mm: any, cls: any) => ` class="${cls} page-root"`)}>`;
                }
                return `<main class="page-root"${g1}>`;
            });
        }

        return out.trim();
    }

    function hoistGlobalHeaderFooter(docHtml: string): string {
        let base = docHtml || "";

        const HOIST_HEAD = `<!-- kloner:global-header:start -->`;
        const HOIST_HEAD_END = `<!-- kloner:global-header:end -->`;
        const HOIST_FOOT = `<!-- kloner:global-footer:start -->`;
        const HOIST_FOOT_END = `<!-- kloner:global-footer:end -->`;

        if (base.includes(HOIST_HEAD) || base.includes(HOIST_FOOT)) return base;

        const headerMatch = base.match(/<header\b[\s\S]*?<\/header>/i);
        const footerMatch = base.match(/<footer\b[\s\S]*?<\/footer>/i);

        if (!headerMatch && !footerMatch) return base;

        if (headerMatch) base = base.replace(headerMatch[0], "");
        if (footerMatch) base = base.replace(footerMatch[0], "");

        if (headerMatch) {
            const headerPayload = `${HOIST_HEAD}\n${headerMatch[0]}\n${HOIST_HEAD_END}\n`;
            if (base.includes("<body")) {
                base = base.replace(/<body([^>]*)>/i, (m, g1) => `<body${g1}>\n${headerPayload}`);
            } else {
                base = `${headerPayload}${base}`;
            }
        }

        if (footerMatch) {
            const footerPayload = `\n${HOIST_FOOT}\n${footerMatch[0]}\n${HOIST_FOOT_END}\n`;
            if (base.includes("</body>")) {
                base = base.replace("</body>", `${footerPayload}</body>`);
            } else {
                base = `${base}${footerPayload}`;
            }
        }

        return base;
    }

    async function doExport() {
        if (exporting) return;
        setExportNote("");
        setExporting(true);

        const exportStartMs = Date.now();

        try {
            await doSave({ applyToPreview: true });

            // IMPORTANT:
            // After restore/archive, React state has the newest HTML immediately,
            // but the iframe DOM can lag behind for a tick (or longer).
            // Export must prefer the latest in-memory HTML over iframe snapshot.
            const latestStateHtml = (htmlDraft || previewHtml || "").trim();

            const iframeHtmlRaw = snapshotFromIframeOrDraft();
            const iframeHtml = (iframeHtmlRaw || "").trim();

            const baseHtml = (latestStateHtml || iframeHtml).trim();

            if (!baseHtml) {
                const msg = "No HTML available to export";
                const durationMs = Date.now() - exportStartMs;

                await recordExportAnalytics(
                    user as ExportAnalyticsUser,
                    draftId,
                    { status: "error", error: msg, durationMs },
                );

                throw new Error(msg);
            }

            const cleanedForExport = cleanHtmlBeforeExport(baseHtml);

            const finalHtml = await buildFinalExport({
                html: cleanedForExport,
                user,
                draftId,
                fallbackSeoMetaByPage: seoMetaByPage || null,
            });

            await onExport(finalHtml, nameHint || undefined);

            const durationMs = Date.now() - exportStartMs;

            bumpSessionCounter("export");

            await recordExportAnalytics(
                user as ExportAnalyticsUser,
                draftId,
                { status: "success", error: null, durationMs },
            );
        } catch (e: any) {
            const msg = String(e?.message || "");
            const durationMs = Date.now() - exportStartMs;

            await recordExportAnalytics(
                user as ExportAnalyticsUser,
                draftId,
                { status: "error", error: msg, durationMs },
            );

            if (/401|403|unauth/i.test(msg)) {
                setExportNote("Export blocked. Connect your Vercel account in Settings, then retry.");
            } else {
                setExportNote("Export failed. Retry shortly.");
            }
            throw e;
        } finally {
            setExporting(false);
        }
    }


    /**
     * FINAL HTML SCRUB BEFORE EXPORT
     * Parse the raw HTML into a real Document, run snapshotCleanFromDocument,
     * and return a clean string.
     */
    function cleanHtmlBeforeExport(rawHtml: string): string {
        if (typeof window === "undefined" || typeof DOMParser === "undefined") {
            return rawHtml;
        }

        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(rawHtml, "text/html");
            return snapshotCleanFromDocument(doc);
        } catch {
            return rawHtml;
        }
    }
    function snapshotCleanFromDocument(doc: Document): string {
        const root = doc.documentElement;
        if (!root) {
            const html = (doc as any).documentElement?.outerHTML || "";
            return "<!doctype html>\n" + html;
        }

        const docClone = root.cloneNode(true) as HTMLHtmlElement;
        const body = docClone.querySelector("body");

        if (body) {
            // Core Kloner UI + legacy toolbar selectors
            const uiSelectors = [
                ".kloner-toolbar",
                ".kloner-style-panel",
                ".khint",
                "[data-kloner-upload-input]",
                "[data-kloner-ui]",
                "[data-kloner-overlay]",
                "[data-kloner-toolbar]",
                "#kloner-toolbar",
                "[id^='kloner-toolbar']",
                "[class*='kloner-toolbar']",
                "[class*='kloner-ui']",

                // legacy image/link toolbar
                ".kgroup",
                ".kgroup-img",
                ".kgroup-link",
                ".kbtn",
                ".kbtn-img",
                ".kbtn-link",
            ];

            body.querySelectorAll(uiSelectors.join(",")).forEach((n) => n.remove());

            // Attribute-based cleanup for any remaining toolbar fragments
            body.querySelectorAll<HTMLElement>("[data-group],[data-act]").forEach((n) => {
                const group = n.getAttribute("data-group");
                const act = n.getAttribute("data-act") || "";
                if (
                    n.classList.contains("kgroup") ||
                    n.classList.contains("kbtn") ||
                    group === "img" ||
                    group === "link" ||
                    act === "link" ||
                    act.startsWith("img-")
                ) {
                    n.remove();
                }
            });

            // Strip selection/edit attributes
            body.querySelectorAll("[data-kloner-sel]").forEach((n) =>
                (n as HTMLElement).removeAttribute("data-kloner-sel"),
            );
            body.querySelectorAll("[contenteditable]").forEach((n) =>
                (n as HTMLElement).removeAttribute("contenteditable"),
            );
            body.querySelectorAll<HTMLElement>("[data-kloner]").forEach((n) =>
                n.removeAttribute("data-kloner"),
            );

            // Kill any <meta> / <title> that ended up inside <body>
            body.querySelectorAll("meta, title").forEach((n) => n.remove());
        }

        // Keep head styles/fonts/scripts so exported pages render
        // correctly, EXCEPT the editor-injected route filter. Saving
        // style#kloner-active-route (display:none on every
        // main.page-root except the Custom-active route) into the file
        // hides the other page-roots in the AI machine preview too:
        // heading visible, paragraph in another page-root gone in both
        // editors after save (Dec 13 2026). The filter is editor state,
        // not site content; renderHtml re-injects it per active page.
        docClone.querySelectorAll("style#kloner-active-route").forEach((n) => n.remove());

        return "<!doctype html>\n" + (docClone as any).outerHTML;
    }


    function sanitizeName(name: string) {
        const base = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        return base.slice(-64) || "image";
    }

    const verboseImageSaveLogs =
        process.env.NODE_ENV === "development" &&
        process.env.NEXT_PUBLIC_KLONER_VERBOSE_IMAGE_SAVE_LOGS === "1";

    function logImageSave(message: string, details?: Record<string, unknown>) {
        if (process.env.NODE_ENV !== "development") return;
        console.log(`[image-save] ${message}`, details || "");
    }

    function logImageSaveVerbose(message: string, details?: Record<string, unknown>) {
        if (!verboseImageSaveLogs) return;
        console.log(`[image-save] ${message}`, details || "");
    }

    async function uploadFileToUserBlob(
        file: File,
        draftId: string
    ): Promise<UploadedAsset | null> {
        logImageSaveVerbose("upload started", {
            draftId,
            originalName: file.name,
            originalBytes: file.size,
            originalType: file.type,
        });

        // 1) compress on the client first (if helpful)
        let fileForUpload = file;
        try {
            const compressed = await compressImageForUpload(file);

            if (compressed !== file) {
                logImageSaveVerbose("compression applied", {
                    originalName: file.name,
                    originalBytes: file.size,
                    compressedName: compressed.name,
                    compressedBytes: compressed.size,
                    bytesSaved: file.size - compressed.size,
                    ratio: compressed.size / file.size,
                    originalType: file.type,
                    compressedType: compressed.type,
                });
                fileForUpload = compressed;
            } else {
                logImageSaveVerbose("compression skipped", {
                    name: file.name,
                    size: file.size,
                    type: file.type,
                });
            }
        } catch (e) {
            console.warn("[image-save] compression failed, using original file", e);
        }

        const uid = user?.uid;
        if (!uid) {
            throw new Error("Missing user session");
        }

        const safeName = sanitizeImageName(fileForUpload.name || "upload.bin");
        const usage = await loadUserImageStorageUsage(uid);
        if (usage.usedBytes + fileForUpload.size > IMAGE_STORAGE_LIMIT_BYTES) {
            throw new Error(
                `Image storage limit reached. You are using ${Math.round(usage.usedBytes / 1024 / 1024)}MB of ${Math.round(IMAGE_STORAGE_LIMIT_BYTES / 1024 / 1024)}MB.`,
            );
        }

        const assetId = crypto.randomUUID();
        const storagePath = `kloner_images/${uid}/${sanitizeImageName(draftId || "draft")}/${assetId}-${safeName}`;

        logImageSaveVerbose("upload request sent", {
            storagePath,
            uploadName: fileForUpload.name,
            uploadBytes: fileForUpload.size,
            uploadType: fileForUpload.type,
        });

        const uploaded = await uploadUserImageToFirebase({
            uid,
            file: fileForUpload,
            fileName: safeName,
            renderId: draftId,
        });
        if (!uploaded?.url?.trim()) {
            throw new Error("Image upload returned no URL.");
        }
        const asset: UploadedAsset = {
            url: uploaded.url,
            path: uploaded.path,
        };

        logImageSave("uploaded image", {
            name: asset.path,
            url: asset.url,
            bytes: fileForUpload.size,
            type: fileForUpload.type,
        });

        return asset;
    }


    async function flushPendingImagesBeforeSave(args: {
        doc: Document;
        draftId: string;
    }): Promise<boolean> {
        const { doc, draftId } = args;

        logImageSave("checking pending images", { draftId });

        // 0) Backwards-compat: delete any stale data-kloner-old-path assets (foreground)
        const imgsWithOldPath = Array.from(
            doc.querySelectorAll<HTMLImageElement>("img[data-kloner-old-path]")
        );
        const stalePaths: string[] = [];

        for (const img of imgsWithOldPath) {
            const p = img.getAttribute("data-kloner-old-path");
            if (p) stalePaths.push(p);
            img.removeAttribute("data-kloner-old-path");
        }

        // 0b) Backwards-compat: delete any stale data-kloner-bg-old-path assets (backgrounds)
        const bgElsWithOldPath = Array.from(
            doc.querySelectorAll<HTMLElement>("[data-kloner-bg-old-path]")
        );

        for (const el of bgElsWithOldPath) {
            const p = el.getAttribute("data-kloner-bg-old-path");
            if (p) stalePaths.push(p);
            el.removeAttribute("data-kloner-bg-old-path");
        }

        if (stalePaths.length) {
            logImageSaveVerbose("removing stale image paths", {
                count: stalePaths.length,
                stalePaths,
            });
            try {
                // fire-and-forget; host listener will call the actual delete API
                requestDeleteAssetsByPaths(stalePaths);
            } catch (err) {
                console.warn(
                    "[flushPendingImagesBeforeSave] requestDeleteAssetsByPaths failed for stale paths",
                    err
                );
            }
        }

        // ----------------------------------------
        // 1) normal pending-local-image flow (foreground <img>)
        // ----------------------------------------
        const imgs = Array.from(
            doc.querySelectorAll<HTMLImageElement>("img[data-local-image-id]")
        );
        const processedImageSummaries: Array<{ localId: string; path?: string }> = [];
        let skippedStaleImages = 0;
        let skippedMalformedImages = 0;

        for (const img of imgs) {
            const localId = img.dataset.localImageId;
            const tempUrl = img.src;
            const localFilename = img.dataset.localFilename || "upload.bin";
            const pendingUploads = getPreviewIframeApi()?.__klonerPendingImageUploads as
                | Map<string, Promise<{ url: string; path?: string } | null>>
                | undefined;

            if (!localId || !tempUrl) {
                skippedMalformedImages += 1;
                continue;
            }

            if (!/^(blob:|data:)/i.test(tempUrl)) {
                img.removeAttribute("data-local-image-id");
                img.removeAttribute("data-local-filename");
                skippedStaleImages += 1;
                continue;
            }

            try {
                const pending = pendingUploads?.get(localId);
                if (pending) {
                    logImageSaveVerbose("awaiting immediate upload", { localId });
                    const asset = await pending.catch(() => null);
                    if (asset?.url) {
                        logImageSaveVerbose("pending image upload resolved", {
                            localId,
                            url: asset.url,
                            path: asset.path || "",
                        });
                        const oldTempUrl = img.src;
                        img.src = asset.url;
                        img.removeAttribute("data-local-image-id");
                        img.removeAttribute("data-local-filename");
                        if (asset.path) {
                            img.setAttribute("data-kloner-path", asset.path);
                        }
                        logImageSaveVerbose("pending image injected into img", {
                            localId,
                            injectedUrl: asset.url,
                            path: asset.path || "",
                        });
                        try {
                            URL.revokeObjectURL(oldTempUrl);
                        } catch {
                            // ignore
                        }
                        processedImageSummaries.push({ localId, path: asset.path || undefined });
                        continue;
                    }
                }

                logImageSaveVerbose("reading local image", { localId });

                const res = await fetch(tempUrl);
                if (!res.ok) {
                    console.error("[image-save] failed to read local image", {
                        localId,
                        status: res.status,
                    });
                    continue;
                }

                const blob = await res.blob();
                const file = new File([blob], sanitizeName(localFilename), {
                    type: blob.type || "application/octet-stream",
                });

                logImageSaveVerbose("uploading image", {
                    localId,
                    fileName: file.name,
                    fileSize: file.size,
                    type: file.type,
                });

                const asset = await uploadFileToUserBlob(file, draftId);
                if (!asset) return false;
                logImageSaveVerbose("uploaded local img during save", {
                    localId,
                    url: asset.url,
                    path: asset.path || "",
                });

                const oldTempUrl = img.src;

                img.src = asset.url;
                img.removeAttribute("data-local-image-id");
                img.removeAttribute("data-local-filename");

                if (asset.path) {
                    img.setAttribute("data-kloner-path", asset.path);
                }

                processedImageSummaries.push({ localId, path: asset.path || undefined });

                try {
                    URL.revokeObjectURL(oldTempUrl);
                } catch (e) {
                    console.warn("[image-save] could not release temporary image URL", {
                        localId,
                        oldTempUrl,
                    }, e);
                }
            } catch (err) {
                const msg = String((err as any)?.message || err || "");
                if (/image storage limit reached/i.test(msg)) {
                    void showAlert(msg, "Images");
                    return false;
                }
                console.error("[image-save] failed while uploading image", {
                    localId,
                    tempUrl,
                }, err);
                continue;
            }
        }

        // ----------------------------------------
        // 2) pending-local-image flow for background images on blocks
        // ----------------------------------------

        function extractBgUrlFromStyle(el: HTMLElement): string | null {
            // Prefer inline style first so we match what setBlockBackgroundImage wrote
            let bg = el.style.backgroundImage;
            if (!bg) {
                const cs = doc.defaultView?.getComputedStyle(el);
                bg = cs?.backgroundImage || "";
            }
            if (!bg || bg === "none") return null;

            // Expect patterns like: url("blob:...") or url(blob:...)
            const match = bg.match(/url\((['"]?)(.*?)\1\)/i);
            if (!match) return null;

            return match[2] || null;
        }

        const bgBlocks = Array.from(
            doc.querySelectorAll<HTMLElement>("[data-local-image-id]")
        ).filter((el) => el.tagName !== "IMG");

        if (bgBlocks.length) {
            logImageSaveVerbose("found background image markers", { count: bgBlocks.length });
        }
        let skippedStaleBackgrounds = 0;
        let skippedMalformedBackgrounds = 0;

        for (const el of bgBlocks) {
            const localId = (el.dataset as any).localImageId as string | undefined;
            const localFilename =
                (el.dataset as any).localFilename || "background.bin";

            const tempUrl = extractBgUrlFromStyle(el);
            const pendingUploads = getPreviewIframeApi()?.__klonerPendingImageUploads as
                | Map<string, Promise<{ url: string; path?: string } | null>>
                | undefined;

            if (!localId || !tempUrl) {
                skippedMalformedBackgrounds += 1;
                continue;
            }

            if (!/^(blob:|data:)/i.test(tempUrl)) {
                delete (el.dataset as any).localImageId;
                delete (el.dataset as any).localFilename;
                skippedStaleBackgrounds += 1;
                continue;
            }

            try {
                const pending = pendingUploads?.get(localId);
                if (pending) {
                    logImageSaveVerbose("awaiting immediate background upload", { localId });
                    const asset = await pending.catch(() => null);
                    if (asset?.url) {
                        logImageSaveVerbose("pending background upload resolved", {
                            localId,
                            url: asset.url,
                            path: asset.path || "",
                        });
                        const cs = doc.defaultView?.getComputedStyle(el);
                        const currentBgColor = String(cs?.backgroundColor || "").trim();
                        if (currentBgColor && currentBgColor !== "transparent" && currentBgColor !== "rgba(0, 0, 0, 0)") {
                            el.style.backgroundColor = currentBgColor;
                        }
                        el.style.backgroundImage = `url("${asset.url}")`;
                        delete (el.dataset as any).localImageId;
                        delete (el.dataset as any).localFilename;
                        if (asset.path) {
                            el.setAttribute("data-kloner-bg-path", asset.path);
                        }
                        logImageSaveVerbose("pending background injected", {
                            localId,
                            injectedUrl: asset.url,
                            path: asset.path || "",
                        });
                        try {
                            URL.revokeObjectURL(tempUrl);
                        } catch {
                            // ignore
                        }
                        continue;
                    }
                }

                logImageSaveVerbose("reading background image", { localId });

                const res = await fetch(tempUrl);
                if (!res.ok) {
                    console.error("[image-save] failed to read background image", {
                        localId,
                        status: res.status,
                    });
                    continue;
                }

                const blob = await res.blob();
                const file = new File([blob], sanitizeName(localFilename), {
                    type: blob.type || "application/octet-stream",
                });

                logImageSaveVerbose("uploading background image", {
                    localId,
                    fileName: file.name,
                    fileSize: file.size,
                    type: file.type,
                });
                const asset = await uploadFileToUserBlob(file, draftId);
                if (!asset) return false;
                logImageSaveVerbose("uploaded local background during save", {
                    localId,
                    url: asset.url,
                    path: asset.path || "",
                });

                const oldTempUrl = tempUrl;
                const cs = doc.defaultView?.getComputedStyle(el);
                const currentBgColor = String(cs?.backgroundColor || "").trim();
                if (currentBgColor && currentBgColor !== "transparent" && currentBgColor !== "rgba(0, 0, 0, 0)") {
                    el.style.backgroundColor = currentBgColor;
                }

                // Swap background to the real storage URL
                el.style.backgroundImage = `url("${asset.url}")`;

                // Clear local markers
                delete (el.dataset as any).localImageId;
                delete (el.dataset as any).localFilename;

                // Persist bg asset path for future deletions
                if (asset.path) {
                    el.setAttribute("data-kloner-bg-path", asset.path);
                }
                try {
                    URL.revokeObjectURL(oldTempUrl);
                } catch (e) {
                    console.warn("[image-save] could not release temporary background URL", {
                        localId,
                        oldTempUrl,
                    }, e);
                }
            } catch (err) {
                const msg = String((err as any)?.message || err || "");
                if (/image storage limit reached/i.test(msg)) {
                    void showAlert(msg, "Images");
                    return false;
                }
                console.error("[image-save] failed while uploading background image", {
                    localId,
                    tempUrl,
                }, err);
                continue;
            }
        }

        if (
            processedImageSummaries.length ||
            skippedStaleImages ||
            skippedMalformedImages ||
            skippedStaleBackgrounds ||
            skippedMalformedBackgrounds
        ) {
            const summary: string[] = [];
            if (processedImageSummaries.length) {
                summary.push(
                    `${processedImageSummaries.length} image${processedImageSummaries.length === 1 ? "" : "s"} uploaded`
                );
            }
            if (skippedStaleImages) {
                summary.push(
                    `${skippedStaleImages} stale pending image${skippedStaleImages === 1 ? "" : "s"} skipped`
                );
            }
            if (skippedMalformedImages) {
                summary.push(
                    `${skippedMalformedImages} malformed image marker${skippedMalformedImages === 1 ? "" : "s"} ignored`
                );
            }
            if (skippedStaleBackgrounds) {
                summary.push(
                    `${skippedStaleBackgrounds} stale background marker${skippedStaleBackgrounds === 1 ? "" : "s"} skipped`
                );
            }
            if (skippedMalformedBackgrounds) {
                summary.push(
                    `${skippedMalformedBackgrounds} malformed background marker${skippedMalformedBackgrounds === 1 ? "" : "s"} ignored`
                );
            }

            logImageSave(`done: ${summary.join(", ")}`);
        }

        return true;
    }


    // iframe messages: uploads + selection meta + delete-assets
    useEffect(() => {
        const onMsg = async (e: MessageEvent) => {
            const data = e.data || {};

            if (data?.type === "kloner:upload") {
                const { id, filename, contentType } = data;
                const buf: ArrayBuffer | undefined = data.buffer;

                try {
                    if (!buf || !filename || !contentType) {
                        throw new Error("bad_payload");
                    }

                    const file = new File(
                        [new Uint8Array(buf)],
                        sanitizeName(filename),
                        {
                            type: contentType,
                        }
                    );

                    if (draftId) {
                        const uploaded = await uploadFileToUserBlob(file, draftId);
                        if (!uploaded) {
                            iframeRef.current?.contentWindow?.postMessage(
                                {
                                    type: "kloner:upload:done",
                                    id,
                                    ok: false,
                                    error: "vercel_not_connected",
                                },
                                "*"
                            );
                            return;
                        }
                        const { url, path } = uploaded;
                        logImageSave("iframe upload completed", {
                            id,
                            filename,
                            url,
                            path: path || "",
                        });

                        iframeRef.current?.contentWindow?.postMessage(
                            {
                                type: "kloner:upload:done",
                                id,
                                ok: true,
                                url,
                                path, // storage path so iframe can tag and later delete
                            },
                            "*"
                        );
                    } else {
                        throw new Error("missing_draft_id");
                    }
                } catch (err: any) {
                    iframeRef.current?.contentWindow?.postMessage(
                        {
                            type: "kloner:upload:done",
                            id,
                            ok: false,
                            error: String(err?.message || "upload_failed"),
                        },
                        "*"
                    );
                }
                return;
            }

            if (data?.type === "kloner:delete-assets") {
                const paths = Array.isArray(data.paths)
                    ? data.paths.filter((p: unknown) => typeof p === "string" && p)
                    : [];
                if (!paths.length) return;
                try {
                    await fetch("/api/user-blob/delete", {
                        method: "POST",
                        headers: {
                            "content-type": "application/json",
                        },
                        body: JSON.stringify({ paths }),
                    });
                } catch (err) {
                    console.error("asset delete from iframe failed", err);
                }
                return;
            }

            if (data?.type === "kloner:selection") {
                const meta = data.meta as SelectionMeta | undefined;
                setSelectionMeta(
                    meta && typeof meta.has === "boolean" ? meta : { has: false }
                );
            }
        };

        window.addEventListener("message", onMsg);
        return () => window.removeEventListener("message", onMsg);
    }, [draftId]);

    useEffect(() => {
        function handleMessage(ev: MessageEvent) {
            const data = ev.data;
            if (!data || data.type !== "kloner:selection") return;
            const meta = data.meta as SelectionMeta;
            setSelectionMeta(meta || { has: false });
        }

        window.addEventListener("message", handleMessage);
        return () => window.removeEventListener("message", handleMessage);
    }, []);


    const sendStyleCommand = useCallback(
        (cmd: StyleCmd) => {
            const api = getPreviewIframeApi();
            try {
                api?.style?.({ ...cmd, device });
            } catch {
                // ignore
            }
        },
        [device]
    );

    const handleNativeUndo = () => {
        try {
            const iframe = iframeRef.current;

            // Prefer undo inside the iframe (where the user is editing)
            const doc = getPreviewIframeDocument();
            if (doc) {
                const editableDoc = doc as Document & {
                    execCommand?: (commandId: string) => boolean;
                };

                if (typeof editableDoc.execCommand === "function") {
                    editableDoc.execCommand("undo");
                    return;
                }
            }

            // Fallback: undo in the host document (if something here has focus)
            if (typeof document !== "undefined") {
                const anyDoc = document as Document & {
                    execCommand?: (commandId: string) => boolean;
                };

                if (typeof anyDoc.execCommand === "function") {
                    anyDoc.execCommand("undo");
                }
            }
        } catch (err) {
            console.warn("[PreviewEditor] native undo failed", err);
        }
    };

    const performClose = useCallback(
        async (closeMode: "save" | "discard") => {
            if (closing) return;
            setClosing(true);
            tryClearIframeSelection();
            try {
                if (closeMode === "save") {
                    // commit uploads that are now in saved HTML
                    postToEditor({ type: "kloner:commit-assets" });
                    setClosePrompt(false);
                    await doSave();
                } else {
                    // discard: nuke any pending uploads for this session
                    postToEditor({ type: "kloner:discard-assets" });
                }

                await onClose?.();
            } finally {
                setClosing(false);
            }
        },
        [closing, doSave, onClose, tryClearIframeSelection]
    );

    // pre-AI save: add snapshot and immediately persist to localStorage so the
    // user can always revert even if the app crashes or the tab closes.
    function snapshotBeforeAiEdit(fullHtml: string) {
        addSnapshot({
            html: fullHtml,
            source: "auto",
        });
    }

    const saveImageToLibrary = useCallback(async (url: string, name?: string) => {
        if (!user || !draftId) return;

        try {
            const uid = user.uid;
            const usage = await loadUserImageStorageUsage(uid);

            // Download the image first, then re-upload it into the user's storage.
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`Failed to fetch image (${response.status})`);
            }
            const blob = await response.blob();
            const fileName = sanitizeImageName(name || `ai-injected-${Date.now()}.jpg`);
            const file = new File([blob], fileName, {
                type: blob.type || "application/octet-stream",
            });
            if (usage.usedBytes + file.size > IMAGE_STORAGE_LIMIT_BYTES) {
                throw new Error(
                    `Image storage limit reached. You are using ${Math.round(usage.usedBytes / 1024 / 1024)}MB of ${Math.round(IMAGE_STORAGE_LIMIT_BYTES / 1024 / 1024)}MB.`,
                );
            }

            const uploaded = await uploadUserImageToFirebase({
                uid,
                file,
                fileName,
                renderId: draftId,
            });
            if (!uploaded?.url?.trim()) {
                throw new Error("Image upload returned no URL.");
            }

            // No need to add to items here, as the panel will reload
        } catch (err) {
            console.warn("[saveImageToLibrary] failed", err);
        }
    }, [user, draftId]);

    // Put this helper inside the same component, above the JSX return:
    const applyAiEditedBlockHtml = useCallback(
        async (afterBlockHtml: string) => {
            const raw = (afterBlockHtml ?? "").trim();

            const looksBroken =
                !raw ||
                raw === "</" ||
                raw === "<" ||
                raw.length < 8 ||
                (!raw.includes("<") || !raw.includes(">"));

            if (looksBroken) {
                console.warn(
                    "[PreviewEditor] Ignoring AI edit – block HTML looked broken",
                    { afterBlockHtml },
                );
                return;
            }

            // Save any injected images to library
            try {
                const imgRegex = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
                let match;
                while ((match = imgRegex.exec(raw)) !== null) {
                    const src = match[1];
                    if (src && (src.startsWith('http') || src.startsWith('//'))) {
                        // External image, save to library
                        await saveImageToLibrary(src);
                    }
                }
            } catch (err) {
                console.warn("[PreviewEditor] Failed to save injected images", err);
            }

            // 1) Best-effort pre-AI save of the current state (optional, keeps old version safe)
            try {
                if (!closing && !savingDraft && !applyingPreview && dirty) {
                    await doSave();
                }
            } catch (err) {
                console.warn(
                    "[PreviewEditor] pre-AI save failed, continuing anyway",
                    err,
                );
            }

            // 2) Snapshot the *pre-AI* full HTML for undo
            try {
                const preAiDoc = getPreviewIframeDocument()?.documentElement?.outerHTML;
                if (preAiDoc) {
                    snapshotBeforeAiEdit(preAiDoc);
                }
            } catch (err) {
                console.warn("Failed to snapshot before AI edit", err);
            }

            // 3) Apply AI block into iframe and serialize full HTML
            const fullHtml = applyBlockHtmlToIframeAndSerialize(raw, true);

            if (!fullHtml) {
                console.warn(
                    "[PreviewEditor] applyBlockHtmlToIframeAndSerialize returned null",
                );
                return;
            }

            // 4) Clean the serialized full HTML
            let cleanedHtml = fullHtml;
            try {
                const parser = new DOMParser();
                const doc = parser.parseFromString(fullHtml, "text/html");
                cleanedHtml = snapshotCleanFromDocument(doc);
            } catch (err) {
                console.warn(
                    "[PreviewEditor] failed to clean AI-edited HTML",
                    err,
                );
            }

            // 5) Update local editor state with the AI-edited HTML
            setDirty(true);
            setHistoryOpen(true)
            setHtmlDraft(cleanedHtml);
            setPreviewHtml(cleanedHtml);
            emitLive(cleanedHtml);

            // 6) Snapshot the *post-AI* full HTML so you can "keep / discard" this edit
            // try {
            //     addSnapshot({
            //         source: "ai-edit",
            //         html: cleanedHtml,
            //     });
            // } catch (err) {
            //     console.warn(
            //         "[PreviewEditor] failed to snapshot after AI edit",
            //         err,
            //     );
            // }

            // 7) Immediately persist the AI-edited HTML (blocking save for this helper)
            try {
                if (!closing) {
                    await doSave();
                }
                bumpSessionCounter("aiApply");

            } catch (err) {
                console.warn(
                    "[PreviewEditor] failed to save AI-edited HTML immediately",
                    err,
                );
            }
        },
        [
            closing,
            savingDraft,
            applyingPreview,
            dirty,
            doSave,
            iframeRef,
            snapshotBeforeAiEdit,
            applyBlockHtmlToIframeAndSerialize,
            snapshotCleanFromDocument,
            setDirty,
            setHtmlDraft,
            setPreviewHtml,
            onLiveHtml,
            addSnapshot,
            saveImageToLibrary,
        ],
    );

    const runAiEditFromMiniToolbar = useCallback(
        async (prompt: string) => {
            // Use the existing helper rather than __klonerApi
            if (!getSelectedBlockHtml) {
                console.warn("[MiniToolbar] getSelectedBlockHtml not available");
                return;
            }

            const currentHtml = getSelectedBlockHtml();
            if (!currentHtml || !currentHtml.trim()) {
                console.warn("[MiniToolbar] empty selected block HTML for AI edit");
                return;
            }

            if (!draftId) {
                console.warn("[MiniToolbar] no draftId / renderId for AI edit");
                return;
            }

            bumpSessionCounter("aiEdit");
            bumpSessionCounter("aiMiniToolbar");

            setAiEditing(true);
            try {
                const res = await fetch("/api/ai-edit", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        renderId: draftId,
                        html: currentHtml,
                        prompt,
                    }),
                });

                if (!res.ok) {
                    const data = await res.json().catch(() => ({}));
                    console.error(
                        "[MiniToolbar] AI edit failed",
                        res.status,
                        data?.error
                    );
                    return;
                }

                const data = await res.json();
                const suggestion =
                    data?.suggestions && data.suggestions.length
                        ? data.suggestions[0]
                        : null;

                const afterHtml: string | undefined = suggestion?.afterHtml;

                if (!afterHtml || typeof afterHtml !== "string") {
                    console.warn("[MiniToolbar] No afterHtml in AI response");
                    return;
                }

                await applyAiEditedBlockHtml(afterHtml);
            } catch (err) {
                console.error("[MiniToolbar] AI edit request threw", err);
            } finally {
                setAiEditing(false);
            }
        },
        [getSelectedBlockHtml, draftId, applyAiEditedBlockHtml]
    );



    const handleModeClick = useCallback(
        (next: ViewMode) => {
            if (closing || mode === next) return;
            setMode(next);
            bumpSessionCounter("modeSwitch");
            tryClearIframeSelection();
        },
        [closing, mode, tryClearIframeSelection],
    );

    const openSidePanelMode = useCallback(
        (nextMode: "style" | "meta" | "code" | "ai-library" | "revision-chat") => {
            const resolvedMode = nextMode === "revision-chat" ? "style" : nextMode;
            setSidePanelMode(resolvedMode);
            setSidebarHidden(false);
            setMobileControlsOpen(false);

            if (resolvedMode === "code") {
                if (isDevCodeMode) handleModeClick("code");
            } else if (mode !== "preview") {
                handleModeClick("preview");
            }

            if (isCompactLayout) {
                setMobileTab("panel");
            }
        },
        [handleModeClick, isCompactLayout, isDevCodeMode, mode],
    );

    const openScreenshotMode = useCallback(() => {
        setSidebarHidden(true);
        setSidePanelMode("style");
        setMobileControlsOpen(false);
        if (mode !== "screenshot") handleModeClick("screenshot");
        if (isCompactLayout) setMobileTab("preview");
    }, [handleModeClick, isCompactLayout, mode]);

    const mobilePanelTitle = useMemo(() => {
        if (sidePanelMode === "style") return "Styles";
        if (sidePanelMode === "meta") return "SEO / Meta";
        if (sidePanelMode === "ai-library") return "AI Images";
        if (sidePanelMode === "code") return "Code";
        return "Styles";
    }, [sidePanelMode]);

    useEffect(() => {
        if (sidePanelMode === "revision-chat") {
            setSidePanelMode("style");
        }
    }, [sidePanelMode]);

    const iframeWrapperRef = useRef<HTMLDivElement | null>(null);
    const isSidebarOpen = shouldLockPreviewPanels || (isCompactLayout ? mobileTab === "panel" : !sidebarHidden);
    const showSidebarPanel = isCompactLayout ? mobileTab === "panel" : true;
    // No blur overlay once HTML is in hand: background hydration must not
    // cover a usable editor while the /files route syncs or hangs.
    const shouldShowFilesHydrationLoader =
        isFilesHydrationActive && mode !== "screenshot" && !String(initialHtml || "").trim();
    const [filesHydrationAnchorRect, setFilesHydrationAnchorRect] = useState<{
        top: number;
        left: number;
        width: number;
        height: number;
    } | null>(null);

    useEffect(() => {
        if (!shouldShowFilesHydrationLoader) {
            setFilesHydrationAnchorRect(null);
            return;
        }

        const measure = () => {
            const el = iframeWrapperRef.current;
            if (!el) return;
            const rect = el.getBoundingClientRect();
            setFilesHydrationAnchorRect({
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
            });
        };

        measure();

        const handleChange = () => measure();
        window.addEventListener("resize", handleChange);
        window.addEventListener("scroll", handleChange, true);

        const observer = typeof ResizeObserver !== "undefined" && iframeWrapperRef.current
            ? new ResizeObserver(() => measure())
            : null;
        if (observer && iframeWrapperRef.current) {
            observer.observe(iframeWrapperRef.current);
        }

        return () => {
            window.removeEventListener("resize", handleChange);
            window.removeEventListener("scroll", handleChange, true);
            observer?.disconnect();
        };
    }, [shouldShowFilesHydrationLoader]);

    const clearPreviewImageHydrationWatchers = useCallback(() => {
        if (previewImageHydrationTimeoutRef.current) {
            window.clearTimeout(previewImageHydrationTimeoutRef.current);
            previewImageHydrationTimeoutRef.current = null;
        }

        if (previewImageHydrationCleanupRef.current) {
            previewImageHydrationCleanupRef.current();
            previewImageHydrationCleanupRef.current = null;
        }
    }, []);

    const stopPreviewImageHydration = useCallback(() => {
        previewImageHydrationRunRef.current += 1;
        clearPreviewImageHydrationWatchers();
        setIsPreviewImageHydrating(false);
    }, [clearPreviewImageHydrationWatchers]);

    const trackPreviewImageHydration = useCallback(
        (doc: Document | null) => {
            if (mode === "screenshot") {
                stopPreviewImageHydration();
                return;
            }

            clearPreviewImageHydrationWatchers();

            if (!doc) {
                setIsPreviewImageHydrating(false);
                return;
            }

            const images = Array.from(doc.images ?? []);
            const pendingImages = images.filter((img) => !img.complete);

            if (pendingImages.length === 0) {
                setIsPreviewImageHydrating(false);
                return;
            }

            const runId = previewImageHydrationRunRef.current;
            let remaining = pendingImages.length;
            const removeListeners: Array<() => void> = [];

            const finish = () => {
                if (runId !== previewImageHydrationRunRef.current) return;
                remaining -= 1;

                if (remaining > 0) return;

                clearPreviewImageHydrationWatchers();
                setIsPreviewImageHydrating(false);
            };

            pendingImages.forEach((img) => {
                const handleSettled = () => {
                    img.removeEventListener("load", handleSettled);
                    img.removeEventListener("error", handleSettled);
                    finish();
                };

                removeListeners.push(() => {
                    img.removeEventListener("load", handleSettled);
                    img.removeEventListener("error", handleSettled);
                });

                img.addEventListener("load", handleSettled);
                img.addEventListener("error", handleSettled);
            });

            previewImageHydrationCleanupRef.current = () => {
                removeListeners.forEach((remove) => remove());
            };

            previewImageHydrationTimeoutRef.current = window.setTimeout(() => {
                if (runId !== previewImageHydrationRunRef.current) return;
                clearPreviewImageHydrationWatchers();
                setIsPreviewImageHydrating(false);
            }, 12000);

            setIsPreviewImageHydrating(true);
        },
        [clearPreviewImageHydrationWatchers, mode, stopPreviewImageHydration],
    );

    useEffect(() => {
        if (mode === "screenshot") {
            stopPreviewImageHydration();
            return;
        }

        clearPreviewImageHydrationWatchers();
        previewImageHydrationRunRef.current += 1;
        setIsPreviewImageHydrating(true);
        const runId = previewImageHydrationRunRef.current;
        previewImageHydrationTimeoutRef.current = window.setTimeout(() => {
            if (runId !== previewImageHydrationRunRef.current) return;
            clearPreviewImageHydrationWatchers();
            setIsPreviewImageHydrating(false);
        }, 20000);

        return () => {
            clearPreviewImageHydrationWatchers();
        };
    }, [clearPreviewImageHydrationWatchers, mode, stopPreviewImageHydration]);

    useEffect(() => {
        onSidebarVisibilityChange?.(isSidebarOpen);
    }, [onSidebarVisibilityChange, isSidebarOpen]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        try {
            window.localStorage.setItem(PREVIEW_SIDEBAR_KEY, sidebarHidden ? "1" : "0");
        } catch {
            // Ignore storage failures.
        }
    }, [sidebarHidden]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        try {
            window.localStorage.setItem(PREVIEW_RIGHT_SIDEBAR_KEY, rightSidebarHidden ? "1" : "0");
        } catch {
            // Ignore storage failures.
        }
    }, [rightSidebarHidden]);

    useEffect(() => {
        if (!preferredSidePanelMode) return;
        setSidePanelMode(preferredSidePanelMode);
        setSidebarHidden(false);
        if (isCompactLayout) setMobileTab("panel");
    }, [preferredSidePanelMode, isCompactLayout]);
    const showCanvasPanel = !isCompactLayout || mobileTab === "preview";
    const effectiveUiScale = isCompactLayout ? 1 : uiScale;

    // kicks to preview if detects "code mode" in prod
    useEffect(() => {
        if (!isDevCodeMode && mode === "code") {
            handleModeClick("preview");
        }
    }, [isDevCodeMode, mode, handleModeClick]);

    const activeSourceImage = useMemo(
        () =>
            (allPages && activePage && activePage.screenshotUrl) || sourceImage,
        [allPages, activePage, sourceImage]
    );

    const filesHydrationLoader = shouldShowFilesHydrationLoader && typeof window !== "undefined"
        ? createPortal(
            isCompactLayout || !filesHydrationAnchorRect ? (
                <div
                    className="app-preview-hydration-overlay pointer-events-none fixed inset-0 z-[22050] flex items-center justify-center px-4"
                    style={{ backgroundColor: "var(--preview-hydration-backdrop)" }}
                    role="status"
                    aria-live="polite"
                    aria-busy="true"
                >
                    <WorkspaceLoadingPanel title="Loading project files" />
                </div>
            ) : (
                <div
                    className="app-preview-hydration-overlay pointer-events-none fixed z-[22050] flex items-center justify-center px-4"
                    style={{
                        top: filesHydrationAnchorRect.top,
                        left: filesHydrationAnchorRect.left,
                        width: filesHydrationAnchorRect.width,
                        height: filesHydrationAnchorRect.height,
                        backgroundColor: "var(--preview-hydration-backdrop)",
                    }}
                    role="status"
                    aria-live="polite"
                    aria-busy="true"
                >
                    <WorkspaceLoadingPanel title="Loading project files" />
                </div>
            ),
            document.body,
        )
        : null;

    const previewHydrationSurfaceClassName = shouldShowFilesHydrationLoader
        ? "opacity-40 blur-sm saturate-75 transition-[opacity,filter] duration-300 ease-out"
        : "opacity-100 transition-[opacity,filter] duration-300 ease-out";

    useLayoutEffect(() => {
        setIframeReady(false);
    }, [renderHtml, aiPreviewHtml, currentPageKey, currentHtmlPath, mode]);

    const localPreviewSource = useMemo(() => instrumentLocalPreview(
        aiPreviewHtml || renderHtml || "<!doctype html><html><head></head><body></body></html>",
        '', draftId || 'local-editor',
    ), [aiPreviewHtml, renderHtml, draftId]);
    useEffect(() => {
        localRuntimeObservedRef.current = false;
        setLocalRuntimeFailure(null);
        setLocalRuntimeUnavailable(false);
        setLocalEntryGraceDone(false);
        // This component stays mounted while Chat mode hides it
        // (AppBuilderEditor wrapper is display:none, not unmounted), so the
        // hidden iframe kept reporting confirmedBlank and set a stale
        // failure that flashed on Custom entry until fresh non-blank
        // evidence cleared it. While hidden, collect nothing: no listener,
        // no unavailable timeout, no confirmation. On entry this effect
        // reruns, resetting failure and confirmation, and blank evidence
        // is ignored for a 2s grace so only fresh post-entry evidence can
        // arm the two-blank confirmation below.
        if (viewMode !== "custom" && viewMode !== "images") return;
        const entryAt = Date.now();
        const graceTimer = window.setTimeout(() => setLocalEntryGraceDone(true), 2000);
        // Certainty gate (don, Dec 14): a single early confirmedBlank during
        // Custom entry/paint flashed this banner over a visible heading.
        // First blank only arms confirmation and re-inspects; a second blank
        // >=3s later is required. Any non-blank evidence resets it.
        let blankFirstAt = 0;
        let confirmTimer: number | null = null;
        const listener = (event: MessageEvent) => {
            if (event.source !== iframeRef.current?.contentWindow || event.origin !== window.location.origin
                || !['kloner:preview-runtime-state', 'kloner:preview-inspection-result'].includes(event.data?.type)
                || event.data.correlation?.app_id !== (draftId || 'local-editor')) return;
            const evidence = normalizePreviewRuntimeEvidence(event.data.runtime || event.data.result?.runtime);
            if (!evidence) return;
            localRuntimeObservedRef.current = true;
            setLocalRuntimeUnavailable(false);
            if (!evidence.confirmedBlank) {
                blankFirstAt = 0;
                if (confirmTimer) { window.clearTimeout(confirmTimer); confirmTimer = null; }
                setLocalRuntimeFailure(null);
                return;
            }
            const nowMs = Date.now();
            // Grace: blank evidence from the hidden period or entry paint
            // never arms confirmation.
            if (nowMs - entryAt < 2000) return;
            if (!blankFirstAt) {
                blankFirstAt = nowMs;
                confirmTimer = window.setTimeout(() => {
                    confirmTimer = null;
                    iframeRef.current?.contentWindow?.postMessage(
                        { type: 'kloner:preview-inspect', requestId: `local-editor-confirm:${draftId || 'local-editor'}` },
                        window.location.origin,
                    );
                }, 4000);
                return;
            }
            if (nowMs - blankFirstAt >= 3000) setLocalRuntimeFailure(evidence);
        };
        window.addEventListener('message', listener);
        const timeout = window.setTimeout(() => { if (!localRuntimeObservedRef.current) setLocalRuntimeUnavailable(true); }, 11000);
        return () => { window.removeEventListener('message', listener); window.clearTimeout(timeout); window.clearTimeout(graceTimer); if (confirmTimer) window.clearTimeout(confirmTimer); };
    }, [localPreviewSource, localPreviewReload, draftId, viewMode]);

    const iframeNode = (
        <>
        {(localRuntimeFailure || localRuntimeUnavailable) && localEntryGraceDone && (viewMode === "custom" || viewMode === "images") && iframeReady && !applyingPreview ? (
            <div role="alert" className="border-b border-amber-200 bg-amber-50 p-3 text-sm text-neutral-900">
                <p>{localRuntimeFailure ? 'This editor preview stopped displaying content. Reload it or open the live preview to compare.' : 'We couldn’t check this editor preview. If it appears blank, reload it.'}</p>
                <button type="button" className="mt-2 mr-3 underline" onClick={() => setLocalPreviewReload(value => value + 1)}>Reload preview</button>
                {baseHref ? <a href={baseHref} target="_blank" rel="noopener noreferrer" className="underline">Open live preview</a> : null}
                {localRuntimeFailure ? <details className="mt-2"><summary>Technical details</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(localRuntimeFailure, null, 2)}</pre></details> : null}
            </div>
        ) : null}
        <iframe
            key={`${currentPageKey}:${currentHtmlPath || "single"}:${localPreviewReload}`}
            ref={iframeRef}
            className={`w-full h-[70vh] sm:h-[80vh] border-0 transition-opacity duration-150 ${
                iframeReady ? "opacity-100" : "opacity-0"
            }`}
            style={{ visibility: iframeReady ? "visible" : "hidden" }}
            title="KlonerPreview"
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin"
            srcDoc={localPreviewSource}
            aria-busy={!iframeReady}
            onLoad={async () => {
                const iframe = iframeRef.current;
                iframe?.contentWindow?.postMessage({ type: 'kloner:preview-inspect', requestId: `local-editor:${draftId || 'local-editor'}` }, window.location.origin);
                const doc = getPreviewIframeDocument();
                if (!doc) return;

                await waitForPreviewResources(doc);
                if (iframeRef.current !== iframe) return;

                // doc.querySelectorAll(".kloner-toolbar").forEach((n) => n.remove());
                // doc.querySelectorAll(".kloner-style-panel").forEach((n) => n.remove());

                if (mode === "preview") {
                    injectEditableOverlay(
                        doc,
                        (updated) => {
                            setHtmlDraft(updated);
                            setDirty(true);
                            emitLive(updated);
                        },
                        device,
                    );
                    const api = doc.defaultView?.__klonerApi as any;
                    if (api) {
                        api.uploadImageAsset = uploadFileToUserBlob;
                    }
                    iframeRef.current?.contentWindow?.focus();
                }

                trackPreviewImageHydration(doc);
                setIframeReady(true);
            }}
        />
        </>
    );

    // ARCHIVING PAGES
    function removePageFromHtmlById(rawHtml: string, pageId: string): string {
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(rawHtml, "text/html");

            // assumes your page roots are marked with data-kloner-page-id
            const roots = doc.querySelectorAll<HTMLElement>(`[data-kloner-page-id="${pageId}"]`);
            roots.forEach((el) => el.remove());

            return doc.documentElement.outerHTML;
        } catch (err) {
            console.warn("[PreviewEditor] failed to remove page from HTML", err);
            return rawHtml;
        }
    }

    return (
        <div
            ref={containerRef}
            tabIndex={-1}
            className="relative h-full w-full flex flex-col"
            style={{ backgroundColor: "var(--page-bg)" }}
        >
            {shouldRunPreviewTour && !hasCompletedPreviewTour && !previewTourDontShowAgain ? (
                <PreviewEditorTour
                    startToken={previewTourStartToken}
                    autoStart
                    onComplete={handlePreviewTourExit}
                    onDontShowAgain={handlePreviewTourDontShowAgain}
                />
            ) : null}

            <div className={`h-full w-full overflow-hidden ${isCompactLayout ? "flex flex-col" : "grid grid-rows-[1fr_auto]"}`}>

                {isCompactLayout && (
                    <div className="absolute inset-x-0 top-0 z-[30010] border-b border-neutral-200 bg-gray-50/95 px-3 py-2 backdrop-blur">
                        <div className="flex items-center gap-2">
                            <div className="min-w-0 flex-1">
                                <div className="truncate text-sm font-semibold text-neutral-900">
                                    {nameHint || "Preview editor"}
                                </div>
                                <div className="truncate text-[11px] text-neutral-500">
                                    {mobileTab === "preview"
                                        ? mode === "screenshot"
                                            ? "Reference view"
                                            : mode === "code"
                                                ? "Code preview"
                                                : `Live preview · ${device}`
                                        : `${mobilePanelTitle} panel`}
                                </div>
                            </div>

                            <button
                                type="button"
                                onClick={() => setMobileControlsOpen(true)}
                                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-300 bg-white text-neutral-700 shadow-sm transition hover:bg-neutral-50"
                                title="Controls"
                                aria-label="Controls"
                            >
                                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    if (deployLocked) {
                                        setShowDeployUpgradePaywall(true);
                                        return;
                                    }
                                    setExportPrompt(true);
                                }}
                                disabled={exporting}
                                data-tour-deploy
                                className={`inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-[#FF8D21] bg-[#FF8D21] px-3 text-sm font-semibold text-white shadow-md transition ${
                                    exporting
                                        ? "cursor-not-allowed opacity-60"
                                        : "hover:bg-[#e19d67]"
                                }`}
                                title="Deploy"
                                aria-label="Deploy"
                            >
                                <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Deploy</span>
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    if (dirty) setClosePrompt(true);
                                    else performClose("discard");
                                }}
                                disabled={closing || aiEditing}
                                aria-label="Close editor"
                                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neutral-300 bg-white text-neutral-700 shadow-sm transition ${
                                    closing
                                        ? "cursor-not-allowed opacity-60"
                                        : "hover:bg-neutral-50 hover:text-neutral-900"
                                }`}
                            >
                                <span className="block h-[18px] w-[18px]">
                                    <svg
                                        viewBox="0 0 24 24"
                                        className="h-full w-full"
                                        aria-hidden="true"
                                    >
                                        <path
                                            d="M6 6l12 12M18 6L6 18"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="1.8"
                                            strokeLinecap="round"
                                        />
                                    </svg>
                                </span>
                            </button>
                        </div>
                    </div>
                )}

                {/* V2 Badge moved to bottom right area */}

                {/* Portal toolbar buttons into AppBuilderEditor's top bar */}
                {typeof document !== "undefined" && (() => {
                    if (viewMode !== "custom" && viewMode !== "images") return null;
                    const portalTarget = document.getElementById("kloner-custom-toolbar-portal");
                    if (!portalTarget) return null;
                    const editableFiles = editableHtmlPaths ?? [];
                    const labelFromPath = (path: string) => {
                        const normalized = String(path || "")
                            .replace(/^\/+/, "")
                            .replace(/^public\//, "");
                        if (!normalized) return "index";
                        const withoutExt = normalized.replace(/\.html?$/i, "");
                        const withoutIndex = withoutExt.replace(/\/index$/i, "");
                        return withoutIndex || "index";
                    };
                    const labelFromRoute = (route: string) => {
                        const normalized = String(route || "").trim().toLowerCase();
                        if (!normalized || normalized === "single" || normalized === "/") return "home";
                        return normalized.replace(/^\//, "") || "home";
                    };

                    const routeEntries = (allPages || [])
                        .filter((page) => !archivedPageIds.includes(page.id))
                        .map((page) => ({ id: page.id, label: labelFromRoute(page.id) }));

                    const hasRouteEntries = routeEntries.length > 0;
                    const hasDropdown = hasRouteEntries ? routeEntries.length > 1 : editableFiles.length > 1;
                    const currentPageLabel = hasRouteEntries
                        ? labelFromRoute(activePageId || routeEntries[0]?.id || "")
                        : labelFromPath(currentHtmlPath || "");
                    return createPortal(
                        <div className="flex flex-wrap items-center gap-1.5 lg:gap-2">
                            {/* Page/file switcher */}
                            {hasRouteEntries || editableFiles.length > 0 ? (
                                <div className="shrink-0 flex items-center gap-1.5 lg:gap-2">
                                    <div className="relative" ref={pageDropdownRef} id="kloner-page-switcher">
                                        {hasDropdown ? (
                                            <button
                                                type="button"
                                                onClick={() => setIsPageDropdownOpen((prev) => !prev)}
                                                className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-neutral-800 shadow-sm transition hover:bg-neutral-50 lg:px-3 lg:text-xs"
                                                title={`Current page: ${currentPageLabel}`}
                                                aria-haspopup="menu"
                                                aria-expanded={isPageDropdownOpen}
                                            >
                                                <span className="max-w-[120px] truncate lowercase sm:max-w-[160px] lg:max-w-[180px]">{currentPageLabel}</span>
                                                <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${isPageDropdownOpen ? "rotate-180" : ""}`} />
                                            </button>
                                        ) : (
                                            <div className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-neutral-800 shadow-sm lg:px-3 lg:text-xs" title={`Current page: ${currentPageLabel}`}>
                                                <span className="max-w-[120px] truncate lowercase sm:max-w-[160px] lg:max-w-[180px]">{currentPageLabel}</span>
                                            </div>
                                        )}

                                        {hasDropdown && isPageDropdownOpen ? (
                                            <div className="absolute left-0 top-[calc(100%+0.5rem)] z-[22000] w-72 overflow-visible rounded-2xl border border-neutral-200 bg-white shadow-[0_18px_40px_rgba(15,23,42,0.12)]">
                                                <div className="max-h-64 overflow-y-auto py-1">
                                                    {hasRouteEntries
                                                        ? routeEntries.map((entry) => {
                                                            const isActive = entry.id === activePageId;
                                                            return (
                                                                <button
                                                                    key={entry.id}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        void handlePageSwitch(entry.id);
                                                                        setIsPageDropdownOpen(false);
                                                                    }}
                                                                    className={`flex w-full items-center justify-between px-4 py-2 text-left text-sm transition-colors hover:bg-orange-50 hover:text-[#FF8D21] ${
                                                                        isActive ? "bg-orange-50/70 text-[#FF8D21]" : "text-neutral-700"
                                                                    }`}
                                                                >
                                                                    <span className="truncate lowercase">{entry.label}</span>
                                                                    {isActive ? <span className="ml-3 shrink-0 h-2 w-2 rounded-full bg-[#FF8D21]" aria-hidden="true" /> : null}
                                                                </button>
                                                            );
                                                        })
                                                        : editableFiles.map((path) => {
                                                            const isActive = path === currentHtmlPath;
                                                            const label = labelFromPath(path);
                                                            return (
                                                                <button
                                                                    key={path}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        onSelectHtmlPath?.(path);
                                                                        setIsPageDropdownOpen(false);
                                                                    }}
                                                                    className={`flex w-full items-center justify-between px-4 py-2 text-left text-sm transition-colors hover:bg-orange-50 hover:text-[#FF8D21] ${
                                                                        isActive ? "bg-orange-50/70 text-[#FF8D21]" : "text-neutral-700"
                                                                    }`}
                                                                >
                                                                    <span className="truncate lowercase">{label}</span>
                                                                    {isActive ? <span className="ml-3 shrink-0 h-2 w-2 rounded-full bg-[#FF8D21]" aria-hidden="true" /> : null}
                                                                </button>
                                                            );
                                                        })}
                                                </div>
                                            </div>
                                        ) : null}
                                    </div>
                                    {/* {viewMode === "custom" ? ( */}
                                        {isDevCodeMode ? (
                                            <button
                                                type="button"
                                                onClick={handleTakePreviewTour}
                                                className="hidden items-center justify-center gap-2 whitespace-nowrap rounded-full border border-neutral-300 bg-white px-2.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 xl:inline-flex lg:px-3"
                                            >
                                                <span>Take tour</span>
                                            </button>
                                        ) : null}
                                    {/* ) : null} */}
                                </div>
                            ) : null}

                            {/* Device switcher */}
                            <div id="kloner-device-toggle" className="shrink-0 inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-1.5 py-1 shadow-md lg:px-2">
                                <button
                                    disabled={aiEditing}
                                    type="button"
                                    onClick={() => handleDeviceChange("desktop")}
                                    className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors lg:h-6 lg:w-6 ${
                                        device === "desktop" ? "bg-[#FF8D21] text-white" : "bg-white text-neutral-600 hover:bg-neutral-100"
                                    }`}
                                    title="Desktop"
                                >
                                    <Monitor className="h-3 w-3" />
                                </button>
                                <button
                                    disabled={aiEditing}
                                    type="button"
                                    onClick={() => handleDeviceChange("tablet")}
                                    className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors lg:h-6 lg:w-6 ${
                                        device === "tablet" ? "bg-[#FF8D21] text-white" : "bg-white text-neutral-600 hover:bg-neutral-100"
                                    }`}
                                    title="Tablet"
                                >
                                    <Tablet className="h-3 w-3" />
                                </button>
                                <button
                                    disabled={aiEditing}
                                    type="button"
                                    onClick={() => handleDeviceChange("mobile")}
                                    className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors lg:h-6 lg:w-6 ${
                                        device === "mobile" ? "bg-[#FF8D21] text-white" : "bg-white text-neutral-600 hover:bg-neutral-100"
                                    }`}
                                    title="Mobile"
                                >
                                    <Smartphone className="h-3 w-3" />
                                </button>
                            </div>
                        </div>,
                        portalTarget
                    );
                })()}


                {/* Scale wrapper: clips the oversized scaled child */}
                <div className={isCompactLayout ? "flex h-full flex-col" : "overflow-hidden h-full"}>
                <div
                    className={`relative ${isCompactLayout ? "flex h-full flex-col bg-white pt-[58px]" : "flex h-full min-h-0 flex-row rounded-xl bg-white/90 p-4 shadow-xl"}`}
                >

                    {/* LEFT SIDEBAR (consistent styling) */}
                    {showSidebarPanel && (
                        <motion.aside
                            id="kloner-style-sidebar"
                            className={`pointer-events-auto relative flex flex-col overflow-visible bg-white ${
                                isCompactLayout
                                    ? "relative z-20 h-full w-full bg-gray-50"
                                    : "-ml-4 z-40 h-full shrink-0 rounded-r-2xl border-r border-t border-neutral-200 shadow-xl"
                            }`}
                            initial={isCompactLayout ? { opacity: 0, y: 8 } : { x: -16, opacity: 0 }}
                            animate={
                                isCompactLayout
                                    ? { opacity: 1, y: 0 }
                                    : {
                                          opacity: 1,
                                          x: 0,
                                          width: isSidebarOpen
                                              ? PREVIEW_SIDEBAR_OPEN_WIDTH
                                              : PREVIEW_SIDEBAR_COLLAPSED_WIDTH,
                                      }
                            }
                            exit={isCompactLayout ? { opacity: 0, y: 8 } : { x: -16, opacity: 0 }}
                            transition={
                                isCompactLayout
                                    ? { duration: 0.18, ease: "easeOut" }
                                    : { duration: 0.5, ease: [0.22, 1, 0.36, 1] }
                            }
                            style={
                                isCompactLayout
                                    ? undefined
                                    : {
                                          width: isSidebarOpen
                                              ? PREVIEW_SIDEBAR_OPEN_WIDTH
                                              : PREVIEW_SIDEBAR_COLLAPSED_WIDTH,
                                      }
                            }
                        >
                            {!isCompactLayout && (
                                <button
                                    type="button"
                                    aria-label={isSidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
                                    title={isSidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
                                    onClick={() => setSidebarHidden((current) => !current)}
                                    className="absolute right-0 top-1/2 z-50 inline-flex h-10 w-10 translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-700 shadow-lg transition duration-300 ease-out hover:bg-neutral-50 hover:shadow-xl active:scale-95"
                                >
                                    <AnimatePresence mode="wait" initial={false}>
                                        {isSidebarOpen ? (
                                            <motion.span
                                                key="collapse"
                                                initial={{ opacity: 0, x: 8, rotate: -12 }}
                                                animate={{ opacity: 1, x: 0, rotate: 0 }}
                                                exit={{ opacity: 0, x: 8, rotate: -12 }}
                                                transition={{ duration: 0.18, ease: "easeOut" }}
                                                className="flex items-center justify-center"
                                            >
                                                <ChevronLeft className="h-4 w-4" />
                                            </motion.span>
                                        ) : (
                                            <motion.span
                                                key="expand"
                                                initial={{ opacity: 0, x: -8, rotate: 12 }}
                                                animate={{ opacity: 1, x: 0, rotate: 0 }}
                                                exit={{ opacity: 0, x: -8, rotate: 12 }}
                                                transition={{ duration: 0.18, ease: "easeOut" }}
                                                className="flex items-center justify-center"
                                            >
                                                <ChevronRight className="h-4 w-4" />
                                            </motion.span>
                                        )}
                                    </AnimatePresence>
                                </button>
                            )}

                            {/* Panel body */}
                            <div
                                className={`relative min-h-0 flex-1 overflow-y-auto px-2 py-5 ${
                                    isCompactLayout ? "pb-36" : "pb-44"
                                } ${!isCompactLayout && !isSidebarOpen ? "pointer-events-none select-none opacity-0" : "opacity-100"}`}
                                aria-hidden={!isCompactLayout && !isSidebarOpen}
                            >
                                {shouldLockPreviewPanels ? (
                                    <AccessLockBadge
                                        onClick={() => {}}
                                        label="Unlock"
                                        hint="Unlock editing"
                                        center
                                        className="rounded-[inherit]"
                                    />
                                ) : null}
                                <div className={shouldLockPreviewPanels ? "pointer-events-none select-none blur-[2px] opacity-50" : ""}>
                                {/* STYLE MODE BODY */}
                                {(isCompactLayout || isSidebarOpen) && !controlsCollapsed && sidePanelMode === "style" && (
                                    <>
                                        {mode === "preview" && (
                                            <div
                                                className="mt-1 text-[11px] leading-5"
                                                id="kloner-selection-style"
                                            >
                                                <div className="mb-3 flex items-center justify-between border-b border-neutral-200 pb-1.5">
                                                    <div className="text-[11px] font-semibold text-neutral-800">
                                                        {selectionMeta.has
                                                            ? selectionMeta.tagName || "Element"
                                                            : "Select element to style"}
                                                    </div>
                                                    <div className="text-xs font-medium text-neutral-500">
                                                        {device.toUpperCase()}
                                                    </div>
                                                </div>

                                                <div className="max-h-64 space-y-4 overflow-y-auto pr-1 text-[11px] leading-5 lg:max-h-none">
                                                    <div className="space-y-4">
                                                        <div className="text-[11px] font-medium text-neutral-800">
                                                            {themeColorSectionLabel}
                                                        </div>

                                                        <div>
                                                            <div className="mb-2 border-b border-neutral-200 pb-1">
                                                                <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                    <Palette className="h-4 w-4 text-neutral-500" />
                                                                    Text
                                                                </div>
                                                            </div>
                                                            <div className="mb-3 grid grid-cols-6 gap-2">
                                                                {activeThemeColors.map((c) => (
                                                                    <button
                                                                        key={`theme-text-${c}`}
                                                                        type="button"
                                                                        className="h-8 w-8 rounded border border-black/10 shadow-sm transition hover:scale-105 active:scale-95 disabled:opacity-40"
                                                                        style={{ background: c }}
                                                                        disabled={closing}
                                                                        onClick={() =>
                                                                            sendStyleCommand({
                                                                                kind: "textColor",
                                                                                value: c,
                                                                            })
                                                                        }
                                                                    />
                                                                ))}

                                                                <label
                                                                    className="relative inline-flex h-8 w-8 cursor-pointer items-center justify-center overflow-hidden rounded border border-black/10 shadow-sm"
                                                                    style={{
                                                                        background:
                                                                            "conic-gradient(from 180deg at 50% 50%, #ff3b30, #f6c693, #ffcc00, #34c759, #0a84ff, #5e5ce6, #bf5af2, #ff2d55, #ff3b30)",
                                                                    }}
                                                                    title="Pick custom text color"
                                                                >
                                                                    <Pipette className="h-3.5 w-3.5 text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]" />
                                                                    <input
                                                                        type="color"
                                                                        value={customTextColor}
                                                                        disabled={closing}
                                                                        onChange={(e) => {
                                                                            const value = e.target.value;
                                                                            setCustomTextColor(value);
                                                                            sendStyleCommand({
                                                                                kind: "textColor",
                                                                                value,
                                                                            });
                                                                        }}
                                                                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                                                                    />
                                                                </label>
                                                            </div>
                                                        </div>

                                                        <div>
                                                            <div className="mb-2 border-b border-neutral-200 pb-1">
                                                                <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                    <Palette className="h-4 w-4 text-neutral-500" />
                                                                    Background
                                                                </div>
                                                            </div>

                                                            <div className="mb-3 grid grid-cols-6 gap-2">
                                                                {activeThemeColors.map((c) => (
                                                                    <button
                                                                        key={`theme-bg-${c}`}
                                                                        type="button"
                                                                        className="h-8 w-8 rounded border border-black/10 shadow-sm transition hover:scale-105 active:scale-95 disabled:opacity-40"
                                                                        style={{ background: c }}
                                                                        disabled={closing}
                                                                        onClick={() =>
                                                                            sendStyleCommand({
                                                                                kind: "bgColor",
                                                                                value: c,
                                                                            })
                                                                        }
                                                                    />
                                                                ))}

                                                                <button
                                                                    key="transparent-bg"
                                                                    type="button"
                                                                    disabled={closing}
                                                                    onClick={() =>
                                                                        sendStyleCommand({
                                                                            kind: "bgColor",
                                                                            value: "transparent",
                                                                        })
                                                                    }
                                                                    className="inline-flex h-8 w-8 items-center justify-center rounded border border-dashed border-neutral-400 bg-white text-[10px] font-medium text-neutral-600 shadow-sm transition hover:bg-neutral-50 hover:scale-105 active:scale-95 disabled:opacity-40"
                                                                    title="Transparent"
                                                                >
                                                                    ⌀
                                                                </button>

                                                                <label
                                                                    className="relative inline-flex h-8 w-8 cursor-pointer items-center justify-center overflow-hidden rounded border border-black/10 shadow-sm"
                                                                    style={{
                                                                        background:
                                                                            "conic-gradient(from 180deg at 50% 50%, #ff3b30, #f6c693, #ffcc00, #34c759, #0a84ff, #5e5ce6, #bf5af2, #ff2d55, #ff3b30)",
                                                                    }}
                                                                    title="Pick custom background color"
                                                                >
                                                                    <Pipette className="h-3.5 w-3.5 text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]" />
                                                                    <input
                                                                        type="color"
                                                                        value={customBgColor}
                                                                        disabled={closing}
                                                                        onChange={(e) => {
                                                                            const value = e.target.value;
                                                                            setCustomBgColor(value);
                                                                            sendStyleCommand({
                                                                                kind: "bgColor",
                                                                                value,
                                                                            });
                                                                        }}
                                                                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                                                                    />
                                                                </label>
                                                            </div>
                                                        </div>
                                                    </div>

                                                    {/* Font */}
                                                    <div>
                                                        <div className="mb-3 border-b border-neutral-200 pb-1">
                                                            <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                <SlidersHorizontal className="h-4 w-4 text-neutral-500" />
                                                                Font
                                                            </div>
                                                        </div>
                                                        <select
                                                            className="w-full rounded border border-neutral-300 bg-white px-3 py-2 text-[11px] shadow-sm focus:outline-none focus:ring-1 focus:ring-neutral-400 disabled:opacity-50"
                                                            disabled={closing}
                                                            onChange={(e) => {
                                                                const opt = FONT_OPTIONS.find(
                                                                    (f) => f.id === e.target.value,
                                                                );
                                                                if (!opt) return;
                                                                sendStyleCommand({
                                                                    kind: "fontFamily",
                                                                    value: opt.css,
                                                                });
                                                            }}
                                                            defaultValue=""
                                                        >
                                                            <option value="" disabled>
                                                                Choose font
                                                            </option>
                                                            {FONT_OPTIONS.map((f) => (
                                                                <option
                                                                    key={f.id}
                                                                    value={f.id}
                                                                    style={{ fontFamily: f.css }}
                                                                >
                                                                    {f.label}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    </div>

                                                    {/* Size & headings */}
                                                    <div>
                                                        <div className="mb-3 border-b border-neutral-200 pb-1">
                                                            <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                <SlidersHorizontal className="h-4 w-4 text-neutral-500" />
                                                                Size
                                                            </div>
                                                        </div>
                                                        <div className="flex flex-wrap gap-2">
                                                            {FONT_SIZE_PRESETS.map((s) => (
                                                                <button
                                                                    key={s.id}
                                                                    type="button"
                                                                    className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                    disabled={closing}
                                                                    onClick={() =>
                                                                        sendStyleCommand({
                                                                            kind: "fontSizePx",
                                                                            value: s.px,
                                                                        })
                                                                    }
                                                                >
                                                                    {s.label}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>

                                                    {/* Text align */}
                                                    <div>
                                                        <div className="mb-3 border-b border-neutral-200 pb-1">
                                                            <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                <SlidersHorizontal className="h-4 w-4 text-neutral-500" />
                                                                Align
                                                            </div>
                                                        </div>
                                                        <div className="flex gap-2">
                                                            {[
                                                                { id: "left", label: "Left" },
                                                                { id: "center", label: "Center" },
                                                                { id: "right", label: "Right" },
                                                            ].map((a) => (
                                                                <button
                                                                    key={a.id}
                                                                    type="button"
                                                                    className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                    disabled={closing}
                                                                    onClick={() =>
                                                                        sendStyleCommand({
                                                                            kind: "align",
                                                                            value: a.id as "left" | "center" | "right",
                                                                        })
                                                                    }
                                                                >
                                                                    {a.label}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>

                                                    {/* Weight & transform */}
                                                    <div>
                                                        <div className="mb-3 border-b border-neutral-200 pb-1">
                                                            <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                <SlidersHorizontal className="h-4 w-4 text-neutral-500" />
                                                                Weight
                                                            </div>
                                                        </div>

                                                        <div className="flex flex-wrap gap-2">
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "weight",
                                                                        value: "300",
                                                                    })
                                                                }
                                                            >
                                                                Light
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "weight",
                                                                        value: "400",
                                                                    })
                                                                }
                                                            >
                                                                Regular
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "weight",
                                                                        value: "500",
                                                                    })
                                                                }
                                                            >
                                                                Medium
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "weight",
                                                                        value: "600",
                                                                    })
                                                                }
                                                            >
                                                                Semibold
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "weight",
                                                                        value: "700",
                                                                    })
                                                                }
                                                            >
                                                                Bold
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {/* Text transform */}
                                                    <div>
                                                        <div className="mb-3 border-b border-neutral-200 pb-1">
                                                            <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                <SlidersHorizontal className="h-4 w-4 text-neutral-500" />
                                                                Transform
                                                            </div>
                                                        </div>
                                                        <div className="flex gap-2">
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "transform",
                                                                        value: "uppercase",
                                                                    })
                                                                }
                                                            >
                                                                UPPER
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "transform",
                                                                        value: "none",
                                                                    })
                                                                }
                                                            >
                                                                Normal
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {/* Spacing */}
                                                    <div>
                                                        <div className="mb-3 border-b border-neutral-200 pb-1">
                                                            <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                <SlidersHorizontal className="h-4 w-4 text-neutral-500" />
                                                                Spacing
                                                            </div>
                                                        </div>
                                                        <div className="flex gap-2">
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "letterSpacing",
                                                                        value: "-0.02em",
                                                                    })
                                                                }
                                                            >
                                                                Tight
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "letterSpacing",
                                                                        value: "0",
                                                                    })
                                                                }
                                                            >
                                                                Normal
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "letterSpacing",
                                                                        value: "0.08em",
                                                                    })
                                                                }
                                                            >
                                                                Wide
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {false && (<>
                                                    {/* Layout */}
                                                    <div>
                                                        <div className="mb-3 border-b border-neutral-200 pb-1">
                                                            <div className="inline-flex items-center gap-2 text-[11px] font-semibold text-neutral-800">
                                                                <SlidersHorizontal className="h-4 w-4 text-neutral-500" />
                                                                Layout
                                                            </div>
                                                        </div>
                                                        <div className="flex gap-2">
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "blockAlign",
                                                                        value: "left",
                                                                    })
                                                                }
                                                            >
                                                                Left
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "blockAlign",
                                                                        value: "center",
                                                                    })
                                                                }
                                                            >
                                                                Center
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="rounded-md border border-neutral-300 bg-white px-2 py-1 text-[10px] font-medium shadow-sm transition hover:bg-neutral-50 active:scale-[.98] disabled:opacity-40"
                                                                disabled={closing}
                                                                onClick={() =>
                                                                    sendStyleCommand({
                                                                        kind: "blockAlign",
                                                                        value: "right",
                                                                    })
                                                                }
                                                            >
                                                                Right
                                                            </button>
                                                        </div>
                                                    </div>
                                                    </>)}
                                                </div>
                                            </div>
                                        )}



                                        {/* Screenshot mode hint (still lives under style panel) */}
                                        {isDevCodeMode && mode === "screenshot" && (
                                            <div className="mt-4 text-[12px] text-slate-600">
                                                Edit in Preview, apply with &quot;Apply changes&quot;.
                                            </div>
                                        )}
                                    </>
                                )}

                                {/* CODE MODE BODY – separate branch */}
                                {(isCompactLayout || isSidebarOpen) && isDevCodeMode && sidePanelMode === "code" && (
                                    <div className="space-y-3">
                                        <div className="flex items-center justify-between">
                                            <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500">HTML Code</div>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    try {
                                                        await navigator.clipboard.writeText(htmlDraft);
                                                    } catch {
                                                        const el = document.createElement('textarea');
                                                        el.value = htmlDraft;
                                                        document.body.appendChild(el);
                                                        el.select();
                                                        document.execCommand('copy');
                                                        document.body.removeChild(el);
                                                    }
                                                }}
                                                className="inline-flex items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 shadow-sm transition hover:bg-neutral-50 active:scale-95"
                                            >
                                                Copy HTML
                                            </button>
                                        </div>
                                        <div className="min-h-0 flex-1">
                                            <textarea
                                                className="h-[60vh] w-full resize-none rounded-xl border border-neutral-200 bg-white p-4 font-mono text-sm leading-6 text-neutral-900 shadow-sm outline-none placeholder:text-neutral-400 focus:border-[#FF8D21] focus:ring-2 focus:ring-[#FF8D21]/20 disabled:opacity-60"
                                                value={htmlDraft}
                                                onChange={(e) => setHtmlDraft(e.target.value)}
                                                spellCheck={false}
                                                disabled={closing}
                                                placeholder="Enter your HTML code here..."
                                            />
                                        </div>
                                    </div>
                                )}

                                {(isCompactLayout || isSidebarOpen) && sidePanelMode === "ai-library" && (
                                    <div className="relative">
                                        <div className={shouldLockImagesTab ? "pointer-events-none select-none blur-[2px] opacity-50" : ""}>
                                            <AiImageLibraryPanel
                                                iframeRef={iframeRef}
                                                user={user}
                                                renderId={draftId ?? null}
                                                selectionMeta={selectionMeta}
                                                isVercelConnected={Boolean(isVercelConnected)}
                                                onConnectVercel={onConnectVercel}
                                                hasVercelProject={hasVercelProject}
                                                onPrepareVercelProject={onPrepareVercelProject}
                                            />
                                        </div>
                                        {shouldLockImagesTab ? (
                                            <AccessLockBadge
                                                onClick={() => {}}
                                                label="Unlock"
                                                hint="Unlock editing"
                                                center
                                                className="rounded-[inherit]"
                                            />
                                        ) : null}
                                    </div>
                                )}

                                {(isCompactLayout || isSidebarOpen) && sidePanelMode === "meta" && (
                                    <MetaSettings
                                        key={currentPageKey}
                                        draftId={draftId}
                                        meta={currentSeoMeta}
                                        uploadFileToUserBlob={uploadFileToUserBlob as any}
                                        onSaveMeta={handleSaveMetaForCurrentPage}
                                    />
                                )}
                                </div>

                            </div>
                        </motion.aside>
                    )}



                    {/* Right / canvas */}
                    {showCanvasPanel && (
                    <section
                        className={`relative flex flex-col ${isCompactLayout ? "min-h-0 flex-1 pb-32" : "max-lg:order-1"}`}
                        style={isCompactLayout ? undefined : {
                            transform: `scale(${effectiveUiScale})`,
                            transformOrigin: "top left",
                            width: `${100 / effectiveUiScale}%`,
                            height: `${100 / effectiveUiScale}%`,
                        }}
                    >
                        {mode === "preview" && draftId && (
                            <div
                                className="max-h-72 overflow-auto"
                                id="kloner-ai-edit-panel"
                            >

                            </div>
                        )}


                        {showSaveNudge && (
                            <div className="pointer-events-none fixed inset-x-0 top-4 z-[2147483647] flex justify-center px-3">
                                <div className="rounded-full bg-emerald-600 px-4 py-2 text-sm text-white shadow-lg">
                                    This is a one-time friendly reminder to save or apply your changes as you edit, so you don’t lose them.
                                </div>
                            </div>
                        )}

                        {allPages && allPages.length > 0 && (
                            <div
                                className={
                                    isCompactLayout
                                        ? "mt-3 overflow-x-auto px-3"
                                        : "mt-20"
                                }
                            >
                                <div
                                    className={
                                        isCompactLayout
                                            ? "inline-flex min-w-max"
                                            : "flex justify-center"
                                    }
                                >
                                    <div
                                        id="kloner-page-switcher"
                                        className="inline-flex items-center gap-2 rounded-full border border-neutral-200 bg-white/90/80 px-2 py-1 shadow-sm"
                                    >
                                        <button
                                            type="button"
                                            onClick={() => setShowPageLayers((open) => !open)}
                                            className="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-100"
                                        >
                                            <svg
                                                xmlns="http://www.w3.org/2000/svg"
                                                viewBox="0 0 20 20"
                                                fill="currentColor"
                                                className="h-4 w-4"
                                            >
                                                <path d="M10 2L2 6l8 4 8-4-8-4z" />
                                                <path d="M2 10l8 4 8-4" />
                                                <path d="M2 14l8 4 8-4" />
                                            </svg>
                                            <span>Pages</span>
                                        </button>

                                        <div className="inline-flex items-center gap-2">
                                            {allPages.map((p) => {
                                                const isActive = p.id === activePageId;
                                                const isArchived = archivedPageIds.includes(p.id);

                                                const baseClasses =
                                                    "px-3 py-2 rounded-full text-xs font-semibold transition-colors flex items-center gap-2 border";
                                                const stateClasses = isArchived
                                                    ? "bg-neutral-100 text-neutral-400 border-neutral-200/80 opacity-70 cursor-default"
                                                    : isActive
                                                        ? "bg-accent text-white border-transparent"
                                                        : "bg-white/90 text-neutral-700 hover:bg-neutral-100 border-neutral-200";

                                                return (
                                                    <motion.div
                                                        key={p.id}
                                                        layout
                                                        initial={{ opacity: 0, scale: 0.9, y: 2 }}
                                                        animate={{ opacity: 1, scale: 1, y: 0 }}
                                                        exit={{ opacity: 0, scale: 0.9, y: 2 }}
                                                        className="inline-flex flex-col items-center"
                                                    >
                                                        <motion.button
                                                            type="button"
                                                            onClick={() => {
                                                                if (!isArchived) handlePageSwitch(p.id);
                                                            }}
                                                            whileHover={!isArchived ? { scale: 1.03, y: -1 } : undefined}
                                                            whileTap={!isArchived ? { scale: 0.97 } : undefined}
                                                            className={[baseClasses, stateClasses].join(" ")}
                                                        >
                                                            <span>{p.id}</span>

                                                            {!isArchived && (
                                                                <a
                                                                    type="button"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        archivePage(p.id);
                                                                    }}
                                                                    title="Archive page"
                                                                    className={[
                                                                        "flex h-5 w-5 items-center justify-center rounded-full transition",
                                                                        isActive
                                                                            ? "bg-white/90/20 text-white hover:bg-white/90/30"
                                                                            : "bg-neutral-200 text-neutral-700 hover:bg-neutral-300",
                                                                    ].join(" ")}
                                                                >
                                                                    <svg
                                                                        xmlns="http://www.w3.org/2000/svg"
                                                                        viewBox="0 0 20 20"
                                                                        fill="currentColor"
                                                                        className="h-5 w-5"
                                                                    >
                                                                        <path d="M5 3a2 2 0 00-2 2v4h2V5h10v4h2V5a2 2 0 00-2-2H5z" />
                                                                        <path d="M3 11v4a2 2 0 002 2h10a2 2 0 002-2v-4h-3a3 3 0 01-6 0H3z" />
                                                                    </svg>
                                                                </a>
                                                            )}
                                                        </motion.button>

                                                        {isArchived && (
                                                            <button
                                                                type="button"
                                                                onClick={() => restorePage(p.id)}
                                                                className="mt-1 text-[13px] font-medium text-green-600 hover:text-green-700"
                                                            >
                                                                Restore
                                                            </button>
                                                        )}
                                                    </motion.div>
                                                );
                                            })}

                                            {/* ADD PAGE BUTTON (always visible) */}
                                            <motion.button
                                                type="button"
                                                onClick={openNewPageModal}
                                                whileHover={{ scale: 1.04, y: -1 }}
                                                whileTap={{ scale: 0.98 }}
                                                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-neutral-200 bg-white/90 text-neutral-900 shadow-sm hover:bg-neutral-100"
                                                title="Add new page"
                                            >
                                                <svg
                                                    xmlns="http://www.w3.org/2000/svg"
                                                    viewBox="0 0 20 20"
                                                    fill="currentColor"
                                                    className="h-4 w-4"
                                                >
                                                    <path
                                                        fillRule="evenodd"
                                                        d="M10 4a.75.75 0 01.75.75v4.5h4.5a.75.75 0 010 1.5h-4.5v4.5a.75.75 0 01-1.5 0v-4.5h-4.5a.75.75 0 010-1.5h4.5v-4.5A.75.75 0 0110 4z"
                                                        clipRule="evenodd"
                                                    />
                                                </svg>
                                            </motion.button>
                                        </div>
                                    </div>
                                </div>

                                {/* MODAL */}
                                <AnimatePresence>
                                    {showNewPageModal && (
                                        <motion.div
                                            key="new-page-modal"
                                            initial={{ opacity: 0 }}
                                            animate={{ opacity: 1 }}
                                            exit={{ opacity: 0 }}
                                            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 p-4"
                                            onMouseDown={(e) => {
                                                if (e.target === e.currentTarget) closeNewPageModal();
                                            }}
                                        >
                                            <motion.div
                                                initial={{ opacity: 0, y: 10, scale: 0.98 }}
                                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                                exit={{ opacity: 0, y: 10, scale: 0.98 }}
                                                transition={{ duration: 0.18, ease: "easeOut" }}
                                                className="w-full max-w-md rounded-2xl border border-neutral-200 bg-white shadow-2xl"
                                            >
                                                <div className="flex items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4">
                                                    <div className="space-y-1">
                                                        <div className="text-sm font-semibold text-neutral-900">
                                                            Add a new page
                                                        </div>
                                                        <div className="text-xs text-neutral-600">
                                                            Generates a new page only. Existing pages remain unchanged.
                                                        </div>
                                                    </div>

                                                    <button
                                                        type="button"
                                                        onClick={closeNewPageModal}
                                                        className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-neutral-100 hover:bg-neutral-200"
                                                        title="Close"
                                                        disabled={creatingPage}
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

                                                <div className="space-y-4 px-5 py-4">
                                                    <div className="space-y-2">
                                                        <label className="text-xs font-semibold text-neutral-700">Link URL</label>


                                                        {/* slug input with fixed "/" prefix */}
                                                        <div
                                                            className={[
                                                                "flex items-center overflow-hidden rounded-xl border bg-white",
                                                                newPageUrlErr
                                                                    ? "border-red-300 focus-within:border-red-400"
                                                                    : "border-neutral-200 focus-within:border-neutral-300",
                                                            ].join(" ")}
                                                        >
                                                            <div className="select-none px-3 py-2 text-sm text-neutral-400">/</div>

                                                            <input
                                                                value={newPageUrl}
                                                                onChange={(e) => {
                                                                    setCreatePageErr(null);
                                                                    setNewPageUrl(e.target.value);
                                                                }}
                                                                placeholder="pricing or blog/guides"
                                                                className="w-full bg-transparent px-0 py-2 pr-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400"
                                                                disabled={creatingPage || aiEditing}
                                                                inputMode="text"
                                                                autoCapitalize="none"
                                                                autoCorrect="off"
                                                                spellCheck={false}
                                                            />
                                                        </div>

                                                        {/* instant validation feedback */}
                                                        {newPageUrlErr ? (
                                                            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">
                                                                {newPageUrlErr}
                                                            </div>
                                                        ) : (
                                                            <div className="text-[13px] text-neutral-500">
                                                                Examples: pricing, about, blog/guides
                                                            </div>
                                                        )}


                                                        <div className="text-[13px] text-neutral-500">
                                                            Example: pricing, about, services (only a-z, 0-9, and -)
                                                        </div>
                                                    </div>

                                                    <div className="space-y-2">
                                                        <label className="text-xs font-semibold text-neutral-700">Describe your new page</label>
                                                        <textarea
                                                            value={newPagePrompt}
                                                            onChange={(e) => {
                                                                setCreatePageErr(null);
                                                                setNewPagePrompt(e.target.value);
                                                            }}
                                                            placeholder="Describe your new page"
                                                            rows={4}
                                                            className="w-full resize-none rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-300"
                                                            disabled={creatingPage || aiEditing}
                                                        />
                                                    </div>

                                                    {createPageErr && (
                                                        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                                                            {createPageErr}
                                                        </div>
                                                    )}

                                                    <div className="flex items-center justify-end gap-2 pt-1">
                                                        <button
                                                            type="button"
                                                            onClick={closeNewPageModal}
                                                            className="rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-60"
                                                            disabled={creatingPage || aiEditing}
                                                        >
                                                            Cancel
                                                        </button>

                                                        {isDevCodeMode && (
                                                            <button
                                                                type="button"
                                                                onClick={async () => {
                                                                    if (creatingPage || aiEditing) return;
                                                                    setShowNewPageModal(false);
                                                                    setAiEditing(true);
                                                                    try {
                                                                        await createNewPageWithAi();
                                                                    } finally {
                                                                        setAiEditing(false);
                                                                    }
                                                                }}
                                                                disabled={creatingPage || aiEditing}
                                                                className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white hover:brightness-95 disabled:opacity-60"
                                                            >
                                                                {creatingPage || aiEditing ? "Creating…" : "Create page"}
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            </motion.div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        )}


                        {(mode === "preview" || (isDevCodeMode && mode === "code")) && (
                            <div
                                ref={iframeWrapperRef}
                                className={
                                    isPreviewFullscreen
                                        ? "flex-1 min-h-0 flex flex-col overflow-hidden"
                                        : isCompactLayout
                                            ? "flex-1 overflow-auto px-3 pb-6 pt-3"
                                            : "flex-1 p-3 sm:p-6"
                                }
                            >
                                <div className="mb-3 flex items-center justify-center">
                                    <div className="relative inline-flex items-center gap-2">
                                        <div className="inline-flex items-center gap-2 rounded-xl border border-neutral-200 bg-white/95 p-1 shadow-sm">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const api = getPreviewIframeApi();
                                                    if (api?.undo) api.undo();
                                                }}
                                                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-white hover:brightness-95"
                                                aria-label="Undo"
                                            >
                                                <Undo2 className="h-4 w-4" />
                                                <span>Undo</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const api = getPreviewIframeApi();
                                                    if (api?.redo) api.redo();
                                                }}
                                                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-white hover:brightness-95"
                                                aria-label="Redo"
                                            >
                                                <Redo2 className="h-4 w-4" />
                                                <span>Redo</span>
                                            </button>
                                        </div>

                                        <div className="relative hidden lg:block">
                                            <button
                                                type="button"
                                                id="kloner-history-button"
                                                onClick={() => setHistoryOpen((current) => !current)}
                                                className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-200 bg-white/95 px-3 py-2 text-sm font-semibold text-neutral-700 shadow-sm hover:bg-neutral-100 hover:text-neutral-900"
                                                title="Show edit history"
                                                aria-expanded={historyOpen}
                                                aria-controls="kloner-history"
                                            >
                                                {historyOpen ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                                                <span>History</span>
                                            </button>

                                            {historyOpen ? (
                                                <div
                                                    id="kloner-history"
                                                    className="absolute right-0 top-full z-[80] mt-2 w-72 max-h-[70vh]"
                                                >
                                                    <div className="flex flex-col rounded-lg border border-neutral-200 bg-white/95 shadow-lg">
                                                        <div className="flex items-center justify-between border-b border-neutral-200 px-3 py-2">
                                                            <span className="text-[13px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                                                                History
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => setHistoryOpen(false)}
                                                                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white/90 text-neutral-500 shadow-sm hover:bg-neutral-100 hover:text-neutral-800"
                                                                title="Hide history"
                                                            >
                                                                <EyeOff className="h-4 w-4" />
                                                                <span className="sr-only">Hide history</span>
                                                            </button>
                                                        </div>

                                                        <div className="min-h-0 flex-1 overflow-y-auto bg-white p-2">
                                                            <HistoryPanel
                                                                snapshots={mergedHistory}
                                                                onRestore={handleRestoreSnapshot}
                                                                activeId={activeHistoryId}
                                                                onDelete={deleteHistoryItem}
                                                                onClearAll={clearHistory}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            ) : null}
                                        </div>
                                    </div>
                                </div>
                                <AnimatePresence mode="wait">
                                    <motion.div
                                        drag
                                        dragControls={previewDragControls}
                                        dragListener={false}
                                        dragMomentum={false}
                                        dragElastic={0}
                                        className={
                                            isPreviewFullscreen
                                                ? "flex-1 min-h-0 flex items-stretch justify-end"
                                                : 'mx-auto'
                                        }
                                        style={
                                            isPreviewFullscreen
                                                ? { width: "100%", minWidth: 320, maxWidth: "100%" }
                                                : { width: devicePx, minWidth: 320, maxWidth: "100%" }
                                        }
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, y: -6 }}
                                        transition={{ duration: 0.22 }}
                                    >
                                        {device === "desktop" && (
                                            <div
                                                className="flex-1 min-h-0 rounded-xl border border-neutral-800 bg-neutral-950/90 shadow-xl overflow-hidden flex flex-col"
                                                id="kloner-home">
                                                <div
                                                    className="flex cursor-move items-center gap-2 px-4 py-2 border-b border-neutral-800 bg-neutral-900/90"
                                                    onPointerDown={(e) => {
                                                        if (e.button !== 0 || e.buttons !== 1) return;
                                                        e.preventDefault();
                                                        setIsDraggingPreview(true);
                                                        previewDragControls.start(e);
                                                    }}
                                                >
                                                    <div className="flex gap-1.5">
                                                        <span className="h-2.5 w-2.5 rounded-full bg-red-500" />
                                                        <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                                                        <span className="h-2.5 w-2.5 rounded-full bg-green-500" />
                                                    </div>

                                                    <div className="mx-auto h-6 max-w-xs flex-1 rounded-full bg-neutral-800/90 text-[12px] text-neutral-400 px-3 flex items-center">
                                                        preview.kloner
                                                    </div>
                                                    <div id="kloner-quick-undo" className="flex items-center gap-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={togglePreviewFullscreen}
                                                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/80 transition"
                                                            aria-label={isPreviewFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                                                        >
                                                            {isPreviewFullscreen ? (
                                                                <Minimize2 className="h-5 w-5" />
                                                            ) : (
                                                                <Maximize2 className="h-5 w-5" />
                                                            )}
                                                        </button>
                                                    </div>
                                                </div>

                                                <div
                                                    className="relative bg-white/90 flex-2 min-h-0 overflow-auto"
                                                    style={{ pointerEvents: isDraggingPreview ? "none" : "auto" }}
                                                >
                                                    <div className={previewHydrationSurfaceClassName}>
                                                        {iframeNode}
                                                    </div>
                                                    {filesHydrationLoader}
                                                </div>
                                            </div>
                                        )}

                                        {device === "tablet" && (
                                            <div
                                                onPointerDown={(e) => {
                                                    if (e.button !== 0 || e.buttons !== 1) return;
                                                    e.preventDefault();
                                                    setIsDraggingPreview(true);
                                                    previewDragControls.start(e);
                                                }}
                                                className="mx-auto cursor-move ounded-[28px] border rounded-[36px] border-neutral-700 bg-neutral-950/90 px-4 pt-4 pb-6 shadow-xl"
                                            >
                                                <div className="flex items-center justify-end gap-1.5">
                                                </div>
                                                <div className="mx-auto mb-2 h-1.5 w-20 rounded-full bg-neutral-700" />
                                                <div
                                                    className="relative overflow-hidden rounded-[20px]"
                                                    style={{ pointerEvents: isDraggingPreview ? "none" : "auto" }}
                                                >
                                                    <div className={previewHydrationSurfaceClassName}>
                                                        {iframeNode}
                                                    </div>
                                                    {filesHydrationLoader}
                                                </div>
                                            </div>
                                        )}

                                        {device === "mobile" && (
                                            <div
                                                onPointerDown={(e) => {
                                                    if (e.button !== 0 || e.buttons !== 1) return;
                                                    e.preventDefault();
                                                    setIsDraggingPreview(true);
                                                    previewDragControls.start(e);
                                                }}
                                                className="cursor-move mx-auto w-[380px] sm:w-[460px] max-w-full rounded-[36px] border border-neutral-800 bg-neutral-950/90 px-3 pt-4 pb-5 shadow-xl"
                                            >
                                                <div className="flex items-center justify-end gap-1.5">
                                                    {/* UNDO
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const api = getPreviewIframeApi();
                                                            if (api?.undo) api.undo();
                                                        }}
                                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/80 transition"
                                                        aria-label="Undo"
                                                    >
                                                        <Undo2 className="h-5 w-5" />
                                                    </button>

                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            const api = getPreviewIframeApi();
                                                            if (api?.redo) api.redo();
                                                        }}
                                                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/80 transition"
                                                        aria-label="Redo"
                                                    >
                                                        <Redo2 className="h-5 w-5" />
                                                    </button> */}
                                                </div>
                                                <div className="mx-auto mb-3 h-2 w-24 rounded-full bg-neutral-700" />
                                                <div
                                                    className="relative overflow-hidden rounded-[28px]"
                                                    style={{ pointerEvents: isDraggingPreview ? "none" : "auto" }}
                                                >
                                                    <div className={previewHydrationSurfaceClassName}>
                                                        {iframeNode}
                                                    </div>
                                                    {filesHydrationLoader}
                                                </div>
                                                <div className="mx-auto mt-3 h-7 w-24 rounded-full border border-neutral-700" />
                                            </div>
                                        )}


                                    </motion.div>
                                </AnimatePresence>
                            </div>
                        )}


                        <MiniToolbar
                            iframeRef={iframeRef}
                            wrapperRef={iframeWrapperRef}
                            selectionMeta={selectionMeta}
                            uiScale={uiScale}
                            aiEditing={aiEditing}
                            onAiEditRequest={runAiEditFromMiniToolbar}
                        />
                        {mode === "screenshot" && (
                            <div className={`flex-1 overflow-auto ${isCompactLayout ? "px-3 pb-36 pt-3" : "p-6"}`}>
                                <div
                                    className="mx-auto"
                                    style={{ width: devicePx, minWidth: 320 }}
                                >
                                    {activeSourceImage ? (
                                        <Image
                                            src={activeSourceImage}
                                            alt="Reference"
                                            width={1200}
                                            height={800}
                                            className="w-full h-auto rounded border bg-white/90"
                                        />
                                    ) : (
                                        <div className="h-[60vh] grid place-items-center text-slate-500 text-md">
                                            No reference screenshot
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {closing && (
                            <div className="absolute inset-0 bg-white/90/80 grid place-items-center">
                                <div className="flex items-center gap-3 rounded border px-3 py-2 bg-white/90 text-md text-neutral-800">
                                    <Spinner /> Saving & closing…
                                </div>
                            </div>
                        )}

                        {/* Mobile footer actions */}
                        {isCompactLayout && (
                        <div className="fixed bottom-0 left-0 right-0 z-[105] bg-white/95 px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3 shadow-[0_-6px_16px_rgba(15,23,42,0.14)]">
                            <div role="tablist" aria-label="Preview editor tabs" className="mb-3 grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={mobileTab === "preview"}
                                    onClick={() => {
                                        setMobileTab("preview");
                                        setMobileControlsOpen(false);
                                    }}
                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-4 py-2.5 text-sm font-semibold transition-colors ${
                                        mobileTab === "preview"
                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                            : "border-neutral-300 bg-white text-neutral-800"
                                    }`}
                                >
                                    <Monitor className="h-4 w-4" />
                                    <span>Preview</span>
                                </button>
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={mobileTab === "panel"}
                                    onClick={() => {
                                        setMobileTab("panel");
                                        setSidebarHidden(false);
                                        setMobileControlsOpen(false);
                                    }}
                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-4 py-2.5 text-sm font-semibold transition-colors ${
                                        mobileTab === "panel"
                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                            : "border-neutral-300 bg-white text-neutral-800"
                                    }`}
                                >
                                    <MessageSquare className="h-4 w-4" />
                                    <span>Agent</span>
                                </button>
                            </div>

                            <div className="flex flex-inline gap-2" id="kloner-save-changes-mobile">
                                <motion.button
                                    whileHover={{ y: -0.5 }}
                                    whileTap={{ scale: 0.99 }}
                                    onClick={() => doSave({ persistToSource: true })}
                                    disabled={closing || savingDraft || applyingPreview || exporting || !dirty}
                                    aria-busy={applyingPreview}
                                    className={`w-full rounded-md px-3 py-3 text-lg font-semibold transition focus:outline-none focus:ring-2 focus:ring-neutral-300 disabled:opacity-60 ${dirty
                                        ? "bg-green-600 text-white hover:bg-green-700"
                                        : "bg-green-50 text-green-700"
                                        }`}
                                    title="Apply current draft to the live preview"
                                    type="button"
                                >
                                    {applyingPreview
                                        ? "Updating preview…"
                                        : dirty
                                            ? "Apply"
                                            : "Saved"}
                                </motion.button>

                                <button
                                    onClick={() => {
                                        if (dirty) setClosePrompt(true);
                                        else performClose("discard");
                                    }}
                                    disabled={closing}
                                    type="button"
                                    className={`w-full rounded-md px-3 py-3 text-lg font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-neutral-300 active:scale-[.99] ${closing
                                        ? "cursor-not-allowed bg-accent text-white opacity-80"
                                        : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                                        }`}
                                >
                                    Close
                                </button>
                            </div>
                        </div>
                        )}


                        {isCompactLayout && mobileControlsOpen && (
                            <div
                                className="fixed inset-0 z-[106] flex items-end bg-black/40 backdrop-blur-[1px]"
                                role="dialog"
                                aria-modal="true"
                                aria-label="Preview editor controls"
                                onClick={() => setMobileControlsOpen(false)}
                            >
                                <div
                                    className="w-full rounded-t-2xl border border-neutral-200 bg-white shadow-2xl"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <div className="flex items-center justify-between border-b border-neutral-200 p-4">
                                        <div>
                                            <div className="font-semibold text-neutral-900">Controls</div>
                                            <div className="text-[11px] text-neutral-600">Preview editor</div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setMobileControlsOpen(false)}
                                            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-neutral-300 bg-white text-neutral-700"
                                            title="Close controls"
                                            aria-label="Close controls"
                                        >
                                            <span className="block h-[18px] w-[18px]">
                                                <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
                                                    <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                                                </svg>
                                            </span>
                                        </button>
                                    </div>

                                    <div className="space-y-4 p-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
                                        <div>
                                            <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">View</div>
                                            <div className="grid grid-cols-2 gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setMobileControlsOpen(false);
                                                        setMobileTab("preview");
                                                        handleModeClick("preview");
                                                    }}
                                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-4 py-2.5 text-sm font-semibold ${
                                                        mode === "preview"
                                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                                            : "border-neutral-300 bg-white text-neutral-800"
                                                    }`}
                                                >
                                                    <Eye className="h-4 w-4" />
                                                    <span>Preview</span>
                                                </button>
                                            </div>
                                        </div>

                                        <div>
                                            <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">Panel</div>
                                            <div className="grid grid-cols-2 gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => openSidePanelMode("style")}
                                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-4 py-2.5 text-sm font-semibold ${
                                                        sidePanelMode === "style"
                                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                                            : "border-neutral-300 bg-white text-neutral-800"
                                                    }`}
                                                >
                                                    <Palette className="h-4 w-4" />
                                                    <span>Styles</span>
                                                </button>

                                                <button
                                                    type="button"
                                                    onClick={() => openSidePanelMode("ai-library")}
                                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-4 py-2.5 text-sm font-semibold ${
                                                        sidePanelMode === "ai-library"
                                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                                            : "border-neutral-300 bg-white text-neutral-800"
                                                    } ${shouldLockImagesTab ? "opacity-70" : ""}`}
                                                    title={shouldLockImagesTab ? "Images are available on Pro and Agency plans" : "Images"}
                                                >
                                                    <Images className="h-4 w-4" />
                                                    <span>Images</span>
                                                    {shouldLockImagesTab ? (
                                                        <span className="inline-flex items-center rounded-full border border-neutral-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
                                                            Pro
                                                        </span>
                                                    ) : null}
                                                </button>
                                            </div>
                                        </div>

                                        <div>
                                            <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500">Device</div>
                                            <div className="grid grid-cols-3 gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        handleDeviceChange("desktop");
                                                        setMobileControlsOpen(false);
                                                    }}
                                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-3 py-2.5 text-sm font-semibold ${
                                                        device === "desktop"
                                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                                            : "border-neutral-300 bg-white text-neutral-800"
                                                    }`}
                                                >
                                                    <Monitor className="h-4 w-4" />
                                                    <span>Desktop</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        handleDeviceChange("tablet");
                                                        setMobileControlsOpen(false);
                                                    }}
                                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-3 py-2.5 text-sm font-semibold ${
                                                        device === "tablet"
                                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                                            : "border-neutral-300 bg-white text-neutral-800"
                                                    }`}
                                                >
                                                    <Tablet className="h-4 w-4" />
                                                    <span>Tablet</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        handleDeviceChange("mobile");
                                                        setMobileControlsOpen(false);
                                                    }}
                                                    className={`inline-flex items-center justify-center gap-2 rounded-full border px-3 py-2.5 text-sm font-semibold ${
                                                        device === "mobile"
                                                            ? "border-[#FF8D21] bg-[#FF8D21] text-white"
                                                            : "border-neutral-300 bg-white text-neutral-800"
                                                    }`}
                                                >
                                                    <Smartphone className="h-4 w-4" />
                                                    <span>Mobile</span>
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {exporting && !closing && (
                            <div className="absolute inset-0 z-[95] bg-white/90/80 backdrop-blur-[2px] grid place-items-center pointer-events-auto">
                                <div className="flex items-center gap-3 rounded border px-3 py-2 bg-white/90 text-md text-neutral-800 shadow-md">
                                    <Spinner />
                                    <span>Exporting changes…</span>
                                </div>
                            </div>
                        )}

                        {aiEditing && !closing && (
                            <div className="absolute inset-0 z-[95] backdrop-blur-[2px] grid place-items-center pointer-events-auto">
                                {/* accent border wrapper */}
                                <div
                                    className="inline-flex rounded-2xl p-[3px] shadow-sm"
                                    style={{
                                        // use ONLY your accent (and tints) for the moving border
                                        backgroundImage: "linear-gradient(90deg, rgba(255,141,33,0.35), rgba(255,141,33,0.85), rgba(255,141,33,0.35))",
                                        backgroundSize: "220% 220%",
                                        animation: "kloner-accent-move 2.8s linear infinite",
                                    }}
                                >
                                    {/* inner content */}
                                    <div className="flex items-center gap-2.5 rounded-2xl bg-white px-3.5 py-1.5 text-[15px] text-neutral-900 shadow-[0_10px_30px_rgba(0,0,0,0.10)] ring-[0.5] ring-black/5 backdrop-blur">
                                        <span
                                            className="bg-clip-text text-transparent font-normal tracking-tight"
                                            style={{
                                                backgroundImage:
                                                    "linear-gradient(90deg, rgba(255,141,33,0.6), rgba(255,141,33,1), rgba(255,141,33,0.6))",
                                                backgroundSize: "220% 220%",
                                                animation: "kloner-accent-move 2.8s linear infinite",
                                            }}
                                        >
                                            Applying AI edit…
                                        </span>
                                        <span className="inline-flex items-center gap-1 leading-none" aria-hidden="true">
                                            <span className="h-1.5 w-1.5 rounded-full bg-[#FF8D21] kloner-dot" />
                                            <span
                                                className="h-1.5 w-1.5 rounded-full bg-[#FF8D21] kloner-dot"
                                                style={{ opacity: 0.75, animationDelay: "0.15s" }}
                                            />
                                            <span
                                                className="h-1.5 w-1.5 rounded-full bg-[#FF8D21] kloner-dot"
                                                style={{ opacity: 0.45, animationDelay: "0.30s" }}
                                            />
                                        </span>

                                        <style jsx>{`
                                            @keyframes kloner-accent-move {
                                                0% {
                                                background-position: 0% 50%;
                                                }
                                                50% {
                                                background-position: 100% 50%;
                                                }
                                                100% {
                                                background-position: 0% 50%;
                                                }
                                            }

                                            @keyframes klonerDots {
                                                0%,
                                                80%,
                                                100% {
                                                transform: translateY(0);
                                                opacity: 0.25;
                                                }
                                                40% {
                                                transform: translateY(-3px);
                                                opacity: 1;
                                                }
                                            }

                                            .kloner-dot {
                                                animation: klonerDots 0.9s ease-in-out infinite;
                                            }
                                            `}</style>
                                    </div>
                                </div>
                            </div>
                        )}
                    </section>
                    )}
                </div>

                {!aiEditing && !isCompactLayout && typeof document !== "undefined" ? (
                    createPortal(
                <FloatingBlockToolbar
                            iframeRef={iframeRef}
                            wrapperRef={iframeWrapperRef}
                            selectionMeta={selectionMeta}
                            uiScale={0}
                            docked
                            dockedOpen={shouldLockPreviewPanels || (showRightSidebarToggle ? (!rightSidebarHidden || shouldRunPreviewTour) : true)}
                            onDockedToggle={() => setRightSidebarHidden((current) => !current)}
                            showDockToggle={showRightSidebarToggle}
                            locked={shouldLockPreviewPanels}
                            onLockedClick={undefined}
                        />,
                        document.body,
                    )
                ) : null}

                {!aiEditing && isCompactLayout ? (
                    <div id="kloner-floating-toolbar">
                        <FloatingBlockToolbar
                            iframeRef={iframeRef}
                            wrapperRef={iframeWrapperRef}
                            selectionMeta={selectionMeta}
                            uiScale={0}
                        />
                    </div>
                ) : null}
                <AnimatePresence>
                    {pageSwitchConfirm && (
                        <motion.div
                            className="fixed inset-0 z-[30000] flex items-center justify-center bg-black/40"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                        >
                            <motion.div
                                initial={{ scale: 0.9, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.9, opacity: 0 }}
                                transition={{ type: "keyframes", stiffness: 260, damping: 22 }}
                                className="bg-white/90 rounded-lg shadow-xl p-4 w-full max-w-sm border border-neutral-200"
                            >
                                <div className="text-md font-semibold text-neutral-900 mb-2">
                                    Save images before switching pages?
                                </div>
                                <p className="text-md text-neutral-600 mb-3">
                                    This page has images that haven’t been uploaded yet. Save them
                                    before switching, or continue without saving.
                                </p>
                                <div className="flex justify-end gap-2 text-md">
                                    <button
                                        type="button"
                                        className="px-2.5 py-1.5 rounded border border-neutral-300 bg-white/90 hover:bg-neutral-50 active:scale-[.98] font-semibold"
                                        onClick={cancelPageSwitch}
                                    >
                                        Stay on this page
                                    </button>
                                    <button
                                        type="button"
                                        className="px-2.5 py-1.5 rounded border border-transparent bg-neutral-900 text-white hover:brightness-110 active:scale-[.98] font-semibold"
                                        onClick={confirmPageSwitch}
                                    >
                                        Save & switch
                                    </button>
                                </div>
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {closePrompt && typeof document !== "undefined"
                    ? createPortal(
                        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/40">
                            <div className="bg-white rounded-lg shadow-xl p-4 w-full max-w-sm border border-neutral-200">
                                <div className="text-md font-semibold text-neutral-900 mb-2">
                                    Close editor?
                                </div>
                                <p className="text-sm text-neutral-600 mb-3">
                                    You have unsaved changes. Save them before closing, or discard
                                    this draft.
                                </p>
                                <div className="flex justify-end gap-2 text-sm">
                                    <button
                                        type="button"
                                        className="px-2.5 py-1.5 text-xs rounded-full border border-neutral-300 bg-white/90 hover:bg-neutral-50 active:scale-[.98]"
                                        onClick={() => setClosePrompt(false)}
                                    >
                                        Keep Editing
                                    </button>
                                    <button
                                        type="button"
                                        className="px-2.5 py-1.5 text-xs rounded-full border border-neutral-300 bg-white/90 hover:bg-neutral-50 active:scale-[.98]"
                                        onClick={() => performClose("discard")}>
                                        Discard
                                    </button>
                                    <button
                                        type="button"
                                        className="px-2.5 py-1.5 text-xs rounded-full bg-accent text-white hover:brightness-110 active:scale-[.98]"
                                        onClick={() => performClose("save")}
                                    >
                                        Save & close
                                    </button>
                                </div>
                            </div>
                        </div>,
                        document.body,
                    )
                    : null}

                <WebsitePrePaywall
                    open={showAccessUpgradePaywall}
                    billingPending={billingAccessLoading}
                    onClose={() => {
                        if (onRequestExitEditor) {
                            void onRequestExitEditor();
                            return;
                        }
                        void onClose();
                    }}
                    onStartCheckout={() => {
                        void startTrialCheckout();
                    }}
                    checkoutBusy={exporting || localTrialCheckoutBusy}
                    zIndexClassName="z-[30000]"
                    title="Your website is ready to edit"
                    description={viewerBillsImmediately(billingState, hasSubscriptionHistory) ? "Start your paid plan to unlock editing, customize your website, and publish when you're ready. Billing starts today." : "Start your 7-day free trial to unlock editing, customize your website, and publish when you're ready."}
                    primaryLabel={viewerBillsImmediately(billingState, hasSubscriptionHistory) ? BILLING_STARTS_TODAY_CTA : "Start my 7-day free trial →"}
                    secondaryLabel="No thanks, exit editor"
                    confirmExit
                    billingStartsToday={viewerBillsImmediately(billingState, hasSubscriptionHistory)}
                    footerNote={viewerBillsImmediately(billingState, hasSubscriptionHistory) ? `$${BASIC_MONTHLY_PRICE_USD.toFixed(2)} billed today, then monthly. Cancel anytime.` : `Then $${BASIC_MONTHLY_PRICE_USD.toFixed(2)}/month. Cancel anytime.`}
                    dismissible={false}
                />

                <WebsitePrePaywall
                    open={showDeployUpgradePaywall}
                    billingPending={billingAccessLoading}
                    onClose={() => setShowDeployUpgradePaywall(false)}
                    onStartCheckout={() => {
                        void startTrialCheckout();
                    }}
                    checkoutBusy={exporting || localTrialCheckoutBusy}
                    zIndexClassName="z-[30001]"
                    title="Upgrade to publish"
                    description={viewerBillsImmediately(billingState, hasSubscriptionHistory) ? "Publish your website live from the editor. Upgrade to unlock one-click deploy and higher monthly credits. Upgrading starts your paid plan and billing today." : "Publish your website live from the editor. Upgrade to unlock one-click deploy and higher monthly credits."}
                    primaryLabel={viewerBillsImmediately(billingState, hasSubscriptionHistory) ? BILLING_STARTS_TODAY_CTA : TRIAL_CTA_LABEL}
                    secondaryLabel=""
                    footerNote={viewerBillsImmediately(billingState, hasSubscriptionHistory) ? billingState === "trialing" ? ONE_CLICK_UPGRADE_CHARGE_NOTE : BILLING_STARTS_TODAY_NOTE : "Cancel anytime before renewal."}
                />

                {exportPrompt && (
                    <div className="fixed inset-0 z-[30000] flex items-center justify-center bg-black/40">
                        <div className="bg-white rounded-lg shadow-xl p-4 w-full max-w-sm border border-neutral-200">
                            <div className="text-md font-semibold text-neutral-900 mb-2">
                                Deploy your Website?
                            </div>
                            <p className="text-xs text-neutral-600 mb-2">
                                This will export your current preview and trigger a deployment to
                                your connected Vercel project.
                            </p>
                            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1 mb-3">
                                Warning: these changes will reach your live site.
                            </p>
                            <div className="flex justify-end gap-2 text-xs">
                                <button
                                    type="button"
                                    className="px-2.5 py-1.5 rounded-full border border-neutral-300 bg-white/90 hover:bg-neutral-50 active:scale-[.98] disabled:opacity-60"
                                    onClick={() => setExportPrompt(false)}
                                    disabled={exporting}
                                >
                                    Back to Editor
                                </button>
                                <button
                                    onClick={async () => {
                                        setExportPrompt(false);
                                        await doExport();
                                    }}
                                    disabled={exporting}
                                    className="inline-flex items-center gap-1.5 rounded-full bg-accent px-2.5 py-1 text-white shadow-sm hover:border-neutral-400 disabled:opacity-60"
                                    title="Open generated layout site"
                                >
                                    <span>Deploy now</span>
                                    <Rocket className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>

                    {/* Apply changes footer - sits under the sidebar overlay */}
                    {!isCompactLayout && (
                    <div className="absolute inset-x-0 bottom-0 z-10 hidden lg:flex justify-center px-5 py-3">
                        <button
                            id="kloner-apply-changes"
                            onClick={() => {
                                bumpSessionCounter("save")
                                doSave({ persistToSource: true })
                            }}
                            disabled={closing || savingDraft || applyingPreview || exporting || !dirty}
                            aria-busy={applyingPreview}
                            className={`inline-flex w-auto shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-green-500 active:scale-[.99] ${dirty
                                ? "bg-green-600 text-white hover:bg-green-700 shadow-lg"
                                : "bg-neutral-100 text-neutral-600 pointer-events-none"
                                }`}
                            title="Apply current draft to the live preview"
                        >
                            {applyingPreview || savingDraft ? (
                                <div className="flex items-center justify-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                    Updating preview…
                                </div>
                            ) : dirty ? (
                                "Apply changes"
                            ) : (
                                "Preview is up to date"
                            )}
                        </button>
                    </div>
                    )}

                </div>{/* end scale wrapper */}
            </div>
        </div>
    );

}

function Spinner({ size = 18 }: { size?: number }) {
    return (
        <span
            className="inline-block rounded-full border-2 border-neutral-300 border-t-transparent"
            style={{ width: size, height: size, animation: "spin .8s linear infinite" }}
            aria-hidden
        />
    );
}

type AppSourcePreviewEditorProps = {
    appId: string;
    files: { [path: string]: { content: string; lastModified: number } };
    initialPath?: string | null;
    onApplyHtml: (path: string, html: string, skipMachineApply?: boolean) => Promise<void>;
    onSelectPath?: (path: string) => void;
    onClose?: () => void;
    onRequestExitEditor?: () => void;
    appName?: string;
    onRenameSuccess?: (newName: string) => void;
    baseHref?: string;
    viewMode?: "ai" | "code" | "images" | "custom";
    onChangeViewMode?: (mode: "ai" | "code" | "images" | "custom") => void;
    isProduction?: boolean;
    billingState?: "free" | "active" | "trialing" | "trial_cancelled";
    hasSubscriptionHistory?: boolean;
    billingAccessLoading?: boolean;
    billingTier?: UserTier;
    onSidebarVisibilityChange?: (open: boolean) => void;
    sharedUiScale?: number;
    onSharedUiScaleChange?: (scale: number) => void;
    editableHtmlPaths?: string[];
    currentHtmlPath?: string;
    preserveRuntimeScripts?: boolean;
    onSelectHtmlPath?: (path: string) => void;
    preferredSidePanelMode?: "style" | "ai-library";
    sourceFiles?: { [path: string]: { content: string; lastModified: number } };
    registerBeforeExitFlush?: (fn: (() => Promise<boolean>) | null) => void;
    onTakeBuilderTour?: () => void;
    isVercelConnected?: boolean;
    onConnectVercel?: () => void;
    hasVercelProject?: boolean;
    onPrepareVercelProject?: () => Promise<boolean> | boolean;
    htmlEntryHints?: unknown;
    onLiveHtml?: (html: string, path?: string) => void;
    isFilesHydrated?: boolean;
    filesHydrationProgress?: number | null;
    isPreviewReady?: boolean;
    isFilesHydrationActive?: boolean;
    deployLocked?: boolean;
    accessLocked?: boolean;
    showTour?: boolean;
    previewOpenToken?: number;
    onRequestDeployCheckout?: () => void;
    showRightSidebarToggle?: boolean;
};

function isHtmlPath(path: string): boolean {
    return /\.html?$/i.test(String(path || ""));
}

function makeDraftId(appId: string, path: string): string {
    const slug = String(path || "")
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 80);
    return `app-${appId}-${slug || "html"}`;
}

type CoreProps = ComponentProps<typeof AppPreviewEditorCore>;

export default function AppPreviewEditor({
    appId,
    files,
    initialPath,
    onApplyHtml,
    onSelectPath,
    onClose,
    onRequestExitEditor,
    appName,
    onRenameSuccess,
    baseHref,
    viewMode = "custom",
    onChangeViewMode,
    isProduction = false,
    billingState = "free",
    hasSubscriptionHistory = false,
    billingAccessLoading = false,
    billingTier,
    onSidebarVisibilityChange,
    sharedUiScale,
    onSharedUiScaleChange,
    editableHtmlPaths,
    currentHtmlPath,
    htmlEntryHints,
    preserveRuntimeScripts,
    onSelectHtmlPath,
    preferredSidePanelMode,
    sourceFiles,
    registerBeforeExitFlush,
    onTakeBuilderTour,
    onConnectVercel,
    hasVercelProject,
    onPrepareVercelProject,
    onLiveHtml,
    isFilesHydrated,
    filesHydrationProgress,
    isPreviewReady,
    isFilesHydrationActive,
    deployLocked = false,
    accessLocked = false,
    showTour,
    previewOpenToken,
    onRequestDeployCheckout,
    showRightSidebarToggle = true,
}: AppSourcePreviewEditorProps) {
    const htmlPaths = useMemo(
        () => Object.keys(files || {}).filter(isHtmlPath).sort((a, b) => a.localeCompare(b)),
        [files],
    );
    const hasActiveFilesHydrationProgress =
        typeof filesHydrationProgress === "number" &&
        Number.isFinite(filesHydrationProgress) &&
        filesHydrationProgress > 0 &&
        filesHydrationProgress < 100;
    const [debugHydrationLoaderOpen, setDebugHydrationLoaderOpen] = useState(false);
    const debugHydrationLoaderTimerRef = useRef<number | null>(null);
    // Existing HTML content renders now; background hydration updates
    // files in place. Gating on filesHydrated/previewReady/progress as
    // well hung Custom on "Loading project files" forever when the
    // /files route kept returning 202 or hung in server hydration,
    // even though the HTML was already in hand.
    const hasExistingHtmlContent = htmlPaths.some(
        (path) => String(files?.[path]?.content || "").trim().length > 0,
    );
    const isFilesStillHydrating =
        !hasExistingHtmlContent &&
        (!isFilesHydrated || !isPreviewReady || hasActiveFilesHydrationProgress);
    const { isHtmlDiscoveryFallbackReady } = useHtmlDiscoveryFallbackGate({
        htmlPathCount: htmlPaths.length,
        isFilesStillHydrating,
    });

    const preferredHtmlPath = useMemo(
        () =>
            pickPreferredHtmlPath({
                files,
                currentPath: currentHtmlPath || initialPath || null,
                htmlEntryHints,
            }),
        [currentHtmlPath, files, htmlEntryHints, initialPath],
    );

    useEffect(() => {
        const handleDebugShowLoader = (event: Event) => {
            if (!(event instanceof CustomEvent)) return;
            setDebugHydrationLoaderOpen(true);
            if (debugHydrationLoaderTimerRef.current !== null) {
                window.clearTimeout(debugHydrationLoaderTimerRef.current);
            }
            const durationMs = Math.max(400, Number(event.detail?.durationMs ?? 2200));
            debugHydrationLoaderTimerRef.current = window.setTimeout(() => {
                setDebugHydrationLoaderOpen(false);
                debugHydrationLoaderTimerRef.current = null;
            }, durationMs);
        };

        window.addEventListener("kloner:debug-show-loader", handleDebugShowLoader as EventListener);
        return () => {
            window.removeEventListener("kloner:debug-show-loader", handleDebugShowLoader as EventListener);
            if (debugHydrationLoaderTimerRef.current !== null) {
                window.clearTimeout(debugHydrationLoaderTimerRef.current);
                debugHydrationLoaderTimerRef.current = null;
            }
        };
    }, []);

    const [selectedPath, setSelectedPath] = useState<string>("");
    const [applyError, setApplyError] = useState<string | null>(null);
    const [isRenaming, setIsRenaming] = useState(false);
    const [tempName, setTempName] = useState("");

    useEffect(() => {
        const controlledPath = String(currentHtmlPath || "").trim();
        if (!controlledPath) return;
        if (!htmlPaths.includes(controlledPath)) return;
        setSelectedPath((prev) => (prev === controlledPath ? prev : controlledPath));
    }, [currentHtmlPath, htmlPaths]);

    const activeHtmlPath = useMemo(() => {
        const controlledPath = String(currentHtmlPath || "").trim();
        if (controlledPath && htmlPaths.includes(controlledPath)) return controlledPath;

        const selected = String(selectedPath || "").trim();
        if (selected && htmlPaths.includes(selected)) return selected;

        return htmlPaths[0] || "";
    }, [currentHtmlPath, htmlPaths, selectedPath]);

    const startRename = () => {
        setTempName(appName || "");
        setIsRenaming(true);
    };
    const cancelRename = () => {
        setIsRenaming(false);
        setTempName("");
    };
    const handleRename = async () => {
        if (!tempName.trim()) return;
        try {
            const csrf = await ensureSessionAndCsrf().catch(() => null);
            const res = await fetch(`/api/app-builder/${appId}/rename`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(typeof csrf === "string" && csrf ? { "x-csrf": csrf } : {}),
                },
                body: JSON.stringify({ name: tempName.trim() }),
            });
            if (!res.ok) throw new Error("Failed to rename");
            onRenameSuccess?.(tempName.trim());
            setIsRenaming(false);
        } catch (err) {
            console.error("Rename failed", err);
        }
    };

    useEffect(() => {
        if (!htmlPaths.length) {
            setSelectedPath("");
            return;
        }

        const preferred = preferredHtmlPath && htmlPaths.includes(preferredHtmlPath) ? preferredHtmlPath : "";
        setSelectedPath((prev) => {
            if (prev && htmlPaths.includes(prev)) return prev;
            return preferred || htmlPaths[0];
        });
    }, [htmlPaths, preferredHtmlPath]);

    const selectedHtml = activeHtmlPath ? String(files?.[activeHtmlPath]?.content || "") : "";

    const handlePathChange = useCallback(
        (path: string) => {
            setSelectedPath(path);
            setApplyError(null);
            onSelectPath?.(path);
        },
        [onSelectPath],
    );

    const handleExport = useCallback<CoreProps["onExport"]>(
        async (html: string, nameHint?: string, skipBuildFinalExport?: boolean) => {
            const exportPath = activeHtmlPath || htmlPaths[0] || "";
            if (!exportPath) {
                throw new Error("No active HTML file selected.");
            }
            setApplyError(null);
            try {
                await onApplyHtml(exportPath, html, skipBuildFinalExport);
            } catch (err: any) {
                const msg = err instanceof Error ? err.message : String(err || "Failed to apply changes");
                setApplyError(msg || "Failed to apply changes");
                throw err;
            }
        },
        [activeHtmlPath, htmlPaths, onApplyHtml],
    );

    const handleViewModeClick = useCallback(
        (nextMode: "ai" | "code" | "images" | "custom") => {
            if (nextMode === "ai" && !onChangeViewMode) {
                onClose?.();
                return;
            }
            onChangeViewMode?.(nextMode);
        },
        [onChangeViewMode, onClose],
    );

    const fallbackShellClass =
        "w-full max-w-[560px] overflow-hidden rounded-[28px] border border-neutral-200 bg-white shadow-[0_30px_100px_rgba(15,23,42,0.22)]";
    const fallbackAccent = "#FF8D21";
    const fallbackBackdrop = "bg-neutral-950/65";
    const fallbackPrimaryButtonClass =
        "inline-flex items-center rounded-full px-4 py-2 text-xs font-semibold text-white transition hover:brightness-95";
    const fallbackSecondaryButtonClass =
        "inline-flex items-center rounded-full border border-neutral-200 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 transition hover:bg-neutral-50";

    if (
        isFilesStillHydrating ||
        debugHydrationLoaderOpen ||
        (!htmlPaths.length && !isHtmlDiscoveryFallbackReady)
    ) {
        return (
            <div className="app-preview-hydration-overlay pointer-events-none fixed inset-0 z-[22050] grid place-items-center px-4" style={{ backgroundColor: "var(--preview-hydration-backdrop)" }}>
                <WorkspaceLoadingPanel
                    title={isFilesStillHydrating ? "Loading project files" : "Preparing preview"}
                />
            </div>
        );
    }

    if (!htmlPaths.length) {
        return (
            <div className="app-preview-hydration-overlay pointer-events-none fixed inset-0 z-[22050] grid place-items-center px-4" style={{ backgroundColor: "var(--preview-hydration-backdrop)" }}>
                <WorkspaceLoadingPanel
                    title={isFilesStillHydrating ? "Loading project files" : "Preparing preview"}
                />
            </div>
        );
    }

    if (!activeHtmlPath || !files[activeHtmlPath]) {
        return (
            <div className="fixed inset-0 z-[22060] flex items-center justify-center px-4">
                <div className={`absolute inset-0 ${fallbackBackdrop}`} />
                <div className={`${fallbackShellClass} relative max-w-[480px]`}>
                    <div className="h-1.5 w-full" style={{ backgroundColor: fallbackAccent }} />
                    <div className="p-6 sm:p-7">
                        <div className="text-sm font-semibold text-neutral-900">
                            The selected HTML file is unavailable.
                        </div>
                        <div className="mt-2 text-sm leading-6 text-neutral-600">
                            Pick another HTML file from the list, or go back to the dashboard if the project still needs a scan.
                        </div>
                        <div className="mt-5 flex flex-wrap items-center gap-3">
                            <button
                                type="button"
                                onClick={() => onClose?.()}
                                className={fallbackSecondaryButtonClass}
                            >
                                Close editor
                            </button>
                            <Link
                                href="/dashboard/view"
                                className={fallbackPrimaryButtonClass}
                                style={{ backgroundColor: fallbackAccent }}
                            >
                                Open dashboard
                            </Link>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="h-full flex flex-col app-preview-editor-no-ai">
            <div className="flex-1 min-h-0">
                <AppPreviewEditorCore
                    initialHtml={selectedHtml}
                    draftId={makeDraftId(appId, activeHtmlPath)}
                    onClose={() => onClose?.()}
                    onRequestExitEditor={onRequestExitEditor}
                    onExport={handleExport}
                    baseHref={baseHref}
                    viewMode={viewMode}
                    onChangeViewMode={onChangeViewMode}
                    isProduction={isProduction}
                    billingState={billingState}
                    hasSubscriptionHistory={hasSubscriptionHistory}
                    billingAccessLoading={billingAccessLoading}
                    billingTier={billingTier}
                    onSidebarVisibilityChange={onSidebarVisibilityChange}
                    sharedUiScale={sharedUiScale}
                    onSharedUiScaleChange={onSharedUiScaleChange}
                    editableHtmlPaths={editableHtmlPaths || htmlPaths}
                    currentHtmlPath={activeHtmlPath}
                    preserveRuntimeScripts={preserveRuntimeScripts}
                    onSelectHtmlPath={onSelectHtmlPath || handlePathChange}
                    preferredSidePanelMode={preferredSidePanelMode}
                    sourceFiles={sourceFiles || files}
                    registerBeforeExitFlush={registerBeforeExitFlush}
                    onTakeBuilderTour={onTakeBuilderTour}
                    onConnectVercel={onConnectVercel}
                    hasVercelProject={hasVercelProject}
                    onPrepareVercelProject={onPrepareVercelProject}
                    onLiveHtml={onLiveHtml}
                    isFilesHydrated={isFilesHydrated}
                    filesHydrationProgress={filesHydrationProgress}
                    isPreviewReady={isPreviewReady}
                    isFilesHydrationActive={isFilesHydrationActive}
                    deployLocked={deployLocked}
                    accessLocked={accessLocked}
                    showTour={showTour}
                    previewOpenToken={previewOpenToken}
                    onRequestDeployCheckout={onRequestDeployCheckout}
                    showRightSidebarToggle={showRightSidebarToggle}
                    appName={appName}
                    isRenaming={isRenaming}
                    tempName={tempName}
                    onTempNameChange={setTempName}
                    startRename={startRename}
                    cancelRename={cancelRename}
                    handleRename={handleRename}
                />
            </div>

            <style jsx global>{`
                .app-preview-editor-no-ai button[title="AI edits"],
                .app-preview-editor-no-ai button[aria-label="AI edits"],
                .app-preview-editor-no-ai button[title="AI image library"],
                .app-preview-editor-no-ai button[aria-label="AI image library"] {
                    display: none !important;
                }
            `}</style>
        </div>
    );
}

function UiBtn({
    children,
    pressed,
    onClick,
    variant = "tab",
    disabled,
    ariaBusy,
}: {
    children: React.ReactNode;
    pressed?: boolean;
    onClick?: () => void;
    variant?: "tab" | "outline" | "outline-quiet" | "filled";
    disabled?: boolean;
    ariaBusy?: boolean;
}) {
    const base =
        "m-1 inline-flex items-center justify-center gap-2 transition active:scale-[.99] focus:outline-none focus:ring-2 focus:ring-neutral-300 disabled:opacity-60 disabled:cursor-not-allowed text-sm";

    const withBusy = (
        <>
            {ariaBusy && <Spinner size={14} />}
            <span>{children}</span>
        </>
    );

    if (variant === "filled") {
        return (
            <button
                onClick={onClick}
                disabled={disabled}
                aria-busy={ariaBusy}
                className={`${base} rounded-md px-3 py-1.5 font-semibold text-white shadow-sm hover:brightness-95`}
                style={{ backgroundColor: ACCENT }}
            >
                {withBusy}
            </button>
        );
    }
    if (variant === "outline") {
        return (
            <button
                onClick={onClick}
                disabled={disabled}
                aria-busy={ariaBusy}
                className={`${base} rounded-md px-3 py-1.5 border border-neutral-300 bg-white/90 hover:bg-neutral-50`}
            >
                {withBusy}
            </button>
        );
    }
    if (variant === "outline-quiet") {
        return (
            <button
                onClick={onClick}
                disabled={disabled}
                aria-busy={ariaBusy}
                className={`${base} rounded-md px-3 py-1.5 border border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100`}
            >
                {withBusy}
            </button>
        );
    }

    return (
        <button
            onClick={onClick}
            disabled={disabled}
            aria-busy={ariaBusy}
            className={`${base} rounded-full px-2.5 py-1 text-sm border ${pressed
                ? "border-neutral-900 bg-neutral-900 text-white"
                : "border-neutral-300 bg-white/90 hover:bg-neutral-50"
                }`}
        >
            {withBusy}
        </button>
    );
}
