import { createHash, randomUUID } from "crypto";
import { getAdminDb } from "./auth";

/**
 * Option A (don, Dec 16 2026): a free account in a country that has paid in Stripe gets exactly one preview
 * scan before any card or trial ask. The paywall then sits at the value
 * moments that already exist: deploy, download, and the second scan.
 *
 * Mechanics, mirroring credits-server peek/consume:
 *  - reserveFreeFirstScan() atomically claims the one free scan before any
 *    backend work, so two concurrent requests cannot both scan free.
 *  - consumeFreeFirstScan() marks it used only after the scan is accepted.
 *  - releaseFreeFirstScan() frees the reservation when the scan fails, so a
 *    failed scan never burns the free one. Reservations also expire, so a
 *    crashed request cannot lock the account out.
 * Country always comes from server headers (earlyGenerationGate), never the
 * client. Unknown country fails closed: the current trial gate applies.
 */

// Every country with a succeeded Stripe payment as of Dec 16 2026 (63 payments,
// Jan 25 to Dec 8 2026): card Origin countries, plus KR and IE which appeared
// once each as billing-address country. Don: any Stripe region that has paid
// is eligible.
export const FREE_FIRST_SCAN_COUNTRIES = new Set([
    "US", "CA", "AR", "GB", "AU", "SG", "UA", "BE", "IN",
    "NZ", "MA", "PG", "NL", "BR", "PH", "KR", "IE",
]);
export const FREE_FIRST_SCAN_RESERVATION_MS = 10 * 60 * 1000;
// Abuse guard: free-scan attempts per IP per hour, across accounts.
export const FREE_FIRST_SCAN_IP_HOURLY_LIMIT = 5;

export type FreeFirstScanDecision =
    | { ok: true; reservationId: string }
    | {
          ok: false;
          reason:
              | "country_not_eligible"
              | "already_used"
              | "already_reserved"
              | "ip_throttled"
              | "lookup_failed";
      };

/**
 * US-first guard: only a real gate (country not eligible, or free scan
 * already used) may show the trial paywall. Transient failures
 * (lookup_failed, ip_throttled, already_reserved) must return a retry
 * error, never a paywall, so an eligible US user is never asked for a
 * card before seeing a preview because of a glitch or shared IP.
 */
export function freeScanFailureResponse(reason: Exclude<FreeFirstScanDecision, { ok: true }>["reason"]): {
    status: number;
    paywall: boolean;
    code: string;
    error: string;
} {
    switch (reason) {
        case "already_used":
            return { status: 402, paywall: true, code: "EARLY_GENERATION_PAYWALL_REQUIRED", error: "Your free first scan is done. Start your 7-day free trial to scan another website. Pro is $29/month after the trial." };
        case "country_not_eligible":
            return { status: 402, paywall: true, code: "EARLY_GENERATION_PAYWALL_REQUIRED", error: "Start your free trial before scanning a website." };
        case "ip_throttled":
            return { status: 429, paywall: false, code: "FREE_SCAN_RATE_LIMITED", error: "Too many scan attempts from this network. Wait a few minutes and try again. Your free scan was not used." };
        case "already_reserved":
            return { status: 409, paywall: false, code: "FREE_SCAN_IN_PROGRESS", error: "Your free scan is already in progress. Wait for it to finish, then try again." };
        case "lookup_failed":
            return { status: 503, paywall: false, code: "FREE_SCAN_LOOKUP_FAILED", error: "We could not start your free scan right now. Try again in a moment. Your free scan was not used." };
    }
}

type UserDocLike = {
    freeFirstScanUsedAt?: unknown;
    freeFirstScanReservationId?: unknown;
    freeFirstScanReservedAt?: unknown;
    freeFirstScanReservationUrlHash?: unknown;
} | null | undefined;

export function freeFirstScanUrlHash(url: string | null | undefined): string | null {
    if (!url) return null;
    return createHash("sha256").update(url.trim().toLowerCase()).digest("hex").slice(0, 32);
}

