import { NextRequest, NextResponse } from "next/server";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { getAdminDb } from "../../../_lib/auth";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { assertAppBuilderScope } from "../../../_lib/appBuilderScope";
import { buildSupportDocsContext, buildSupportPolicyContext, loadSupportDocs } from "@/src/lib/supportRag";
import { recordGeminiUsage } from "@/lib/geminiUsage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const geminiApiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
const geminiClient = geminiApiKey ? new GoogleGenerativeAI(geminiApiKey) : null;
const APP_BUILDER_ASK_MODEL = "gemini-2.5-flash-lite";

export function buildAskPrompt(params: {
    question: string;
    contextBlob: string | null;
    recentConversation: string;
    currentFile: string | null;
    currentFileContent: string | null;
}): string {
    const { question, contextBlob, recentConversation, currentFile, currentFileContent } = params;
    // Cache-shaped order: static instructions first (byte-stable prefix for
    // Gemini implicit caching), then support docs, then per-user context,
    // with the question last.
    return [
        "You are the app help assistant for Kloner.",
        "Answer only from the provided support docs and any explicit app context.",
        "If the answer is not in the docs, say you do not know and suggest the user switch to Task mode or ask for a specific change.",
        "If the user asks how to download code, explain that the Download code button is in the editor top toolbar at the upper right, beside Deploy; it has a down-arrow icon, downloads a ZIP, and requires an active paid subscription. If they report an error that says their billing record belongs to Stripe test mode, tell them support needs to correct their billing record before downloading.",
        "Return plain text only.",
        contextBlob ? `Kloner support docs:\n\n${contextBlob}` : "Kloner support docs: (none found)",
        currentFile ? `Current file: ${currentFile}` : "Current file: (none)",
        currentFileContent ? `Current file content:\n${currentFileContent}` : "Current file content: (not provided)",
        recentConversation ? `Recent conversation:\n${recentConversation}` : "Recent conversation: (none)",
        `User question: ${question}`,
    ].join("\n\n");
}

export async function POST(req: NextRequest, { params }: any) {
    return requireSessionAndMaybeCsrf(req, async ({ uid, req: authedReq }) => {
        const { appId } = await Promise.resolve(params);
        assertAppBuilderScope(authedReq, uid, appId);

        const body = await req.json().catch(() => ({} as any));
        const question = String(body?.question || "").trim();
        if (!question) {
            return NextResponse.json({ ok: false, error: "Question required" }, { status: 400 });
        }

        const db = getAdminDb();
        const appDoc = await db.collection("kloner_users").doc(uid).collection("kloner_apps").doc(appId).get();
        if (!appDoc.exists) {
            return NextResponse.json({ ok: false, error: "App not found" }, { status: 404 });
        }

        if (!geminiClient) {
            return NextResponse.json({ ok: false, error: "Gemini API key not configured" }, { status: 503 });
        }

        const docs = await loadSupportDocs(db);
        const contextBlob = [
            buildSupportPolicyContext(question),
            buildSupportDocsContext(question, docs),
        ]
            .filter(Boolean)
            .join("\n\n---\n\n") || null;
        const currentFile = typeof body?.currentFile === "string" ? body.currentFile.trim() || null : null;
        const currentFileContent = typeof body?.currentFileContent === "string" ? body.currentFileContent : null;
        const recentConversation = typeof body?.recentConversation === "string" ? body.recentConversation : "";

        const prompt = buildAskPrompt({
            question,
            contextBlob,
            recentConversation,
            currentFile,
            currentFileContent,
        });

        const startedAt = Date.now();
        try {
            const model = geminiClient.getGenerativeModel({
                model: APP_BUILDER_ASK_MODEL,
                generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
            });
            const result = await model.generateContent(prompt);
            await recordGeminiUsage({
                uid, appId, route: "/api/app-builder/[appId]/ask", action: "app_builder_ask",
                model: APP_BUILDER_ASK_MODEL, status: "success", statusCode: 200,
                durationMs: Date.now() - startedAt, promptChars: prompt.length,
                usageMetadata: (result.response as any)?.usageMetadata || null,
                candidates: (result.response as any)?.candidates || [],
            });
            const answer = result.response.text().trim();
            return NextResponse.json({ ok: true, route: "ask", response: answer, hasContext: Boolean(contextBlob), model: APP_BUILDER_ASK_MODEL });
        } catch (error: any) {
            await recordGeminiUsage({
                uid, appId, route: "/api/app-builder/[appId]/ask", action: "app_builder_ask",
                model: APP_BUILDER_ASK_MODEL, status: "failed",
                statusCode: Number(error?.status || error?.statusCode) || 500,
                durationMs: Date.now() - startedAt, promptChars: prompt.length,
            });
            const message = String(error?.message || "The question could not be answered right now.");
            return NextResponse.json({ ok: false, error: message, route: "ask" }, { status: 500 });
        }
    }, { csrf: true, methods: ["POST"] });
}
