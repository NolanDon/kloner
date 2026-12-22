"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

// The URL CTA is a client form that imports @/lib/firebase (auth). It sits
// below the fold twice on every blog post, so it does not need to be in the
// first bundle. next/dynamic with ssr: false is only allowed in a Client
// Component, so this tiny wrapper owns the lazy import; the blog page itself
// stays a Server Component and the article stays server-rendered for SEO.
//
// Speed (Dec 21, 2026): dynamic() alone still preloads and runs the CTA
// chunk on page load, which ran initializeAuth and pulled the Google auth
// chain (api.js 6.3 KiB + gapi_iframes 35.0 KiB) onto public blog pages.
// The CTA now loads only when its placeholder nears the viewport, so a
// reader who never scrolls to it never downloads Firebase at all.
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
  const placeholderRef = useRef<HTMLDivElement | null>(null);
  const [shouldLoad, setShouldLoad] = useState(false);

  useEffect(() => {
    if (shouldLoad) return;
    const node = placeholderRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setShouldLoad(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [shouldLoad]);

  if (!shouldLoad) {
    return (
      <div
        ref={placeholderRef}
        className="h-40 rounded-2xl border border-neutral-200 bg-white"
        aria-hidden
      />
    );
  }
  return <BlogUrlCta title={title} description={description} />;
}
