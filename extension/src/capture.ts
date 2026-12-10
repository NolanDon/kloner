/**
 * Capture content script. Injected on demand into the active tab only when
 * the user clicks Clone (spec section 3: no declared content scripts, no
 * background capture). Runs in the page's own session, so it sees exactly
 * what the signed-in user sees, including pages behind a login.
 *
 * It serializes the rendered DOM, fetches same-origin assets with the
 * page's own credentials, packs everything into a ZIP, and uploads the ZIP
 * straight to the user's own Firebase Storage path. Page content goes only
 * to Kloner's own Storage, and only for the page the user just asked to
 * clone. No page data is logged.
 */

import { buildZip } from "./zip";
import type {
  CaptureRequest,
  CaptureResult,
} from "./types";

const MAX_ASSETS = 150;
const MAX_ASSET_BYTES = 1 * 1024 * 1024;
const MAX_TOTAL_ASSET_BYTES = 6 * 1024 * 1024;
const MAX_ZIP_BYTES = 8 * 1024 * 1024;
const FETCH_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 15_000;

type CollectedAsset = {
  url: string;
  relPath: string;
  data: Uint8Array;
  contentType: string;
};

function toAbsoluteUrl(raw: string, base: string): string | null {
  const value = String(raw || "").trim();
  if (!value || value.startsWith("data:") || value.startsWith("blob:")) return null;
  if (/^(javascript|mailto|tel|sms|ftp):/i.test(value)) return null;
  try {
    const resolved = new URL(value, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url).origin === window.location.origin;
  } catch {
    return false;
  }
}

function rewriteCssUrls(css: string, base: string): string {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, raw) => {
    const abs = toAbsoluteUrl(raw, base);
    return abs ? `url("${abs}")` : full;
  });
}

function rewriteSrcset(srcset: string, base: string): string {
  return srcset
    .split(",")
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return part;
      const space = trimmed.search(/\s/);
      const urlPart = space === -1 ? trimmed : trimmed.slice(0, space);
      const rest = space === -1 ? "" : trimmed.slice(space);
      const abs = toAbsoluteUrl(urlPart, base);
      return abs ? `${abs}${rest}` : part;
    })
    .join(", ");
}

/** Serialize the live DOM with every reference rewritten to absolute URLs. */
function serializeDocument(): { html: string; assetUrls: Set<string> } {
  const base = window.location.href;
  const clone = document.documentElement.cloneNode(true) as HTMLElement;
  const assetUrls = new Set<string>();

  // Scripts never run in the generated clone; the rendered DOM already
  // holds the content. Drop them to keep the capture small and inert.
  clone.querySelectorAll("script, noscript, base").forEach((el) => el.remove());

  const collectFromStyleText = (css: string) => {
    const matches = css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi);
    for (const match of matches) {
      const abs = toAbsoluteUrl(match[2], base);
      if (abs && isSameOrigin(abs)) assetUrls.add(abs);
    }
  };

  clone.querySelectorAll("style").forEach((el) => {
    const text = el.textContent || "";
    collectFromStyleText(text);
    el.textContent = rewriteCssUrls(text, base);
  });

  const elements = [clone, ...Array.from(clone.querySelectorAll("*"))];
  for (const el of elements as HTMLElement[]) {
    for (const attr of ["src", "href", "action", "poster", "data"]) {
      const raw = el.getAttribute(attr);
      if (!raw) continue;
      const abs = toAbsoluteUrl(raw, base);
      if (!abs) continue;
      el.setAttribute(attr, abs);
      if (attr === "src" || attr === "href") {
        if (isSameOrigin(abs)) assetUrls.add(abs);
      }
    }
    const srcset = el.getAttribute("srcset");
    if (srcset) {
      const rewritten = rewriteSrcset(srcset, base);
      el.setAttribute("srcset", rewritten);
      for (const part of rewritten.split(",")) {
        const urlPart = part.trim().split(/\s+/)[0];
        if (urlPart && isSameOrigin(urlPart)) assetUrls.add(urlPart);
      }
    }
    const styleAttr = el.getAttribute("style");
    if (styleAttr) {
      collectFromStyleText(styleAttr);
      el.setAttribute("style", rewriteCssUrls(styleAttr, base));
    }
  }

  // Linked stylesheets are same-origin assets the backend cannot fetch
  // without the user's session, so they must ride in the capture.
  clone.querySelectorAll('link[rel="stylesheet"][href]').forEach((el) => {
    const abs = toAbsoluteUrl(el.getAttribute("href") || "", base);
    if (abs && isSameOrigin(abs)) assetUrls.add(abs);
  });

  const doctype = document.doctype
    ? `<!DOCTYPE ${document.doctype.name}>`
    : "<!DOCTYPE html>";
  return { html: `${doctype}\n${clone.outerHTML}`, assetUrls };
}

