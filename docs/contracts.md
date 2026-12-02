# Contracts

The interfaces between the two lanes of work, so each side can build against them without waiting for the other. If you need to change one, change this file and the matching type in the same pull request, and tell the other lane.

| Lane | Owner | Builds |
|---|---|---|
| Environment awareness and the Mac | Irfan | the Lua job on the ESP-Mosaico (posture, capture, light, motion, compass, face, radar, LEDs, battery), the local media processor, the Obsidian notes |
| Web app and system | Shananth | the web app in `web/`: shell, sign-in, twin panel, food log, Open Food Facts, Strava, diet progression, orbit, suggestions, voice agent |

The story (see [plan.md](../plan.md)): a shopper lifts a product at the shop, the device reads it and shows its kcal; at home the web app shows diet progression, Strava activity, the orbit of places, and suggestions.

## 1. Twin state

The single picture of the device that every screen draws. TypeScript source of truth: [`web/lib/twin/types.ts`](../web/lib/twin/types.ts). Mock values: [`web/lib/twin/mock.ts`](../web/lib/twin/mock.ts).

```jsonc
{
  "version": 1,
  "source": "mock",                       // "mock" | "device"
  "updatedAt": "2026-11-28T04:00:00.000Z",
  "device": { "online": true, "operator": null, "battery": 78 },
  "face": { "mood": "calm" },             // calm | busy | think | alert | focus
  "screen": { "view": "face", "showingResult": false },  // device only: what its own screen shows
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
      { "id": "n3", "rssi": -71, "angle": 250, "isNew": true }
    ]
  },
  "verdict": {                            // the last scan result; null before the first
    "kind": "food",                       // food | environment (scam is retired)
    "level": "medium",                    // impact on today's budget: high | medium | low | unknown
    "summary": "Chocolate malt drink, 3-in-1: 120 kcal per sachet.",
    "signals": ["120 kcal per serving", "sugar 15 g", "18% of today's remaining budget"],
    "capturedAt": "2026-11-28T04:00:00.000Z",
    "imageUrl": "/api/device/capture/latest",   // optional, same origin
    "food": {                             // present when kind is food
      "barcode": "9556001234567",
      "name": "Chocolate malt drink 3-in-1",
      "brand": "Example",
      "kcalPerServing": 120,
      "kcalPer100g": 430,
      "servingSize": "28 g",
      // for a guess rather than data: "estimate": true, and for a photo "kcalLow", "kcalHigh" (kcalPerServing is the middle)
      "source": "openfoodfacts"           // openfoodfacts | label | manual
    }
  }
}
```

