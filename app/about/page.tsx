// app/about/page.tsx (SERVER)
import type { Metadata } from "next";
import AboutClient from "./AboutClient";

export const metadata: Metadata = {
    title: "About Kloner",
    description:
        "Kloner turns a live website into an editable starting point you can make your own. Clone a public URL, refine the design, and publish your version.",
    alternates: {
        canonical: "https://kloner.app/about",
    },
    openGraph: {
        title: "About Kloner",
        description:
            "Kloner turns a live website into an editable starting point you can make your own. Clone a public URL, refine the design, and publish your version.",
        url: "https://kloner.app/about",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        images: ["/images/opengraph.jpg"],
        title: "About Kloner",
        description:
            "Kloner turns a live website into an editable starting point you can make your own. Clone a public URL, refine the design, and publish your version.",
    },
};

const FAQ_ITEMS = [
    {
        q: "What is a website cloner?",
        a: "Kloner turns a public webpage into an editable project for redesigns, landing pages, or client mockups.",
    },
    {
        q: "Is Kloner free to try?",
        a: "Yes. Kloner offers limited free preview access every month. Editing and publishing depend on your plan.",
    },
    {
        q: "Can I edit the cloned site?",
        a: "Yes. Change text, colors, images, and sections to make it your own before publishing.",
    },
    {
        q: "How accurate is the clone?",
        a: "Accuracy depends on the source site. Review the preview and refine content, responsive layouts, and interactions as needed.",
    },
    {
        q: "Can I clone any website?",
        a: "Use only websites and content you own or have permission to reuse.",
    },
    {
        q: "Where can I publish the finished site?",
        a: "Publish through available integrations, including Vercel, and connect your own domain when ready.",
    },
];

export default function Page() {
    const jsonLd = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "Organization",
                "@id": "https://kloner.app/#organization",
                name: "Kloner",
                url: "https://kloner.app/",
                logo: "https://kloner.app/images/kloner-wordmark.svg",
            },
            {
                "@type": "AboutPage",
                "@id": "https://kloner.app/about#webpage",
                url: "https://kloner.app/about",
                name: "About Kloner",
                description:
                    "Kloner turns a live website into an editable starting point you can make your own. Clone a public URL, refine the design, and publish your version.",
                about: { "@id": "https://kloner.app/#organization" },
            },
            {
                "@type": "FAQPage",
                mainEntity: FAQ_ITEMS.map(({ q, a }) => ({
                    "@type": "Question",
                    name: q,
                    acceptedAnswer: { "@type": "Answer", text: a },
                })),
            },
        ],
    };

    return (
        <>
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
            <AboutClient />
        </>
    );
}