function toMillis(value: unknown): number | null {
    if (!value) return null;
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number" && Number.isFinite(value)) return value;
    const maybeTs = value as { toDate?: unknown; toMillis?: unknown };
    if (typeof maybeTs.toMillis === "function") {
        const ms = (maybeTs.toMillis as () => number)();
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof maybeTs.toDate === "function") {
        const date = (maybeTs.toDate as () => Date)();
        return date instanceof Date ? date.getTime() : null;
    }
    return null;
}

/** Pure eligibility decision, unit-tested without Firestore. */
export function evaluateFreeFirstScan(args: {
    country: string | null;
    userData: UserDocLike;
    nowMs: number;
    urlHash?: string | null;
}): { eligible: boolean; reason: "eligible" | "country_not_eligible" | "already_used" | "already_reserved" } {
    const country = typeof args.country === "string" ? args.country.trim().toUpperCase() : null;
    if (!country || !FREE_FIRST_SCAN_COUNTRIES.has(country)) {
        return { eligible: false, reason: "country_not_eligible" };
    }
    const data = args.userData || {};
    if (toMillis(data.freeFirstScanUsedAt) !== null) {
        return { eligible: false, reason: "already_used" };
    }
    const reservedAt = toMillis(data.freeFirstScanReservedAt);
    if (
        typeof data.freeFirstScanReservationId === "string" &&
        data.freeFirstScanReservationId &&
        reservedAt !== null &&
        args.nowMs - reservedAt < FREE_FIRST_SCAN_RESERVATION_MS
    ) {
        // One user scan spans two routes (snapshot, then generation). A live
        // reservation for the same URL is the same scan continuing, not a
        // second free scan. A different URL is blocked until it resolves.
        if (args.urlHash && data.freeFirstScanReservationUrlHash === args.urlHash) {
            return { eligible: true, reason: "eligible" };
        }
        return { eligible: false, reason: "already_reserved" };
    }
    return { eligible: true, reason: "eligible" };
}

/** Read-only eligibility for client display (billing tier response). */
export function freeFirstScanStateForClient(args: {
    country: string | null;
    userData: UserDocLike;
    nowMs?: number;
}): { eligible: boolean; used: boolean } {
    const used = toMillis((args.userData || {}).freeFirstScanUsedAt) !== null;
    const decision = evaluateFreeFirstScan({
        country: args.country,
        userData: args.userData,
        nowMs: args.nowMs ?? Date.now(),
    });
    return { eligible: decision.eligible, used };
}

export function getRequestIp(req: { headers: { get(name: string): string | null } }): string | null {
    const forwarded = req.headers.get("x-forwarded-for");
    const first = forwarded?.split(",")[0]?.trim();
    if (first) return first;
    const realIp = req.headers.get("x-real-ip")?.trim();
    return realIp || null;
}

function ipThrottleDocId(ip: string, nowMs: number): string {
    const hourBucket = new Date(nowMs).toISOString().slice(0, 13); // YYYY-MM-DDTHH
    const hash = createHash("sha256").update(ip).digest("hex").slice(0, 32);
    return `${hash}_${hourBucket}`;
}

/**
 * Atomically claim the one free scan. Also counts the attempt against the
 * per-IP hourly throttle in the same transaction batch of writes.
 */
