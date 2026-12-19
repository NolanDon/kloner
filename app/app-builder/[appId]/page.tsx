import { Suspense } from "react";
import { notFound } from "next/navigation";
import AppBuilderPageClient from "./AppBuilderPageClient";
import { WorkspaceLoadingScreen } from "@/components/KlonerLoader";

// Thin shell (Dec 18, 2026 CPU cut): this page used to be force-dynamic and
// paid Vercel Active CPU on every editor open for session verify, the user
// doc (deployLocked), the app doc, and full file hydration with a 300s
// timeout, then shipped initialAppData (including the Vercel protection
// bypass secret) in the HTML.
//
// The shell contains no per-user data: only the appId from the URL. The
// editor client loads everything itself, exactly as it already did when
// initialAppData was missing or still generating:
//   - app data from GET /api/app-builder/:appId/files, which is rewritten
//     to the Firebase function in next.config.mjs (401 -> session-expired
//     login redirect, 404 -> missing-app error, 202/409 -> generating
//     poll; all handled inside AppBuilderEditor's existing loader, so
//     preview banner certainty and body-loss load order do not change);
//   - deployLocked from the server-computed canDownloadProject boolean on
//     GET /api/billing/tier (see AppBuilderPageClient).
// force-static + generateStaticParams returning [] + dynamicParams renders
// each appId shell on first request and caches it; nothing in the root
// layout reads cookies or headers on the server. Suspense is required
// because AppBuilderPageClient reads useSearchParams.
export const dynamic = "force-static";
export const dynamicParams = true;

export async function generateStaticParams() {
    return [];
}

export default async function AppBuilderPage({ params }: { params: Promise<{ appId: string }> }) {
    const resolvedParams = await Promise.resolve(params);
    const appId = String(resolvedParams?.appId || "").trim();
    if (!appId) notFound();

    return (
        <Suspense fallback={<WorkspaceLoadingScreen title="Loading your workspace" />}>
            <AppBuilderPageClient appId={appId} />
        </Suspense>
    );
}
