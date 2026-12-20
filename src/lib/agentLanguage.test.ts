import { AGENT_LANGUAGES, AGENT_LANGUAGE_NATIVE_LABELS, detectAgentLanguage, detectAgentLanguageFromLocale, detectBrowserAgentLanguage, languagePreferenceAnswer, languagePreferenceConfirmation, normalizeAgentLanguage } from "./agentLanguage";

describe("agent language preference", () => {
    it("detects Korean messages including a URL with Korean text", () => {
        expect(detectAgentLanguage("여기처럼 만들어 주세요")).toBe("ko");
        expect(detectAgentLanguage("https://oakville.kr 여기처럼 만들어 주세요")).toBe("ko");
        expect(detectAgentLanguage("Make this green")).toBeNull();
    });

    it("does not flip an English message to Chinese over a quoted site name", () => {
        // Card 134: one stray CJK character used to make the reply, the
        // picker, and the save-preference prompt Chinese for a US user.
        expect(detectAgentLanguage("Clone this site and keep the 中文 heading as is please")).toBeNull();
        expect(detectAgentLanguage("Change the title to 欢迎来到我们的网站")).toBe("zh");
        expect(detectAgentLanguage("请把标题改成蓝色，谢谢")).toBe("zh");
    });

    it("detects French without accents, including the Dec 5 pmdapp.fr request", () => {
        expect(detectAgentLanguage("Clone tout le site entier stp")).toBe("fr");
        expect(detectAgentLanguage("Bonjour, changez le titre en Hello")).toBe("fr");
        expect(detectAgentLanguage("Merci beaucoup, c'est parfait")).toBe("fr");
        expect(detectAgentLanguage("Make this green")).toBeNull();
        expect(detectAgentLanguage("Change the heading to Hello")).toBeNull();
        expect(detectAgentLanguage("Clone the whole site please")).toBeNull();
    });

    it("accepts localized yes/no and validates stored preference", () => {
        expect(languagePreferenceAnswer("네")).toBe("yes");
        expect(languagePreferenceAnswer("네, 한국어로 해주세요")).toBe("yes");
        expect(languagePreferenceAnswer("아니요")).toBe("no");
        expect(normalizeAgentLanguage("ko")).toBe("ko");
        expect(normalizeAgentLanguage("korean")).toBeNull();
    });

    it("maps browser locale tags to agent languages by primary subtag", () => {
        expect(detectAgentLanguageFromLocale("fr-FR")).toBe("fr");
        expect(detectAgentLanguageFromLocale("pt-BR")).toBe("pt");
        expect(detectAgentLanguageFromLocale("zh-Hant-TW")).toBe("zh");
        expect(detectAgentLanguageFromLocale("en-US")).toBe("en");
        expect(detectAgentLanguageFromLocale("es_MX")).toBe("es");
        expect(detectAgentLanguageFromLocale("xx")).toBeNull();
        expect(detectAgentLanguageFromLocale("")).toBeNull();
        expect(detectAgentLanguageFromLocale(null)).toBeNull();
    });

    it("reads the browser language and covers every language in the picker", () => {
        const originalNavigator = (globalThis as { navigator?: unknown }).navigator;
        (globalThis as { navigator?: unknown }).navigator = { languages: ["fr-FR", "en-US"], language: "fr-FR" };
        try {
            expect(detectBrowserAgentLanguage()).toBe("fr");
        } finally {
            if (originalNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
            else (globalThis as { navigator?: unknown }).navigator = originalNavigator;
        }
        // A secondary zh-CN must not beat the primary language: scanning
        // the list used to land US users in a Chinese editor.
        (globalThis as { navigator?: unknown }).navigator = { languages: ["en-US", "zh-CN"], language: "en-US" };
        try {
            expect(detectBrowserAgentLanguage()).toBe("en");
        } finally {
            if (originalNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
            else (globalThis as { navigator?: unknown }).navigator = originalNavigator;
        }
        (globalThis as { navigator?: unknown }).navigator = { languages: ["tl-PH", "zh-CN", "en-US"], language: "tl-PH" };
        try {
            expect(detectBrowserAgentLanguage()).toBeNull();
        } finally {
            if (originalNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
            else (globalThis as { navigator?: unknown }).navigator = originalNavigator;
        }
        (globalThis as { navigator?: unknown }).navigator = { languages: ["xx-YY"], language: "xx-YY" };
        try {
            expect(detectBrowserAgentLanguage()).toBeNull();
        } finally {
            if (originalNavigator === undefined) delete (globalThis as { navigator?: unknown }).navigator;
            else (globalThis as { navigator?: unknown }).navigator = originalNavigator;
        }
        for (const code of Object.keys(AGENT_LANGUAGES)) {
            expect(AGENT_LANGUAGE_NATIVE_LABELS[code as keyof typeof AGENT_LANGUAGES]).toBeTruthy();
            expect(languagePreferenceConfirmation(code as keyof typeof AGENT_LANGUAGES)).toBeTruthy();
        }
        expect(languagePreferenceConfirmation("fr")).toContain("français");
        expect(languagePreferenceConfirmation("en")).toContain("preferred language");
    });
});
