// app/api/app-builder/[appId]/update-file/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { assertAppBuilderScope } from "../../../_lib/appBuilderScope";
import {
    buildAppBuilderFileStoragePath,
    hydrateAppBuilderFiles,
    writeStorageText,
} from "../../../_lib/htmlStorage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INLINE_FIRESTORE_LIMIT_BYTES = 900_000;

function isEnvPath(path: string): boolean {
    const lower = String(path || "").toLowerCase();
    const base = lower.split("/").pop() || lower;
    return base === ".env" || base.startsWith(".env.");
}

function sanitizeRelativePath(input: unknown): string | null {
    const raw = typeof input === "string" ? input.trim() : "";
    if (!raw) return null;
    if (raw.startsWith("/")) return null;
    if (raw.includes("\\")) return null;

    const parts = raw.split("/");
    for (const part of parts) {
        if (!part) return null;
        if (part === "." || part === "..") return null;
    }

    return raw;
}

function normalizeJsTsConfig(path: string, content: string): { ok: true; content: string } | { ok: false; error: string } {
    const lower = path.toLowerCase();
    const isConfig = lower === "tsconfig.json" || lower.endsWith("/tsconfig.json") || lower === "jsconfig.json" || lower.endsWith("/jsconfig.json");
    if (!isConfig) return { ok: true, content };

    let parsed: any;
    try {
        parsed = JSON.parse(content);
    } catch {
        return { ok: false, error: "Invalid JSON in tsconfig/jsconfig." };
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, error: "tsconfig/jsconfig must be a JSON object." };
    }

    // Next's dev bundler can crash if compilerOptions is missing (it reads baseUrl without null checks).
    if (!parsed.compilerOptions || typeof parsed.compilerOptions !== "object" || Array.isArray(parsed.compilerOptions)) {
        parsed.compilerOptions = {};
    }

    return { ok: true, content: JSON.stringify(parsed, null, 2) + "\n" };
}

function usesShardedFileStorage(data: any): boolean {
    return data?.fileStorageMode === "sharded" || Boolean(data?.fileManifest) || Boolean(data?.fileStorageCollection);
}

function entryPathOf(record: any): string {
    if (!record || typeof record !== "object") return "";
    const raw = record.path || record.filePath || record.targetPath || record.htmlPath || record.entryPath;
    return typeof raw === "string" ? raw.trim().replace(/^\/+/, "") : "";
}

