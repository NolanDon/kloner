// app/api/support/chat/route.ts
import { NextRequest, NextResponse } from "next/server";
import admin from "firebase-admin";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { getAdminDb } from "../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { captureCriticalEvent, captureException } from "@/lib/observability";
import { recordGeminiUsage } from "@/lib/geminiUsage";
import { buildSupportPolicyContext, detectSupportEscalation, getDeterministicSupportAnswer, isHumanSupportOpen, SUPPORT_HOURS_TEXT } from "@/src/lib/supportRag";
import { checkSupportChatAccount } from "@/app/api/_lib/supportChatAbuse";
import { getClientIp } from "../../_lib/route-guard";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
const geminiClient = GEMINI_API_KEY ? new GoogleGenerativeAI(GEMINI_API_KEY) : null;

const GEMINI_CHAT_MODEL = "gemini-2.5-flash-lite";
const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";

// A hung Gemini call must not hang the helper: each generate attempt times
// out, transient failures (429/5xx/timeout/network) retry once, and the
// embedding lookup times out fast so lexical ranking still gets a chance.
const GEMINI_CHAT_TIMEOUT_MS = 15_000;
const GEMINI_EMBEDDING_TIMEOUT_MS = 5_000;
const GEMINI_CHAT_MAX_ATTEMPTS = 2;
const GEMINI_CHAT_RETRY_DELAY_MS = 500;

type Sender = "user" | "ai" | "agent" | "system";

type MessageDoc = {
    sender: Sender;
    text: string;
    createdAt: FirebaseFirestore.Timestamp;
};

const CHAT_COLLECTION = "support_chats";
const SUPPORT_DOC_COLLECTION = "support_doc";

// ---------- support_doc cache ----------
// support_doc docs + embeddings change rarely (admin-edited docs only), so the
// collection is cached in module memory for 5 minutes instead of re-reading it
// on every POST. Manual invalidation: there is no invalidation hook — an edit
// takes up to 5 minutes to reach replies, or redeploy to clear it immediately
// (module memory resets on a fresh instance).
const SUPPORT_DOCS_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedSupportDocs: { docs: SupportDoc[]; loadedAtMs: number } | null = null;

// ---------- inactivity controls ----------
const INACTIVITY_PROMPT_MS = 5 * 60 * 1000;   // 5 minutes
const PROMPT_GRACE_MS = 2 * 60 * 1000;        // 2 minutes after the prompt
const INACTIVITY_AUTO_CLOSE_MS = 15 * 60 * 1000; // 15 minutes total idle time

// The widget polls every 2.5s, so the inactivity check used to run on every
// poll (plus a second chat-doc re-read each time). It now runs at most once a
// minute per warm instance (module-level timestamp guard, set before awaiting
// so concurrent polls cannot both run it). A prompt/auto-close can land up to
// ~60s late on a warm instance; the 5/15-minute thresholds are unchanged.
const INACTIVITY_CHECK_MIN_MS = 60 * 1000;
let lastInactivityCheckAtMs = 0;

const STILL_THERE_TEXT =
    "Still there? Reply to keep this chat open. If you don’t respond, it will auto-close soon.";

type SupportDoc = {
    id: string;
    text: string;
    embedding?: number[];
};

function isGeminiSafetyOrRecitationError(err: unknown): boolean {
    const msg = String((err as any)?.message ?? err ?? "").toLowerCase();
    return (
        msg.includes("candidate was blocked") ||
        msg.includes("blocked") ||
        msg.includes("safety") ||
        msg.includes("policy") ||
        msg.includes("recitation")
    );
}

// Numeric HTTP status from a Gemini SDK error, however it is carried:
// GoogleGenerativeAIFetchError.status, a numeric/string statusCode, or the
// "[400 Bad Request]" prefix the SDK puts in its message. Null when unknown
// (network failure, abort/timeout).
function geminiErrorStatus(err: unknown): number | null {
    const raw =
        (err as any)?.status ?? (err as any)?.statusCode ?? (err as any)?.response?.status;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && /^\d{3}$/.test(raw.trim())) return Number(raw.trim());
    const msg = String((err as any)?.message ?? err ?? "");
    const match = msg.match(/\[(\d{3})\b/) ?? msg.match(/\bstatus(?: code)?[: ]+(\d{3})\b/i);
    return match ? Number(match[1]) : null;
}