function extensionFor(url: string, contentType: string): string {
  const path = (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return "";
    }
  })();
  const fromPath = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(path)?.[1]?.toLowerCase();
  if (fromPath) return fromPath;
  const type = contentType.split(";")[0].trim().toLowerCase();
  const byType: Record<string, string> = {
    "text/css": "css",
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "image/avif": "avif",
    "font/woff2": "woff2",
    "font/woff": "woff",
    "font/ttf": "ttf",
    "application/font-woff": "woff",
  };
  return byType[type] || "bin";
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { credentials: "include", signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchAssets(urls: string[]): Promise<{
  assets: CollectedAsset[];
  dropped: number;
}> {
  const assets: CollectedAsset[] = [];
  let dropped = 0;
  let totalBytes = 0;
  let index = 0;
  const queue = [...urls].slice(0, MAX_ASSETS);
  dropped += Math.max(0, urls.length - queue.length);

  const workers = Array.from({ length: FETCH_CONCURRENCY }, async () => {
    while (index < queue.length) {
      const current = index;
      index += 1;
      const url = queue[current];
      try {
        const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
        if (!res.ok) {
          dropped += 1;
          continue;
        }
        const buf = await res.arrayBuffer();
        if (buf.byteLength === 0 || buf.byteLength > MAX_ASSET_BYTES) {
          dropped += 1;
          continue;
        }
        if (totalBytes + buf.byteLength > MAX_TOTAL_ASSET_BYTES) {
          dropped += 1;
          continue;
        }
        totalBytes += buf.byteLength;
        const contentType = res.headers.get("content-type") || "application/octet-stream";
        // `current` is the queue position, unique per URL even across
        // concurrent workers (assets.length is not safe to read here).
        assets.push({
          url,
          relPath: `assets/${current}.${extensionFor(url, contentType)}`,
          data: new Uint8Array(buf),
          contentType,
        });
      } catch {
        dropped += 1;
      }
    }
  });
  await Promise.all(workers);
  return { assets, dropped };
}

function collectLinkedPages(): string[] {
  const out: string[] = [];
  const seen = new Set<string>([window.location.href.split("#")[0]]);
  for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (out.length >= 5) break;
    const abs = toAbsoluteUrl(anchor.getAttribute("href") || "", window.location.href);
    if (!abs || !isSameOrigin(abs)) continue;
    const bare = abs.split("#")[0];
    if (seen.has(bare) || bare === window.location.href.split("#")[0]) continue;
    seen.add(bare);
    out.push(bare);
  }
  return out;
}

