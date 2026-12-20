// app/api/user-blob/proxy/route.ts
import { NextRequest, NextResponse } from "next/server";
import admin from "firebase-admin";
import type { Bucket } from "@google-cloud/storage";
import crypto from "node:crypto";
import { verifySession } from "../../_lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const BUCKET_NAME =
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ||
    "tracksitechanges-5743f.firebasestorage.app";

let cachedBucket: Bucket | null = null;

function initAdminIfNeeded() {
    if (admin.apps.length) return;

    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT missing");

    let credJson: admin.ServiceAccount;
    try {
        credJson = JSON.parse(raw);
    } catch {
        const decoded = Buffer.from(raw, "base64").toString("utf8");
        credJson = JSON.parse(decoded);
    }

    admin.initializeApp({
        credential: admin.credential.cert(credJson),
        storageBucket: BUCKET_NAME,
    });
}

function getBucket(): Bucket {
    if (cachedBucket) return cachedBucket;
    initAdminIfNeeded();
    cachedBucket = admin.storage().bucket(BUCKET_NAME);
    return cachedBucket;
}

function normalizeHtmlEntityEncoding(value: string): string {
    return String(value || "").replace(/&amp;/g, "&");
}

function parseFirebaseStorageObjectUrl(firebaseUrl: string): { bucket: string; objectPath: string } | null {
    try {
        const url = new URL(normalizeHtmlEntityEncoding(firebaseUrl));

        if (
            !(
                url.hostname === "firebasestorage.googleapis.com" ||
                url.hostname === "storage.googleapis.com"
            )
        ) {
            return null;
        }

        const v0Match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
        if (v0Match) {
            return {
                bucket: decodeURIComponent(v0Match[1]),
                objectPath: decodeURIComponent(v0Match[2]),
            };
        }

        const gsMatch = url.pathname.match(/^\/([^/]+)\/(.+)$/);
        if (gsMatch) {
            return {
                bucket: decodeURIComponent(gsMatch[1]),
                objectPath: decodeURIComponent(gsMatch[2]),
            };
        }

        return null;
    } catch {
        return null;
    }
}

function tokenMatches(provided: string, stored: string): boolean {
    if (!provided || !stored) return false;
    const a = Buffer.from(provided); const b = Buffer.from(stored);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function GET(req: NextRequest) {
    try {
        const { searchParams } = new URL(req.url);
        const firebaseUrl = normalizeHtmlEntityEncoding(searchParams.get("url") || "");
        if (!firebaseUrl) return NextResponse.json({ error: "Missing url parameter" }, { status: 400 });
        const parsed = parseFirebaseStorageObjectUrl(firebaseUrl);
        if (!parsed) return NextResponse.json({ error: "Invalid URL" }, { status: 400 });
        if (parsed.bucket !== BUCKET_NAME) return NextResponse.json({ error: "Invalid bucket" }, { status: 400 });

        // Authorized only for the owning session (kloner_images/<uid>/...)
        // or a caller presenting the file's Firebase download token, which
        // is how public gallery/preview image URLs already work.
        const ownerUid = parsed.objectPath.startsWith("kloner_images/")
            ? parsed.objectPath.split("/")[1] || "" : "";
        let providedToken = "";
        try { providedToken = new URL(firebaseUrl).searchParams.get("token") || ""; } catch { providedToken = ""; }
        let authorized = false;
        if (ownerUid) {
            try {
                const session = await verifySession(req);
                authorized = session.uid === ownerUid;
            } catch { authorized = false; }
        }
        if (!authorized && !providedToken) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const bucket = getBucket();
        const file = bucket.file(parsed.objectPath);
        const [metadata] = await file.getMetadata().catch(() => [null as any]);
        if (!metadata) {
            // Do not reveal whether a private file exists to a caller who
            // is not the owner: same response as a wrong download token.
            if (!authorized) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
            return NextResponse.json({ error: "Not found" }, { status: 404 });
        }
        if (!authorized) {
            const stored = String(metadata?.metadata?.firebaseStorageDownloadTokens || "");
            authorized = stored.split(",").some((tok: string) => tokenMatches(providedToken, tok.trim()));
        }
        if (!authorized) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

        const [imageBuffer] = await file.download();
        return new NextResponse(new Uint8Array(imageBuffer), {
            status: 200,
            headers: {
                "Content-Type": metadata?.contentType || "application/octet-stream",
                "Cache-Control": "private, max-age=3600",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'none'; sandbox",
            },
        });
    } catch (err: any) {
        console.error("Image proxy error:", err);
        return NextResponse.json({ error: "proxy_failed" }, { status: 500 });
    }
}
