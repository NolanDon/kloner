type RecoveryOfferEmailVariant = "checkout" | "winback" | "payment";

type RecoveryOfferEmailArgs = {
    name?: string | null;
    seed?: string;
    linkUrl: string;
    unsubUrl: string;
    variant: RecoveryOfferEmailVariant;
};

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function safeName(name?: string | null): string {
    const first = (name || "").replace(/[\r\n\t]/g, " ").trim().split(/\s+/)[0] || "";
    return /^[\p{L}][\p{L}\p{M}'’-]{0,29}$/u.test(first) ? first : "there";
}

function subjectForVariant(variant: RecoveryOfferEmailVariant, name: string, seed = ""): string {
    // Ready-state subjects, digital only: what is actually ready for every
    // recipient is the saved 40% offer and its checkout link. The trigger
    // does not prove a clone or preview exists, so never claim one does.
    const ready = name === "there" ? "Your 40% off Kloner is ready" : `${name}, your 40% off Kloner is ready`;
    const subjects = variant === "payment"
        ? ["Complete payment to put your Kloner site live", "Your Kloner site is waiting to go live", "Finish payment to publish your Kloner site"]
        : variant === "checkout"
          ? [ready, `Your Kloner checkout is ready when you are`, `Your Kloner discount is waiting`]
          : [ready, `Your Kloner discount is waiting`, `Your first-month discount is ready`];
    const hash = [...seed].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
    return subjects[hash % subjects.length]!;
}

function introForVariant(variant: RecoveryOfferEmailVariant, name: string): string {
    if (variant === "payment") {
        return `Hey ${name}, your Kloner payment did not finish, so your site is not live yet.`;
    }
    if (variant === "winback") {
        return `Hey ${name}, I noticed you signed up but haven’t had much of a chance to dig in yet.`;
    }

    return `Hey ${name}, sorry to pop into your inbox. It looks like your Kloner checkout wasn’t finished.`;
}

function bodyForVariant(variant: RecoveryOfferEmailVariant): string {
    if (variant === "payment") {
        return "Your bank may need verification, or your payment method may need updating. Complete payment securely to unlock deployment and put your site live. You have not been charged for this unfinished payment.";
    }
    if (variant === "winback") {
        return "If you want to come back and give Kloner a proper look, I saved 40% off your first month for you.";
    }

    return "If price was the sticking point, I saved 40% off your first month for you.";
}

export function buildRecoveryOfferEmail(args: RecoveryOfferEmailArgs) {
    const ACCENT = "#FF8D21";
    const ACCENT_DARK = "#D96E11";
    const ACCENT_SOFT = "#FFF4EA";
    const TEXT = "#111827";
    const MUTED = "#6b7280";

    const name = safeName(args.name);
    const subject = subjectForVariant(args.variant, name, args.seed);
    const intro = introForVariant(args.variant, name);
    const body = bodyForVariant(args.variant);

    const html = `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${TEXT};">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
        <tr>
            <td align="center" style="padding:40px 16px;">
                <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:560px;border:1px solid #fde4d2;border-radius:20px;overflow:hidden;">
                    <tr>
                        <td style="padding:16px 24px;background:linear-gradient(135deg, ${ACCENT} 0%, ${ACCENT_DARK} 100%);color:#ffffff;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;">
                            Kloner
                        </td>
                    </tr>
                    <tr>
                        <td style="padding:24px 24px 28px 24px;background:#ffffff;font-size:15px;line-height:1.7;">
                            <p style="margin:0 0 16px 0;color:${TEXT};">${escapeHtml(intro)}</p>
                            <p style="margin:0 0 16px 0;color:${TEXT};">${body}</p>
                            <p style="margin:0 0 16px 0;">If something got stuck, just reply. I’m happy to help you figure it out.</p>
                            <p style="margin:0 0 24px 0;">
                                <a href="${escapeHtml(args.linkUrl)}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:${ACCENT};color:#ffffff;text-decoration:none;font-weight:700;box-shadow:0 10px 24px rgba(255,141,33,0.22);">${args.variant === "payment" ? "Complete payment and go live" : "Claim 40% off"}</a>
                            </p>
                            <p style="margin:0 0 16px 0;padding:12px 14px;border-radius:14px;background:${ACCENT_SOFT};border:1px solid #f9d2b4;color:${TEXT};font-size:13px;">
                                No pressure if now isn’t the right time. <a href="${escapeHtml(args.unsubUrl)}" style="color:${ACCENT_DARK};text-decoration:underline;font-weight:600;">Unsubscribe from these emails</a>.
                            </p>
                            <p style="margin:0 0 4px 0;color:${MUTED};font-size:13px;">— Nolan</p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>`;

    const text = `${intro}\n\n${body}\n\nIf something got stuck, just reply. I’m happy to help you figure it out.\n\n${args.variant === "payment" ? "Complete payment and go live" : "Claim 40% off"}:\n${args.linkUrl}\n\nNo pressure if now isn’t the right time. Unsubscribe from these emails:\n${args.unsubUrl}\n\n— Nolan`;

    return { subject, html, text };
}
