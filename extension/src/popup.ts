/**
 * Popup UI. All decisions (credits, tier, scan state) come from the server;
 * the popup only shows what the background worker reports.
 */

import { KLONER_APP_ORIGIN } from "./api";
import type { PopupState, ScanStatus } from "./types";

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el;
};

let pollTimer: ReturnType<typeof setInterval> | null = null;
let currentAppId: string | null = null;

function showError(message: string | null): void {
  const el = $("error-line");
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = message === "signed-out"
    ? "You are signed out. Sign in again to clone."
    : message;
}

function creditsText(state: PopupState): string {
  const account = state.account;
  if (!account) return "";
  const { cost, remaining, monthlyLimit } = account.preview;
  if (remaining === null) return `This scan uses ${cost} scan credits. Your plan includes unlimited scans.`;
  return (
    `This scan uses ${cost} scan credits. You have ${remaining} left` +
    (monthlyLimit !== null ? ` of ${monthlyLimit} this month.` : ".")
  );
}

function renderScan(scan: ScanStatus | null): void {
  const box = $("scan-box");
  const statusEl = $("scan-status");
  const openBtn = $("open-btn");
  if (!scan) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const label = scan.progressLabel || scan.stage || scan.status;
  const progress =
    typeof scan.progress === "number" ? ` (${Math.round(scan.progress)}%)` : "";
  if (scan.status === "failed" || scan.status === "error") {
    statusEl.textContent = `Scan failed: ${scan.error || "Something went wrong."}`;
    openBtn.hidden = true;
    return;
  }
  if (scan.status === "ready" || scan.status === "completed") {
    statusEl.textContent = "Ready in Kloner.";
    openBtn.hidden = false;
    return;
  }
  statusEl.textContent = `${label}${progress}`;
  openBtn.hidden = true;
}

function render(state: PopupState): void {
  $("signed-out").hidden = state.signedIn;
  $("signed-in").hidden = !state.signedIn;
  showError(state.lastError);

  if (!state.signedIn) return;

  const account = state.account;
  $("account-line").textContent = state.email
    ? `Signed in as ${state.email}${account ? ` (${account.tier})` : ""}`
    : "";
  $("credits-line").textContent = account
    ? creditsText(state)
    : state.accountError || "Loading your account…";

  const cloneBtn = $("clone-btn") as HTMLButtonElement;
  const canClone = Boolean(account) && !state.cloning;
  cloneBtn.disabled = !canClone;
  if (account && account.preview.remaining !== null && account.preview.remaining < account.preview.cost) {
    cloneBtn.disabled = true;
    $("credits-line").textContent =
      `You have ${account.preview.remaining} scan credits left. This scan uses ${account.preview.cost}. Top up in the app, then try again.`;
  }

  const progressEl = $("progress-line");
  progressEl.hidden = !state.cloneProgress;
  progressEl.textContent = state.cloneProgress || "";

  renderScan(state.lastScan);
  if (state.lastScan) currentAppId = state.lastScan.appId;
}

async function sendMessage(message: unknown): Promise<any> {
  return chrome.runtime.sendMessage(message);
}

async function refresh(): Promise<void> {
  try {
    const res = await sendMessage({ type: "get-state" });
    if (res && res.ok) {
      render(res.state as PopupState);
      return;
    }
    showError((res && res.error) || "Could not load state.");
  } catch {
    showError("Could not reach the extension background. Reopen the popup.");
  }
}

function startPolling(): void {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (!currentAppId) return;
    void sendMessage({ type: "get-scan", appId: currentAppId })
      .then((res) => {
        if (!res || !res.ok) return;
        const scan = res.scan as ScanStatus;
        renderScan(scan);
        if (scan.status === "ready" || scan.status === "completed" || scan.status === "failed" || scan.status === "error") {
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
        }
      })
      .catch(() => undefined);
  }, 3000);
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  $("sign-in-btn").addEventListener("click", () => {
    void sendMessage({ type: "sign-in" }).then(() => window.close());
  });

  $("sign-out-btn").addEventListener("click", () => {
    stopPolling();
    void sendMessage({ type: "sign-out" }).then(() => refresh());
  });

  async function startClone(confirmed: boolean): Promise<void> {
    const cloneBtn = $("clone-btn") as HTMLButtonElement;
    cloneBtn.disabled = true;
    $("confirm-box").hidden = true;
    const progressEl = $("progress-line");
    progressEl.hidden = false;
    progressEl.textContent = "Capturing this page…";
    showError(null);
    try {
      const res = await sendMessage({ type: "clone-current-tab", confirmed });
      if (!res || !res.ok) {
        progressEl.hidden = true;
        cloneBtn.disabled = false;
        if (res?.needsConfirm) {
          // Sensitive but allowed page: show why, let the user decide.
          // Nothing has been captured yet.
          $("confirm-text").textContent =
            res.error || "This page may show sensitive details. Clone it anyway?";
          $("confirm-box").hidden = false;
          return;
        }
        // Refused pages land here with the reason named in the message.
        showError(res?.error || "Clone failed.");
        return;
      }
      currentAppId = res.appId as string;
      progressEl.textContent = "Scan started. It will appear in your Kloner dashboard.";
      startPolling();
      await refresh();
    } catch {
      showError("Clone failed. Try again.");
      progressEl.hidden = true;
      cloneBtn.disabled = false;
    }
  }

  $("clone-btn").addEventListener("click", () => {
    void startClone(false);
  });

  $("confirm-btn").addEventListener("click", () => {
    void startClone(true);
  });

  $("cancel-confirm-btn").addEventListener("click", () => {
    $("confirm-box").hidden = true;
  });

  $("open-btn").addEventListener("click", () => {
    if (!currentAppId) return;
    void chrome.tabs.create({
      url: `${KLONER_APP_ORIGIN}/dashboard?app=${encodeURIComponent(currentAppId)}`,
    });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === "kloner-signed-in") void refresh();
  });

  void refresh();
});
