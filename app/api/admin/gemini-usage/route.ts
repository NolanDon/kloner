import { NextRequest, NextResponse } from "next/server";
import { getAdminDb, requireAdmin } from "../../_lib/auth";
import { aggregateGeminiUsage } from "@/lib/geminiUsage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_EVENTS = 10_000;

function parseTimeMs(raw: string | null, fallbackMs: number): number {
    if (!raw) return fallbackMs;
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber) && asNumber > 0) return Math.floor(asNumber);
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : fallbackMs;
}

/**
 * Admin-only Gemini spend visibility. Aggregates gemini_usage_events
 * (written by Kloner web routes and the Fly backend) by model, route,
 * uid, and app. Query: ?from=<ISO or ms>&to=<ISO or ms>, default last 24h.
 */
export async function GET(req: NextRequest) {
    const gate = await requireAdmin(req);
    if (!gate.ok) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });

    const nowMs = Date.now();
    const toMs = parseTimeMs(req.nextUrl.searchParams.get("to"), nowMs);
    const fromMs = parseTimeMs(req.nextUrl.searchParams.get("from"), toMs - 24 * 60 * 60 * 1000);
    if (fromMs > toMs) {
        return NextResponse.json({ ok: false, error: "from must be before to" }, { status: 400 });
    }

    const snap = await getAdminDb()
        .collection("gemini_usage_events")
        .where("occurredAtMs", ">=", fromMs)
        .where("occurredAtMs", "<=", toMs)
        .orderBy("occurredAtMs", "asc")
        .limit(MAX_EVENTS)
        .get();
    const records = snap.docs.map((doc) => doc.data());
    const aggregate = aggregateGeminiUsage(records as any);

    return NextResponse.json({
        ok: true,
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        eventCount: records.length,
        truncated: records.length >= MAX_EVENTS,
        totalCostUsd: aggregate.totals.costUsd,
        totals: aggregate.totals,
        byModel: aggregate.byModel,
        byRoute: aggregate.byRoute,
        byUid: aggregate.byUid,
        byApp: aggregate.byApp,
    });
}
