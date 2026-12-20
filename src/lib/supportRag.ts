import type FirebaseFirestore from "firebase-admin/firestore";

export type SupportDoc = {
    id: string;
    text: string;
    embedding?: number[];
};

export type RankedSupportDoc = SupportDoc & { score: number };

const CODE_EXPORT_HINTS = [
    /(?:export|exporting|download|downloadable|downloading)\s+(?:the\s+)?(?:code|source|project|repo|repository)/i,
    /(?:code|source|project|repo|repository)\s+(?:export|exporting|download|downloadable|downloaded)/i,
    /\bcode export\b/i,
    /\bexport code\b/i,
];

const CODE_EXPORT_POLICY_DOC: SupportDoc = {
    id: "code-export-policy",
    text:
        "Users can download their project source code from inside the App Builder editor. Direct them to the top toolbar at the upper-right of the editor and click the button labeled Download code (down-arrow icon), beside Deploy. The download is a ZIP file and requires an active paid subscription. If the button is disabled, wait for the project files to finish loading. If a download fails, ask them to retry and share the exact error shown.",
};

// Core app knowledge, in code so it can never go stale the way the
// admin-edited support_doc collection did (free scan shipped Dec 16 2026
// was missing there, so "How does the free scan work?" got "I cannot
// answer that" on Dec 20). Every fact below is sourced from the repo or
// live pages; update this list in the same change as any pricing, credit,
// or terms change. Always included in the prompt: it is small, and
// retrieval misses must never dead-end an app question again.
export const SUPPORT_KNOWLEDGE_DOCS: SupportDoc[] = [
    CODE_EXPORT_POLICY_DOC,
    {
        id: "free-scan-and-preview",
        text: "Free scan: a free account in an eligible country gets exactly one free preview scan of a website URL, no card needed. Paste the URL on the dashboard and Kloner scans the page and builds an editable preview draft. If the scan fails, the free scan is not used up, they can try again. After the free scan, the paywall sits at the second scan, deploy, and download: those need a paid plan or trial. Kloner is freemium with a free preview, not fully free. Source: kloner.app and kloner.app/price.",
    },
    {
        id: "pricing-and-trial",
        text: "Pricing (kloner.app/price): Free $0 forever with limited preview credits. Pro $29.00/month with a 7-day free trial for eligible new accounts, then $29.00/month, cancel anytime, secure checkout via Stripe. Agency $99/year, billed yearly, cancel anytime. Pro includes 100 screenshot credits (10 site captures/month), 400 preview credits (25 site generations/month), and 300 monthly AI credits. Agency includes 400 screenshot credits, 1500 preview credits, and 1200 monthly AI credits. Always cite kloner.app/price for current pricing.",
    },
    {
        id: "credits-and-topup",
        text: "Credits: there are screenshot/scan credits (a scan capture costs 10), preview credits for site generations, and AI credits for editor AI edits and Ask. Balances and limits show on the dashboard and in Settings under usage. AI credit top-up: 400 credits for $40.00 one-time ($0.10 per credit, never expires) from Add credits in the editor or kloner.app/topup. A paid plan is needed before top-up. If credits look wrong, ask for a screenshot of Settings usage and the exact action that charged them.",
    },
    {
        id: "editor-edits-and-ask",
        text: "Editor AI: Task mode makes changes (describe the change, the agent edits the draft and confirms in chat when done, with Undo/Keep). Ask mode answers questions about the page without changing it. Auto mode picks. Edits cost AI credits. If an edit seems stuck, keep the editor open; completion confirms in chat. If the preview looks wrong after an edit, Undo restores the previous state. Custom tab edits text, images, and styles by hand.",
    },
    {
        id: "deploy-and-download",
        text: "Deploy and download need an active paid subscription. Download code (ZIP) is the down-arrow button at the upper-right of the editor beside Deploy. Deploy publishes the draft to a live URL from the same toolbar. Free preview drafts cannot deploy or download until upgraded. If a deploy or download fails, retry once and share the exact error wording shown.",
    },
    {
        id: "cancellation",
        text: "Cancellation: cancel anytime from Settings, Billing & subscription. Cancelling revokes paid access immediately and the account reverts to the free plan right away. Paid features stop at cancellation; never say paid access continues after cancelling, because that is wrong for Kloner. There is no need to email to cancel. If no cancel control shows, the account may be on a free plan or the subscription may still be syncing; check the plan and Stripe status lines in Settings and share a screenshot. Trial: cancelling during the 7-day trial avoids the first charge. Cite kloner.app/price wording: cancel anytime.",
    },
    {
        id: "renewal-and-billing",
        text: "Renewal: Pro renews monthly at $29.00, Agency yearly at $99, charged to the payment method on file via Stripe until cancelled. If a renewal payment fails, Stripe retries and Kloner emails about it; update the card in Settings billing to keep access. Bank verification (3D Secure) may ask the user to approve in their banking app; paid access starts only after payment completes. Prices or plan changes get notice where required by law before applying to a renewal (kloner.app/terms).",
    },
    {
        id: "refunds-terms",
        text: "Refunds: the Terms of Service at kloner.app/terms state, verbatim: \"Unless applicable law requires otherwise or the checkout terms say otherwise, fees are non-refundable.\" Quote that sentence exactly, word for word, and cite kloner.app/terms. Do not paraphrase it into different wording. The terms contain no case-by-case review promise, so never say refunds are considered case by case, and never promise a refund, credit, or exception. If the user disputes a specific charge on their own account, that is account-specific: escalate to a human with the charge date and amount, and say a human will review it against the terms.",
    },
    {
        id: "account-and-settings",
        text: "Account: Settings shows plan, subscription status, and credit usage. Sign-in is by email or Google. If the dashboard shows signed out on one page but signed in on another, hard-refresh and sign in again with the same email used at checkout. Wrong-account purchases: the plan attaches to the checkout email; ask which email paid and which email is signed in.",
    },
    {
        id: "chrome-extension",
        text: "Chrome extension: Kloner has a Chrome extension for capturing a page you are viewing and sending it to Kloner as a draft. Install it, sign in with the same Kloner account, open the page, and start a capture. Scans from the extension use the same scan credits and plan limits as dashboard scans.",
    },
    {
        id: "common-errors",
        text: "Common errors: scan failed or site blocked our scanner: some sites block tools like ours; try the exact page URL, a public page, or another page of the site; a failed free scan is not used up. Preview blank or error banner: press Refresh in the banner once; if it persists, share the draft name and exact wording. Credits exhausted: top up or upgrade; see credits doc. Payment declined: try another card or approve bank verification. Always ask for exact error wording and what they clicked.",
    },
    {
        id: "human-escalation-policy",
        text: "Human support hours are Monday to Friday, 9 AM to 5 PM CST. Human escalation is the last resort and only happens during those hours. Answer every app question from these docs first, including pricing, refunds terms, cancellation, and credits. During support hours, escalate only when: the user explicitly asks for a human, the issue is account-specific (a specific charge, dispute, or account state the helper cannot see), or the helper has already failed to answer twice. When escalating during support hours, state the hours, say plainly the message is saved here and marked for a human to read, and that support@kloner.app also works. Outside support hours, never escalate or claim the chat is marked for a human: state the hours plainly, say it is currently outside those hours, offer support@kloner.app, and still answer the question yourself if you can.",
    },
];

