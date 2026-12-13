import type { MetadataRoute } from "next";
import { getAllBlogPosts, getBlogIndexUrl, getBlogPostUrl, getSiteUrl } from "@/lib/blog";

export default function sitemap(): MetadataRoute.Sitemap {
  const site = getSiteUrl();
  const updated = new Date("2026-12-12");

  const staticRoutes: MetadataRoute.Sitemap = [
    { url: `${site}/`, lastModified: updated, priority: 1.0 },
    { url: `${site}/about`, lastModified: updated, priority: 0.8 },
    { url: `${site}/price`, lastModified: updated, priority: 0.8 },
    { url: `${site}/community-builds`, lastModified: updated, priority: 0.8 },
    { url: `${site}/compare`, lastModified: updated, priority: 0.6 },
    { url: `${site}/contact`, lastModified: updated, priority: 0.6 },
    { url: `${site}/partners`, lastModified: updated, priority: 0.5 },
    { url: `${site}/privacy`, lastModified: updated, priority: 0.5 },
    { url: `${site}/terms`, lastModified: updated, priority: 0.5 },
    { url: `${site}/security`, priority: 0.5 },
    { url: `${site}/ai-instructions`, priority: 0.5 },
    { url: `${site}/legal/copyright`, lastModified: updated, priority: 0.5 },
    { url: `${site}/legal/kloner-vercel-eula`, lastModified: updated, priority: 0.5 },
    { url: `${site}/integrations/vercel`, lastModified: updated, priority: 0.6 },
    { url: `${site}/integrations/vercel/docs`, lastModified: updated, priority: 0.5 },
    { url: `${site}/integrations/vercel/support`, lastModified: updated, priority: 0.5 },
    { url: `${site}/topup`, lastModified: updated, priority: 0.5 },
    { url: getBlogIndexUrl(), lastModified: updated, priority: 0.7 },
  ];

  const blogRoutes: MetadataRoute.Sitemap = getAllBlogPosts().map((p) => ({
    url: getBlogPostUrl(p.slug),
    lastModified: new Date(p.updatedAt || p.publishedAt),
    priority: 0.7,
  }));

  return [...staticRoutes, ...blogRoutes];
}
