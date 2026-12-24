// app/HomeClient.tsx (CLIENT)
"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import NavBar from "@/components/NavBar";
import Hero from "@/components/Hero";
const HowItWorks = dynamic(() => import("@/components/HowItWorks"));
const Footer = dynamic(() => import("@/components/Footer"));
const FAQSection = dynamic(() => import("@/components/FaqSection"));
const ParallaxTypeHero = dynamic(() => import("@/components/ParallaxTypeHero"));
const PreviewDashboard = dynamic(() => import("@/components/StartsWithLabs"));
const ProofStrip = dynamic(() => import("@/components/ProofStrip"));

export default function HomeClient() {
    return (
        <>
            <NavBar />

            <main className="h-screen snap-y snap-mandatory scroll-smooth motion-reduce:snap-none motion-reduce:scroll-auto">
                <section id="hero" className="snap-start snap-always min-h-screen flex flex-col">
                    <Hero
                        eyebrow="Trusted 6,000+ designers, founders, and product teams"
                        heading={<>AI Website <span className="text-[#ff922d]" style={{ fontStyle: "oblique 6deg" }}>Cloner</span></>}
                        subhead="Recreate any website in seconds. Paste a URL below, and Kloner clones the structure, layout, and style for you to customize and make your own version of the website."
                    />
                </section>

                <section id="preview" className="snap-start snap-always min-h-screen flex flex-col">
                    <PreviewDashboard />
                </section>



                <section className="snap-start bg-white px-6 py-16">
                    <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-3">
                        <div>
                            <h2 className="text-3xl font-bold tracking-tight text-neutral-900">Clone any website with a URL</h2>
                            <p className="mt-3 text-neutral-600">Paste a link to a website you want to recreate. Kloner clones the structure, layout, and style into an editable project.</p>
                        </div>
                        <div>
                            <h2 className="text-3xl font-bold tracking-tight text-neutral-900">Edit cloned sites to your liking</h2>
                            <p className="mt-3 text-neutral-600">Clone a layout you admire, then swap in your brand colors, fonts, copy, and images to reflect your identity.</p>
                        </div>
                        <div>
                            <h2 className="text-3xl font-bold tracking-tight text-neutral-900">See Before You Commit</h2>
                            <p className="mt-3 text-neutral-600">View Before You Buy. Preview free before you pay. Your first scan is free after signup, with no credit card.</p>
                        </div>
                    </div>
                </section>

                <section id="how-it-works" className="snap-none">
                    <HowItWorks />
                </section>




                <section id="proof" className="snap-start">
                    <ProofStrip />
                </section>




                <section className="snap-start bg-white px-6 py-16">
                    <div className="mx-auto max-w-3xl text-center">
                        <h2 className="text-4xl font-bold tracking-tight text-neutral-900">Simple pricing</h2>
                        <p className="mt-4 text-neutral-600">Free first scan, no credit card. 7 day free trial, then Pro $29 a month. Cancel anytime.</p>
                        <Link href="/price" className="mt-6 inline-block font-medium underline underline-offset-4">See pricing</Link>
                    </div>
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
