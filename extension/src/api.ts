/**
 * Kloner API client used by the background worker and the popup.
 *
 * Auth: every call carries the Firebase ID token as a Bearer token. The
 * server verifies it with the Admin SDK; the extension never decides
 * anything about credits or tiers itself.
 *
 * Token storage (Ethan security finding, Dec 12 2026): the full auth
 * state, ID token and long-lived refresh token included, lives in
 * chrome.storage.session only. Session storage is held in memory by
 * Chrome, is cleared when the browser closes, and by default is only
 * readable from trusted extension contexts (this worker and the
 * popup), never from content scripts. Nothing credential-like is
 * written to chrome.storage.local, which persists in the browser
 * profile on disk. Only non-secret state (the last scan) uses local
 * storage.
 *
 * Tradeoff, accepted on purpose: closing the browser signs the
 * extension out. The user signs in again on the next browser start.
 * That is the price of keeping a refresh token, which can mint new
 * ID tokens, off the disk.
 *
 * Fallback: if session storage is unavailable (very old Chrome), auth
 * is kept in this worker's memory only. It is never downgraded to
 * local storage. Memory-only auth is lost when the service worker
 * stops, so the user may have to sign in again sooner, but no token
 * ever touches disk.
 *
 * Migration: builds before this change stored auth in local storage.
 * On first load, a legacy local copy is moved into session storage
 * (or memory) and deleted from local storage, so existing users stay
 * signed in for this browser session and the disk copy is gone.
 */

import type { AccountInfo, AuthState, ScanStatus } from "./types";

export const KLONER_APP_ORIGIN = "https://kloner.app";
const TOKEN_REFRESH_URL = "https://securetoken.googleapis.com/v1/token";

const STORAGE_KEY = "kloner.auth.v1";
const LAST_SCAN_KEY = "kloner.lastScan.v1";

/** The slice of a chrome.storage area this file uses. Injectable for tests. */
export type StorageAreaLike = {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
};

export type AuthStorageAreas = {
  /** chrome.storage.session, or null when unavailable. */
  session: StorageAreaLike | null;
  /** chrome.storage.local. Legacy auth is read once, then deleted. */
  local: StorageAreaLike;
};

/** Memory-only fallback when session storage is unavailable. Never disk. */
let memoryAuth: AuthState | null = null;

function defaultAreas(): AuthStorageAreas {
  const session =
    typeof chrome !== "undefined" && chrome.storage && chrome.storage.session
      ? (chrome.storage.session as StorageAreaLike)
      : null;
  return { session, local: chrome.storage.local as StorageAreaLike };
}

function asAuthState(raw: unknown): AuthState | null {
  if (!raw || typeof raw !== "object") return null;
  const auth = raw as AuthState;
  if (!auth.idToken || !auth.refreshToken || !auth.uid) return null;
  return auth;
}

export async function loadAuthFrom(areas: AuthStorageAreas): Promise<AuthState | null> {
  if (areas.session) {
    try {
      const stored = await areas.session.get([STORAGE_KEY]);
      const auth = asAuthState(stored[STORAGE_KEY]);
      if (auth) return auth;
    } catch {
      // Session storage failed; fall through to memory, never to a
      // fresh read of a credential from disk beyond the one-time
      // legacy migration below.
      if (memoryAuth) return memoryAuth;
    }
  }
  // Memory fallback (no session storage, or a session write failed).
  if (memoryAuth) return memoryAuth;
  // One-time migration of the pre-fix local-storage copy: move it to
  // session storage (or memory) and delete the disk copy either way.
  const legacy = await areas.local.get([STORAGE_KEY]).catch(() => ({}));
  const legacyAuth = asAuthState((legacy as Record<string, unknown>)[STORAGE_KEY]);
  if (!legacyAuth) return null;
  await saveAuthTo(areas, legacyAuth);
  return legacyAuth;
}

export async function saveAuthTo(areas: AuthStorageAreas, auth: AuthState): Promise<void> {
  if (areas.session) {
    try {
      await areas.session.set({ [STORAGE_KEY]: auth });
      memoryAuth = null;
    } catch {
      // Session write failed. Keep it in memory rather than disk.
      memoryAuth = auth;
    }
  } else {
    memoryAuth = auth;
  }
  // A credential must not sit in local storage, including a legacy
  // copy from a build before this fix.
  await areas.local.remove([STORAGE_KEY]).catch(() => undefined);
}

