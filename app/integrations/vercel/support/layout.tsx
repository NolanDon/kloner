import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Kloner + Vercel Support",
    description: "Get help with the Kloner and Vercel integration, including connection problems, deployment errors, and account questions.",
    alternates: { canonical: "https://kloner.app/integrations/vercel/support" },
    openGraph: {
        title: "Kloner + Vercel Support",
        description: "Get help with the Kloner and Vercel integration, including connection problems, deployment errors, and account questions.",
        url: "https://kloner.app/integrations/vercel/support",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner AI website cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Kloner + Vercel Support",
        description: "Get help with the Kloner and Vercel integration, including connection problems, deployment errors, and account questions.",
        images: ["/images/opengraph.jpg"],
    },
};

export default function Layout({ children }: { children: React.ReactNode }) {
    return children;
}