const EXPLICIT_HUMAN_HINTS = [
    /\b(human|real person|live agent|support agent|representative|someone real)\b/i,
    /\b(talk|speak|chat) (to|with) (a |an |someone|support|staff|you guys)/i,
    /\bescalate\b/i,
];

const BILLING_DISPUTE_HINTS = [
    /\b(chargeback|dispute(d)? (the |this |my )?charge|fraud(ulent)? charge|unauthorized charge|stolen card)\b/i,
    /\bcharged (me )?(twice|double|again after cancel)/i,
    /\brefund (me|my|now|immediately)\b/i,
];

const HELPER_FAILURE_HINTS = [
    /i (cannot|can.t|do not|don.t) (answer|help|know)/i,
    /i could not reach the ai helper/i,
    /no help article/i,
];

export const SUPPORT_HOURS_TEXT = "Monday to Friday, 9 AM to 5 PM CST";

// Human support hours gate (don, Dec 20 2026): Mon-Fri 09:00-17:00 CST.
// CST here is America/Regina, fixed UTC-6 year round, no daylight saving,
// so a fixed offset conversion is exact. Server time in, CST wall clock out.
export function isHumanSupportOpen(now: Date = new Date()): boolean {
    const cst = new Date(now.getTime() - 6 * 60 * 60 * 1000);
    const day = cst.getUTCDay(); // 0 Sun .. 6 Sat, in CST wall clock
    if (day === 0 || day === 6) return false;
    const minutes = cst.getUTCHours() * 60 + cst.getUTCMinutes();
    return minutes >= 9 * 60 && minutes < 17 * 60;
}

