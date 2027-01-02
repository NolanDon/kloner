// app/api/app-builder/[appId]/agent/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { captureCriticalEvent } from "@/lib/observability";
import { recordGeminiUsage } from "@/lib/geminiUsage";
import { reserveAiEditCredit, finalizeAiEditCredit, aiEditCreditErrorResponse, sanitizeCreditRequestId } from "../../../_lib/aiEditCredits";
import { randomUUID } from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY!);

function classifyProviderError(err: unknown) {
    const raw = err instanceof Error ? err.message : String(err || "Unknown AI provider error");
    const message = raw.length > 1500 ? raw.slice(0, 1500) : raw;
    const lower = message.toLowerCase();
    const statusMatch = message.match(/\b(4\d\d|5\d\d)\b/);
    const statusFromMsg = statusMatch ? Number(statusMatch[1]) : 500;

    if (statusFromMsg === 429 || lower.includes("quota") || lower.includes("rate")) {
        return {
            statusCode: 429,
            userMessage: "Google AI is currently overwhelmed by requests. Please check back in a bit and try again.",
            code: "AI_RATE_LIMITED",
            providerMessage: message,
        };
    }

    if (statusFromMsg === 503 || lower.includes("service unavailable") || lower.includes("temporarily unavailable")) {
        return {
            statusCode: 503,
            userMessage: "The AI service is temporarily unavailable. Please try again in a few minutes.",
            code: "AI_PROVIDER_UNAVAILABLE",
            providerMessage: message,
        };
    }

    return {
        statusCode: statusFromMsg >= 400 ? statusFromMsg : 503,
        userMessage: "The AI request failed. Please try again in a few minutes.",
        code: "AI_PROVIDER_ERROR",
        providerMessage: message,
    };
}

export async function POST(req: NextRequest, { params }: any) {
    return requireSessionAndMaybeCsrf(req, async ({ uid }) => {
        const db = getAdminDb();
        const { appId } = await Promise.resolve(params);

        const appDoc = await db.collection("kloner_users").doc(uid).collection("kloner_apps").doc(appId).get();
        if (!appDoc.exists) {
            return NextResponse.json({ error: "App not found" }, { status: 404 });
        }

        const appData = appDoc.data();
        if (!appData) {
            return NextResponse.json({ error: "App data not found" }, { status: 404 });
        }

        const body = await req.json();
        const { prompt, currentFile, currentCode } = body;

        if (!prompt) {
            return NextResponse.json({ error: "Prompt required" }, { status: 400 });
        }

        const creditRequestId = sanitizeCreditRequestId(body.creditRequestId ?? req.headers.get("x-request-id"), randomUUID());
        const reservation = await reserveAiEditCredit({ uid, requestId: creditRequestId, source: "/api/app-builder/[appId]/agent", appId });
        if (!reservation.ok) return NextResponse.json(aiEditCreditErrorResponse(reservation), { status: reservation.status, headers: { "x-observability-skip-status-alert": "1" } });
        const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash-lite" });

        // Static instruction first (byte-stable prefix for Gemini implicit
        // caching), dynamic file/code/request after.
        const systemPrompt = `You are an expert Next.js developer. Modify the provided code based on the user's request. Provide only the modified code, no explanations or markdown.

Current file: ${currentFile || 'unknown'}
Current code:
${currentCode || 'No code provided'}

User request: ${prompt}`;

        const startedAt = Date.now();
        try {
            const result = await model.generateContent(systemPrompt);
            const response = await result.response;
            await recordGeminiUsage({
                uid, appId, route: "/api/app-builder/[appId]/agent", action: "app_builder_agent",
                model: "gemini-2.5-flash-lite", status: "success", statusCode: 200,
                durationMs: Date.now() - startedAt, promptChars: systemPrompt.length,
                usageMetadata: (response as any)?.usageMetadata || null,
                candidates: (response as any)?.candidates || [],
            });
            const modifiedCode = response.text().trim();

            const wrote = modifiedCode.length > 0;
            await finalizeAiEditCredit({ uid, requestId: creditRequestId, outcome: wrote ? "committed" : "refunded", reason: wrote ? "write" : "empty_output" });
            return NextResponse.json({ modifiedCode, requestId: creditRequestId, creditReservationId: creditRequestId });
        } catch (error) {
            const classified = classifyProviderError(error);
            await recordGeminiUsage({
                uid, appId, route: "/api/app-builder/[appId]/agent", action: "app_builder_agent",
                model: "gemini-2.5-flash-lite", status: "failed", statusCode: classified.statusCode,
                durationMs: Date.now() - startedAt, promptChars: systemPrompt.length,
            });

            void captureCriticalEvent({
                source: "internal",
                severity: classified.statusCode >= 500 ? "critical" : "error",
                statusCode: classified.statusCode,
                route: "/api/app-builder/[appId]/agent",
                method: "POST",
                action: "app_builder_agent_generate_failed",
                userId: uid,
                message: `App builder agent provider failure: ${classified.providerMessage}`,
                service: "app-builder-agent",
                tags: ["app-builder", "ai-agent", "gemini", "provider-error"],
                extra: {
                    appId,
                    code: classified.code,
                    providerMessage: classified.providerMessage,
                    model: "gemini-2.5-flash-lite",
                },
            });

            await finalizeAiEditCredit({ uid, requestId: creditRequestId, outcome: "refunded", reason: "provider_failure" });
            console.error("Gemini API error:", error);
            return NextResponse.json(
                { error: classified.userMessage, code: classified.code },
                { status: classified.statusCode },
            );
        }
    });
}
