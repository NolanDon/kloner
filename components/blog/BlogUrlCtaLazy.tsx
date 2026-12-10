"use client";

import dynamic from "next/dynamic";

// The URL CTA is a client form that imports @/lib/firebase (auth). It sits
// below the fold twice on every blog post, so it does not need to be in the
// first bundle. next/dynamic with ssr: false is only allowed in a Client
// Component, so this tiny wrapper owns the lazy import; the blog page itself
// stays a Server Component and the article stays server-rendered for SEO.
const BlogUrlCta = dynamic(() => import("@/components/blog/BlogUrlCta"), {
  ssr: false,
  loading: () => (
    <div className="h-40 rounded-2xl border border-neutral-200 bg-white" aria-hidden />
  ),
});

export default function BlogUrlCtaLazy({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return <BlogUrlCta title={title} description={description} />;
}
