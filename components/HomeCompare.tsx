// components/HomeCompare.tsx
import SectionReveal from "./SectionReveal";

const ACCENT = "#FF8D21";

type CompareRow = {
  label: string;
  kloner: string;
  anima: string;
  uxPilot: string;
  alloy: string;
};

const rows: CompareRow[] = [
  {
    label: "Starts from",
    kloner: "A live website URL",
    anima: "Figma designs, prompts, or a website URL",
    uxPilot: "Prompts, PRDs, screenshots, or a website reference",
    alloy: "A live URL, or a Chrome extension capture",
  },
  {
    label: "Free preview of your clone",
    kloner: "Yes (limited)",
    anima: "Yes (limited free builds)",
    uxPilot: "No, website cloning is on paid plans",
    alloy: "Yes, capture is free",
  },
  {
    label: "Multi-page and interaction capture",
    kloner: "Yes, multi-page crawl",
    anima: "Yes, on paid plans",
    uxPilot: "Yes, multi-page recreation on paid plans",
    alloy: "Yes, via Chrome extension",
  },
  {
    label: "Downloadable code",
    kloner: "Yes, on paid plans",
    anima: "Yes, HTML and React export",
    uxPilot: "Yes, code export on paid plans",
    alloy: "Yes, code export on Pro",
  },
  {
    label: "Editing after capture",
    kloner: "Visual editor and an AI agent",
    anima: "Prompt and code editing",
    uxPilot: "Section and chat editing",
    alloy: "Element editing and AI chat",
  },
];

const FIELD_TOOLS = [
  "Galileo AI",
  "Uizard",
  "UXPin",
  "Magic Patterns",
  "Paper Design",
  "Google Stitch",
  "Pencil.dev",
  "Visily",
  "Figma Make",
  "Claude Design",
  "Jitter",
  "After Effects",
  "Canva AI",
  "Relume AI",
  "Figr",
  "UXMagic",
  "MagicPath",
  "Motiff",
  "Figma",
  "Bolt",
  "Lovable",
];

export default function HomeCompare() {
  return (
    <section className="section bg-white">
      <div className="container-soft">
        <SectionReveal>
          <h2 className="text-center text-3xl font-semibold tracking-tight text-neutral-900 md:text-4xl">
            How Kloner compares
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-center text-base text-neutral-600">
            Most tools in this category start from a design or a prompt. Kloner starts from the live website you want to clone.
          </p>
        </SectionReveal>
        <SectionReveal delay={0.05}>
          <div className="mt-10 overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-sm md:text-base">
              <thead>
                <tr className="border-b border-neutral-200">
                  <th scope="col" className="px-4 py-3 font-semibold text-neutral-900">
                    <span className="sr-only">Feature</span>
                  </th>
                  <th scope="col" className="compare-kloner-col bg-[#FFF8ED] px-4 py-3 font-semibold text-neutral-900">
                    Kloner
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-neutral-900">
                    Anima
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-neutral-900">
                    UX Pilot
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold text-neutral-900">
                    Alloy
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className="border-b border-neutral-100 align-top">
                    <th scope="row" className="px-4 py-3 font-medium text-neutral-600">
                      {row.label}
                    </th>
                    <td className="compare-kloner-col bg-[#FFF8ED] px-4 py-3 font-semibold text-neutral-900">
                      {row.kloner}
                    </td>
                    <td className="px-4 py-3 text-neutral-700">{row.anima}</td>
                    <td className="px-4 py-3 text-neutral-700">{row.uxPilot}</td>
                    <td className="px-4 py-3 text-neutral-700">{row.alloy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-center text-sm text-neutral-500">
            Checked against each product&apos;s public pages in December 2026.{" "}
            <a href="/compare" className="font-medium underline underline-offset-4" style={{ color: ACCENT }}>
              See the full comparison
            </a>
          </p>
        </SectionReveal>
        <SectionReveal delay={0.1}>
          <div id="field" className="mx-auto mt-12 max-w-5xl rounded-2xl border border-neutral-200 bg-neutral-50 px-6 py-7 sm:px-8">
            <h3 className="text-center text-xl font-semibold tracking-tight text-neutral-900">
              The wider field
            </h3>
            <p className="mx-auto mt-3 max-w-2xl text-center text-sm leading-relaxed text-neutral-600">
              UX Pilot&apos;s own website-cloner page names around 20 tools in this space. Most start from a prompt or a design file. Kloner starts from the live website you want to clone.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              {FIELD_TOOLS.map((tool) => (
                <span
                  key={tool}
                  className="rounded-full border border-neutral-200 bg-white px-3 py-1.5 text-sm text-neutral-700"
                >
                  {tool}
                </span>
              ))}
            </div>
            <p className="mt-6 text-center text-sm text-neutral-500">
              The table above covers the four closest comparisons.{" "}
              <a href="/compare#field" className="font-medium underline underline-offset-4" style={{ color: ACCENT }}>
                See the full comparison hub
              </a>
            </p>
          </div>
        </SectionReveal>
        <SectionReveal delay={0.1}>
          <div className="mx-auto mt-10 flex max-w-3xl flex-col items-center justify-between gap-4 rounded-2xl border border-neutral-200 bg-neutral-50 px-6 py-5 sm:flex-row">
            <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-neutral-700">
              <span>
                <strong className="text-neutral-900">Free</strong> $0
              </span>
              <span>
                <strong className="text-neutral-900">Pro</strong> $29/mo
              </span>
              <span>
                <strong className="text-neutral-900">Agency</strong> $99/yr
              </span>
            </div>
            <a href="/price" className="shrink-0 rounded-full bg-[#FF8D21] px-5 py-2 text-sm font-semibold text-white">
              See pricing
            </a>
          </div>
        </SectionReveal>
      </div>
    </section>
  );
}
