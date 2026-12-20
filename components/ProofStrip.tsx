// Server-rendered proof strip below the fold. Facts only, sources in the
// staged README: user count already stated in the hero, pricing from
// /price, extension live since Dec 10 2026. No testimonials: none with a
// named, verifiable source exist in the repo.
const PROOF = [
  { value: "6,000+", label: "users clone, edit and publish with Kloner" },
  { value: "Free preview", label: "limited preview of your clone before you pay" },
  { value: "$29/mo", label: "Pro plan, 7-day free trial, cancel anytime" },
  { value: "Chrome extension", label: "clone from the page you are viewing" },
];

export default function ProofStrip() {
  return (
    <section aria-label="Kloner in numbers" className="bg-white px-6 py-10">
      <dl className="mx-auto grid max-w-5xl grid-cols-2 gap-6 text-center lg:grid-cols-4">
        {PROOF.map((item) => (
          <div key={item.value}>
            <dt className="sr-only">{item.label}</dt>
            <dd className="text-2xl font-bold tracking-tight text-neutral-900 sm:text-3xl">{item.value}</dd>
            <dd className="mx-auto mt-1 max-w-[16rem] text-sm text-neutral-600">{item.label}</dd>
          </div>
        ))}
      </dl>
      <p className="mx-auto mt-6 max-w-3xl text-center text-sm text-neutral-500">
        Kloner is a website cloner that starts from a live URL: preview the clone free, edit it
        visually or with an AI agent, then deploy or download the code on a paid plan.{" "}
        <a href="/price" className="font-medium underline underline-offset-4">
          See pricing
        </a>
      </p>
    </section>
  );
}
