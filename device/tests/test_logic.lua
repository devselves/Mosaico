-- Checks for the twin's pure Lua logic, on the Mac: lua device/tests/test_logic.lua
-- The libraries take the screen as a parameter, so a fake screen records the drawing calls.

local root = arg[0]:match("^(.*)/tests/") or "device"
package.path = root .. "/skills/mosaico_twin/scripts/lib/?.lua;" .. package.path

local Pose = require("pose")
local Face = require("face")
local Radar = require("radar")

local failures = 0
local function check(cond, msg)
  if not cond then
    failures = failures + 1
    print("FAIL: " .. msg)
  end
end

-- Pose ------------------------------------------------------------------------
-- 50 Hz samples. Rest on a table (z = 1 g), lift, carry, put down, rest.
do
  local p = Pose.new()
  local t, dt = 0, 20
  local log = {}
  local function feed(ms, fx)
    local stop = t + ms
    while t < stop do
      local x, y, z = fx(t)
      local s = p:update(x, y, z, t)
      log[#log + 1] = { t = t, s = s }
      t = t + dt
    end
  end
  local function rest(_) return 0.0, 0.0, 1.0 end
  feed(2000, function(tt) return 0.0, 0.0, 1.0 + 0.003 * math.sin(tt) end)
  check(p.state == "still", "at rest on a table reads still, got " .. p.state)

  local lift_start = t
  feed(300, function(_) return 0.05, 0.02, 1.25 end) -- upward push
  local first_lifted
  for _, e in ipairs(log) do
    if e.t >= lift_start and e.s == "lifted" then first_lifted = e.t break end
  end
  check(first_lifted and first_lifted - lift_start <= 500, "lifted within 500 ms of the push")

  feed(2500, function(tt) return 0.2 * math.sin(tt / 90), 0.15 * math.cos(tt / 70), 1.0 + 0.2 * math.sin(tt / 50) end)
  check(p.state == "moving", "carried around reads moving, got " .. p.state)

  local put_down = t
  feed(1000, rest)
  local first_placed
  for _, e in ipairs(log) do
    if e.t >= put_down and e.s == "placed" then first_placed = e.t break end
  end
  check(first_placed ~= nil, "putting it down reads placed")

  local settle = t
  feed(5000, function(tt) return 0.0, 0.0, 1.0 + 0.004 * math.sin(tt / 30) end)
  check(p.state == "still", "settled again")

  -- A gentle pick-up: the magnitude stays within 0.02 g of 1 g, but the device rotates at 20-40 deg/s.
  local p2 = Pose.new()
  local t2 = 0
  local function feed2(ms, fx)
    local stop = t2 + ms
    while t2 < stop do
      local ax, ay, az, gx, gy, gz = fx(t2)
      p2:update(ax, ay, az, t2, gx, gy, gz)
      t2 = t2 + 20
    end
  end
  feed2(2000, function(_) return 0.0, 0.0, 1.0, 0.3, -0.2, 0.1 end)
  check(p2.state == "still", "gyro noise at rest stays still")
  local gentle = t2
  local lifted_at
  local stop = t2 + 600
  while t2 < stop do
    local s = p2:update(0.0, 0.01, 1.015, t2, 25.0, 10.0, 3.0)
    if s == "lifted" and not lifted_at then lifted_at = t2 end
    t2 = t2 + 20
  end
  check(lifted_at and lifted_at - gentle <= 500, "a gentle pick-up (gyro only) reads lifted within 500 ms")

  -- A slow tilt with no gyro data: the gravity direction moves 10 degrees.
  local p3 = Pose.new()
  local t3 = 0
  for _ = 1, 100 do p3:update(0.0, 0.0, 1.0, t3); t3 = t3 + 20 end
  local seen_lift = false
  for _ = 1, 20 do
    if p3:update(0.17, 0.0, 0.985, t3) == "lifted" then seen_lift = true end
    t3 = t3 + 20
  end
  check(seen_lift, "a 10 degree tilt counts as picked up (then settles as placed if held perfectly still)")
  local flips = 0
  for i = 2, #log do
    if log[i].t >= settle + 1600 and log[i].s ~= log[i - 1].s then flips = flips + 1 end
  end
  check(p.state == "still", "5 s at rest reads still, got " .. p.state)
  check(flips == 0, "no flicker while at rest, got " .. flips .. " changes")
end

-- Fake screen ------------------------------------------------------------------
local function fake_screen()
  local calls = {}
  local s = setmetatable({ calls = calls }, {
    __index = function(_, name)
      return function(_, ...) calls[#calls + 1] = { name = name, args = { ... } } end
    end,
  })
  return s
end
local function color(r, g, b) return string.format("%d,%d,%d", r, g, b) end
local function count(calls, name)
  local n = 0
  for _, c in ipairs(calls) do if c.name == name then n = n + 1 end end
  return n
end

-- Face ------------------------------------------------------------------------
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
  local Compass = require("compass")
  -- Flat (gravity on +z), field pointing along +x: heading 0; along -y: 90 (east, clockwise).
  check(Compass.heading(30, 0, -40, 0, 0, 1) == 0, "field along +x reads 0")
  check(Compass.heading(0, -30, -40, 0, 0, 1) == 90, "field along -y reads 90")
  check(Compass.heading(-30, 0, -40, 0, 0, 1) == 180, "field along -x reads 180")
  check(Compass.heading(0, 0, 0, 0, 0, 1) == nil, "no field, no heading")
  -- A small tilt barely changes the heading.
  local h = Compass.heading(30, 0, -40, 0.1, 0.0, 0.995)
  check(h and (h <= 15 or h >= 345), "a 6 degree tilt keeps the heading near 0, got " .. tostring(h))
end

if failures > 0 then
  print(failures .. " check(s) failed")
  os.exit(1)
end
print("twin logic: all checks passed")