export async function clearAuthFrom(areas: AuthStorageAreas): Promise<void> {
  memoryAuth = null;
  if (areas.session) {
    await areas.session.remove([STORAGE_KEY]).catch(() => undefined);
  }
  await areas.local.remove([STORAGE_KEY, LAST_SCAN_KEY]);
}

export async function loadAuth(): Promise<AuthState | null> {
  return loadAuthFrom(defaultAreas());
}

export async function saveAuth(auth: AuthState): Promise<void> {
  return saveAuthTo(defaultAreas(), auth);
}

export async function clearAuth(): Promise<void> {
  return clearAuthFrom(defaultAreas());
}

export async function loadLastScan(): Promise<ScanStatus | null> {
  const stored = await chrome.storage.local.get([LAST_SCAN_KEY]);
  const raw = stored[LAST_SCAN_KEY];
  return raw && typeof raw === "object" ? (raw as ScanStatus) : null;
}

export async function saveLastScan(scan: ScanStatus): Promise<void> {
  await chrome.storage.local.set({ [LAST_SCAN_KEY]: scan });
}

/**
 * Return a live ID token, refreshing it through the Firebase Secure Token
 * API when it is expired or about to expire. Returns null when the refresh
 * token is rejected, which means the user must sign in again.
 */
export async function getLiveIdToken(auth: AuthState): Promise<AuthState | null> {
  const now = Date.now();
  if (auth.tokenExpiresAt - now > 5 * 60 * 1000) return auth;
  try {
    const res = await fetch(`${TOKEN_REFRESH_URL}?key=${encodeURIComponent(auth.apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(auth.refreshToken)}`,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      id_token?: string;
      refresh_token?: string;
      expires_in?: string;
      user_id?: string;
    };
    if (!json.id_token || !json.refresh_token) return null;
    const refreshed: AuthState = {
      ...auth,
      idToken: json.id_token,
      refreshToken: json.refresh_token,
      uid: json.user_id || auth.uid,
      tokenExpiresAt: now + Number(json.expires_in || 3600) * 1000,
    };
    await saveAuth(refreshed);
    return refreshed;
  } catch {
    return null;
  }
}

type ApiError = { error: string; code?: string; remaining?: number | null };

async function readApiError(res: Response): Promise<ApiError> {
  const json = (await res.json().catch(() => null)) as ApiError | null;
  return {
    error:
      (json && typeof json.error === "string" && json.error) ||
      `Request failed (${res.status}).`,
    code: json?.code,
    remaining: json?.remaining ?? null,
  };
}

export async function fetchAccount(auth: AuthState): Promise<AccountInfo> {
  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");
  const res = await fetch(`${KLONER_APP_ORIGIN}/api/extension/me`, {
    headers: { Authorization: `Bearer ${live.idToken}` },
  });
  if (res.status === 401) throw new Error("signed-out");
  if (!res.ok) {
    const parsed = await readApiError(res);
    throw new Error(parsed.error);
  }
  return (await res.json()) as AccountInfo;
}

export type CreateScanResponse = {
  appId: string;
  jobId: string;
  accepted: boolean;
  captureAccepted: boolean;
  remaining: number | null;
  monthlyLimit: number | null;
  cost: number;
};

export async function createScan(
  auth: AuthState,
  args: {
    url: string;
    name: string;
    captureId: string;
    capturePath: string;
    captureBytes: number;
  },
): Promise<CreateScanResponse> {
  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");
  const res = await fetch(`${KLONER_APP_ORIGIN}/api/extension/scans`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${live.idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (res.status === 401) throw new Error("signed-out");
  if (!res.ok) {
    const parsed = await readApiError(res);
    const err = new Error(parsed.error) as Error & { code?: string };
    if (parsed.code) err.code = parsed.code;
    throw err;
  }
  return (await res.json()) as CreateScanResponse;
}

export async function fetchScan(auth: AuthState, appId: string): Promise<ScanStatus> {
  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");
  const res = await fetch(
    `${KLONER_APP_ORIGIN}/api/extension/scans/${encodeURIComponent(appId)}`,
    { headers: { Authorization: `Bearer ${live.idToken}` } },
  );
  if (res.status === 401) throw new Error("signed-out");
  if (!res.ok) {
    const parsed = await readApiError(res);
    throw new Error(parsed.error);
  }
  return (await res.json()) as ScanStatus;
}
