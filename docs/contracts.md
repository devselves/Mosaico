# Contracts

The interfaces between the two lanes of work, so each side can build against them without waiting for the other. If you need to change one, change this file and the matching type in the same pull request, and tell the other lane.

| Lane | Owner | Builds |
|---|---|---|
| Environment awareness (device) | Irfan | the Lua job on the ESP-Mosaico, IMU, light, motion, compass, the radar feed, the face on the device |
| Web app and system | Shananth | ScamSOS in `web/`: shell, sign-in, the twin panel, the team panel, the voice agent, the API routes |

## 1. Twin state

The single picture of the device that every screen draws. TypeScript source of truth: [`web/lib/twin/types.ts`](../web/lib/twin/types.ts). Mock values: [`web/lib/twin/mock.ts`](../web/lib/twin/mock.ts).

```jsonc
{
  "version": 1,
  "source": "mock",                       // "mock" | "device"
  "updatedAt": "2026-11-28T04:00:00.000Z",
  "device": { "online": true, "operator": null, "battery": 78 },
  "face": { "mood": "calm" },             // calm | busy | think | alert | focus
  "environment": {                        // device lane; every field may be missing
    "motion": { "detected": false },      // PIR
    "light": { "percent": 52 },           // LDR, 0-100
    "pose": "still",                      // lifted | placed | moving | still (IMU)
    "accel": { "x": 0.01, "y": -0.02, "z": 1.0 },  // g
    "heading": 135,                       // degrees, compass
    "surface": "…"                        // meaning not decided yet
  },
  "radar": {
    "rings": [-50, -70, -90],             // dBm, strongest first
    "scannedAt": "2026-11-28T04:00:00.000Z",
    "nodes": [
      { "id": "n1", "name": "My headphones", "rssi": -48, "angle": 30, "owned": true },
      { "id": "n3", "name": "Unknown tag", "rssi": -71, "angle": 250, "isNew": true }
    ]
  },
  "verdict": {                            // null when nothing has been inspected
    "kind": "scam",                       // scam | food | environment
    "level": "high",                      // high | medium | low | unknown
    "summary": "Message asks for an urgent bank transfer from an unknown sender.",
    "signals": ["urgency", "payment request"],
    "capturedAt": "2026-11-28T04:00:00.000Z",
    "imageUrl": "/api/device/capture/latest"   // optional, same origin
  }
}
```

Rules:
- **The environment and radar fields are owned by the device lane and will change.** The UI renders what is present and skips what is missing; a missing field is not an error.
- **Radar `id` is a short label, never the raw Bluetooth address.** The angle is for drawing only: BLE gives no bearing, so the UI must not suggest a direction.
- **A verdict reports signals and evidence.** Never show "verified fake", "verified real" or "this is halal". Food mode shows what the label says and its certificate number.

## 2. Face moods

From PandAI (`src/blob.rs`, in a private repo). Enough to draw the face without the source:

| Mood | Means | Colour | Shape, relative to calm |
|---|---|---|---|
| calm | idle | `#4fa88b` (79, 168, 139) | round, very slight lobes |
| busy | working | (110, 180, 120) | a little taller and thinner, small wobble |
| think | taking a while | `#4fa88b` | six soft lobes, eyes narrowed to a slit (not smaller) |
| alert | needs the person, or a high-risk verdict | (224, 90, 90) | smaller and spikier, five lobes, bigger eyes; the only mood that stops moving |
| focus | looking at the person | (120, 213, 171) | slightly larger, four lobes, bigger eyes |

A green blob with two large white eyes and dark pupils (see [docs/images/10-pandai-face.jpg](images/10-pandai-face.jpg)). The web version can be a canvas drawing with these moods; it does not have to ray-march like the terminal one.

## 3. Web app API (`web/app/api`)

| Route | Status | Contract |
|---|---|---|
| `GET /api/twin` | **built, mock only** | returns a `TwinState`; `Cache-Control: no-store` |
| `GET /api/device/*` | ticket | server-side proxy to the device's Lua app (section 4); falls back to mock when `MOSAICO_MOCK=1` or `DEVICE_BASE_URL` is empty |
| `POST /api/auth/signin`, `POST /api/auth/signout` | ticket | devself member code in, httpOnly session cookie out (section 5) |
| `GET /api/team/projects`, `GET /api/team/events` | ticket | devself member API with the session's code |
| `POST /api/chat/completions` | exists (quickstart) | OpenAI-compatible SSE; becomes Claude with tools; called by Agora's cloud, so it needs its own secret |
| `GET /api/evidence/search` | ticket, blocked | SekerinShotto search; owner only; mock results when `MOSAICO_MOCK=1` |

Route style follows the quickstart ([web/docs/ai/L1/04_conventions.md](../web/docs/ai/L1/04_conventions.md)): validate early, `400` for bad input, `500` for internal failures, short user-facing errors.

## 4. Device Lua app (device lane builds it)

One long-running Lua job on the ESP-Mosaico, using the firmware's `http_server` module with app id `twin`. The web app is the only caller, server-side, on the LAN. Paths are as served by the device:

| Route | Body | Returns |
|---|---|---|
| `GET /api/lua/twin/state` | | `{ device, face, environment }` parts of the twin state as the device sees them |
| `POST /api/lua/twin/face` | `{ "mood": "alert" }` | `204`; the device face changes |
| `POST /api/lua/twin/radar` | `{ "rings": [...], "nodes": [...] }` | `204`; the device redraws its radar |
| `POST /api/lua/twin/verdict` | a `Verdict` | `204`; the device shows it (face, LEDs, vibration) |
| `POST /api/lua/twin/capture` | `{}` | the camera frame bytes, with its content type |

The device has no HTTP client, so it never calls the web app; the web app polls `state`. The device's own web UI has no login, so no secret, token or member code is ever sent to it.

## 5. Sign-in with devself-team

- A person enters their devself member code once. The server checks it against `DEVSELF_URL` and keeps it server-side, behind an httpOnly, `SameSite=Strict` session cookie. The code is never in browser storage, a URL, logs, an Agora payload or the device.
- devself locks an address out for 15 minutes after 8 wrong codes, and every ScamSOS sign-in comes from the same server address. ScamSOS limits sign-in attempts itself (per browser and in total) before it forwards a code, so one person guessing cannot lock everyone out.
- A member who is not on the team gets `403` from devself's team routes. Show them their own space only.
- SekerinShotto evidence is the owner's private vault: only the owner's session may reach it.

## 6. Environment variables (`web/.env.local`, never committed)

| Name | Needed for | Notes |
|---|---|---|
| `NEXT_PUBLIC_AGORA_APP_ID`, `NEXT_AGORA_APP_CERTIFICATE` | the voice agent | written by `agora project env write .env.local` |
| `MOSAICO_MOCK` | everything else | `1` serves mock twin and evidence data |
| `DEVICE_BASE_URL` | the device bridge | LAN address of the ESP-Mosaico |
| `DEVSELF_URL` | sign-in, team panel | the devself-team Worker |
| `ANTHROPIC_API_KEY` | the custom LLM route | server-side only |
