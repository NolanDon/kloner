// src/app/community-builds/page.tsx
import type { Metadata } from "next";
import CommunityBuildsClient from "./CommunityBuildsClient";
import NavBar from "@/components/NavBar";
import Footer from "@/components/Footer";
import KlonerWordmark from "@/components/KlonerWordmark";
import { buildMetaDescription } from "@/lib/seo";

const communityBuildsDescription = buildMetaDescription([
    "Browse approved Kloner community builds with live previews, original layouts, and examples shared by other creators for your next project.",
]);

export const metadata: Metadata = {
    title: "Community builds",
    description: communityBuildsDescription,
    alternates: {
        canonical: "https://kloner.app/community-builds",
    },
openGraph: {
        title: "Community builds",
        description:
            "Browse approved Kloner community builds with live previews, original layouts, and examples shared by other creators for your next project.",
        url: "https://kloner.app/community-builds",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Community builds",
        description:
            "Browse approved Kloner community builds with live previews, original layouts, and examples shared by other creators for your next project.",
        images: ["/images/opengraph.jpg"],
    },
};


const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
        {
            "@type": "WebPage",
            "@id": "https://kloner.app/community-builds",
            url: "https://kloner.app/community-builds",
            name: "Community builds | Kloner",
            description: "Browse approved Kloner community builds with live previews, original layouts, and examples shared by other creators for your next project.",
            isPartOf: { "@type": "WebSite", name: "Kloner", url: "https://kloner.app/" },
        },
        {
            "@type": "BreadcrumbList",
            itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: "https://kloner.app/" },
                { "@type": "ListItem", position: 2, name: "Community builds", item: "https://kloner.app/community-builds" },
            ],
        },
    ],
};

export default function CommunityBuildsPage() {
    return (
        <main className="min-h-screen bg-white text-black">
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
            <NavBar />
            <section className="bg-white text-black mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 pt-20">
                <header className="mb-12 flex flex-col items-center text-center gap-3">
                    <div className="mt-2 flex items-center justify-center gap-3 pt-10">
                        <h1 className="text-[13px] uppercase tracking-[0.1em] text-neutral-500 sm:text-[12px]">
                            See what the community has built with
                        </h1>
                        <KlonerWordmark className="text-xl sm:text-2xl" />
                    </div>
                </header>

                <div className="flex flex-col gap-1 text-left">
                    <div className="flex flex-col gap-1">
                   
                        <p className="text-[11px] uppercase tracking-[0.24em] text-black/45">
                            Featured builds
                        </p>
                        <p className="max-w-xl text-sm text-black/65 mt-3 mb-6">
                            Scroll through approved layouts and open an interactive preview.
                        </p>
                    </div>
                </div>
                <div className="container pt-2 pb-20">
                    <CommunityBuildsClient />
                </div>
            </section>

            <section className="mx-auto max-w-3xl px-4 pb-20 text-sm leading-7 text-neutral-700">
                <h2 className="text-xl font-semibold text-neutral-900">What you will find here</h2>
                <p className="mt-3">Community builds are approved layouts shared by Kloner creators, each with a live preview you can open and scroll through. They are a fast way to see how other people structure landing pages, portfolios, and product sites before you start your own version from a public URL.</p>
                <p className="mt-3">Use these builds for layout ideas and section patterns, not as finished sites to copy word for word. When you clone a reference, replace the copy, images, logo, and calls to action with your own, check the responsive layout on mobile, and review every link before publishing. If you want your own build featured, publish it with original material and share it with the Kloner team through the contact page.</p>
            </section>
            <Footer />
        </main>
    );
}
