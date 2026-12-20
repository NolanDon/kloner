export const AGENT_LANGUAGES = {
    en: "English",
    ko: "Korean",
    ja: "Japanese",
    zh: "Chinese",
    es: "Spanish",
    fr: "French",
    de: "German",
    pt: "Portuguese",
    ru: "Russian",
    ar: "Arabic",
    hi: "Hindi",
} as const;

export type AgentLanguage = keyof typeof AGENT_LANGUAGES;

export function normalizeAgentLanguage(value: unknown): AgentLanguage | null {
    return typeof value === "string" && Object.hasOwn(AGENT_LANGUAGES, value)
        ? value as AgentLanguage
        : null;
}

export function detectAgentLanguage(text: string): AgentLanguage | null {
    const value = String(text || "");
    // A script only counts when it is a real share of the message, not a
    // stray quoted character: an English request that mentions a Chinese
    // site name (or pastes one line of the cloned page) used to flip the
    // whole reply, the picker, and the save-preference prompt to Chinese
    // for a US user. Require at least 2 script characters and at least a
    // quarter of all letters in the message.
    const letterCount = (value.match(/\p{L}/gu) || []).length;
    const scriptShare = (pattern: RegExp): boolean => {
        const count = (value.match(pattern) || []).length;
        return count >= 2 && letterCount > 0 && count / letterCount >= 0.25;
    };
    if (scriptShare(/[\uAC00-\uD7AF]/gu)) return "ko";
    if (scriptShare(/[\u3040-\u30FF]/gu)) return "ja";
    if (scriptShare(/[\u4E00-\u9FFF]/gu)) return "zh";
    if (scriptShare(/[\u0400-\u04FF]/gu)) return "ru";
    if (scriptShare(/[\u0600-\u06FF]/gu)) return "ar";
    if (scriptShare(/[\u0900-\u097F]/gu)) return "hi";
    if (/[ãõç]/iu.test(value)) return "pt";
    if (/[¿¡ñ]/iu.test(value)) return "es";
    if (/[àâæçéèêëîïôœùûüÿ]/iu.test(value)) return "fr";
    if (/[äöüß]/iu.test(value)) return "de";
    // French without accents: "Clone tout le site entier stp" carries no
    // diacritic, so the accent check above misses it entirely. Dec 5 2026
    // a trial user asked in French and was answered in English. Distinctive
    // French words and phrases catch it; a false
    // positive is recoverable because the editor asks the user to confirm
    // the language before saving the preference.
    if (/\b(?:bonjour|bonsoir|merci|stp|svp|s'il te pla[iî]t|s'il vous pla[iî]t|tout le|toute la|tous les|toutes les|entier|enti[eè]re|je veux|je voudrais|tu peux|vous pouvez|modifie|ajoute|ajouter|supprime|supprimer|le site|du site|d'accueil)\b/iu.test(value)) return "fr";
    return null;
}

export function languagePreferencePrompt(language: AgentLanguage): string {
    const prompts: Record<AgentLanguage, string> = {
        en: "Would you like me to keep replying in English? Reply yes or no.",
        ko: "앞으로 한국어로 답변드릴까요? 예 또는 아니요로 알려 주세요.",
        ja: "今後は日本語で返信しましょうか？「はい」または「いいえ」とお答えください。",
        zh: "之后希望我用中文回复吗？请回答“是”或“否”。",
        es: "¿Prefieres que te responda en español? Responde sí o no.",
        fr: "Préférez-vous que je réponde en français ? Répondez oui ou non.",
        de: "Soll ich künftig auf Deutsch antworten? Antworte mit Ja oder Nein.",
        pt: "Você prefere que eu responda em português? Responda sim ou não.",
        ru: "Хотите, чтобы я отвечал по-русски? Ответьте да или нет.",
        ar: "هل تفضل أن أجيبك باللغة العربية؟ أجب بنعم أو لا.",
        hi: "क्या आप चाहते हैं कि मैं आगे हिंदी में जवाब दूँ? हाँ या नहीं में बताइए।",
    };
    return prompts[language];
}

export function languagePreferenceAnswer(text: string): "yes" | "no" | null {
    const value = String(text || "").trim().toLocaleLowerCase();
    if (/^(yes|yeah|yep|sure|please|네|예|응|좋아요|はい|ええ|是的?|好的|sí|si|oui|ja|sim|да|نعم|हाँ|हां)(?:[\s,，.!。！]|$)/iu.test(value)) return "yes";
    if (/^(no|nope|nah|아니요|아니오|아니|いいえ|不是|不|否|no gracias|non|nein|não|нет|لا|नहीं)(?:[\s,，.!。！]|$)/iu.test(value)) return "no";
    return null;
}

// Native names for the editor language picker, so a user picks their own
// language by reading it in that language.
export const AGENT_LANGUAGE_NATIVE_LABELS: Record<AgentLanguage, string> = {
    en: "English",
    ko: "한국어",
    ja: "日本語",
    zh: "中文",
    es: "Español",
    fr: "Français",
    de: "Deutsch",
    pt: "Português",
    ru: "Русский",
    ar: "العربية",
    hi: "हिन्दी",
};

// Map a BCP 47 tag such as "fr-FR" or "pt-BR" to one of the agent
// languages, using only the primary subtag. Returns null for anything we
// do not support, so the caller falls back to English.
export function detectAgentLanguageFromLocale(value: unknown): AgentLanguage | null {
    if (typeof value !== "string") return null;
    const primary = value.trim().split(/[-_]/)[0]?.toLocaleLowerCase();
    return normalizeAgentLanguage(primary);
}

// The browser's own language, when it is one of the agent languages.
// Server-side there is no navigator, so this returns null there.
export function detectBrowserAgentLanguage(): AgentLanguage | null {
    if (typeof navigator === "undefined") return null;
    // Only the browser's primary language counts. Scanning the whole
    // list for the first supported tag promoted a secondary language
    // (for example zh-CN listed after an unsupported primary, or after
    // en-US in a profile that syncs extra languages) into the reply
    // language, the picker value, and the save-preference prompt, so a
    // US user could land in a Chinese editor they never asked for. An
    // unsupported primary falls back to English, and the picker is
    // right there for anyone who wants another language.
    const languages = Array.isArray(navigator.languages) ? navigator.languages : [];
    return detectAgentLanguageFromLocale(languages[0] ?? navigator.language);
}

// Confirmation shown when the user picks a language in the editor, in the
// language they just picked.
export function languagePreferenceConfirmation(language: AgentLanguage): string {
    const confirmations: Partial<Record<AgentLanguage, string>> = {
        ko: "좋아요. 앞으로 한국어로 답변할게요.",
        ja: "わかりました。今後は日本語で返信します。",
        zh: "好的，之后我会用中文回复。",
        es: "De acuerdo. A partir de ahora responderé en español.",
        fr: "D’accord. Je vous répondrai désormais en français.",
        de: "Alles klar. Ich antworte künftig auf Deutsch.",
        pt: "Combinado. Vou responder em português daqui em diante.",
        ru: "Хорошо, теперь я буду отвечать по-русски.",
        ar: "حسنًا، سأجيبك بالعربية من الآن فصاعدًا.",
        hi: "ठीक है, अब मैं हिंदी में जवाब दूँगा।",
    };
    return confirmations[language] || "Got it. I’ll reply in your preferred language from now on.";
}