// Hydration reads the manifest as an authoritative source. A save that
// only writes the shard blob / files map leaves pre-edit inline content
// in the manifest entry, and hydration resurrects it, silently
// discarding the edit (visual editor sync loss, Dec 13 2026). Update
// every manifest entry for the saved path in the same write.
function updateManifestEntryContent(
    manifest: any,
    path: string,
    content: string,
    storagePath: string,
    lastModified: number,
): { manifest: any; matched: boolean } {
    if (!manifest || typeof manifest !== "object") return { manifest, matched: false };
    let cloned: any;
    try {
        cloned = JSON.parse(JSON.stringify(manifest));
    } catch {
        return { manifest, matched: false };
    }
    let matched = false;
    const walk = (node: any) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
            for (const item of node) walk(item);
            return;
        }
        if (entryPathOf(node) === path && ("content" in node || "inline" in node || "storagePath" in node || "kind" in node)) {
            node.content = storagePath ? "" : content;
            node.inline = !storagePath;
            if (storagePath) node.storagePath = storagePath;
            else delete node.storagePath;
            node.lastModified = lastModified;
            matched = true;
        }
        for (const nested of Object.values(node)) walk(nested);
    };
    walk(cloned);
    return { manifest: cloned, matched };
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

        // Prevent request tampering: must match the active app scope cookie.
        assertAppBuilderScope(authedReq, uid, appId);

        const body = await req.json();
        const { path, content } = body;

        const sanitizedPath = sanitizeRelativePath(path);
        if (!sanitizedPath || typeof content !== "string") {
            return NextResponse.json({ error: "Invalid request" }, { status: 400 });
        }

        if (isEnvPath(sanitizedPath)) {
            return NextResponse.json(
                { error: "Refusing to write .env files. Use Vercel env vars for deploy, and preview env sync for local preview." },
                { status: 400 },
            );
        }

        const normalized = normalizeJsTsConfig(sanitizedPath, content);
        if (!normalized.ok) {
            return NextResponse.json({ error: normalized.error }, { status: 400 });
        }

        const docRef = db.collection("kloner_users").doc(uid).collection("kloner_apps").doc(appId);
        const doc = await docRef.get();
        if (!doc.exists) {
            return NextResponse.json({ error: "App not found" }, { status: 404 });
        }

        const data = doc.data();
        if (!data) {
            return NextResponse.json({ error: "App data not found" }, { status: 404 });
        }

        const usesShardedFiles = usesShardedFileStorage(data);
        const contentBytes = Buffer.byteLength(normalized.content, "utf8");
        const shouldUseStorage = contentBytes > INLINE_FIRESTORE_LIMIT_BYTES;
        const storagePath = shouldUseStorage
            ? buildAppBuilderFileStoragePath({
                uid,
                appId,
                filePath: sanitizedPath,
            })
            : "";

        if (shouldUseStorage) {
            await writeStorageText({
                storagePath,
                content: normalized.content,
                contentType: /\.html?$/i.test(sanitizedPath) ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
            });
        }

        const savedAt = Date.now();

        if (usesShardedFiles) {
            const collectionName = typeof data?.fileStorageCollection === "string" && data.fileStorageCollection.trim()
                ? data.fileStorageCollection.trim()
                : "file_blobs";
            const blobCol = docRef.collection(collectionName);
            const existing = await blobCol.where("path", "==", sanitizedPath).get();

            const existingDocs = existing.empty ? [] : existing.docs;
            const existingData = existingDocs[0]?.data() || {};
            const payload = {
                ...existingData,
                path: sanitizedPath,
                content: shouldUseStorage ? "" : normalized.content,
                encoding: "utf8",
                inline: !shouldUseStorage,
                kind: typeof existingData?.kind === "string" ? existingData.kind : "text",
                ...(shouldUseStorage ? { storagePath } : {}),
                lastModified: savedAt,
                updatedAt: new Date(),
            };
            if (!shouldUseStorage) delete (payload as any).storagePath;

            if (existingDocs.length) {
                // Update every duplicate blob doc for this path: hydration
                // indexes by path and a stale duplicate can win.
                for (const docSnap of existingDocs) {
                    await docSnap.ref.set(payload, { merge: true });
                }
            } else {
                await blobCol.add(payload);
            }
        }

        // Write every authoritative source hydration reads, in one doc
        // update: files map, manifest entry, and (for the primary HTML
        // file) the htmlStoragePath blob. Writing only one source let
        // hydration resurrect pre-edit content from another.
        const nextFiles = { ...(data?.files || {}) };
        nextFiles[sanitizedPath] = shouldUseStorage
            ? {
                content: "",
                lastModified: savedAt,
                storagePath,
            }
            : { content: normalized.content, lastModified: savedAt };

        const manifestUpdate = updateManifestEntryContent(
            data?.fileManifest,
            sanitizedPath,
            normalized.content,
            shouldUseStorage ? storagePath : "",
            savedAt,
        );

        const htmlStoragePath = typeof data?.htmlStoragePath === "string" ? data.htmlStoragePath.trim() : "";
        const htmlPaths = Object.keys(data?.files || {}).filter((path) => /\.html?$/i.test(path));
        const isPrimaryHtmlSave =
            /\.html?$/i.test(sanitizedPath) &&
            (htmlPaths.length <= 1 || !String(data?.files?.[sanitizedPath]?.content || "").trim());
        if (htmlStoragePath && isPrimaryHtmlSave) {
            await writeStorageText({
                storagePath: htmlStoragePath,
                content: normalized.content,
                contentType: "text/html; charset=utf-8",
            });
        }

        await docRef.update({
            files: nextFiles,
            ...(manifestUpdate.matched ? { fileManifest: manifestUpdate.manifest } : {}),
            updatedAt: new Date(),
        });

        // Read-back verification: hydrate exactly as the files/preview
        // routes do and confirm the saved content is what hydration
        // returns. A mismatch must fail loudly (client alerts and vetoes
        // the editor switch) instead of silently discarding the edit.
        if (normalized.content.trim()) {
            const verifyDoc = await docRef.get();
            const verifyData = verifyDoc.exists ? verifyDoc.data() : null;
            if (verifyData) {
                const hydrated = await hydrateAppBuilderFiles({
                    db,
                    uid,
                    appId,
                    files: (verifyData.files || {}) as any,
                    fileManifest: (verifyData as any).fileManifest || null,
                    fileStorageCollection: typeof (verifyData as any).fileStorageCollection === "string" ? (verifyData as any).fileStorageCollection : null,
                    fileStorageMode: typeof (verifyData as any).fileStorageMode === "string" ? (verifyData as any).fileStorageMode : null,
                    containerCode: typeof (verifyData as any).containerCode === "string" ? (verifyData as any).containerCode : null,
                    htmlStoragePath: (verifyData as any).htmlStoragePath || null,
                    htmlEditIndex: (verifyData as any).htmlEditIndex,
                });
                const hydratedContent = String(hydrated?.[sanitizedPath]?.content || "");
                if (hydratedContent.trim() !== normalized.content.trim()) {
                    console.error("[app-builder/update-file] read-back verification failed", {
                        appId,
                        path: sanitizedPath,
                        savedBytes: normalized.content.length,
                        hydratedBytes: hydratedContent.length,
                    });
                    return NextResponse.json(
                        { error: "Save did not persist. Please try again." },
                        { status: 500 },
                    );
                }
            }
        }

        return NextResponse.json({ success: true });
        },
        { csrf: true, methods: ["POST"] }
    );
}
