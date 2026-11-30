# 08 Security

> Security model, trust boundaries, secret handling, and safety controls for this quickstart.

## Trust Boundaries

- Browser is untrusted and never receives `NEXT_AGORA_APP_CERTIFICATE`.
- Next.js server routes hold credentials and mint scoped, expiring tokens.
- Agora cloud executes managed agent pipeline using server-issued credentials.

## Member Sign-in (devself)

- The whole app is behind sign-in (`app/page.tsx`); the twin and voice-agent routes call `requireSession` first and answer `401` without a session. `/api/health`, `/api/chat/completions` (Agora's cloud calls it) and `/api/food/barcode` (PR #39) stay open.
- `POST /api/auth/signin` checks the code with devself `GET /whoami`. The cookie `mosaico_session` holds only a random 32-byte id (httpOnly, SameSite=Strict, Secure over https, 7 days). The member's name and code stay in server memory (`lib/auth/session.ts`), and a restart signs everyone out.
- The member code must never reach a response body, a cookie value, a URL, a log line, Agora or the device. Sign-in logs outcomes only.
- Team by voice: when a spoken turn (the call, or the device linked to a member) asks about their team, `codeFor(member)` borrows the code from that member's live session in memory to read devself `/me` and `/events`. It is never written to disk, the device link or the prompt; with no live session the agent says to sign in. Whoever taps the device hears the linked member's projects and events, the same as their diet. Teammates write that text, so it is marked as data in the prompt and a turn that carried it takes no action (no log, budget or undo), whatever the model asks for. It goes to the model like the rest of the context, so it leaves the Mac through `/v1/ask`.
- devself locks this server's address for 15 minutes at 8 wrong codes, and every member shares that address. devself's count never decays: it resets only on a successful sign-in from the address, or when a lock expires. `lib/auth/signin.ts` mirrors that count (on `globalThis`, so a hot reload keeps it) and refuses before devself is called:
  - in total, once 7 wrong codes have been counted since the last devself success or lock expiry; waiting doesn't help, and a process restart is the escape hatch;
  - per browser (the anonymous `mosaico_client` cookie), at 5 wrong codes in 15 minutes.
  Only devself's `401` counts as wrong. After devself answers `429`, nothing is sent to it until its `Retry-After` has passed, and then the count resets. The admin token is refused (`403`) but counts as a success for devself.
- Sign-in and sign-out refuse cross-site requests (`Origin` of another host, or `Sec-Fetch-Site` other than same-origin or none), and sign-in requires `Content-Type: application/json`, so a page a member visits can't spend the shared budget or sign them out.
- The session cookie's `Secure` flag follows `NODE_ENV === 'production'`, not request headers.
- The mock code (`mock-member-code`) works only with `MOSAICO_MOCK=1`, an empty `DEVSELF_URL`, and a request to the loopback address (`localhost`, `127.0.0.1`, `::1`). `next dev` listens on all interfaces, so the shared network can't use it.
- Each attempt is counted as wrong while devself checks it, and the count is given back if devself accepts the code, so codes sent at the same moment can't get past the limits together.
- Known limits: a member removed in devself stays signed in until their session ends (7 days) or the server restarts. The 7-in-total limit is shared and doesn't decay, so 7 wrong codes with no successful sign-in in between pause sign-in for everyone until a restart; that is the price of never tripping devself's lockout. Sessions live in one process. `POST /api/invite-agent` and `POST /api/stop-conversation` check for a session, not which member owns the agent.

## Device Reply Audio (no session)

- `GET /api/device/audio/<id>.wav` is the one route a request without a session can read: the device fetches the agent's spoken reply from it and can't sign in. A 128-bit random id and a 5-minute expiry protect it. At most 20 replies are kept in memory, 3 MB each. Uploading (`POST /api/device/audio`) needs a session.
- The device's own web UI has no login, so nothing sent to it carries a secret: only the reply's URL.

## Strava Tokens

- Access and refresh tokens are stored server-side (`strava_links` in `MOSAICO_DATA_DIR/mosaico.db`), keyed by member. No route returns them. The client secret is used only in server-to-Strava calls.
- `GET /api/strava/callback` has no session check, because Strava's redirect doesn't carry the SameSite=Strict cookie. It accepts only a single-use, 10-minute `state` created by that member's `connect`.

## Secret Handling Rules

- Keep `NEXT_AGORA_APP_CERTIFICATE` server-side only.
- Do not expose BYOK provider API keys to client bundles.
- Store secrets in `.env.local` for dev and deployment secret store in Vercel.
- `env.local.example` documents expected keys without real values.

## Token Security Model

- Tokens expire (default 1 hour).
- Token endpoint allows caller-provided UID/channel but still uses server secret signing.
- Renewal flow requests new RTC/RTM tokens near expiry.
- RTM capability is required and intentionally embedded by `buildTokenWithRtm`.

## Input Validation and Failure Handling

- Route handlers validate required fields and env availability.
- Errors return structured JSON with bounded detail.
- Stop route treats already-stopping/not-found agent as idempotent success.

## Agent Behavior Safety

- Prompt includes explicit honesty and non-hallucination policy for product claims.
- Agent failure message is constrained (`Please wait a moment.`) for degraded-path behavior.

## Operational Security Practices

- Run `pnpm run verify` before release changes.
- Avoid logging secrets; current logs are operational and should remain non-secret.
- Use least-privilege project bindings when managing Agora environments.

## Known Limits

- This quickstart is a sample app; it does not implement user auth/tenant isolation.
- If productionizing, add authenticated route access and per-user authorization checks.

## Security Review Checklist

1. Confirm `NEXT_AGORA_APP_CERTIFICATE` is never referenced in client files.
2. Confirm token minting still uses server route only.
3. Confirm route error payloads do not leak secrets.
4. Confirm BYOK keys are optional and remain server-side.
5. Confirm docs do not instruct users to expose secrets in public config.

## Threat Notes for This Sample

- Token misuse risk is bounded by token expiry but still requires secure key custody.
- Public start/stop endpoints are unauthenticated in sample form; production needs auth.
- RTM message payloads are parsed defensively but should be treated as untrusted input.

## Hardening Steps for Productionization

- Add authenticated identity and authorization to all mutation routes.
- Scope agent start permissions per user/session ownership.
- Add rate limiting for token and invite endpoints.
- Add request tracing IDs for security incident investigation.
- Add environment-specific secret rotation policy and monitoring.

## Deployment Secret Checklist (Vercel)

- `NEXT_PUBLIC_AGORA_APP_ID` set for all required environments.
- `NEXT_AGORA_APP_CERTIFICATE` set as server-side secret only.
- Optional BYOK keys set only when related provider block is enabled.
- Preview environments use non-production credentials.

## Security-Relevant Files

- `app/api/generate-agora-token/route.ts`
- `app/api/invite-agent/route.ts`
- `app/api/stop-conversation/route.ts`
- `env.local.example`
- `README.md` environment section

## Audit Trigger Events

Re-audit security docs when any of these change:

- token issuance logic
- agent start/stop route authorization assumptions
- environment variable set or naming
- provider integration path (default vs BYOK)

## Related Deep Dives

- [conversation_lifecycle.md](L2/conversation_lifecycle.md) — Token issuance and renewal sequence details.
- [transcript_pipeline.md](L2/transcript_pipeline.md) — RTM event surfaces and error propagation boundaries.
