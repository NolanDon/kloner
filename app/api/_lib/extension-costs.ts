// app/api/_lib/extension-costs.ts
//
// Shared cost constants for the Kloner Chrome extension API.
//
// This lives in _lib, not in a route.ts file: Next.js route modules may
// only export handlers and known route config (runtime, dynamic, ...).
// Any other export breaks the generated route types (Next 16 rejects it:
// "Type ... does not satisfy the constraint '{ [x: string]: never; }'"),
// which failed the Vercel build at "Running TypeScript".

/** Credits charged for one extension scan. Mirrors the preview cost in
 *  app/api/_lib/credits-server.ts creditCost("preview") = 15. The charge
 *  itself is applied server-side in POST /api/extension/scans. */
export const EXTENSION_SCAN_PREVIEW_COST = 15;
