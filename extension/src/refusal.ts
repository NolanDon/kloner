/**
 * Capture refusal list and confirm step (Ethan security findings, spec
 * section 3, Dec 12 2026).
 *
 * Three outcomes for a page the user asks to clone:
 *   refuse  - never capture, no override. Banking and payments, webmail,
 *             health portals, password managers, sign-in pages, the
 *             Chrome Web Store, and Kloner's own billing pages. The
 *             popup names the category so the user knows why.
 *   confirm - sensitive but allowed (a checkout, billing, password, or
 *             login path on an otherwise normal site). The popup asks
 *             once, with the reason, before any capture starts.
 *   allow   - everything else, including dashboards, admin panels, and
 *             settings pages, which are the core use case.
 *
 * The list is deliberately conservative: hostname rules match whole
 * domains and their subdomains, plus a few obvious hostname words
 * (a label containing "bank", a "mail." or "vault." subdomain). A false
 * positive costs one refused clone with a clear message. A false
 * negative could send a banking or inbox page to Kloner's servers.
 * When in doubt, this file refuses.
 *
 * This module is pure (no chrome APIs) so it is unit tested directly.
 * The same hard-refusal rules are mirrored in the scans route
 * (app/api/extension/scans/route.ts) so a modified extension build
 * still cannot start a scan from a refused page. Keep the two lists
 * in sync: edit both or neither. The confirm step is popup UX only;
 * the server cannot verify a confirm click, so it does not pretend to.
 */

export type CaptureDecision =
  | { action: "allow" }
  | { action: "confirm"; category: string; reason: string }
  | { action: "refuse"; category: string; reason: string };

type RefusalRule = {
  category: string;
  /** Plain words for the popup, naming why. */
  reason: string;
  /** Exact hostnames, matched with all their subdomains. */
  hosts: string[];
};

/** Hostname equals the domain or is a subdomain of it. */
function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

const REFUSAL_RULES: RefusalRule[] = [
  {
    category: "banking",
    reason:
      "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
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
      "connect.stripe.com",
    ],
  },
  {
    category: "webmail",
    reason:
      "Kloner will not clone webmail. Your inbox should never leave your browser.",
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
      "mail.aol.com",
    ],
  },
  {
    category: "health",
    reason:
      "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    hosts: [
      "mychart.com",
      "kaiserpermanente.org",
      "kp.org",
      "uhc.com",
      "aetna.com",
      "cigna.com",
      "bcbs.com",
      "anthem.com",
      "humana.com",
    ],
  },
  {
    category: "password-manager",
    reason:
      "Kloner will not clone password manager pages. Your passwords should never leave your browser.",
    hosts: [
      "1password.com",
      "lastpass.com",
      "bitwarden.com",
      "dashlane.com",
      "nordpass.com",
      "keepersecurity.com",
      "pass.proton.me",
    ],
  },
  {
    category: "sign-in",
    reason:
      "Kloner will not clone sign-in pages. Sign in first, then clone the page you land on.",
    hosts: [
      "accounts.google.com",
      "login.microsoftonline.com",
      "appleid.apple.com",
    ],
  },
  {
    category: "chrome-web-store",
    reason: "Chrome Web Store pages cannot be cloned.",
    hosts: ["chromewebstore.google.com"],
  },
];

/** Path segments that hard-refuse on any host, by category. */
const REFUSAL_PATH_SEGMENTS: { category: string; reason: string; segments: string[] }[] = [
  {
    category: "banking",
    reason:
      "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
    segments: ["online-banking", "onlinebanking", "internet-banking"],
  },
  {
    category: "webmail",
    reason:
      "Kloner will not clone webmail. Your inbox should never leave your browser.",
    segments: ["webmail"],
  },
  {
    category: "health",
    reason:
      "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    segments: ["mychart", "patient-portal", "patientportal"],
  },
];

/**
 * Sensitive but allowed: one confirm click in the popup, with the
 * reason shown, before capture. Dashboard, admin, account, and
 * settings paths are NOT here on purpose: cloning your own dashboard
 * is the product. Checkout, billing, password, and login paths get
 * the extra click because they often show card or credential details.
 */
const CONFIRM_PATH_SEGMENTS = [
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
  "sign_in",
];

const CONFIRM_HOST_LABELS = ["checkout", "billing", "pay"];

function pathSegments(pathname: string): string[] {
  return pathname
    .toLowerCase()
    .split("/")
    .filter((segment) => segment.length > 0);
}

export function classifyCaptureUrl(url: string | undefined): CaptureDecision {
  if (!url) {
    return { action: "refuse", category: "no-tab", reason: "No active tab." };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return {
      action: "refuse",
      category: "invalid-url",
      reason: "This page cannot be cloned.",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      action: "refuse",
      category: "browser-page",
      reason: "This page cannot be cloned. Open a normal web page, then try again.",
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  const labels = hostname.split(".");
  const segments = pathSegments(parsed.pathname);

  // Kloner's own billing and checkout pages (spec section 3).
  if (
    (hostname === "kloner.app" || hostname === "www.kloner.app") &&
    (segments.includes("billing") || segments.includes("checkout"))
  ) {
    return {
      action: "refuse",
      category: "kloner-billing",
      reason: "Kloner billing pages cannot be cloned.",
    };
  }

  for (const rule of REFUSAL_RULES) {
    if (rule.hosts.some((domain) => hostMatches(hostname, domain))) {
      return { action: "refuse", category: rule.category, reason: rule.reason };
    }
  }

  // Obvious hostname words, for the long tail the domain list misses.
  if (labels.some((label) => label.includes("bank") || label.includes("creditunion"))) {
    return {
      action: "refuse",
      category: "banking",
      reason:
        "Kloner will not clone banking or payment pages. Your account details should never leave your browser.",
    };
  }
  if (labels[0] === "mail" || labels[0] === "webmail") {
    return {
      action: "refuse",
      category: "webmail",
      reason:
        "Kloner will not clone webmail. Your inbox should never leave your browser.",
    };
  }
  if (labels.some((label) => label.includes("mychart"))) {
    return {
      action: "refuse",
      category: "health",
      reason:
        "Kloner will not clone health or patient portal pages. Your medical details should never leave your browser.",
    };
  }
  if (labels[0] === "vault") {
    return {
      action: "refuse",
      category: "password-manager",
      reason:
        "Kloner will not clone password manager pages. Your passwords should never leave your browser.",
    };
  }
  // iCloud mail lives under a normal-looking host.
  if (hostMatches(hostname, "icloud.com") && segments[0] === "mail") {
    return {
      action: "refuse",
      category: "webmail",
      reason:
        "Kloner will not clone webmail. Your inbox should never leave your browser.",
    };
  }

  for (const rule of REFUSAL_PATH_SEGMENTS) {
    if (rule.segments.some((segment) => segments.includes(segment))) {
      return { action: "refuse", category: rule.category, reason: rule.reason };
    }
  }

  if (
    CONFIRM_HOST_LABELS.includes(labels[0]) ||
    CONFIRM_PATH_SEGMENTS.some((segment) => segments.includes(segment))
  ) {
    return {
      action: "confirm",
      category: "sensitive-page",
      reason:
        "This looks like a checkout, billing, password, or login page. It may show card or account details, and cloning sends the page to your Kloner account. Clone it anyway?",
    };
  }

  return { action: "allow" };
}