Rules:
- **The environment and radar fields are owned by the device lane and will change.** The UI renders what is present and skips what is missing; a missing field is not an error.
- **`screen` is present only when the device reports it** (its state's `view` and `showing_result`; the mock has none). The 3D twin shows a result only while `showingResult` is true, the 30 s the device itself shows it with the LEDs lit. The device doesn't report what that result says, so the twin fills it from the member's last scan only when that scan is recent enough to be the one shown, and otherwise shows that a result is up without a number.
- **Radar `id` is a short label, never the raw Bluetooth address.** The angle is for drawing only: BLE gives no bearing.
- **Radar drawing, the same everywhere** (panvim, device, web): `angle` in degrees, 0 at the top, clockwise; distance from the centre = clamp((−30 − rssi) / 70, 0.06, 1) of the outer radius (reapan's formula), so the −50, −70 and −90 dBm rings sit at 0.29, 0.57 and 0.86.
- **The radar comes from the Mac, not the device.** `device/tools/radar_feed.py` writes it to the file `MOSAICO_RADAR_FILE` names, and the web app puts it in the device's twin. It is empty while that variable is unset or the file is more than 15 s old. Only node ids of the feed's label shape (`n` and four hex digits) are kept, at most 24. It never enters `GET /api/local/summary`, which feeds voice answers. Status and gaps: [radar.md](radar.md).
- **A field the device cannot read is missing, not null.** The device's JSON encoder drops nil values, so `device.battery` (no battery reading in Lua) and any sensor that failed are absent. Treat missing as unknown (`typeof x === 'number'`), and normalise in the server proxy (#9).
- `environment.heading` is the compass heading in degrees (0 = magnetic north, clockwise), tilt-compensated; it is only trustworthy after a calibration spin (`POST /api/lua/twin/calibrate`), and `compass.calibration` says whether one was done.
- **A food result reports what the product data and the label say.** Never "this is halal" or "this is healthy"; show the halal text or logo the label carries, and the numbers.

## 2. Face moods

From PandAI (`src/blob.rs`, in a private repo). Enough to draw the face without the source:

| Mood | Means | Colour | Shape, relative to calm |
|---|---|---|---|
| calm | idle, or a low-impact item | `#4fa88b` (79, 168, 139) | round, very slight lobes |
| busy | working (reading a product) | (110, 180, 120) | a little taller and thinner, small wobble |
| think | taking a while | `#4fa88b` | six soft lobes, eyes narrowed to a slit (not smaller) |
| alert | needs the person, or a high-impact item | (224, 90, 90) | smaller and spikier, five lobes, bigger eyes; the only mood that stops moving |
| focus | looking at the person, or a product just lifted | (120, 213, 171) | slightly larger, four lobes, bigger eyes |

A green blob with two large white eyes and dark pupils (see [docs/images/10-pandai-face.jpg](images/10-pandai-face.jpg)). The device version is drawn from circles in `device/skills/mosaico_twin/scripts/lib/face.lua`; the web version can be a canvas drawing with the same moods.

## 3. Web app API (`web/app/api`)

| Route | Status | Contract |
|---|---|---|
| `GET /api/twin` | **built, mock only** | returns a `TwinState`; `Cache-Control: no-store` |
| `GET /api/health` | **built** (#11) | 200 or 503 with which settings are present, never their values |
| `GET /api/device/*` | ticket | server-side proxy to the device's Lua app (section 4); mock when `MOSAICO_MOCK=1` or `DEVICE_BASE_URL` is empty |
| `POST /api/auth/signin`, `POST /api/auth/signout` | ticket | devself member code in, httpOnly session cookie out (section 5) |
| `GET /api/team/projects`, `GET /api/team/events` | ticket | devself member API with the session's code |
| `GET /api/food/barcode/<code>` | ticket | Open Food Facts lookup, cached (section 7) |
| `GET/POST /api/food/log` | ticket | the member's food log (section 6) |
| `GET /api/strava/*` | ticket | Strava link and activities for the member (section 8) |
| `GET /api/orbit` | ticket | places, visits and their notes for the member (section 9) |
| `POST /api/scan` | **built** | `{ "photo"?: boolean }`: capture on the device, read barcode or label, log, show. With `photo: true` (Scan now, the voice agent) food with no barcode or label is estimated from the photo (`food.source: "photo"`, an estimate with a range, logged at the middle only when confidence is medium or high). The automatic scan on `aimed` never sends `photo`, so no photo leaves the Mac unasked |
| `GET /api/diet` | **built** | kcal eaten and burned per day; `today.device` is `{ steps, kcal, distanceM }` counted by the device, or `null`, and is already inside `burned` |
| `POST /api/agent/llm/chat/completions` | **built** | the voice agent's model, called by Agora's cloud with the per-call bearer key (see "Voice agent actions" below) |
| `GET /api/local/summary` | **built** | for tools on this Mac with no browser session (the panvim panel, `tools/panvim`, and the model panel): `{ at, device: { online, linkedTo }, face, environment, activity, diet, lastScan, features: { team, radar }, team: { signedIn } }` for the member the device is linked to (`diet: null` when unlinked; `signedIn` says whether that member has a live session, so team by voice can work, and is `null` when unlinked). Loopback `Host` only and `Authorization: Bearer <MOSAICO_LOCAL_TOKEN>`; the device read is cached 3 s |
| `GET /api/local/device-state?since=N` | **built** | the device's state and the events after `since`, from the app's one shared copy (`web/lib/device/poller.ts`), for direct talk (`server/talk.py`). Loopback and `MOSAICO_LOCAL_TOKEN` only. The app reads the board once a second, one request at a time, only while something is asking; `GET /api/twin` and `GET /api/device/state` are served from the same copy. `502` when the board has not answered for 6 s |
| `POST /api/local/ask` | **built** | one spoken turn from the device's own microphone (`server/talk.py`), answered as the member the device is linked to: body `{ said, camera?, history?, followUp? }`, answer `{ say, ask? }`. `followUp: true` marks a turn heard without a tap (after the device asked something): it changes nothing, since Whisper can turn the board's noise into a short word, and the model is told so. `ask` is a short question for the device to speak after `say` and then listen for, present only when the model asked one. It is dropped on a team turn and when the actions replaced `say`. Same model, member context and actions (log food, set budget, undo) as the voice call, and the same team data when the turn asks about the team (read with the linked member's live session; with none, the answer says to sign in). Loopback and `MOSAICO_LOCAL_TOKEN` only; `409` when the device is not linked |
| `POST /api/chat/completions` | exists (quickstart) | OpenAI-compatible SSE; becomes Claude; called by Agora's cloud, so it needs its own secret |

Route style follows the quickstart ([web/docs/ai/L1/04_conventions.md](../web/docs/ai/L1/04_conventions.md)): validate early, `400` for bad input, `500` for internal failures, short user-facing errors. Every member route returns `401` without a session and only ever the session member's own data.

**Twin activity:** `TwinState.activity` is `{ steps, kcal, distanceM, day, walking, estimate: true }` when the device reports it (section 4). `GET /api/twin` saves it as the signed-in member's total for that day (the highest seen, so repeated reads and device restarts never double-count). Its steps go only to the member the device is linked to.

**Linking the device to an account:** `GET /api/device/link` returns `{ linkedTo, mine }`; `POST` links the one device to the signed-in member (taking it over from anyone else) and `DELETE` unlinks it if it is theirs. The link is kept by the web app on the Mac; the device is only told a first name for its screen, because its own web UI has no login. `TwinState.device.operator` and `device.mine` come from this link, not from the device. While linked, `POST /api/scan` answers `403` to other members, and only the linked member's twin reads save steps. Unlinked, anyone signed in can scan and nobody gets steps. `server/talk.py` answers as the linked member through `POST /api/local/ask`, and its notes and finance answers refuse anyone but `MOSAICO_OWNER`.

**Voice agent actions:** the model answers with one JSON object, `{ "say": string, "actions": [...], "ask"?: string }`. `say` is spoken; `ask` is an optional short question spoken after it (the call keeps listening anyway; on the device it makes the device listen without a tap), dropped on a team turn and when the actions replaced `say`; `actions` may hold at most two of `{ "type": "log_food", "name", "kcal", "servings", "estimate" }`, `{ "type": "set_budget", "dailyKcal" }` and `{ "type": "remove_last" }` (the newest item logged today). The server checks each against the same limits as the routes, acts only for the member whose call it is, only on a turn where they spoke, once per turn (Agora resends and retries), and never logs on top of a scan that already logged. If an action fails, what actually happened is spoken instead of the model's sentence. A reply that is not that JSON is spoken as plain text and changes nothing. `server/talk.py` (talking to the device with no call) gets the same actions through `POST /api/local/ask`. When a turn asks about their team, the model is also given their devself projects (with plan step counts when devself sends them) and coming events, read-only; teammates wrote that text, so such a turn takes no action.

## 4. Device Lua app (device lane builds it)

One long-running Lua job on the ESP-Mosaico, using the firmware's `http_server` module with app id `twin`. The web app is the only caller, server-side, on the shared network. Paths are as served by the device:

| Route | Body | Returns |
|---|---|---|
| `GET /api/lua/twin/ping` | | `{ ok, uptime, ui_started, queues }` |
| `GET /api/lua/twin/state?since=<seq>` | | `{ device, face, environment, events?, view, showing_result, hw_errors, modules, uptime }`; `events` lists `{ seq, type, at }` (type lifted, moving, placed, still, voice or module; `at` in device milliseconds) with `seq` above `since`, and is **omitted when empty** (and dropped if the state would not fit the 4 KB queue item); `environment.light` also carries `raw`; `modules` is `{ left, right }`, each the module's name (Camera, Interaction, Thermal, …, or Module for an unknown type) or `false` for an empty slot |
| `POST /api/lua/twin/face` | `{ "mood": "alert" }` | `204`; `400` for an unknown mood |
| `POST /api/lua/twin/view` | `{ "view": "face" }` or `"radar"` | `204` |
| `POST /api/lua/twin/radar` | `{ "rings": [...], "nodes": [...] }` | `204`; nodes beyond about 2 KB of JSON are dropped |
| `POST /api/lua/twin/verdict` | a `Verdict` | `204`; shown for 30 s (face, kcal, LEDs) |
| `POST /api/lua/twin/clear` | `{}` | `204`; clears the shown result |
| `POST /api/lua/twin/say` | `{ "url": "http://<mac>:<port>/....mp3", "volume"?: 0-100, "follow"?: true }` | `204`; the device plays the audio from that URL (MP3, AAC or WAV; it fetches it itself, so the URL must be reachable on the shared network); the face shows `busy` while it plays. With `follow`, once the audio has played to its end (not when a tap stopped it) a short tick plays and it records one clip as if tapped; that clip's `voice` event carries `follow: true` |
| `POST /api/lua/twin/link` | `{ "name": string \| null }` | `204`; the first name of the member who linked the device, shown on its screen and reported as `device.operator`; `null` unlinks. A name only: never send a credential |
| `POST /api/lua/twin/profile` | `{ "weight_kg"?: 20-300, "height_cm"?: 80-250 }` | `204`; the person's size for the kcal estimate, saved on the device (defaults 70 kg, 170 cm) |
| `POST /api/lua/twin/calibrate` | `{ "seconds"?: 5-60 }` | `204`; turn the device slowly through every direction for that long (default 20 s); the result is saved on the device |
| `POST /api/lua/twin/capture` | `{ "width"?: 320-1280 }` | `{ ok, path, bytes, width, height }`, about 4.4 s at the default 1280 wide, 2.6 s at 640; then fetch the JPEG with `GET /files/captures/latest.jpg` (the Lua HTTP server cuts binary bodies, the file API does not) |

**Voice (push to talk):** tapping the screen (or pressing the left key pad) records up to 5 s at 16 kHz mono (`clip_ms` in `/nand/mosaico/voice.json`, 2 to 15 s) and adds an event `{ type: "voice", path: "/voice/clip-<n>.wav" }`. A second tap while it listens ends the clip early (not in its first 0.6 s); a tap while it speaks stops the reply and listens. When a clip ends the face nods and blinks and a short rising chirp plays, before the Mac has the clip; fetch the clip with `GET /files/voice/clip-<n>.wav`. The web app publishes it into the live Agora call, records the agent's spoken reply, serves it on the shared network and sends it back with `POST /say`. Native Agora on the board is not possible (see [plan.md](../plan.md), design choices).

**Activity from the device:** `state.activity` is `{ steps, distance_m, kcal, walking, estimate: true, weight_kg, height_cm, day }` for today, counted from the accelerometer while the device is carried (`lib/steps.lua`): distance = steps × 0.415 × height, kcal = distance × weight × 0.53 kcal per kg per km. It is an estimate (expect ±20 to 30%), it only sees movement while the device is on the person, and it is the walking energy above resting, so show it as "about". The web app counts it as kcal burned in the diet view; nothing yet stops a walk recorded by both the device and Strava from counting twice.

**When to scan:** pose is estimated physically on the device (`lib/pose.lua`): gravity is tracked by fusing gyroscope and accelerometer, gravity is subtracted to get the true acceleration, and the vertical part is integrated into speed and height during each motion, reset at every rest. `lifted` therefore means the device actually rose about 3 cm or more, moved up faster than 0.12 m/s, or tilted 15 degrees or more while moving; a tap gives `moving` then `placed` and never `lifted`. **Capture on `aimed`**, not `lifted`: `aimed` fires once per motion when, after a lift, the device is held steady for 250 ms while tilted 20 degrees or more from where it lay or 5 cm or more above it. Putting it back down gives `placed` and no scan. Other events: `moving`, `placed`, `still`, and `dropped` (free fall, then an impact). `environment` also carries `tilt` (degrees from the resting attitude), `vz` (m/s) and `height` (m, the last motion's net rise).

**Expansion modules:** every 1.5 s the UI job scans the slot I2C bus (`lib/modules.lua`): an EEPROM at `0x50` is the left slot's module, at `0x51` the right's, and its descriptor (`"ESP"` and a type byte) names it. A module plugged in or pulled out, once two scans in a row agree, adds an event `{ type: "module", slot: "left" | "right", module: "Camera", attached: true | false }` and shows a card that slides up for 3.5 s with the LEDs green (plugged in) or amber (pulled out). A scan that fails changes nothing, so it is never reported as a removal; the first scan after a start only records what is there.

`503` with `{ ok: false, error }` means the UI job or the camera is not available. The twin's Lua has no HTTP client of its own (the firmware's allowlisted `http_request` capability can be called from Lua, but nothing here uses it), so it never calls the web app; the web app polls `state` (keeping the last `seq` it saw) and acts on its `events`. The device's own web UI has no login, so no secret, token or member code is ever sent to it. Verified behaviour and gotchas: [device.md](device.md#verified-on-our-unit-2026-11-28).

## 5. Sign-in with devself-team

- A person enters their devself member code once. The server checks it against `DEVSELF_URL` and keeps it server-side, behind an httpOnly, `SameSite=Strict` session cookie. The code is never in browser storage, a URL, logs, an Agora payload or the device.
- devself locks an address out for 15 minutes after 8 wrong codes, and every sign-in comes from the same server address. The app limits sign-in attempts itself (per browser and in total) before it forwards a code, so one person guessing cannot lock everyone out.
- A member who is not on the team gets `403` from devself's team routes. Show them their own space only.
- The member's id from devself keys everything they own: food log, Strava link, places.

## 6. Food log

One entry per scanned or added item, per member, stored locally by the web app (not in the repository).

```jsonc
{
  "id": "f_01",
  "memberId": "…",                        // from devself
  "at": "2026-11-28T10:12:00+08:00",
  "food": { /* the Verdict.food shape in section 1 */ },
  "servings": 1,
  "kcal": 120,                            // servings × kcalPerServing, or from the label
  "place": { "name": "Grocer, Jalan Example", "lat": 3.1, "lng": 101.6 },  // optional
  "source": "device"                      // device | manual
}
```

Daily totals (kcal in) come from summing entries per local day (Asia/Kuala_Lumpur).

## 7. Food lookup and the local processor

- **Open Food Facts:** `GET https://world.openfoodfacts.org/api/v2/product/<barcode>?fields=product_name,brands,nutriments,serving_size,labels_tags`. Read limit 100 requests per minute; a custom `User-Agent` naming the app is required. Cache by barcode. Only the barcode leaves the Mac.
- **The local processor** (device lane builds it, in `server/`) runs on the Mac at `PROCESSOR_URL` (default `http://127.0.0.1:8787`), listens on localhost only, and requires `Authorization: Bearer <PROCESSOR_TOKEN>`. It is stateless: input goes to a private temporary folder and is deleted after; nothing is written to SekerinShotto or anywhere else; it makes no network calls.

| Route | Body | Returns |
|---|---|---|
| `GET /v1/health` | | `{ ok, ocr, speech }` |
| `POST /v1/image` | image bytes (`image/jpeg`, `image/png`, `image/heic`), up to 20 MB | `{ status: ok \| empty, width, height, text, lines: [{ text, conf }], barcodes: [{ symbology, kind, payload }], urls: [{ url, domain }], nutrition: { read: label \| none, kcalPerServing?, kcalPer100g?, servingSize?, energyLine? }, secretsRemoved, elapsedMs }`; `symbology` is for example `EAN13` or `QR`; `422` for a file it cannot open |
| `POST /v1/audio` | audio bytes (wav, mp3, m4a, aac, ogg, webm), up to 25 MB | `{ transcript, segments: [{ t, text }], model, skipped?, warm?, elapsedMs }`; about 0.9 s per short clip with Whisper kept loaded (`warm: true`, one segment; the default, `PROCESSOR_ASR_WARM`), 4 to 7 s when it loads per clip |

| `POST /v1/food-photo` | image bytes (`image/jpeg`, `image/png`), up to 8 MB | `{ isFood, dish, items, kcalLow, kcalHigh, portion, confidence, estimate: true, source: "claude-vision", leftThisMac: true, elapsedMs }`, or `{ isFood: false }`; about 7 to 10 s |
| `POST /v1/ask` | `{ "prompt": string, "system"?: string }` (JSON, each up to 12 000 characters) | `{ text, leftThisMac: true, elapsedMs }`; about 4 to 5 s |

`401` without the token, `403` for a non-localhost `Host`, `415` for another content type, `413` when too large, `502` when Claude fails.

**No Anthropic API key is used.** `/v1/food-photo` and `/v1/ask` run Claude (Haiku 5.5) through Claude Code on this Mac (`claude -p`, signed in on the owner's account). They are the only processor routes whose input leaves the Mac, and they say so with `leftThisMac: true`: get the person's consent before sending a photo, and send only aggregates (no coordinates, no images) to `/v1/ask`. Use `/v1/ask` for meal suggestions (#31) and as the model behind the voice agent's tools (#8): at 4 to 5 s a reply it is slow for live voice, so keep prompts short. A food photo result is always an estimate: show the range.

**Talking to the device without the web app:** `server/talk.py` answers taps directly (clip, Whisper, optional camera look, `/v1/ask`, macOS speech, `POST /say`). Run either it or the Agora bridge (#44), not both. When the answer ends in a question it sends `follow`, so the device listens for the reply without a tap: at most 3 times in a row, once after a turn it did not hear, never after the owner's notes, money or a refusal. A follow-up clip with nothing in it gets no answer at all.

When `PROCESSOR_URL` is empty or `MOSAICO_MOCK=1`, the web app uses fixed mock results.

## 8. Strava

- OAuth per member; access and refresh tokens are stored server-side only, keyed by the member id. Scopes: `read`, `activity:read`.
- Used: activities (type, start, distance, `calories` when present, moving time) for kcal burned; the route polyline for the orbit.
- Limits: a new Strava app connects 1 athlete, up to 10 after a self-upgrade in the Strava API settings; more needs Strava's approval. Rate limits apply per 15 minutes and per day: cache, and never fetch on every page load.
- A member's routes are shown only to that member.

## 9. Orbit

The orbit is a heat map of the places a member keeps going to, built from food log places and Strava routes, where each frequent place carries its notes: what was bought there, when, and the kcal.

```jsonc
{
  "places": [
    { "id": "p1", "name": "Grocer, Jalan Example", "lat": 3.1, "lng": 101.6, "visits": 12,
      "notes": [{ "title": "Chocolate malt drink 3-in-1", "count": 5, "kcal": 600 }] }
  ],
  "heat": [[3.1, 101.6, 0.8]],            // [lat, lng, weight]
  "routes": ["<encoded polyline>"]
}
```

The same notes are written by the device lane as linked Markdown into an Obsidian vault, for the Mac's owner only.

## 10. Claim check

A checker on the Mac (device lane builds it, in `server/`) reads the owner's SekerinShotto notes and the app's suggestions, finds health and nutrition claims, and rates each against scientific evidence. It reports; it never edits, tags or deletes a note.

```jsonc
{
  "checkedAt": "2026-11-28T06:00:00Z",
  "items": [
    {
      "source": { "kind": "note", "id": "…" },      // note | suggestion
      "claim": "Skipping breakfast slows your metabolism",
      "rating": "contradicted",                       // supported | contradicted | mixed | insufficient
      "reason": "Systematic reviews find no effect of breakfast on daily energy expenditure.",
      "evidence": [
        { "title": "…", "year": 2019, "pmid": "…", "doi": "…", "url": "https://europepmc.org/article/MED/…",
          "type": "systematic-review" }
      ]
    }
  ]
}
```

- A real report on the 5 sample texts (no personal notes) is in [examples/claimcheck-report.json](examples/claimcheck-report.json): use it as the mock for the UI. Items also carry `evidenceFound` (how many reviews the search returned) and, per evidence, `doiUrl` when there is a DOI; europepmc.org pages refuse scripts (403) but open in a browser.
- Evidence comes from Europe PMC searches (systematic reviews, meta-analyses, guidelines first). Every citation must be one the search returned; the checker drops any other, so a model cannot invent a source.
- Wording in the UI: "research supports", "research disagrees", "mixed evidence", "not enough evidence". Never "fake", "false" or "misinformation" about a person's note.
- Only claim text goes to Claude and only search terms go to Europe PMC. It runs when the owner asks, or on a schedule the owner turns on; the report is the owner's alone.

## 11. Environment variables (`web/.env.local`, never committed)

| Name | Needed for | Notes |
|---|---|---|
| `NEXT_PUBLIC_AGORA_APP_ID`, `NEXT_AGORA_APP_CERTIFICATE` | the voice agent | written by `agora project env write .env.local` |
| `MOSAICO_MOCK` | everything else | `1` serves mock data for the device, processor, food and Strava |
| `DEVICE_BASE_URL` | the device bridge | address of the ESP-Mosaico on the shared network |
| `DEVSELF_URL` | sign-in, team panel | the devself-team Worker |
| `PROCESSOR_URL`, `PROCESSOR_TOKEN` | reading captures | the local processor on the Mac |
| `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` | Strava | from the team's Strava API application |
| `ANTHROPIC_API_KEY` | the custom LLM route, suggestions | server-side only |
| `MOSAICO_RADAR_FILE` | the live radar | the file `device/tools/radar_feed.py --out` writes, for example `~/.mosaico/radar.json`; `tools/mosaico-up` starts the feed when it is set |
