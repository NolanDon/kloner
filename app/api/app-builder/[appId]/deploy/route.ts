// app/api/app-builder/[appId]/deploy/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createVercelProject } from "@/src/lib/vercelProjectCreation";
import { createHash } from "crypto";
import { getAdminAuth, getAdminDb } from "../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { assertAppBuilderScope } from "../../../_lib/appBuilderScope";
import { upsertVercelProjectEnvVar } from "../../../_lib/vercel-env";
import { decryptString, type EncryptedBlobV1 } from "../../../_lib/crypto";
import { loadVercelIntegration } from "../../../_lib/vercel-integration";
import { refreshTierFromStripeForUid } from "../../../_lib/billing";
import { loadProjectFileBytes } from "../../../_lib/projectDownload";
import { canDeployProject, hasPaidCancellationPeriodAccess } from "@/src/lib/billingAccess";
import { hydrateAppBuilderFiles } from "../../../_lib/htmlStorage";
import { captureAuditEvent, captureCriticalEvent } from "@/lib/observability";
import { accountEventRequestContext, recordAccountEvent } from "../../../_lib/accountEvents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseDotEnv(raw: string): Record<string, string> {
    const out: Record<string, string> = {};
    const lines = String(raw || "").split(/\r?\n/);

    for (const lineRaw of lines) {
        const line = lineRaw.trim();
        if (!line || line.startsWith("#")) continue;

        const cleaned = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
        const eq = cleaned.indexOf("=");
        if (eq <= 0) continue;

        const key = cleaned.slice(0, eq).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

        let value = cleaned.slice(eq + 1).trim();
        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }

        // Basic unescaping for common .env usage
        value = value.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
        out[key] = value;
    }

    return out;
}

function normalizeDeploymentUrl(v: unknown): string {
    const raw = typeof v === "string" ? v.trim() : "";
    if (!raw) return "";
    if (raw.startsWith("http://") || raw.startsWith("https://")) return raw;
    return `https://${raw}`;
}

function estimateUtf8Bytes(value: unknown): number {
    try {
        return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");
    } catch {
        return 0;
    }
}

function sha1Hex(text: string | Uint8Array): string {
    const hash = createHash("sha1");
    if (typeof text === "string") hash.update(text, "utf8");
    else hash.update(Buffer.from(text));
    return hash.digest("hex");
}

function readPackageJsonFramework(files: Record<string, { content: string }>): "nextjs" | "vite" | null {
    const pkgEntry = files["package.json"];
    const raw = typeof pkgEntry?.content === "string" ? pkgEntry.content : "";
    if (!raw) return null;

    try {
        const pkg = JSON.parse(raw) as any;
        const dependencies = {
            ...(pkg?.dependencies || {}),
            ...(pkg?.devDependencies || {}),
        } as Record<string, unknown>;
        const scripts = (pkg?.scripts || {}) as Record<string, unknown>;
        const hasNextDependency = Boolean(dependencies.next || dependencies["next"]);
        const hasViteDependency = Boolean(dependencies.vite || dependencies["@vitejs/plugin-react"]);
        const buildScript = String(scripts.build || "").toLowerCase();

        if (hasNextDependency) return "nextjs";
        if (hasViteDependency || buildScript.includes("vite")) return "vite";
    } catch {
        // ignore parse errors; fall through to file-based detection
    }

    return null;
}

function detectDeploymentFramework(files: Record<string, { content: string }>): "nextjs" | "vite" | null {
    const packageFramework = readPackageJsonFramework(files);
    if (packageFramework) return packageFramework;

    const paths = Object.keys(files || {}).map((path) => path.toLowerCase());
    if (paths.some((path) => path === "next.config.js" || path === "next.config.mjs" || path === "next.config.ts")) {
        return "nextjs";
    }
    if (paths.some((path) => path.startsWith("app/") || path.startsWith("pages/") || path.startsWith("src/app/") || path.startsWith("src/pages/"))) {
        return "nextjs";
    }
    if (paths.some((path) => path === "vite.config.js" || path === "vite.config.ts" || path === "vite.config.mjs")) {
        return "vite";
    }

    return null;
}

