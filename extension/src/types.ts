/**
 * Shared types for the Kloner Chrome extension.
 *
 * Auth model (Hadron pattern, spec section 4): no pasted tokens. The user
 * signs in on kloner.app/extension-auth in a normal browser tab; that page
 * hands the extension a Firebase ID token + refresh token via
 * externally_connectable messaging. The extension refreshes the ID token
 * through the Firebase Secure Token REST API. Auth state is stored in
 * chrome.storage.session only, never on disk, so closing the browser
 * signs the extension out (see api.ts).
 */

export type AuthState = {
  idToken: string;
  refreshToken: string;
  email: string;
  /** Firebase web API key (public client key, also embedded in the web app). */
  apiKey: string;
  /** Firebase Storage bucket, e.g. tracksitechanges-5743f.firebasestorage.app */
  storageBucket: string;
  /** Epoch ms when the ID token expires (from getIdTokenResult). */
  tokenExpiresAt: number;
  uid: string;
};

export type AccountInfo = {
  email: string;
  tier: "free" | "pro" | "agency" | "enterprise" | "unknown";
  planActive: boolean;
  preview: {
    /** Credits charged for one extension scan. Source of truth server-side. */
    cost: number;
    /** Credits left this month, null when the tier is unlimited. */
    remaining: number | null;
    /** Monthly preview-credit limit, null when unlimited. */
    monthlyLimit: number | null;
  };
};

export type ScanStatus = {
  appId: string;
  jobId: string | null;
  name: string;
  url: string;
  source: string;
  status: string;
  stage: string | null;
  progress: number | null;
  progressLabel: string | null;
  error: string | null;
  updatedAt: string | null;
};

/** What the content-script capture returns to the background worker. */
export type CaptureUploadResult = {
  ok: true;
  /** Firebase Storage object path, e.g. kloner_images/<uid>/extension-captures/<id>.zip */
  capturePath: string;
  captureBytes: number;
  assetCount: number;
  droppedAssets: number;
  pageTitle: string;
};

export type CaptureUploadFailure = {
  ok: false;
  error: string;
};

export type CaptureResult = CaptureUploadResult | CaptureUploadFailure;

/** Messages the popup sends to the background service worker. */
export type PopupMessage =
  | { type: "get-state" }
  | { type: "sign-in" }
  | { type: "sign-out" }
  | { type: "clone-current-tab"; confirmed?: boolean }
  | { type: "get-scan"; appId: string };

export type PopupState = {
  signedIn: boolean;
  email: string | null;
  account: AccountInfo | null;
  accountError: string | null;
  cloning: boolean;
  cloneProgress: string | null;
  lastScan: ScanStatus | null;
  lastError: string | null;
};

/** Message the kloner.app/extension-auth page sends to the extension. */
export type ExtensionAuthMessage = {
  type: "kloner-auth";
  idToken: string;
  refreshToken: string;
  email: string;
  uid: string;
  apiKey: string;
  storageBucket: string;
  tokenExpiresAt: number;
};

/** Message the background sends to the capture content script. */
export type CaptureRequest = {
  type: "kloner-capture";
  idToken: string;
  storageBucket: string;
  uid: string;
  captureId: string;
};
