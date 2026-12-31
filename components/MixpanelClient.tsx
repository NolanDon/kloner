"use client";

import { useEffect, useMemo, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { applyMixpanelPrivacyForUid, buildMixpanelProfileProps, initMixpanel, identifyMixpanel, resetMixpanel, trackMixpanel } from "@/lib/mixpanel";
import { useAuth } from "@/src/hooks/useAuth";
import { syncAnalyticsConsentToServer } from "@/components/CookieConsent";

function safeSearchParams(sp: ReturnType<typeof useSearchParams> | null): string {
    try {
        const s = sp?.toString();
        return typeof s === "string" ? s : "";
    } catch {
        return "";
    }
}

export default function MixpanelClient() {
    const { user, userTier, isAdmin } = useAuth();
    const pathname = usePathname();
    const searchParams = useSearchParams();

    const urlKey = useMemo(() => {
        const qs = safeSearchParams(searchParams);
        return qs ? `${pathname}?${qs}` : pathname;
    }, [pathname, searchParams]);

    const lastTrackedUrlRef = useRef<string | null>(null);
    const lastIdentifiedUidRef = useRef<string | null>(null);
    const isBlockedRef = useRef<boolean>(false);

    useEffect(() => {
        initMixpanel();
    }, []);

    useEffect(() => {
        const uid = user?.uid || null;

        isBlockedRef.current = applyMixpanelPrivacyForUid(uid);
        if (isBlockedRef.current) {
            // Avoid identify/reset churn while blocked.
            lastIdentifiedUidRef.current = null;
            return;
        }

        if (!uid) {
            if (lastIdentifiedUidRef.current) {
                lastIdentifiedUidRef.current = null;
                resetMixpanel();
            }
            return;
        }

        const profileKey = `${uid}|${user?.email || ""}|${user?.displayName || ""}|${userTier || ""}|${!!isAdmin}`;
        if (profileKey !== lastIdentifiedUidRef.current) {
            const firstIdentify = !lastIdentifiedUidRef.current?.startsWith(`${uid}|`);
            lastIdentifiedUidRef.current = profileKey;
            if (firstIdentify) {
                // This component only mounts after Accept; make sure the server
                // copy of consent exists so webhook funnel events can fire.
                void syncAnalyticsConsentToServer("accepted");
            }
            identifyMixpanel(uid, buildMixpanelProfileProps({
                email: user?.email,
                displayName: user?.displayName,
                userTier,
                isAdmin: !!isAdmin,
            }));
        }
    }, [user?.uid, user?.email, user?.displayName, userTier, isAdmin]);

    useEffect(() => {
        if (!urlKey) return;
        if (isBlockedRef.current) return;
        if (urlKey === lastTrackedUrlRef.current) return;
        lastTrackedUrlRef.current = urlKey;

        trackMixpanel("Page Viewed", {
            pathname,
            url: urlKey,
        });
    }, [urlKey, pathname]);

    return null;
}
