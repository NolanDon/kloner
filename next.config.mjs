import path from "path";

const isDevelopment = process.env.NODE_ENV === "development";

// Security headers (SEC-2026-12-05-14): mirror Moqup's set. The CSP is
// deliberately shaped around how the editor actually works:
// - frame-src allows any https: origin because the editor preview iframe
//   loads the user's own deployed site (arbitrary Vercel/custom domains).
//   Restricting frame-src would break every preview.
// - connect-src allows wss: because the WebContainer HMR check opens a
//   websocket to the preview host (also arbitrary). Without it the editor
//   cannot tell whether the preview dev server is up.
// - connect-src includes the Fly backend (tracksite-hub.fly.dev) and the
//   Firebase origins the client talks to directly.
// - No COEP: strict COEP blocks cross-origin preview iframes (see the
//   existing comment on the dashboard COOP entry).
const cspHeader = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' ${isDevelopment ? "'unsafe-eval' " : ""}https://accounts.google.com https://www.gstatic.com https://apis.google.com https://www.googletagmanager.com`,
    "style-src 'self' 'unsafe-inline'",
    "style-src-elem 'self' 'unsafe-inline' https://accounts.google.com https://www.gstatic.com",
    "img-src 'self' data: blob: https:",
    `connect-src 'self' wss: ${isDevelopment ? "ws: " : ""}https://tracksite-hub.fly.dev https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://accounts.google.com https://www.google-analytics.com https://www.google.com https://firestore.googleapis.com https://firebasestorage.googleapis.com https://api-js.mixpanel.com`,
    "media-src 'self' blob: https://storage.googleapis.com https://firebasestorage.googleapis.com",
    "frame-src 'self' https:",
    "font-src 'self' data:",
    // Monaco workers are bundled same-origin (board 373); workers may
    // only ever load from our own origin, never a CDN.
    "worker-src 'self'",
].join("; ");

