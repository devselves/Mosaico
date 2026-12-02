# Agent Development Guide

This guide is for coding agents making changes in `agent-quickstart-nextjs`.

## How to Load

This repository uses progressive disclosure documentation. Docs live under `docs/ai/` in three levels.

1. Read [docs/ai/L0_repo_card.md](docs/ai/L0_repo_card.md) to identify the repo.
2. Load ALL 8 files in [docs/ai/L1/](docs/ai/L1/). They are small — load all upfront.
3. Follow L2 deep-dive links only when L1 isn't detailed enough. The index is at [docs/ai/L1/L2/_index.md](docs/ai/L1/L2/_index.md).

This repo declares `Recipe Role: base` in L0, so also read [docs/ai/RECIPE.md](docs/ai/RECIPE.md) when evaluating extension points, invariants, or stable contracts.

The sections below (Start Here, Patterns, Anti-Patterns, etc.) remain the canonical contributor handbook for hands-on work; the `docs/ai/` tree is the structured summary used by AI agents.

## Start Here

- Read [README.md](./README.md) for setup, commands, verification, and deployment.
- Use [docs/ai/RECIPE.md](docs/ai/RECIPE.md) for the base quickstart recipe contract.
- Use [docs/ai/L1/L2/from_scratch_bootstrap.md](docs/ai/L1/L2/from_scratch_bootstrap.md) for the baseline implementation map.
- Use [docs/ai/L1/L2/transcript_pipeline.md](docs/ai/L1/L2/transcript_pipeline.md) for transcript and RTM behavior.
- For layout and responsibilities inside `components/`, `app/api/`, and `lib/`, use [docs/ai/L1/03_code_map.md](docs/ai/L1/03_code_map.md) and [docs/ai/L1/02_architecture.md](docs/ai/L1/02_architecture.md).

## Current System Shape

- App shell: Next.js 16 App Router, React 19, and TypeScript
- Client RTC: `agora-rtc-react` hooks over `agora-rtc-sdk-ng`
- Messaging: `agora-rtm` for transcripts, agent state, metrics, and error events
- Toolkit core: `agora-agent-client-toolkit` for `AgoraVoiceAI`, transcript helpers, and turn status
- UI components: `agora-agent-uikit` for visualizer, transcript, and mic controls
- Server SDK: `agora-agents` for managed agent session startup
- API routes: token generation, agent invite, chat, and stop routes live in `app/api`
- Default agent config: Agora-managed STT, LLM, and TTS; `.env.local` contains only Agora project credentials

## Supported Modes

### Local Development

- Run from the repo root with `pnpm run dev`.
- Next.js serves the app and the route handlers at `http://localhost:3000`.
- Local credentials are read from `.env.local`, usually written by `agora project env write .env.local`.

### Vercel Deployment

- Deploy the repository as a single Next.js app.
- Set `NEXT_PUBLIC_AGORA_APP_ID` and `NEXT_AGORA_APP_CERTIFICATE` in the deployment target.
- Keep `NEXT_AGORA_APP_CERTIFICATE` server-side only.

## Routing / Ownership

- UI and RTC/RTM client lifecycle live in `components`.
- Browser-facing API routes live in `app/api`.
- Shared constants and transcript normalization live in `lib`.
- If a workflow, request contract, or ownership boundary changes, update `README.md`, `AGENTS.md`, and the relevant `docs/ai/` files in the same change.

## Key Files

