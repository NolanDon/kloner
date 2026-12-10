"use strict";
(() => {
  // src/zip.ts
  var CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();
  function crc32(data) {
    let crc = 4294967295;
    for (let i = 0; i < data.length; i += 1) {
      crc = CRC_TABLE[(crc ^ data[i]) & 255] ^ crc >>> 8;
    }
    return (crc ^ 4294967295) >>> 0;
  }
  async function deflateRaw(data) {
    const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  function u16le(value) {
    const out = new Uint8Array(2);
    new DataView(out.buffer).setUint16(0, value & 65535, true);
    return out;
  }
  function u32le(value) {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value >>> 0, true);
    return out;
  }
  function concat(parts) {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
  async function buildZip(files) {
    const chunks = [];
    const entries = [];
    let offset = 0;
    const encoder = new TextEncoder();
    for (const file of files) {
      const nameBytes = encoder.encode(file.path);
      if (nameBytes.length > 65535) {
        throw new Error(`zip path too long: ${file.path}`);
      }
      const crc = crc32(file.data);
      let compressed = await deflateRaw(file.data);
      let method = 8;
      if (compressed.length >= file.data.length) {
        compressed = file.data;
        method = 0;
      }
      const localHeader = concat([
        u32le(67324752),
        u16le(20),
        u16le(2048),
        // UTF-8 filenames
        u16le(method),
        u16le(0),
        // mod time
        u16le(0),
        // mod date
        u32le(crc),
        u32le(compressed.length),
        u32le(file.data.length),
        u16le(nameBytes.length),
        u16le(0),
        // extra length
        nameBytes
      ]);
      entries.push({
        name: file.path,
        nameBytes,
        crc,
        compressed,
        uncompressedSize: file.data.length,
        method,
        localHeaderOffset: offset
      });
      chunks.push(localHeader, compressed);
      offset += localHeader.length + compressed.length;
    }
    const centralStart = offset;
    for (const entry of entries) {
      const central = concat([
        u32le(33639248),
        u16le(20),
        // version made by
        u16le(20),
        // version needed
        u16le(2048),
        u16le(entry.method),
        u16le(0),
        u16le(0),
        u32le(entry.crc),
        u32le(entry.compressed.length),
        u32le(entry.uncompressedSize),
        u16le(entry.nameBytes.length),
        u16le(0),
        // extra
        u16le(0),
        // comment
        u16le(0),
        // disk
        u16le(0),
        // internal attrs
        u32le(0),
        // external attrs
        u32le(entry.localHeaderOffset),
        entry.nameBytes
      ]);
      chunks.push(central);
      offset += central.length;
    }
    const centralSize = offset - centralStart;
    const end = concat([
      u32le(101010256),
      u16le(0),
      u16le(0),
      u16le(entries.length),
      u16le(entries.length),
      u32le(centralSize),
      u32le(centralStart),
      u16le(0)
    ]);
    chunks.push(end);
    return concat(chunks);
  }

  // src/capture.ts
  var MAX_ASSETS = 150;
  var MAX_ASSET_BYTES = 1 * 1024 * 1024;
  var MAX_TOTAL_ASSET_BYTES = 6 * 1024 * 1024;
  var MAX_ZIP_BYTES = 8 * 1024 * 1024;
  var FETCH_CONCURRENCY = 6;
  var FETCH_TIMEOUT_MS = 15e3;
  function toAbsoluteUrl(raw, base) {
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
  function isSameOrigin(url) {
    try {
      return new URL(url).origin === window.location.origin;
    } catch {
      return false;
    }
  }
  function rewriteCssUrls(css, base) {
    return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, raw) => {
      const abs = toAbsoluteUrl(raw, base);
      return abs ? `url("${abs}")` : full;
    });
  }
  function rewriteSrcset(srcset, base) {
    return srcset.split(",").map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return part;
      const space = trimmed.search(/\s/);
      const urlPart = space === -1 ? trimmed : trimmed.slice(0, space);
      const rest = space === -1 ? "" : trimmed.slice(space);
      const abs = toAbsoluteUrl(urlPart, base);
      return abs ? `${abs}${rest}` : part;
    }).join(", ");
  }
  function serializeDocument() {
    const base = window.location.href;
    const clone = document.documentElement.cloneNode(true);
    const assetUrls = /* @__PURE__ */ new Set();
    clone.querySelectorAll("script, noscript, base").forEach((el) => el.remove());
    const collectFromStyleText = (css) => {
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
    for (const el of elements) {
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
    clone.querySelectorAll('link[rel="stylesheet"][href]').forEach((el) => {
      const abs = toAbsoluteUrl(el.getAttribute("href") || "", base);
      if (abs && isSameOrigin(abs)) assetUrls.add(abs);
    });
    const doctype = document.doctype ? `<!DOCTYPE ${document.doctype.name}>` : "<!DOCTYPE html>";
    return { html: `${doctype}
${clone.outerHTML}`, assetUrls };
  }
  function extensionFor(url, contentType) {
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
    const byType = {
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
      "application/font-woff": "woff"
    };
    return byType[type] || "bin";
  }
  async function fetchWithTimeout(url, timeoutMs) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { credentials: "include", signal: controller.signal });
    } finally {
      window.clearTimeout(timer);
    }
  }
  async function fetchAssets(urls) {
    const assets = [];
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
          assets.push({
            url,
            relPath: `assets/${current}.${extensionFor(url, contentType)}`,
            data: new Uint8Array(buf),
            contentType
          });
        } catch {
          dropped += 1;
        }
      }
    });
    await Promise.all(workers);
    return { assets, dropped };
  }
  function collectLinkedPages() {
    const out = [];
    const seen = /* @__PURE__ */ new Set([window.location.href.split("#")[0]]);
    for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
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
  async function uploadZipToStorage(args) {
    const name = encodeURIComponent(args.objectPath);
    const url = `https://firebasestorage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(args.storageBucket)}/o?uploadType=media&name=${name}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${args.idToken}`,
        "Content-Type": "application/zip"
      },
      body: args.zip
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`storage upload failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const json = await res.json().catch(() => null);
    if (!json || json.name !== args.objectPath) {
      throw new Error("storage upload returned an unexpected object");
    }
  }
  async function runCapture(request) {
    const { html, assetUrls } = serializeDocument();
    const encoder = new TextEncoder();
    const htmlBytes = encoder.encode(html);
    if (htmlBytes.length > MAX_ZIP_BYTES) {
      return { ok: false, error: "This page is too large to clone from the extension." };
    }
    const { assets, dropped } = await fetchAssets([...assetUrls]);
    const originMap = {};
    for (const asset of assets) originMap[asset.relPath] = asset.url;
    const manifest = {
      version: 1,
      source: "extension",
      url: window.location.href,
      title: document.title || "",
      capturedAt: (/* @__PURE__ */ new Date()).toISOString(),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      linkedPages: collectLinkedPages(),
      assetCount: assets.length,
      droppedAssets: dropped
    };
    const files = [
      { path: "index.html", data: htmlBytes },
      { path: "capture.json", data: encoder.encode(JSON.stringify(manifest, null, 2)) },
      {
        path: "__kloner-capture-origins.json",
        data: encoder.encode(JSON.stringify(originMap, null, 2))
      },
      ...assets.map((asset) => ({ path: asset.relPath, data: asset.data }))
    ];
    let zip = await buildZip(files);
    if (zip.length > MAX_ZIP_BYTES) {
      const sorted = [...assets].sort((a, b) => b.data.length - a.data.length);
      let droppedExtra = 0;
      while (zip.length > MAX_ZIP_BYTES && sorted.length > 0) {
        const removed = sorted.shift();
        droppedExtra += 1;
        const remaining = assets.filter((a) => a !== removed);
        const remainingMap = {};
        for (const asset of remaining) remainingMap[asset.relPath] = asset.url;
        zip = await buildZip([
          { path: "index.html", data: htmlBytes },
          { path: "capture.json", data: encoder.encode(JSON.stringify({ ...manifest, assetCount: remaining.length, droppedAssets: dropped + droppedExtra }, null, 2)) },
          { path: "__kloner-capture-origins.json", data: encoder.encode(JSON.stringify(remainingMap, null, 2)) },
          ...remaining.map((asset) => ({ path: asset.relPath, data: asset.data }))
        ]);
        if (remaining.length === 0) break;
      }
      if (zip.length > MAX_ZIP_BYTES) {
        return { ok: false, error: "This page is too large to clone from the extension." };
      }
      return finishUpload(request, zip, sorted.length, dropped + droppedExtra);
    }
    return finishUpload(request, zip, assets.length, dropped);
  }
  async function finishUpload(request, zip, assetCount, droppedAssets) {
    const objectPath = `kloner_images/${request.uid}/extension-captures/${request.captureId}.zip`;
    await uploadZipToStorage({
      idToken: request.idToken,
      storageBucket: request.storageBucket,
      objectPath,
      zip
    });
    return {
      ok: true,
      capturePath: objectPath,
      captureBytes: zip.length,
      assetCount,
      droppedAssets,
      pageTitle: document.title || ""
    };
  }
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== "kloner-capture") return void 0;
    runCapture(message).then((result) => sendResponse(result)).catch(
      (err) => sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Capture failed."
      })
    );
    return true;
  });
})();
