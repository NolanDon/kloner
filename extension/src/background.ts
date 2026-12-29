/**
 * Background service worker. Owns the Kloner API session, the capture
 * upload, and scan creation. It does nothing until the user asks: no
 * background capture, no polling, no page reads.
 */

import {
  KLONER_APP_ORIGIN,
  clearAuth,
  createScan,
  fetchAccount,
  fetchScan,
  getLiveIdToken,
  loadAuth,
  loadLastScan,
  saveAuth,
  saveLastScan,
} from "./api";
import { classifyCaptureUrl } from "./refusal";
import type {
  AccountInfo,
  AuthState,
  ExtensionAuthMessage,
  PopupMessage,
  PopupState,
  ScanStatus,
} from "./types";

const EXTENSION_AUTH_PAGE = `${KLONER_APP_ORIGIN}/extension-auth`;

// Refusal list and confirm step live in refusal.ts (Ethan findings):
// banking, webmail, health, password manager, sign-in, Chrome Web
// Store, and Kloner billing pages are refused outright, before any
// capture or account call. Sensitive but allowed pages need one
// confirm click in the popup first.

async function buildPopupState(auth: AuthState | null): Promise<PopupState> {
  const lastScan = await loadLastScan();
  if (!auth) {
    return {
      signedIn: false,
      email: null,
      account: null,
      accountError: null,
      cloning: false,
      cloneProgress: null,
      lastScan,
      lastError: null,
    };
  }
  try {
    const account = await fetchAccount(auth);
    return {
      signedIn: true,
      email: auth.email,
      account,
      accountError: null,
      cloning: false,
      cloneProgress: null,
      lastScan,
      lastError: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not load your account.";
    if (message === "signed-out") {
      await clearAuth();
      return {
        signedIn: false,
        email: null,
        account: null,
        accountError: null,
        cloning: false,
        cloneProgress: null,
        lastScan,
        lastError: null,
      };
    }
    return {
      signedIn: true,
      email: auth.email,
      account: null,
      accountError: message,
      cloning: false,
      cloneProgress: null,
      lastScan,
      lastError: null,
    };
  }
}

async function cloneCurrentTab(
  auth: AuthState,
  confirmed: boolean,
): Promise<{ appId: string; jobId: string }> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const decision = classifyCaptureUrl(tab?.url);
  if (decision.action === "refuse") throw new Error(decision.reason);
  if (decision.action === "confirm" && !confirmed) {
    const err = new Error(decision.reason) as Error & { needsConfirm?: boolean };
    err.needsConfirm = true;
    throw err;
  }
  if (!tab?.id) throw new Error("No active tab.");

  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");

  const account: AccountInfo = await fetchAccount(live);
  if (!account.planActive) {
    throw new Error("Your Kloner plan is not active. Reactivate it in the app, then try again.");
  }
  if (account.preview.remaining !== null && account.preview.remaining < account.preview.cost) {
    throw new Error(
      `This scan uses ${account.preview.cost} scan credits and you have ${account.preview.remaining} left. Top up in the app, then try again.`,
    );
  }

  const captureId = crypto.randomUUID();
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["dist/capture.js"],
  });

  const capture = await chrome.tabs.sendMessage(tab.id, {
    type: "kloner-capture",
    idToken: live.idToken,
    storageBucket: live.storageBucket,
    uid: live.uid,
    captureId,
  });
  if (!capture || capture.ok !== true) {
    throw new Error(
      (capture && typeof capture.error === "string" && capture.error) ||
        "Capture failed. Try again.",
    );
  }

  const name = (capture.pageTitle || new URL(tab.url as string).hostname || "Untitled page")
    .trim()
    .slice(0, 120);
  const created = await createScan(live, {
    url: tab.url as string,
    name,
    captureId,
    capturePath: capture.capturePath,
    captureBytes: capture.captureBytes,
  });

  const scan: ScanStatus = {
    appId: created.appId,
    jobId: created.jobId,
    name,
    url: tab.url as string,
    source: "extension",
    status: "processing",
    stage: "queued",
    progress: 0,
    progressLabel: "Starting scan…",
    error: null,
    updatedAt: new Date().toISOString(),
  };
  await saveLastScan(scan);
  return { appId: created.appId, jobId: created.jobId };
}

// Sign-in handoff from kloner.app/extension-auth (externally_connectable).
chrome.runtime.onMessageExternal.addListener((message) => {
  if (!message || message.type !== "kloner-auth") return;
  const incoming = message as ExtensionAuthMessage;
  if (!incoming.idToken || !incoming.refreshToken || !incoming.uid) return;
  const auth: AuthState = {
    idToken: incoming.idToken,
    refreshToken: incoming.refreshToken,
    email: incoming.email || "",
    apiKey: incoming.apiKey || "",
    storageBucket: incoming.storageBucket || "tracksitechanges-5743f.firebasestorage.app",
    tokenExpiresAt: incoming.tokenExpiresAt || Date.now() + 3600 * 1000,
    uid: incoming.uid,
  };
  void saveAuth(auth).then(() => {
    void chrome.runtime.sendMessage({ type: "kloner-signed-in" }).catch(() => undefined);
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const incoming = message as PopupMessage | { type: "kloner-signed-in" };
  if (!incoming || typeof incoming.type !== "string") return undefined;

  if (incoming.type === "get-state") {
    void loadAuth()
      .then((auth) => buildPopupState(auth))
      .then((state) => sendResponse({ ok: true, state }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Could not load state.",
        }),
      );
    return true;
  }

  if (incoming.type === "sign-in") {
    const url = `${EXTENSION_AUTH_PAGE}?ext=${encodeURIComponent(chrome.runtime.id)}`;
    void chrome.tabs.create({ url }).then(
      () => sendResponse({ ok: true }),
      (err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Could not open sign-in.",
        }),
    );
    return true;
  }

  if (incoming.type === "sign-out") {
    void clearAuth().then(
      () => sendResponse({ ok: true }),
      (err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Could not sign out.",
        }),
    );
    return true;
  }

  if (incoming.type === "clone-current-tab") {
    void loadAuth()
      .then(async (auth) => {
        if (!auth) throw new Error("signed-out");
        return cloneCurrentTab(auth, incoming.confirmed === true);
      })
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Clone failed.",
          needsConfirm:
            err instanceof Error &&
            (err as Error & { needsConfirm?: boolean }).needsConfirm === true,
        }),
      );
    return true;
  }

  if (incoming.type === "get-scan") {
    void loadAuth()
      .then(async (auth) => {
        if (!auth) throw new Error("signed-out");
        const scan = await fetchScan(auth, incoming.appId);
        await saveLastScan(scan);
        return scan;
      })
      .then((scan) => sendResponse({ ok: true, scan }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Could not load the scan.",
        }),
      );
    return true;
  }

  return undefined;
});
