// app/api/app-builder/[appId]/vercel/protection/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "../../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../../_lib/route-guard";
import { assertAppBuilderScope } from "../../../../_lib/appBuilderScope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function vercelErrorMessage(json: any, fallback: string): string {
    const msg = (json as any)?.error?.message || (json as any)?.message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
    return fallback;
}

async function resolveVercelProject(uid: string, appId: string) {
    const db = getAdminDb();
    const appSnap = await db.collection("kloner_users").doc(uid).collection("kloner_apps").doc(appId).get();
    if (!appSnap.exists) {
        return { error: NextResponse.json({ ok: false, error: "App not found" }, { status: 404 }) as NextResponse, ref: null as null };
    }
    const app = appSnap.data() as any;
    const idOrName = ((app?.vercelProjectId || app?.vercelProjectName || "") as string).trim();
    if (!idOrName) {
        return { error: NextResponse.json({ ok: false, error: "This app is not linked to a Vercel project yet. Deploy it once, then try again.", code: "vercel_project_missing" }, { status: 400 }) as NextResponse, ref: null as null };
    }
    const integrationSnap = await db.collection("kloner_users").doc(uid).collection("integrations").doc("vercel").get();
    if (!integrationSnap.exists) {
        return { error: NextResponse.json({ ok: false, error: "Vercel is not connected for this account.", code: "vercel_not_connected" }, { status: 400 }) as NextResponse, ref: null as null };
    }
    const { accessToken, vercelTeamId } = integrationSnap.data() as { accessToken: string; vercelTeamId?: string };
    if (!accessToken) {
        return { error: NextResponse.json({ ok: false, error: "Vercel is not connected for this account.", code: "vercel_not_connected" }, { status: 400 }) as NextResponse, ref: null as null };
    }
    return { error: null as null, ref: { accessToken, vercelTeamId, idOrName } };
}

function projectUrl(ref: { accessToken: string; vercelTeamId?: string; idOrName: string }): string {
    const url = new URL(`https://api.vercel.com/v9/projects/${encodeURIComponent(ref.idOrName)}`);
    if (ref.vercelTeamId) url.searchParams.set("teamId", ref.vercelTeamId);
    return url.toString();
}

function isPublicFromSsoProtection(ssoProtection: unknown): boolean {
    return ssoProtection === null || ssoProtection === undefined;
}

async function readIsPublic(ref: { accessToken: string; vercelTeamId?: string; idOrName: string }) {
    const res = await fetch(projectUrl(ref), {
        method: "GET",
        headers: { Authorization: `Bearer ${ref.accessToken}` },
        signal: AbortSignal.timeout(20_000),
    });
    const json = await res.json().catch(() => ({} as any));
    if (!res.ok) {
        return { ok: false as const, status: res.status || 400, message: vercelErrorMessage(json, "Failed to read the site visibility from Vercel.") };
    }
    const ssoProtection = (json as any)?.ssoProtection ?? null;
    return { ok: true as const, isPublic: isPublicFromSsoProtection(ssoProtection), deploymentType: (ssoProtection as any)?.deploymentType ?? null };
}

export async function GET(req: NextRequest, { params }: any) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req: authedReq }) => {
        const appId = (await Promise.resolve(params))?.appId;
        assertAppBuilderScope(authedReq, uid, appId);
        const { error, ref } = await resolveVercelProject(uid, appId);
        if (error || !ref) return error as NextResponse;
        const read = await readIsPublic(ref);
        if (!read.ok) return NextResponse.json({ ok: false, error: read.message }, { status: read.status });
        return NextResponse.json({ ok: true, isPublic: read.isPublic, deploymentType: read.deploymentType }, { status: 200 });
    }, { methods: ["GET"], csrf: false });
}

export async function PATCH(req: NextRequest, { params }: any) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req: authedReq }) => {
        const appId = (await Promise.resolve(params))?.appId;
        assertAppBuilderScope(authedReq, uid, appId);
        const body = await req.json().catch(() => ({} as any));
        const isPublic = (body as any)?.isPublic;
        if (typeof isPublic !== "boolean") {
            return NextResponse.json({ ok: false, error: "isPublic must be true or false." }, { status: 400 });
        }
        const { error, ref } = await resolveVercelProject(uid, appId);
        if (error || !ref) return error as NextResponse;
        // Public: turn Vercel Authentication off entirely.
        // Private: turn it on for ALL deployments (not just previews), so the
        // live production site is actually private again.
        const patchBody = isPublic ? { ssoProtection: null } : { ssoProtection: { deploymentType: "all" } };
        const patchRes = await fetch(projectUrl(ref), {
            method: "PATCH",
            headers: { Authorization: `Bearer ${ref.accessToken}`, "Content-Type": "application/json" },
            body: JSON.stringify(patchBody),
            signal: AbortSignal.timeout(20_000),
        });
        const patchJson = await patchRes.json().catch(() => ({} as any));
        if (!patchRes.ok) {
            return NextResponse.json({ ok: false, error: vercelErrorMessage(patchJson, "Failed to change the site visibility on Vercel.") }, { status: patchRes.status || 400 });
        }
        const read = await readIsPublic(ref);
        if (!read.ok) return NextResponse.json({ ok: false, error: read.message }, { status: read.status });
        return NextResponse.json({ ok: true, isPublic: read.isPublic, deploymentType: read.deploymentType }, { status: 200 });
    }, { methods: ["PATCH"], csrf: true });
}
