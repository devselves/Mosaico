# 03 Code Map

> Directory-level ownership map and where to change behavior safely.

## Top-Level Layout

```text
app/                 Next.js routes + API handlers
components/          Client UI and RTC/RTM lifecycle
lib/                 Shared helpers and server-side chat completions handler
scripts/             Verification and doctor helpers
docs/                Human-oriented guides
docs/ai/             Progressive disclosure docs (this system)
public/              Static assets and branding
types/               Shared TypeScript route/component contracts
```

## API Route Ownership (`app/api`)

- `generate-agora-token/route.ts`: builds RTC+RTM token via `buildTokenWithRtm`.
- `invite-agent/route.ts`: validates input/env, configures and starts agent session.
- `stop-conversation/route.ts`: stops agent and handles idempotent already-stopping cases.
- `health/route.ts`: config health check for uptime monitors; 200 ok or 503 misconfigured.
- `chat/completions/route.ts`: optional OpenAI-compatible SSE proxy for custom LLM path.

## Client Ownership (`components`)

- `LandingPage.tsx`: Mosaico command-centre shell (header, voice area, Twin/Diet/Activity/Orbit panels), token/invite/RTM bootstrap, conversation mount/unmount.
- `CommandCentrePanel.tsx`: titled panel frame (optional note, children); Diet, Activity and Orbit still use it empty.
- `TwinPanel.tsx`: polls `GET /api/twin` every 2 s (no overlapping polls, stops on unmount), renders the twin state, keeps the last state with a stale notice when a poll fails.
- `TeamPanel.tsx`: devself projects and coming events from `/api/team/*`, loaded once; a 403 gives the team-only note, and a 401 reloads to sign-in.
- `TwinRadar.tsx`: decorative SVG radar (the Nearby list is the text version); numbered like the list, owned nodes marked, new nodes flare (no motion under reduced motion).
- `TwinFace.tsx`: canvas PandAI face; requestAnimationFrame only while easing or for moving moods (alert is drawn once); static under reduced motion; HiDPI-sharp. Now the fallback when the 3D twin can't run.
- `Twin3D.tsx`: the 3D twin at the top of the Twin panel. Loads `three` on the client only (dynamic import), draws `public/models/esp-mosaico.glb` from the twin state, and shows its `fallback` (the 2D face) if WebGL or the model fails. Read-only: nothing in it writes to the device.
- `ConversationComponent.tsx`: RTC join, mic publish, toolkit init, transcript/metrics/issues state.
- `QuickstartConversationLayout.tsx`: in-call framing and slots.
- `QuickstartTranscriptPanel.tsx`: live transcript panel.
- `QuickstartPipelineMetrics.tsx`: latency chips from metrics stream.
- `ConnectionStatusPanel.tsx` + `ConversationErrorCard.tsx`: issue rendering/severity.

## Shared Logic (`lib`)

- `chat-completions.ts`: server-side custom LLM SSE handler factory, shared by the route and contract tests.
- `agora.ts`: default constants (`DEFAULT_AGENT_UID`).
- `twin/format.ts`: `environmentRows`, display rows for whichever twin environment fields are present.
- `twin/radar-feed.ts`: reads the Mac's radar feed (`MOSAICO_RADAR_FILE`) for the device's twin; keeps only the feed's node labels, empty when stale (15 s) or malformed.
- `twin/radar.ts`: `radarFraction`/`radarPoint`, reapan's rssi-to-distance formula shared with the device (contracts section 1); the angle is for drawing only.
- `twin/face.ts`: `FACE_MOODS` (ported from the device's face.lua), `mixFace` for mood transitions, `drawFace` for canvas.
- `twin/scene.ts`: `twinScene`, the pure mapping from twin state to what the 3D twin shows (screen mode and lines, LED colour, tilt from `accel`, lift, PIR, light), mirroring the device's `ui.lua`. `DEVICE_AXES` mirrors face.lua's unchecked axis signs. Checked by `scripts/verify-twin-scene.ts`.
- `twin/three-twin.ts`: `createTwinView`, the WebGL view (three.js, no React). Finds parts by the model's `role` extras, draws the 480 × 480 screen with `drawFace`, eases tilt and lift, runs only while visible, and frees everything on `dispose`.
- `conversation.ts`: transcript normalization, spacing cleanup, timestamp normalization, visualizer state mapping.

## Validation and Tooling

- `scripts/verify-api-contracts.ts`: imports route handlers and validates contract behavior.
- `scripts/doctor.mjs`: local setup checks consumed by `pnpm run doctor`.
- `tailwind.config.ts`: includes `agora-agent-uikit` dist classes in content scan.

## Fast File Lookup

- Change agent prompt/model/VAD -> `app/api/invite-agent/route.ts`.
- Change token policy/channel naming -> `app/api/generate-agora-token/route.ts`.
- Change transcript mapping behavior -> `lib/conversation.ts` + `components/ConversationComponent.tsx`.
- Change session bootstrap UX -> `components/LandingPage.tsx`.

## Additional Component Roles

- `QuickstartPreCallCard.tsx`: start CTA and pre-call messaging.
- `QuickstartConversationLayout.tsx`: shared in-call composition shell.
- `MicrophoneSelector.tsx`: input-device selection UI.
- `ConnectionStatusPanel.tsx`: summary + detailed connection issue panel.
- `ErrorBoundary.tsx`: runtime guardrail for conversation subtree.

## Type Contract Locations

- `types/conversation.ts`: request/response payloads and component prop types.
- `types/env.d.ts`: typed environment variable expectations.
- `types/jsx.d.ts` and `react-jsx.d.ts`: JSX typing support details.

## Static and Styling Assets

- `public/*`: icons, logos, and heading SVG assets used in pre-call/in-call experience.
- `app/globals.css` and `styles/globals.css`: baseline theme/layout styles.
- `tailwind.config.ts`: utility class scan and theme extension.

## Verification Path Mapping

- API contract behavior test: `scripts/verify-api-contracts.ts`.
- Environment and prerequisites check: `scripts/doctor.mjs`.
- Aggregate check chain: `pnpm run verify` script in `package.json`.

## Ownership Boundaries

- `components/` owns client runtime lifecycle and UI state.
- `app/api/` owns privileged operations needing app certificate.
- `lib/` owns reusable helpers; `chat-completions.ts` is server-side only.
- `docs/` owns human-facing implementation narrative and runbooks.

## Related Deep Dives

- [conversation_lifecycle.md](L2/conversation_lifecycle.md) — Cross-file call path during start/stop.
- [from_scratch_bootstrap.md](L2/from_scratch_bootstrap.md) — Official baseline map for recreating the quickstart recipe.
- [transcript_pipeline.md](L2/transcript_pipeline.md) — Mapping and rendering flow from toolkit events.
