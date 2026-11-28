# Sketches and reference images

The photos and screenshots the plan was built from, with a transcription of each and what the plan takes from it. Handwriting transcriptions are best readings; a `?` marks a word that is not certain. Images are resized to 1500 px and stripped of metadata.

## The device

### 01 · Front, with the Module-Interaction board

![Device front](images/01-device-front.jpg)

- ESP-Mosaico core with a touch screen, a camera module on the left ("Please plug it into the LEFT side of ESP-Mosaico. Rotate clockwise to focus far.") and the Module-Interaction v1.1 board on the right.
- Module-Interaction: LED 0 to 3, LED 4 and 5 under two touch and key pads, a PIR sensor (white dome), an LDR and an IR emitter.
- The stock demo screen shows `Right connected`, PIR `MOTION`, LDR `52%`, IR `OFF`.

Taken into the plan: the sensors and LEDs available without reflashing (see [device.md](device.md)).

### 02 · Back, with the pin header

![Device back](images/02-device-back-pins.jpg)

- Core pads: GND, BOOT, RST, RX, TX, 5V, GND. The module has an I2C EEPROM (pads 3V3, GND, WP, SCL, SDA), most likely how the core identifies which module is attached.
- "Flip over before inserting" on the camera module.

### 03 · Debug screen

![Debug screen](images/03-device-debug-live-logs.jpg)

- "Live Logs in WebUI" is on: "Allow network access to device logs. Logs may contain private information."

Taken into the plan: logs are readable over the network at `/ws/logs`, which is useful in the spike and is one more reason to demo on our own hotspot.

### 04 · AI Model screen

![AI Model screen](images/04-device-ai-model-settings.jpg)

- Backend `openai_compatible`, model `device-chat`, base URL "Not configured", capabilities "Tools On · Vision On", and the web UI address with a QR code.

Taken into the plan: the board's own LLM is on the `trial` provider, so Claude runs on the Mac instead (see [plan.md](../plan.md), design choices).

## The notebook

### 05 · Architecture sketch

![Architecture sketch](images/05-notebook-architecture.jpg)

Transcription:

```
                Devself-team
      publish ─/  \
       local        server ── skill
         ↑ ← endpoint         MCP
   SekerinShotto               │
         $            connector { LLM, Gemini, Claude }
                                ESP-Mosaico

   AI voice  ←── complete physical AI
   AI vision
   IMU       ←──
```

- `$` under SekerinShotto: meaning not certain (cost, or a paid tier).

Taken into the plan: SekerinShotto behind a local endpoint; skills and MCP; an LLM connector that can switch between Claude and Gemini; voice, vision and the IMU as the "complete physical AI" on the device.

### 06 · Use cases

![Use cases](images/06-notebook-use-cases.jpg)

Transcription, page ① (use case):

```
person holding the device ──► a target ◄── a person with a phone
image / voice / video  ──► analyse
server = laptop (Mac)
fake detection / AI corroboration
BLE reader  (a signal trace)
webapp ScamSOS
```

Transcription, page ② (environment):

```
[a label]  labeling food: halal / tak (halal or not)
           backtrack food poisoning
② Environment awareness
   IMU = xyz (letak / angkat: put down / lift up)
   surface C (?)
```

Taken into the plan: ScamSOS as the hero use case and the web app's name; the Mac as the server; BLE as the radar; food labelling and food poisoning backtrack as the stretch mode; lift and put-down from the IMU as a capture trigger.

## The existing projects

### 07, 08, 09 · SekerinShotto boards in panvim

![SekerinShotto topics](images/07-panvim-sekerinshotto-topics.jpg)
![SekerinShotto kinds](images/08-panvim-sekerinshotto-kinds.jpg)
![SekerinShotto board](images/09-panvim-sekerinshotto-board.jpg)

Counts at the time of the photos (2026-11-28):

| Kind | Notes | | Topic | Notes |
|---|---|---|---|---|
| social | 2352 | | topic/code | 1338 |
| slide | 319 | | topic/ai | 832 |
| web | 224 | | topic/security | 812 |
| screenshot | 202 | | topic/learning | 595 |
| chat | 90 | | topic/event | 357 |
| photo | 89 | | topic/hardware | 200 |
| email | 49 | | topic/shopping | 137 |
| receipt | 41 | | topic/cyberdsa-2026 | 121 |
| game | 37 | | topic/finance | 102 |
| document | 34 | | topic/design | 86 |
| shopping | 25 | | topic/jobs | 85 |
| code | 24 | | topic/form | 67 |
| recording | 24 | | topic/health | 62 |
| system | 20 | | topic/travel | 5 |
| map | 8 | | | |

Taken into the plan: `topic/security` (812) is the corpus ScamSOS corroborates against; `topic/health`, `receipt` and `photo` feed the food poisoning backtrack. A device finding should land in SekerinShotto with a kind and topics, so it shows up on these same boards.

### 10 · PandAI face

![PandAI face](images/10-pandai-face.jpg)

- PandAI's character: a green blob with two large eyes, ray-marched in terminal glyphs (`~/Projects/Hobby/PandAI/src/blob.rs`), with moods CALM, BUSY, THINK, ALERT and FOCUS.

Taken into the plan: the companion's face on the device and on the web app twin.

### 11 · reapan radar

![reapan radar](images/11-reapan-radar.jpg)

- `device-mcp radar`, rings at -50, -70 and -90 dBm, each nearby BLE device as a numbered node; the angle is arbitrary, not a bearing.

Taken into the plan: the radar view on the device and on the twin, drawn with the same rings.
