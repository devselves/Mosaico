# device/

The ESP-Mosaico side of ScamSOS: the environment awareness lane. See [docs/contracts.md](../docs/contracts.md) (section 4) for the routes this serves and [docs/device.md](../docs/device.md) for what the board and its ESP-Claw firmware expose.

| Path | What |
|---|---|
| `skills/mosaico_twin/scripts/twin.lua` | the twin's HTTP job: serves `/api/lua/twin/...`, captures, starts `ui.lua` |
| `skills/mosaico_twin/scripts/ui.lua` | the twin's UI job: screen, IMU posture, PIR, light sensor, LEDs, expansion modules plugged in or pulled out |
| `skills/mosaico_twin/scripts/voice.lua` | the twin's voice job: push to talk on a tap or the left touch key (up to 5 s; tap again to finish early, tap during a reply to interrupt it), a nod and a chirp when it has the clip, plays replies from a URL |
| `skills/mosaico_twin/scripts/dev/` | probe scripts, started with `POST /api/lua/twin/dev {"name": ...}` |
| `skills/mosaico_twin/scripts/lib/` | pure logic, tested on the Mac: `pose.lua`, `face.lua`, `radar.lua`, `modules.lua`, `clip.lua` |
| `tools/mosaico.py` | a small client for the device's HTTP API: files, twin routes, deploy, boot rule, restart, voice clip levels |
| `tools/radar_feed.py` | turns reapan's BLE `scan.json` into twin radar nodes for the web app (`MOSAICO_RADAR_FILE`) and the device; `tools/mosaico-up` runs it. What works and what is missing: [docs/radar.md](../docs/radar.md) |
| `tests/` | `lua device/tests/test_logic.lua` and `python3 device/tests/test_radar_feed.py` |
| `backup/router_rules.stock.json` | the board's router rules as shipped, to restore if ours break something |

## Use

```bash
export MOSAICO_URL=http://<device-ip>         # shown on the device's AI Model screen; never commit it
python3 device/tools/mosaico.py deploy        # upload skills/mosaico_twin to /skills/mosaico_twin
python3 device/tools/mosaico.py boot-rule install   # once: start the twin at every boot
python3 device/tools/mosaico.py restart       # rules and new scripts take effect after a restart
python3 device/tools/mosaico.py twin GET ping
python3 device/tools/mosaico.py twin GET state
python3 device/tools/mosaico.py twin POST face '{"mood":"alert"}'
python3 device/tools/mosaico.py twin POST capture && python3 device/tools/mosaico.py get /captures/latest.jpg shot.jpg
python3 device/tools/radar_feed.py --every 2 --device   # live radar on the device (reapan scanner must run)
```

A single click of the device's AI button stops the job that holds the screen; restart the device to bring the twin back. What has been checked on the board, and the gotchas, are in [docs/device.md](../docs/device.md#verified-on-our-unit-2026-11-28).

The device's API has no login. Use it only on a network you control, and never put a credential on the device.

## Restore the stock router rules

```bash
python3 device/tools/mosaico.py put device/backup/router_rules.stock.json /router_rules/router_rules.json
```

Then restart the device from its Settings or with `POST /api/restart`.
