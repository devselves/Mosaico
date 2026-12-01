-- Checks for the twin's pure Lua logic, on the Mac: lua device/tests/test_logic.lua
-- Motions are synthesised physically: the accelerometer reads specific force f = (a - g) / 9.80665 in the
-- sensor frame, the gyroscope reads the body rotation rate. The libraries take the screen as a parameter,
-- so a fake screen records the drawing calls.

local root = arg[0]:match("^(.*)/tests/") or "device"
package.path = root .. "/skills/mosaico_twin/scripts/lib/?.lua;" .. package.path

local Pose = require("pose")
local Face = require("face")
local Radar = require("radar")
local Compass = require("compass")

local G = 9.80665
local failures = 0
local function check(cond, msg)
  if not cond then
    failures = failures + 1
    print("FAIL: " .. msg)
  end
end

-- Deterministic noise like the board's (about +-0.0025 g, +-0.2 deg/s).
local seed = 12345
local function noise(scale)
  seed = (seed * 1103515245 + 12345) % 2147483648
  return ((seed / 2147483648) - 0.5) * 2 * scale
end

-- A simulator: device flat (sensor z up), optional vertical motion z(t) and rotation about x.
local function run(p, from_ms, to_ms, fn, log)
  local t = from_ms
  while t < to_ms do
    local ax, ay, az, gx, gy, gz = fn(t / 1000)
    local s, changed = p:update(ax + noise(0.0025), ay + noise(0.0025), az + noise(0.0025), t,
      (gx or 0) + noise(0.2), (gy or 0) + noise(0.2), (gz or 0) + noise(0.2))
    if log and changed then log[#log + 1] = { t = t, s = s } end
    t = t + 20
  end
  return t
end
local function rest(_) return 0, 0, 1.003 end   -- a 0.3% scale error, which g0 must absorb
local function first(log, state, after)
  for _, e in ipairs(log) do
    if e.s == state and e.t >= (after or 0) then return e.t end
  end
end

-- Pose: a 20 cm lift in 0.8 s (z = 0.1 (1 - cos(pi t / 0.8)), peak 1.5 m/s^2), then held still.
do
  local p, log = Pose.new(), {}
  local t = run(p, 0, 2000, rest, log)
  check(p.state == "still" and #log == 0, "at rest: still, no events")
  check(math.abs(p.g0 - 1.003) < 0.002, "g0 learns the sensor's 1.003 g at rest, got " .. p.g0)
  local start = t
  t = run(p, t, t + 800, function(s)
    local tau = (s - start / 1000)
    local a = 0.1 * (math.pi / 0.8) ^ 2 * math.cos(math.pi * tau / 0.8)
    return 0, 0, 1.003 + a / G
  end, log)
  local lifted = first(log, "lifted", start)
  check(lifted and lifted - start <= 500, "a 20 cm lift reads lifted within 500 ms")
  t = run(p, t, t + 1200, rest, log)
  check(first(log, "placed", start), "held still afterwards reads placed")
  check(p.last_h and math.abs(p.last_h - 0.20) < 0.06, "height change about 0.20 m, got " .. tostring(p.last_h))
  run(p, t, t + 3000, rest, log)
  check(p.state == "still", "then still")
end

-- Pose: a gentle 5 cm lift in 1 s (peak 0.025 g, no rotation) is still caught by the height.
do
  local p, log = Pose.new(), {}
  local t = run(p, 0, 2000, rest)
  local start = t
  run(p, t, t + 1000, function(s)
    local tau = s - start / 1000
    return 0, 0, 1.003 + 0.025 * (math.pi / 1.0) ^ 2 * math.cos(math.pi * tau / 1.0) / G
  end, log)
  check(first(log, "lifted", start), "a gentle 5 cm lift reads lifted")
end

-- Pose: a tap on the table (0.15 g for 40 ms) moves nothing: never lifted.
do
  local p, log = Pose.new(), {}
  local t = run(p, 0, 2000, rest)
  t = run(p, t, t + 40, function(_) return 0, 0, 1.153 end, log)
  run(p, t, t + 2000, rest, log)
  check(not first(log, "lifted"), "a tap is not a lift")
  check(first(log, "placed"), "a tap settles as placed")
end

-- Pose: picked up by tilting 25 degrees about x in 0.5 s (gravity rotates in the sensor frame).
do
  local p, log = Pose.new(), {}
  local t = run(p, 0, 2000, rest)
  local start = t
  t = run(p, t, t + 500, function(s)
    local ang = math.rad(25) * (s - start / 1000) / 0.5
    return 0, math.sin(ang) * 1.003, math.cos(ang) * 1.003, 50, 0, 0
  end, log)
  check(first(log, "lifted", start), "a 25 degree tilt while moving reads lifted")
  check(p.tilt > 18, "the attitude followed the tilt, got " .. string.format("%.1f", p.tilt))
end

-- Pose: picked up, tilted 35 degrees towards a product and held there with a hand's tremor: aimed.
do
  local p, log = Pose.new(), {}
  local t = run(p, 0, 2000, rest)
  local start = t
  t = run(p, t, t + 700, function(s)
    local ang = math.rad(35) * math.min(1, (s - start / 1000) / 0.7)
    return 0, math.sin(ang) * 1.003, math.cos(ang) * 1.003, 50, 0, 0
  end, log)
  check(first(log, "lifted", start), "tilting it up reads lifted")
  local held = t
  t = run(p, t, t + 1500, function(s)
    local ang = math.rad(35)
    local tremor = 0.004 * math.sin(s * 37)          -- about 0.004 g and 2 deg/s of hand tremor
    return 0, math.sin(ang) * 1.003 + tremor, math.cos(ang) * 1.003, 2.0 * math.sin(s * 23), 1.0, 0
  end, log)
  local aimed = first(log, "aimed", held)
  check(aimed and aimed - held <= 600, "held steady towards something reads aimed within 600 ms")
  local n = 0
  for _, e in ipairs(log) do if e.s == "aimed" then n = n + 1 end end
  check(n == 1, "aimed fires once per motion, got " .. n)
end

-- Pose: lifted, then put back down flat: placed, never aimed (no scan of the table).
do
  local p, log = Pose.new(), {}
  local t = run(p, 0, 2000, rest)
  local start = t
  -- Up 8 cm and back down in 1.2 s: z = 0.04 (1 - cos(2 pi t / 1.2)), so it ends where it started.
  t = run(p, t, t + 1200, function(s)
    local tau = s - start / 1000
    return 0, 0, 1.003 + 0.04 * (2 * math.pi / 1.2) ^ 2 * math.cos(2 * math.pi * tau / 1.2) / G
  end, log)
  run(p, t, t + 2000, rest, log)
  check(first(log, "lifted", start) or first(log, "moving", start), "the move registers")
  check(not first(log, "aimed"), "put back down flat: never aimed")
  check(first(log, "placed", start), "put back down: placed")
end

-- Pose: a 0.25 s free fall, then a 4 g impact: dropped.
do
  local p, log = Pose.new(), {}
  local t = run(p, 0, 2000, rest)
  t = run(p, t, t + 250, function(_) return 0, 0, 0.02 end, log)
  t = run(p, t, t + 40, function(_) return 0, 0, 4.0 end, log)
  check(first(log, "dropped"), "free fall then impact reads dropped")
end

-- Steps: 60 s of walking at 1.8 steps a second (0.25 g swing), sampled at 20 Hz like the device.
do
  local Steps = require("steps")
  local s = Steps.new({ weight_kg = 70, height_cm = 170 })
  local t = 0
  for _ = 1, 40 do s:update(1.0 + noise(0.003), t); t = t + 50 end
  check(s.count == 0, "at rest: no steps")
  for _ = 1, 1200 do
    s:update(1.0 + 0.25 * math.sin(2 * math.pi * 1.8 * t / 1000) + noise(0.02), t); t = t + 50
  end
  check(math.abs(s.count - 108) <= 5, "60 s at 1.8 Hz is about 108 steps, got " .. s.count)
  check(math.abs(s:distance_m() - 76) < 6, "about 76 m, got " .. string.format("%.0f", s:distance_m()))
  check(math.abs(s:kcal() - 2.8) < 0.4, "about 2.8 kcal, got " .. string.format("%.2f", s:kcal()))
  -- A shake, a tap and a put-down are not walking.
  local s2 = Steps.new()
  t = 0
  for _ = 1, 40 do s2:update(1.0, t); t = t + 50 end
  for i = 1, 4 do s2:update(i % 2 == 0 and 1.6 or 0.5, t); t = t + 50 end
  for _ = 1, 100 do s2:update(1.0 + noise(0.003), t); t = t + 50 end
  check(s2.count == 0, "a shake is not steps, got " .. s2.count)
  -- A heavier person burns more for the same steps.
  local light, heavy = Steps.new({ weight_kg = 50 }), Steps.new({ weight_kg = 100 })
  light.count, heavy.count = 1000, 1000
  check(math.abs(heavy:kcal() / light:kcal() - 2) < 1e-9, "kcal scales with weight")
end

-- Fake screen ------------------------------------------------------------------
local function fake_screen()
  local calls = {}
  return setmetatable({ calls = calls }, {
    __index = function(_, name)
      return function(_, ...) calls[#calls + 1] = { name = name, args = { ... } } end
    end,
  })
end
local function color(r, g, b) return string.format("%d,%d,%d", r, g, b) end
local function count(calls, name)
  local n = 0
  for _, c in ipairs(calls) do if c.name == name then n = n + 1 end end
  return n
end

-- Face, stateless ----------------------------------------------------------------
do
  for _, name in ipairs({ "calm", "busy", "think", "alert", "focus" }) do
    local s = fake_screen()
    local m = Face.draw(s, color, name, 1.0, 240, 240, 150)
    check(count(s.calls, "fill_round_rect") == 2, name .. ": two eyes")
    check(m == Face.MOODS[name], name .. ": uses its mood")
  end
  local s = fake_screen()
  Face.draw(s, color, "alert", 0, 240, 240, 150)
  check(s.calls[2].args[4] == "224,90,90", "alert body is red")
  local a1, a2 = fake_screen(), fake_screen()
  Face.draw(a1, color, "alert", 0.5, 240, 240, 150)
  Face.draw(a2, color, "alert", 2.5, 240, 240, 150)
  check(#a1.calls == #a2.calls and a1.calls[3].args[1] == a2.calls[3].args[1], "alert does not move")
  local c1, c2 = fake_screen(), fake_screen()
  Face.draw(c1, color, "think", 0.5, 240, 240, 150)
  Face.draw(c2, color, "think", 2.5, 240, 240, 150)
  check(c1.calls[3].args[1] ~= c2.calls[3].args[1], "think moves over time")
  check(Face.get("nonsense") == Face.MOODS.calm, "an unknown mood falls back to calm")
end

-- Face, physics --------------------------------------------------------------------
local function step(face, seconds, mood, motion)
  for _ = 1, math.floor(seconds / 0.05 + 0.5) do face:update(0.05, mood, motion) end
end
do
  -- Googly pupils roll downhill: tilted 30 degrees so gravity in the screen plane points right.
  local f = Face.new()
  step(f, 2.0, "calm", { gx = G * math.sin(math.rad(30)), gy = 0, ax = 0, ay = 0, a_up = 0 })
  local travel = 150 * f.m.eye_r * 0.5
  check(f.pupils[1].x > 0.95 * travel and math.abs(f.pupils[1].y) < 0.1 * travel, "pupils roll to the low side")
  -- Lying flat, gravity is perpendicular to the screen: the pupils stay put (no restoring force).
  local x0 = f.pupils[1].x
  step(f, 2.0, "calm", { gx = 0, gy = 0, ax = 0, ay = 0, a_up = 0 })
  check(math.abs(f.pupils[1].x - x0) < 0.05 * travel, "flat: the pupils stay where they stopped")
  -- They never leave the eye, however hard they are thrown.
  step(f, 0.3, "calm", { gx = 0, gy = 0, ax = -60, ay = 40, a_up = 0 })
  local p = f.pupils[2]
  check(math.sqrt(p.x * p.x + p.y * p.y) <= travel + 1e-6, "pupils stay inside the eye")
end
do
  -- The body lags behind an acceleration (inertia), then settles back when it stops.
  local f = Face.new()
  step(f, 0.6, "calm", { gx = 0, gy = 0, ax = 3, ay = 0, a_up = 0 })
  check(f.body.x < -3, "accelerating right, the body lags to the left, got " .. string.format("%.2f", f.body.x))
  step(f, 3.0, "calm", nil)
  check(math.abs(f.body.x) < 0.3, "it settles back once the acceleration stops")
  -- Accelerating upwards squashes it; it springs back afterwards.
  step(f, 0.15, "calm", { gx = 0, gy = 0, ax = 0, ay = 0, a_up = 4 })
  check(f.squash.s < -0.02, "upward acceleration squashes the blob, got " .. string.format("%.3f", f.squash.s))
  step(f, 3.0, "calm", nil)
  check(math.abs(f.squash.s) < 0.005, "and it springs back")
end
do
  -- Moods blend through time instead of jumping.
  local f = Face.new()
  f:update(0.05, "alert", nil)
  check(f.m.rgb[1] > 79 and f.m.rgb[1] < 224, "after 50 ms the colour is on its way")
  step(f, 1.5, "alert", nil)
  check(f.m.rgb[1] > 218 and f.m.rgb[2] < 96, "after 1.5 s it is red")
  local s = fake_screen()
  f:paint(s, color, 240, 240, 150)
  check(count(s.calls, "fill_round_rect") == 2, "the physical face draws two eyes")
end
do
  -- Pose to screen: gravity tilted towards sensor +x shows up as screen gravity on the x axis.
  local motion = Face.motion_from_pose({ up = { -0.5, 0, 0.866 }, lin = { 0, 0, 0 } })
  check(math.abs(motion.gx - 4.9) < 0.1 and math.abs(motion.gy) < 1e-9, "screen gravity follows the tilt")
end

-- Radar -----------------------------------------------------------------------
do
  local s = fake_screen()
  local n = Radar.draw(s, color, {
    rings = { -50, -70, -90 },
    nodes = { { id = "n1", rssi = -48, angle = 0, owned = true }, { id = "n2", rssi = -90, angle = 180, isNew = true } },
  }, 240, 240, 200)
  check(n == 2, "two nodes drawn")
  check(count(s.calls, "stroke_circle") == 3, "three rings")
  local _, y1 = Radar.position({ rssi = -48, angle = 0 }, 240, 240, 200)
  local _, y2 = Radar.position({ rssi = -90, angle = 0 }, 240, 240, 200)
  check(y1 > y2, "a stronger signal sits closer to the centre, and angle 0 points up")
  local xr, yr = Radar.position({ rssi = -70, angle = 90 }, 240, 240, 200)
  check(xr > 240 and yr == 240, "angle 90 points right (clockwise)")
  check(Radar.draw(fake_screen(), color, nil, 240, 240, 200) == 0, "no radar state draws empty rings")
end

-- Compass ---------------------------------------------------------------------
do
  check(Compass.heading(30, 0, -40, 0, 0, 1) == 0, "field along +x reads 0")
  check(Compass.heading(0, -30, -40, 0, 0, 1) == 90, "field along -y reads 90")
  check(Compass.heading(-30, 0, -40, 0, 0, 1) == 180, "field along -x reads 180")
  check(Compass.heading(0, 0, 0, 0, 0, 1) == nil, "no field, no heading")
  local h = Compass.heading(30, 0, -40, 0.1, 0.0, 0.995)
  check(h and (h <= 15 or h >= 345), "a 6 degree tilt keeps the heading near 0, got " .. tostring(h))
end

-- Modules (expansion slots) ---------------------------------------------------
do
  local Modules = require("modules")
  check(Modules.type_of("ESP\7rest") == 7 and Modules.type_of("XYZ\7") == nil and Modules.type_of(nil) == nil,
    "a descriptor starts with ESP and its type byte")
  local types = { [0x50] = 0x07, [0x51] = 0x16 }
  local reads = 0
  local read = function(addr) reads = reads + 1; return types[addr] end
  local m = Modules.new()
  -- The board as found: camera left, interaction right, plus two other chips on the bus.
  local both = { [0x4C] = true, [0x50] = true, [0x51] = true, [0x68] = true }
  check(#m:update(both, read) == 0, "the first scan announces nothing")
  local s = m:summary()
  check(s.left == "Camera" and s.right == "Interaction" and reads == 2, "the first scan names both modules")
  check(#m:update(nil, read) == 0 and m:summary().right == "Interaction", "a failed scan changes nothing")
  local left_only = { [0x50] = true }
  check(#m:update(left_only, read) == 0, "one scan without the right module is not yet a removal")
  check(#m:update(both, read) == 0 and m:summary().right == "Interaction", "a bounce back cancels it")
  m:update(left_only, read)
  local out = m:update(left_only, read)
  check(#out == 1 and out[1].slot == "right" and out[1].attached == false and out[1].name == "Interaction",
    "two scans in a row without it: the interaction module was removed")
  check(m:summary().right == false, "the right slot is empty now")
  types[0x51] = 0x12
  m:update(both, read)
  out = m:update(both, read)
  check(#out == 1 and out[1].attached and out[1].name == "Thermal" and out[1].type == 0x12, "a thermal module plugged in")
  types[0x50] = 0x99
  m:update({ [0x51] = true }, read); m:update({ [0x51] = true }, read)
  m:update(both, read); out = m:update(both, read)
  check(#out == 1 and out[1].name == "Module", "an unknown type is still announced, as a module")
end

-- Clip: the WAV header and when a recording stops --------------------------------------
do
  local Clip = require("clip")
  local h = Clip.wav_header(32000, 16000, 1, 16)
  check(#h == 44 and h:sub(1, 4) == "RIFF" and h:sub(9, 16) == "WAVEfmt " and h:sub(37, 40) == "data", "a 44-byte WAV header")
  local _, riff_size, _, _, fmt_len, pcm, ch, rate, byte_rate, block, bits, _, data = string.unpack("<c4I4c4c4I4I2I2I4I4I2I2c4I4", h)
  check(riff_size == 36 + 32000 and fmt_len == 16 and pcm == 1 and ch == 1 and rate == 16000, "header sizes and format")
  check(byte_rate == 32000 and block == 2 and bits == 16 and data == 32000, "header rates")
  check(Clip.bytes_for(100, 16000, 2) == 3200 and Clip.bytes_for(5000, 16000, 2) == 160000, "bytes for a duration")
  check(Clip.bytes_for(1, 22050, 4) % 4 == 0, "always a whole number of frames")
  check(Clip.ends(3200, 160000, false, 100) == nil, "keeps listening")
  check(Clip.ends(160000, 160000, false, 5000) == "max", "stops at the length limit")
  check(Clip.ends(6400, 160000, true, 200) == nil, "a tap in the first 600 ms is the first touch bouncing")
  check(Clip.ends(64000, 160000, true, 2000) == "tap", "a later tap ends it")
end

-- Face: the acknowledgement nod --------------------------------------------------------
do
  local f = Face.new()
  step(f, 0.5, "calm", nil)
  local s0 = fake_screen()
  f:paint(s0, color, 240, 240, 150)
  f:nod()
  local s1 = fake_screen()
  f:paint(s1, color, 240, 240, 150)
  local function eye_h(s) for _, c in ipairs(s.calls) do if c.name == "fill_round_rect" then return c.args[4] end end end
  check(eye_h(s1) < eye_h(s0) * 0.5, "a nod closes the eyes at once")
  f:update(0.05, "calm", nil)
  check(f.squash.s < -0.02, "and the body dips, got " .. string.format("%.3f", f.squash.s))
  step(f, 0.25, "calm", nil)
  local s2 = fake_screen()
  f:paint(s2, color, 240, 240, 150)
  check(eye_h(s2) > eye_h(s1) * 2, "the blink is over after a quarter of a second")
  step(f, 2.0, "calm", nil)
  check(math.abs(f.squash.s) < 0.005, "and the body springs back")
end

if failures > 0 then
  print(failures .. " check(s) failed")
  os.exit(1)
end
print("twin logic: all checks passed")
