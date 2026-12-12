// src/api.ts
var KLONER_APP_ORIGIN = "https://kloner.app";
var TOKEN_REFRESH_URL = "https://securetoken.googleapis.com/v1/token";
var STORAGE_KEY = "kloner.auth.v1";
var LAST_SCAN_KEY = "kloner.lastScan.v1";
var memoryAuth = null;
function defaultAreas() {
  const session = typeof chrome !== "undefined" && chrome.storage && chrome.storage.session ? chrome.storage.session : null;
  return { session, local: chrome.storage.local };
}
function asAuthState(raw) {
  if (!raw || typeof raw !== "object") return null;
  const auth = raw;
  if (!auth.idToken || !auth.refreshToken || !auth.uid) return null;
  return auth;
}
async function loadAuthFrom(areas) {
  if (areas.session) {
    try {
      const stored = await areas.session.get([STORAGE_KEY]);
      const auth = asAuthState(stored[STORAGE_KEY]);
      if (auth) return auth;
    } catch {
      if (memoryAuth) return memoryAuth;
    }
  }
  if (memoryAuth) return memoryAuth;
  const legacy = await areas.local.get([STORAGE_KEY]).catch(() => ({}));
  const legacyAuth = asAuthState(legacy[STORAGE_KEY]);
  if (!legacyAuth) return null;
  await saveAuthTo(areas, legacyAuth);
  return legacyAuth;
}
async function saveAuthTo(areas, auth) {
  if (areas.session) {
    try {
      await areas.session.set({ [STORAGE_KEY]: auth });
      memoryAuth = null;
    } catch {
      memoryAuth = auth;
    }
  } else {
    memoryAuth = auth;
  }
  await areas.local.remove([STORAGE_KEY]).catch(() => void 0);
}
async function clearAuthFrom(areas) {
  memoryAuth = null;
  if (areas.session) {
    await areas.session.remove([STORAGE_KEY]).catch(() => void 0);
  }
  await areas.local.remove([STORAGE_KEY, LAST_SCAN_KEY]);
}
async function loadAuth() {
  return loadAuthFrom(defaultAreas());
}
async function saveAuth(auth) {
  return saveAuthTo(defaultAreas(), auth);
}
async function clearAuth() {
  return clearAuthFrom(defaultAreas());
}
async function loadLastScan() {
  const stored = await chrome.storage.local.get([LAST_SCAN_KEY]);
  const raw = stored[LAST_SCAN_KEY];
  return raw && typeof raw === "object" ? raw : null;
}
async function saveLastScan(scan) {
  await chrome.storage.local.set({ [LAST_SCAN_KEY]: scan });
}
async function getLiveIdToken(auth) {
  const now = Date.now();
  if (auth.tokenExpiresAt - now > 5 * 60 * 1e3) return auth;
  try {
    const res = await fetch(`${TOKEN_REFRESH_URL}?key=${encodeURIComponent(auth.apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(auth.refreshToken)}`
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json.id_token || !json.refresh_token) return null;
    const refreshed = {
      ...auth,
      idToken: json.id_token,
      refreshToken: json.refresh_token,
      uid: json.user_id || auth.uid,
      tokenExpiresAt: now + Number(json.expires_in || 3600) * 1e3
    };
    await saveAuth(refreshed);
    return refreshed;
  } catch {
    return null;
  }
}
async function readApiError(res) {
  const json = await res.json().catch(() => null);
  return {
    error: json && typeof json.error === "string" && json.error || `Request failed (${res.status}).`,
    code: json?.code,
    remaining: json?.remaining ?? null
  };
}
async function fetchAccount(auth) {
  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");
  const res = await fetch(`${KLONER_APP_ORIGIN}/api/extension/me`, {
    headers: { Authorization: `Bearer ${live.idToken}` }
  });
  if (res.status === 401) throw new Error("signed-out");
  if (!res.ok) {
    const parsed = await readApiError(res);
    throw new Error(parsed.error);
  }
  return await res.json();
}
async function createScan(auth, args) {
  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");
  const res = await fetch(`${KLONER_APP_ORIGIN}/api/extension/scans`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${live.idToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(args)
  });
  if (res.status === 401) throw new Error("signed-out");
  if (!res.ok) {
    const parsed = await readApiError(res);
    const err = new Error(parsed.error);
    if (parsed.code) err.code = parsed.code;
    throw err;
  }
  return await res.json();
}
async function fetchScan(auth, appId) {
  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");
  const res = await fetch(
    `${KLONER_APP_ORIGIN}/api/extension/scans/${encodeURIComponent(appId)}`,
    { headers: { Authorization: `Bearer ${live.idToken}` } }
  );
  if (res.status === 401) throw new Error("signed-out");
  if (!res.ok) {
    const parsed = await readApiError(res);
    throw new Error(parsed.error);
  }
  return await res.json();
}

