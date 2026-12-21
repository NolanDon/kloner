"use client";

import Script from "next/script";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import MixpanelClient from "@/components/MixpanelClient";
import MixpanelAutocapture from "@/components/MixpanelAutocapture";
import { CONSENT_ACCEPTED_EVENT, optOutMixpanelForConsentWithdrawal } from "@/lib/mixpanel";

const CONSENT_STORAGE_KEY = "kloner.cookieConsent.v1";
const GA_ID = "G-FVKJJK0379";
const NON_ESSENTIAL_COOKIE_NAMES = ["_ga", "_gid", "_gat", "_gcl_au", "kl_aff_ref", "kl_aff_code", "kl_first_touch"];

export type CookieConsentStatus = "unknown" | "accepted" | "necessary";

type CookieConsentContextValue = {
    status: CookieConsentStatus;
    acceptAllCookies: () => void;
    acceptNecessaryOnlyCookies: () => void;
    openCookieSettings: () => void;
};

const CookieConsentContext = createContext<CookieConsentContextValue | null>(null);

function readStoredConsent(): CookieConsentStatus {
    if (typeof window === "undefined") return "unknown";
    try {
        const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
        if (raw === "accepted") return "accepted";
        if (raw === "necessary" || raw === "rejected") return "necessary";
    } catch {
        // ignore storage failures
    }
    return "unknown";
}

function persistConsent(status: Exclude<CookieConsentStatus, "unknown">) {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(CONSENT_STORAGE_KEY, status);
    } catch {
        // ignore storage failures
    }
    // Mirror the choice to an essential cookie so server funnel events can
    // obey it (they cannot read localStorage). Unknown/rejected = no
    // server tracking. Also sync onto the user doc for webhook events.
    try {
        const secure = window.location.protocol === "https:" ? "; Secure" : "";
        document.cookie = `kloner_cookie_consent=${status}; Path=/; Max-Age=${180 * 24 * 60 * 60}; SameSite=Lax${secure}`;
    } catch {
        // ignore cookie failures
    }
    void syncAnalyticsConsentToServer(status);
}

export async function syncAnalyticsConsentToServer(
    status: Exclude<CookieConsentStatus, "unknown">,
): Promise<void> {
    try {
        const { ensureSessionAndCsrf } = await import("@/lib/auth-client");
        const csrf = await ensureSessionAndCsrf().catch(() => null);
        await fetch("/api/analytics-consent", {
            method: "POST",
            credentials: "include",
            headers: {
                "content-type": "application/json",
                ...(csrf ? { "x-csrf": csrf } : {}),
            },
            body: JSON.stringify({ status }),
        });
    } catch {
        // Anonymous or offline: the cookie still governs server events,
        // and MixpanelClient re-syncs after sign-in.
    }
}

function setGoogleAnalyticsDisabled(disabled: boolean) {
    if (typeof window === "undefined") return;
    try {
        (window as any)[`ga-disable-${GA_ID}`] = disabled;
    } catch {
        // ignore
    }
}

function clearCookie(name: string) {
    if (typeof document === "undefined") return;
    const secure = typeof window !== "undefined" && window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

function clearNonEssentialTrackingState() {
    if (typeof window === "undefined") return;

    setGoogleAnalyticsDisabled(true);
    optOutMixpanelForConsentWithdrawal();

    try {
        for (const name of NON_ESSENTIAL_COOKIE_NAMES) {
            clearCookie(name);
        }
    } catch {
        // ignore cookie cleanup failures
    }

    try {
        const keys: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
            const key = window.localStorage.key(i);
            if (!key) continue;
            if (key.startsWith("mp_") || key.startsWith("mixpanel") || key === "kl_first_touch.v1") keys.push(key);
        }
        for (const key of keys) {
            window.localStorage.removeItem(key);
        }
    } catch {
        // ignore storage cleanup failures
    }
}

