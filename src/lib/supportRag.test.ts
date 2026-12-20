import { buildSupportDocsContext, buildSupportPolicyContext, getDeterministicSupportAnswer, isHumanSupportOpen, rankSupportDocs } from "./supportRag";

describe("supportRag", () => {
    const docs = [
        { id: "download", text: "Download the project from the Download code button in the editor toolbar.", embedding: [1, 0, 0] },
        { id: "images", text: "Images can be uploaded from the custom tab.", embedding: [0, 1, 0] },
        { id: "billing", text: "Escalations are managed by the internal support team.", embedding: [0, 0, 1] },
    ];

    it("ranks the most relevant docs for a question", () => {
        const ranked = rankSupportDocs("how do i upload images", docs);
        expect(ranked[0]?.id).toBe("images");
        expect(ranked[1]?.id).toBeDefined();
    });

    it("builds a context blob from the top matching docs", () => {
        const context = buildSupportDocsContext("how do i download the app", docs, undefined, 2);
        expect(context).toContain("### download");
        expect(context).toContain("Download code button");
        expect(context).not.toContain("### billing");
    });

    it("adds the export-code policy snippet for export questions", () => {
        const context = buildSupportPolicyContext("can I export the code from Kloner?");
        expect(context).toContain("code-export-policy");
        expect(context).toContain("button labeled Download code");
    });
});

import { detectSupportEscalation } from "./supportRag";

describe("support knowledge + escalation", () => {
    it("always includes free scan, pricing, and refunds knowledge", () => {
        const ctx = buildSupportPolicyContext("How does the free scan work?") || "";
        expect(ctx).toContain("free-scan-and-preview");
        expect(ctx).toContain("exactly one free preview scan");
        expect(ctx).toContain("Pro $29.00/month");
        expect(ctx).toContain("fees are non-refundable");
        expect(ctx).toContain("kloner.app/terms");
    });

    it("does not escalate answerable app questions", () => {
        expect(detectSupportEscalation("How does the free scan work?").escalate).toBe(false);
        expect(detectSupportEscalation("What is your refund policy?").escalate).toBe(false);
        expect(detectSupportEscalation("How do I cancel?").escalate).toBe(false);
        expect(detectSupportEscalation("How much is Pro?").escalate).toBe(false);
    });

    it("escalates explicit human requests and billing disputes", () => {
        expect(detectSupportEscalation("I want to talk to a human").reason).toBe("explicit_human");
        expect(detectSupportEscalation("This is a fraudulent charge, chargeback").reason).toBe("billing_dispute");
        expect(detectSupportEscalation("refund me now").reason).toBe("billing_dispute");
    });

    it("escalates after two helper failures", () => {
        const prior = ["I cannot answer that.", "I don't know."];
        expect(detectSupportEscalation("still broken", prior).reason).toBe("repeated_failure");
        expect(detectSupportEscalation("still broken", ["I cannot answer that."]).escalate).toBe(false);
    });
});

describe("cancellation and refund wording (Dec 20 live-test correction)", () => {
    const ctx = buildSupportPolicyContext("What happens when I cancel, and can I get a refund?") || "";

    it("states cancellation revokes paid access immediately and reverts to free", () => {
        expect(ctx).toContain("revokes paid access immediately");
        expect(ctx).toContain("reverts to the free plan right away");
    });

    it("never carries end-of-billing-period access wording", () => {
        expect(ctx.toLowerCase()).not.toContain("end of the billing period");
        expect(ctx.toLowerCase()).not.toContain("until the period ends");
        expect(ctx.toLowerCase()).not.toContain("access lasts until");
    });

    it("quotes the terms refund sentence verbatim with no case-by-case promise", () => {
        expect(ctx).toContain(
            "Unless applicable law requires otherwise or the checkout terms say otherwise, fees are non-refundable."
        );
        expect(ctx).toContain("never say refunds are considered case by case");
    });
});

describe("isHumanSupportOpen (Mon-Fri 9-5 CST, UTC-6 fixed)", () => {
    // 2026-12-21 is a Monday. CST = UTC-6.
    it("closed at 08:59 CST, open at 09:00 CST", () => {
        expect(isHumanSupportOpen(new Date("2026-12-21T14:59:00Z"))).toBe(false);
        expect(isHumanSupportOpen(new Date("2026-12-21T15:00:00Z"))).toBe(true);
    });
    it("open at 16:59 CST, closed at 17:00 CST", () => {
        expect(isHumanSupportOpen(new Date("2026-12-21T22:59:00Z"))).toBe(true);
        expect(isHumanSupportOpen(new Date("2026-12-21T23:00:00Z"))).toBe(false);
    });
    it("closed weekends even midday CST", () => {
        expect(isHumanSupportOpen(new Date("2026-12-26T18:00:00Z"))).toBe(false); // Sat 12:00 CST
        expect(isHumanSupportOpen(new Date("2026-12-27T18:00:00Z"))).toBe(false); // Sun 12:00 CST
    });
    it("open Friday, closed Friday evening", () => {
        expect(isHumanSupportOpen(new Date("2026-12-25T16:00:00Z"))).toBe(true); // Fri 10:00 CST
        expect(isHumanSupportOpen(new Date("2026-12-26T00:00:00Z"))).toBe(false); // Fri 18:00 CST
    });
});

describe("deterministic canned refund/cancel answers", () => {
    it("refund policy quotes terms verbatim, cites terms, no invented wording", () => {
        const a = getDeterministicSupportAnswer("What is your refund policy?");
        expect(a?.kind).toBe("refund");
        expect(a?.text).toContain(
            '"Unless applicable law requires otherwise or the checkout terms say otherwise, fees are non-refundable."'
        );
        expect(a?.text).toContain("kloner.app/terms");
        expect(a?.text.toLowerCase()).not.toContain("all sales are final");
        expect(a?.text.toLowerCase()).not.toContain("case-by-case");
        expect(a?.text.toLowerCase()).not.toContain("case by case");
    });

    it("cancel timing states immediate revoke", () => {
        const a = getDeterministicSupportAnswer("How do I cancel and when does it take effect?");
        expect(a?.kind).toBe("cancel");
        expect(a?.text).toContain("revokes paid access immediately");
        expect(a?.text).toContain("reverts to the free plan right away");
        expect(a?.text.toLowerCase()).not.toContain("end of your current billing period");
    });

    it("combined question gets both answers", () => {
        const a = getDeterministicSupportAnswer("If I cancel, can I get a refund?");
        expect(a?.kind).toBe("refund_and_cancel");
        expect(a?.text).toContain("fees are non-refundable");
        expect(a?.text).toContain("revokes paid access immediately");
    });

    it("charge disputes are never canned, escalation still owns them", () => {
        expect(getDeterministicSupportAnswer("Refund me now, this charge was fraudulent")).toBeNull();
        expect(getDeterministicSupportAnswer("I was charged twice, what is your refund policy?")).toBeNull();
        expect(detectSupportEscalation("Refund me now").reason).toBe("billing_dispute");
    });

    it("plain policy questions never escalate", () => {
        expect(detectSupportEscalation("What is your refund policy?").escalate).toBe(false);
        expect(detectSupportEscalation("How do I cancel and when does it take effect?").escalate).toBe(false);
    });

    it("unrelated questions fall through to the model", () => {
        expect(getDeterministicSupportAnswer("How does the free scan work?")).toBeNull();
        expect(getDeterministicSupportAnswer("How much is Pro?")).toBeNull();
        expect(getDeterministicSupportAnswer("")).toBeNull();
    });
});
