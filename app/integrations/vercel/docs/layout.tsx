import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Kloner + Vercel Docs",
    description: "Documentation for the Kloner and Vercel integration: connect your account, deploy cloned sites, and manage projects from Kloner.",
    alternates: { canonical: "https://kloner.app/integrations/vercel/docs" },
    openGraph: {
        title: "Kloner + Vercel Docs",
        description: "Documentation for the Kloner and Vercel integration: connect your account, deploy cloned sites, and manage projects from Kloner.",
        url: "https://kloner.app/integrations/vercel/docs",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Kloner + Vercel Docs",
        description: "Documentation for the Kloner and Vercel integration: connect your account, deploy cloned sites, and manage projects from Kloner.",
        images: ["/images/opengraph.jpg"],
    },
};

export default function Layout({ children }: { children: React.ReactNode }) {
    return children;
}
