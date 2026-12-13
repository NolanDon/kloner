// components/Footer.tsx
// Server-first footer that always outputs crawlable <a href="..."> links in the initial HTML.
// - Removes '/dashboard/docs#...' for public SEO. Uses real external links for social.
// - Keeps mobile accordion via <details>/<summary> (no client JS needed, still crawlable).
// - Always includes a non-collapsible "Quick links" row for crawlers and users.

import React from "react";
import Link from "next/link";
import SeoInternalLinks from "@/components/SeoInternalLinks";
import CookieSettingsLink from "@/components/CookieSettingsLink";

type LinkItem = { label: string; href: string; external?: boolean };

const FOOTER_SECTIONS: Array<{ title: string; items: LinkItem[]; note?: { atIndex: number; text: string } }> = [
  {
    title: "Product",
    items: [
      { label: "How it Works", href: "/#how-it-works" },
      { label: "Examples", href: "/#examples" },
      { label: "FAQ", href: "/#faq" },
      { label: "Pricing", href: "/price" },
      { label: "Blog", href: "/blog" },
      { label: "Community builds", href: "/community-builds" },
      { label: "Compare", href: "/compare" },
      { label: "Vercel integration", href: "/integrations/vercel" },
      { label: "Integration docs", href: "/integrations/vercel/docs" },
      { label: "Integration support", href: "/integrations/vercel/support" },
      { label: "Top up credits", href: "/topup" },
    ],
  },
  {
    title: "Company",
    items: [
      { label: "Contact", href: "/contact" },
      { label: "Partners", href: "/partners" },
      { label: "Privacy Policy", href: "/privacy" },
      { label: "Terms", href: "/terms" },
      { label: "Security", href: "/security" },
      { label: "AI instructions", href: "/ai-instructions" },
      { label: "Kloner Vercel EULA", href: "/legal/kloner-vercel-eula" },
      { label: "Copyright Policy", href: "/legal/copyright" },
    ],
  },
  {
    title: "Compare",
    items: [
      { label: "Compare", href: "/compare" },
      { label: "Pricing", href: "/price" },
    ],
  },
  {
    title: "Resources",
    items: [
      { label: "YouTube", href: "https://www.youtube.com/@klonerapp", external: true },
      { label: "Next.js Docs", href: "https://nextjs.org/docs", external: true },
      { label: "Vercel Docs", href: "https://vercel.com/docs", external: true },
      { label: "Tailwind CSS", href: "https://tailwindcss.com/docs/installation/using-vite", external: true },
      { label: "MDN Web Docs", href: "https://developer.mozilla.org/en-US/", external: true },
      { label: "Supabase", href: "https://supabase.com/docs", external: true },
      { label: "Stripe", href: "https://docs.stripe.com/", external: true },
    ],
  },
];

function slugify(label: string) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function isExternalHref(href: string) {
  return /^https?:\/\//i.test(href);
}

function FooterLink({ item }: { item: LinkItem }) {
  const external = item.external || isExternalHref(item.href);
  if (external) {
    return (
      <a
        href={item.href}
        target="_blank"
        rel="noopener noreferrer"
        className="hover:text-neutral-800 text-neutral-700 text-[15px] md:text-[inherit]"
      >
        {item.label}
      </a>
    );
  }
  return (
    <Link href={item.href} className="hover:text-neutral-800 text-neutral-800 text-[15px] md:text-[inherit]">
      {item.label}
    </Link>
  );
}

