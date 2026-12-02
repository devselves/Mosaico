# 06 Interfaces

> Contracts at repo boundaries: API routes, env vars, runtime events, and shared TypeScript payloads.

## HTTP Route Contracts

### `GET /api/generate-agora-token`

Query params:

- `uid` optional; invalid/zero resolves to random RTM-safe UID.
- `channel` optional; defaults to generated `ai-conversation-<ts>-<rand>`.

Success response:

```json
{ "token": "...", "uid": "1234", "channel": "ai-conversation-..." }
```

Failure response: `{ "error": string, "details"?: string }` with `500`.

### `POST /api/invite-agent`

Body (`ClientStartRequest`):

```json
{ "requester_id": "1234", "channel_name": "ai-conversation-..." }
```

Success (`AgentResponse`):

```json
{ "agent_id": "...", "create_ts": 1710000000, "state": "RUNNING" }
```

Validation failures return `400`; server failures return `500`.

### `POST /api/stop-conversation`

Body (`StopConversationRequest`): `{ "agent_id": "..." }`.

Responses:

- `{ "success": true }`
- `{ "success": true, "state": "already-stopping" }` for idempotent stop state
- `{ "error": string }` on failure

### `POST /api/auth/signin`, `POST /api/auth/signout`, `GET /api/auth/session`

- Sign in: `Content-Type: application/json` body `{ "code": string }` → `200 { "name" }` and the `mosaico_session` cookie. `403` for a cross-site request; `415` for another content type; `400` for a missing or blank code; `401` for a wrong code; `403` for the devself admin token; `429` with `Retry-After` when this app's limits (5 wrong per browser in 15 min; 7 in total since the last devself success or lock expiry) or devself's lockout apply; `502` when devself can't be reached; `503` when `DEVSELF_URL` isn't set (outside mock mode).
- Sign out: `200 { "ok": true }`; deletes the session and clears the cookie. `403` for a cross-site request.
- Session: `200 { "name" }` or `401`.
- `GET /api/twin`, `GET /api/generate-agora-token`, `POST /api/invite-agent` and `POST /api/stop-conversation` answer `401 { "error": "Sign in first." }` without a session.

### `GET /api/team/projects`, `GET /api/team/events`

Read from devself with the session's code (`/me`, `/events`).

- Projects: `200 { "projects": [{ "id", "title", "status", "deadline", "role", "kind" }] }`.
- Events: `200 { "events": [{ "date", "end", "time", "where", "title", "deadline", "href" }] }`, only those ending today or later, soonest first, at most 10.
- `401` without a session, or when devself no longer accepts the code (the session is then ended); `403` for a member not on the team; `429` with `Retry-After` passed from devself; `502` when devself fails; `503` when `DEVSELF_URL` isn't set outside mock mode. With `MOSAICO_MOCK=1` and no `DEVSELF_URL` they give fixed mock data.

### `GET|POST /api/device/<route>`

A members-only proxy to the device (docs/contracts.md section 4). `GET` `ping`, `state` (passes `?since=`), `capture/latest` (JPEG) and `voice/clip-<n>.wav`; `POST` `face`, `view`, `radar`, `verdict`, `clear`, `calibrate`, `capture` and `say` with a JSON body (16 KB max; an empty body is sent as `{}`). Only a numeric `?since=` is forwarded. Responses keep the device's status; their content type is passed only for JSON, JPEG and WAV or MP3 audio, else `application/octet-stream`, always with `nosniff`. A member can make the device play any URL with `say`, so the team is trusted with that.

- The device's status and body pass through.
- `401` without a session; `404` for any other route; `405` for the wrong method; `400` for a non-JSON body; `413` for a body over 16 KB; `502` when the device doesn't answer (2 s, 10 s for capture and files).
- With `MOSAICO_MOCK=1` or no `DEVICE_BASE_URL`: `state` and `ping` give mock data, posts give `204`, and captures and clips give `503`.

### `POST /api/device/audio`, `GET /api/device/audio/<id>.wav`

