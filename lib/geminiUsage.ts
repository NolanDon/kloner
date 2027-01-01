// Gemini usage visibility for Kloner web routes.
//
// Every direct Gemini call records one gemini_usage_events document with
// who (uid/appId), where (route), model, tokens, and an estimated cost.
// No prompt, response, or other content is ever recorded. The backend
// writes the same collection with source "backend"; this module writes
// source "kloner-web". Read it back through GET /api/admin/gemini-usage.
//
// Cost is an estimate from the rate table below. Google bills the real
// amount and rates change, so override any model with
// GEMINI_MODEL_RATES_JSON, for example
// {"gemini-3.6-flash":{"input":0.5,"output":3,"cachedInput":0.05,"thoughts":3,"groundingPerRequest":0.014}}
// Rates are USD per 1M tokens except groundingPerRequest (USD per request).
import { getAdminDb } from "@/app/api/_lib/auth";

export type GeminiUsageEvent = {
    uid?: string | null;
    appId?: string | null;
    jobId?: string | null;
    requestId?: string | null;
    route: string;
    action?: string;
    model: string;
    status: "success" | "failed";
    statusCode?: number | null;
    durationMs?: number | null;
    usageMetadata?: any;
    candidates?: any;
    groundingCount?: number;
    promptChars?: number;
};

export type GeminiUsageRecord = {
    source: "kloner-web";
    uid: string | null;
    appId: string | null;
    jobId: string | null;
    requestId: string | null;
    route: string;
    action: string;
    model: string;
    status: string;
    statusCode: number | null;
    durationMs: number | null;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    thoughtsTokens: number;
    totalTokens: number;
    groundingCount: number;
    costUsd: number;
    estimatedInputTokens: number;
    occurredAt: string;
    occurredAtMs: number;
};

type GeminiRates = {
    input: number;
    output: number;
    cachedInput: number;
    thoughts: number;
    groundingPerRequest: number;
};

const GEMINI_MODEL_RATES_USD: Record<string, GeminiRates> = {
    "gemini-2.5-flash-lite": { input: 0.1, output: 0.4, cachedInput: 0.01, thoughts: 0.4, groundingPerRequest: 0.035 },
    "gemini-2.5-flash": { input: 0.3, output: 2.5, cachedInput: 0.03, thoughts: 2.5, groundingPerRequest: 0.035 },
    "gemini-3.6-flash": { input: 0.5, output: 3.0, cachedInput: 0.05, thoughts: 3.0, groundingPerRequest: 0.014 },
    "gemini-embedding-001": { input: 0.15, output: 0, cachedInput: 0.15, thoughts: 0, groundingPerRequest: 0 },
};
const GEMINI_DEFAULT_RATES_USD: GeminiRates = {
    input: 0.3,
    output: 2.5,
    cachedInput: 0.03,
    thoughts: 2.5,
    groundingPerRequest: 0.035,
};

function ratesForModel(model: string): GeminiRates {
    const key = String(model || "").trim().toLowerCase();
    const rates: GeminiRates = { ...(GEMINI_MODEL_RATES_USD[key] || GEMINI_DEFAULT_RATES_USD) };
    try {
        const overrides = JSON.parse(String(process.env.GEMINI_MODEL_RATES_JSON || "{}"));
        const override = overrides?.[key] || overrides?.[model];
        if (override && typeof override === "object") {
            for (const field of ["input", "output", "cachedInput", "thoughts", "groundingPerRequest"] as const) {
                const value = Number(override[field]);
                if (Number.isFinite(value) && value >= 0) rates[field] = value;
            }
        }
    } catch {
        // A bad override must never break a model call path; defaults stand.
    }
    // Legacy ai-agent env names, when set, win for the flash-lite model.
    if (key === "gemini-2.5-flash-lite") {
        const input = Number(process.env.GEMINI_INPUT_COST_PER_1M_TOKENS_USD);
        const output = Number(process.env.GEMINI_OUTPUT_COST_PER_1M_TOKENS_USD);
        if (Number.isFinite(input) && input > 0) rates.input = input;
        if (Number.isFinite(output) && output > 0) rates.output = output;
    }
    return rates;
}

