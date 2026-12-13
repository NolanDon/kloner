// app/contact/page.tsx
import type { Metadata } from "next";
import ContactClient from "./ContactClient";

export const metadata: Metadata = {
    title: "Contact",
    description:
        "Contact Kloner for support, partnerships, or product questions. Get help cloning, customizing, and deploying faster with an AI agent.",
    alternates: { canonical: "https://kloner.app/contact" },
    openGraph: {
        title: "Contact",
        description:
            "Contact Kloner for support, partnerships, or product questions. Get help cloning, customizing, and deploying faster with an AI agent.",
        url: "https://kloner.app/contact",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Contact",
        description:
            "Contact Kloner for support, partnerships, or product questions. Get help cloning, customizing, and deploying faster with an AI agent.",
        images: ["/images/opengraph.jpg"],
    },
};


const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
        {
            "@type": "WebPage",
            "@id": "https://kloner.app/contact",
            url: "https://kloner.app/contact",
            name: "Contact | Kloner",
            description: "Contact Kloner for support, partnerships, or product questions. Get help cloning, customizing, and deploying faster with an AI agent.",
            isPartOf: { "@type": "WebSite", name: "Kloner", url: "https://kloner.app/" },
        },
        {
            "@type": "BreadcrumbList",
            itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: "https://kloner.app/" },
                { "@type": "ListItem", position: 2, name: "Contact", item: "https://kloner.app/contact" },
            ],
        },
    ],
};

export default function ContactPage() {
    return (
        <>
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
            <ContactClient />
            <section className="mx-auto max-w-3xl px-4 pb-20 text-sm leading-7 text-neutral-700">
                <h2 className="text-xl font-semibold text-neutral-900">What to include in your message</h2>
                <p className="mt-3">For support with a clone, include the public URL you started from, what you expected to see in the preview, and what happened instead. Screenshots of the section that looks wrong help us reproduce the issue faster. If the problem is with editing or publishing, tell us which project it affects and the step where it stopped.</p>
                <p className="mt-3">For partnership and agency questions, tell us how you plan to use Kloner, roughly how many sites you work on, and whether you need exports, deployment to your own Vercel account, or both. For copyright, privacy, or abuse reports, use the details listed in our copyright policy so the report can be reviewed without back and forth.</p>
                <p className="mt-3">You can also check the blog guides for cloning workflows, pricing for plan questions, and the security page for how project data is handled before you write in.</p>
            </section>
        </>
    );
}
