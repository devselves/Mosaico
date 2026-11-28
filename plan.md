# ScamSOS × Mosaico: plan

Hackathon build. Status as of 2026-11-28: plan and docs only, no code yet. Next: phase 0.

Related docs: [the sketches and reference images](docs/sketches.md), [what we found on the device](docs/device.md).

## The idea

An inspector companion. The ESP-Mosaico is the physical device in your hand: it sees (camera), hears (mic), senses (IMU, PIR, light) and shows a face. ScamSOS is the web app, and it is the command centre: a digital twin of the device, a voice agent (Agora), and the evidence cases. Your existing projects supply the parts:

| Part | Comes from | Used for |
|---|---|---|
| Web app, voice agent | Agora `agent-quickstart-nextjs` (MIT, Next.js, Node 22+) | ScamSOS foundation, voice in and out |
| Face | PandAI (`~/Projects/Hobby/PandAI`, `src/blob.rs`, moods CALM, BUSY, THINK, ALERT, FOCUS) | the companion's face, on the device and on the twin |
| Radar | reapan (`~/Projects/Hobby/REA/device-mcp`, `scan.json`, rings -50/-70/-90 dBm) | nearby-device awareness, on the device and on the twin |
| Evidence and topics | SekerinShotto (MCP: `search`, `related`, `case_new`; topics such as `topic/security`, `topic/health`) | corroborating a finding against what you have already saved, and filing it as a case |
| Hardware | ESP-Mosaico on ESP-Claw firmware, HTTP API on the LAN ([device.md](docs/device.md)) | capture and display |

"Identical" (my reading, to confirm): one shared twin state (face mood, radar nodes, sensors, last verdict), drawn the same way on the device screen, in the web app and in panvim.

## Use cases, from the notebook

1. **ScamSOS (hero).** Hold a suspicious message, letter, QR code or call screen up to the device. It captures the image (or voice), Claude reads the scam signals, SekerinShotto adds what you have already saved on the same scam, and the verdict shows on the device face, its LEDs and the command centre. "SOS" files an evidence case.
2. **Food inspector (stretch).** Read a halal label and its certificate number; backtrack a food poisoning episode through saved food photos and receipts by date. The IMU detects when the device is lifted or put down (angkat/letak) to trigger a capture.

## Architecture

```
 ScamSOS web app (Next.js from the Agora quickstart) = command centre, on the Mac
 ┌──────────────────────────────────────────────────────────────────────┐
 │ twin: PandAI face · radar · sensors · last verdict                    │
 │ voice agent panel (Agora RTC, transcript)                             │
 │ cases (SekerinShotto)                                                 │
 │                                                                       │
 │ /api/chat/completions  custom LLM: Claude + tools ◄──── Agora cloud   │
 │ /api/device/*          bridge to the device over the LAN              │
 │ /api/radar             reads reapan scan.json                         │
 │ /api/evidence          SekerinShotto search, related, case (dry run)  │
 └──────────────────────────────────────────────────────────────────────┘
          ▲ public URL via cloudflared or Tailscale Funnel (Agora only)
          │
          ▼ HTTP on our own hotspot
   ESP-Mosaico: Lua script with http_server
   GET /sensors, POST /capture, POST /face, POST /radar, POST /verdict
```

Design choices:
- **The Mac drives the device.** The Lua module list has `http_server` but no HTTP client, so the web app calls the device, not the other way round.
- **Claude runs on the Mac, not on the board.** API keys and SekerinShotto data stay on the Mac; the board's `trial` LLM provider is never used.
- **Agora handles voice in the browser, not on the device.** Agora's ESP32 SDK needs custom firmware, which would replace ESP-Claw.
- **The face is rendered on the Mac.** Port the PandAI blob to TypeScript for the web app (a canvas, live) and pre-render each mood to PNG frames for the device. A ray-marched blob in Lua on the board would be too slow.

## Phases

