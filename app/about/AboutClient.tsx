// app/about/AboutClient.tsx (CLIENT)
"use client";

import NavBar from "@/components/NavBar";
import Footer from "@/components/Footer";
import { useAppActivityHeartbeat } from "@/src/hooks/useAppActivityHeartbeat";

const ACCENT = "#FF8D21";

const HOW_IT_WORKS = [
    {
        lead: "Paste a URL.",
        rest: "Drop in a public website URL and Kloner builds a preview of it.",
    },
    {
        lead: "Preview the result.",
        rest: "Look at the layout, the sections, and the structure before you change a thing.",
    },
    {
        lead: "Make it your own.",
        rest: "Edit with AI or by hand until it matches your brand.",
    },
    {
        lead: "Deploy when ready.",
        rest: "Publish it live, on your own domain if you want one.",
    },
];

const STANDS_FOR = [
    {
        lead: "Start from what exists.",
        rest: "A good website is already out there, and the fastest way to a good website of your own is to begin with one that works and change what needs changing.",
    },
    {
        lead: "Respect what is not yours.",
        rest: "Kloner is for your own sites, client work, redesigns, and mockups. Only clone websites and content you own or have permission to reuse, and confirm your rights to the content, branding, and assets before you publish.",
    },
    {
        lead: "Your site stays yours.",
        rest: "Your code is downloadable on paid plans, your site deploys on your domain, and you can cancel anytime.",
    },
];

const TIERS = [
    {
        name: "Free",
        price: "$0",
        period: "",
        blurb: "A limited free preview every month, with community templates to get started.",
    },
    {
        name: "Pro",
        price: "$29",
        period: "/month",
        blurb: "For shipping real client work fast. 550 scan credits and 300 AI credits a month, up to 10 pages per build, and priority support.",
    },
    {
        name: "Agency",
        price: "$99",
        period: "/year",
        blurb: "For higher volume teams managing multiple projects. 1900 scan credits and 1200 AI credits a month, up to 15 pages per build, and priority support.",
    },
];

const QUESTIONS = [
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

export default function AboutClient(): JSX.Element {
    useAppActivityHeartbeat("about-page");

    return (
        <main className="min-h-screen bg-neutral-50 text-neutral-900">
            <NavBar />

            <div className="pt-28 pb-20 px-4">
                <section className="mx-auto max-w-6xl">
                    <header className="mb-10 max-w-3xl">
                        <div className="inline-flex items-center gap-2 rounded-full bg-accent text-neutral-50 px-3 py-1 text-[11px] mb-4">
                            <span>Kloner · About</span>
                        </div>

                        <div className="rounded-3xl border border-neutral-200 bg-gradient-to-br from-white via-neutral-50 to-neutral-100 px-6 py-7 shadow-sm sm:px-8 sm:py-9">
                            <h1 className="text-3xl sm:text-4xl tracking-tight text-neutral-900">
                                About Kloner
                            </h1>
                            <p className="mt-4 text-sm leading-relaxed text-neutral-700">
                                Kloner turns a live website into a starting point you can make your own.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Paste a public URL and Kloner builds an editable version of that site. You preview it, change the copy, swap the images, adjust the layout with AI or by hand, and deploy it when it is ready. No blank canvas. No rebuilding from scratch. You start from something real and shape it into something yours.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                More than 5,000 people use Kloner to clone, edit, and publish their sites.
                            </p>
                        </div>
                    </header>

                    <div className="space-y-6">
                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                What Kloner does
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Kloner is a <a href="/" className="font-medium underline underline-offset-4">website cloner</a> and builder in one.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                It starts from a live website URL, not a prompt and not a template. It reads the page, rebuilds it as an editable project, and hands it to you in a visual editor with an AI agent beside you. You can edit text, colors, images, and sections directly, or tell the agent what to change in plain words.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                When the site is ready, you publish it through Vercel and connect your own domain. On a paid plan you can also download the code as HTML and React and take it anywhere.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                That is the whole idea: start from a real site, finish with a site that is yours.
                            </p>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                How it works
                            </h2>
                            <ol className="mt-4 space-y-4">
                                {HOW_IT_WORKS.map((step, index) => (
                                    <li key={step.lead} className="flex gap-4">
                                        <span
                                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
                                            style={{ backgroundColor: ACCENT }}
                                        >
                                            {index + 1}
                                        </span>
                                        <p className="pt-1 text-sm leading-relaxed text-neutral-700">
                                            <span className="font-semibold text-neutral-900">{step.lead} </span>
                                            {step.rest}
                                        </p>
                                    </li>
                                ))}
                            </ol>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Who is behind Kloner
                            </h2>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Kloner is built by Nolan Boxill, an independent developer. It is a small team building one tool and trying to make it good, not a big company selling a suite.
                            </p>
                            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
                                Kloner started in 2026 as a simple idea: rebuilding a website you like should not mean starting from zero. It grew from a cloning tool into the full workflow it is now, clone, edit, deploy, because that is what people kept asking for next.
                            </p>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                What Kloner stands for
                            </h2>
                            <div className="mt-4 space-y-4">
                                {STANDS_FOR.map((item) => (
                                    <p key={item.lead} className="text-sm leading-relaxed text-neutral-700">
                                        <span className="font-semibold text-neutral-900">{item.lead} </span>
                                        {item.rest}
                                    </p>
                                ))}
                            </div>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Pricing
                            </h2>
                            <div className="mt-5 grid gap-6 md:grid-cols-3">
                                {TIERS.map((tier) => (
                                    <article
                                        key={tier.name}
                                        className="overflow-hidden rounded-[30px] border border-neutral-200 bg-white shadow-[0_16px_36px_rgba(15,23,42,0.07)]"
                                    >
                                        <div className="px-5 py-5">
                                            <h3 className="text-xl font-semibold tracking-tight text-neutral-900">
                                                {tier.name}
                                            </h3>
                                            <div className="mt-4 flex items-baseline gap-1">
                                                <span className="text-4xl font-semibold tracking-tight">{tier.price}</span>
                                                {tier.period ? (
                                                    <span className="text-sm text-neutral-500">{tier.period}</span>
                                                ) : null}
                                            </div>
                                            <p className="mt-4 text-sm leading-relaxed text-neutral-600">{tier.blurb}</p>
                                        </div>
                                    </article>
                                ))}
                            </div>
                            <p className="mt-5 text-sm leading-relaxed text-neutral-700">
                                Checkout is handled by Stripe. Cancel anytime before renewal.
                            </p>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                What people say
                            </h2>
                            <blockquote className="mt-4 border-l-4 pl-5 text-base leading-relaxed text-neutral-800" style={{ borderColor: ACCENT }}>
                                &ldquo;I pasted a URL, cloned the layout, and had my own version live the same day. Zero setup. Instant preview. One click deployment.&rdquo;
                            </blockquote>
                            <p className="mt-3 text-sm font-semibold text-neutral-900">5 out of 5 stars.</p>
                        </section>

                        <section className="rounded-[30px] border border-neutral-200 bg-white px-6 py-7 shadow-sm sm:px-8">
                            <h2 className="text-xl font-semibold tracking-tight text-neutral-900">
                                Questions
                            </h2>
                            <dl className="mt-4 space-y-5">
                                {QUESTIONS.map((item) => (
                                    <div key={item.q}>
                                        <dt className="text-sm font-semibold text-neutral-900">{item.q}</dt>
                                        <dd className="mt-1 text-sm leading-relaxed text-neutral-700">{item.a}</dd>
                                    </div>
                                ))}
                            </dl>
                        </section>
                    </div>
                </section>
            </div>

            <Footer />
        </main>
    );
}