export default function Footer({ showSeoLinks = true }: { showSeoLinks?: boolean } = {}) {
  return (
    <footer className="relative bg-white text-neutral-800 rounded-t-[3rem] overflow-hidden">
      <div className="container-soft pt-10 md:pt-16 pb-8">
        <div className="relative">
          <div className="flex justify-center">
            <h2
              className="
                inline-block text-center whitespace-nowrap select-none
                leading-[0.88] pt-1 md:pt-3 font-black tracking-tight
                text-[clamp(3.25rem,17vw,22rem)]
                text-transparent bg-clip-text
              "
              style={{
                backgroundImage:
                  "linear-gradient(90deg, #9a8064 0%, #b49a7c 30%, #d4c1a5 65%, #eadcc5 100%)",
                backgroundSize: "100% 100%",
                backgroundRepeat: "no-repeat",
              }}
            >
              kloner
            </h2>
          </div>
        </div>

        {/* Always-visible quick links to guarantee crawler-visible internal outlinks */}
        <nav aria-label="Footer quick links" className="mt-6 md:mt-8">
          <ul className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm">
            <li>
              <Link href="/" className="text-neutral-700 hover:text-neutral-900">
                Home
              </Link>
            </li>
            <li>
              <Link href="/about" className="text-neutral-700 hover:text-neutral-900">
                About
              </Link>
            </li>
            <li>
              <Link href="/price" className="text-neutral-700 hover:text-neutral-900">
                Pricing
              </Link>
            </li>
            <li>
              <Link href="/compare" className="text-neutral-700 hover:text-neutral-900">
                Compare
              </Link>
            </li>
            <li>
              <Link href="/blog" className="text-neutral-700 hover:text-neutral-900">
                Blog
              </Link>
            </li>
            <li>
              <Link href="/#how-it-works" className="text-neutral-700 hover:text-neutral-900">
                How it works
              </Link>
            </li>
            <li>
              <Link href="/contact" className="text-neutral-700 hover:text-neutral-900">
                Contact
              </Link>
            </li>
            <li>
              <Link href="/partners" className="text-neutral-700 hover:text-neutral-900">
                Partners
              </Link>
            </li>
            <li>
              <Link href="/login" className="text-neutral-700 hover:text-neutral-900">
                Login
              </Link>
            </li>
            <li>
              <Link href="/community-builds" className="text-neutral-700 hover:text-neutral-900">
                Community
              </Link>
            </li>
            <li>
              <Link href="/terms" className="text-neutral-700 hover:text-neutral-900">
                Terms
              </Link>
            </li>
            <li>
              <Link href="/privacy" className="text-neutral-700 hover:text-neutral-900">
                Privacy
              </Link>
            </li>
            <li>
              <Link href="/security" className="text-neutral-700 hover:text-neutral-900">
                Security
              </Link>
            </li>
            <li>
              <Link href="/ai-instructions" className="text-neutral-700 hover:text-neutral-900">
                AI instructions
              </Link>
            </li>
            <li>
              <CookieSettingsLink />
            </li>
            <li>
              <Link href="/legal/kloner-vercel-eula" className="text-neutral-700 hover:text-neutral-900">
                EULA
              </Link>
            </li>
          </ul>
        </nav>

        <div className="mt-8 grid gap-4 md:gap-10 md:grid-cols-5 text-sm">
          {FOOTER_SECTIONS.map((sec) => (
            <FooterSection key={sec.title} title={sec.title} items={sec.items} note={sec.note} />
          ))}
        </div>

        {/* Crawlable internal links for SEO, styled to match the footer */}
        {showSeoLinks ? <SeoInternalLinks variant="footer" /> : null}

        {/* Directory listings: reciprocal links keep our free directory listings live. Keep these dofollow links on the homepage. */}
        <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-500">
          <span>Listed on</span>
          <a href="https://twelve.tools" target="_blank" rel="noopener noreferrer" className="hover:text-neutral-800">
            Twelve Tools
          </a>
          <a href="https://launched.tools" target="_blank" rel="noopener noreferrer" className="hover:text-neutral-800">
            Launched
          </a>
          <a href="https://launchtory.com" target="_blank" rel="noopener noreferrer" className="hover:text-neutral-800">
            Launchtory
          </a>
          <a href="https://saascubes.com" target="_blank" rel="noopener noreferrer" className="hover:text-neutral-800">
            SaaS Cubes
          </a>
          <a href="https://www.showmysites.com/" target="_blank" rel="noopener noreferrer" className="hover:text-neutral-800">
            ShowMySites
          </a>
        </div>

        <div className="mt-8 md:mt-10 text-xs text-neutral-500">
          © {new Date().getFullYear()} Kloner, Inc. All rights reserved.
        </div>
      </div>
    </footer>
  );
}

function FooterSection({
  title,
  items,
  note,
}: {
  title: string;
  items: LinkItem[];
  note?: { atIndex: number; text: string };
}) {
  const id = `footer-${slugify(title)}`;

  return (
    <div className="border-b border-neutral-200/70 py-3 last:border-b-0 md:border-none md:py-0">
      {/* <details> is crawlable and works without JS. Keep open on desktop via CSS. */}
      <details className="group md:open" open>
        <summary
          className="
            list-none cursor-pointer select-none
            w-full md:w-auto flex items-center justify-between gap-3
            md:mb-3 py-3 md:py-0
            text-neutral-800 md:text-neutral-700
          "
          aria-controls={id}
        >
          <span className="text-base md:text-[inherit]">{title}</span>

          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5 md:hidden transition-transform group-open:rotate-180"
            stroke="currentColor"
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </summary>

        <div id={id} className="md:block">
          <ul className="space-y-3 pb-2 md:pb-0">
            {items.map((item, i) => (
              <li key={`${item.label}-${item.href}`} className="flex items-start gap-2">
                <Chevron />
                <FooterLink item={item} />
                {note && note.atIndex === i ? (
                  <span className="ml-2 text-[11px] md:text-[11px] text-[#f1ba7b] whitespace-nowrap">
                    [{note.text}]
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </details>
    </div>
  );
}

function Chevron() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="mt-[2px] h-4 w-4 text-[#f1ba7b] shrink-0"
      stroke="currentColor"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 12h12" />
      <path d="M12 6l6 6-6 6" />
    </svg>
  );
}
