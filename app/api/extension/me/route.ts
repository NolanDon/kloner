// app/api/extension/me/route.ts
//
// Account + credit snapshot for the Kloner Chrome extension popup.
// The extension never decides credits or tiers itself; this route is the
// server's answer, and POST /api/extension/scans enforces it again.
import { NextRequest, NextResponse } from "next/server";
import { requireSessionAndMaybeCsrf } from "../../_lib/route-guard";
import { getAuthoritativeUserTier } from "../../_lib/userTier";
import { getAdminAuth } from "../../_lib/auth";
import { peekUserCredit } from "../../_lib/credits-server";
import type { UserTier } from "@/src/lib/credits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Credits charged for one extension scan. Mirrors the preview cost in
 *  app/api/_lib/credits-server.ts creditCost("preview") = 15. The charge
 *  itself is applied server-side in POST /api/extension/scans. */
export const EXTENSION_SCAN_PREVIEW_COST = 15;

function isPlanActive(tier: UserTier): boolean {
  return tier === "pro" || tier === "agency" || tier === "enterprise";
}

export async function GET(req: NextRequest) {
  return requireSessionAndMaybeCsrf(req, async ({ uid }) => {
    let email = "";
    try {
      const user = await getAdminAuth().getUser(uid);
      email = user.email || "";
    } catch {
      email = "";
    }

    let tier: UserTier;
    try {
      tier = await getAuthoritativeUserTier(uid);
    } catch {
      return NextResponse.json(
        { error: "Unable to determine subscription tier. Try again shortly." },
        { status: 500 },
      );
    }

    const peek = await peekUserCredit(uid, tier, "preview").catch(() => null);

    return NextResponse.json({
      email,
      tier,
      planActive: isPlanActive(tier),
      preview: {
        cost: EXTENSION_SCAN_PREVIEW_COST,
        remaining: peek ? peek.remaining : null,
        monthlyLimit: peek ? peek.monthlyLimit : null,
      },
    });
  });
}
