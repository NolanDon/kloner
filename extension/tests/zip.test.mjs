/**
 * Zip writer test. Bundles src/zip.ts with the local esbuild, builds an
 * archive, and verifies it structurally: local headers, central directory,
 * CRC32, and raw-deflate payloads decompressed with node:zlib.
 *
 * Run: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { build } from "esbuild";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function u32le(view, offset) {
  return view.getUint32(offset, true);
}

test("buildZip produces a valid archive with stored and deflated entries", async () => {
  const outFile = join(tmpdir(), `kloner-zip-test-${Date.now()}.mjs`);
  await build({
    entryPoints: ["src/zip.ts"],
    bundle: true,
    format: "esm",
    outfile: outFile,
  });
  try {
    const { buildZip, crc32 } = await import(pathToFileURL(outFile).href);
    const html = new TextEncoder().encode("<html><body>Hello Kloner</body></html>");
    const css = new TextEncoder().encode("body { color: red; }\n".repeat(200));
    const manifest = new TextEncoder().encode(
      JSON.stringify({ "assets/0.css": "https://example.com/style.css" }),
    );

    const zip = await buildZip([
      { path: "index.html", data: html },
      { path: "assets/0.css", data: css },
      { path: "__kloner-capture-origins.json", data: manifest },
    ]);

    // End of central directory: total entry count sits at EOCD offset 10.
    assert.equal(u32le(new DataView(zip.buffer), zip.length - 22), 0x06054b50);
    const centralCount = new DataView(zip.buffer).getUint16(zip.length - 12, true);
    assert.equal(centralCount, 3);

    // Walk the local file headers and verify each entry.
    const expected = new Map([
      ["index.html", html],
      ["assets/0.css", css],
      ["__kloner-capture-origins.json", manifest],
    ]);
    let offset = 0;
    let seen = 0;
    while (offset < zip.length - 22) {
      const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
      const sig = u32le(view, offset);
      if (sig === 0x02014b50) break; // central directory
      assert.equal(sig, 0x04034b50, `bad local header at ${offset}`);
      const method = view.getUint16(offset + 8, true);
      const crc = u32le(view, offset + 14);
      const compressedSize = u32le(view, offset + 18);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const name = new TextDecoder().decode(
        zip.subarray(offset + 30, offset + 30 + nameLen),
      );
      const dataStart = offset + 30 + nameLen + extraLen;
      const payload = zip.subarray(dataStart, dataStart + compressedSize);
      const original = expected.get(name);
      assert.ok(original, `unexpected entry ${name}`);
      const decoded = method === 8 ? inflateRawSync(payload) : payload;
      assert.deepEqual(new Uint8Array(decoded), original, `content mismatch for ${name}`);
      assert.equal(crc, crc32(original), `crc mismatch for ${name}`);
      offset = dataStart + compressedSize;
      seen += 1;
    }
    assert.equal(seen, 3);
  } finally {
    await unlink(outFile).catch(() => undefined);
  }
});
