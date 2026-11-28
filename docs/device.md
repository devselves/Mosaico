# ESP-Mosaico: what we found

Read-only checks made on 2026-11-28. Nothing was written to the device.

## Connection

| Link | Detail |
|---|---|
| USB-C | Espressif USB-Serial-JTAG, VID `0x303a` PID `0x1001`, product name `ESP-Mosaico-Claw`. Shows up as `/dev/cu.usbmodem<serial>`. The console is silent at 115200 while idle. Flashing works over this cable with no adapter. |
| Wi-Fi | Station mode on our hotspot. The board shows its address on the AI Model screen; below it is `<device-ip>`. |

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

## Skills and events

- A skill is `/skills/<name>/SKILL.md` (JSON front matter with name, description and capability groups, then instructions for the agent) plus Lua scripts in `/skills/<name>/scripts/`. On the board: `ai_create_quick`, `current_weather`, `light_switch`, `plan_mode`, `scheduled_task`.
- `light_switch` refers to a `board_hardware_info` skill that is not on the board.
- `/router_rules/router_rules.json` maps events (source, type, key, content) to actions: `run_script`, `run_agent`, `call_cap`, `send_message`. Example: on `boot_completed`, run `led_strip_switch.lua` with arguments (disabled).

## Not verified yet

- The chip model, and whether an IMU is fitted.
- Capturing a photo, drawing an image and serving HTTP from Lua: the phase 0 spike.
- Whether the `trial` LLM provider works, and English speech recognition quality.
- Whether the MCP client can be configured at all (the web UI has no settings for it).

## Security notes

- Anyone on the same network can read the Wi-Fi password, upload files and restart the board. Use our own hotspot only, and change that hotspot's password after the event.
- Live logs "may contain private information" (the device's own warning). Turn them off when not debugging.
