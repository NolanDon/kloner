import type { Metadata } from "next";
import TopupClient from "./TopupClient";

const description =
    "Buy one-time AI credit top-ups for Kloner with secure Stripe checkout and keep editing cloned websites without changing your subscription plan.";

export const metadata: Metadata = {
    title: "Top up credits – Kloner",
    description,
    alternates: {
        canonical: "https://kloner.app/topup",
    },
    openGraph: {
        title: "Top up credits – Kloner",
        description,
        url: "https://kloner.app/topup",
        siteName: "Kloner",
        type: "website",
        images: [{ url: "https://kloner.app/images/opengraph.jpg", width: 1200, height: 630, alt: "Kloner – AI Website Cloner" }],
    },
    twitter: {
        card: "summary_large_image",
        title: "Top up credits – Kloner",
        description,
        images: ["https://kloner.app/images/opengraph.jpg"],
    },
};

export default function Page() {
    return <TopupClient />;
}
