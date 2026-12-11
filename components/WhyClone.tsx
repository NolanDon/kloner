// components/WhyClone.tsx
"use client";

import SectionReveal from "./SectionReveal";

const REASONS = [
  {
    title: "Modernize a site",
    body: "Move a site you own onto a current stack, keeping what already works.",
  },
  {
    title: "Migrate to a new framework",
    body: "Switch frameworks without redesigning every page.",
  },
  {
    title: "Prototype changes fast",
    body: "Test a new headline, layout, or flow on a clickable copy first.",
  },
  {
    title: "Start from inspiration",
    body: "Start from a layout you admire, then make it yours.",
  },
  {
    title: "Study real layouts",
    body: "Learn from real pages, then rebuild their patterns as editable code.",
  },
];

export default function WhyClone() {
  return (
    <section className="section bg-white">
      <div className="container-soft">
        <SectionReveal>
          <h2 className="text-center text-3xl font-semibold tracking-tight text-neutral-900 md:text-4xl">
            Why clone a website?
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-center text-base text-neutral-600">
            Start from a real, working page, not a blank canvas.
          </p>
        </SectionReveal>
        <div className="mx-auto mt-10 grid max-w-5xl gap-4 md:grid-cols-2 lg:grid-cols-3">
          {REASONS.map((reason) => (
            <SectionReveal key={reason.title}>
              <div className="h-full rounded-2xl border border-neutral-200 bg-neutral-50 px-5 py-5">
                <h3 className="text-base font-semibold text-neutral-900">{reason.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-600">{reason.body}</p>
              </div>
            </SectionReveal>
          ))}
          <SectionReveal>
            <div className="flex h-full flex-col justify-between rounded-2xl bg-[#FF8D21] px-5 py-5 shadow-[0_8px_30px_rgba(255,141,33,0.35)]">
              <div>
                <h3 className="text-base font-semibold text-neutral-900">Try it on a URL you own</h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-900/80">
                  Paste a public URL for an editable preview. The free preview is limited; editing and publishing from $29/mo.
                </p>
              </div>
              <a
                href="/#hero"
                className="mt-4 inline-flex w-fit rounded-full bg-neutral-900 px-5 py-2 text-sm font-semibold text-white"
              >
                Clone a website
              </a>
            </div>
          </SectionReveal>
        </div>
        <SectionReveal delay={0.05}>
          <div className="mx-auto mt-12 max-w-5xl rounded-2xl border border-neutral-200 bg-neutral-50 px-6 py-7 sm:px-8">
            <h3 className="text-xl font-semibold tracking-tight text-neutral-900">
              Cloning vs saving a page as HTML
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-neutral-700">
              Saving as HTML gives you one static snapshot with broken links and no way to edit or publish. A Kloner clone crawls multiple pages from the URL and rebuilds them as an editable project you can change and deploy.
            </p>
            <div className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
              <div className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
                <p className="font-semibold text-neutral-900">Saving as HTML</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-neutral-600">
                  <li>One page, frozen in time</li>
                  <li>Static files with broken links and missing assets</li>
                  <li>No editing, no publishing</li>
                </ul>
              </div>
              <div className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
                <p className="font-semibold text-neutral-900">Cloning with Kloner</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-neutral-600">
                  <li>Multi-page crawl from a single URL</li>
                  <li>Editable code with a visual editor and an AI agent</li>
                  <li>Download the code or deploy it, from $29/mo</li>
                </ul>
              </div>
            </div>
            <p className="mt-5 text-sm text-neutral-600">
              Only clone sites you own or have permission to reuse. Read the full walkthrough in{" "}
              <a href="/blog/how-to-clone-a-website" className="font-medium underline underline-offset-4" style={{ color: "#FF8D21" }}>
                how to clone a website step by step
              </a>
              .
            </p>
          </div>
        </SectionReveal>
      </div>
    </section>
  );
}