- `app/api/generate-agora-token/route.ts`: issues RTC + RTM tokens for the browser user.
- `app/api/invite-agent/route.ts`: starts the managed agent session; edit here for system prompt, VAD, model, or voice changes.
- `app/api/stop-conversation/route.ts`: stops the agent session.
- `app/api/health/route.ts`: config health check (`200` ok, `503` misconfigured); never returns env values.
- `app/api/chat/completions/route.ts`: optional OpenAI-compatible SSE proxy for a custom LLM (not wired by default).
- `components/LandingPage.tsx`: Mosaico command-centre shell (header, voice area, Twin/Diet/Activity/Orbit panels), session bootstrap, RTM setup, provider wiring, and conversation lifecycle.
- `components/CommandCentrePanel.tsx`: titled panel frame for the command centre.
- `components/ConversationComponent.tsx`: RTC join, mic publication, `AgoraVoiceAI` init, transcript state, and renewals.
- `components/QuickstartConversationLayout.tsx`: in-call header, transcript rail, and controls dock.
- `components/QuickstartPipelineMetrics.tsx`: per-stage latency chips from `AGENT_METRICS`.
- `components/QuickstartTranscriptPanel.tsx`: live transcript rail.
- `lib/chat-completions.ts`: server-side custom LLM SSE handler factory; the route only exports `POST`.
- `lib/agora.ts`: shared agent UID defaults.
- `lib/conversation.ts`: transcript normalization and visualizer state mapping.
- `env.local.example`: local environment template.
- `scripts/verify-api-contracts.ts`: route contract verification.

### Mosaico additions

This quickstart is the base of Mosaico, a diet and health companion (see `../plan.md`). Its own contracts live in `../docs/contracts.md`; read it before touching the twin, the device bridge or sign-in.

