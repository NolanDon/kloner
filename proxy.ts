// Card 371: /blog/app/sitemap.ts/ must go straight to /sitemap.xml in
// one hop. Next's built-in trailing-slash redirect fires before both
// next.config redirects and proxy, so the slash variant first 308ed to
// the non-slash path, then to /sitemap.xml. skipTrailingSlashRedirect
// (next.config.mjs) hands trailing-slash handling to this proxy, which
// special-cases the sitemap path and strips the trailing slash for
// every other path exactly as Next did. Matcher only fires on paths
// ending in "/", so normal traffic never runs this.
import { NextResponse, type NextRequest } from "next/server";
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname === "/blog/app/sitemap.ts/") {
    return NextResponse.redirect(new URL(`/sitemap.xml${search}`, request.url), 308);
  }
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return NextResponse.redirect(
      new URL(`${pathname.slice(0, -1)}${search}`, request.url),
      308,
    );
  }
  return NextResponse.next();
}
export const config = {
  matcher: ["/:path(.*/)"],
};