// Retry only what a second attempt can plausibly fix: 429, 5xx, and
// timeout/network failures with no HTTP status. Never retry 400/401/403/404
// (bad request / invalid key / unknown model) or safety/recitation blocks.
function isTransientGeminiError(err: unknown): boolean {
    const status = geminiErrorStatus(err);
    // An HTTP status decides first: a 403 "API key blocked" is a key failure
    // (no retry, logged), not a candidate safety block. True safety errors
    // come from response.text() and carry no status.
    if (status !== null) return status === 429 || status >= 500;
    if (isGeminiSafetyOrRecitationError(err)) return false;
    const name = String((err as any)?.name ?? "");
    const code = String((err as any)?.code ?? (err as any)?.cause?.code ?? "");
    const msg = String((err as any)?.message ?? err ?? "").toLowerCase();
    return (
        name === "GoogleGenerativeAIAbortError" ||
        name === "AbortError" ||
        name === "TimeoutError" ||
        /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_)/.test(code) ||
        msg.includes("request aborted") ||
        msg.includes("timed out") ||
        msg.includes("timeout") ||
        msg.includes("fetch failed") ||
        msg.includes("network") ||
        msg.includes("socket hang up")
    );
}

// Error text safe for logs/Slack: no URLs (SDK messages embed the request
// URL), no key-looking values, bounded length, never user text.
function sanitizedGeminiErrorMessage(err: unknown): string {
    return String((err as any)?.message ?? err ?? "Unknown Gemini error")
        .replace(/https?:\/\/\S+/g, "[url]")
        .replace(/\b(key|api[_-]?key|token)=[^\s&]+/gi, "$1=[redacted]")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300);
}

type GenerateSupportReplyResult = { text: string; attempts: number };

async function generateSupportReply(
    modelName: string,
    systemPrompt: string,
    chatHistory: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
    uid?: string,
): Promise<GenerateSupportReplyResult> {
    if (!geminiClient) {
        // No key configured: not transient, no attempt was made. The caller
        // logs it and answers from the docs instead of dead-ending the user.
        const err = new Error("Gemini client not initialized") as Error & {
            status?: number;
            supportChatAttempts?: number;
        };
        err.status = 503;
        err.supportChatAttempts = 0;
        throw err;
    }

    let lastErr: unknown = null;
    let attemptsMade = 0;
    for (let attempt = 1; attempt <= GEMINI_CHAT_MAX_ATTEMPTS; attempt++) {
        attemptsMade = attempt;
        const attemptStartedAt = Date.now();
        try {
            // Fresh model/chat per attempt: a failed ChatSession queues later
            // sends behind its internal send promise.
            const model = geminiClient.getGenerativeModel({
                model: modelName,
                systemInstruction: systemPrompt,
            });
            const chat = model.startChat({ history: chatHistory });
            // SDK requestOptions timeout (SingleRequestOptions on sendMessage).
            const result = await chat.sendMessage("", { timeout: GEMINI_CHAT_TIMEOUT_MS });
            const text = result.response.text().trim();
            if (!text) {
                await recordGeminiUsage({
                    uid, route: "/api/support/chat", action: `support_chat_attempt_${attempt}`,
                    model: modelName, status: "failed", statusCode: 502,
                    durationMs: Date.now() - attemptStartedAt,
                    usageMetadata: (result.response as any)?.usageMetadata || null,
                    candidates: (result.response as any)?.candidates || [],
                });
                const emptyErr = new Error("Gemini returned an empty reply") as Error & {
                    status?: number;
                    geminiUsageRecorded?: boolean;
                };
                emptyErr.status = 502;
                emptyErr.geminiUsageRecorded = true;
                throw emptyErr;
            }
            await recordGeminiUsage({
                uid, route: "/api/support/chat", action: `support_chat_attempt_${attempt}`,
                model: modelName, status: "success", statusCode: 200,
                durationMs: Date.now() - attemptStartedAt,
                usageMetadata: (result.response as any)?.usageMetadata || null,
                candidates: (result.response as any)?.candidates || [],
            });
            return { text, attempts: attempt };
        } catch (err) {
            if (!(err as any)?.geminiUsageRecorded) {
                await recordGeminiUsage({
                    uid, route: "/api/support/chat", action: `support_chat_attempt_${attempt}`,
                    model: modelName, status: "failed",
                    statusCode: geminiErrorStatus(err) || 502,
                    durationMs: Date.now() - attemptStartedAt,
                });
            }
            lastErr = err;
            if (attempt >= GEMINI_CHAT_MAX_ATTEMPTS || !isTransientGeminiError(err)) break;
            await new Promise((resolve) => setTimeout(resolve, GEMINI_CHAT_RETRY_DELAY_MS));
        }
    }

    const failure = (lastErr instanceof Error ? lastErr : new Error(String(lastErr))) as Error & {
        supportChatAttempts?: number;
    };
    failure.supportChatAttempts = attemptsMade;
    throw failure;
}

