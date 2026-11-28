# ScamSOS × Mosaico: plan

Hackathon build. Status as of 2026-11-28: the web app is scaffolded in `web/` (the Agora quickstart plus a mock twin route, `pnpm run verify` passes). The device spike is answered on paper from the firmware source; nothing has been written to the device yet.

Related docs: [onboarding and lanes](docs/onboarding.md), [contracts between the lanes](docs/contracts.md), [the sketches and reference images](docs/sketches.md), [what we found on the device](docs/device.md).

## Lanes

| Lane | Owner | Scope | Tracked in |
|---|---|---|---|
| Environment awareness | Irfan | the device: IMU posture (lifted, put down), light, motion, compass, BLE radar feed, the face on the device, the Lua job | this plan |
| Web app and system | Shananth | ScamSOS in `web/`: shell, devself sign-in, twin panel, team panel, voice agent, API routes | GitHub issues labelled `lane:web` |

They meet only at the twin state and the device Lua app ([contracts.md](docs/contracts.md)). The web lane builds against mock data until the device lane delivers.

## The idea

An inspector companion. The ESP-Mosaico is the physical device in your hand: it sees (camera), hears (mic), senses (IMU, PIR, light) and shows a face. ScamSOS is the web app, and it is the command centre: a digital twin of the device, a voice agent (Agora), and the evidence cases. People sign in with their devself-team member code, so any member of the team can use it. The parts come from existing projects:

| Part | Comes from | Used for |
|---|---|---|
| Web app, voice agent | Agora `agent-quickstart-nextjs` (MIT, Next.js, Node 22+), in `web/` | ScamSOS foundation, voice in and out |
| Sign-in and team data | devself-team (Cloudflare Worker: member codes, member API, MCP at `/mcp`, events and reports from the SekerinShotto inbox Worker, snippets, rooms) | who may use Mosaico, and over time everything Mosaico knows about the team |
| Evidence and topics | SekerinShotto (MCP: `search`, `related`, `case_new`; topics such as `topic/security`, `topic/health`) | corroborating a finding against saved notes, and filing it as a case |
| Face | PandAI (`~/Projects/Hobby/PandAI`, `src/blob.rs`, moods CALM, BUSY, THINK, ALERT, FOCUS) | the companion's face, on the device and on the twin |
| Radar | reapan (`~/Projects/Hobby/REA/device-mcp`, `scan.json`, rings -50/-70/-90 dBm) | nearby-device awareness, on the device and on the twin |
| Hardware | ESP-Mosaico (ESP32-S31) on ESP-Claw firmware ([device.md](docs/device.md)) | capture, display, sensing |

"Identical" (my reading, to confirm): one shared twin state (face mood, radar nodes, sensors, last verdict), drawn the same way on the device screen, in the web app and in panvim.

## Use cases, from the notebook

