// app/HomeClient.tsx (CLIENT)
"use client";

import dynamic from "next/dynamic";
import NavBar from "@/components/NavBar";
import Hero from "@/components/Hero";
const Footer = dynamic(() => import("@/components/Footer"));
const FAQSection = dynamic(() => import("@/components/FaqSection"));
const ParallaxTypeHero = dynamic(() => import("@/components/ParallaxTypeHero"));
const PreviewDashboard = dynamic(() => import("@/components/StartsWithLabs"));
const Stories = dynamic(() => import("@/components/Stories"));
const KlonerExamples = dynamic(() => import("@/components/KlonerExamples"));
const WhatsIncluded = dynamic(() => import("@/components/WhatsIncluded"));

export default function HomeClient() {
    return (
        <>
            <NavBar />

            <main className="h-screen snap-y snap-mandatory scroll-smooth motion-reduce:snap-none motion-reduce:scroll-auto">
                <section id="hero" className="snap-start snap-always min-h-screen flex flex-col">
                    <Hero
                        eyebrow="Trusted by 6,000+ designers, founders, and product teams"
                        heading={<>AI Website <span className="text-[#ff922d]" style={{ fontStyle: "oblique 6deg" }}>Cloner</span></>}
                        subhead="Paste a URL below, and Kloner clones the structure, layout, and style for you to customize."
                    />
                </section>

                <section id="preview" className="snap-start snap-always min-h-screen flex flex-col">
                    <PreviewDashboard />
                </section>

                <section id="stories" className="snap-start snap-always">
                    <Stories />
                </section>

                <section id="examples" className="snap-start snap-always">
                    <KlonerExamples />
                </section>

                <section id="whats-included" className="snap-start snap-always min-h-screen flex flex-col">
                    <WhatsIncluded />
                </section>

                <section id="faq" className="snap-start snap-always min-h-screen flex flex-col">
                    <FAQSection />
                </section>

                <section id="parallax" className="snap-start snap-always min-h-screen flex flex-col">
                    <ParallaxTypeHero showUrlInput />
                </section>


                <section id="footer" className="snap-start snap-always flex flex-col">
                    <Footer showSeoLinks={false} />
                </section>
            </main>
        </>
    );
}