function cosineSim(a: number[], b: number[]): number {
    let dot = 0;
    let na = 0;
    let nb = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const av = a[i];
        const bv = b[i];
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function loadSupportDocs(db: FirebaseFirestore.Firestore): Promise<SupportDoc[]> {
    const nowMs = Date.now();
    if (cachedSupportDocs && nowMs - cachedSupportDocs.loadedAtMs < SUPPORT_DOCS_CACHE_TTL_MS) {
        return cachedSupportDocs.docs;
    }
    const snap = await db.collection(SUPPORT_DOC_COLLECTION).get();
    const docs = snap.docs
        .map((d) => {
            const data = d.data() as any;
            const text = (data.text as string) || "";
            const embedding = Array.isArray(data.embedding) ? (data.embedding as number[]) : undefined;
            return { id: d.id, text, embedding };
        })
        .filter((d) => d.text);
    cachedSupportDocs = { docs, loadedAtMs: nowMs };
    return docs;
}

type DocsContext = {
    // Prompt context blob for Gemini, or null when nothing relevant.
    context: string | null;
    // Top ranked docs (vector when embedding worked, lexical otherwise),
    // kept so a Gemini outage can still answer from the doc snippets.
    topDocs: SupportDoc[];
};

async function buildContextFromDocs(question: string): Promise<DocsContext> {
    const db = getAdminDb();
    const docs = await loadSupportDocs(db);
    if (!docs.length) {
        console.warn("[support-chat] No support docs loaded from database");
        return { context: null, topDocs: [] };
    }

    const normalizedQuestion = question.trim().toLowerCase();
    if (!normalizedQuestion) return { context: null, topDocs: [] };

    const tokenize = (text: string): string[] =>
        text
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, " ")
            .split(/\s+/)
            .filter((token) => token.length >= 3);

    const keywordScore = (query: string, body: string): number => {
        const queryTokens = tokenize(query);
        const bodyTokens = tokenize(body);
        if (!queryTokens.length || !bodyTokens.length) return 0;
        const bodySet = new Set(bodyTokens);
        let matches = 0;
        for (const token of queryTokens) {
            if (bodySet.has(token)) matches += 1;
        }
        return matches / queryTokens.length;
    };

    let ranked: Array<SupportDoc & { score: number }> = [];

    // Prefer vector retrieval when embeddings are available and query embedding succeeds.
    try {
        const embeddedDocs = docs.filter((doc) => Array.isArray(doc.embedding) && doc.embedding.length > 0);
        if (geminiClient && embeddedDocs.length > 0) {
            const embModel = geminiClient.getGenerativeModel({ model: GEMINI_EMBEDDING_MODEL });
            const embRes = await embModel.embedContent(question, {
                timeout: GEMINI_EMBEDDING_TIMEOUT_MS,
            });
            const queryEmbedding = embRes.embedding?.values ? Array.from(embRes.embedding.values) : null;

            if (queryEmbedding && Array.isArray(queryEmbedding) && queryEmbedding.length > 0) {
                ranked = embeddedDocs
                    .map((doc) => ({
                        ...doc,
                        score: cosineSim(queryEmbedding, doc.embedding as number[]),
                    }))
                    .sort((a, b) => b.score - a.score);
            }
        }
    } catch (err) {
        console.warn("[support-chat] embedding retrieval failed, falling back to lexical ranking", err);
    }

    if (!ranked.length) {
        ranked = docs
            .map((doc) => ({ ...doc, score: keywordScore(normalizedQuestion, doc.text) }))
            .sort((a, b) => b.score - a.score);
    }

    const top = ranked.filter((doc) => doc.score > 0).slice(0, 3);
    if (!top.length) {
        console.warn("[support-chat] No relevant support docs found for question");
        return { context: null, topDocs: [] };
    }

    return {
        context: top
            .map((doc) => `### ${doc.id}\n${doc.text.trim().slice(0, 3000)}`)
            .join("\n\n---\n\n"),
        topDocs: top.map(({ id, text }) => ({ id, text })),
    };
}