async function uploadVercelFile(accessToken: string, filePath: string, content: string | Uint8Array): Promise<{ file: string; sha: string; size: number }> {
    const sha = sha1Hex(content);
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
    const size = bytes.length;

    const uploadRes = await fetch("https://api.vercel.com/v2/now/files", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/octet-stream",
            "x-vercel-digest": sha,
        },
        body: bytes,
        signal: AbortSignal.timeout(90_000),
    });

    if (!uploadRes.ok) {
        const text = await uploadRes.text().catch(() => "");
        throw new Error(`Failed to upload ${filePath} to Vercel (${uploadRes.status}): ${text || "unknown"}`);
    }

    return { file: filePath, sha, size };
}

async function uploadVercelFiles(accessToken: string, files: Array<{ file: string; content: string | Uint8Array }>): Promise<Array<{ file: string; sha: string; size: number }>> {
    const results: Array<{ file: string; sha: string; size: number }> = [];
    const batchSize = 16;

    for (let i = 0; i < files.length; i += batchSize) {
        const batch = files.slice(i, i + batchSize);
        const uploaded = await Promise.all(batch.map((item) => uploadVercelFile(accessToken, item.file, item.content)));
        results.push(...uploaded);
    }

    return results;
}

function reportDeployFailure(params: {
    uid: string;
    appId: string;
    appName: string;
    vercelProjectId: string | null;
    vercelProjectName: string | null;
    vercelTeamId: string | undefined;
    statusCode: number;
    code: string;
    message: string;
    extra?: Record<string, unknown>;
}) {
    void captureCriticalEvent({
        source: "internal",
        severity: params.statusCode >= 500 || params.code === "VERCEL_DEPLOY_BODY_TOO_LARGE" ? "critical" : "error",
        alwaysNotifySlack: true,
        statusCode: params.statusCode,
        route: "/api/app-builder/[appId]/deploy",
        method: "POST",
        action: params.code === "VERCEL_DEPLOY_BODY_TOO_LARGE" ? "app_builder_deploy_body_too_large" : "app_builder_deploy_failed",
        userId: params.uid,
        message: params.message,
        errorName: params.code,
        extra: {
            appId: params.appId,
            appName: params.appName,
            vercelProjectId: params.vercelProjectId,
            vercelProjectName: params.vercelProjectName,
            teamId: params.vercelTeamId || null,
            ...params.extra,
        },
    }).catch((err) => {
        console.warn("[app-builder/deploy] failed to report deploy failure to Slack", err);
    });
}

function reportDeploySuccess(params: {
    uid: string;
    appId: string;
    appName: string;
    deploymentUrl: string;
    deploymentId: string | null;
    vercelProjectId: string | null;
    vercelProjectName: string | null;
}) {
    void (async () => {
        let email = "";
        try {
            const authUser = await getAdminAuth().getUser(params.uid);
            email = typeof authUser?.email === "string" ? authUser.email.trim() : "";
        } catch {
            // Fall back to the uid alone; the Slack message must never block the deploy.
        }
        const who = email || params.uid;
        await captureAuditEvent({
            source: "internal",
            severity: "info",
            alwaysNotifySlack: true,
            statusCode: 200,
            route: "/api/app-builder/[appId]/deploy",
            method: "POST",
            action: "app_builder_deploy_succeeded",
            userId: params.uid,
            message: `✅ Deployed "${params.appName}" (${params.appId}) for ${who} · <${params.deploymentUrl}|View live site>`,
            url: params.deploymentUrl,
            extra: {
                appId: params.appId,
                appName: params.appName,
                vercelProjectId: params.vercelProjectId,
                vercelProjectName: params.vercelProjectName,
                deploymentId: params.deploymentId,
                url: params.deploymentUrl,
            },
        });
    })().catch((err) => {
        console.warn("[app-builder/deploy] failed to report deploy success to Slack", err);
    });
}