function tokenCount(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function normalizeGeminiUsage(usageMetadata: any, promptChars = 0) {
    const promptTokens = tokenCount(
        usageMetadata?.promptTokenCount ?? usageMetadata?.inputTokenCount ?? usageMetadata?.inputTokens,
    );
    const estimatedInputTokens = promptTokens > 0 ? 0 : Math.ceil(Math.max(0, Number(promptChars) || 0) / 4);
    const inputTokens = promptTokens || estimatedInputTokens;
    const outputTokens = tokenCount(
        usageMetadata?.candidatesTokenCount ?? usageMetadata?.outputTokenCount ?? usageMetadata?.outputTokens,
    );
    const cachedInputTokens = tokenCount(
        usageMetadata?.cachedContentTokenCount ?? usageMetadata?.cachedInputTokenCount,
    );
    const thoughtsTokens = tokenCount(
        usageMetadata?.thoughtsTokenCount ?? usageMetadata?.reasoningTokenCount,
    );
    const totalTokens =
        tokenCount(usageMetadata?.totalTokenCount ?? usageMetadata?.totalTokens) ||
        inputTokens + outputTokens + thoughtsTokens;
    return { inputTokens, outputTokens, cachedInputTokens, thoughtsTokens, totalTokens, estimatedInputTokens };
}

export function extractGroundingCount(event: Pick<GeminiUsageEvent, "groundingCount" | "candidates" | "usageMetadata">): number {
    const direct = Number(event.groundingCount ?? event.usageMetadata?.groundingCount);
    if (Number.isFinite(direct) && direct > 0) return Math.floor(direct);
    const candidates = event.candidates || event.usageMetadata?.candidates;
    if (Array.isArray(candidates)) {
        let count = 0;
        for (const candidate of candidates) {
            const meta = candidate?.groundingMetadata || candidate?.grounding_metadata;
            if (!meta) continue;
            const queries = meta.webSearchQueries || meta.web_search_queries;
            count += Array.isArray(queries) && queries.length ? queries.length : 1;
        }
        if (count > 0) return count;
    }
    return 0;
}

export function estimateGeminiCostUsd(
    model: string,
    usage: ReturnType<typeof normalizeGeminiUsage>,
    groundingCount = 0,
): number {
    const rates = ratesForModel(model);
    const cached = Math.min(usage.inputTokens, usage.cachedInputTokens);
    // promptTokenCount includes the cached subset, so bill it once at the
    // cached rate and the remainder at the input rate.
    const cost =
        ((usage.inputTokens - cached) / 1_000_000) * rates.input +
        (cached / 1_000_000) * rates.cachedInput +
        (usage.outputTokens / 1_000_000) * rates.output +
        (usage.thoughtsTokens / 1_000_000) * rates.thoughts +
        Math.max(0, Number(groundingCount) || 0) * rates.groundingPerRequest;
    return Number(cost.toFixed(6));
}

function clean(value: unknown, max = 200): string | null {
    const text = String(value ?? "").trim();
    return text ? text.slice(0, max) : null;
}

export function buildGeminiUsageRecord(event: GeminiUsageEvent, nowMs = Date.now()): GeminiUsageRecord {
    const usage = normalizeGeminiUsage(event.usageMetadata || {}, event.promptChars || 0);
    const groundingCount = extractGroundingCount(event);
    return {
        source: "kloner-web",
        uid: clean(event.uid),
        appId: clean(event.appId),
        jobId: clean(event.jobId),
        requestId: clean(event.requestId),
        route: clean(event.route, 300) || "gemini",
        action: clean(event.action, 300) || "gemini_usage",
        model: clean(event.model, 120) || "unknown-model",
        status: event.status,
        statusCode: Number.isFinite(Number(event.statusCode)) ? Number(event.statusCode) : null,
        durationMs: Number.isFinite(Number(event.durationMs))
            ? Math.max(0, Math.floor(Number(event.durationMs)))
            : null,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedInputTokens: usage.cachedInputTokens,
        thoughtsTokens: usage.thoughtsTokens,
        totalTokens: usage.totalTokens,
        groundingCount,
        costUsd: estimateGeminiCostUsd(event.model, usage, groundingCount),
        estimatedInputTokens: usage.estimatedInputTokens,
        occurredAt: new Date(nowMs).toISOString(),
        occurredAtMs: nowMs,
    };
}

async function postSlackAlert(record: GeminiUsageRecord): Promise<void> {
    const webhookUrl = String(
        process.env.SLACK_ALERT_WEBHOOK_URL ||
            process.env.SLACK_ERROR_WEBHOOK_URL ||
            process.env.SLACK_WEBHOOK_URL ||
            "",
    ).trim();
    if (!webhookUrl) return;
    const text =
        `[kloner] Gemini ${record.status}: ${record.route} model=${record.model} ` +
        `uid=${record.uid || "unknown"} app=${record.appId || "unknown"} ` +
        `input ${record.inputTokens}, output ${record.outputTokens}, ` +
        `thoughts ${record.thoughtsTokens}, grounding ${record.groundingCount}, ` +
        `est US$${record.costUsd.toFixed(6)}`;
    await fetch(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, unfurl_links: false, unfurl_media: false }),
    });
}