// src/refusal.ts
function hostMatches(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}
var REFUSAL_RULES = [
  {
    category: "banking",
    reason: "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
    hosts: [
      "chase.com",
      "bankofamerica.com",
      "wellsfargo.com",
      "capitalone.com",
      "citi.com",
      "citibank.com",
      "usbank.com",
      "pnc.com",
      "truist.com",
      "td.com",
      "rbc.com",
      "scotiabank.com",
      "bmo.com",
      "cibc.com",
      "hsbc.com",
      "barclays.co.uk",
      "lloydsbank.com",
      "natwest.com",
      "santander.com",
      "paypal.com",
      "venmo.com",
      "cash.app",
      "coinbase.com",
      "robinhood.com",
      "schwab.com",
      "fidelity.com",
      "vanguard.com",
      "etrade.com",
      "interactivebrokers.com",
      "wise.com",
      "revolut.com",
      "dashboard.stripe.com",
      "checkout.stripe.com",
      "billing.stripe.com",
      "connect.stripe.com"
    ]
  },
  {
    category: "webmail",
    reason: "Kloner will not clone webmail. Your inbox should never leave your browser.",
    hosts: [
      "mail.google.com",
      "outlook.live.com",
      "outlook.office.com",
      "outlook.office365.com",
      "mail.yahoo.com",
      "mail.proton.me",
      "protonmail.com",
      "app.fastmail.com",
      "mail.zoho.com",
      "mail.aol.com"
    ]
  },
  {
    category: "health",
    reason: "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    hosts: [
      "mychart.com",
      "kaiserpermanente.org",
      "kp.org",
      "uhc.com",
      "aetna.com",
      "cigna.com",
      "bcbs.com",
      "anthem.com",
      "humana.com"
    ]
  },
  {
    category: "password-manager",
    reason: "Kloner will not clone password manager pages. Your passwords should never leave your browser.",
    hosts: [
      "1password.com",
      "lastpass.com",
      "bitwarden.com",
      "dashlane.com",
      "nordpass.com",
      "keepersecurity.com",
      "pass.proton.me"
    ]
  },
  {
    category: "sign-in",
    reason: "Kloner will not clone sign-in pages. Sign in first, then clone the page you land on.",
    hosts: [
      "accounts.google.com",
      "login.microsoftonline.com",
      "appleid.apple.com"
    ]
  },
  {
    category: "chrome-web-store",
    reason: "Chrome Web Store pages cannot be cloned.",
    hosts: ["chromewebstore.google.com"]
  }
];
var REFUSAL_PATH_SEGMENTS = [
  {
    category: "banking",
    reason: "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
    segments: ["online-banking", "onlinebanking", "internet-banking"]
  },
  {
    category: "webmail",
    reason: "Kloner will not clone webmail. Your inbox should never leave your browser.",
    segments: ["webmail"]
  },
  {
    category: "health",
    reason: "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    segments: ["mychart", "patient-portal", "patientportal"]
  }
];
var CONFIRM_PATH_SEGMENTS = [
  "checkout",
  "payment",
  "payments",
  "billing",
  "subscription",
  "subscriptions",
  "password",
  "passwords",
  "security",
  "login",
  "signin",
  "sign-in",
  "sign_in"
];
var CONFIRM_HOST_LABELS = ["checkout", "billing", "pay"];
function pathSegments(pathname) {
  return pathname.toLowerCase().split("/").filter((segment) => segment.length > 0);
}
function classifyCaptureUrl(url) {
  if (!url) {
    return { action: "refuse", category: "no-tab", reason: "No active tab." };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return {
      action: "refuse",
      category: "invalid-url",
      reason: "This page cannot be cloned."
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      action: "refuse",
      category: "browser-page",
      reason: "This page cannot be cloned. Open a normal web page, then try again."
    };
  }
  const hostname = parsed.hostname.toLowerCase();
  const labels = hostname.split(".");
  const segments = pathSegments(parsed.pathname);
  if ((hostname === "kloner.app" || hostname === "www.kloner.app") && (segments.includes("billing") || segments.includes("checkout"))) {
    return {
      action: "refuse",
      category: "kloner-billing",
      reason: "Kloner billing pages cannot be cloned."
    };
  }
  for (const rule of REFUSAL_RULES) {
    if (rule.hosts.some((domain) => hostMatches(hostname, domain))) {
      return { action: "refuse", category: rule.category, reason: rule.reason };
    }
  }
  if (labels.some((label) => label.includes("bank") || label.includes("creditunion"))) {
    return {
      action: "refuse",
      category: "banking",
      reason: "Kloner will not clone banking or payment pages. Your account details should never leave your browser."
    };
  }
  if (labels[0] === "mail" || labels[0] === "webmail") {
    return {
      action: "refuse",
      category: "webmail",
      reason: "Kloner will not clone webmail. Your inbox should never leave your browser."
    };
  }
  if (labels.some((label) => label.includes("mychart"))) {
    return {
      action: "refuse",
      category: "health",
      reason: "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser."
    };
  }
  if (labels[0] === "vault") {
    return {
      action: "refuse",
      category: "password-manager",
      reason: "Kloner will not clone password manager pages. Your passwords should never leave your browser."
    };
  }
  if (hostMatches(hostname, "icloud.com") && segments[0] === "mail") {
    return {
      action: "refuse",
      category: "webmail",
      reason: "Kloner will not clone webmail. Your inbox should never leave your browser."
    };
  }
  for (const rule of REFUSAL_PATH_SEGMENTS) {
    if (rule.segments.some((segment) => segments.includes(segment))) {
      return { action: "refuse", category: rule.category, reason: rule.reason };
    }
  }
  if (CONFIRM_HOST_LABELS.includes(labels[0]) || CONFIRM_PATH_SEGMENTS.some((segment) => segments.includes(segment))) {
    return {
      action: "confirm",
      category: "sensitive-page",
      reason: "This looks like a checkout, billing, password, or login page. It may show card or account details, and cloning sends the page to your Kloner account. Clone it anyway?"
    };
  }
  return { action: "allow" };
}