async function uploadZipToStorage(args: {
  idToken: string;
  storageBucket: string;
  objectPath: string;
  zip: Uint8Array;
}): Promise<void> {
  const name = encodeURIComponent(args.objectPath);
  const url =
    `https://firebasestorage.googleapis.com/upload/storage/v1/b/` +
    `${encodeURIComponent(args.storageBucket)}/o?uploadType=media&name=${name}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${args.idToken}`,
      "Content-Type": "application/zip",
    },
    body: args.zip as BodyInit,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`storage upload failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const json = (await res.json().catch(() => null)) as { name?: string } | null;
  if (!json || json.name !== args.objectPath) {
    throw new Error("storage upload returned an unexpected object");
  }
}

async function runCapture(request: CaptureRequest): Promise<CaptureResult> {
  const { html, assetUrls } = serializeDocument();
  const encoder = new TextEncoder();
  const htmlBytes = encoder.encode(html);
  if (htmlBytes.length > MAX_ZIP_BYTES) {
    return { ok: false, error: "This page is too large to clone from the extension." };
  }

  const { assets, dropped } = await fetchAssets([...assetUrls]);

  const originMap: Record<string, string> = {};
  for (const asset of assets) originMap[asset.relPath] = asset.url;

  const manifest = {
    version: 1,
    source: "extension",
    url: window.location.href,
    title: document.title || "",
    capturedAt: new Date().toISOString(),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    linkedPages: collectLinkedPages(),
    assetCount: assets.length,
    droppedAssets: dropped,
  };

  const files: Array<{ path: string; data: Uint8Array }> = [
    { path: "index.html", data: htmlBytes },
    { path: "capture.json", data: encoder.encode(JSON.stringify(manifest, null, 2)) },
    {
      path: "__kloner-capture-origins.json",
      data: encoder.encode(JSON.stringify(originMap, null, 2)),
    },
    ...assets.map((asset) => ({ path: asset.relPath, data: asset.data })),
  ];

  let zip = await buildZip(files);
  if (zip.length > MAX_ZIP_BYTES) {
    // Drop the largest assets until the archive fits; the page HTML stays.
    const sorted = [...assets].sort((a, b) => b.data.length - a.data.length);
    let droppedExtra = 0;
    while (zip.length > MAX_ZIP_BYTES && sorted.length > 0) {
      const removed = sorted.shift() as CollectedAsset;
      droppedExtra += 1;
      const remaining = assets.filter((a) => a !== removed);
      const remainingMap: Record<string, string> = {};
      for (const asset of remaining) remainingMap[asset.relPath] = asset.url;
      zip = await buildZip([
        { path: "index.html", data: htmlBytes },
        { path: "capture.json", data: encoder.encode(JSON.stringify({ ...manifest, assetCount: remaining.length, droppedAssets: dropped + droppedExtra }, null, 2)) },
        { path: "__kloner-capture-origins.json", data: encoder.encode(JSON.stringify(remainingMap, null, 2)) },
        ...remaining.map((asset) => ({ path: asset.relPath, data: asset.data })),
      ]);
      if (remaining.length === 0) break;
    }
    if (zip.length > MAX_ZIP_BYTES) {
      return { ok: false, error: "This page is too large to clone from the extension." };
    }
    // `sorted` holds the assets that survived the drops.
    return finishUpload(request, zip, sorted.length, dropped + droppedExtra);
  }
  return finishUpload(request, zip, assets.length, dropped);
}

async function finishUpload(
  request: CaptureRequest,
  zip: Uint8Array,
  assetCount: number,
  droppedAssets: number,
): Promise<CaptureResult> {
  const objectPath = `kloner_images/${request.uid}/extension-captures/${request.captureId}.zip`;
  await uploadZipToStorage({
    idToken: request.idToken,
    storageBucket: request.storageBucket,
    objectPath,
    zip,
  });
  return {
    ok: true,
    capturePath: objectPath,
    captureBytes: zip.length,
    assetCount,
    droppedAssets,
    pageTitle: document.title || "",
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "kloner-capture") return undefined;
  runCapture(message as CaptureRequest)
    .then((result) => sendResponse(result))
    .catch((err: unknown) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Capture failed.",
      } satisfies CaptureResult),
    );
  return true;
});
