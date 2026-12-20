import { buildSupportDocsContext, buildSupportPolicyContext, rankSupportDocs } from "./supportRag";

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
