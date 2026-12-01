-- Mosaico twin, UI job: owns the screen, the IMU, the PIR, the light sensor and the LEDs, and watches the
-- two expansion slots.
-- Started by twin.lua. Receives commands on the "twin_cmd" queue and publishes its state
-- on "twin_state" (both JSON strings). docs/contracts.md, sections 1 and 4.

local display = require("display")
local json = require("json")
local thread = require("thread")
local system = require("system")
local delay = require("delay")
local Pose = require("lib.pose")
local Face = require("lib.face")
local Radar = require("lib.radar")
local Compass = require("lib.compass")
local Steps = require("lib.steps")
local Modules = require("lib.modules")

local CMD_Q, STATE_Q, VOICE_Q = "twin_cmd", "twin_state", "twin_voice"
local TICK_MS = 50                 -- 20 Hz sensors, 10 Hz drawing
local G = 16384.0                  -- BMI270 counts per g at the board's +-2 g range
local DPS = 65.536                 -- BMI270 counts per degree per second at +-500 dps
local LDR_ZERO = 2196
local PIR_GPIO, LDR_GPIO, LED_GPIO, LED_COUNT = 5, 46, 38, 6
local RESULT_MS = 30000
local FOCUS_MS = 2500
local MAX_EVENTS = 10
local SLOT_BUS = 1                 -- the expansion-slot I2C bus the board brings up (bsp_subboard)
local SLOT_SCAN_TICKS = 30         -- a scan takes about 17 ms, so every 1.5 s rather than every tick
local MODULE_CARD_MS, CARD_SLIDE_MS = 3500, 350
local STATE_MAX = 4000             -- the state queue's items are 4096 bytes (twin.lua)

local function try(fn, ...)
  local ok, value = pcall(fn, ...)
  if ok then return value end
  return nil, value
end

-- Hardware, each part optional -------------------------------------------------
local hw_errors = {}
local imu_mod = try(require, "imu")
local imu, imu_err = nil, nil
if imu_mod then imu, imu_err = try(imu_mod.new, { device = "imu_sensor" }) end
if not imu then hw_errors.imu = tostring(imu_err) end

local gpio = try(require, "gpio")
local pir_ok = gpio and pcall(gpio.set_direction, PIR_GPIO, "input")
if not pir_ok then hw_errors.pir = "gpio unavailable" end

local adc = try(require, "adc")
local ldr, ldr_err = nil, nil
if adc then
  -- The stock driver uses 12 dB where the chip has it; the ESP32-S31 has a single attenuation.
  ldr, ldr_err = try(adc.new, LDR_GPIO, { atten = adc.ATTEN_DB_12 })
  if not ldr then ldr, ldr_err = try(adc.new, LDR_GPIO) end
end
if not ldr then hw_errors.ldr = tostring(ldr_err) end

local led_mod = try(require, "led_strip")
local strip, strip_err = nil, nil
if led_mod then strip, strip_err = try(led_mod.new, LED_GPIO, LED_COUNT) end
if not strip then hw_errors.leds = tostring(strip_err) end

local storage = try(require, "storage")
local CAL_DIR, CAL_FILE = "/nand/mosaico", "/nand/mosaico/compass.json"
local mag_mod = try(require, "magnetometer")
local mag, mag_err = nil, nil
if mag_mod then mag, mag_err = try(mag_mod.new, { device = "magnetometer_1" }) end
if not mag then hw_errors.compass = tostring(mag_err) end

local i2c_mod = try(require, "i2c")
if not i2c_mod then hw_errors.modules = "i2c unavailable" end
local modules = Modules.new()
local calibration = "none"
if mag and storage and try(storage.exists, CAL_FILE) then
  local ok, cal = pcall(json.decode, try(storage.read_file, CAL_FILE) or "")
  if ok and type(cal) == "table" and pcall(mag.calibration_set, mag, cal) then calibration = "loaded" end
end

-- Steps and active kcal for today, estimated from the accelerometer (lib/steps.lua). The profile (weight,
-- height) and today's count live in /nand/mosaico so a restart does not lose the day.
local PROFILE_FILE, STEPS_FILE = "/nand/mosaico/profile.json", "/nand/mosaico/steps.json"
local function read_json(path)
  if not storage or try(storage.exists, path) ~= true then return nil end
  local ok, v = pcall(json.decode, try(storage.read_file, path) or "")
  return (ok and type(v) == "table") and v or nil
