// components/WhyClone.tsx
"use client";

import SectionReveal from "./SectionReveal";

const REASONS = [
  {
    title: "Modernize a site",
    body: "Take a live site you own and move it onto a current stack, keeping the layout and structure that already work instead of rebuilding from a blank page.",
  },
  {
    title: "Migrate to a new framework",
    body: "Move a site to a new component framework without redesigning every page from scratch. The clone gives you the pages; you change the framework around them.",
  },
  {
    title: "Prototype changes fast",
    body: "Test a new headline, layout, or flow on a copy of the live site before you touch production. A prototype you can click beats a mockup you can only look at.",
  },
  {
    title: "Start from inspiration",
    body: "Use a layout you admire as a starting point, then replace the words, images, and brand with your own. You start from something real, not an empty canvas.",
  },
  {
    title: "Study real layouts",
    body: "See how a well-built page is put together, then rebuild its patterns as clean, editable code you can learn from and reuse.",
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
            Cloning starts you from a real, working page instead of a blank canvas. Here are the five reasons teams do it.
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
            <div className="flex h-full flex-col justify-between rounded-2xl border border-[#FF8D21]/40 bg-[#FFF8ED] px-5 py-5">
              <div>
                <h3 className="text-base font-semibold text-neutral-900">Try it on a URL you own</h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-600">
                  Paste a public URL and Kloner builds an editable preview. The free preview is limited; editing and publishing start at $29/mo.
                </p>
              </div>
              <a
                href="/#hero"
                className="mt-4 inline-flex w-fit rounded-full bg-[#FF8D21] px-5 py-2 text-sm font-semibold text-white"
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
              Saving a page as HTML downloads one static snapshot. Links break, styles detach, and you end up with files you cannot easily edit or publish. A Kloner clone is different: it crawls multiple pages from the URL and rebuilds them as an editable project, so you can change text, layout, and images in a visual editor or with AI, then deploy the result.
            </p>
            <div className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
              <div className="rounded-xl border border-neutral-200 bg-white px-5 py-4">
                <p className="font-semibold text-neutral-900">Saving as HTML</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-neutral-600">
                  <li>One page, frozen in time</li>
                  <li>Static files with broken links and missing assets</li>
                  <li>No editing path and no way to publish as a site</li>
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
