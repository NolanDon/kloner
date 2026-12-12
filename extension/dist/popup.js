// src/api.ts
var KLONER_APP_ORIGIN = "https://kloner.app";

// src/popup.ts
var $ = (id) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el;
};
var pollTimer = null;
var currentAppId = null;
function showError(message) {
  const el = $("error-line");
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = message === "signed-out" ? "You are signed out. Sign in again to clone." : message;
}
function creditsText(state) {
  const account = state.account;
  if (!account) return "";
  const { cost, remaining, monthlyLimit } = account.preview;
  if (remaining === null) return `This scan uses ${cost} credits. Your plan includes unlimited scans.`;
  return `This scan uses ${cost} credits. You have ${remaining} left` + (monthlyLimit !== null ? ` of ${monthlyLimit} this month.` : ".");
}
function renderScan(scan) {
  const box = $("scan-box");
  const statusEl = $("scan-status");
  const openBtn = $("open-btn");
  if (!scan) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const label = scan.progressLabel || scan.stage || scan.status;
  const progress = typeof scan.progress === "number" ? ` (${Math.round(scan.progress)}%)` : "";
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
function render(state) {
  $("signed-out").hidden = state.signedIn;
  $("signed-in").hidden = !state.signedIn;
  showError(state.lastError);
  if (!state.signedIn) return;
  const account = state.account;
  $("account-line").textContent = state.email ? `Signed in as ${state.email}${account ? ` (${account.tier})` : ""}` : "";
  $("credits-line").textContent = account ? creditsText(state) : state.accountError || "Loading your account\u2026";
  const cloneBtn = $("clone-btn");
  const canClone = Boolean(account) && !state.cloning;
  cloneBtn.disabled = !canClone;
  if (account && account.preview.remaining !== null && account.preview.remaining < account.preview.cost) {
    cloneBtn.disabled = true;
    $("credits-line").textContent = `You have ${account.preview.remaining} credits left. This scan uses ${account.preview.cost}. Top up in the app, then try again.`;
  }
  const progressEl = $("progress-line");
  progressEl.hidden = !state.cloneProgress;
  progressEl.textContent = state.cloneProgress || "";
  renderScan(state.lastScan);
  if (state.lastScan) currentAppId = state.lastScan.appId;
}
async function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}
async function refresh() {
  try {
    const res = await sendMessage({ type: "get-state" });
    if (res && res.ok) {
      render(res.state);
      return;
    }
    showError(res && res.error || "Could not load state.");
  } catch {
    showError("Could not reach the extension background. Reopen the popup.");
  }
}
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (!currentAppId) return;
    void sendMessage({ type: "get-scan", appId: currentAppId }).then((res) => {
      if (!res || !res.ok) return;
      const scan = res.scan;
      renderScan(scan);
      if (scan.status === "ready" || scan.status === "completed" || scan.status === "failed" || scan.status === "error") {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }
    }).catch(() => void 0);
  }, 3e3);
}
function stopPolling() {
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
  async function startClone(confirmed) {
    const cloneBtn = $("clone-btn");
    cloneBtn.disabled = true;
    $("confirm-box").hidden = true;
    const progressEl = $("progress-line");
    progressEl.hidden = false;
    progressEl.textContent = "Capturing this page\u2026";
    showError(null);
    try {
      const res = await sendMessage({ type: "clone-current-tab", confirmed });
      if (!res || !res.ok) {
        progressEl.hidden = true;
        cloneBtn.disabled = false;
        if (res?.needsConfirm) {
          $("confirm-text").textContent = res.error || "This page may show sensitive details. Clone it anyway?";
          $("confirm-box").hidden = false;
          return;
        }
        showError(res?.error || "Clone failed.");
        return;
      }
      currentAppId = res.appId;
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
      url: `${KLONER_APP_ORIGIN}/dashboard?app=${encodeURIComponent(currentAppId)}`
    });
  });
  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === "kloner-signed-in") void refresh();
  });
  void refresh();
});
