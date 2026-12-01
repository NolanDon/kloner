# Debugging a Kloner error: Slack alert -> session replay -> code

When a Slack alert lands in #errors, you should be able to go from the
alert to what the user actually did to the exact code that broke, without
manually digging through Mixpanel. Every error/critical alert now carries
four things for that. The code that builds them lives in
`lib/observability.ts` (alert text), `lib/mixpanel.ts` (client-side ids),
and `app/api/_lib/route-guard.ts` (server-side alerts).

## The four fields on every alert

1. **Distinct ID** — the Mixpanel distinct_id. The frontend identifies
   Mixpanel with the Firebase uid (`components/MixpanelClient.tsx`), so the
   alert's User IS the distinct_id. Paste it into the Mixpanel Session
   Replay feed search (it searches by user ID) or the Users page.
2. **Replay** — a direct link to the user's session replay, in exactly the
   format the Mixpanel JS SDK returns from `get_session_replay_url()`
   (verified against mixpanel-js `src/recorder-manager.js`):
   `https://mixpanel.com/projects/replay-redirect?replay_id=<id>&distinct_id=<id>&token=<project token>`
   Click "Watch replay" on the alert. The token is the public project token
   (`NEXT_PUBLIC_MIXPANEL_TOKEN`), already shipped to every browser, so the
   link exposes nothing new.
3. **Req ID** — the correlation ID shared by the frontend, the backend and
   the alert. The client generates one per API call (`x-request-id`,
   `lib/mixpanel.ts` `createApiDebugHeaders`) and the backend route-guard
   adopts it; API error responses also return it as `reqId`. Grep the
   observability dashboard or the Vercel logs for it.
4. **Commit** — the deployed commit SHA (`VERCEL_GIT_COMMIT_SHA`) linked to
   that exact commit on GitHub, so the alert maps to the code that was
   actually running. The route is in the alert; the file is the route's
   handler under `app/api/...`.

## How the replay id gets to the server

The server never sees the browser's session recording on its own. The
client sends it two ways:

- On API calls, as the `x-mixpanel-replay-id` header (the current
  `$mp_replay_id`). `route-guard.ts` reads it and forwards it to the alert.
  The deploy flow (`components/AppBuilderEditor.tsx`) sends it; add
  `createApiDebugHeaders()` to any other API call whose failures you want
  linked to a replay.
- On frontend error reports, as `sessionReplayId` / `sessionReplayUrl` /
  `distinctId` in the ingest payload (`app/api/internal/observability/ingest`).

## When there is no replay link

A replay exists only when session recording was running for that user's
session. Recording is sampled: `NEXT_PUBLIC_MIXPANEL_RECORD_SESSIONS_PERCENT`
(0 = off). If the alert says "not captured for this session", it gives the
distinct_id and the time instead — search the Mixpanel Session Replay feed
by that user ID around that time. If replays are missing for everyone, check
the sampling env var first, and that the user did not opt out
(`lib/mixpanel.ts` `applyMixpanelPrivacyForUid`).

## Why an earlier check went wrong

In November 2026 a check concluded there were zero successful Vercel OAuth
callbacks in 7 days, which was wrong: the events being counted did not
capture the callback. Do not conclude "it never happened" from an event
count. The replay link and the request id on the alert are the primary
evidence; the event stream is secondary.