- `lib/twin/types.ts`: the twin state shared with the ESP-Mosaico. Environment and radar fields are optional and owned by the device lane.
- `lib/twin/mock.ts`: mock twin state, so the app runs without the device.
- `app/api/twin/route.ts`: `GET /api/twin`, from the device when `DEVICE_BASE_URL` is set and it answers within 2 s (`source: "device"`, the radar from the Mac's feed when `MOSAICO_RADAR_FILE` is set, no verdict), else the mock.
- `lib/device/client.ts` + `app/api/device/[...path]/route.ts`: members-only proxy to the device's Lua app. Only the contract's routes are allowed (section 4, plus `voice/clip-<n>.wav`). It forwards only the JSON body (16 KB cap), never cookies or credentials, and its timeouts are 2 s (10 s for capture and files). `normalizeDeviceState` drops wrong types and treats missing as unknown. With `MOSAICO_MOCK=1` or no `DEVICE_BASE_URL` it makes no network calls.
- `lib/auth/session.ts` + `lib/auth/signin.ts` + `app/api/auth/*`: devself member sign-in. The whole app is behind it; call `requireSession(request)` first in every member route. Sign-in limits protect devself's shared lockout; see `docs/ai/L1/08_security.md`. Never log or return the member code.
- `components/SignInCard.tsx`: what `app/page.tsx` shows without a session.
- `lib/team/devself.ts` + `app/api/team/{projects,events}`: the member's devself projects (`/me`) and coming events (`/events`), read with the session's own code. A devself `401` ends the session; `403` means not on the team. Only the fields the panel shows are passed on.
- `components/useDeviceVoiceBridge.ts` + `lib/device/voice.ts` + `lib/device/audio-routes.ts` + `lib/device/audio-store.ts` + `app/api/device/audio/*`: push-to-talk on the Mosaico (#44). During a call the tab polls device `state` and publishes each new `voice` clip into the call as the user's audio (a buffer track; the browser mic is paused with `setEnabled` and restored). It records the agent's spoken reply as 16 kHz WAV, uploads it, and the server tells the device to `say` it from `MOSAICO_LAN_URL`. Reply audio is readable without a session only by its 128-bit id, for 5 minutes. It does nothing without a real device.
- `components/TeamPanel.tsx`: the Team panel under Orbit. It loads projects and coming events once on mount; a `403` shows "team members only", and a `401` reloads into the sign-in card.
- `lib/twin/format.ts`: `environmentRows`, which turns whatever environment fields are present into display rows and skips missing or partial ones.
- `components/TwinPanel.tsx`: polls `GET /api/twin` every 2 s and renders device status, environment, nearby devices and the last verdict; keeps the last state when a poll fails. For a live device that reports its screen, a button switches that screen between the face and the radar (`POST /api/device/view`).
- `lib/twin/radar.ts` + `components/TwinRadar.tsx`: the radar in the Twin panel. Nodes and rings are placed by reapan's formula, shared with the device and panvim (`radarFraction`: clamp((−30 − rssi) / 70, 0.06, 1), contracts section 1); the angle is 0 at the top, clockwise, for drawing only, with no compass marks.
- `lib/twin/radar-feed.ts`: the live radar for the device's twin, from the file `device/tools/radar_feed.py` writes (`MOSAICO_RADAR_FILE`, see `../docs/radar.md`). It keeps only the feed's node labels (never a Bluetooth address), at most 24, and is empty when the file is older than 15 s. `lib/local/summary.ts` passes an empty radar on purpose: the summary feeds voice answers, and a tap must not read out the names of nearby devices.
- `lib/twin/face.ts` + `components/TwinFace.tsx`: the PandAI face, a canvas port of the device's `device/skills/mosaico_twin/scripts/lib/face.lua`. Keep `FACE_MOODS` in step with that file. The mood comes from `twin.face.mood`, and changes ease over 400 ms.
- `components/Twin3D.tsx` + `lib/twin/scene.ts` + `lib/twin/three-twin.ts` + `public/models/esp-mosaico.glb`: the live 3D twin at the top of the Twin panel. It mirrors the device's own screen (face with the status line, the result with kcal and name, or the radar), lights the six LEDs in the verdict colour while the result is up, tilts from `accel`, lifts on `lifted`/`aimed`, glows the PIR on motion and dims with the LDR.
  - It shows a result only while the device's `screen.showingResult` says one is up. The kcal, name and colour come from this app's last scan, so they are used only while that scan is recent enough to be the one shown (`RESULT_WINDOW_MS`). Otherwise it shows "Result on the device" with no number or colour.
  - The mock has no `screen` and is also the answer when the board is unreachable, so the twin says "Mock data: no device connected" and doesn't move.
  - No compass yaw: the twin state has no calibration flag.
  - It is read-only and never writes to the device.
  - `three` loads only in this component (dynamic import). If WebGL or the GLB fails, the 2D `TwinFace` shows instead.
  - The GLB comes from `device/cad`; run `device/cad/tools/export-glb.mjs` after changing the model. Parts are found by their `role` extras, not names.
  - `DEVICE_AXES` in `scene.ts` mirrors face.lua's axis signs, which nobody has checked on the board yet; fix both together.
- `lib/food/log.ts` + `app/api/food/log/route.ts`: the member's food log (contract section 6) in SQLite via Node's built-in `node:sqlite`, at `MOSAICO_DATA_DIR/mosaico.db` (default `~/.mosaico`; set up in `lib/data/db.ts`), keyed by the devself name. Every query is scoped to the session member. With `MOSAICO_MOCK=1` it uses a separate in-memory log seeded with a week of meals.
- `lib/scan/pipeline.ts` + `app/api/scan/route.ts` + `components/useScanOnLift.ts`: the scan (#32). On a device `aimed` event (lifted, then held steady), or the Twin panel's Scan now, the server captures on the device, reads the JPEG on the local processor (`PROCESSOR_URL`, bearer `PROCESSOR_TOKEN`), looks up a barcode (shared `createBarcodeLookup`) or uses the label's kcal, logs the item when kcal per serving is known, and shows the result on the device (`verdict`) and the twin (`lastScan`). Impact on the budget is the item's share of what was left today (`unknown` without a budget). Mock mode uses the mock product with no network.
- `lib/device/link.ts` + `app/api/device/link/route.ts`: links the one device to the signed-in member (Twin panel button). The link lives in `device_link` on the Mac and is the only source of `device.operator`/`device.mine`; the device is told a first name for its screen and nothing else. A linked device scans and counts steps for its member only.
- `lib/local/summary.ts` + `app/api/local/summary/route.ts`: the twin and the linked member's day for local tools (the panvim panel in `../tools/panvim`). Loopback only, bearer `MOSAICO_LOCAL_TOKEN`, never reachable through the tunnel.
- `lib/device/poller.ts`: the only reader of the board's `state`. The board serves about 3 requests a second and slows down past 2 at once, so never add a second reader: use `readDeviceTwin()`, `readDeviceState(since)` or `/api/device/state`, which all share its copy. Direct talk reads it through `app/api/local/device-state/route.ts`.
- `lib/device/activity.ts`: steps and active kcal the device counted (`state.activity`). `GET /api/twin` saves the day's highest total for the signed-in member in `device_activity`; `buildProgress` adds it to burned kcal and returns it as `today.device`. The Activity and Diet panels read it from `GET /api/diet` every 10 s, with no extra device request.
- `lib/agent/llm.ts` + `lib/agent/actions.ts` + `lib/agent/context.ts` + `lib/agent/store.ts` + `app/api/agent/llm/chat/completions/route.ts`: the voice agent's model, with no model API key (Claude through the processor's `/v1/ask`). Each turn gets the member's own data, uses the device camera when they ask about what they hold, and may change their data: the model answers `{ say, actions, ask? }` and `actions.ts` checks and does `log_food`, `set_budget` and `remove_last` (contracts section 3). `ask` is an optional question spoken after `say`; the device then listens without a tap, and such a follow-up turn (`followUp` on `/api/local/ask`) changes nothing. Never let model text change anything except through `runAction`. When the turn asks about their team (`wantsTeam`), their devself projects and coming events are added to the context, read with the code of their live session (`codeFor` in `lib/auth/session.ts`, `createTeamReader` in `lib/team/devself.ts`, a minute's cache); read-only, and never the code itself.
- Photo estimates: `POST /api/scan` with `{ photo: true }` (Scan now, the voice agent) falls back to the processor's `/v1/food-photo` when there is no barcode or label. The automatic scan on `aimed` must never send it: the photo leaves the Mac.
- `lib/strava/link.ts` + `app/api/strava/{connect,callback,status,disconnect}` + `components/ActivityPanel.tsx`: each member links Strava (OAuth, scopes `read,activity:read`). Tokens live in `strava_links` in the data db, keyed by member, and never reach the browser. `createTokenSource` refreshes before expiry and forgets a revoked link. The callback is matched by a single-use 10-minute `state`, not the session cookie (SameSite=Strict isn't sent on Strava's redirect), and answers a page that moves on by itself. Mock mode links a mock athlete without Strava.
- `lib/strava/activities.ts` + `app/api/strava/activities/route.ts` + `lib/strava/polyline.ts`: the member's last 30 days of Strava activities (type, start, distance, moving time, kcal from `calories` else `kilojoules`, summary polyline). They're cached 15 minutes per member, and the last list is served when Strava is busy. The cache is cleared on unlink. Mock mode gives a month of runs and walks around KL with routes. The polyline codec is shared with the orbit.
- `lib/diet/progress.ts` + `app/api/diet` + `app/api/diet/budget` + `components/DietPanel.tsx` + `components/DietChart.tsx`: diet progression (#29). It shows kcal eaten (food log) and burned (Strava, through the shared `createActivitySource`, plus the device's step count) per Kuala Lumpur day for 7 or 30 days, and today's remaining budget (budget − eaten + burned), with a per-member daily budget in `member_settings`. The scan uses the same figures for its impact level. The chart is a hand-drawn SVG using the dataviz palette's slots 1 and 2 (`--series-1`, `--series-2` in globals.css, validated light and dark), with a legend, direct labels, a hover tooltip and a table view.
- `lib/orbit/build.ts` + `app/api/orbit/route.ts` + `components/OrbitPanel.tsx`: the orbit (#30, contract section 9). It's built from the member's last 90 days of logged places (visits = distinct days; notes = item, count, kcal) and their Strava routes (de-duplicated), with heat summed into about 100 m cells and scaled to at most 1. It's drawn as a to-scale SVG with no map tiles, so locations never leave the Mac. The numbered place list is the text view.
- `app/api/food/barcode/[code]/route.ts` + `lib/food/barcode.ts`: `GET /api/food/barcode/<code>`, Open Food Facts lookup mapped to `FoodItem`. It caches in memory (hits 24 h, misses 1 h, `X-Cache` header), stays under 90 calls a minute (`503` + `Retry-After`), and with `MOSAICO_MOCK=1` makes no network calls (only the mock product's barcode is found).
- New env vars (`MOSAICO_MOCK`, `DEVICE_BASE_URL`, `DEVSELF_URL`, `PROCESSOR_URL`, `PROCESSOR_TOKEN`, `MOSAICO_PUBLIC_URL`, `MOSAICO_LAN_URL`) are server-side only and are listed in `env.local.example`.

## Patterns

### StrictMode Guard (`isReady`)

Both `useJoin` and `useLocalMicrophoneTrack` are gated by `isReady` to prevent double initialization in React StrictMode dev mode. The cleanup fires synchronously before any `setTimeout`, so only the real second mount's timer fires.

```tsx
const [isReady, setIsReady] = useState(false);
useEffect(() => {
  let cancelled = false;
  const id = setTimeout(() => {
    if (!cancelled) setIsReady(true);
  }, 0);
  return () => {
    cancelled = true;
    clearTimeout(id);
    setIsReady(false);
  };
}, []);
const { isConnected: joinSuccess } = useJoin(config, isReady);
const { localMicrophoneTrack } = useLocalMicrophoneTrack(isReady);
```

### Hook Ownership

- `useJoin` owns `client.leave()`; never call it manually.
- `useLocalMicrophoneTrack` owns track lifecycle; do not manually call `.close()`.
- `usePublish` owns publish state; mute with `track.setEnabled()` and do not manually unpublish.

### AgoraVoiceAI Init

Initialize `AgoraVoiceAI` from `agora-agent-client-toolkit` inside `ConversationComponent`, gated on `isReady && joinSuccess`.

```tsx
useEffect(() => {
  if (!isReady || !joinSuccess) return;
  // AgoraVoiceAI.init() is called here exactly once.
}, [isReady, joinSuccess]);
```

`isReady` becomes true only after the StrictMode fake-unmount cycle completes. Once `isReady` is true, React does not double invoke the effect for later dependency changes such as `joinSuccess` becoming true.

### Transcript and UI Mapping

- Manage `transcript` and `agentState` through `useState` plus `ai.on(TRANSCRIPT_UPDATED, ...)` and `ai.on(AGENT_STATE_CHANGED, ...)`.
- The toolkit uses `uid="0"` as a sentinel for the local user's speech. Remap that value to `client.uid` before passing messages into `QuickstartTranscriptPanel`, or user speech renders on the agent side.
- Include `INTERRUPTED` turns in `messageList`; filter only `IN_PROGRESS`. If the agent's first turn is interrupted and omitted, `messageList` stays empty and the transcript panel never shows that first turn.

### Tokens and Styling

- RTM token access must come from `RtcTokenBuilder.buildTokenWithRtm`; a standard RTC-only token does not grant RTM access.
- Tailwind must scan uikit classes with `./node_modules/agora-agent-uikit/dist/**/*.{js,mjs}` in `tailwind.config.ts`.

## Working Rules

- Prefer the smallest change that keeps the quickstart copyable and production-style.
- Keep RTC client creation StrictMode-safe with `useRef`, not `useMemo`.
- Keep token generation on `RtcTokenBuilder.buildTokenWithRtm`.
- Keep transcript UID remapping aligned with the toolkit sentinel behavior.
- Do not require third-party vendor API keys unless the code actually introduces a BYOK provider path.
- Keep README, AGENTS, and `docs/ai/` aligned with implementation changes.

## Commands

From the repo root:

```bash
pnpm install
pnpm run doctor
pnpm run dev
pnpm run verify
```

Useful narrower checks:

```bash
pnpm run lint
pnpm run typecheck
pnpm run verify:api
pnpm run build
```

## Verification Safety

- Safe without live Agora credentials:
  - `pnpm run lint`
  - `pnpm run typecheck`
  - `pnpm run verify:api`
  - `pnpm run build`
- Requires local env setup but not a live Agora session:
  - `pnpm run doctor`
  - `pnpm run verify`
- Often blocked inside restricted sandboxes because of port binding or process spawning:
  - `pnpm run dev`

## Anti-Patterns / What NOT To Do

- Do not call `client.leave()` manually; it breaks `useJoin` cleanup.
- Do not call `localMicrophoneTrack.close()` manually; it breaks hook ownership.
- Do not remove the `isReady` guard.
- Do not set `reactStrictMode: false` as a workaround.
- Do not use the deprecated `turnDetection.type: 'agora_vad'` flat API; use `turnDetection.config.start_of_speech` and `turnDetection.config.end_of_speech`.
- Do not replace `RtcTokenBuilder.buildTokenWithRtm` with an RTC-only token builder.
- Do not hide SDK requirements only in `CLAUDE.md`; all agent-facing guidance belongs in `AGENTS.md`.

## Done Criteria

Before finishing a change:

1. Run the narrowest relevant verification command.
2. For shipped app/runtime changes, ensure `pnpm run verify` passes.
3. If you changed files in `components/` or `app/api/`, verify that `README.md`, this file, and the relevant `docs/ai/` files still match the implementation.
4. Update root README and affected docs when workflow, request contracts, architecture, or environment guidance changes.
5. If the change touches workflows, interfaces, gotchas, or security details, update the matching file under [docs/ai/L1/](docs/ai/L1/) and bump `Last Reviewed` in [docs/ai/L0_repo_card.md](docs/ai/L0_repo_card.md).

## Git Conventions

### Commit messages — conventional commits

- **Format:** `type: description` or `type(scope): description`
- **Types:** `feat:` (new feature), `fix:` (bug fix), `chore:` (maintenance, version bumps), `test:` (test additions/changes), `docs:` (documentation)
- **Scoped variant:** `feat(scope):`, `fix(scope):` — e.g. `feat(api): add stop-conversation status flag`
- **Lowercase after prefix** — `feat: add feature`, not `feat: Add feature`
- **Present tense** — "add feature", not "added feature"
- **PR number appended** — `feat: add feature (#123)`

### Branch names

- **Format:** `type/short-description` — lowercase, hyphen-separated
- **Types match commit types:** `feat/`, `fix/`, `chore/`, `test/`, `docs/`
- **Examples:** `feat/agent-metrics`, `fix/transcript-uid`, `docs/progressive-disclosure`

### General rules

- **No AI tool names** — never mention claude, cursor, copilot, cody, aider, gemini, codex, chatgpt, or gpt-3/4 in commit messages or PR descriptions.
- **No Co-Authored-By trailers** — omit AI attribution lines.
- **No `--no-verify`** — let git hooks run normally.
- **No git config changes** — do not modify `user.name` or `user.email`.

## Doc Commands

| Command         | When to use                                                  |
| --------------- | ------------------------------------------------------------ |
| generate docs   | No `docs/ai/` directory exists yet                           |
| update docs     | Code changed since the `Last Reviewed` date in L0            |
| test docs       | Verify docs give agents the right context (writes `docs/ai/test-results.md`) |
| fix docs        | Close findings from a docs review or test run                |

The generator and tester live in the [AgoraIO-Community/ai-devkit](https://github.com/AgoraIO-Community/ai-devkit) skill set. See the [progressive disclosure standard](https://github.com/AgoraIO-Community/ai-devkit/blob/main/docs/progressive-disclosure-standard.md) for the full specification.
