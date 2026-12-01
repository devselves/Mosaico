-- Mosaico twin, HTTP job: the device side of the twin (docs/contracts.md, section 4).
-- Serves /api/lua/twin/..., starts ui.lua (screen, sensors, LEDs) as a second job, and
-- talks to it through two named queues. Start this one; it starts the other.

local http = require("http_server")
local json = require("json")
local system = require("system")
local thread = require("thread")

local APP_ID = "twin"
local CMD_Q, STATE_Q, VOICE_Q = "twin_cmd", "twin_state", "twin_voice"
local UI_JOB, VOICE_JOB = "twin-ui", "twin-voice"
local MOODS = { calm = true, busy = true, think = true, alert = true, focus = true }

local here = (debug.getinfo(1, "S").source or ""):match("^@(.*/)") or "/nand/skills/mosaico_twin/scripts/"

-- Queues and the UI job --------------------------------------------------------
local CMD_ITEM = 2048
local queues = {}
for _, q in ipairs({ { CMD_Q, 4, CMD_ITEM }, { STATE_Q, 4, 4096 }, { VOICE_Q, 4, 512 } }) do
  local ok, r1, r2 = pcall(thread.sync.queue_create, q[1], { depth = q[2], item_size = q[3] })
  queues[q[1]] = ok and (r1 and "ok" or tostring(r2)) or tostring(r1)
end

local ui_started, ui_info = thread.start(here .. "ui.lua", {}, { name = UI_JOB, replace = true, timeout_ms = 0 })
local voice_started, voice_info = thread.start(here .. "voice.lua", {}, { name = VOICE_JOB, replace = true, timeout_ms = 0 })

local latest = nil
local function drain()
  while true do
    local msg = thread.sync.queue_recv(STATE_Q, 0)
    if not msg then break end
    latest = msg
  end
  if not latest then return nil end
  local ok, state = pcall(json.decode, latest)
  return ok and state or nil
end

local function send(cmd)
  local payload = json.encode(cmd)
  if #payload > CMD_ITEM then
    return false, "too large"
  end
  return thread.sync.queue_send(CMD_Q, payload, 200)
end

local function body_json(req)
  if type(req.body) ~= "string" or req.body == "" then return {} end
  local ok, data = pcall(json.decode, req.body)
  if ok and type(data) == "table" then return data end
  return nil
end

local function bad(msg) return { json = { ok = false, error = msg }, status = 400 } end
local function sent_or_busy(ok, err)
  if ok then return nil end -- 204
  return { json = { ok = false, error = "ui queue: " .. tostring(err) }, status = 503 }
end

-- Camera -----------------------------------------------------------------------
local CAPTURE_DIR = "/nand/captures"
local CAPTURE_FILE = CAPTURE_DIR .. "/latest.jpg"

local function capture(width)
  local ok_cam, camera = pcall(require, "camera")
  local ok_img, image = pcall(require, "image")
  if not ok_cam or not ok_img then return nil, "camera or image module missing" end
  local devices = camera.list_devices()
  if type(devices) ~= "table" or #devices == 0 then return nil, "no camera device" end
  local opened, err = pcall(camera.open, devices[1].path)
  if not opened then return nil, "camera.open failed: " .. tostring(err) end
  local bytes, info
  local ok, run_err = pcall(function()
    local first = camera.get_frame(1000) -- the first frame after opening is often dark; drop it
    if first then first:release() end
    local frame <close> = camera.get_frame(3000)
    if not frame then error("no frame") end
    local src = frame:info()
    local w = math.min(src.width, width or src.width)
    local small <close> = image.resize(frame, { width = w, height = math.floor(w * src.height / src.width) })
    local jpeg <close> = image.convert(small, image.JPEG)
    pcall(require("storage").mkdir, CAPTURE_DIR)
    image.save_file(CAPTURE_FILE, jpeg)
    local out = jpeg:info()
    bytes = out.bytes
    info = { width = out.width, height = out.height, source_format = src.pixel_format,
             source_width = src.width, source_height = src.height }
  end)
  pcall(camera.close)
  if not ok then return nil, tostring(run_err) end
  return bytes, info
end

-- Routes -----------------------------------------------------------------------
local app = http.app(APP_ID)

app:get("/ping", function(_req)
  return { json = { ok = true, app = APP_ID, uptime = system.uptime(), ui_started = ui_started == true,
                    ui = ui_started and nil or tostring(ui_info), voice_started = voice_started == true,
                    voice = voice_started and nil or tostring(voice_info), queues = queues } }
end)

