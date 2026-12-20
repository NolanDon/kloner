"use client";

import { getIdToken } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { invalidateBillingTierCache } from "@/lib/billing-tier-client";

type SessionBootstrapOptions = {
    forceRefresh?: boolean;
    minIntervalMs?: number;
    timeoutMs?: number;
    reason?: string;
};

type GlobalAuthClientState = {
    session: {
        inflight: Promise<boolean> | null;
        lastOkAtMs: number;
        lastUid: string | null;
    };
    csrf: {
        inflight: Promise<string | null> | null;
        token: string | null;
        expiryMs: number;
    };
};

// CPU trim (Dec 16, 2026): the in-memory session throttle dies on every
// reload, so each reload paid a /api/auth/session POST (revocation check
// server-side, unchanged). A sessionStorage stamp keyed by uid survives
// reloads in the same tab session: skip the POST for 15 minutes after a
// successful bootstrap for that uid. forceRefresh always bypasses, a uid
// change always re-bootstraps, and resetAuthClientCaches() (sign out and
// account switch paths) clears every stamp, so a deleted session cookie
// is never masked by a stale stamp after sign out.
const SESSION_STAMP_PREFIX = "kloner.sessionBootstrap.";
const SESSION_STAMP_TTL_MS = 15 * 60_000;

function readSessionStamp(uid: string): number {
    try {
        const raw = sessionStorage.getItem(SESSION_STAMP_PREFIX + uid);
        const atMs = raw ? Number(raw) : 0;
        return Number.isFinite(atMs) ? atMs : 0;
    } catch {
        return 0;
    }
}

function writeSessionStamp(uid: string): void {
    try {
        sessionStorage.setItem(SESSION_STAMP_PREFIX + uid, String(Date.now()));
    } catch {
        // Storage blocked: fall back to the in-memory throttle only.
    }
}

function clearSessionStamp(uid: string): void {
    try {
        sessionStorage.removeItem(SESSION_STAMP_PREFIX + uid);
    } catch {
        // Storage blocked: nothing to clear.
    }
}

function clearSessionStamps(): void {
    try {
        const keys: string[] = [];
        for (let i = 0; i < sessionStorage.length; i++) {
            const key = sessionStorage.key(i);
            if (key && key.startsWith(SESSION_STAMP_PREFIX)) keys.push(key);
        }
        keys.forEach((key) => sessionStorage.removeItem(key));
    } catch {
        // Storage blocked: nothing to clear.
    }
}

// CPU trim (Dec 16, 2026): the CSRF cookie is JS-readable by design
// (httpOnly false, 1 day, 64 hex chars) and the route returns the existing
// value unchanged, so read it first and POST only when it is missing or
// malformed. forceRefresh still POSTs, for callers that just saw a 403.
function readCsrfCookie(): string | null {
    try {
        const match = document.cookie
            .split(";")
            .map((part) => part.trim())
            .find((part) => part.startsWith("csrf="));
        const value = match ? decodeURIComponent(match.slice("csrf=".length)) : "";
        return /^[a-f0-9]{64}$/i.test(value) ? value : null;
    } catch {
        return null;
    }
}

function getState(): GlobalAuthClientState {
    const g = globalThis as any;
    if (!g.__klonerAuthClientState) {
        g.__klonerAuthClientState = {
            session: {
                inflight: null,
                lastOkAtMs: 0,
                lastUid: null,
            },
            csrf: {
                inflight: null,
                token: null,
                expiryMs: 0,
            },
        } satisfies GlobalAuthClientState;
    }
    return g.__klonerAuthClientState as GlobalAuthClientState;
}

async function fetchWithTimeout(
    input: RequestInfo | URL,
    init: RequestInit,
    timeoutMs: number,
): Promise<Response> {
    const controller = new AbortController();
    const t = globalThis.setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(input, { ...init, signal: controller.signal });
    } finally {
        globalThis.clearTimeout(t);
    }
}

