// app/api/app-builder/[appId]/update-file/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { assertAppBuilderScope } from "../../../_lib/appBuilderScope";
import {
    buildAppBuilderFileStoragePath,
    hydrateAppBuilderFiles,
    readAppBuilderHtmlStorageText,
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

// The visual editor and the AI machine preview can resolve the site
// entry through different paths: Custom edits the file it was given
// (often public/index.html) while the machine serves the other copy
// (index.html), or the reverse. Saving only one copy leaves the two
// editors permanently diverged (Dec 13 2026 live test: Custom showed
// the edit, AI preview kept the full pre-edit original). An entry save
// therefore mirrors to every existing entry copy.
function entryMirrorPaths(data: any, sanitizedPath: string): string[] {
    const lower = sanitizedPath.toLowerCase();
    const isEntry = lower === "index.html" || lower === "index.htm" ||
        lower === "public/index.html" || lower === "public/index.htm";
    if (!isEntry) return [sanitizedPath];
    const known = new Set<string>([sanitizedPath]);
    for (const candidate of ["index.html", "index.htm", "public/index.html", "public/index.htm"]) {
        if (data?.files && Object.prototype.hasOwnProperty.call(data.files, candidate)) {
            known.add(candidate);
        }
    }
    // Only mirror to copies that already exist: inventing a root
    // index.html in a Next app could change what the machine serves.
    // The htmlStoragePath blob refresh below covers synthesized entry
    // copies that have no files-map record.
    return Array.from(known);
}

// Visible-text length of an HTML document, for the shrink guard below.
// Tags, scripts, and styles do not count: the Dec 14 2026 body loss kept
// the heading and dropped every paragraph, which is a text collapse even
// when the surrounding markup shell survives.
function visibleTextLength(html: string): number {
    return String(html || "")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim().length;
}

function isEntryHtmlPath(path: string): boolean {
    const lower = String(path || "").toLowerCase();
    return lower === "index.html" || lower === "index.htm" ||
        lower === "public/index.html" || lower === "public/index.htm";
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

        const mirrorPaths = entryMirrorPaths(data, sanitizedPath);

        // Shrink guard + restore point for entry saves (card 386 body
        // loss, Dec 14 2026). Custom can resolve a heading-only entry
        // copy while the fuller copy is what the preview serves; the
        // save then mirrors that partial document over every entry
        // copy, the manifest, the shards, and the htmlStoragePath blob,
        // so no source survives to revert to. Before any of that
        // overwriting: hydrate the existing copies the same way reads
        // do, refuse a save whose visible text collapses versus the
        // fullest existing copy, and otherwise snapshot the before
        // state as a restore point so a bad save is recoverable.
        if (isEntryHtmlPath(sanitizedPath)) {
            const existing = await hydrateAppBuilderFiles({
                db,
                uid,
                appId,
                files: (data.files || {}) as any,
                fileManifest: (data as any).fileManifest || null,
                fileStorageCollection: typeof (data as any).fileStorageCollection === "string" ? (data as any).fileStorageCollection : null,
                fileStorageMode: typeof (data as any).fileStorageMode === "string" ? (data as any).fileStorageMode : null,
                containerCode: typeof (data as any).containerCode === "string" ? (data as any).containerCode : null,
                htmlStoragePath: (data as any).htmlStoragePath || null,
                htmlEditIndex: (data as any).htmlEditIndex,
            }).catch(() => null);
            const before: Record<string, string | null> = {};
            let fullestText = 0;
            for (const mirrorPath of mirrorPaths) {
                const prior = typeof existing?.[mirrorPath]?.content === "string"
                    ? existing[mirrorPath].content
                    : (typeof data?.files?.[mirrorPath]?.content === "string" ? data.files[mirrorPath].content : null);
                before[mirrorPath] = prior;
                if (prior) fullestText = Math.max(fullestText, visibleTextLength(prior));
            }
            const incomingText = visibleTextLength(normalized.content);
            // Only a collapse counts: the fullest copy had real body
            // text and the save keeps under 40% of it. Ordinary edits
            // and small pages never trip this; a heading-only document
            // mirrored over a full page always does.
            if (fullestText >= 200 && incomingText < fullestText * 0.4) {
                console.error("[app-builder/update-file] shrink guard refused entry save", {
                    appId,
                    path: sanitizedPath,
                    fullestText,
                    incomingText,
                });
                return NextResponse.json(
                    { error: "This save would remove most of the page text, so it was not applied. Reload the editor and try the edit again." },
                    { status: 409 },
                );
            }
            const beforeBytes = Object.values(before).reduce(
                (sum, value) => sum + (value ? Buffer.byteLength(value, "utf8") : 0), 0);
            const changed = mirrorPaths.some((mirrorPath) => before[mirrorPath] !== normalized.content);
            // Firestore documents cap at 1MB; oversized before-states
            // skip the inline snapshot rather than fail the save. The
            // shrink guard above still protects those pages.
            if (changed && beforeBytes > 0 && beforeBytes <= 800_000) {
                await docRef.collection("restore_points").add({
                    label: "Before visual editor save",
                    source: "visual-editor",
                    createdAt: new Date(),
                    kept: false,
                    paths: mirrorPaths,
                    before,
                    after: Object.fromEntries(mirrorPaths.map((mirrorPath) => [mirrorPath, normalized.content])),
                }).catch((error: unknown) => {
                    // A failed snapshot must not block the edit itself;
                    // the guard already refused the destructive shape.
                    console.error("[app-builder/update-file] restore point failed", { appId, error: String(error) });
                });
            }
        }

        if (usesShardedFiles) {
            const collectionName = typeof data?.fileStorageCollection === "string" && data.fileStorageCollection.trim()
                ? data.fileStorageCollection.trim()
                : "file_blobs";
            const blobCol = docRef.collection(collectionName);
            for (const mirrorPath of mirrorPaths) {
                const existing = await blobCol.where("path", "==", mirrorPath).get();

                const existingDocs = existing.empty ? [] : existing.docs;
                const existingData = existingDocs[0]?.data() || {};
                const payload = {
                    ...existingData,
                    path: mirrorPath,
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
                } else if (mirrorPath === sanitizedPath) {
                    await blobCol.add(payload);
                }
            }
        }

        // Write every authoritative source hydration reads, in one doc
        // update: files map, manifest entry, and (for the primary HTML
        // file) the htmlStoragePath blob. Writing only one source let
        // hydration resurrect pre-edit content from another.
        const nextFiles = { ...(data?.files || {}) };
        for (const mirrorPath of mirrorPaths) {
            nextFiles[mirrorPath] = shouldUseStorage
                ? {
                    content: "",
                    lastModified: savedAt,
                    storagePath,
                }
                : { content: normalized.content, lastModified: savedAt };
        }

        let manifestUpdate = { manifest: data?.fileManifest, matched: false };
        for (const mirrorPath of mirrorPaths) {
            const step = updateManifestEntryContent(
                manifestUpdate.manifest,
                mirrorPath,
                normalized.content,
                shouldUseStorage ? storagePath : "",
                savedAt,
            );
            manifestUpdate = { manifest: step.manifest, matched: manifestUpdate.matched || step.matched };
        }

        const htmlStoragePath = typeof data?.htmlStoragePath === "string" ? data.htmlStoragePath.trim() : "";
        const htmlPaths = Object.keys(data?.files || {}).filter((path) => /\.html?$/i.test(path));
        // Entry saves ALWAYS refresh the htmlStoragePath blob. The old
        // gate skipped it whenever multiple HTML files existed and the
        // saved path already had content, which is exactly the shape of
        // a cloned site: Custom reload read the updated files map while
        // backend machine hydration kept serving the pre-edit blob.
        const isPrimaryHtmlSave =
            isEntryHtmlPath(sanitizedPath) ||
            (/\.html?$/i.test(sanitizedPath) && htmlPaths.length <= 1);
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
            // Backend loadShardedAppFiles caches by
            // fileStorageUpdatedAt || updatedAt (120s TTL). Bumping only
            // updatedAt left the cache key unchanged when
            // fileStorageUpdatedAt existed, so machine hydration could
            // serve pre-edit HTML after a visual-editor save.
            fileStorageUpdatedAt: new Date(),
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
                const mismatched = mirrorPaths.filter(
                    (mirrorPath) => String(hydrated?.[mirrorPath]?.content || "").trim() !== normalized.content.trim(),
                );
                let blobMismatch = false;
                if (htmlStoragePath && isPrimaryHtmlSave) {
                    const blobContent = await readAppBuilderHtmlStorageText(htmlStoragePath);
                    blobMismatch = String(blobContent || "").trim() !== normalized.content.trim();
                }
                if (mismatched.length || blobMismatch) {
                    console.error("[app-builder/update-file] read-back verification failed", {
                        appId,
                        path: sanitizedPath,
                        mismatched,
                        blobMismatch,
                        savedBytes: normalized.content.length,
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
