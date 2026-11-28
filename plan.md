# Mosaico: plan

Hackathon build. Status as of 2026-11-28: the web app is scaffolded in `web/` (the Agora quickstart plus a mock twin route); the device lane has a spike script and tested logic for posture, the face and the radar, not yet run on the board. The story changed on 2026-11-28 from scam checking (ScamSOS) to diet and health; the app's final name is still open, and "Mosaico" is the working name.

Related docs: [onboarding and lanes](docs/onboarding.md), [contracts between the lanes](docs/contracts.md), [the sketches and reference images](docs/sketches.md), [what we found on the device](docs/device.md).

## The story

A shopper takes the Mosaico to the shop. They pick up a product; the device notices it was lifted, reads its barcode or nutrition label, and shows the kilocalories and how they fit today's budget, with its face and LEDs. At home, the web app shows their diet progression (kcal in against kcal burned), their health and activity from Strava, the **orbit**, and diet suggestions based on their habits.

**The orbit** (my reading, to confirm): a heat map of the places the person keeps going to (shops from the food log, routes from Strava), where each frequent place is a node with its knowledge around it: what was bought there, when, how many kcal. The same knowledge is written as linked Markdown notes into an Obsidian vault, so Obsidian's graph shows the same orbit.

```
 At the shop                         At home
 ───────────                         ───────
 lift a product (IMU)                web app (command centre)
   → camera: barcode / label           diet progression: kcal in vs burned
   → Mac: read it, look it up          health and activity (Strava)
   → device: kcal, face, LEDs          orbit: heat map of places + their notes
   → food log entry (time, place)      suggestions from habits (Claude)
                                       voice: "what did I eat this week?" (Agora)
                                     Obsidian vault: the same notes, linked
```

## Lanes

| Lane | Owner | Scope | Tracked in |
|---|---|---|---|
| Environment awareness and the Mac | Irfan | the device (posture, capture on lift, light, motion, compass, radar, face, LEDs, battery), the local media processor, the Obsidian notes | GitHub issues labelled `lane:device` |
| Web app and system | Shananth | the web app: shell, devself sign-in, twin panel, food log, Open Food Facts, Strava, diet progression, orbit, suggestions, voice agent | GitHub issues labelled `lane:web` |

They meet at the twin state, the device Lua routes and the processor ([contracts.md](docs/contracts.md)). The web lane builds against mock data until the device lane delivers.

## Parts

| Part | Comes from | Used for |
|---|---|---|
| Web app, voice agent | Agora `agent-quickstart-nextjs` in `web/` | command centre, voice |
| Sign-in | devself-team member codes | who may use it; each member's data is their own |
| Media processing | SekerinShotto's extractor (Apple Vision OCR, barcodes and QR, Malay Whisper), run by a local processor on the Mac | reading barcodes, nutrition labels, voice notes; nothing leaves the Mac |
| Food data | Open Food Facts (barcode lookup, kcal and nutrients) | kcal per product |
| Activity and places | Strava API (activities, calories, GPS routes) | kcal burned, the routes in the orbit |
| Knowledge notes | Obsidian Markdown, in the format SekerinShotto already writes | the orbit's notes, browsable in Obsidian |
| Claim check | Claude reading claim text, Europe PMC for systematic reviews and guidelines | flags health claims in saved notes and in suggestions that research does not support |
| Face | PandAI moods | the companion's face, device and web |
| Radar | reapan (BLE scan on the Mac) | environment awareness: what is nearby |
| Hardware | ESP-Mosaico (ESP32-S31), ESP-Claw firmware | capture, display, sensing |

## Architecture

```
 devself-team Worker (cloud)            Strava API (cloud)        Open Food Facts (cloud)
   member codes, team data                activities, routes        barcode → kcal, nutrients
        ▲                                      ▲                         ▲
        │ member code (server only)            │ OAuth tokens (server)   │ barcode only
        │                                      │                         │
 Mosaico web app (Next.js, web/), on the Mac ──┴─────────────────────────┘
 ┌───────────────────────────────────────────────────────────────────────────┐
 │ twin panel · food log · diet progression · orbit · suggestions · voice     │
 │ /api/twin  /api/device/*  /api/food/*  /api/strava/*  /api/orbit           │
 │ /api/chat/completions (Claude, called by Agora's cloud via a tunnel)       │
 │ food log store (per member, local)                                        │
 └───────────────┬────────────────────────────────────┬──────────────────────┘
                 │ HTTP, localhost + token            │ HTTP on the shared hotspot
                 ▼                                    ▼
   local media processor (Python, on the Mac)    ESP-Mosaico: Lua twin job
   SekerinShotto extractor: OCR, barcodes,       state (pose, light, motion, heading),
   nutrition label, Whisper                       capture, face, radar, result (LEDs)
                 │
                 ▼ owner only, explicit
   Obsidian vault: food and place notes
```