export type SupportEscalation = { escalate: boolean; reason: "explicit_human" | "billing_dispute" | "repeated_failure" | null };

// Deterministic last-resort escalation. A plain refund or pricing question
// is answerable from the docs and never escalates on its own.
export function detectSupportEscalation(question: string, priorAiTexts: string[] = []): SupportEscalation {
    const q = String(question || "");
    if (EXPLICIT_HUMAN_HINTS.some((p) => p.test(q))) return { escalate: true, reason: "explicit_human" };
    if (BILLING_DISPUTE_HINTS.some((p) => p.test(q))) return { escalate: true, reason: "billing_dispute" };
    const failures = priorAiTexts.filter((t) => HELPER_FAILURE_HINTS.some((p) => p.test(String(t || "")))).length;
    if (failures >= 2) return { escalate: true, reason: "repeated_failure" };
    return { escalate: false, reason: null };
}

function tokenize(text: string): string[] {
    return String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((token) => token.length >= 3);
}

function keywordScore(query: string, body: string): number {
    const queryTokens = tokenize(query);
    const bodyTokens = tokenize(body);
    if (!queryTokens.length || !bodyTokens.length) return 0;
    const bodySet = new Set(bodyTokens);
    let matches = 0;
    for (const token of queryTokens) {
        if (bodySet.has(token)) matches += 1;
    }
    return matches / queryTokens.length;
}