end
local function today() return tostring(try(system.date) or ""):sub(1, 10) end
local steps = Steps.new(read_json(PROFILE_FILE))
local steps_day = today()
do
  local saved = read_json(STEPS_FILE)
  if saved and saved.day == steps_day and tonumber(saved.count) then steps.count = math.floor(saved.count) end
end
local steps_saved = steps.count
local function save_steps()
  if not storage or steps.count == steps_saved then return end
  pcall(storage.mkdir, "/nand/mosaico")
  pcall(storage.write_file, STEPS_FILE, json.encode({ day = steps_day, count = steps.count }))
  steps_saved = steps.count
end

-- Whose device this is: the display name of the member who linked it in the web app (POST /link). Only
-- a name for the screen; the link itself is kept by the web app, and no credential is ever stored here.
local LINK_FILE = "/nand/mosaico/link.json"
local operator = nil
do
  local saved = read_json(LINK_FILE)
  if saved and type(saved.name) == "string" and saved.name ~= "" then operator = saved.name end
end

local screen = display.open()
local info = screen:info()
local touch_ok = info.touch_available == true
local touching = false
local W, H = info.width, info.height
local color = display.color

-- State ------------------------------------------------------------------------
local pose = Pose.new()
local face = Face.new()   -- the physical face: inertia, squash, googly pupils, blended moods
local last_tick = system.millis()
local st = {
  mood = "calm",
  view = "face",
  radar = nil,
  verdict = nil,
  verdict_until = 0,
  focus_until = 0,
  accel = nil,
  motion = nil,
  light = nil,
  light_raw = nil,
  events = {},
  seq = 0,
  heading = nil,
  calibrating_until = 0,
  module_card = nil,   -- { name, slot, attached, at, ends } while a plugged or pulled module is announced
}

local function push_event(kind, now, extra)
  st.seq = st.seq + 1
  local ev = { seq = st.seq, type = kind, at = now }
  for k, v in pairs(extra or {}) do ev[k] = v end
  table.insert(st.events, ev)
  while #st.events > MAX_EVENTS do table.remove(st.events, 1) end
end

-- LEDs -------------------------------------------------------------------------
local LEVEL_RGB = {
  high = { 200, 30, 30 }, medium = { 200, 120, 0 }, low = { 20, 160, 60 }, unknown = { 90, 90, 90 },
}
local function leds(rgb)
  if not strip then return end
  if rgb then
    for i = 0, LED_COUNT - 1 do strip:set_pixel(i, rgb[1], rgb[2], rgb[3]) end
  else
    strip:clear()
  end
  pcall(strip.refresh, strip)
end

-- Commands ---------------------------------------------------------------------
local LEVEL_MOOD = { high = "alert", medium = "think", low = "calm", unknown = "busy" }