Design choices:
- **The Mac does the heavy work and holds every secret.** The device has no HTTP client and an open file API, so the Mac drives it and never sends it a credential.
- **Images, audio and video are processed on the Mac** by the local processor, using SekerinShotto's extractor. Only a barcode number goes to Open Food Facts; only text and numbers go to Claude, and only when a suggestion is asked for.
- **Agora runs in the web app, and the Mosaico joins the same conversation through it.** Agora's ESP32 IoT SDK ships closed, prebuilt libraries for the esp32, esp32s2 and esp32s3 only (IDF 4.4), so it cannot run on this ESP32-S31 board, and replacing ESP-Claw would lose everything built on it. Instead the device is a push-to-talk voice terminal: it records a clip, the web app publishes it into the live Agora call, records the agent's spoken reply and serves it back, and the device plays it from a URL. Checked on the board on 2026-11-28: Lua records 16 kHz WAV from the microphone and plays an MP3 streamed from the Mac. Expect a few seconds per turn, not live duplex.
- **Each member's food log, Strava link and location data are theirs alone.** They are keyed by the devself member id and never shown to other members. Obsidian notes are written only for the Mac's owner.
- **Suggestions are wellness guidance, not medical advice,** and say so.
- **Health claims are checked against research, and the check only reports.** A claim checker rates claims in the owner's saved notes and in the app's suggestions (supported, contradicted, mixed, not enough evidence) with citations that the code verifies came from the search. It never edits or tags a note: SekerinShotto's own rule is that models never decide a note's labels.

## Phases

One phase per commit, with a review stop between phases. The issues hold the detail.

0. **Spike.** Device: a Lua job that serves HTTP, draws and captures (#12). Web: voice conversation works (done except your test).
1. **Shell, sign-in, food log.** Rename, layout, devself sign-in, the food log store with mock entries.
2. **Scan at the shop.** Lift → capture → processor reads the barcode or label → Open Food Facts → kcal on the device and in the log.
3. **Diet progression and Strava.** Connect Strava; kcal in against kcal burned per day.
4. **Orbit.** Heat map of places and routes, each place with its notes; the notes written to Obsidian.
5. **Suggestions and voice.** Claude reads the member's habits (aggregates only) and suggests; the voice agent answers about the log.
6. **Environment awareness extras.** Compass, radar, light and motion on the twin.
7. **Demo.** Script, a recorded fallback video, the pitch.

## Risks, worst first

- **"At the shop" needs the Mac on the same network as the device.** The device has no mobile data and no HTTP client, and the Mac does all the processing, so the phone's hotspot must carry the device and the Mac together (the laptop in a bag), or nothing works at the shop. For the demo, plan the hotspot and a booth fallback.
- **The battery is 65 mAh.** With Wi-Fi, the screen and the camera on, it may last well under an hour; this is not measured yet. Measure it early (fuel gauge on the board) and dim the screen between scans.
- **Location is the most sensitive data here.** A heat map of where a person goes reveals home, work and routine. Keep it per member, never on the device, never in the public repo, and show Strava routes only for the signed-in member's own account.
- **Strava limits.** A new Strava app connects 1 athlete, up to 10 after a self-upgrade without review; more needs Strava's approval, which can take weeks. Strava reportedly moves its API to a new base URL on 2027-01-04. Fine for a team demo, not for a public launch.
- **Food data gaps.** Open Food Facts is crowd-sourced and may lack Malaysian products; the fallback is reading the nutrition label (Tenaga/Energy kcal) by OCR. Halal: show what the label says, never certify.
- **Health advice.** Suggestions must not diagnose or prescribe; they describe habits and offer ordinary options.
- **Automated fact checking is unreliable.** A model can misread a study or cite one that does not exist. Citations are restricted by code to what the search returned, ratings are worded as the state of the evidence, never as "false", and SekerinShotto's rule that Claude reads notes only when asked means the checker runs on request or on an opt-in schedule, not silently in the background.
- **Scope.** Five existing projects, Agora, Strava, Open Food Facts and new hardware, deadline unknown.
- **Voice on the device is walk-talkie style.** Each turn waits for the clip to finish and the reply to be recorded, so a few seconds of delay; the live, interruptible conversation stays in the web app.
- **The device web UI has no login.** Use only on a network we control.

## Verified so far

| Item | Status |
|---|---|
| Device on USB and Wi-Fi, HTTP API, no login | verified |
| Chip ESP32-S31, BMI270 IMU, two BMM150, 480×480 screen, AI button, vibration motor, 65 mAh battery with fuel gauge | from the firmware source, not tested |
| Lua `http_server`, `display`, `camera`, router `run_script` | from the docs, not tested on the board |
| Web app scaffold, mock `GET /api/twin`, health route (#11) | verified |
| SekerinShotto extractor (OCR, barcodes, QR with DuitNow checks, URLs, video, Malay Whisper) importable from its own Python environment | verified on this Mac |
| Strava: 1 athlete, self-upgrade to 10; Open Food Facts: 100 product reads per minute, custom User-Agent required | from their docs and forums, 2026-11-28 |

## Open questions

- The app's name, now that it is no longer ScamSOS.
- Is the reading of the orbit right (a place heat map whose places carry linked notes, mirrored in Obsidian)?
- Deadline and judging criteria.
- An Anthropic API key, and a Strava API application (client id and secret) for the team.
- What does "surface" mean on notebook page 2?
