// app/compare/page.tsx
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import Footer from "@/components/Footer";

const ACCENT = "#FF8D21";

export const metadata: Metadata = {
    title: "Compare",
    description:
        "Compare cloning vs rebuilding, hosting tradeoffs, and export options with practical guidance to choose the right approach for your project.",
    alternates: { canonical: "https://kloner.app/compare" },
    openGraph: {
        title: "Compare",
        description:
            "Compare cloning vs rebuilding, hosting tradeoffs, and export options with practical guidance to choose the right approach for your project.",
        url: "https://kloner.app/compare",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Compare",
        description:
            "Compare cloning vs rebuilding, hosting tradeoffs, and export options with practical guidance to choose the right approach for your project.",
        images: ["/images/opengraph.jpg"],
    },
};


const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
        {
            "@type": "WebPage",
            "@id": "https://kloner.app/compare",
            url: "https://kloner.app/compare",
            name: "Compare | Kloner",
            description: "Compare cloning vs rebuilding, hosting tradeoffs, and export options with practical guidance to choose the right approach for your project.",
            isPartOf: { "@type": "WebSite", name: "Kloner", url: "https://kloner.app/" },
        },
        {
            "@type": "BreadcrumbList",
            itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: "https://kloner.app/" },
                { "@type": "ListItem", position: 2, name: "Compare", item: "https://kloner.app/compare" },
            ],
        },
    ],
};

export default function ComparePage(): JSX.Element {
    return (
        <main className="min-h-screen bg-neutral-50 text-neutral-900">
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
            <NavBar />
            <div className="pt-28 pb-20 px-4">
                <section className="mx-auto max-w-6xl">
                    <header className="mb-10 max-w-3xl">
                        <div className="inline-flex items-center gap-2 rounded-full bg-accent text-neutral-50 px-3 py-1 text-[11px] mb-4">
                            <span>Kloner · Compare</span>
                        </div>

                        <div className="rounded-3xl border border-neutral-200 bg-gradient-to-br from-white via-neutral-50 to-neutral-100 px-6 py-7 shadow-sm sm:px-8 sm:py-9">
                            <h1 className="text-3xl sm:text-4xl tracking-tight text-neutral-900">
                                Compare Kloner
                            </h1>
                            <p className="mt-4 text-sm leading-relaxed text-neutral-700">
                                High-level comparisons to help you decide whether cloning, a full
                                rebuild, or another hosting stack is right for a given project.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                This page stays non-technical and focuses on tradeoffs, not
                                implementation details. The field section below names the tools
                                UX Pilot lists alongside website cloners, so you can see where
                                Kloner sits in the whole field.
                            </p>
                        </div>
                    </header>

                    <div className="space-y-6">
                        {/* Cloning vs Rebuild */}
                        <section
                            id="cloning-vs-rebuild"
                            className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8"
                        >
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Cloning vs rebuild
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Use Kloner when you want to start from an existing public layout
                                and refine it. Choose a full rebuild when you need a new visual
                                language, complex product flows, or heavy backend logic.
                            </p>
                        </section>

                        {/* Vercel vs Netlify */}
                        <section
                            id="vercel-vs-netlify"
                            className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8"
                        >
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Vercel vs Netlify
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Kloner exports neutral code. You decide where to host it. Both
                                Vercel and Netlify work well for static or hybrid frontends; your
                                choice comes down to pricing, geography, and team preference.
                            </p>
                        </section>

                        {/* Static vs SSR */}
                        <section
                            id="static-vs-ssr"
                            className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8"
                        >
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Static vs SSR
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Static export is usually enough for marketing sites and landing
                                pages. Server rendering makes sense when you need per-request
                                personalization, auth-heavy pages, or dynamic dashboards.
                            </p>
                        </section>

                        {/* Export Options */}
                        <section
                            id="export-options"
                            className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8"
                        >
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">Export options</h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Kloner supports clean export with captured assets. You own the
                                code, are responsible for how it is used, and you control any
                                additional libraries, frameworks, or hosting providers.
                            </p>
                            <a
                                href="/dashboard/docs" rel="nofollow"
                                className="inline-flex mt-4 text-sm font-medium"
                                style={{ color: ACCENT }}
                            >
                                View workflow docs
                            </a>
                        </section>

                        {/* Tools in the field */}
                        <section
                            id="field"
                            className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8"
                        >
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Tools in the field
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                UX Pilot&apos;s website-cloner page names around 20 tools in this
                                space, and the four closest comparisons are in the table for Kloner&apos;s{" "}
                                <a href="/" className="font-medium underline underline-offset-4" style={{ color: ACCENT }}>
                                    website cloner
                                </a>
                                . Most of the field starts from a prompt or a design file. Kloner
                                starts from the live website you want to clone, crawls multiple
                                pages, and gives you editable code you can deploy.
                            </p>
                            <div className="mt-5 flex flex-wrap gap-2">
                                {[
                                    "Anima",
                                    "UX Pilot",
                                    "Alloy",
                                    "Galileo AI",
                                    "Uizard",
                                    "UXPin",
                                    "Magic Patterns",
                                    "Paper Design",
                                    "Google Stitch",
                                    "Pencil.dev",
                                    "Visily",
                                    "Figma Make",
                                    "Claude Design",
                                    "Jitter",
                                    "After Effects",
                                    "Canva AI",
                                    "Relume AI",
                                    "Figr",
                                    "UXMagic",
                                    "MagicPath",
                                    "Motiff",
                                    "Figma",
                                    "Bolt",
                                    "Lovable",
                                ].map((tool) => (
                                    <span
                                        key={tool}
                                        className="rounded-full border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-sm text-neutral-700"
                                    >
                                        {tool}
                                    </span>
                                ))}
                            </div>
                            <p className="mt-5 text-sm leading-relaxed text-neutral-700">
                                Names are listed as the field, not as endorsements. Check each
                                product&apos;s own pages for its current pricing and features
                                before you choose.
                            </p>
                        </section>
                    </div>
                </section>
            </div>
            <Footer />
        </main>
    );
}