export async function POST(
    req: NextRequest,
    { params }: any
) {
    return requireSessionAndMaybeCsrf(
        req,
        async ({ uid, req: authedReq }) => {
        const db = getAdminDb();
        const appId = (await Promise.resolve(params))?.appId;

        assertAppBuilderScope(authedReq, uid, appId);

        const docRef = db.collection("kloner_users").doc(uid).collection("kloner_apps").doc(appId);
        const doc = await docRef.get();
        if (!doc.exists) {
            return NextResponse.json({ ok: false, error: "App not found" }, { status: 404 });
        }

        const data = doc.data();
        if (!data) {
            return NextResponse.json({ ok: false, error: "App data not found" }, { status: 404 });
        }
        // Source of truth for ownership is the document path:
        // `kloner_users/{uid}/kloner_apps/{appId}` is already user-scoped.
        // Some legacy/cloned apps may have a stale `userId` field that doesn't match,
        // which should not block deploy.
        const storedUserId = typeof (data as any)?.userId === "string" ? String((data as any).userId).trim() : "";
        if (storedUserId && storedUserId !== uid) {
            const originalUserId = typeof (data as any)?.originalUserId === "string" ? String((data as any).originalUserId).trim() : "";
            console.warn("[app-builder/deploy] app doc userId mismatch; self-healing", {
                uid,
                appId,
                storedUserId,
            });
            try {
                await docRef.set(
                    {
                        userId: uid,
                        ...(originalUserId ? {} : { originalUserId: storedUserId }),
                        updatedAt: new Date(),
                    },
                    { merge: true },
                );
            } catch (e) {
                console.warn("[app-builder/deploy] failed to self-heal app doc userId", { uid, appId, e });
            }
        }

        // Server-side tier guard (never trust client)
        const userSnap = await db.doc(`kloner_users/${uid}`).get();
        let userData = userSnap.exists ? (userSnap.data() as any) : {};

        const normalizeTier = (raw: unknown): "free" | "pro" | "agency" | "enterprise" => {
            const t = typeof raw === "string" ? raw.trim().toLowerCase() : "";
            if (t === "pro" || t === "agency" || t === "enterprise") return t;
            return "free";
        };

        let userTier = normalizeTier(userData?.tier);

        // Self-heal: if Stripe shows paid but tier is still free, force-refresh from Stripe.
        const stripeStatus = typeof userData?.stripeStatus === "string" ? userData.stripeStatus : null;
        const stripeSubId = typeof userData?.stripeSubscriptionId === "string" ? userData.stripeSubscriptionId.trim() : "";
        const stripeCancelAtPeriodEnd = userData?.stripeCancelAtPeriodEnd === true;
        const tierSource = typeof userData?.tierSource === "string" ? userData.tierSource : "";

        const looksPaidButTierFree =
            userTier === "free" &&
            !!stripeSubId &&
            (stripeStatus === "active" || stripeStatus === "trialing");

        const needsDowngradeReconcile =
            userTier !== "free" &&
            ((stripeCancelAtPeriodEnd && !hasPaidCancellationPeriodAccess(userData)) ||
                !stripeSubId ||
                stripeStatus === "canceled" ||
                stripeStatus === "incomplete_expired" ||
                stripeStatus === "paused" ||
                stripeStatus === "past_due" ||
                stripeStatus === "unpaid" ||
                stripeStatus === "incomplete");

        if (looksPaidButTierFree || needsDowngradeReconcile || (tierSource && tierSource !== "stripe")) {
            try {
                const refreshed = await refreshTierFromStripeForUid(uid);
                userTier = refreshed === "pro" || refreshed === "agency" ? refreshed : "free";
                const refreshedUserSnap = await db.doc(`kloner_users/${uid}`).get();
                userData = refreshedUserSnap.exists ? (refreshedUserSnap.data() as any) : {};
            } catch {
                // ignore; fall back to stored tier
            }
        }

        // Same effective paid entitlement as download. Raw userTier is free
        // for a comped Pro (override) account, so it must not gate deploy.
        if (!canDeployProject(userData)) {
            await recordAccountEvent({
                uid, event: "paywall_blocked", source: "/api/app-builder/[appId]/deploy",
                plan: typeof userData.tier === "string" ? userData.tier : null,
                trigger: "deploy", appId, ...accountEventRequestContext(authedReq),
                dedupeKey: `deploy-blocked:${appId}:${new Date().toISOString().slice(0, 13)}`,
            });
            return NextResponse.json(
                {
                    ok: false,
                    error: "Please upgrade your account to deploy projects.",
                    code: "FREE_TIER_DEPLOY_BLOCKED",
                    billingState: userData.stripeStatus || "free",
                },
                { status: 402 }
            );
        }

        const appName = data.name || `app-${appId}`;
        const fileLoadStartedAt = Date.now();
        const projectBytes = await loadProjectFileBytes({ db, uid, appId, app: data });
        console.info("[app-builder/deploy] project files loaded", {
            appId,
            fileCount: Object.keys(projectBytes).length,
            totalBytes: Object.values(projectBytes).reduce((sum, bytes) => sum + bytes.byteLength, 0),
            durationMs: Date.now() - fileLoadStartedAt,
        });
        const files: Record<string, { content: string }> = Object.fromEntries(
            Object.entries(projectBytes).map(([path, bytes]) => [path, { content: Buffer.from(bytes).toString("utf8") }]),
        );
        // Environment variables are synced separately and never uploaded as files.
        const envPaths = Object.keys(data.files || {}).filter(path => /(?:^|\/)\.env\.local$/i.test(path));
        if (envPaths.length) {
            const envFiles = await hydrateAppBuilderFiles({ db, uid, appId, files: Object.fromEntries(envPaths.map(path => [path, data.files[path]])) });
            Object.assign(files, envFiles);
        }

        let vercelProjectId: string | null = data.vercelProjectId ?? null;
        let vercelProjectName: string | null = data.vercelProjectName ?? null;

        // Check Vercel integration
        const integrationRef = db
            .collection("kloner_users")
            .doc(uid)
            .collection("integrations")
            .doc("vercel");

        let integration;
        try {
            integration = await loadVercelIntegration(integrationRef as any);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error || "");
            const encryptionKeyMisconfigured = /Missing KLONER_ENCRYPTION_KEY|Invalid KLONER_ENCRYPTION_KEY length/i.test(detail);
            const encryptedTokenUnreadable = /authenticate data|encrypted blob format|invalid encrypted/i.test(detail);
            if (encryptionKeyMisconfigured) {
                const message = "The deployment service encryption key is misconfigured. Please contact support.";
                reportDeployFailure({
                    uid,
                    appId,
                    appName: String(data.name || `app-${appId}`),
                    vercelProjectId,
                    vercelProjectName,
                    vercelTeamId: undefined,
                    statusCode: 500,
                    code: "VERCEL_ENCRYPTION_KEY_MISCONFIGURED",
                    message,
                    extra: { phase: "load_vercel_integration" },
                });
                return NextResponse.json(
                    { ok: false, error: message, code: "VERCEL_ENCRYPTION_KEY_MISCONFIGURED" },
                    { status: 500 },
                );
            }
            if (!encryptedTokenUnreadable) throw error;

            const message = "Your saved Vercel connection could not be unlocked. Reconnect Vercel from Settings, then retry the deployment.";
            reportDeployFailure({
                uid,
                appId,
                appName: String(data.name || `app-${appId}`),
                vercelProjectId,
                vercelProjectName,
                vercelTeamId: undefined,
                statusCode: 409,
                code: "VERCEL_RECONNECT_REQUIRED",
                message,
                extra: { phase: "load_vercel_integration" },
            });
            return NextResponse.json(
                { ok: false, error: message, code: "VERCEL_RECONNECT_REQUIRED" },
                { status: 409 },
            );
        }
        if (!integration.exists) {
            return NextResponse.json(
                {
                    ok: false,
                    error:
                        "Vercel is not connected for this account. Visit settings to fix this.",
                },
                { status: 400 }
            );
        }

        const accessToken = integration.accessToken;
        const vercelTeamId = typeof integration.data?.vercelTeamId === "string" ? integration.data.vercelTeamId : undefined;

        if (!accessToken) {
            return NextResponse.json(
                {
                    ok: false,
                    error: "Missing Vercel access token for this account.",
                },
                { status: 400 }
            );
        }

        // ───────────────── project name handling ─────────────────
        const rawNameCandidate = appName;
        let projectBaseName = rawNameCandidate
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, "-")
            .replace(/-{2,}/g, "-")
            .replace(/^-+|-+$/g, "");

        if (!projectBaseName) {
            projectBaseName = "kloner-app";
        }

        const resolvedName = projectBaseName;

        const deploymentFramework = detectDeploymentFramework(files as Record<string, { content: string }>);

        // ───────────────── create project if needed ─────────────────
        if (!vercelProjectId) {
            const projectUrl = vercelTeamId
                ? `https://api.vercel.com/v10/projects?teamId=${encodeURIComponent(
                    vercelTeamId
                  )}`
                : "https://api.vercel.com/v10/projects";

            const { response: projectRes, json: projectJson } = await createVercelProject({
                url: projectUrl, token: accessToken, name: resolvedName, appId,
                settings: {
                    ...(deploymentFramework ? { framework: deploymentFramework } : {}),
                    ...(deploymentFramework === "nextjs"
                        ? {
                            buildCommand: "npm run build",
                            devCommand: "npm run dev",
                            outputDirectory: ".next",
                        }
                        : {}),
                    rootDirectory: null,
                },
            });

            if (!projectRes.ok) {
                const vercelErrorMessage = (projectJson as any)?.error?.message || "Failed to create Vercel project";
                const vercelErrorCode = (projectJson as any)?.error?.code;
                const vercelAuthRejected =
                    projectRes.status === 403 ||
                    vercelErrorCode === "forbidden" ||
                    /not authorized/i.test(String(vercelErrorMessage));
                if (vercelAuthRejected) {
                    const message = "Your saved Vercel connection is no longer valid. Reconnect Vercel from Settings, then retry the deployment.";
                    reportDeployFailure({
                        uid,
                        appId,
                        appName,
                        vercelProjectId,
                        vercelProjectName,
                        vercelTeamId,
                        statusCode: 409,
                        code: "VERCEL_RECONNECT_REQUIRED",
                        message,
                        extra: { phase: "create_vercel_project", vercelStatus: projectRes.status, vercelError: vercelErrorMessage },
                    });
                    return NextResponse.json(
                        { ok: false, error: message, code: "VERCEL_RECONNECT_REQUIRED" },
                        { status: 409 },
                    );
                }
                return NextResponse.json(
                    {
                        ok: false,
                        error: vercelErrorMessage,
                    },
                    { status: 400 }
                );
            }

            vercelProjectId = projectJson.id as string;
            vercelProjectName =
                (projectJson.name as string) || resolvedName || "kloner-app";

            // Update app with Vercel project info
            await docRef.update({
                vercelProjectId,
                vercelProjectName,
                updatedAt: new Date(),
            });
        }

        // ───────────────── .env.local -> Vercel env sync (best-effort) ─────────────────
        // Never deploy env files; instead, if the app includes a `.env.local`, push those
        // key/value pairs into the user's Vercel project environment variables.
        try {
            if (vercelProjectId) {
                let envLocalContent: string | null = null;
                for (const [filePath, fileData] of Object.entries(files)) {
                    const lower = String(filePath || "").toLowerCase();
                    const base = lower.split("/").pop() || lower;
                    if (base === ".env.local") {
                        const fileInfo = fileData as { content?: string };
                        envLocalContent = typeof fileInfo?.content === "string" ? fileInfo.content : null;
                        break;
                    }
                }

                if (envLocalContent) {
                    const envVars = parseDotEnv(envLocalContent);
                    for (const [key, value] of Object.entries(envVars)) {
                        // Avoid clobbering Vercel-managed environment variables.
                        if (key === "NODE_ENV") continue;
                        if (key.startsWith("VERCEL_")) continue;

                        await upsertVercelProjectEnvVar({
                            accessToken,
                            teamId: vercelTeamId,
                            projectId: vercelProjectId,
                            key,
                            value,
                            type: "encrypted",
                        });
                    }
                }
            }
        } catch (e) {
            // Do not block deploy on env sync.
            console.warn(".env.local env sync skipped:", e);
        }

        // ───────────────── Supabase env sync (best-effort) ─────────────────
        // If the user connected Supabase, ensure the deployed app has env vars.
        try {
            const supabaseSnap = await db
                .collection("kloner_users")
                .doc(uid)
                .collection("integrations")
                .doc("supabase")
                .get();

            if (supabaseSnap.exists && vercelProjectId) {
                const supabase = supabaseSnap.data() as any;
                const supabaseUrl = typeof supabase?.supabaseUrl === "string" ? supabase.supabaseUrl : "";
                const anonKeyEnc = supabase?.anonKey as EncryptedBlobV1 | null | undefined;
                const serviceRoleEnc = supabase?.serviceRoleKey as EncryptedBlobV1 | null | undefined;

                if (supabaseUrl) {
                    await upsertVercelProjectEnvVar({
                        accessToken,
                        teamId: vercelTeamId,
                        projectId: vercelProjectId,
                        key: "NEXT_PUBLIC_SUPABASE_URL",
                        value: supabaseUrl,
                        type: "encrypted",
                    });
                    await upsertVercelProjectEnvVar({
                        accessToken,
                        teamId: vercelTeamId,
                        projectId: vercelProjectId,
                        key: "SUPABASE_URL",
                        value: supabaseUrl,
                        type: "encrypted",
                    });
                }

                if (anonKeyEnc) {
                    const anonKey = decryptString(anonKeyEnc);
                    await upsertVercelProjectEnvVar({
                        accessToken,
                        teamId: vercelTeamId,
                        projectId: vercelProjectId,
                        key: "NEXT_PUBLIC_SUPABASE_ANON_KEY",
                        value: anonKey,
                        type: "encrypted",
                    });
                }

                if (serviceRoleEnc) {
                    const serviceRoleKey = decryptString(serviceRoleEnc);
                    await upsertVercelProjectEnvVar({
                        accessToken,
                        teamId: vercelTeamId,
                        projectId: vercelProjectId,
                        key: "SUPABASE_SERVICE_ROLE_KEY",
                        value: serviceRoleKey,
                        type: "encrypted",
                    });
                }
            }
        } catch (e) {
            // Do not block deploy on env sync.
            console.warn("Supabase env sync skipped:", e);
        }

        // ───────────────── prepare files for deployment ─────────────────
        const deploymentSourceFiles: Array<{ file: string; content: string | Uint8Array }> = [];

        // Add package.json if not present
        if (deploymentFramework === "nextjs" && !files["package.json"]) {
            const defaultPackageJson = {
                name: resolvedName,
                version: "1.0.0",
                scripts: {
                    dev: "next dev",
                    build: "next build",
                    start: "next start"
                },
                dependencies: {
                    "next": "^14.0.0",
                    "react": "^18.0.0",
                    "react-dom": "^18.0.0"
                }
            };

            deploymentSourceFiles.push({
                file: "package.json",
                content: JSON.stringify(defaultPackageJson, null, 2),
            });
        }

        // NOTE: Do not inject an SPA-style vercel.json rewrite for Next.js.
        // If the user has a vercel.json in their files, we'll deploy it as-is.

        // Convert app files to deployment format
        for (const [filePath, fileData] of Object.entries(files)) {
            // Security: never deploy env files.
            // These may exist locally for dev/preview, but must not be shipped.
            const lower = String(filePath || "").toLowerCase();
            const base = lower.split("/").pop() || lower;
            if (base === ".env" || base.startsWith(".env.")) {
                continue;
            }

            const fileInfo = fileData as { content: string; lastModified: number };
            deploymentSourceFiles.push({
                file: filePath,
                content: projectBytes[filePath] || fileInfo.content,
            });
        }

        let deploymentFiles: Array<{ file: string; sha: string; size: number }> = [];
        try {
            const uploadStartedAt = Date.now();
            deploymentFiles = await uploadVercelFiles(accessToken, deploymentSourceFiles);
            console.info("[app-builder/deploy] Vercel source files uploaded", {
                appId,
                fileCount: deploymentFiles.length,
                durationMs: Date.now() - uploadStartedAt,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            reportDeployFailure({
                uid,
                appId,
                appName,
                vercelProjectId,
                vercelProjectName,
                vercelTeamId,
                statusCode: 502,
                code: "VERCEL_DEPLOY_FILE_UPLOAD_FAILED",
                message: `Failed to upload files to Vercel before deploying: ${message}`,
                extra: {
                    phase: "upload_files",
                    deploymentFileCount: deploymentSourceFiles.length,
                },
            });

            return NextResponse.json(
                {
                    ok: false,
                    error: `Failed to upload files to Vercel before deploying: ${message}`,
                    code: "VERCEL_DEPLOY_FILE_UPLOAD_FAILED",
                },
                { status: 502 },
            );
        }

        // ───────────────── create deployment ─────────────────
        const deployParams = new URLSearchParams();
        if (vercelTeamId) {
            deployParams.set("teamId", vercelTeamId);
        }
        deployParams.set("skipAutoDetectionConfirmation", "1");

        const deployUrl = `https://api.vercel.com/v13/deployments?${deployParams.toString()}`;

        const deployBody: any = {
            name: vercelProjectName || resolvedName || "kloner-app",
            files: deploymentFiles,
            target: "production",
        };

        if (deploymentFramework === "nextjs") {
            deployBody.projectSettings = {
                framework: "nextjs",
                buildCommand: "npm run build",
                devCommand: "npm run dev",
                outputDirectory: ".next",
            };
        }

        const deployBodyBytes = estimateUtf8Bytes(deployBody);
        const bodyLimitBytes = 10 * 1024 * 1024;

        if (deployBodyBytes > bodyLimitBytes) {
            const message = "This deployment is too large for Vercel's request-body limit. The hydrated file payload exceeds 10mb, so the app needs to be reduced or split before it can be deployed.";
            reportDeployFailure({
                uid,
                appId,
                appName,
                vercelProjectId,
                vercelProjectName,
                vercelTeamId,
                statusCode: 413,
                code: "VERCEL_DEPLOY_BODY_TOO_LARGE",
                message,
                extra: {
                    deployBodyBytes,
                    bodyLimitBytes,
                    fileCount: deploymentFiles.length,
                    phase: "create_deployment_preflight",
                },
            });

            return NextResponse.json(
                {
                    ok: false,
                    error: message,
                    code: "VERCEL_DEPLOY_BODY_TOO_LARGE",
                    deployBodyBytes,
                    bodyLimitBytes,
                },
                { status: 413 },
            );
        }

        if (vercelProjectId) {
            deployBody.project = vercelProjectId;
        }

        const createDeploymentStartedAt = Date.now();
        const deployRes = await fetch(deployUrl, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(deployBody),
            signal: AbortSignal.timeout(90_000),
        });

        const deployJson = await deployRes.json().catch(() => ({} as any));
        console.info("[app-builder/deploy] Vercel deployment request completed", {
            appId,
            statusCode: deployRes.status,
            durationMs: Date.now() - createDeploymentStartedAt,
            hasDeploymentId: Boolean((deployJson as any)?.id),
        });

        if (!deployRes.ok) {
            const errorMessage =
                (deployJson as any)?.error?.message ||
                (deployJson as any)?.error ||
                "Failed to deploy to Vercel";

            if (deployRes.status === 413 || /body limit|request-body limit|too large/i.test(String(errorMessage))) {
                const message = "This deployment is too large for Vercel's request-body limit. The hydrated file payload exceeds 10mb, so the app needs to be reduced or split before it can be deployed.";
                reportDeployFailure({
                    uid,
                    appId,
                    appName,
                    vercelProjectId,
                    vercelProjectName,
                    vercelTeamId,
                    statusCode: 413,
                    code: "VERCEL_DEPLOY_BODY_TOO_LARGE",
                    message,
                    extra: {
                        deployBodyBytes,
                        bodyLimitBytes,
                        fileCount: deploymentFiles.length,
                        phase: "create_deployment_response",
                        vercelStatus: deployRes.status,
                        vercelError: errorMessage,
                    },
                });

                return NextResponse.json(
                    {
                        ok: false,
                        error: message,
                        code: "VERCEL_DEPLOY_BODY_TOO_LARGE",
                        deployBodyBytes,
                        bodyLimitBytes,
                    },
                    { status: 413 },
                );
            }

            const deployVercelErrorCode = (deployJson as any)?.error?.code;
            const deployVercelAuthRejected =
                deployRes.status === 403 ||
                deployVercelErrorCode === "forbidden" ||
                /not authorized/i.test(String(errorMessage));
            if (deployVercelAuthRejected) {
                const message = "Your saved Vercel connection is no longer valid. Reconnect Vercel from Settings, then retry the deployment.";
                reportDeployFailure({
                    uid,
                    appId,
                    appName,
                    vercelProjectId,
                    vercelProjectName,
                    vercelTeamId,
                    statusCode: 409,
                    code: "VERCEL_RECONNECT_REQUIRED",
                    message,
                    extra: {
                        deployBodyBytes,
                        bodyLimitBytes,
                        fileCount: deploymentFiles.length,
                        phase: "create_deployment_response",
                        vercelStatus: deployRes.status,
                        vercelError: errorMessage,
                    },
                });
                return NextResponse.json(
                    { ok: false, error: message, code: "VERCEL_RECONNECT_REQUIRED" },
                    { status: 409 },
                );
            }

            reportDeployFailure({
                uid,
                appId,
                appName,
                vercelProjectId,
                vercelProjectName,
                vercelTeamId,
                statusCode: deployRes.status,
                code: "VERCEL_DEPLOY_FAILED",
                message: `Failed to deploy to Vercel: ${errorMessage}`,
                extra: {
                    deployBodyBytes,
                    bodyLimitBytes,
                    fileCount: deploymentFiles.length,
                    phase: "create_deployment_response",
                    vercelStatus: deployRes.status,
                    vercelError: errorMessage,
                },
            });

            return NextResponse.json(
                {
                    ok: false,
                    error: errorMessage,
                    code: "VERCEL_DEPLOY_FAILED",
                },
                { status: deployRes.status >= 400 ? deployRes.status : 400 }
            );
        }

        const deploymentUrl = normalizeDeploymentUrl((deployJson as any)?.url);
        if (!deploymentUrl) {
            return NextResponse.json(
                { ok: false, error: "Vercel deployment created, but no URL was returned." },
                { status: 502 }
            );
        }

        // Update app with deployment info
        await docRef.update({
            lastDeployUrl: deploymentUrl,
            productionUrl: deploymentUrl,
            lastDeploymentId: (deployJson as any)?.id || null,
            lastDeploymentState: (deployJson as any)?.readyState || (deployJson as any)?.state || "building",
            lastDeploymentErrorCode: null,
            lastDeploymentErrorMessage: null,
            lastDeploymentErrorAt: null,
            lastDeploymentUrl: deploymentUrl,
            lastExportedAt: new Date(),
            isDeployed: true,
            updatedAt: new Date(),
        });

        await recordAccountEvent({
            uid, event: "deploy_completed", source: "/api/app-builder/[appId]/deploy",
            plan: typeof userData.tier === "string" ? userData.tier : null,
            trigger: "deploy", appId, ...accountEventRequestContext(authedReq),
        });
        reportDeploySuccess({
            uid,
            appId,
            appName,
            deploymentUrl,
            deploymentId: (deployJson as any)?.id || null,
            vercelProjectId,
            vercelProjectName,
        });

        return NextResponse.json({
            ok: true,
            url: deploymentUrl,
            previewUrl: deploymentUrl,
            deploymentId: (deployJson as any)?.id || null,
            vercelProjectId,
            vercelProjectName
        });
        },
        { csrf: true, methods: ["POST"] }
    );
}