local function handle(msg, now)
  local ok, cmd = pcall(json.decode, msg)
  if not ok or type(cmd) ~= "table" then return end
  if cmd.cmd == "face" and Face.MOODS[cmd.mood] then
    st.mood = cmd.mood
  elseif cmd.cmd == "view" and (cmd.view == "face" or cmd.view == "radar") then
    st.view = cmd.view
  elseif cmd.cmd == "radar" and type(cmd.radar) == "table" then
    st.radar = cmd.radar
  elseif cmd.cmd == "verdict" and type(cmd.verdict) == "table" then
    st.verdict = cmd.verdict
    st.verdict_until = now + RESULT_MS
    leds(LEVEL_RGB[cmd.verdict.level] or LEVEL_RGB.unknown)
  elseif cmd.cmd == "calibrate" and mag then
    pcall(mag.calibration_reset, mag)
    st.calibrating_until = now + math.max(5, math.min(60, tonumber(cmd.seconds) or 20)) * 1000
    calibration = "collecting"
  elseif cmd.cmd == "profile" then
    local w, h = tonumber(cmd.weight_kg), tonumber(cmd.height_cm)
    if w and w >= 20 and w <= 300 then steps.weight_kg = w end
    if h and h >= 80 and h <= 250 then steps.height_cm = h end
    if storage then
      pcall(storage.mkdir, "/nand/mosaico")
      pcall(storage.write_file, PROFILE_FILE, json.encode({ weight_kg = steps.weight_kg, height_cm = steps.height_cm }))
    end
  elseif cmd.cmd == "link" then
    -- Printable ASCII only (the screen font), at most 24 characters; anything else unlinks.
    local name = type(cmd.name) == "string" and cmd.name:gsub("[^%w%s%-%.']", ""):sub(1, 24) or ""
    name = name:gsub("^%s+", ""):gsub("%s+$", "")
    operator = name ~= "" and name or nil
    if storage then
      pcall(storage.mkdir, "/nand/mosaico")
      pcall(storage.write_file, LINK_FILE, json.encode({ name = operator or "" }))
    end
  elseif cmd.cmd == "wait" then
    -- A loader while the Mac works: a label and a turning arc, cleared by on=false, by speech, or after 90 s.
    if cmd.on == true then
      st.wait_label = type(cmd.label) == "string" and cmd.label:sub(1, 24) or "Thinking"
      st.wait_until = now + 90000
    else
      st.wait_label, st.wait_until = nil, 0
    end
  elseif cmd.cmd == "listening" then
    st.listening = cmd.on == true
    if st.listening then st.wait_label, st.wait_until = nil, 0 end
  elseif cmd.cmd == "speaking" then
    st.speaking = cmd.on == true
    if st.speaking then st.wait_label, st.wait_until = nil, 0 end
  elseif cmd.cmd == "heard" then
    face:nod()                                   -- the acknowledgement, before the Mac has the clip
  elseif cmd.cmd == "voice" and type(cmd.path) == "string" then
    push_event("voice", now, { path = cmd.path, duration_ms = cmd.duration_ms, follow = cmd.follow == true or nil })
  elseif cmd.cmd == "voice_error" then
    st.voice_error = tostring(cmd.error)
  elseif cmd.cmd == "clear" then
    st.verdict, st.verdict_until = nil, 0
    leds(nil)
  end
end

-- Simulated demo: with /nand/demo/on present, each tap plays the next scripted step from the device's own
-- storage (speech, face, result), with no Mac, no network and no waiting. device/demo/script.json.
local DEMO_DIR = "/nand/demo"
local demo = { on = false, steps = {}, i = 0, pending = nil }
local function demo_load()
  demo.on = storage ~= nil and try(storage.exists, DEMO_DIR .. "/on") == true
  if not demo.on then return end
  local ok, script = pcall(json.decode, try(storage.read_file, DEMO_DIR .. "/script.json") or "")
  demo.steps = (ok and type(script) == "table" and type(script.steps) == "table") and script.steps or {}
  demo.on = #demo.steps > 0
end
local function demo_run(step, now)
  if type(step.mood) == "string" and Face.MOODS[step.mood] then st.mood = step.mood end
  if type(step.verdict) == "table" then
    st.verdict, st.verdict_until = step.verdict, now + RESULT_MS
    leds(LEVEL_RGB[step.verdict.level] or LEVEL_RGB.unknown)
  end
  st.wait_label, st.wait_until = nil, 0
  if type(step.audio) == "string" then
    thread.sync.queue_send(VOICE_Q, json.encode({ cmd = "say", url = DEMO_DIR .. "/" .. step.audio, volume = 90 }), 0)
  end
end
local function demo_tap(now)
  demo.i = demo.i % #demo.steps + 1
  local step = demo.steps[demo.i]
  push_event("demo", now, { step = demo.i })
  if demo.i == 1 then st.verdict, st.verdict_until = nil, 0; leds(nil) end
  if type(step.wait) == "string" then
    st.wait_label, st.wait_until = step.wait, now + 90000
    demo.pending = { at = now + (tonumber(step.wait_ms) or 600), step = step }
  else
    demo_run(step, now)
  end
end
local function demo_tick(now)
  if demo.pending and now >= demo.pending.at then
    local step = demo.pending.step
    demo.pending = nil
    demo_run(step, now)
  end
end

