import type { Metadata } from "next";
import HomeClient from "./HomeClient";
import { WEBSITE_CLONER_FAQ } from "@/lib/websiteClonerFaq";

export const metadata: Metadata = {
  title: { absolute: "Website Cloner — Clone a Website from a URL | Kloner" },
  description:
    "Turn a public URL into an editable website preview with Kloner. Start with a free preview, customize it, then deploy your site.",
  alternates: {
    canonical: "https://kloner.app/",
  },
  openGraph: {
    title: "Website Cloner — Clone a Website from a URL | Kloner",
    description:
      "Turn a public URL into an editable website preview with Kloner. Start with a free preview, customize it, then deploy your site.",
    url: "https://kloner.app/",
    siteName: "Kloner",
    type: "website",
    images: [
      {
        url: "/images/opengraph.jpg",
        width: 1200,
        height: 630,
        alt: "Kloner AI website cloner",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Website Cloner — Clone a Website from a URL | Kloner",
    description:
      "Turn a public URL into an editable website preview with Kloner. Start with a free preview, customize it, then deploy your site.",
    images: ["/images/opengraph.jpg"],
  },
};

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
        email: "support@kloner.app",
        description: "AI website cloner for recreating, editing, and deploying websites from public URLs.",
        sameAs: ["https://www.youtube.com/@klonerapp"],
      },
      {
        "@type": "WebSite",
        "@id": "https://kloner.app/#website",
        name: "Kloner",
        url: "https://kloner.app/",
        publisher: { "@id": "https://kloner.app/#organization" },
      },
      {
        "@type": "FAQPage",
        mainEntity: WEBSITE_CLONER_FAQ.map(({ q, a }) => ({
          "@type": "Question",
          name: q,
          acceptedAnswer: { "@type": "Answer", text: a },
        })),
      },
      {
        // Service, not SoftwareApplication: Google requires a rating or
        // review for SoftwareApplication rich results and Kloner has no
        // on-site ratings to mark up honestly (Ahrefs validation error).
        "@type": "Service",
        name: "Kloner",
        serviceType: "AI website cloner",
        provider: { "@id": "https://kloner.app/#organization" },
        description: "AI website cloner for recreating, editing, and deploying websites from public URLs.",
        url: "https://kloner.app/",
        image: "https://kloner.app/images/opengraph.jpg",
        offers: {
          "@type": "AggregateOffer",
          priceCurrency: "USD",
          lowPrice: "0",
          highPrice: "29",
          offerCount: 2,
          url: "https://kloner.app/price",
        },
      },
    ],
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <HomeClient />
    </>
  );
}
