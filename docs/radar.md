# Radar

The radar shows what is nearby: Bluetooth LE devices around the Mac, drawn as dots on rings. BLE gives a signal strength and no direction, so a dot's distance from the centre means signal strength and its angle means nothing (a stable hash, for drawing only). Lua on the board has no BLE, so the Mac does the scanning with reapan (the `device-mcp` project) and pushes the result.

Status as of 2026-12-03:
- The feed now reaches both the board and the web app, and `tools/mosaico-up` starts it.
- A button in the Twin panel puts the radar on the board's screen and the face back.
- The drawing is built and tested on the board, in the web panel and in the 3D twin.
- **Real nodes have not been seen on any screen yet.** That needs the steps in [Run it](#run-it) on the Mac.

## How it fits together

```
radar-popup (reapan: scans BLE only while its popup is open)
   │ writes ~/.local/share/device-mcp/scan.json
   ▼
device/tools/radar_feed.py --every 2   (started by tools/mosaico-up when MOSAICO_RADAR_FILE is set)
   │                                   │
   │ --out MOSAICO_RADAR_FILE          │ --device: POST /api/lua/twin/radar, only when the picture changes
   ▼                                   ▼
web app: GET /api/twin                 board: twin.lua ──▶ ui.lua keeps it
   │ device's twin.radar               │
   ▼                                   ▼
Twin panel (2D radar, Nearby list)     board screen, only while the view is "radar"
and the 3D twin's screen               and no scan result is up
```

## What is built

| Part | Where | State |
|---|---|---|
| Feed from reapan | `device/tools/radar_feed.py` | Built and tested (`device/tests/test_radar_feed.py`). Reads `scan.json`, groups a device's rotating addresses by reapan's group key, keeps the strongest signal, and writes `{rings, nodes, scannedAt}`. |
| Posting to the board | `radar_feed.py` (`Sender`) | Built and tested. The board shares a 4-slot command queue with the voice job, so the feed posts only when a node comes, goes, changes its flags or moves 5 dB or more. It posts at most every 4 s, and repeats an unchanged radar every 60 s in case the board restarted. The file is written every 2 s. |
| Web reader | `web/lib/twin/radar-feed.ts` | Built and checked (`verifyRadarFeed`). Used only for the device's twin, so mock data never mixes in. It keeps nodes whose id has the feed's label shape (never an address), with a numeric signal, at most 24, names cut to 40 characters. The radar is empty when the file is missing, malformed or more than 15 s old. |
| Placement rule | `device/skills/mosaico_twin/scripts/lib/radar.lua`, `web/lib/twin/radar.ts` | Built and tested on both sides. The same rule as reapan and panvim: angle 0 at the top, clockwise; distance from the centre = clamp((−30 − rssi) / 70, 0.06, 1) of the outer radius, so the −50, −70 and −90 dBm rings sit at 0.29, 0.57 and 0.86. The contract is in [contracts.md](contracts.md), section 1. |
| Board routes | `twin.lua`: `POST /radar`, `POST /view` | Built; the board accepts them and its state reports the view. `/radar` drops nodes from the end of the list until the message fits the 2048-byte queue item; the feed puts the weakest last. |
| Board drawing | `ui.lua` + `lib/radar.lua` | Built and tested on the Mac with a fake screen. Rings, a centre dot, then one dot per node: green for a device registered as owned, larger orange for a new one, grey for the rest. **Not yet seen on the board's screen.** |
| Web panel | `web/components/TwinRadar.tsx` in `TwinPanel.tsx` | Built and checked (`verifyRadarPlacement`). The six strongest nodes are numbered to match the Nearby list. |
| Screen switch | `TwinPanel.tsx`: "Radar on the device" / "Face on the device" | Built; it posts `view` through the members-only device proxy. It shows only for a live device that reports its screen, so never on mock data. Type checked and built; not yet clicked against the board. |
| 3D twin | `web/lib/twin/three-twin.ts`, `scene.ts` | Built and checked (`verify-twin-scene.ts`). Its screen switches to the radar when the board reports `view: "radar"`, and draws the twin state's rings and nodes. |
| Model panel | `GET /api/local/summary` `features.radar` | On while `MOSAICO_RADAR_FILE` is set, which marks "radar feed to the board" done in `tools/model`. |

## Privacy

- No raw Bluetooth address leaves `radar_feed.py`. A node's `id` is a short hash label (`n` and four hex digits), and the web reader drops anything else.
- A stranger's advertised name never leaves it either. A node carries a name only when the user registered that device in reapan, as owned or ambient.
- **Those registered names are shown to every signed-in member** in the Twin panel, teammates included. The model panel classes this data as member level. If they should be the owner's only, the web reader has to drop `name` for anyone else.
- The label and angle are stable: the same device gets the same ones every time, so it can be recognised from day to day. That makes them a pseudonym, not anonymity.
- The radar stays on the Mac, the board and the web app. It is left out of `GET /api/local/summary` on purpose, because that summary feeds voice answers and anyone can tap the board. It must not go to the team board.
- reapan scans only while its popup is open ("a scan you are not looking at should not run"). Mosaico keeps that: nothing here starts the scanner.

## Gaps

1. **Nothing has been seen on a screen yet.** The web side is checked with fake feeds and the board side with a fake screen.
2. **Board load is not measured.** The feed's posts share the board with the web app's reads (about one a second) and the voice job. Compare the model panel's stall count with the feed on and off. If stalls rise, drop `--device` from `tools/mosaico-up` and post only while the view is the radar.

## Run it

1. Add this line to `web/.env.local` (any path outside the repository):

   ```bash
   MOSAICO_RADAR_FILE=~/.mosaico/radar.json
   ```

2. From Terminal.app (not tmux), with the Mac on the board's network and kept awake, run `tools/mosaico-up`. It restarts the web app, direct talk and the feed. `tools/mosaico-up status` then shows `radar feed running`.
3. Open `radar-popup` and leave it open. `status` shows `BLE scanner scanning` while it is.
4. The Twin panel's Nearby list and radar fill within a few seconds.
5. Click **Radar on the device** in the Twin panel's Nearby section, and **Face on the device** to go back. Without the web app:

   ```bash
   export MOSAICO_URL=http://<device-ip>     # never commit it
   python3 device/tools/mosaico.py twin POST view '{"view":"radar"}'
   python3 device/tools/mosaico.py twin POST view '{"view":"face"}'
   ```

The board shows the radar only while no scan result is up (a result takes the screen for 30 s). The feed logs only changes, to `~/Library/Logs/mosaico/radar.log`.

## Tests

```bash
python3 device/tests/test_radar_feed.py   # feed: no address or stranger's name leaves, grouping, owned and new nodes, stale snapshot, when to post
lua device/tests/test_logic.lua           # board: ring and node placement, empty state
cd web && pnpm run verify:api             # web: feed reader, placement bands, proxy limits, the 3D twin's radar view
```

All passed on 2026-12-03.

## History

| Commit | Date | What |
|---|---|---|
| `8438b98` | 2026-11-28 | the web radar, drawn from the twin state |
| `802d535` | 2026-11-28 | the twin on the board, with `lib/radar.lua`, the `/radar` route and `radar_feed.py` |
| `515ae8a` | 2026-11-28 | the compass, and the board's radar matched to the web's angle convention |
| `f2b0483` | 2026-11-28 | nodes placed by reapan's shared formula on the web |
| `28bea2c` | 2026-11-28 | the 3D twin, with its radar screen |
| `5107694` | 2026-12-02 | this document |