/**
 * Record one Gemini call. Never throws and never blocks for long:
 * Firestore and Slack work race a short timeout, and every failure is
 * swallowed after a console line. Slack only fires for a failed call or
 * a single call estimated above US$0.25 (GEMINI_USAGE_SLACK_THRESHOLD_USD).
 */
export async function recordGeminiUsage(event: GeminiUsageEvent): Promise<GeminiUsageRecord> {
    const record = buildGeminiUsageRecord(event);
    console.log("[gemini-usage]", JSON.stringify(record));
    const thresholdRaw = Number(process.env.GEMINI_USAGE_SLACK_THRESHOLD_USD);
    const thresholdUsd = Number.isFinite(thresholdRaw) && thresholdRaw >= 0 ? thresholdRaw : 0.25;
    const work = (async () => {
        try {
            if (String(process.env.GEMINI_USAGE_FIRESTORE || "").trim() !== "0") {
                await getAdminDb().collection("gemini_usage_events").add(record);
            }
        } catch (err) {
            console.warn("[gemini-usage] Firestore write failed", err instanceof Error ? err.message : String(err));
        }
        if (record.status === "failed" || record.costUsd > thresholdUsd) {
            try {
                await postSlackAlert(record);
            } catch {
                // Alerting must never break the request path.
            }
        }
    })();
    await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 2500))]);
    return record;
}

export type GeminiUsageAggregate = {
    key: string;
    calls: number;
    failedCalls: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    thoughtsTokens: number;
    totalTokens: number;
    groundingCount: number;
    costUsd: number;
};

export function aggregateGeminiUsage(records: Array<Partial<GeminiUsageRecord>>) {
    const bucket = (keyOf: (r: Partial<GeminiUsageRecord>) => string) => {
        const map = new Map<string, GeminiUsageAggregate>();
        for (const record of records) {
            const key = keyOf(record) || "unknown";
            const entry =
                map.get(key) ||
                {
                    key,
                    calls: 0,
                    failedCalls: 0,
                    inputTokens: 0,
                    outputTokens: 0,
                    cachedInputTokens: 0,
                    thoughtsTokens: 0,
                    totalTokens: 0,
                    groundingCount: 0,
                    costUsd: 0,
                };
            entry.calls += 1;
            if (record.status === "failed") entry.failedCalls += 1;
            entry.inputTokens += Number(record.inputTokens) || 0;
            entry.outputTokens += Number(record.outputTokens) || 0;
            entry.cachedInputTokens += Number(record.cachedInputTokens) || 0;
            entry.thoughtsTokens += Number(record.thoughtsTokens) || 0;
            entry.totalTokens += Number(record.totalTokens) || 0;
            entry.groundingCount += Number(record.groundingCount) || 0;
            entry.costUsd = Number((entry.costUsd + (Number(record.costUsd) || 0)).toFixed(6));
            map.set(key, entry);
        }
        return Array.from(map.values()).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls);
    };
    const totals = bucket(() => "all")[0] || {
        key: "all",
        calls: 0,
        failedCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        thoughtsTokens: 0,
        totalTokens: 0,
        groundingCount: 0,
        costUsd: 0,
    };
    return {
        totals,
        byModel: bucket((r) => String(r.model || "unknown")),
        byRoute: bucket((r) => String(r.route || "unknown")),
        byUid: bucket((r) => String(r.uid || "unknown")),
        byApp: bucket((r) => String(r.appId || "unknown")),
    };
}