export async function bootstrapServerSession(
    opts: SessionBootstrapOptions = {},
): Promise<boolean> {
    const {
        forceRefresh = false,
        minIntervalMs = 10 * 60 * 1000,
        timeoutMs = 12_000,
    } = opts;

    const state = getState();

    let u = auth?.currentUser ?? null;
    // Firebase restores persisted browser auth asynchronously. A page can
    // already render its signed-in user state while this singleton still has
    // no currentUser; wait for that initial restore before giving up.
    if (!u && auth && typeof (auth as any).authStateReady === "function") {
        let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
        try {
            await Promise.race([
                (auth as any).authStateReady(),
                new Promise((resolve) => {
                    timeout = globalThis.setTimeout(resolve, timeoutMs);
                }),
            ]);
        } catch {
            // The current user check below decides whether a session can be made.
        } finally {
            if (timeout) globalThis.clearTimeout(timeout);
        }
        u = auth.currentUser ?? null;
    }
    if (!u) return false;

    // If user changed, always re-bootstrap once.
    const uidChanged = state.session.lastUid && state.session.lastUid !== u.uid;
    if (uidChanged) {
        state.session.lastOkAtMs = 0;
    }

    const now = Date.now();
    if (!forceRefresh && !uidChanged) {
        if (state.session.lastOkAtMs && now - state.session.lastOkAtMs < minIntervalMs) {
            return true;
        }
        const stampAtMs = readSessionStamp(u.uid);
        if (stampAtMs && now - stampAtMs < SESSION_STAMP_TTL_MS) {
            state.session.lastOkAtMs = stampAtMs;
            state.session.lastUid = u.uid;
            return true;
        }
    }

    if (state.session.inflight) {
        if (!forceRefresh) return state.session.inflight;
        // A forced re-bootstrap (caller just saw a 401/403) must not be
        // answered by an older in-flight bootstrap minted from the token /
        // cookie that just failed. Wait for it to settle, then run a real
        // forced bootstrap; forceRefresh bypasses the stamp throttle above.
        await state.session.inflight.catch(() => false);
        return bootstrapServerSession({ ...opts, forceRefresh: true });
    }

    state.session.inflight = (async () => {
        try {
            const idToken = await getIdToken(u, forceRefresh);

            const res = await fetchWithTimeout(
                "/api/auth/session",
                {
                    method: "POST",
                    credentials: "include",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ idToken }),
                    cache: "no-store",
                },
                timeoutMs,
            );

            if (!res.ok) {
                // A failed bootstrap proves the stamp wrong: drop it so the
                // next caller re-bootstraps instead of skipping the POST
                // for the rest of the stamp TTL on a dead session cookie.
                state.session.lastOkAtMs = 0;
                clearSessionStamp(u.uid);
                return false;
            }

            state.session.lastOkAtMs = Date.now();
            state.session.lastUid = u.uid;
            writeSessionStamp(u.uid);
            return true;
        } catch {
            state.session.lastOkAtMs = 0;
            clearSessionStamp(u.uid);
            return false;
        } finally {
            state.session.inflight = null;
        }
    })();

    return state.session.inflight;
}

async function fetchCsrfWithStatus(): Promise<{ token: string | null; status: number | null }> {
    try {
        const res = await fetch("/api/auth/csrf", {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "include",
            cache: "no-store",
        });
        if (!res.ok) return { token: null, status: res.status };
        const data = await res.json().catch(() => null);
        return { token: (data && (data as any).csrf) || null, status: res.status };
    } catch {
        return { token: null, status: null };
    }
}

export async function ensureSessionAndCsrf(
    opts: { forceRefresh?: boolean } = {},
): Promise<string | null> {
    const state = getState();
    const now = Date.now();

    // Cache CSRF for 30 minutes to reduce chatter. Callers that just saw a
    // CSRF 403 pass forceRefresh to mint a fresh token instead.
    if (!opts.forceRefresh && state.csrf.token && state.csrf.expiryMs > now) {
        return state.csrf.token;
    }

    if (!opts.forceRefresh) {
        const cookieToken = readCsrfCookie();
        if (cookieToken) {
            state.csrf.token = cookieToken;
            state.csrf.expiryMs = now + 30 * 60 * 1000;
            return cookieToken;
        }
    }

    if (state.csrf.inflight) return state.csrf.inflight;

    state.csrf.inflight = (async () => {
        try {
            let r = await fetchCsrfWithStatus();
            if (r.token) return r.token;

            // If unauthorized, we likely don't have the server session cookie yet.
            // The 401 already proves any bootstrap stamp stale, so force the
            // re-bootstrap past the stamp cache instead of trusting it.
            if (r.status === 401 && auth) {
                const ok = await bootstrapServerSession({
                    forceRefresh: true,
                    minIntervalMs: 10 * 60_000,
                    timeoutMs: 12_000,
                    reason: "csrf_401",
                });

                if (ok) {
                    r = await fetchCsrfWithStatus();
                    if (r.token) return r.token;
                }
            }

            return null;
        } finally {
            // Clear inflight *after* updating cache.
        }
    })();

    const token = await state.csrf.inflight;
    state.csrf.inflight = null;

    if (token) {
        state.csrf.token = token;
        state.csrf.expiryMs = Date.now() + 30 * 60 * 1000;
    }

    return token;
}

export function resetAuthClientCaches(): void {
    const state = getState();
    state.session.inflight = null;
    state.session.lastOkAtMs = 0;
    state.session.lastUid = null;
    state.csrf.inflight = null;
    state.csrf.token = null;
    state.csrf.expiryMs = 0;
    clearSessionStamps();
    // Sign out and account switch paths call this; the billing tier cache
    // must not carry the previous account's tier into the next session,
    // especially with its TTL now at 5 minutes (Dec 16, 2026 CPU trim).
    invalidateBillingTierCache();
}