1. **ScamSOS (hero).** Hold a suspicious message, letter, QR code or call screen up to the device. It captures the image (or voice), Claude reads the scam signals, SekerinShotto adds what has already been saved on the same scam, and the verdict shows on the device face, its LEDs and the command centre. "SOS" files an evidence case.
2. **Environment awareness (Irfan's focus).** The device knows its surroundings and its own posture: lifted or put down (angkat/letak) from the IMU, light, motion, compass heading, and the BLE devices nearby. This feeds the twin and triggers captures. "Surface" in the notebook is not defined yet.
3. **Food inspector (stretch).** Read a halal label and its certificate number; backtrack a food poisoning episode through saved food photos and receipts by date.

## Architecture

```
 devself-team Worker (cloud)
   member codes · member API · MCP · events · reports · snippets · rooms
        ▲ Bearer <member code>, sent only from the ScamSOS server
        │
 ScamSOS web app (Next.js, web/) = command centre, on the Mac
 ┌──────────────────────────────────────────────────────────────────────┐
 │ sign-in: member code → checked against devself → httpOnly session    │
 │ twin: PandAI face · radar · sensors · last verdict                    │
 │ voice agent panel (Agora RTC, transcript)                             │
 │ team panel: my projects, events, reports (from devself)               │
 │ cases (SekerinShotto, owner only)                                     │
 │                                                                       │
 │ /api/chat/completions  custom LLM: Claude + tools ◄──── Agora cloud   │
 │ /api/device/*          bridge to the device over the LAN              │
 │ /api/radar             reads reapan scan.json                         │
 │ /api/evidence          SekerinShotto search, related, case (dry run)  │
 │ /api/team/*            devself member API, with the session's code    │
 └──────────────────────────────────────────────────────────────────────┘
          ▲ public URL via cloudflared or Tailscale Funnel (Agora only)
          │
          ▼ HTTP on our own hotspot
   ESP-Mosaico: a long-running Lua job (http_server app "twin")
   GET /api/lua/twin/sensors   POST /api/lua/twin/capture
   POST /api/lua/twin/face     POST /api/lua/twin/radar   POST /api/lua/twin/verdict
```

Design choices:
- **devself-team is the identity and, over time, the data source.** A person enters their member code once; the ScamSOS server checks it against devself and keeps it server-side behind an httpOnly session cookie. Team views (projects, events, reports, snippets) come from devself with that person's own code, so each person sees only what devself already lets them see.
- **The Mac drives the device.** Lua has an `http_server` module but no HTTP client, so the web app calls the device. The device side is one long-running Lua job, started at boot by a router rule (`run_script`, `async: true`).
- **Claude runs on the Mac, not on the board.** API keys, member codes and SekerinShotto data stay on the Mac; the board's `trial` LLM provider is never used, and no credential is ever stored on the device (its file API has no login).
- **Agora handles voice in the browser, not on the device.** Agora's ESP32 SDK needs custom firmware, which would replace ESP-Claw.
- **The face is rendered on the Mac.** Port the PandAI blob to TypeScript for the web app (a canvas, live) and pre-render each mood to frames the device draws with its `display` module. A ray-marched blob in Lua on the board would be too slow.

## Phases

One phase per commit, with a review stop between phases. Phases 0 to 4 make a demo; 5 and 6 improve it; 7 is a stretch.

0. **Spike.** Web: done, waiting on one voice conversation in the browser. Device: upload a test Lua job that opens an `http_server` app, draws text on the screen and returns one camera frame; start it from a router rule or a `/run` chat command. Done when the Mac gets a JSON reply and a photo from the job and the text shows on the screen.
1. **ScamSOS shell and sign-in.** Rename, command-centre layout with an empty twin panel; sign in with a devself member code; a team panel with the member's projects and events. Point the agent's LLM at our `/api/chat/completions` with Claude. Done when a member signs in, sees their own projects, and the voice agent answers as ScamSOS through Claude.
2. **Twin and face.** Device bridge, sensors on the twin, PandAI face on both screens following one mood. Done when changing the mood on the web app changes the device face.
3. **Radar.** reapan `scan.json` drawn on the twin and on the device with the same rings. Done when both show the same nodes.
4. **Inspect loop (hero).** AI button or lift, capture, Claude vision, scam signals, verdict on the device (face, LEDs, vibration) and the twin. Done when a sample scam SMS photo gives a verdict on both within 15 seconds.
5. **Evidence and SOS.** SekerinShotto `search` and `related` for corroboration (owner only); SOS creates a case as a dry run, committed only on a tap in the web app. Done when one capture becomes a case with related notes.
6. **Voice tools.** The Agora agent can call "inspect now", "what is around me", "open a case" and devself reads such as "what is on this week". Writes run as a dry run. Done when the inspect loop runs from a spoken request.
7. **Food mode (stretch).** Halal label reading, food poisoning backtrack. Done when a label photo gives the certificate number and a backtrack lists the matching notes.
8. **Demo.** Script, a recorded fallback video, the pitch.

## Risks, worst first

- **Scope.** Five existing projects, Agora and new hardware, with the deadline unknown. Cut at phase 4 if time is short.
- **SekerinShotto is one person's private vault, and devself makes ScamSOS multi-user.** If any signed-in member can trigger a SekerinShotto search, teammates read the owner's notes. SekerinShotto corroboration and cases are owner-only; other members get only what devself already shares (events, published reports, snippets).
- **The member code is a full devself credential** (it signs in to the MCP and can write plans, posts and snippets). It stays on the ScamSOS server: never in browser storage, a URL, logs, an Agora payload or the device.
- **devself's wrong-code lockout counts per address,** and every ScamSOS sign-in reaches devself from the same Mac. Eight different wrong codes would lock every ScamSOS user out of devself for 15 minutes. ScamSOS must limit sign-in attempts itself before forwarding a code.
- **Agora's cloud must reach our custom LLM endpoint**, so a public tunnel opens a route into a Mac that can read the SekerinShotto vault. The endpoint needs its own secret (Agora calls it, not the signed-in person), read-only tools, and nothing is committed from voice alone.
- **Overclaiming.** No model can reliably detect a deepfake or a fake from a photo of a screen. ScamSOS reports scam signals and evidence, never "verified fake" or "verified real". Food mode reports what the label says and the certificate number, never "this is halal".
- **The stock UI may hold the screen.** The firmware's own LVGL UI draws on the display; a Lua `display.open()` may fail with "display already open" or fight it. Phase 0 settles it.
- **One device, many members.** Only one person can operate the device at a time; the twin shows who holds it.
- **Privacy in the voice path.** By default the quickstart sends speech to Agora's reseller vendors (Deepgram STT, OpenAI LLM, MiniMax TTS). The LLM moves to our endpoint; STT and TTS still leave the Mac.
- **The radar fits scams weakly.** It shows what is around you; reapan's own design rules out tracking a device over time, so it cannot answer "is someone following me".
- **The device web UI has no login.** Demo on our own hotspot only.

## Verified so far

| Item | Status |
|---|---|
| Device on USB and Wi-Fi, HTTP API, no login | verified |
| Chip ESP32-S31; BMI270 IMU and two BMM150 magnetometers on board; 480×480 screen; AI button, vibration motor | from the board README in the firmware source, not tested |
| Lua `http_server`: routes at `/api/lua/<app>/…`, static files at `/lua/<app>/…`, needs an async job | from the module README, not tested |
| Lua `display` (frames, shapes, text, images, touch) and `camera` (open, get_frame, frame bytes) | from the module READMEs, not tested |
| Router rules can start a script at boot or on a `/run` chat command | from the router skill doc, not tested |
| Lua HTTP client | not in the module list |
| Web app scaffold in `web/`, `pnpm run verify` passes, Agora project doctor passes, dev server serves `/` | verified |
| A voice conversation in the browser | not yet tried |
| Agora quickstart has a custom LLM route (`app/api/chat/completions`) and BYOK settings | verified from the repo |
| devself-team member API, MCP and OAuth sign-in | from its README, not tried from ScamSOS |
| Node 24, pnpm, cloudflared, Tailscale, Agora CLI 0.2.10 (signed in) | verified |
| This repo | public on GitHub; `.env*` files are ignored and must stay out of it |

## Open questions

- Deadline and judging criteria.
- An Anthropic API key (goes in `web/.env.local`, never committed).
- Is the reading of "identical" right (one twin state drawn the same everywhere)?
- What does "surface" mean on notebook page 2 (the surface the device rests on, a surface type, something else)?
- Register this repo as a devself-team project, so progress on it can be posted and checked?
- Who may use the SekerinShotto features: only you, or named members you choose?