// Plain answer from the already-retrieved doc snippets, used when Gemini is
// down so the helper never dead-ends on "Something failed". Doc text is the
// same help content fed to Gemini; snippets are capped and markdown heading
// markers stripped. Always ends with the human support address.
function buildDocsFallbackReply(topDocs: SupportDoc[]): string {
    const snippets = topDocs
        .slice(0, 2)
        .map((doc) =>
            doc.text
                .replace(/^#{1,6}\s+/gm, "")
                .replace(/\n{3,}/g, "\n\n")
                .trim()
                .slice(0, 600),
        )
        .filter(Boolean);

    if (!snippets.length) {
        return (
            "I could not reach the AI helper just now, and I do not have a help " +
            "article that covers this. Your message is saved here and marked " +
            "for a human to read. Please also email support@kloner.app and we " +
            "will help directly."
        );
    }

    return (
        "I could not reach the AI helper just now, but here is what our help " +
        `docs say:\n\n${snippets.join("\n\n")}\n\n` +
        "Your message is saved here and marked for a human to read. " +
        "If that does not fix it, email support@kloner.app and we will help directly."
    );
}

function tsToMs(v: any): number | null {
    try {
        if (!v) return null;
        if (typeof v === "number") return Number.isFinite(v) ? v : null;
        if (typeof v?.toMillis === "function") return v.toMillis();
        if (typeof v?.toDate === "function") return v.toDate().getTime();
        return null;
    } catch {
        return null;
    }
}

async function maybeAutoManageInactivity(
    chatRef: FirebaseFirestore.DocumentReference,
    chatData: any,
) {
    const status =
        (chatData.status as "open" | "pending" | "closed" | undefined) || "open";
    if (status === "closed") return;

    const mode = (chatData.mode as "ai" | "agent" | undefined) || "ai";

    // Never prompt/close while waiting for a human or during live agent mode.
    // This prevents inbox entries "disappearing" (status flipping to closed) while connecting.
    if (mode === "agent" || status === "pending") {
        const hasTimers =
            chatData.inactivityPromptAt != null || chatData.pendingAutoCloseAt != null;
        if (hasTimers) {
            const nowTs = admin.firestore.Timestamp.now();
            await chatRef.set(
                {
                    updatedAt: nowTs,
                    lastActivityAt: nowTs,
                    inactivityPromptAt: admin.firestore.FieldValue.delete(),
                    pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
                } as any,
                { merge: true },
            );
        }
        return;
    }

    const nowMs = Date.now();
    const nowTs = admin.firestore.Timestamp.now();

    let lastActivityMs =
        tsToMs(chatData.lastActivityAt) ??
        tsToMs(chatData.updatedAt) ??
        tsToMs(chatData.lastMessageAt) ??
        null;

    if (!lastActivityMs) {
        const lastMsgSnap = await chatRef
            .collection("messages")
            .orderBy("createdAt", "desc")
            .limit(1)
            .get();
        const lastMsg = lastMsgSnap.docs[0]?.data() as any;
        lastActivityMs = tsToMs(lastMsg?.createdAt) ?? null;
    }
    if (!lastActivityMs) return;

    const idleMs = nowMs - lastActivityMs;

    const pendingAutoCloseAtMs = tsToMs(chatData.pendingAutoCloseAt);
    if (pendingAutoCloseAtMs && nowMs >= pendingAutoCloseAtMs) {
        await chatRef.set(
            {
                status: "closed",
                closedAt: nowTs,
                closedBy: "system",
                updatedAt: nowTs,
                lastActivityAt: nowTs,
                inactivityPromptAt: admin.firestore.FieldValue.delete(),
                pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
            } as any,
            { merge: true },
        );
        return;
    }

    if (idleMs >= INACTIVITY_AUTO_CLOSE_MS) {
        await chatRef.set(
            {
                status: "closed",
                closedAt: nowTs,
                closedBy: "system",
                updatedAt: nowTs,
                lastActivityAt: nowTs,
                inactivityPromptAt: admin.firestore.FieldValue.delete(),
                pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
            } as any,
            { merge: true },
        );
        return;
    }

    if (idleMs >= INACTIVITY_PROMPT_MS) {
        const inactivityPromptAtMs = tsToMs(chatData.inactivityPromptAt);
        const promptRecently =
            inactivityPromptAtMs != null && nowMs - inactivityPromptAtMs < INACTIVITY_PROMPT_MS;

        if (!promptRecently) {
            const promptMsg: MessageDoc = {
                sender: "system",
                text: STILL_THERE_TEXT,
                createdAt: nowTs,
            };

            await chatRef.collection("messages").add(promptMsg);

            await chatRef.set(
                {
                    updatedAt: nowTs,
                    lastActivityAt: nowTs,
                    inactivityPromptAt: nowTs,
                    pendingAutoCloseAt: admin.firestore.Timestamp.fromMillis(
                        nowMs + PROMPT_GRACE_MS,
                    ),
                    lastMessageFrom: "system",
                    lastMessage: STILL_THERE_TEXT,
                    lastMessageAt: nowTs,
                } as any,
                { merge: true },
            );
        }
    }
}

export async function GET(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid }) => {
    try {
        const abuseCheck = await checkSupportChatAccount(uid, getClientIp(req));
        if (abuseCheck === "blocked") {
            return NextResponse.json({ ok: false, error: "Support chat is unavailable for this account." }, { status: 403 });
        }
        const { searchParams } = new URL(req.url);
        const chatId = searchParams.get("chatId");
        if (!chatId) {
            await captureCriticalEvent({
                source: "vercel",
                severity: "error",
                statusCode: 400,
                route: req.nextUrl?.pathname,
                method: "GET",
                action: "support.chat.get",
                message: "Missing chatId",
                service: "support-chat",
                url: req.url,
            });
            return NextResponse.json({ ok: false, error: "Missing chatId" }, { status: 400 });
        }

        const db = getAdminDb();
        const chatRef = db.collection(CHAT_COLLECTION).doc(chatId);
        const chatSnap = await chatRef.get();
        if (!chatSnap.exists) {
            // Expected stale-client state: widget saved a chatId in
            // localStorage that no longer exists. It clears it on 404.
            // Do not log as an error (matches ownership-mismatch below).
            return NextResponse.json({ ok: false, error: "Chat not found" }, { status: 404, headers: { "x-observability-skip-status-alert": "1" } });
        }

        if (chatSnap.data()?.userId !== uid) {
            return NextResponse.json({ ok: false, error: "Chat not found" }, { status: 404, headers: { "x-observability-skip-status-alert": "1" } });
        }

        const chatDataBefore = chatSnap.data() || {};
        let chatData = chatDataBefore;
        const inactivityNowMs = Date.now();
        if (inactivityNowMs - lastInactivityCheckAtMs >= INACTIVITY_CHECK_MIN_MS) {
            lastInactivityCheckAtMs = inactivityNowMs;
            await maybeAutoManageInactivity(chatRef, chatDataBefore);

            // Re-read: the inactivity check may have prompted or closed the chat.
            const chatSnap2 = await chatRef.get();
            chatData = chatSnap2.data() || {};
        }

        const status =
            (chatData.status as "open" | "pending" | "closed" | undefined) || "open";
        const mode = (chatData.mode as "ai" | "agent") || "ai";

        // ?since=<lastMessageId>: incremental poll — return only messages after
        // that one (usually 0-1 docs) instead of the full history (up to 200).
        // Unknown since id: fall back to the full list so the client re-syncs.
        const since = searchParams.get("since");
        let msgsQuery: FirebaseFirestore.Query = chatRef
            .collection("messages")
            .orderBy("createdAt", "asc");
        if (since) {
            const sinceSnap = await chatRef.collection("messages").doc(since).get();
            if (sinceSnap.exists) {
                msgsQuery = msgsQuery.startAfter(sinceSnap);
            }
        }

        const msgsSnap = await msgsQuery.limit(200).get();

        const messages = msgsSnap.docs.map((d) => {
            const data = d.data() as any;
            return {
                id: d.id,
                sender: data.sender as Sender,
                text: data.text as string,
                createdAt: (data.createdAt?.toDate?.() || new Date()).toISOString(),
            };
        });

        return NextResponse.json({ ok: true, chatId, mode, status, messages });
    } catch (err: any) {
        console.error("support chat GET failed", err);
        await captureException({
            source: "vercel",
            error: err,
            route: req.nextUrl?.pathname,
            method: "GET",
            action: "support.chat.get",
            statusCode: 500,
            service: "support-chat",
            url: req.url,
        });
        return NextResponse.json({ ok: false, error: "Failed to load chat" }, { status: 500 });
    }
    });
}

