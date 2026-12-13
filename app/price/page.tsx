// app/price/page.tsx (SERVER)
import type { Metadata } from "next";
import PriceClient from "./PriceClient";

export const metadata: Metadata = {
    title: "Pricing – Kloner Website Cloner & Builder",
    description:
        "Kloner pricing for cloning websites, copying landing pages, and building with AI. Compare plans for editing, HTML export, and deployment to Vercel.",
    alternates: {
        canonical: "https://kloner.app/price",
    },
    openGraph: {
        title: "Pricing – Kloner Website Cloner & Builder",
        description:
            "Kloner pricing for cloning websites, copying landing pages, and building with AI. Compare plans for editing, HTML export, and deployment to Vercel.",
        url: "https://kloner.app/price",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Pricing – Kloner Website Cloner & Builder",
        description:
            "Kloner pricing for cloning websites, copying landing pages, and building with AI. Compare plans for editing, HTML export, and deployment to Vercel.",
        images: ["/images/opengraph.jpg"],
    },
};


const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
        {
            "@type": "WebPage",
            "@id": "https://kloner.app/price",
            url: "https://kloner.app/price",
            name: "Pricing – Kloner Website Cloner & Builder | Kloner",
            description: "Kloner pricing for cloning websites, copying landing pages, and building with AI. Compare plans for editing, HTML export, and deployment to Vercel.",
            isPartOf: { "@type": "WebSite", name: "Kloner", url: "https://kloner.app/" },
        },
        {
            "@type": "BreadcrumbList",
            itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: "https://kloner.app/" },
                { "@type": "ListItem", position: 2, name: "Pricing – Kloner Website Cloner & Builder", item: "https://kloner.app/price" },
            ],
        },
    ],
};

export default function Page() {
    return (<><script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} /><PriceClient /></>);
}