export function CookieConsentProvider({ children }: { children: React.ReactNode }) {
    const [status, setStatus] = useState<CookieConsentStatus>(() => readStoredConsent());

    const acceptAllCookies = () => {
        persistConsent("accepted");
        setGoogleAnalyticsDisabled(false);
        setStatus("accepted");
        // GA may already be loaded but disabled from an earlier Reject;
        // re-config so a pageview fires without a reload.
        try {
            const w = window as any;
            if (typeof w.gtag === "function") {
                w.gtag("config", GA_ID, { page_path: window.location.pathname });
            }
        } catch {
            // ignore
        }
        // Let already-open preview/paywall surfaces fire their funnel
        // events now that consent exists (they must not fire before).
        try {
            window.dispatchEvent(new Event(CONSENT_ACCEPTED_EVENT));
        } catch {
            // ignore
        }
    };

    const acceptNecessaryOnlyCookies = () => {
        persistConsent("necessary");
        clearNonEssentialTrackingState();
        setStatus("necessary");
    };

    const openCookieSettings = () => {
        if (typeof window === "undefined") return;
        try {
            window.localStorage.removeItem(CONSENT_STORAGE_KEY);
        } catch {
            // ignore storage failures
        }
        try {
            document.cookie = "kloner_cookie_consent=; Path=/; Max-Age=0; SameSite=Lax";
        } catch {
            // ignore
        }
        void syncAnalyticsConsentToServer("necessary");
        clearNonEssentialTrackingState();
        setStatus("unknown");
    };

    const value = useMemo(
        () => ({ status, acceptAllCookies, acceptNecessaryOnlyCookies, openCookieSettings }),
        [status],
    );

    return <CookieConsentContext.Provider value={value}>{children}</CookieConsentContext.Provider>;
}

export function useCookieConsent() {
    const ctx = useContext(CookieConsentContext);
    if (!ctx) {
        throw new Error("useCookieConsent must be used within a CookieConsentProvider");
    }
    return ctx;
}

export function CookieConsentBanner() {
    const { status, acceptAllCookies, acceptNecessaryOnlyCookies } = useCookieConsent();
    const [isMounted, setIsMounted] = useState(false);

    useEffect(() => {
        setIsMounted(true);
    }, []);

    if (!isMounted) return null;
    if (status !== "unknown") return null;

    return (
        <div className="fixed inset-x-0 bottom-0 z-[22000] px-3 pb-3 sm:px-4 sm:pb-4">
            <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 rounded-2xl border border-neutral-200 bg-white px-4 py-4 shadow-[0_18px_60px_rgba(0,0,0,0.18)] sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="min-w-0">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-neutral-400">
                        Cookie check
                    </div>
                    <div className="mt-1 text-sm font-semibold text-neutral-900">
                        Essential cookies keep login, previews, routing, and app scope working.
                    </div>
                    <div className="mt-1 text-sm text-neutral-600">
                        Analytics, session replay, and affiliate cookies stay off unless you allow them. You can continue with essential cookies only.
                    </div>
                </div>

                <div className="grid w-full grid-cols-2 gap-2 sm:w-auto sm:min-w-[280px]">
                    <button
                        type="button"
                        onClick={acceptAllCookies}
                        className="min-h-11 rounded-full border border-neutral-300 bg-neutral-50 px-4 py-3 text-sm font-semibold text-neutral-900 transition hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21]"
                    >
                        Accept all
                    </button>
                    <button
                        type="button"
                        onClick={acceptNecessaryOnlyCookies}
                        className="min-h-11 rounded-full border border-neutral-300 bg-neutral-50 px-4 py-3 text-sm font-semibold text-neutral-900 transition hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8D21]"
                    >
                        Reject optional
                    </button>
                </div>
            </div>
        </div>
    );
}

export function AnalyticsScripts() {
    const { status } = useCookieConsent();

    if (status !== "accepted") return null;

    return (
        <>
            <Script src={`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`} strategy="afterInteractive" />
            <Script src="/ga-init.js" strategy="afterInteractive" />
        </>
    );
}

// Why: gtag loaded right after the homepage turned interactive and fought the
// hero paint for the main thread (Kloner TBT 3,070ms, LCP 5.8s). lazyOnload
// moves analytics after the page is fully loaded. It only renders when the
// user accepted cookies, same as before; only the timing changes.

export function ConsentAwareTracking() {
    const { status } = useCookieConsent();

    if (status !== "accepted") return null;

    return (
        <>
            <MixpanelClient />
            <MixpanelAutocapture />
        </>
    );
}
