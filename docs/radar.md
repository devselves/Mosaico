# Radar

The radar shows what is nearby: Bluetooth LE devices around the Mac, drawn as dots on rings. BLE gives a signal strength and no direction, so a dot's distance from the centre means signal strength and its angle means nothing (a stable hash, for drawing only). Lua on the board has no BLE, so the Mac does the scanning with reapan (the `device-mcp` project) and pushes the result to the board.

Status as of 2026-12-02: the drawing is built and tested on the board, in the web panel and in the 3D twin, and the feed from the Mac to the board is built and tested. **Real nodes have not been seen on any screen yet**, and they cannot reach the web app at all (see [Gaps](#gaps)).

## How it fits together

```
reapan scanner (Mac, BLE)
   │ writes ~/.local/share/device-mcp/scan.json
   ▼
device/tools/radar_feed.py ──--out FILE──▶ a JSON file nothing reads yet
   │ --device
   ▼
POST /api/lua/twin/radar (board, twin.lua) ──▶ ui.lua keeps it
   │
   ▼
board screen, only while the view is "radar" (POST /api/lua/twin/view) and no scan result is up

web app: GET /api/twin ──▶ Twin panel (TwinRadar, 2D) and the 3D twin's screen
         mock data has nodes; a live board gives an empty radar
```

## What is built

| Part | Where | State |
|---|---|---|
| Feed from reapan | `device/tools/radar_feed.py` | Built and tested (`device/tests/test_radar_feed.py`). Reads `scan.json`, groups a device's rotating addresses by reapan's group key, keeps the strongest signal, and writes `{rings, nodes, scannedAt}`. |
| Placement rule | `device/skills/mosaico_twin/scripts/lib/radar.lua`, `web/lib/twin/radar.ts` | Built and tested on both sides. The same rule as reapan and panvim: angle 0 at the top, clockwise; distance from the centre = clamp((−30 − rssi) / 70, 0.06, 1) of the outer radius, so the −50, −70 and −90 dBm rings sit at 0.29, 0.57 and 0.86. The contract is in [contracts.md](contracts.md), section 1. |
| Board routes | `twin.lua`: `POST /radar`, `POST /view` | Built; the board accepts them and its state reports the view. `/radar` drops nodes from the end of the list until the message fits the 2048-byte queue item; the feed puts the weakest last. |
| Board drawing | `ui.lua` + `lib/radar.lua` | Built and tested on the Mac with a fake screen. Rings, a centre dot, then one dot per node: green for a device registered as owned, larger orange for a new one, grey for the rest. **Not yet seen on the board's screen.** |
| Web panel | `web/components/TwinRadar.tsx` in `TwinPanel.tsx` | Built and checked (`verifyRadarPlacement` in `web/scripts/verify-api-contracts.ts`). The six strongest nodes are numbered to match the Nearby list. |
| 3D twin | `web/lib/twin/three-twin.ts`, `scene.ts` | Built and checked (`verify-twin-scene.ts`). Its screen switches to the radar when the board reports `view: "radar"`, and draws the twin state's rings and nodes. |
| Web proxy | `web/lib/device/client.ts` | The members-only proxy allows `view` and `radar`, with a size limit (413 when too big). |

## Privacy

- No raw Bluetooth address leaves `radar_feed.py`. A node's `id` is a short hash label (`n` and four hex digits).
- A stranger's advertised name never leaves it either. A node carries a name only when the user registered that device in reapan.
- The label and angle are stable: the same device gets the same ones every time, so it can be recognised from day to day. That makes them a pseudonym, not anonymity.
- Radar data goes only to the board (and, once wired, the web app). Nothing posts it anywhere else, and it must not go to the team board.

## Gaps

1. **Real nodes never reach the web app.** Three things block it:
   - nothing in `web/` reads the file `radar_feed.py --out` writes;
   - `client.ts` sets an empty radar for a live board on purpose, so mock nodes are never mixed in;
   - the board's state does not echo the radar it was sent.

   So the web panel and the 3D twin show nodes only on mock data. There are two ways to close it:
   - the web app reads the feed's file in `GET /api/twin`. This is cheaper and keeps the board's state small;
   - the board echoes the radar in its state. This costs state size, and when the state is too big its events are dropped first.
2. **Nothing switches the board to the radar view** except a direct `POST /api/lua/twin/view`. The web proxy allows that route, but no button calls it, and the board has no key for it.
3. **Nothing starts the feed.** `tools/mosaico-up` starts neither the reapan scanner nor `radar_feed.py`. On 2026-12-02 the scanner's last snapshot was about 21 hours old, so the feed would have sent no nodes (a snapshot older than 5 s counts as offline).
4. **The model panel counts it as open.** `tools/model/model.json` lists "radar feed to the board" (about 3 h) as not done. Its condition is `web.radar=on`, and no service reports that yet.

## Run it by hand

From Terminal.app (not tmux), with the Mac on the board's network:

```bash
# 1. start reapan's scanner in its own project, so scan.json stays fresh
# 2. push the radar to the board every 2 s
export MOSAICO_URL=http://<device-ip>     # never commit it
python3 device/tools/radar_feed.py --every 2 --device
# 3. switch the board's screen to the radar, and back
python3 device/tools/mosaico.py twin POST view '{"view":"radar"}'
python3 device/tools/mosaico.py twin POST view '{"view":"face"}'
```

The board shows the radar only while no scan result is up (a result takes the screen for 30 s).

## Tests

All of these passed on 2026-12-02:

```bash
python3 device/tests/test_radar_feed.py   # feed: no address or stranger's name leaves, grouping, owned and new nodes, stale snapshot
lua device/tests/test_logic.lua           # board: ring and node placement, empty state
cd web && pnpm run verify:api             # web: placement bands, proxy limits, the 3D twin's radar view
```

## History

All from 2026-11-28:

| Commit | What |
|---|---|
| `8438b98` | the web radar, drawn from the twin state |
| `802d535` | the twin on the board, with `lib/radar.lua`, the `/radar` route and `radar_feed.py` |
| `515ae8a` | the compass, and the board's radar matched to the web's angle convention |
| `f2b0483` | nodes placed by reapan's shared formula on the web |
| `28bea2c` | the 3D twin, with its radar screen |