One phase per commit, with a review stop between phases. Phases 0 to 4 make a demo; 5 and 6 improve it; 7 is a stretch.

0. **Spike.** Device: from the Lua scripts already on the board and the ESP-Claw docs, confirm the chip, a camera capture, drawing an image, an `http_server` route and a button event. Web: Agora account, quickstart running locally. Done when a Lua test script answers HTTP and draws on the screen, and a quickstart voice conversation works.
1. **ScamSOS shell.** Scaffold from the quickstart, rename, command-centre layout with an empty twin panel. Point the agent's LLM at our `/api/chat/completions` with Claude. Done when the voice agent answers as ScamSOS through Claude.
2. **Twin and face.** Device bridge, sensors on the twin, PandAI face on both screens following one mood. Done when changing the mood on the web app changes the device face.
3. **Radar.** reapan `scan.json` drawn on the twin and on the device with the same rings. Done when both show the same nodes.
4. **Inspect loop (hero).** Button or lift, capture, Claude vision, scam signals, verdict on the device (face, LEDs) and the twin. Done when a sample scam SMS photo gives a verdict on both within 15 seconds.
5. **Evidence and SOS.** SekerinShotto `search` and `related` for corroboration; SOS creates a case as a dry run, committed only on a tap in the web app. Done when one capture becomes a case with related notes.
6. **Voice tools.** The Agora agent can call "inspect now", "what is around me" and "open a case" (open runs as a dry run). Done when the inspect loop runs from a spoken request.
7. **Food mode (stretch).** Halal label reading, food poisoning backtrack. Done when a label photo gives the certificate number and a backtrack lists the matching notes.
8. **Demo.** Script, a recorded fallback video, the pitch.

## Risks, worst first

- **Scope.** Four existing projects, Agora and new hardware, with the deadline unknown. Cut at phase 4 if time is short.
- **Agora's cloud must reach our custom LLM endpoint**, so a public tunnel opens a route into a Mac that can read the SekerinShotto vault. The endpoint needs a bearer secret, read-only tools only, and nothing is committed from voice alone.
- **Overclaiming.** No model can reliably detect a deepfake or a fake from a photo of a screen. ScamSOS reports scam signals and evidence, never "verified fake" or "verified real". Food mode reports what the label says and the certificate number, never "this is halal".
- **The device Lua API is unknown to us.** The whole bridge depends on `http_server` working from Lua; phase 0 settles it.
- **Privacy in the voice path.** By default the quickstart sends speech to Agora's reseller vendors (Deepgram STT, OpenAI LLM, MiniMax TTS). The LLM moves to our endpoint; STT and TTS still leave the Mac.
- **The radar fits scams weakly.** It shows what is around you; reapan's own design rules out tracking a device over time, so it cannot answer "is someone following me".
- **The device web UI has no login.** Demo on our own hotspot only.

## Verified so far

| Item | Status |
|---|---|
| Device on USB and Wi-Fi, HTTP API, no login | verified |
| ESP-Claw LLM backends include `anthropic_compatible` | verified (not used in this plan) |
| Lua modules: camera, vision, audio, imu, button, display, lvgl, http_server, led_strip | listed by the API, not exercised |
| Lua HTTP client | not in the module list |
| IMU fitted to this board, chip model | not verified |
| Agora quickstart has a custom LLM route (`app/api/chat/completions`) and BYOK settings | verified from the repo |
| Node 24, pnpm, cloudflared, Tailscale on the Mac | verified |
| Agora CLI 0.2.10, signed in, one project | verified |
| An existing ScamSOS project | none found on disk or in GitHub repos; it starts from the quickstart |
| This repo | public on GitHub; `.env*` files are ignored and must stay out of it |

## Open questions

- Deadline and judging criteria.
- An Anthropic API key (goes in `.env.local`, never committed).
- Is the reading of "identical" right (one twin state drawn the same everywhere)?
- Does the quickstart get scaffolded into this repo's root, or into a `web/` folder beside the device code? The plan assumes `web/`.
