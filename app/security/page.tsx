// app/security/page.tsx
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import Footer from "@/components/Footer";

export const metadata: Metadata = {
    title: "Security and Data Protection | Kloner",
    description:
        "How Kloner handles the pages you clone and the data in your account: what it copies, how it is stored, how long it is kept, and how to request deletion.",
    alternates: { canonical: "https://kloner.app/security" },
    openGraph: {
        title: "Security and Data Protection | Kloner",
        description:
            "How Kloner handles the pages you clone and the data in your account: what it copies, how it is stored, how long it is kept, and how to request deletion.",
        url: "https://kloner.app/security",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        images: ["/images/opengraph.jpg"],
        title: "Security and Data Protection | Kloner",
        description:
            "How Kloner handles the pages you clone and the data in your account: what it copies, how it is stored, how long it is kept, and how to request deletion.",
    },
};

export default function SecurityPage(): JSX.Element {
    const jsonLd = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "WebPage",
                "@id": "https://kloner.app/security#webpage",
                url: "https://kloner.app/security",
                name: "Security and Data Protection",
                description:
                    "How Kloner handles the pages you clone and the data in your account.",
                about: { "@id": "https://kloner.app/#organization" },
            },
            {
                "@type": "Organization",
                "@id": "https://kloner.app/#organization",
                name: "Kloner",
                url: "https://kloner.app/",
            },
        ],
    };

    return (
        <main className="min-h-screen bg-neutral-50 text-neutral-900">
            <NavBar />
            <div className="pt-28 pb-20 px-4">
                <section className="mx-auto max-w-6xl">
                    <header className="mb-10 max-w-3xl">
                        <div className="inline-flex items-center gap-2 rounded-full bg-accent text-neutral-50 px-3 py-1 text-[11px] mb-4">
                            <span>Kloner · Security</span>
                        </div>

                        <div className="rounded-3xl border border-neutral-200 bg-gradient-to-br from-white via-neutral-50 to-neutral-100 px-6 py-7 shadow-sm sm:px-8 sm:py-9">
                            <h1 className="text-3xl sm:text-4xl tracking-tight text-neutral-900">
                                Security and data protection
                            </h1>
                            <p className="mt-4 text-sm leading-relaxed text-neutral-700">
                                Cloning raises fair questions: what gets copied, where it is
                                stored, and how it is deleted. This page answers them in plain
                                terms. The full legal detail is in the{" "}
                                <a href="/privacy" className="font-medium underline underline-offset-4">
                                    privacy policy
                                </a>{" "}
                                and{" "}
                                <a href="/terms" className="font-medium underline underline-offset-4">
                                    terms
                                </a>
                                .
                            </p>
                        </div>
                    </header>

                    <div className="space-y-6">
                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                What Kloner copies
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                When you paste a URL, Kloner&apos;s backend fetches and renders the
                                pages at that site and builds an editable project from the public
                                content: page text, markup, assets, and screenshots. It does not
                                ask you for passwords or access to someone else&apos;s account.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Clone only websites and content you own or have permission to
                                reuse. You are responsible for how the cloned content is used.
                            </p>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                How your data is handled
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Your project content may include submitted URLs, captured page
                                content and screenshots, prompts, generated code, edits, files,
                                and deployment settings. Kloner uses this content to provide the
                                features you request, maintain the service, protect it against
                                abuse, and provide support. Access may be available to authorized
                                personnel when needed for support, security, or service operation.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                If a scan passes policy checks, the resulting archive and project
                                assets may be stored in Firebase and Google Cloud storage for your
                                account. If policy checks block a scan, Kloner stops processing
                                and does not upload the site archive or assets to project storage;
                                temporary scan files are removed during cleanup.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Payments are processed by Stripe.
                            </p>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Retention and deletion
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Kloner retains account and project data while your account is
                                active and as needed to provide the service. If you close your
                                account or make a verified deletion request, Kloner deletes or
                                de-identifies the information unless it needs to retain it for
                                legal, tax, security, dispute-resolution, or enforcement purposes.
                                Operational logs and backups may remain for a limited period as
                                they rotate through normal retention cycles.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                To request account closure, data deletion, or access to your data,{" "}
                                <a href="/contact" className="font-medium underline underline-offset-4">
                                    contact support
                                </a>
                                . Kloner will verify your identity before completing a request.
                            </p>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Your responsibilities
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                If you use Kloner to create or deploy a website for other people,
                                you decide what personal data that project collects and how it
                                uses it. You are responsible for giving those people any required
                                privacy notices, obtaining any required permissions, and
                                responding to their privacy requests.
                            </p>
                        </section>
                    </div>
                </section>
            </div>
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
            />
            <Footer />
        </main>
    );
}