export async function reserveFreeFirstScan(args: {
    uid: string;
    country: string | null;
    ip: string | null;
    url?: string | null;
    nowMs?: number;
}): Promise<FreeFirstScanDecision> {
    const urlHash = freeFirstScanUrlHash(args.url);
    const nowMs = args.nowMs ?? Date.now();
    // Fast path: never touch Firestore for ineligible countries.
    if (!args.country || !FREE_FIRST_SCAN_COUNTRIES.has(args.country.trim().toUpperCase())) {
        return { ok: false, reason: "country_not_eligible" };
    }
    const reservationId = randomUUID();
    try {
        const db = getAdminDb();
        const userRef = db.collection("kloner_users").doc(args.uid);
        const ipRef = args.ip
            ? db.collection("kloner_free_scan_ip_limits").doc(ipThrottleDocId(args.ip, nowMs))
            : null;

        const decision = await db.runTransaction(async (tx: any) => {
            const userSnap = await tx.get(userRef);
            const userData = userSnap.exists ? userSnap.data() : {};
            const evaluated = evaluateFreeFirstScan({
                country: args.country,
                userData,
                nowMs,
                urlHash,
            });
            if (!evaluated.eligible) {
                return { ok: false as const, reason: evaluated.reason as "already_used" | "already_reserved" };
            }
            // Same scan continuing on the next route: reuse the reservation,
            // refresh its expiry, and do not count the IP throttle again.
            if (
                urlHash &&
                typeof userData.freeFirstScanReservationId === "string" &&
                userData.freeFirstScanReservationId &&
                userData.freeFirstScanReservationUrlHash === urlHash
            ) {
                tx.set(userRef, { freeFirstScanReservedAt: new Date(nowMs) }, { merge: true });
                return { ok: true as const, reservationId: userData.freeFirstScanReservationId };
            }
            if (ipRef) {
                const ipSnap = await tx.get(ipRef);
                const count = ipSnap.exists && typeof ipSnap.data()?.count === "number" ? ipSnap.data().count : 0;
                if (count >= FREE_FIRST_SCAN_IP_HOURLY_LIMIT) {
                    return { ok: false as const, reason: "ip_throttled" as const };
                }
                tx.set(
                    ipRef,
                    { count: count + 1, updatedAt: new Date(nowMs), expiresAt: new Date(nowMs + 2 * 60 * 60 * 1000) },
                    { merge: true },
                );
            }
            tx.set(
                userRef,
                {
                    freeFirstScanReservationId: reservationId,
                    freeFirstScanReservedAt: new Date(nowMs),
                    freeFirstScanReservationUrlHash: urlHash,
                },
                { merge: true },
            );
            return { ok: true as const, reservationId };
        });
        return decision;
    } catch (err) {
        console.warn("[freeFirstScan] reserve failed", { uid: args.uid, err: (err as Error)?.message });
        return { ok: false, reason: "lookup_failed" };
    }
}

/** Mark the free scan used. Only after the scan job is accepted. */
export async function consumeFreeFirstScan(args: { uid: string; reservationId: string }): Promise<void> {
    try {
        const db = getAdminDb();
        const userRef = db.collection("kloner_users").doc(args.uid);
        await db.runTransaction(async (tx: any) => {
            const snap = await tx.get(userRef);
            const data = snap.exists ? snap.data() : {};
            if (data.freeFirstScanReservationId !== args.reservationId) return;
            tx.set(
                userRef,
                {
                    freeFirstScanUsedAt: new Date(),
                    freeFirstScanReservationId: null,
                    freeFirstScanReservedAt: null,
                    freeFirstScanReservationUrlHash: null,
                },
                { merge: true },
            );
        });
    } catch (err) {
        console.warn("[freeFirstScan] consume failed", { uid: args.uid, err: (err as Error)?.message });
    }
}

/** Free the reservation after a failed scan so the user can retry. */
export async function releaseFreeFirstScan(args: { uid: string; reservationId: string }): Promise<void> {
    try {
        const db = getAdminDb();
        const userRef = db.collection("kloner_users").doc(args.uid);
        await db.runTransaction(async (tx: any) => {
            const snap = await tx.get(userRef);
            const data = snap.exists ? snap.data() : {};
            if (data.freeFirstScanReservationId !== args.reservationId) return;
            if (toMillis(data.freeFirstScanUsedAt) !== null) return;
            tx.set(
                userRef,
                { freeFirstScanReservationId: null, freeFirstScanReservedAt: null, freeFirstScanReservationUrlHash: null },
                { merge: true },
            );
        });
    } catch (err) {
        console.warn("[freeFirstScan] release failed", { uid: args.uid, err: (err as Error)?.message });
    }
}
