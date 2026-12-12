# Kloner Chrome extension

MV3 extension. Clone the page you are looking at, including pages behind
a login, and send the scan straight to your Kloner account. One click in
the browser, the clone shows up in the Kloner app as if you started the
scan there.

Card #45. Spec: `../spec.md`.

## Layout

- `manifest.json` — MV3, minimal permissions, no `debugger`, no
  `webRequest`, no `cookies`, no declared content scripts, no remote code.
- `src/background.ts` — service worker. Owns the session, the capture
  upload, and scan creation. Does nothing until the user asks.
- `src/popup.ts` / `popup.html` / `popup.css` — toolbar popup: sign-in,
  account + credits, Clone button, scan progress, Open in Kloner.
- `src/capture.ts` — content script, injected on demand into the active
  tab only when the user clicks Clone. Serializes the rendered DOM,
  fetches same-origin assets with the page's own credentials, zips it,
  uploads the zip to the user's own Firebase Storage path.
- `src/refusal.ts` - capture refusal list and confirm step (banking,
  webmail, health, password manager, sign-in, Chrome Web Store, and
  Kloner billing pages are refused; checkout, billing, password, and
  login paths ask once). Mirrored in the scans route.
- `src/zip.ts` — dependency-free ZIP writer (raw-deflate via
  CompressionStream).
- `src/api.ts` — Kloner API client + Firebase token refresh (Secure Token
  REST API).
- `src/types.ts` — shared types.
- `dist/` — built output (what Chrome loads). Built with esbuild.
- `tests/` - zip writer, refusal list, and token storage tests.

## Permissions (why each one)

- `activeTab` — temporary access to the tab the user clicked on. The
  main capture grant.
- `scripting` — inject the capture script into the active tab on click.
- `storage` - keep the login token in session storage (memory only,
  cleared when the browser closes) and small non-secret local state.
- `host_permissions` — `https://kloner.app/*` (API), `https://firebasestorage.googleapis.com/*`
  (capture upload), `https://securetoken.googleapis.com/*` (token refresh).
- `externally_connectable` — `https://kloner.app/*`, so the
  `/extension-auth` page can hand the extension its tokens.
- NOT requested: `identity` (sign-in happens in a normal tab, not
  `chrome.identity`), `debugger` (never — trust killer, see spec),
  `webRequest`, `cookies`, broad hosts.

## Auth (no pasted tokens)

1. Popup: Sign in to Kloner. Opens `kloner.app/extension-auth?ext=<id>`.
2. That page uses the web app's normal Firebase login. When signed in it
   sends `{idToken, refreshToken, email, uid, apiKey, storageBucket}` to
   the extension and closes itself.
3. The extension stores the tokens in `chrome.storage.session` only,
   never in `chrome.storage.local`, so no refresh token sits in the
   browser profile on disk. Closing the browser signs the extension
   out; the user signs in again on the next start. That trade is on
   purpose. If session storage is unavailable, tokens are kept in
   worker memory only, never downgraded to disk. A legacy local copy
   from an older build is moved to session storage and deleted on
   first load. The ID token is refreshed through the Firebase Secure
   Token REST API. A rejected refresh signs the popup out with a
   plain message.

## Scan flow (server enforces everything)

1. Popup shows the credit cost before cloning ("This scan uses 15
   credits. You have N left.") — the numbers come from
   `GET /api/extension/me`.
2. Click Clone: the background checks the tab URL against the refusal
   list in `src/refusal.ts` (http/https only; banking, webmail, health,
   password manager, sign-in, Chrome Web Store, and Kloner billing
   pages refused with the reason named in the popup; sensitive but
   allowed pages ask for one confirm click first), fetches the
   account, injects the capture script,
   and the content script uploads the capture zip to
   `kloner_images/<uid>/extension-captures/<captureId>.zip`.
3. `POST /api/extension/scans` verifies the ID token, checks tier + preview
   credits, hands the capture to the backend, and only on 202 with
   `captureAccepted: true` consumes one preview credit (15) and writes the
   app document with `source: "extension"`. A retry with the same
   `captureId` reuses the job and never charges twice.
4. The dashboard already listens to `kloner_apps`, so the scan appears
   live with no refresh. The popup polls `GET /api/extension/scans/<appId>`
   while open and shows "Ready in Kloner" + Open in Kloner.

Capture limits (v1): zip 8 MB max, 150 assets, 1 MB per asset, 6 MB
assets total. Oversized assets are dropped (counted, not silent) and the
backend hydrates public references from their URLs. Linked pages from the
same site are recorded in `capture.json` (up to 5) for the multi-page
queue; one page per click in v1.

## Build / typecheck / test

```bash
npm install
npm run typecheck   # tsc --noEmit
npm run build       # esbuild -> dist/
npm test            # zip, refusal, and token storage tests
```

The extension has its own `tsconfig.json` and is excluded from the
Kloner web app's root tsconfig, so the app's `tsc` never compiles it.

## Load unpacked (dev)

Chrome > Extensions > Developer mode > Load unpacked > this folder.
Click the Kloner icon, sign in, open any page, Clone this page.

## What is NOT done yet (follow-ups, not this card)

- Backend capture branch: staged in `../backend-staging/` — don applies
  the patch and runs `fly deploy`. Until then the Vercel route answers
  503 `EXTENSION_CAPTURE_NOT_DEPLOYED` and charges nothing.
- Icons: `icons/` holds a README; the PNGs are generated separately and
  must be uploaded to the repo (binary files cannot go through the GitHub
  connector) before the store package is complete.
- Live past-login proof (spec 10A): needs the backend deploy + a signed-in
  test (fresh Moqup account). Not yet run.
- Store submission (#58), screenshots/video (#50), security audit (#47),
  RAG answers (#46), hero line (#44), launch (#51): separate cards.
