"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAppActivityHeartbeat } from "@/src/hooks/useAppActivityHeartbeat";
import AppBuilderEditor from "@/components/AppBuilderEditorRouted";
import { isDashboardProjectAccessLocked } from "@/app/dashboard/view/subscriptionAccess";
import type { UserTier } from "@/src/lib/credits";
import { fetchBillingTier } from "@/lib/billing-tier-client";

type BillingState = "free" | "active" | "trialing" | "trial_cancelled";

function normalizeBillingState(value: unknown): BillingState {
    const state = String(value || "").trim().toLowerCase();
    return state === "active" || state === "trialing" || state === "trial_cancelled" ? state : "free";
}

function normalizeTier(value: unknown): UserTier {
    const tier = String(value || "").trim().toLowerCase();
    return tier === "pro" || tier === "agency" || tier === "enterprise" ? tier : "free";
}

export default function AppBuilderPageClient({ appId }: { appId: string }) {
    const router = useRouter();
    const searchParams = useSearchParams();
    const initialViewMode = searchParams.get("view") === "custom" ? "custom" : "ai";
    const [billingAccess, setBillingAccess] = useState<{
        loading: boolean;
        tier: UserTier;
        state: BillingState;
        hasSubscriptionHistory: boolean;
        locked: boolean;
        deployLocked: boolean;
    }>({ loading: true, tier: "free", state: "free", hasSubscriptionHistory: false, locked: false, deployLocked: true });

    useAppActivityHeartbeat("app-builder");

    useEffect(() => {
        let cancelled = false;

        // Shared 45s cache; dashboard shell usually already paid for this.
        void fetchBillingTier().then(async (data) => {
            if (!data) throw new Error("Unable to load subscription access.");
            if (cancelled) return;

            const state = normalizeBillingState(data?.billingState);
            const status = typeof data?.stripeStatus === "string" ? data.stripeStatus : null;
            setBillingAccess({
                loading: false,
                tier: normalizeTier(data?.tier),
                state,
                hasSubscriptionHistory: data?.hasSubscriptionHistory === true,
                // Exact deployLocked, fail closed. The server page used to
                // compute !canDownloadProject(storedUserDoc): tier pro or
                // agency, stripeStatus "active", stripeSubscriptionId
                // present. billing/tier now returns that same check as the
                // canDownloadProject boolean, computed server-side from the
                // stored user doc. Never derive it here from tier,
                // billingState, stripeStatus, or stripeSubscriptionId:
                // the tier field can be an override or a just-refreshed
                // Stripe tier, which is not the stored tier the page read.
                // Missing boolean (stale cached response) or a failed
                // lookup stays locked; the deploy and download routes
                // still enforce the same check server-side.
                deployLocked: (data?.canDeployProject ?? data?.canDownloadProject) !== true,
                locked: isDashboardProjectAccessLocked({
                    billingState: state,
                    stripeStatus: status,
                    cancelAtPeriodEnd: data?.cancelAtPeriodEnd === true,
                    currentPeriodEnd: typeof data?.currentPeriodEnd === "number" ? data.currentPeriodEnd : null,
                }),
            });
        }).catch(() => {
            if (cancelled) return;
            // Keep the editor unblocked while the authoritative billing lookup
            // is unavailable. Server actions still enforce subscription access.
            setBillingAccess((current) => ({ ...current, loading: true }));
        });

        return () => {
            cancelled = true;
        };
    }, []);

    return (
        <AppBuilderEditor
            appId={appId}
            initialAppData={null}
            initialViewMode={initialViewMode}
            deployLocked={billingAccess.deployLocked}
            billingAccessLoading={billingAccess.loading}
            billingTier={billingAccess.tier}
            billingState={billingAccess.state}
            hasSubscriptionHistory={billingAccess.hasSubscriptionHistory}
            accessLocked={billingAccess.locked}
            showTour={true}
            onClose={() => {
                router.push("/dashboard/view", { scroll: false });
            }}
            onDeploy={(app) => {
                router.push(
                    `/dashboard/view?appDeploy=1&appId=${encodeURIComponent(app.id)}&appName=${encodeURIComponent(app.name)}`,
                    { scroll: false },
                );
            }}
            onCanonicalAppIdResolved={(canonicalAppId) => {
                const next = String(canonicalAppId || "").trim();
                if (!next || next === appId) return;
                const qs = new URLSearchParams(searchParams.toString());
                const query = qs.toString();
                router.replace(
                    query ? `/app-builder/${encodeURIComponent(next)}?${query}` : `/app-builder/${encodeURIComponent(next)}`,
                    { scroll: false },
                );
            }}
        />
    );
}