// src/background.ts
var EXTENSION_AUTH_PAGE = `${KLONER_APP_ORIGIN}/extension-auth`;
async function buildPopupState(auth) {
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
      lastError: null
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
      lastError: null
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
        lastError: null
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
      lastError: null
    };
  }
}
async function cloneCurrentTab(auth, confirmed) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const decision = classifyCaptureUrl(tab?.url);
  if (decision.action === "refuse") throw new Error(decision.reason);
  if (decision.action === "confirm" && !confirmed) {
    const err = new Error(decision.reason);
    err.needsConfirm = true;
    throw err;
  }
  if (!tab?.id) throw new Error("No active tab.");
  const live = await getLiveIdToken(auth);
  if (!live) throw new Error("signed-out");
  const account = await fetchAccount(live);
  if (!account.planActive) {
    throw new Error("Your Kloner plan is not active. Reactivate it in the app, then try again.");
  }
  if (account.preview.remaining !== null && account.preview.remaining < account.preview.cost) {
    throw new Error(
      `This scan uses ${account.preview.cost} credits and you have ${account.preview.remaining} left. Top up in the app, then try again.`
    );
  }
  const captureId = crypto.randomUUID();
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["dist/capture.js"]
  });
  const capture = await chrome.tabs.sendMessage(tab.id, {
    type: "kloner-capture",
    idToken: live.idToken,
    storageBucket: live.storageBucket,
    uid: live.uid,
    captureId
  });
  if (!capture || capture.ok !== true) {
    throw new Error(
      capture && typeof capture.error === "string" && capture.error || "Capture failed. Try again."
    );
  }
  const name = (capture.pageTitle || new URL(tab.url).hostname || "Untitled page").trim().slice(0, 120);
  const created = await createScan(live, {
    url: tab.url,
    name,
    captureId,
    capturePath: capture.capturePath,
    captureBytes: capture.captureBytes
  });
  const scan = {
    appId: created.appId,
    jobId: created.jobId,
    name,
    url: tab.url,
    source: "extension",
    status: "processing",
    stage: "queued",
    progress: 0,
    progressLabel: "Starting scan\u2026",
    error: null,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  await saveLastScan(scan);
  return { appId: created.appId, jobId: created.jobId };
}
chrome.runtime.onMessageExternal.addListener((message) => {
  if (!message || message.type !== "kloner-auth") return;
  const incoming = message;
  if (!incoming.idToken || !incoming.refreshToken || !incoming.uid) return;
  const auth = {
    idToken: incoming.idToken,
    refreshToken: incoming.refreshToken,
    email: incoming.email || "",
    apiKey: incoming.apiKey || "",
    storageBucket: incoming.storageBucket || "tracksitechanges-5743f.firebasestorage.app",
    tokenExpiresAt: incoming.tokenExpiresAt || Date.now() + 3600 * 1e3,
    uid: incoming.uid
  };
  void saveAuth(auth).then(() => {
    void chrome.runtime.sendMessage({ type: "kloner-signed-in" }).catch(() => void 0);
  });
});
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const incoming = message;
  if (!incoming || typeof incoming.type !== "string") return void 0;
  if (incoming.type === "get-state") {
    void loadAuth().then((auth) => buildPopupState(auth)).then((state) => sendResponse({ ok: true, state })).catch(
      (err) => sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Could not load state."
      })
    );
    return true;
  }
  if (incoming.type === "sign-in") {
    const url = `${EXTENSION_AUTH_PAGE}?ext=${encodeURIComponent(chrome.runtime.id)}`;
    void chrome.tabs.create({ url }).then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Could not open sign-in."
      })
    );
    return true;
  }
  if (incoming.type === "sign-out") {
    void clearAuth().then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Could not sign out."
      })
    );
    return true;
  }
  if (incoming.type === "clone-current-tab") {
    void loadAuth().then(async (auth) => {
      if (!auth) throw new Error("signed-out");
      return cloneCurrentTab(auth, incoming.confirmed === true);
    }).then((result) => sendResponse({ ok: true, ...result })).catch(
      (err) => sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Clone failed.",
        needsConfirm: err instanceof Error && err.needsConfirm === true
      })
    );
    return true;
  }
  if (incoming.type === "get-scan") {
    void loadAuth().then(async (auth) => {
      if (!auth) throw new Error("signed-out");
      const scan = await fetchScan(auth, incoming.appId);
      await saveLastScan(scan);
      return scan;
    }).then((scan) => sendResponse({ ok: true, scan })).catch(
      (err) => sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Could not load the scan."
      })
    );
    return true;
  }
  return void 0;
});
