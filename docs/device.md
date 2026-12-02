# ESP-Mosaico: what we found

Read-only checks made on 2026-11-28. Nothing was written to the device.

## Connection

| Link | Detail |
|---|---|
| USB-C | Espressif USB-Serial-JTAG, VID `0x303a` PID `0x1001`, product name `ESP-Mosaico-Claw`. Shows up as `/dev/cu.usbmodem<serial>`. The console is silent at 115200 while idle. Flashing works over this cable with no adapter. |
| Wi-Fi | Station mode on our hotspot. The board shows its address on the AI Model screen; below it is `<device-ip>`. |

## Hardware

From the board README in the firmware source ([esp-mosaico/esp-mosaico-claw](https://github.com/esp-mosaico/esp-mosaico-claw), `boards/esp_mosaico/README.md`, commit `1074bac`). Not tested on our unit.

| Function | Part |
|---|---|
| Chip | ESP32-S31 |
| Display | CO5300, 480 × 480, QSPI |
| Touch | CST9217 |
| Audio | ES8311, onboard microphone and speaker |
| Motion | BMI270 6-axis IMU |
| Magnetic | 2 × BMM150 |
| Battery | BQ27220 fuel gauge, 65 mAh cell |
| Storage | SPI NAND |
| Input and feedback | AI button (GPIO 7) and BOOT button (GPIO 61), vibration motor (GPIO 8) |
| Expansion | two hot-pluggable slots; the camera works only in the left slot; modules identify themselves by an I2C EEPROM (`0x50` left, `0x51` right) |

There is no camera on the core board; ours comes from the left-slot camera module.

## Firmware: ESP-Claw

An on-device AI agent firmware with a web UI ("ESP-MOSAICO Settings") and an HTTP API. **The API has no login.**

| Endpoint | Use |
|---|---|
| `GET /api/status` | Wi-Fi state, IP, storage base path (`/nand`), access point details |
| `GET /api/config`, `POST /api/config` | every setting, **including the Wi-Fi password in plain text** |
| `GET /api/capabilities` | capability groups (agent manager, files, Lua, MCP client, skills, system, memory, HTTP request, web search, chat channels) |
| `GET /api/lua-modules` | Lua modules available to scripts |
| `GET /api/files?path=`, `/files/<path>`, `POST /api/files/upload?path=`, `/api/files/mkdir` | the `/nand` file system |
| `POST /api/restart` | restart |
| `/api/webim/send`, `/api/webim/sessions` | chat with the on-device agent |
| `/ws/logs`, `GET /api/logs/status` | live logs (enabled from the Debug screen) |

LLM backends the web UI offers: `openai_responses`, `openai_compatible`, `anthropic_compatible`, plus presets. As found: `openai_compatible`, model `device-chat`, provider `trial`, no base URL or key. ASR: `qwen`, language hint `zh`. Timezone `CST-8`.

## Lua modules

adc, gpio, i2c, mcpwm, pcnt, rmt, touch, uart, audio, board_manager, button, camera, capability, delay, display, event_publisher, http_server, json, image, thread, imu, ir, ledc, led_strip, lvgl, magnetometer, storage, system, vision.

There is an `http_server` module but no HTTP client module, so the Mac has to call the device rather than the other way round.

From the module READMEs in [espressif/esp-claw](https://github.com/espressif/esp-claw) (`components/lua_modules/`), not tested yet:

- **`http_server`**: `http.app(id)` creates an app; `app:get(path, fn)` and `app:post(path, fn)` add routes served at `/api/lua/<id>/<path>`; `app:mount_static(dir)` serves files at `/lua/<id>/`; `app:serve_forever()` blocks, so the script must run as an async job. A callback returns `nil` (204), a string, `{ json = … }` or `{ body = …, content_type = … }`.
- **`display`**: `display.open()` returns the screen; draw between `screen:begin()` and `screen:present()`; colors, shapes, text (DFN1 bitmap fonts for non-ASCII), images and raw pixels, touch. Opening it twice raises `display already open`, so it may clash with the stock UI.
- **`camera`**: `camera.list_devices()`, `camera.open(path, opts)`, `camera.get_frame(timeout)`, then `frame:data()` for the bytes and `frame:info()` for size and pixel format. Release the frame before `camera.close()`.
- Also documented there: `button`, `event_publisher`, `image` (convert and resize).

## Skills and events

- A skill is `/skills/<name>/SKILL.md` (JSON front matter with name, description and capability groups, then instructions for the agent) plus Lua scripts in `/skills/<name>/scripts/`. On the board: `ai_create_quick`, `current_weather`, `light_switch`, `plan_mode`, `scheduled_task`.
- `light_switch` refers to a `board_hardware_info` skill that is not on the board.
- `/router_rules/router_rules.json` maps events (source, type, key, content) to actions: `run_script`, `run_agent`, `call_cap`, `send_message`. Example: on `boot_completed`, run `led_strip_switch.lua` with arguments (disabled).
- `run_script` takes `path` (absolute: `/nand/skills/.../x.lua`; the `/fatfs/...` paths in the stock rules are stale, there is no such mount), `args` and `async`. A rule can start a script at boot (`source_cap=app_claw`, `event_type=startup`, `event_key=boot_completed`).
- Rules are read at boot only; uploading `router_rules.json` changes nothing until a restart.
- **`/api/webim/send` does not reach the router**: it goes straight to the LLM agent, so a chat command cannot start a script. The USB serial console can (`lua --run-async --path …`), and so can a boot rule.

## Verified on our unit (2026-11-28)

The twin (`device/skills/mosaico_twin`) runs on the board, started at boot by the rule `mosaico_twin_boot` (`device/tools/mosaico.py boot-rule install`, then `restart`).

| Item | Result |
|---|---|
| Boot rule starts the twin | yes; `/api/lua/twin/ping` answers 18 s after a restart |
| Two async jobs (HTTP, UI) with named queues | yes; an 8 × 4096-byte queue was not created (memory), 4 × 2048 is |
| IMU (`imu.new({device = "imu_sensor"})`) | raw counts, 16384 per g; at rest z = 0.999 g, magnitude spread 0.0045 g over 9 s |
| Pose events | lifted, moving, placed and still were reported while the board was handled; not yet timed |
| Camera | sensor gives 1280×720 UYVY, converted to JPEG in Lua: full size 115 KB in about 4.4 s (the default, barcodes need it); 640×360 31 KB in about 2.6 s (`{"width": 640}`) |
| Lua HTTP server and binary data | **binary bodies are cut at the first NUL byte**: a JPEG came back as 4 bytes. The twin saves the JPEG to `/nand/captures/latest.jpg` and the Mac fetches it with `GET /files/captures/latest.jpg` |
| Light sensor (GPIO 46) | the ESP32-S31 rejects `ATTEN_DB_12`, so the default is used. Raw 0 under bright light, so the channel is taken as inverted (percent = (2196 − raw) / 2196); not yet checked by covering it |
| PIR (GPIO 5) | reads; not yet checked by waving at it |
| LEDs (WS2812 on GPIO 38, 6 LEDs) | the strip opens without error; colours not yet seen |
| Face, result and radar on the screen | the routes accept them and the state reflects them; **not yet seen on the screen** (radar status: [radar.md](radar.md)) |
| Empty Lua tables in JSON | encode as `{}`, so the twin omits `events` when there are none |
| Gyroscope | 65.536 counts per °/s; at rest 0.1 to 0.3 °/s; a pick-up 36 to 260 °/s, which is what detects gentle lifts |
| Microphone (Lua `audio`) | records 16 kHz mono WAV while the twin runs (3 s = 96 KB); the level never drops below about 2600 RMS, so expect a noise floor; speech not yet checked |
| Speaker (Lua `audio.player`) | plays an MP3 that it fetches itself from the Mac over HTTP; the voice job's `POST /say` works, with the busy face while it speaks |
| Agora on the board | not possible: Agora's ESP32 IoT SDK is closed libraries for esp32, esp32s2 and esp32s3 only (IDF 4.4) |

Gotchas from the firmware source (not tried): a single click of the AI button stops the Lua job that holds the screen; `print` output goes to the job log, not to `/ws/logs`; Lua has no battery reading (the fuel gauge module is off); BLE is not available to Lua; at most 4 async Lua jobs, 64 KB per script.

## Checked on 2026-12-01 (USB console)

The board had lost the twin: `/nand/skills/mosaico_twin` and the boot rule were gone, only the stock skills were left, and every `/api/lua/twin/...` call answered `404 Lua HTTP app not found` while Wi-Fi was fine. `deploy`, `boot-rule install` and `restart` brought it back. If the board answers on Wi-Fi but the twin does not, check `lua --jobs` on the console first.

| Item | Result |
|---|---|
| USB console | `help`, `wifi --status`, `lua --jobs`, `router --rules`, `hwmap`, `cap list`, `cap call <capability> <json>` work at 115200. Opening the port with DTR and RTS cleared one after the other resets the board; leave them as the port opens them. Lines longer than about 330 characters are cut |
| Writing a file from the console | `cap call write_file {"path":"/nand/...","content":"..."}`, then `lua --run --path /nand/....lua` (the path must be absolute) |
| Expansion slot bus | `i2c.borrow(1)` works from Lua; a scan takes about 17 ms and found `0x4C 0x50 0x51 0x68` with both slots in use. The descriptor at `0x50` read `ESP` type 7 (camera, left) and at `0x51` `ESP` type 22 (interaction, right). Removal has not been seen yet |
| Lua modules now | `capability` is there (`capability.call(name, payload)`); `mqtt`, `ble`, `fuel_gauge`, `environmental_sensor` and `call_capability` are not |
| Outbound HTTP | Lua has no HTTP client, but the firmware's `http_request` capability ("call a standard HTTP endpoint with allowlist protection") can be called through `capability`. Not tried, and its allowlist is not known |
| Wi-Fi | one saved network (`saved_ssid`); when it cannot join, it opens an open setup network `esp-claw-<id>` and closes it again once joined |
| Microphone in chunks | `input:read(3200)` returns 100 ms of 16 kHz mono PCM; the capture ring behind it holds 5120 bytes (160 ms), so a reader must come back within that. `input:info()` gives `16000, 1, 16, 2` |
| Microphone level | the stream alternates between 100 ms windows of digital silence and about -24 dBFS, with or without speech (DC offset under 30 counts). The same sentence played from the Mac's speaker gave 18 of 40 silent windows through the recorder and 16 of 40 through `input:read`, so it happens before Lua (the codec or the capture service; not checked further), and silent runs fall in the middle of speech. That is a likely cause of missed turns. Speech about half a metre away was only 2 to 5 dB above the non-silent windows, so a loudness threshold cannot tell when someone stops talking. Earlier clips were not all like this: three of seven had no silent windows, so it comes and goes |
| Whisper on board-like noise | pink, white and brown noise came back empty; noise switched on and off every 0.2 s, like the stream above, came back as "Tidak" twice. So a turn heard without a tap may not change anything |
| Speaker and files | `output:play_tone(hz, ms)` works; `output:status()` is not in this build. Lua's `io.open` writes binary files on `/nand`, and a 700 KB string or `table.concat` works |

## Not verified yet

- What the screen shows (face, result, radar), the LED colours, the PIR and the light sensor direction.
- Whether the `trial` LLM provider works, and English speech recognition quality.
- Whether the MCP client can be configured at all (the web UI has no settings for it).

## Security notes

- Anyone on the same network can read the Wi-Fi password, upload files and restart the board. Use our own hotspot only, and change that hotspot's password after the event.
- Live logs "may contain private information" (the device's own warning). Turn them off when not debugging.