function cosineSim(a: number[], b: number[]): number {
    let dot = 0;
    let na = 0;
    let nb = 0;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const av = a[i];
        const bv = b[i];
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function rankSupportDocs(question: string, docs: SupportDoc[], queryEmbedding?: number[] | null): RankedSupportDoc[] {
    const normalizedQuestion = String(question || "").trim().toLowerCase();
    const embeddedDocs = Array.isArray(queryEmbedding) && queryEmbedding.length > 0
        ? docs.filter((doc) => Array.isArray(doc.embedding) && doc.embedding.length > 0)
        : [];

    const ranked = (embeddedDocs.length > 0 && Array.isArray(queryEmbedding) && queryEmbedding.length > 0)
        ? embeddedDocs
            .map((doc) => ({ ...doc, score: cosineSim(queryEmbedding, doc.embedding as number[]) }))
            .sort((a, b) => b.score - a.score)
        : docs
            .map((doc) => ({ ...doc, score: keywordScore(normalizedQuestion, doc.text) }))
            .sort((a, b) => b.score - a.score);

    return ranked;
}

export function buildSupportDocsContext(question: string, docs: SupportDoc[], queryEmbedding?: number[] | null, maxDocs = 3): string | null {
    const top = rankSupportDocs(question, docs, queryEmbedding).filter((doc) => doc.score > 0).slice(0, maxDocs);
    const query = String(question || "").trim();
    const shouldAddCodeExportPolicy = CODE_EXPORT_HINTS.some((pattern) => pattern.test(query));
    const contextDocs = shouldAddCodeExportPolicy
        ? [CODE_EXPORT_POLICY_DOC, ...top]
        : top;
    if (!contextDocs.length) return null;

    return contextDocs
        .map((doc) => `### ${doc.id}\n${doc.text.trim().slice(0, 3000)}`)
        .join("\n\n---\n\n");
}

export function buildSupportPolicyContext(question: string): string | null {
    const query = String(question || "").trim();
    if (!query) return null;
    // Always include the full core knowledge base. It is small, and a
    // retrieval miss on an app question must never dead-end the helper.
    return SUPPORT_KNOWLEDGE_DOCS
        .map((doc) => `### ${doc.id}\n${doc.text.trim()}`)
        .join("\n\n---\n\n");
}

export async function loadSupportDocs(db: FirebaseFirestore.Firestore, collectionName = "support_doc"): Promise<SupportDoc[]> {
    const snap = await db.collection(collectionName).get();
    return snap.docs
        .map((d) => {
            const data = d.data() as any;
            const text = (data.text as string) || "";
            const embedding = Array.isArray(data.embedding) ? (data.embedding as number[]) : undefined;
            return { id: d.id, text, embedding };
        })
        .filter((d) => d.text);
}

// Deterministic canned answers (don, Dec 20 2026): the model paraphrased
// the refund terms even when told to quote verbatim, inventing "all sales
// are final" wording that is not in the terms. Clear refund-policy and
// cancel-timing questions bypass the model entirely. Account-specific
// charge disputes return null here so escalation detection still handles
// them; a plain policy question never escalates.
export const REFUND_TERMS_QUOTE =
    "Unless applicable law requires otherwise or the checkout terms say otherwise, fees are non-refundable.";

export const CANNED_REFUND_ANSWER =
    `Our refund policy is in the Terms of Service at kloner.app/terms, which state: "${REFUND_TERMS_QUOTE}" ` +
    "That is the full policy as written in the terms.";

export const CANNED_CANCEL_ANSWER =
    "You can cancel anytime from Settings, Billing & subscription. " +
    "Cancelling revokes paid access immediately and your account reverts to the free plan right away, " +
    "so paid features stop at cancellation. Cancelling during the 7-day trial avoids the first charge.";

const REFUND_POLICY_HINTS = [
    /\brefund (policy|terms|rules)\b/i,
    /\b(what|how) (is|are) (your |the )?refund/i,
    /\b(do|does) (you|kloner) (offer|give|do|allow) refunds?\b/i,
    /\b(can|could) i (get|have|request) a refund\b/i,
    /\b(am i|is it) (eligible|possible).{0,30}refund/i,
    /\brefunds?\b.{0,40}\b(policy|terms|allowed|possible|available)\b/i,
];

const CANCEL_TIMING_HINTS = [
    /\bhow do i cancel\b/i,
    /\bcancel(l)?(ing|ation)?\b.{0,60}\b(when|what happens|take effect|effective|access|immediately|right away|end of)\b/i,
    /\b(when|what happens).{0,60}\bcancel/i,
    /\bif i cancel\b/i,
];

export type CannedSupportAnswer = { kind: "refund" | "cancel" | "refund_and_cancel"; text: string };

export function getDeterministicSupportAnswer(question: string): CannedSupportAnswer | null {
    const q = String(question || "");
    if (!q.trim()) return null;
    // A specific charge dispute is account-specific, not a policy
    // question: let escalation detection handle it, never canned.
    if (BILLING_DISPUTE_HINTS.some((p) => p.test(q))) return null;
    const wantsRefund = REFUND_POLICY_HINTS.some((p) => p.test(q));
    const wantsCancel = CANCEL_TIMING_HINTS.some((p) => p.test(q));
    if (wantsRefund && wantsCancel) {
        return { kind: "refund_and_cancel", text: `${CANNED_CANCEL_ANSWER}\n\n${CANNED_REFUND_ANSWER}` };
    }
    if (wantsRefund) return { kind: "refund", text: CANNED_REFUND_ANSWER };
    if (wantsCancel) return { kind: "cancel", text: CANNED_CANCEL_ANSWER };
    return null;
}
