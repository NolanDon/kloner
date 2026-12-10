/**
 * Kloner API client used by the background worker and the popup.
 *
 * Auth: every call carries the Firebase ID token as a Bearer token. The
 * server verifies it with the Admin SDK; the extension never decides
 * anything about credits or tiers itself.
 */

import type { AccountInfo, AuthState, ScanStatus } from "./types";

export const KLONER_APP_ORIGIN = "https://kloner.app";
const TOKEN_REFRESH_URL = "https://securetoken.googleapis.com/v1/token";

const STORAGE_KEY = "kloner.auth.v1";
const LAST_SCAN_KEY = "kloner.lastScan.v1";

export async function loadAuth(): Promise<AuthState | null> {
  const stored = await chrome.storage.local.get([STORAGE_KEY]);
  const raw = stored[STORAGE_KEY];
  if (!raw || typeof raw !== "object") return null;
  const auth = raw as AuthState;
  if (!auth.idToken || !auth.refreshToken || !auth.uid) return null;
  return auth;
}

export async function saveAuth(auth: AuthState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: auth });
}

export async function clearAuth(): Promise<void> {
  await chrome.storage.local.remove([STORAGE_KEY, LAST_SCAN_KEY]);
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
