// app/api/extension/scans/[appId]/route.ts
//
// Live scan status for the extension popup. The popup polls this route
// while it is open; the dashboard listens to the same Firestore document
// directly, so both surfaces show the same progress.
import { NextRequest, NextResponse } from "next/server";
import { requireSessionAndMaybeCsrf } from "../../../_lib/route-guard";
import { getAdminDb } from "../../../_lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: any) {
  return requireSessionAndMaybeCsrf(req, async ({ uid }) => {
    const { appId: rawAppId } = await Promise.resolve(params);
    const appId = typeof rawAppId === "string" ? rawAppId.trim() : "";
    if (!appId) {
      return NextResponse.json({ error: "Missing app id." }, { status: 400 });
    }

    const db = getAdminDb();
    const snap = await db
      .collection("kloner_users")
      .doc(uid)
      .collection("kloner_apps")
      .doc(appId)
      .get();
    if (!snap.exists) {
      return NextResponse.json({ error: "Scan not found." }, { status: 404 });
    }

    const data = (snap.data() as any) || {};
    const generation = (data.generation as any) || {};
    const status = String(
      data.generationStatus || data.status || generation.status || "processing",
    );
    const updatedAt = data.updatedAt;
    const updatedAtIso =
      updatedAt && typeof updatedAt.toDate === "function"
        ? updatedAt.toDate().toISOString()
        : typeof updatedAt === "string"
          ? updatedAt
          : null;

    return NextResponse.json({
      appId,
      jobId: typeof generation.jobId === "string" ? generation.jobId : null,
      name: typeof data.name === "string" ? data.name : "",
      url: typeof data.url === "string" ? data.url : "",
      source: typeof data.source === "string" ? data.source : "url",
      status,
      stage: typeof generation.stage === "string" ? generation.stage : null,
      progress:
        typeof generation.progress === "number" ? generation.progress : null,
      progressLabel:
        typeof generation.progressLabel === "string"
          ? generation.progressLabel
          : typeof generation.message === "string"
            ? generation.message
            : null,
      error:
        typeof generation.error === "string"
          ? generation.error
          : generation.errorCode
            ? String(generation.errorCode)
            : null,
      updatedAt: updatedAtIso,
    });
  });
}
