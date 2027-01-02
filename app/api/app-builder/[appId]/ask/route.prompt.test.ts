/**
 * @jest-environment node
 */
jest.mock("../../../_lib/auth", () => ({ getAdminDb: jest.fn() }));
jest.mock("../../../_lib/route-guard", () => ({ requireSessionAndMaybeCsrf: jest.fn() }));
jest.mock("../../../_lib/appBuilderScope", () => ({ assertAppBuilderScope: jest.fn() }));
jest.mock("@/src/lib/supportRag", () => ({
    buildSupportDocsContext: jest.fn(),
    buildSupportPolicyContext: jest.fn(),
    loadSupportDocs: jest.fn(),
}));
jest.mock("@/lib/geminiUsage", () => ({ recordGeminiUsage: jest.fn() }));

import { buildAskPrompt } from "./route";

describe("buildAskPrompt cache-shaped ordering", () => {
    it("keeps a byte-stable static prefix before dynamic context", () => {
        const base = { question: "q1", contextBlob: "docs", recentConversation: "hi", currentFile: "a.tsx", currentFileContent: "code" };
        const a = buildAskPrompt(base);
        const b = buildAskPrompt({ ...base, question: "q2", currentFile: "b.tsx", currentFileContent: "other", recentConversation: "yo" });
        const prefixOf = (prompt: string) => prompt.slice(0, prompt.indexOf("Kloner support docs:"));
        expect(prefixOf(a)).toBe(prefixOf(b));
        expect(a.indexOf("Return plain text only.")).toBeLessThan(a.indexOf("Current file:"));
        expect(a.trimEnd().endsWith("User question: q1")).toBe(true);
    });
});