export async function POST(req: NextRequest) {
    return requireSessionAndMaybeCsrf(req, async ({ uid }) => {
    try {
        const abuseCheck = await checkSupportChatAccount(uid, getClientIp(req));
        if (abuseCheck === "blocked") {
            return NextResponse.json({ ok: false, error: "Support chat is unavailable for this account." }, { status: 403 });
        }
        const body = await req.json().catch(() => ({}));
        const textRaw = typeof body.text === "string" ? body.text.trim() : "";
        const existingChatId = typeof body.chatId === "string" ? body.chatId.trim() : "";

        if (!textRaw) {
            await captureCriticalEvent({
                source: "vercel",
                severity: "error",
                statusCode: 400,
                route: req.nextUrl?.pathname,
                method: "POST",
                action: "support.chat.post",
                message: "Missing message text",
                service: "support-chat",
                url: req.url,
            });
            return NextResponse.json({ ok: false, error: "Missing message text" }, { status: 400 });
        }

        // No early 503 when Gemini is unconfigured/down: the chat is still
        // created, docs are retrieved, the failure is logged as
        // support.chat.model_failed, and the user gets a docs-based answer.

        const db = getAdminDb();
        let chatRef: FirebaseFirestore.DocumentReference;
        let existingData: any | null = null;

        if (existingChatId) {
            chatRef = db.collection(CHAT_COLLECTION).doc(existingChatId);
            const snap = await chatRef.get();
            existingData = snap.exists ? snap.data() : null;
        } else {
            chatRef = db.collection(CHAT_COLLECTION).doc();
        }

        const nowTs = admin.firestore.Timestamp.now();

        if (existingData) {
            if (existingData.userId !== uid) {
                return NextResponse.json({ ok: false, error: "Chat not found" }, { status: 404, headers: { "x-observability-skip-status-alert": "1" } });
            }
            const existingStatus =
                (existingData.status as "open" | "pending" | "closed" | undefined) || "open";
            if (existingStatus === "closed") {
                return NextResponse.json(
                    {
                        ok: false,
                        error:
                            "This conversation has been closed. Please start a new chat if you need more help.",
                        status: "closed",
                    },
                    { status: 409 },
                );
            }
        }

        if (!existingData) {
            await chatRef.set(
                {
                    userId: uid,
                    createdAt: nowTs,
                    updatedAt: nowTs,
                    lastActivityAt: nowTs,
                    mode: "ai",
                    status: "open",
                    lastMessageFrom: "user",
                    lastMessage: textRaw,
                    lastMessageAt: nowTs,
                    inactivityPromptAt: admin.firestore.FieldValue.delete(),
                    pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
                },
                { merge: true },
            );
        } else {
            await chatRef.set(
                {
                    userId: uid,
                    updatedAt: nowTs,
                    lastActivityAt: nowTs,
                    status: existingData.status || "open",
                    lastMessageFrom: "user",
                    lastMessage: textRaw,
                    lastMessageAt: nowTs,
                    inactivityPromptAt: admin.firestore.FieldValue.delete(),
                    pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
                },
                { merge: true },
            );
        }

        const chatSnap = await chatRef.get();
        const chatData = chatSnap.data() || {};
        const mode = (chatData.mode as "ai" | "agent") || "ai";

        const userMsgRef = await chatRef.collection("messages").add({
            sender: "user",
            text: textRaw,
            createdAt: nowTs,
        } as MessageDoc);

        // Response carries only the messages this send created (the user message
        // with its real id, plus the AI reply below when in AI mode) instead of
        // re-reading the full history. The widget merges them into its list and
        // the 2.5s poll picks up anything else via ?since=.
        const newMessages: Array<{ id: string; sender: Sender; text: string; createdAt: string }> = [
            {
                id: userMsgRef.id,
                sender: "user",
                text: textRaw,
                createdAt: nowTs.toDate().toISOString(),
            },
        ];

        let modelFailed = false;

        // If we're in agent lane, do not auto-reply with AI.
        let aiMsgId: string | null = null;

        if (mode === "ai") {
            const msgsSnap = await chatRef
                .collection("messages")
                .orderBy("createdAt", "asc")
                .limit(30)
                .get();

            const history = msgsSnap.docs.map((d) => {
                const data = d.data() as any;
                const sender = data.sender as Sender;
                const role =
                    sender === "user"
                        ? "user"
                        : sender === "ai" || sender === "agent"
                            ? "assistant"
                            : "system";
                return { role, text: data.text as string };
            });

            // Deterministic canned answers for clear refund-policy and
            // cancel-timing questions: the model paraphrased the refund
            // terms despite verbatim instructions (Dec 20 2026), so these
            // bypass the model entirely. Escalation detection below still
            // runs unchanged: plain policy questions never escalate, a
            // charge dispute still escalates inside support hours.
            const canned = getDeterministicSupportAnswer(textRaw);

            // Doc retrieval failing must not kill the reply either: Gemini
            // still gets the policy context, and the fallback degrades to
            // the support@kloner.app pointer.
            let docsContext: DocsContext = { context: null, topDocs: [] };
            try {
                if (!canned) docsContext = await buildContextFromDocs(textRaw);
            } catch (docsErr) {
                console.warn("[support-chat] support doc retrieval failed", {
                    errorName: (docsErr as any)?.name,
                    message: sanitizedGeminiErrorMessage(docsErr),
                });
            }

            const contextBlob = [
                buildSupportPolicyContext(textRaw),
                docsContext.context,
            ]
                .filter(Boolean)
                .join("\n\n---\n\n") || null;

            const baseSystem =
                "You are the support assistant for Kloner, a tool for cloning and editing websites. " +
                "Answer every question about the Kloner app using the Kloner knowledge docs provided: " +
                "free scan, pricing, trial, credits, top-up, editor edits and Ask, deploy, download, " +
                "cancellation, renewal, refunds, account, extension, and common errors. " +
                "Cite the relevant page when one exists (kloner.app/price for pricing, " +
                "kloner.app/terms for refunds and billing terms, kloner.app/topup for credits). " +
                "For refunds, quote the terms sentence from the docs exactly, word for word, cite kloner.app/terms, " +
                "and never promise a refund, credit, exception, or case-by-case review. " +
                "Cancellation revokes paid access immediately and reverts the account to free; never say paid access " +
                "continues after cancelling. " +
                "Never invent prices, limits, or policies not in the docs. " +
                "Human escalation is the very last resort: only suggest a human when the user asks " +
                "for one, the issue is account-specific (a specific charge or account state you cannot " +
                "see), or you have already failed twice. Otherwise answer directly and completely. " +
                `Human support hours are ${SUPPORT_HOURS_TEXT}. ` +
                (isHumanSupportOpen()
                    ? "It is currently inside support hours, so a human escalation is allowed when the last-resort conditions above are met. "
                    : "It is currently OUTSIDE support hours. Do not escalate, do not claim the chat is marked for a human, and do not promise a human reply. If the user asks for a human, state the support hours plainly, say it is currently outside those hours, offer support@kloner.app, and still answer their question yourself if you can. ") +
                "Only if the question is not about Kloner at all, briefly say so and steer back to Kloner help.";

            let systemPrompt = baseSystem;
            if (contextBlob) {
                systemPrompt += `\n\nKloner support docs:\n\n${contextBlob}`;
            }

            const chatHistory: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = history
                .map((msg) => {
                    const role: "user" | "model" = msg.role === "assistant" ? "model" : "user";
                    return { role, parts: [{ text: msg.text }] };
                });

            let aiText = canned ? canned.text : "";
            try {
                if (canned) throw new Error("__canned_answer__");
                const reply = await generateSupportReply(
                    GEMINI_CHAT_MODEL,
                    systemPrompt,
                    chatHistory,
                    uid,
                );
                aiText = reply.text;
            } catch (err) {
                if ((err as any)?.message === "__canned_answer__") {
                    // Canned answer already set above; no model call, no
                    // failure marking.
                } else if (geminiErrorStatus(err) === null && isGeminiSafetyOrRecitationError(err)) {
                    // Safety/recitation refusal behavior unchanged, not logged
                    // as a model failure. (An HTTP-status error mentioning
                    // "blocked", e.g. a blocked API key, is a model failure
                    // and falls through to logging + docs fallback.)
                    aiText =
                        "I can’t help with that request as written. Try rephrasing in your own words " +
                        "(e.g. ask for a summary or ask about Kloner features), or contact support.";
                } else {
                    // Normalize to a numeric >=400 status: captureException
                    // drops events whose statusCode is not a number >=400
                    // (below_threshold), which silently ate failures before.
                    const geminiStatus = geminiErrorStatus(err);
                    const statusCode =
                        geminiStatus !== null && geminiStatus >= 400 ? geminiStatus : 502;
                    const attempts =
                        typeof (err as any)?.supportChatAttempts === "number"
                            ? (err as any).supportChatAttempts
                            : 1;
                    const errorName = String((err as any)?.name || "Error");
                    const safeMessage = sanitizedGeminiErrorMessage(err);

                    // Always in the server log, even if Slack dedupe/webhook
                    // swallows the alert. No user text, no secret values.
                    console.error("[support-chat] support.chat.model_failed", {
                        status: statusCode,
                        model: GEMINI_CHAT_MODEL,
                        attempts,
                        chatId: chatRef.id,
                        errorName,
                        message: safeMessage,
                    });

                    try {
                        // Awaited, and the result checked: captureException
                        // never throws for store/Slack failures, it returns
                        // { delivered: false, reason }. chatId in the message
                        // keeps the Slack dedupe fingerprint per-chat, so a
                        // repeat of an old identical error still alerts once
                        // for this chat instead of never.
                        const logError = new Error(
                            `support.chat.model_failed model=${GEMINI_CHAT_MODEL} ` +
                                `status=${statusCode} attempts=${attempts} ` +
                                `chatId=${chatRef.id}: ${safeMessage}`,
                        );
                        logError.name = errorName;
                        const captured = await captureException({
                            source: "vercel",
                            error: logError,
                            route: req.nextUrl?.pathname,
                            method: "POST",
                            action: "support.chat.model_failed",
                            statusCode,
                            service: "support-chat",
                            url: req.url,
                            extra: {
                                chatId: chatRef.id,
                                model: GEMINI_CHAT_MODEL,
                                attempts,
                                geminiStatus: statusCode,
                            },
                        });
                        if (!captured?.delivered) {
                            console.error(
                                "[support-chat] support.chat.model_failed not delivered to Slack",
                                {
                                    reason: (captured as any)?.reason,
                                    status: statusCode,
                                    model: GEMINI_CHAT_MODEL,
                                    attempts,
                                    chatId: chatRef.id,
                                },
                            );
                        }
                    } catch (logErr) {
                        // Logging must never take the reply down with it.
                        console.error("[support-chat] model_failed logging threw", {
                            errorName: (logErr as any)?.name,
                            message: sanitizedGeminiErrorMessage(logErr),
                        });
                    }

                    aiText = buildDocsFallbackReply(docsContext.topDocs);
                    modelFailed = true;

                    // Mark the chat as needing a human so it cannot sit
                    // unseen in admin. Mode stays "ai" so the widget does
                    // not show a Connecting state, and "pending" stops the
                    // inactivity auto-close from hiding it. The inbox doc
                    // is what the admin console lists.
                    // Outside support hours nothing escalates, model
                    // failure included (don, Dec 20 2026). The docs
                    // fallback reply above still goes out.
                    try {
                      if (isHumanSupportOpen()) {
                        const failTs = admin.firestore.Timestamp.now();
                        await chatRef.set(
                            {
                                status: "pending",
                                needsHuman: true,
                                modelFailedAt: failTs,
                                updatedAt: failTs,
                                inactivityPromptAt: admin.firestore.FieldValue.delete(),
                                pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
                            } as any,
                            { merge: true },
                        );
                        await db.collection("support_inbox").doc(chatRef.id).set(
                            {
                                mode: "ai",
                                status: "pending",
                                needsHuman: true,
                                modelFailedAt: failTs,
                                userId: uid,
                                createdAt: chatData.createdAt || failTs,
                                updatedAt: failTs,
                                lastMessage: textRaw,
                                lastMessageFrom: "user",
                            } as any,
                            { merge: true },
                        );
                      }
                    } catch (markErr) {
                        console.error("[support-chat] needs-human mark failed", markErr);
                    }
                }
            }

            if (!aiText) {
                aiText = buildDocsFallbackReply(docsContext.topDocs);
            }

            // Last-resort human escalation (don, Dec 20 2026): explicit
            // human request, account-specific billing dispute, or the
            // helper already failed twice. Answerable app questions,
            // including plain refund/pricing questions, never escalate.
            // The answer above still goes out; escalation only marks the
            // chat for a human and says so plainly.
            const escalation = detectSupportEscalation(
                textRaw,
                history.filter((m) => m.role === "assistant").map((m) => m.text),
            );
            if (escalation.escalate && !isHumanSupportOpen()) {
                // Outside Mon-Fri 9-5 CST: no needsHuman mark, no
                // escalation. State hours plainly, offer email, and the
                // answer above still goes out. Message stays in chat
                // history unflagged.
                aiText =
                    aiText +
                    `\n\nHuman support hours are ${SUPPORT_HOURS_TEXT}, and it is currently outside those hours, ` +
                    "so I have not marked this chat for a human. You can email support@kloner.app, " +
                    "or ask me here and I will answer what I can.";
            } else if (escalation.escalate) {
                try {
                    const escTs = admin.firestore.Timestamp.now();
                    await chatRef.set(
                        {
                            status: "pending",
                            needsHuman: true,
                            escalationReason: escalation.reason,
                            escalatedAt: escTs,
                            updatedAt: escTs,
                            inactivityPromptAt: admin.firestore.FieldValue.delete(),
                            pendingAutoCloseAt: admin.firestore.FieldValue.delete(),
                        } as any,
                        { merge: true },
                    );
                    await db.collection("support_inbox").doc(chatRef.id).set(
                        {
                            mode: "ai",
                            status: "pending",
                            needsHuman: true,
                            escalationReason: escalation.reason,
                            escalatedAt: escTs,
                            userId: uid,
                            createdAt: chatData.createdAt || escTs,
                            updatedAt: escTs,
                            lastMessage: textRaw,
                            lastMessageFrom: "user",
                        } as any,
                        { merge: true },
                    );
                    modelFailed = true; // reuse pending status in response
                } catch (escErr) {
                    console.error("[support-chat] escalation mark failed", escErr);
                }
                aiText =
                    aiText +
                    "\n\nI have saved this chat here and marked it for a human to read. " +
                    "A human will reply in this chat. You can also email support@kloner.app.";
            }

            if (aiText) {
                const aiTs = admin.firestore.Timestamp.now();
                const aiRef = await chatRef.collection("messages").add({
                    sender: "ai",
                    text: aiText,
                    createdAt: aiTs,
                } as MessageDoc);
                aiMsgId = aiRef.id;
                newMessages.push({
                    id: aiRef.id,
                    sender: "ai",
                    text: aiText,
                    createdAt: aiTs.toDate().toISOString(),
                });

                await chatRef.set(
                    {
                        updatedAt: aiTs,
                        lastActivityAt: aiTs,
                        lastMessageFrom: "ai",
                        lastMessage: aiText,
                        lastMessageAt: aiTs,
                    },
                    { merge: true },
                );
            }
        }

        await chatRef.set(
            {
                updatedAt: nowTs,
                lastActivityAt: nowTs,
                lastMessageFrom: "user",
                lastMessage: textRaw,
                lastMessageAt: nowTs,
            },
            { merge: true },
        );

        const status = modelFailed
            ? "pending"
            : (chatData.status as "open" | "pending" | "closed" | undefined) || "open";

        return NextResponse.json({
            ok: true,
            chatId: chatRef.id,
            mode,
            status,
            messages: newMessages,
            lastAiId: aiMsgId,
        });
    } catch (err: any) {
        console.error("support chat POST failed", err);
        await captureException({
            source: "vercel",
            error: err,
            route: req.nextUrl?.pathname,
            method: "POST",
            action: "support.chat.post",
            statusCode: 500,
            service: "support-chat",
            url: req.url,
        });
        return NextResponse.json({ ok: false, error: "Failed to send message" }, { status: 500 });
    }
    });
}