- Upload (member only): body `audio/wav` (also `audio/x-wav` or `audio/wave`; RIFF/WAVE, 3 MB max) → `200 { "id", "url", "sent" }`. When a device and `MOSAICO_LAN_URL` are set, the server sends the device `POST /api/lua/twin/say { url }` (`sent: true` if it accepted). `401` without a session; `415` for anything not WAV; `413` over 3 MB.
- Fetch: no session (the device can't sign in); the id is 128 random bits and expires after 5 minutes. `200 audio/wav`, otherwise `404`.

### `GET /api/twin`

A `TwinState`. With `DEVICE_BASE_URL` set and the device answering within 2 s it has `source: "device"`, normalised `device`, `face` and `environment`, `screen` (the device's own `view` and `showing_result`, when it reports them), the radar from the Mac's feed (`MOSAICO_RADAR_FILE`; empty while it is unset or the file is older than 15 s) and `verdict: null`. Otherwise it is the mock (`source: "mock"`, no `screen`). `401` without a session.

### `GET /api/health`

No input. Reports whether required config is present, never the values.

- `200` `{ "status": "ok", "checks": { "agoraAppId": true, "agoraAppCertificate": true }, "time": "..." }`
- `503` `{ "status": "misconfigured", "checks": { ... false ... }, "time": "..." }` when an Agora env var is missing

### `POST /api/scan`

Member only (`401` otherwise). The device captures, the processor reads it, the barcode is looked up (or the label's kcal is used), and the item goes in the member's food log when kcal per serving is known.

- `200 { "verdict", "entry"? }`. The verdict is also posted to the device and becomes the twin's `verdict` for that member.
- `503` unless `MOSAICO_MOCK=1` or `DEVICE_BASE_URL`, `PROCESSOR_URL` and `PROCESSOR_TOKEN` are all set.
- `502` when the capture, the photo or the processor fails.
- In mock mode it uses the mock product, logs it, and makes no network calls.

### Strava: `GET /api/strava/connect`, `GET /api/strava/callback`, `GET /api/strava/status`, `POST /api/strava/disconnect`

- `connect` (member only): `307` to Strava's authorize page with a single-use `state` (10 minutes). `503` without `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET`. In mock mode it links a mock athlete and returns to `/?strava=connected`.
- `callback` (no session; the `state` names the member): exchanges the code, stores the tokens, and answers a small page that returns to `/?strava=connected`, or to `denied`, `scope` (without `activity:read`), `expired` or `failed`.
- `status` (member only): `{ "configured", "connected", "athleteId"?, "linkedAt"? }`. It never returns a token.
- `disconnect` (member only; `403` cross-site): revokes access on Strava (best effort) and deletes the tokens.

### `GET /api/strava/activities`

Member only. `200 { "linked", "activities": [{ "id", "type", "start", "distanceM", "movingTimeS", "kcal"?, "polyline"? }], "fetchedAt", "cached", "stale"? }`, the last 30 days, newest first.

- `kcal` is Strava's `calories` when present, else `kilojoules` (about kcal for cycling); it's missing when Strava sends neither.
- The list is cached 15 minutes per member. When Strava is busy or failing, the last list is served with `stale: true`; with none cached, it's `503` (busy) or `502`.
- A member who isn't linked gets `linked: false` and no activities.

### `GET /api/diet?days=7|30`, `PUT /api/diet/budget`

- Progress (member only): `{ "budget", "days": [{ "date", "eaten", "burned" }], "today": { "date", "eaten", "burned", "remaining", "items" }, "strava": "linked" | "unlinked" | "unavailable" }`.
  - Days are Asia/Kuala_Lumpur dates, oldest first, ending today.
  - `remaining` = budget − eaten + burned, or `null` without a budget.
  - `400` unless `days` is 7 or 30.
- Budget (member only; `403` cross-site): `{ "dailyKcal": 500..6000 | null }` → `{ "budget" }`. `null` clears it.

### `GET /api/orbit`

Member only. `{ "places": [{ "id", "name", "lat", "lng", "visits", "notes": [{ "title", "count", "kcal" }] }], "heat": [[lat, lng, weight]], "routes": ["<encoded polyline>"] }`, from the member's own last 90 days of logged places and Strava routes (contract section 9). `visits` counts distinct days; `heat` weights run from 0 to 1.

### `GET /api/food/log`, `POST /api/food/log`

The session member's food log (docs/contracts.md section 6). `401` without a session.

- `GET ?days=N` (1 to 90, default 30) → `200 { "entries": [FoodLogEntry] }`, newest first, at most 500.
- `POST { food, servings?, kcal?, at?, place?, source? }` → `201 { "entry" }`.
  - `food` needs `name` and `source` (`openfoodfacts`, `label` or `manual`); other fields outside the contract are dropped.
  - `kcal` defaults to `servings × food.kcalPerServing`; without either, it's `400`.
  - `servings` defaults to 1 (above 0, at most 50); `at` is an ISO time (default now); `source` is `device` or `manual` (default `manual`); `place` is `{ name, lat?, lng? }`.
  - Anything invalid is `400` with a message.

### `GET /api/food/barcode/<code>`

Looks up a product on Open Food Facts (docs/contracts.md section 7) and returns a `FoodItem`:

- `200` `{ "barcode", "name", "brand"?, "kcalPerServing"?, "kcalPer100g"?, "servingSize"?, "source": "openfoodfacts" }`. kcal falls back to kJ ÷ 4.184; blank fields are omitted, never 0. Found products are cached for 24 h.
- Errors are `{ "error": string }`: `400` when the code isn't 8 to 14 digits; `404` for an unknown product (cached for 1 h); `503` with `Retry-After` past 90 lookups a minute or when Open Food Facts answers 429; `502` when it fails or times out (8 s).
- `X-Cache` is `miss`, `hit`, `mock`, or `none` on errors that never reached the cache.
- With `MOSAICO_MOCK=1` there are no network calls: the mock product's barcode returns it, and any other barcode is `404`.

### `POST /api/chat/completions`

Optional SSE proxy path (not default runtime path). Requires `NEXT_LLM_API_KEY` and `NEXT_LLM_URL` when used.

## Event/Data Interfaces

- RTM transcript/state/metrics/errors consumed through `AgoraVoiceAI` event emitter.
- Raw RTM `message` event parsed as fallback for `message.error` and `message.sal_status` payloads.
- `AGENT_METRICS` payloads displayed by `QuickstartPipelineMetrics`.

## Environment Contract

Required:

- `NEXT_PUBLIC_AGORA_APP_ID`
- `NEXT_AGORA_APP_CERTIFICATE`

This is the complete base `.env.local` contract. The optional BYOK route and provider snippets use additional variables only when a developer explicitly enables them.

## Test Coverage for Interfaces

- `scripts/verify-api-contracts.ts` asserts token generation, input validation, env failures, and SSE framing cases.

## Shared Client-Side Interfaces

From `types/conversation.ts` (high-use):

- `AgoraTokenData`: token bootstrap payload consumed by `LandingPage`.
- `AgoraRenewalTokens`: renewal callback result (`rtcToken`, `rtmToken`).
- `ConversationComponentProps`: runtime dependencies for in-call component.

## Interface Invariants

- Token payload must always include `token`, `uid`, `channel`.
- Invite route requires both `requester_id` and `channel_name`.
- Stop route requires `agent_id`; missing should never be tolerated silently.
- Token route should always return UID as string for downstream compatibility.

## Event Interface Notes

- Metrics stream entries are append-only in component state, capped to recent window.
- Connection issue records carry `source`, `agentUserId`, code/message, timestamp.
- SAL and signaling fallback payloads are parsed defensively because message schema can vary.

## Backward Compatibility Guidance

- If route response shape changes, update both client consumers and contract tests in same change.
- If adding fields, keep existing fields stable to avoid quickstart consumer breakage.
- Reflect interface changes in README and L1 docs to keep sample copyable.

## Related Deep Dives

- [conversation_lifecycle.md](L2/conversation_lifecycle.md) — How route contracts are used in sequence.
- [transcript_pipeline.md](L2/transcript_pipeline.md) — Event-level contract mapping.
