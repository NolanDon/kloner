import { buildRecoveryOfferEmail } from "./recoveryOfferEmail";

const base = { linkUrl: "https://kloner.app/checkout?a=1&b=2", unsubUrl: "https://kloner.app/unsubscribe", variant: "checkout" as const };

test("personalizes subjects with a real first name and assigns a stable variant", () => {
    const first = buildRecoveryOfferEmail({ ...base, name: "Dana Example", seed: "user-123" });
    expect(first).toEqual(buildRecoveryOfferEmail({ ...base, name: "Dana Example", seed: "user-123" }));
    expect(buildRecoveryOfferEmail({ ...base, name: "Dana Example" }).subject).toBe("Dana, your 40% off Kloner is ready");
    expect(first.text).toContain("just reply");
    expect(first.text).not.toMatch(/card was declined|payment failed/i);
});

test("untrusted names cannot inject headers or email HTML", () => {
    const email = buildRecoveryOfferEmail({ ...base, name: '<img src=x onerror=alert(1)>\r\nBcc: other@example.com' });
    expect(email.subject).toBe("Your 40% off Kloner is ready");
    expect(email.html).not.toContain("<img");
    expect(email.html).toContain("a=1&amp;b=2");
    expect(buildRecoveryOfferEmail({ ...base, name: "O'Neil" }).html).toContain("O&#39;Neil");
});

test("supports international names without inventing a name from an email address", () => {
    expect(buildRecoveryOfferEmail({ ...base, name: "Émilie Dupont" }).subject).toContain("Émilie");
    expect(buildRecoveryOfferEmail({ ...base, name: "random123@example.com" }).subject).toBe("Your 40% off Kloner is ready");
});

test("subjects use a truthful digital ready state, never shipping or an unproven clone", () => {
    for (const variant of ["checkout", "winback"] as const) {
        for (let i = 0; i < 30; i++) {
            const { subject } = buildRecoveryOfferEmail({ ...base, variant, name: "Dana", seed: `seed-${i}` });
            expect(subject).toMatch(/ready|waiting/i);
            expect(subject).not.toMatch(/ship|order|clone is ready|preview/i);
        }
    }
});

test("payment variant prompts bank verification/payment completion to go live without discount claim", () => {
    const email = buildRecoveryOfferEmail({ ...base, variant: "payment", name: "Dana", seed: "payment-user" });
    expect(email.subject).toMatch(/payment|live/i);
    expect(email.text).toContain("bank may need verification");
    expect(email.text).toContain("put your site live");
    expect(email.text).toContain("Complete payment and go live");
    expect(email.text).not.toContain("40% off");
});
