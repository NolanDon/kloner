/**
 * Refusal list and confirm step tests (Ethan findings). Bundles
 * src/refusal.ts with the local esbuild and checks the decision for
 * banking, webmail, health, password manager, sign-in, Chrome Web
 * Store, and Kloner billing pages, the confirm cases, and the normal
 * dashboard pages that must stay allowed.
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

async function loadRefusal() {
  const outFile = join(tmpdir(), `kloner-refusal-test-${Date.now()}.mjs`);
  await build({
    entryPoints: ["src/refusal.ts"],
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

test("refuses banking, webmail, health, password manager, sign-in, store, and Kloner billing pages", async () => {
  const { classifyCaptureUrl } = await loadRefusal();
  const refused = [
    ["https://www.chase.com/myaccount", "banking"],
    ["https://secure.bankofamerica.com/login", "banking"],
    ["https://www.paypal.com/myaccount/summary", "banking"],
    ["https://checkout.stripe.com/c/pay/cs_test_123", "banking"],
    ["https://mybank.example.com/accounts", "banking"],
    ["https://example.com/online-banking/home", "banking"],
    ["https://mail.google.com/mail/u/0/#inbox", "webmail"],
    ["https://outlook.live.com/mail/0/", "webmail"],
    ["https://mail.example.com/inbox", "webmail"],
    ["https://www.icloud.com/mail/", "webmail"],
    ["https://example.com/webmail/", "webmail"],
    ["https://mychart.examplehospital.org/MyChart/Home", "health"],
    ["https://example.com/patient-portal/results", "health"],
    ["https://my.1password.com/vaults", "password-manager"],
    ["https://vault.bitwarden.com/", "password-manager"],
    ["https://vault.example.com/secrets", "password-manager"],
    ["https://accounts.google.com/signin", "sign-in"],
    ["https://chromewebstore.google.com/detail/example", "chrome-web-store"],
    ["https://kloner.app/billing", "kloner-billing"],
    ["https://www.kloner.app/checkout/session", "kloner-billing"],
    ["chrome://extensions/", "browser-page"],
    ["about:blank", "browser-page"],
    [undefined, "no-tab"],
    ["not a url", "invalid-url"],
  ];
  for (const [url, category] of refused) {
    const decision = classifyCaptureUrl(url);
    assert.equal(decision.action, "refuse", `${url} should be refused`);
    assert.equal(decision.category, category, `${url} category`);
    assert.ok(decision.reason.length > 10, `${url} should name why`);
  }
});

test("asks for one confirm on sensitive but allowed pages", async () => {
  const { classifyCaptureUrl } = await loadRefusal();
  const confirm = [
    "https://shop.example.com/checkout",
    "https://app.example.com/billing/invoices",
    "https://app.example.com/settings/password",
    "https://example.com/login",
    "https://billing.example.com/invoices",
    "https://pay.example.com/invoice/42",
  ];
  for (const url of confirm) {
    const decision = classifyCaptureUrl(url);
    assert.equal(decision.action, "confirm", `${url} should need a confirm`);
    assert.match(decision.reason, /Clone it anyway/);
  }
});

test("allows normal pages, including the dashboards the product exists for", async () => {
  const { classifyCaptureUrl } = await loadRefusal();
  const allowed = [
    "https://moqup.app/dashboard",
    "https://kloner.app/dashboard",
    "https://app.example.com/admin/users",
    "https://app.example.com/settings/workspace",
    "https://app.example.com/account/profile",
    "https://example.com/pricing",
    "https://stripe.com/pricing",
    "http://localhost:3000/dashboard",
  ];
  for (const url of allowed) {
    assert.equal(classifyCaptureUrl(url).action, "allow", `${url} should be allowed`);
  }
});