app:get("/state", function(req)
  local state = drain()
  if not state then
    return { json = { ok = false, error = "no state from the ui job yet" }, status = 503 }
  end
  local since = tonumber(req.query and req.query.since) or 0
  local events = {}
  for _, e in ipairs(state.events or {}) do
    if (e.seq or 0) > since then events[#events + 1] = e end
  end
  state.events = (#events > 0) and events or nil -- an empty Lua table would encode as {}, so omit it
  state.device = { online = true, operator = state.operator, battery = nil }
  state.operator = nil
  return { json = state }
end)

app:post("/face", function(req)
  local data = body_json(req)
  if not data or not MOODS[data.mood] then return bad("mood must be calm, busy, think, alert or focus") end
  return sent_or_busy(send({ cmd = "face", mood = data.mood }))
end)

app:post("/view", function(req)
  local data = body_json(req)
  if not data or (data.view ~= "face" and data.view ~= "radar") then return bad("view must be face or radar") end
  return sent_or_busy(send({ cmd = "view", view = data.view }))
end)

app:post("/radar", function(req)
  local data = body_json(req)
  if not data or type(data.nodes) ~= "table" then return bad("expected { rings, nodes }") end
  while #data.nodes > 0 and #json.encode(data) > CMD_ITEM - 120 do table.remove(data.nodes) end
  return sent_or_busy(send({ cmd = "radar", radar = { rings = data.rings, nodes = data.nodes } }))
end)

app:post("/verdict", function(req)
  local data = body_json(req)
  if not data or type(data.level) ~= "string" then return bad("expected a Verdict with a level") end
  return sent_or_busy(send({ cmd = "verdict", verdict = data }))
end)

-- Body { seconds? } (5-60, default 20): turn the device slowly through every direction meanwhile.
app:post("/calibrate", function(req)
  local data = body_json(req) or {}
  return sent_or_busy(send({ cmd = "calibrate", seconds = tonumber(data.seconds) or 20 }))
end)

app:post("/clear", function(_req)
  return sent_or_busy(send({ cmd = "clear" }))
end)

-- Body { width? } (320-1280, default the sensor's full width; barcodes need the detail).
-- Returns where the JPEG was saved; fetch it with GET /files/captures/latest.jpg (binary-safe).
app:post("/capture", function(req)
  local data = body_json(req) or {}
  local width = tonumber(data.width)
  if width then width = math.max(320, math.min(1280, math.floor(width))) end
  local bytes, info = capture(width)
  if not bytes then return { json = { ok = false, error = info }, status = 503 } end
  info.ok, info.bytes, info.path = true, bytes, "/captures/latest.jpg"
  info.at = system.millis()
  return { json = info }
end)

-- Body { weight_kg?, height_cm? }: the person's size, for the step and kcal estimate; saved on the device.
app:post("/profile", function(req)
  local data = body_json(req)
  if not data or (tonumber(data.weight_kg) == nil and tonumber(data.height_cm) == nil) then
    return bad("expected weight_kg (20-300) and/or height_cm (80-250)")
  end
  return sent_or_busy(send({ cmd = "profile", weight_kg = tonumber(data.weight_kg), height_cm = tonumber(data.height_cm) }))
end)

-- Body { name: string | null }: the display name of the member who linked this device in the web app,
-- shown on the screen and reported as device.operator; null unlinks. A name only, never a credential.
app:post("/link", function(req)
  local data = body_json(req)
  if not data then return bad("expected { name: string or null }") end
  return sent_or_busy(send({ cmd = "link", name = type(data.name) == "string" and data.name:sub(1, 60) or nil }))
end)

-- Body { on: boolean, label? }: show or clear the loader while the Mac works on an answer.
app:post("/wait", function(req)
  local data = body_json(req) or {}
  return sent_or_busy(send({ cmd = "wait", on = data.on == true, label = data.label }))
end)

-- Body { url, volume?, follow? }: the device fetches and plays the audio (MP3, AAC, WAV) from that URL. With
-- follow, it listens for an answer when the audio ends (a chirp, then up to one clip, as if tapped).
app:post("/say", function(req)
  local data = body_json(req)
  local url = data and data.url
  if type(url) ~= "string" or #url > 400 or not url:match("^https?://[%w%.%-:]+/") then
    return bad("url must be an http(s) address of 400 characters or fewer")
  end
  local ok, err = thread.sync.queue_send(VOICE_Q,
    json.encode({ cmd = "say", url = url, volume = data.volume, follow = data.follow == true or nil }), 200)
  return sent_or_busy(ok, err)
end)

-- Development only: start one of our own scripts in dev/ by name (letters, digits, underscore).
app:post("/dev", function(req)
  local data = body_json(req) or {}
  local name = type(data.name) == "string" and data.name or ""
  if not name:match("^[%w_]+$") then return bad("name must be letters, digits or underscore") end
  local ok, info = thread.start(here .. "dev/" .. name .. ".lua", type(data.args) == "table" and data.args or {},
    { name = "twin-dev", replace = true, timeout_ms = 120000 })
  return { json = { ok = ok == true, info = tostring(info) } }
end)

app:post("/stop", function(_req)
  pcall(thread.stop, VOICE_JOB, 2000)
  pcall(thread.stop, UI_JOB, 2000)
  return { json = { ok = true, stopped = { UI_JOB, VOICE_JOB } } }
end)

print("[twin] serving " .. app:url() .. " ui=" .. tostring(ui_started) .. " " .. tostring(ui_info or ""))
local ok, err = xpcall(function() app:serve_forever() end, debug.traceback)
pcall(thread.stop, VOICE_JOB, 2000)
pcall(thread.stop, UI_JOB, 2000)
if not ok then
  print("[twin] " .. tostring(err))
  error(err)
end
