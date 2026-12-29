// app/api/support/close/route.ts
import { NextRequest, NextResponse } from "next/server";
import admin from "firebase-admin";
import { getAdminDb } from "../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { captureCriticalEvent, captureException } from "@/lib/observability";

const CHAT_COLLECTION = "support_chats";
const INBOX_COLLECTION = "support_inbox";

export async function POST(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid }) => {
    try {
        const body = await req.json().catch(() => ({}));
        const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
        const by =
            body.by === "agent" || body.by === "user" || body.by === "system"
                ? body.by
                : "user";

        if (!chatId) {
            await captureCriticalEvent({
                source: "vercel",
                severity: "error",
                statusCode: 400,
                route: req.nextUrl?.pathname,
                method: "POST",
                action: "support.close",
                message: "Missing chatId",
                service: "support-chat",
                url: req.url,
            });
            return NextResponse.json({ ok: false, error: "Missing chatId" }, { status: 400 });
        }

        const db = getAdminDb();
        const nowTs = admin.firestore.Timestamp.now();

        const chatRef = db.collection(CHAT_COLLECTION).doc(chatId);
        const inboxRef = db.collection(INBOX_COLLECTION).doc(chatId);

        const chatSnap = await chatRef.get();
        if (!chatSnap.exists || chatSnap.data()?.userId !== uid) {
            return NextResponse.json({ ok: false, error: "Chat not found" }, { status: 404, headers: { "x-observability-skip-status-alert": "1" } });
        }

        await chatRef.set(
            {
                status: "closed",
                closedAt: nowTs,
                closedBy: by,
                updatedAt: nowTs,
                unreadCount: 0,
                inactivityPromptAt: admin.firestore.FieldValue.delete(),
                pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
            } as any,
            { merge: true }
        );

        await inboxRef.set(
            {
                status: "closed",
                closedAt: nowTs,
                closedBy: by,
                updatedAt: nowTs,
                unreadCount: 0,
            } as any,
            { merge: true }
        );

        return NextResponse.json({ ok: true });
    } catch (err) {
        console.error("support close POST failed", err);
        await captureException({
            source: "vercel",
            error: err,
            route: req.nextUrl?.pathname,
            method: "POST",
            action: "support.close",
            statusCode: 500,
            service: "support-chat",
            url: req.url,
        });
        return NextResponse.json({ ok: false, error: "Failed to close chat" }, { status: 500 });
    }
    });
}