-- Tap to talk: a new touch on the screen asks the voice job to record a clip (#42). While it listens, a tap
-- means "I'm done"; while it speaks, a tap stops the reply and it listens (they want to talk).
local function read_touch(now)
  if not touch_ok then return end
  local ok, snap = pcall(screen.touch, screen)
  if not ok or type(snap) ~= "table" then return end
  local down = type(snap.points) == "table" and #snap.points > 0
  if down and not touching then
    if demo.on then
      if not demo.pending then demo_tap(now) end   -- a tap during speech skips to the next step
    elseif st.listening then
      thread.sync.queue_send(VOICE_Q, json.encode({ cmd = "done" }), 0)
    else
      thread.sync.queue_send(VOICE_Q, json.encode({ cmd = "record" }), 0)
      push_event("tap", now)
    end
  end
  touching = down
end

-- Sensors ----------------------------------------------------------------------
local STARTED = system.millis()
local WARMUP_MS = 2000  -- the first readings after start can look like a lift; report nothing until then

local function read_imu(now)
  if not imu then return end
  local sample = try(imu.read, imu)
  if not sample or not sample.accel then return end
  local ax, ay, az = sample.accel.x / G, sample.accel.y / G, sample.accel.z / G
  st.accel = { x = ax, y = ay, z = az }
  steps:update(math.sqrt(ax * ax + ay * ay + az * az), now)
  local gx, gy, gz
  if sample.gyro then
    gx, gy, gz = sample.gyro.x / DPS, sample.gyro.y / DPS, sample.gyro.z / DPS
    st.gyro = math.floor(math.sqrt(gx * gx + gy * gy + gz * gz) * 10 + 0.5) / 10
  end
  local state, changed = pose:update(ax, ay, az, now, gx, gy, gz)
  if changed and now - STARTED > WARMUP_MS then
    push_event(state, now)
    if state == "lifted" then st.focus_until = now + FOCUS_MS end
  end
end

local function read_compass(now)
  if not mag then return end
  if st.calibrating_until > 0 then
    if now < st.calibrating_until then
      pcall(mag.calibration_add_sample, mag)
    else
      st.calibrating_until = 0
      local ok, cal = pcall(mag.calibration_finish, mag)
      if ok and type(cal) == "table" then
        calibration = "done"
        if storage then
          pcall(storage.mkdir, CAL_DIR)
          pcall(storage.write_file, CAL_FILE, json.encode({ hard_iron = cal.hard_iron, soft_iron = cal.soft_iron }))
        end
      else
        calibration = "failed: " .. tostring(cal)
      end
    end
  end
  local sample = try(mag.read, mag)
  if not sample or not sample.magnetic then return end
  local a = st.accel or {}
  st.heading = Compass.heading(sample.magnetic.x, sample.magnetic.y, sample.magnetic.z, a.x, a.y, a.z)
end

local function read_slow()
  if pir_ok then
    local level = try(gpio.get_level, PIR_GPIO)
    if level ~= nil then st.motion = (level == 1) end
  end
  if ldr then
    local raw = try(ldr.read_raw, ldr)
    if raw then
      st.light_raw = raw
      -- On the ESP32-S31, even ADC channels read inverted: the code falls from LDR_ZERO as light rises.
      -- GPIO 46 read 0 under bright office light, so it is taken as inverted (not yet checked by covering it).
      local level = LDR_ZERO - raw
      local pct = math.floor(math.max(0, math.min(1, level / LDR_ZERO)) * 100 + 0.5)
      st.light = pct
    end
  end
end

-- Expansion slots: borrow the slot bus, scan it, and announce a module plugged in or pulled out. Any I2C
-- error keeps what was known (it is never taken as a removal), and every device and the bus are closed
-- again, since a handle left open on 0x50 would keep the camera driver from its EEPROM.
local function read_type(bus, addr)
  local ok_d, dev = pcall(bus.device, bus, addr)
  if not ok_d then return nil end
  local ok_r, raw = pcall(dev.read, dev, 4, 0)
  pcall(dev.close, dev)
  return ok_r and Modules.type_of(raw) or nil
end

local function read_modules(now)
  if not i2c_mod then return end
  local ok_b, bus = pcall(i2c_mod.borrow, SLOT_BUS)
  if not ok_b then
    hw_errors.modules = tostring(bus)
    return
  end
  local ok_s, found = pcall(bus.scan, bus)
  local present = nil
  if ok_s and type(found) == "table" then
    present = {}
    for _, addr in ipairs(found) do present[addr] = true end
    hw_errors.modules = nil
  else
    hw_errors.modules = tostring(found)
  end
  local ok_u, changes = pcall(modules.update, modules, present, function(addr) return read_type(bus, addr) end)
  pcall(bus.close, bus)
  if not ok_u then
    hw_errors.modules = tostring(changes)
    return
  end
  for _, c in ipairs(changes) do
    push_event("module", now, { slot = c.slot, module = c.name, attached = c.attached })
    st.module_card = { name = c.name, slot = c.slot, attached = c.attached, at = now, ends = now + MODULE_CARD_MS }
    st.focus_until = math.max(st.focus_until, now + 1500)
    if not st.verdict then leds(c.attached and { 20, 160, 60 } or { 160, 90, 0 }) end
  end
end

-- Drawing ----------------------------------------------------------------------
local function waiting(now)
  return st.wait_label ~= nil and now < (st.wait_until or 0)
end

local function current_mood(now)
  if st.listening then return "focus" end
  if waiting(now) then return "think" end
  if st.speaking then return "busy" end
  if st.verdict and now < st.verdict_until then
    return LEVEL_MOOD[st.verdict.level] or st.mood
  end
  if now < st.focus_until then return "focus" end
  return st.mood
end

local function draw(now)
  local t = now / 1000.0
  screen:begin({ clear = "#0b1412" })
  local showing_result = st.verdict and now < st.verdict_until
  if not showing_result and st.verdict then
    st.verdict = nil
    leds(nil)
  end

  if st.view == "radar" and not showing_result then
    Radar.draw(screen, color, st.radar, W // 2, H // 2, math.floor(W * 0.45))
    Face.draw(screen, color, current_mood(now), t, W // 2, H // 2, 34)
  else
    local cy = showing_result and math.floor(H * 0.32) or math.floor(H * 0.42)
    local radius = showing_result and math.floor(W * 0.2) or math.floor(W * 0.28)
    face:paint(screen, color, W // 2, cy, radius)
    if showing_result then
      local v = st.verdict
      local food = type(v.food) == "table" and v.food or {}
      local kcal = food.kcalPerServing or food.kcalPer100g
      local big = kcal and (tostring(math.floor(kcal + 0.5)) .. " kcal") or "?"
      local bw = screen:measure_text(big, { font_size = 56 })
      screen:text((W - bw) // 2, math.floor(H * 0.58), big, { font_size = 56, color = "#ffffff" })
      local name = tostring(food.name or v.summary or "")
      if #name > 30 then name = name:sub(1, 29) .. "." end
      local nw = screen:measure_text(name, { font_size = 24 })
      screen:text(math.max(8, (W - nw) // 2), math.floor(H * 0.74), name, { font_size = 24, color = "#9fd8c4" })
    elseif st.listening or st.speaking or waiting(now) then
      -- Status line and, while waiting, a turning arc around the face.
      local label = st.listening and "Listening..." or (st.speaking and "Speaking" or (st.wait_label .. "..."))
      if waiting(now) and not st.listening and not st.speaking then
        local a = (now / 4) % 360
        for k = 0, 2 do
          screen:arc(W // 2, cy, radius + 14 + k, math.floor(a), math.floor(a + 100), color(120, 213, 171))
        end
      end
      local lw = screen:measure_text(label, { font_size = 28 })
      screen:text(math.max(8, (W - lw) // 2), math.floor(H * 0.80), label, { font_size = 28, color = "#ffffff" })
    else
      local line = string.format("%s  %d steps  ~%d kcal  light %s%%", pose.state, steps.count,
        math.floor(steps:kcal() + 0.5), tostring(st.light or "-"))
      local lw = screen:measure_text(line, { font_size = 20 })
      screen:text(math.max(8, (W - lw) // 2), math.floor(H * 0.82), line, { font_size = 20, color = "#5f8f80" })
      local who = operator and (operator .. "'s Mosaico") or "Not linked"
      local ww = screen:measure_text(who, { font_size = 20 })
      screen:text(math.max(8, (W - ww) // 2), math.floor(H * 0.90), who, { font_size = 20, color = operator and "#9fd8c4" or "#5f8f80" })
    end
  end
  local card = st.module_card
  if card then
    -- Slides up from the bottom edge, holds, and slides back down; green for plugged in, amber for pulled out.
    local p = math.max(0, math.min(1, (now - card.at) / CARD_SLIDE_MS, (card.ends - now) / CARD_SLIDE_MS))
    local ease = 1 - (1 - p) * (1 - p)
    local ch = 96
    local y = H - math.floor(ease * (ch + 24))
    screen:fill_round_rect(24, y, W - 48, ch, 24, card.attached and color(20, 120, 80) or color(120, 74, 16))
    local title = card.name .. (card.attached and " connected" or " removed")
    local tw = screen:measure_text(title, { font_size = 30 })
    screen:text(math.max(32, (W - tw) // 2), y + 16, title, { font_size = 30, color = "#ffffff" })
    local where = card.slot == "left" and "< left slot" or "right slot >"
    local sw = screen:measure_text(where, { font_size = 20 })
    screen:text(math.max(32, (W - sw) // 2), y + 58, where, { font_size = 20, color = "#d8f0e6" })
  end
  screen:present()
end

-- State out --------------------------------------------------------------------
local function publish(now)
  local state = {
    face = { mood = current_mood(now) },
    environment = {
      pose = pose.state,
      accel = st.accel,
      motion = st.motion ~= nil and { detected = st.motion } or nil,
      light = st.light ~= nil and { percent = st.light, raw = st.light_raw } or nil,
      heading = st.heading,
      gyro_dps = st.gyro,
      tilt = math.floor((pose.tilt or 0) * 10 + 0.5) / 10,          -- degrees from the resting attitude
      vz = math.floor((pose.vz or 0) * 1000 + 0.5) / 1000,           -- m/s, vertical, during motion
      height = pose.last_h and math.floor(pose.last_h * 1000 + 0.5) / 1000 or nil,   -- m, last episode
    },
    compass = mag and { calibration = calibration } or nil,
    activity = { steps = steps.count, distance_m = math.floor(steps:distance_m() + 0.5),
                 kcal = math.floor(steps:kcal() * 10 + 0.5) / 10, walking = steps.walking, estimate = true,
                 weight_kg = steps.weight_kg, height_cm = steps.height_cm, day = steps_day },
    operator = operator,
    events = st.events,
    hw_errors = hw_errors,
    view = st.view,
    showing_result = st.verdict ~= nil,
    demo = demo.on and { step = demo.i, steps = #demo.steps } or nil,
    voice = { listening = st.listening == true, speaking = st.speaking == true, error = st.voice_error,
              waiting = waiting(now) and st.wait_label or nil },
    modules = modules:summary(),
    uptime = system.uptime(),
  }
  local out = json.encode(state)
  if #out > STATE_MAX then   -- too big for the queue: the events go first (the web app keeps its own copy)
    state.events = nil
    out = json.encode(state)
  end
  local sent = thread.sync.queue_send(STATE_Q, out, 0)
  if not sent then
    thread.sync.queue_recv(STATE_Q, 0) -- drop the oldest so the newest always fits
    thread.sync.queue_send(STATE_Q, out, 0)
  end
end

-- Run --------------------------------------------------------------------------
leds(nil)
demo_load()
local tick = 0
local period = delay.periodic(TICK_MS)
local ok, err = xpcall(function()
  while true do
    local now = system.millis()
    for _ = 1, 8 do
      local msg = thread.sync.queue_recv(CMD_Q, 0)
      if not msg then break end
      handle(msg, now)
    end
    read_imu(now)
    read_touch(now)
    demo_tick(now)
    face:update((now - last_tick) / 1000, current_mood(now), Face.motion_from_pose(pose))
    last_tick = now
    if tick % 5 == 0 then read_slow() end
    if st.calibrating_until > 0 or tick % 5 == 2 then read_compass(now) end
    if tick % SLOT_SCAN_TICKS == 7 then
      local ok_m, err_m = pcall(read_modules, now)
      if not ok_m then hw_errors.modules = tostring(err_m) end
    end
    if st.module_card and now >= st.module_card.ends then
      st.module_card = nil
      if not st.verdict then leds(nil) end
    end
    -- Power: redraw at 10 Hz while something happens, 4 Hz at rest (the 65 mAh battery drains fast).
    local active = st.listening or st.speaking or waiting(now) or (st.verdict ~= nil) or pose.state ~= "still"
      or st.module_card ~= nil
    if (active and tick % 2 == 0) or (not active and tick % 5 == 0) then draw(now) end
    if tick % 5 == 0 then publish(now) end
    if tick % 1200 == 600 then                      -- once a minute
      local d = today()
      if d ~= steps_day and d ~= "" then steps.count, steps_day = 0, d end   -- a new day starts at zero
      save_steps()
    end
    tick = tick + 1
    period:wait()
  end
end, debug.traceback)

leds(nil)
pcall(screen.close, screen)
if imu then pcall(imu.close, imu) end
if ldr then pcall(ldr.close, ldr) end
if strip then pcall(strip.close, strip) end
if pir_ok then pcall(gpio.close, PIR_GPIO) end
if mag then pcall(mag.close, mag) end
if not ok then
  print("[twin-ui] " .. tostring(err))
  error(err)
end
