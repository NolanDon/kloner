import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Kloner + Vercel Integration",
    description: "Turn a live page into a Vercel project with Kloner. Capture a public URL, edit the result, and deploy it to your own Vercel account.",
    alternates: { canonical: "https://kloner.app/integrations/vercel" },
    openGraph: {
        title: "Kloner + Vercel Integration",
        description: "Turn a live page into a Vercel project with Kloner. Capture a public URL, edit the result, and deploy it to your own Vercel account.",
        url: "https://kloner.app/integrations/vercel",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Kloner + Vercel Integration",
        description: "Turn a live page into a Vercel project with Kloner. Capture a public URL, edit the result, and deploy it to your own Vercel account.",
        images: ["/images/opengraph.jpg"],
    },
};

export default function Layout({ children }: { children: React.ReactNode }) {
    return children;
}
