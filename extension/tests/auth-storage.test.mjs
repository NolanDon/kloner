/**
 * Token storage tests (Ethan findings). Bundles src/api.ts with the
 * local esbuild and drives the storage helpers with fake
 * chrome.storage areas: auth must land in session storage, never in
 * local storage; a legacy local copy is migrated and deleted; with
 * no session storage the fallback is memory only; sign-out clears
 * both areas.
 *
 * Run: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

async function loadApi() {
  const outFile = join(tmpdir(), `kloner-api-test-${Date.now()}-${Math.random()}.mjs`);
  await build({
    entryPoints: ["src/api.ts"],
    bundle: true,
    format: "esm",
    outfile: outFile,
  });
  try {
    return await import(pathToFileURL(outFile).href);
  } finally {
    await unlink(outFile).catch(() => undefined);
  }
}

function fakeArea(seed = {}) {
  const data = { ...seed };
  return {
    data,
    async get(keys) {
      const out = {};
      for (const key of keys) if (key in data) out[key] = data[key];
      return out;
    },
    async set(items) {
      Object.assign(data, items);
    },
    async remove(keys) {
      for (const key of keys) delete data[key];
    },
  };
}

const AUTH = {
  idToken: "id-token",
  refreshToken: "refresh-token",
  email: "user@example.com",
  apiKey: "public-api-key",
  storageBucket: "bucket.example",
  tokenExpiresAt: Date.now() + 3600 * 1000,
  uid: "uid-1",
};
const KEY = "kloner.auth.v1";

test("saveAuth writes to session storage and keeps local storage clean", async () => {
  const api = await loadApi();
  const session = fakeArea();
  const local = fakeArea({ [KEY]: { stale: true } });
  await api.saveAuthTo({ session, local }, AUTH);
  assert.deepEqual(session.data[KEY], AUTH);
  assert.equal(KEY in local.data, false, "no credential in local storage");
  assert.deepEqual(await api.loadAuthFrom({ session, local }), AUTH);
});

test("legacy local auth is migrated to session storage and deleted from disk", async () => {
  const api = await loadApi();
  const session = fakeArea();
  const local = fakeArea({ [KEY]: AUTH });
  assert.deepEqual(await api.loadAuthFrom({ session, local }), AUTH);
  assert.deepEqual(session.data[KEY], AUTH);
  assert.equal(KEY in local.data, false, "legacy disk copy deleted");
});

test("without session storage, auth is memory only and never written to local", async () => {
  const api = await loadApi();
  const local = fakeArea();
  await api.saveAuthTo({ session: null, local }, AUTH);
  assert.equal(KEY in local.data, false, "no fallback to disk");
  assert.deepEqual(await api.loadAuthFrom({ session: null, local }), AUTH);
  await api.clearAuthFrom({ session: null, local });
  assert.equal(await api.loadAuthFrom({ session: null, local }), null);
});

test("a failing session write falls back to memory, not disk", async () => {
  const api = await loadApi();
  const session = fakeArea();
  session.set = async () => {
    throw new Error("session storage unavailable");
  };
  const local = fakeArea();
  await api.saveAuthTo({ session, local }, AUTH);
  assert.equal(KEY in local.data, false, "no fallback to disk");
  assert.deepEqual(await api.loadAuthFrom({ session, local }), AUTH);
});

test("clearAuth clears session, local, and the last scan", async () => {
  const api = await loadApi();
  const session = fakeArea({ [KEY]: AUTH });
  const local = fakeArea({ [KEY]: AUTH, "kloner.lastScan.v1": { appId: "a1" } });
  await api.clearAuthFrom({ session, local });
  assert.equal(KEY in session.data, false);
  assert.equal(KEY in local.data, false);
  assert.equal("kloner.lastScan.v1" in local.data, false);
  assert.equal(await api.loadAuthFrom({ session, local }), null);
});