/** @type {import('next').NextConfig} */
const nextConfig = {
    outputFileTracingRoot: path.resolve("."),
    // Card 371: let proxy.ts own trailing-slash redirects so
    // /blog/app/sitemap.ts/ goes straight to /sitemap.xml in one hop
    // instead of first 308ing to the non-slash path. Proxy strips the
    // trailing slash for every other path, matching prior behavior.
    skipTrailingSlashRedirect: true,
    images: {
        qualities: [70, 75, 82],
        formats: ['image/avif', 'image/webp'],
        deviceSizes: [640, 750, 828, 1080, 1200, 1440, 1920],
        imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
        remotePatterns: [
            {
                protocol: "https",
                hostname: "firebasestorage.googleapis.com",
                pathname: "/v0/b/**",
            },
            {
                protocol: "https",
                hostname: "preview.vercel.app",
            },
        ],
    },
    // Wave 1 Firebase move: these three GET routes run in Cloud Functions
    // (klonerWave1, tracksitechanges-5743f). beforeFiles so the rewrite
    // wins over the filesystem route, which stays in the repo as the
    // rollback path: delete this block and redeploy to revert. Same
    // origin, so session and ab_scope cookies behave exactly as today
    // and no CSP change is needed.
    async rewrites() {
        const fn = "https://us-central1-tracksitechanges-5743f.cloudfunctions.net/klonerWave1";
        return {
            beforeFiles: [
                { source: "/api/v1/app-embeddings/jobs/:jobId", destination: `${fn}/api/v1/app-embeddings/jobs/:jobId` },
                { source: "/api/app-builder/:appId/scope", destination: `${fn}/api/app-builder/:appId/scope` },
                { source: "/api/app-builder/:appId/files", destination: `${fn}/api/app-builder/:appId/files` },
                // Wave 2 cheap 404s (Dec 18, 2026): none of these paths has
                // a route in this repo (checked main 4720f8e: no
                // app/api/private/send-campaign, send-automation,
                // app/api/ai, app/api/journey, and app/api/cron holds only
                // daily-url-scan-report). Callers hitting them paid full
                // Next 404 rendering on Vercel: 26.9s + 21.1s + 11.4s +
                // 5.8s + 8.33s + 2.17s in the Dec 18 measurements.
                // klonerWave1 already answers unknown paths with a plain
                // 404 JSON and no auth check, so the caller sees the same
                // 404 outcome at zero Vercel CPU. If one of these ever
                // becomes a real Kloner route, delete its line here in
                // the same change or the rewrite will shadow it.
                { source: "/api/private/send-campaign", destination: `${fn}/api/private/send-campaign` },
                { source: "/api/private/send-automation", destination: `${fn}/api/private/send-automation` },
                { source: "/api/ai/klon-webhook", destination: `${fn}/api/ai/klon-webhook` },
                { source: "/api/journey/:id", destination: `${fn}/api/journey/:id` },
                { source: "/api/cron/sync-social-posts", destination: `${fn}/api/cron/sync-social-posts` },
                { source: "/api/cron/analytics-refresh", destination: `${fn}/api/cron/analytics-refresh` },
                // Wave 2 bundle B (Dec 18, 2026): vercel/status and
                // legal/acceptance ported to klonerWave1, dark deployed
                // and smoke tested (anonymous status 200, legal no-auth
                // 401) before this switch. Same origin keeps session
                // and csrf cookies working. Rollback: delete these two
                // lines, Vercel routes stay in the repo.
                { source: "/api/vercel/status", destination: `${fn}/api/vercel/status` },
                { source: "/api/legal/acceptance", destination: `${fn}/api/legal/acceptance` },
                // Wave 3 cheap 404s (Dec 18, 2026): /api/viral,
                // /api/kloner/pipeline/stream, and /api/chat have no
                // route in this repo in any layout and no caller in
                // code; real support chat is /api/support/chat. They
                // paid full Next 404 rendering: 8.8s/5, 5.4s/1, 1.6s/2
                // in the 15:33 CST hour. Same cheap 404 JSON from
                // klonerWave1 as Bundle A. Delete a line here if that
                // path ever becomes a real route.
                { source: "/api/viral", destination: `${fn}/api/viral` },
                { source: "/api/kloner/pipeline/stream", destination: `${fn}/api/kloner/pipeline/stream` },
                { source: "/api/chat", destination: `${fn}/api/chat` },
                // Wave 5 Tier A (Dec 18, 2026): auth/csrf and the
                // disabled send-first-url-email stub, ported to
                // klonerWave1, no new secrets. Same-origin rewrite
                // keeps __session/csrf cookies exact. Rollback:
                // delete these two lines and redeploy.
                // Country proof (Dec 18): x-vercel-ip-country is stripped
                // on external rewrite (echo returned null), so per-country
                // has rules carry it in the internal path segment instead.
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "US" }], destination: `${fn}/__kloner_country_echo/US` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "CA" }], destination: `${fn}/__kloner_country_echo/CA` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "AR" }], destination: `${fn}/__kloner_country_echo/AR` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "GB" }], destination: `${fn}/__kloner_country_echo/GB` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "AU" }], destination: `${fn}/__kloner_country_echo/AU` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "SG" }], destination: `${fn}/__kloner_country_echo/SG` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "UA" }], destination: `${fn}/__kloner_country_echo/UA` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "BE" }], destination: `${fn}/__kloner_country_echo/BE` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "IN" }], destination: `${fn}/__kloner_country_echo/IN` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "NZ" }], destination: `${fn}/__kloner_country_echo/NZ` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "MA" }], destination: `${fn}/__kloner_country_echo/MA` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "PG" }], destination: `${fn}/__kloner_country_echo/PG` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "NL" }], destination: `${fn}/__kloner_country_echo/NL` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "BR" }], destination: `${fn}/__kloner_country_echo/BR` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "PH" }], destination: `${fn}/__kloner_country_echo/PH` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "KR" }], destination: `${fn}/__kloner_country_echo/KR` },
                { source: "/api/__kloner_country_echo", has: [{ type: "header", key: "x-vercel-ip-country", value: "IE" }], destination: `${fn}/__kloner_country_echo/IE` },
                // Billing tier + ai-edit + auth/session switch (fire only
                // after dark tests pass and CA echo is proven; one bulked
                // card). Country has rules first, generic tier last.
                // Rollback: delete these 22 lines.
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "US" }], destination: `${fn}/__kloner_tier/US` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "CA" }], destination: `${fn}/__kloner_tier/CA` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "AR" }], destination: `${fn}/__kloner_tier/AR` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "GB" }], destination: `${fn}/__kloner_tier/GB` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "AU" }], destination: `${fn}/__kloner_tier/AU` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "SG" }], destination: `${fn}/__kloner_tier/SG` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "UA" }], destination: `${fn}/__kloner_tier/UA` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "BE" }], destination: `${fn}/__kloner_tier/BE` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "IN" }], destination: `${fn}/__kloner_tier/IN` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "NZ" }], destination: `${fn}/__kloner_tier/NZ` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "MA" }], destination: `${fn}/__kloner_tier/MA` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "PG" }], destination: `${fn}/__kloner_tier/PG` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "NL" }], destination: `${fn}/__kloner_tier/NL` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "BR" }], destination: `${fn}/__kloner_tier/BR` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "PH" }], destination: `${fn}/__kloner_tier/PH` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "KR" }], destination: `${fn}/__kloner_tier/KR` },
                { source: "/api/billing/tier", has: [{ type: "header", key: "x-vercel-ip-country", value: "IE" }], destination: `${fn}/__kloner_tier/IE` },
                { source: "/api/billing/tier", destination: `${fn}/api/billing/tier` },
                { source: "/api/ai-edit", destination: `${fn}/api/ai-edit` },
                { source: "/api/auth/session", destination: `${fn}/api/auth/session` },
                { source: "/api/private/send-welcome-email", destination: `${fn}/api/private/send-welcome-email` },
                { source: "/api/private/send-signup-alert", destination: `${fn}/api/private/send-signup-alert` },
                { source: "/api/auth/csrf", destination: `${fn}/api/auth/csrf` },
                { source: "/api/private/send-first-url-email", destination: `${fn}/api/private/send-first-url-email` },
                // Editor wave 6 (Dec 18, 2026): app-builder CRUD and
                // preview polling/proxy ported to klonerWave1, dark
                // deployed and smoke tested direct before this switch,
                // then live signed-in editor test (rename, archive,
                // settings, palette, chat save, restore keep, preview
                // inspect/restart/probe, deploy paywall trial check).
                // Rollback: delete these lines and redeploy. Gated
                // paths (fly-machine-status, webcontainer-status,
                // webcontainer-delete, ai-edit) get no line until
                // their secrets are placed and wired.
                { source: "/api/app-builder/:appId/archive", destination: `${fn}/api/app-builder/:appId/archive` },
                { source: "/api/app-builder/:appId/rename", destination: `${fn}/api/app-builder/:appId/rename` },
                { source: "/api/app-builder/:appId/settings", destination: `${fn}/api/app-builder/:appId/settings` },
                { source: "/api/app-builder/:appId/palette-change", destination: `${fn}/api/app-builder/:appId/palette-change` },
                { source: "/api/app-builder/:appId/deploy-paywall", destination: `${fn}/api/app-builder/:appId/deploy-paywall` },
                { source: "/api/app-builder/:appId/ai-chat", destination: `${fn}/api/app-builder/:appId/ai-chat` },
                { source: "/api/app-builder/:appId/restore-points/:restoreId/keep", destination: `${fn}/api/app-builder/:appId/restore-points/:restoreId/keep` },
                { source: "/api/app-builder/:appId/preview/restart", destination: `${fn}/api/app-builder/:appId/preview/restart` },
                { source: "/api/previews/inspect", destination: `${fn}/api/previews/inspect` },
                { source: "/api/previews/restart", destination: `${fn}/api/previews/restart` },
                { source: "/api/v1/preview/:code/restart", destination: `${fn}/api/v1/preview/:code/restart` },
                { source: "/api/webcontainer-probe", destination: `${fn}/api/webcontainer-probe` },
                { source: "/api/webcontainer-runtime-evidence", destination: `${fn}/api/webcontainer-runtime-evidence` },
                // Wave 7a safe no-secret bundle (Dec 19, 2026):
                // gallery, notifications, profile, user-renders,
                // app-builder/delete and admin reads ported to
                // klonerWave1 (Firestore/Storage ADC only), dark
                // deployed and smoke tested direct before this switch.
                // Credits, extension/me and observability ingest stay
                // on Vercel until billing-tier and Slack-alert proof;
                // /api/me and /api/admin/users stay (Stripe/Vercel
                // deps + account delete). Rollback: delete these
                // lines and redeploy, Vercel routes stay in the repo.
                { source: "/api/gallery/approved", destination: `${fn}/api/gallery/approved` },
                { source: "/api/gallery/list", destination: `${fn}/api/gallery/list` },
                { source: "/api/gallery/check-shared", destination: `${fn}/api/gallery/check-shared` },
                { source: "/api/gallery/remix", destination: `${fn}/api/gallery/remix` },
                { source: "/api/gallery/share", destination: `${fn}/api/gallery/share` },
                { source: "/api/gallery/toggle-like", destination: `${fn}/api/gallery/toggle-like` },
                { source: "/api/gallery/track-view", destination: `${fn}/api/gallery/track-view` },
                { source: "/api/notifications/prefs", destination: `${fn}/api/notifications/prefs` },
                { source: "/api/profile/agent-language", destination: `${fn}/api/profile/agent-language` },
                { source: "/api/user-renders", destination: `${fn}/api/user-renders` },
                { source: "/api/user-renders/:renderId/archive", destination: `${fn}/api/user-renders/:renderId/archive` },
                { source: "/api/user-render/delete", destination: `${fn}/api/user-render/delete` },
                { source: "/api/app-builder/delete", destination: `${fn}/api/app-builder/delete` },
                { source: "/api/admin/gallery/list", destination: `${fn}/api/admin/gallery/list` },
                { source: "/api/admin/gallery/get", destination: `${fn}/api/admin/gallery/get` },
                { source: "/api/admin/renders", destination: `${fn}/api/admin/renders` },
                { source: "/api/admin/user-lookup", destination: `${fn}/api/admin/user-lookup` },
                { source: "/api/admin/url-scan-reports", destination: `${fn}/api/admin/url-scan-reports` },
                { source: "/api/admin/observability/events", destination: `${fn}/api/admin/observability/events` },
                { source: "/api/admin/abuse-blocklist", destination: `${fn}/api/admin/abuse-blocklist` },
                // Wave 7a prod-only dead paths: env-check x2 are
                // internal-key diagnostics with no caller in code,
                // dev-reset is IS_DEV-gated in the client and 403s in
                // production. Cheap 404 JSON in prod, local dev keeps
                // the real routes. Support threads NOT retired: the
                // admin support-inbox UI still calls them.
                ...(isDevelopment ? [] : [
                    { source: "/api/internal/env-check", destination: `${fn}/api/internal/env-check` },
                    { source: "/api/private/env-check", destination: `${fn}/api/private/env-check` },
                    { source: "/api/billing/dev-reset-stripe-customer", destination: `${fn}/api/billing/dev-reset-stripe-customer` },
                ]),
            ],
            // Wave 4 cheap 404s (Dec 18, 2026): fallback rewrites run
            // only after filesystem and dynamic routes, so this catches
            // unknown /api paths only and can never shadow a real route,
            // present or future. Waves 2 and 3 showed unknown API paths
            // (wrong-domain callers) paying full Next 404 rendering,
            // seconds per call; this makes the next such path cheap on
            // day one instead of after a measurement round. Caller still
            // gets a 404, body is the klonerWave1 plain JSON instead of
            // Next HTML, same as the named dead paths above. Non-API
            // 404 pages are untouched on purpose. Rollback: delete this
            // fallback block and redeploy.
            fallback: [
                { source: "/api/:path*", destination: `${fn}/api/:path*` },
            ],
        };
    },
    async headers() {
        return [
            {
                // Keep COOP for popup behavior on dashboard routes.
                // Do not force COEP here; strict COEP blocks cross-origin preview iframes
                // (including redirects) in Safari and other strict browsers.
                source: '/dashboard/:path*',
                headers: [
                    // Allow OAuth popups (e.g. Google sign-in) while keeping COOP enabled.
                    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
                ],
            },
            {
                // SEC-2026-12-05-14: the headers Moqup already ships. X-Frame-Options
                // DENY is safe here: every editor preview iframe loads an external
                // preview URL or srcDoc content, never another kloner.app page.
                source: '/(.*)',
                headers: [
                    { key: 'Content-Security-Policy', value: cspHeader },
                    { key: 'X-Frame-Options', value: 'DENY' },
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(self)' },
                ],
            },
        ];
    },
    async redirects() {
        return [
            // Common URL guesses that 404 today (board 362): /price and
            // /login are canonical, people type these instead.
            // Wave 7a: /dashboard and /settings were redirect-only
            // server pages; config redirects (307, same as the page
            // redirect(), query string preserved) cost no CPU. Pages
            // stay in the repo as rollback.
            { source: '/dashboard', destination: '/dashboard/view', permanent: false },
            { source: '/settings', destination: '/dashboard/settings', permanent: false },
            { source: '/pricing', destination: '/price', permanent: true },
            { source: '/signup', destination: '/login', permanent: false },
            { source: '/register', destination: '/login', permanent: false },
            {
                source: '/:path*',
                has: [{ type: 'host', value: 'www.kloner.app' }],
                destination: 'https://kloner.app/:path*',
                permanent: true,
            },
            { source: '/blog/how-to-clone-apps', destination: '/blog/clone-web-app-ui', permanent: true },
            { source: '/blog/website-clone', destination: '/blog/how-to-clone-a-website', permanent: true },
            { source: '/blog/clone-site', destination: '/blog/how-to-clone-a-website', permanent: true },
            { source: '/blog/ai-website-cloning-to-production', destination: '/blog/how-to-clone-a-website', permanent: true },
            { source: '/blog/productionizing-ai-clones-fast', destination: '/blog/how-to-clone-a-website', permanent: true },
            { source: '/blog/market-hypotheses-with-cloned-demos', destination: '/blog/clone-website-for-mvp', permanent: true },
            { source: '/blog/validate-a-market-with-a-fast-mvp', destination: '/blog/clone-website-for-mvp', permanent: true },
            { source: '/blog/best-website-builder-for-small-business', destination: '/blog/best-ai-website-builder-for-cloning', permanent: true },

            {
                source: '/tools',
                destination: '/',
                permanent: true,
            },
            {
                source: '/website-cloner',
                destination: '/',
                permanent: true,
            },
            {
                source: '/tools/mla-citation-generator',
                destination: '/',
                permanent: true,
            },
            {
                source: '/tools/phone-number-generator',
                destination: '/',
                permanent: true,
            },
            {
                source: '/tools/anagram-generator',
                destination: '/',
                permanent: true,
            },
            {
                source: '/blog/website-cloner',
                destination: '/',
                permanent: true,
            },
            {
                source: '/blog/clone-wordpress-site',
                destination: '/blog/clone-wordpress-website',
                permanent: true,
            },
            {
                source: '/blog/wordpress-site-duplicator',
                destination: '/blog/clone-wordpress-website',
                permanent: true,
            },
            {
                source: '/blog/clone-wordpress-theme-from-url',
                destination: '/blog/clone-wordpress-website',
                permanent: true,
            },
            {
                source: '/blog/clone-website-to-html-css',
                destination: '/blog/clone-website-to-html',
                permanent: true,
            },
            {
                source: '/blog/site-copier',
                destination: '/blog/website-copier-online',
                permanent: true,
            },
            {
                source: '/blog/website-copier',
                destination: '/blog/website-copier-online',
                permanent: true,
            },
            {
                source: '/blog/website-cloning-guide',
                destination: '/blog/how-to-clone-a-website',
                permanent: true,
            },
            {
                source: '/blog/website-downloader',
                destination: '/blog/website-cloner-vs-website-downloader',
                permanent: true,
            },
            {
                source: '/blog/app/sitemap.ts',
                destination: '/sitemap.xml',
                permanent: true,
            },
            {
                source: '/blog/app/sitemap.ts/',
                destination: '/sitemap.xml',
                permanent: true,
            },
        ];
    },
    webpack: (config, { isServer }) => {
        // Polling keeps Fast Refresh reliable when the repo is mounted through WSL.
        config.watchOptions = {
            ...config.watchOptions,
            poll: 1000,
            aggregateTimeout: 200,
        };
        if (isServer) {
            // Keep server chunks under the default `chunks/` folder.
            // Setting this to `[id].js` causes the server webpack runtime to
            // `require("./<id>.js")` while Next still emits chunks under `chunks/`,
            // which can crash builds with MODULE_NOT_FOUND.
            config.output.chunkFilename = 'chunks/[id].js';
        }

        return config;
    },
};

export default nextConfig;

