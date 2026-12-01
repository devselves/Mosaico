-- The PandAI face on the device screen (#16), drawn with the display module's shapes and moved by physics.
-- Mood values follow PandAI's src/blob.rs (docs/contracts.md, section 2).
--
--   local face = Face.new()
--   face:update(dt, mood, motion)    -- motion = Face.motion_from_pose(pose), or nil when there is no IMU
--   face:paint(screen, color, cx, cy, radius)
--   Face.draw(screen, color, mood, t, cx, cy, radius)   -- stateless, no physics (small faces, tests)
--
-- The physics, all in screen pixels with x to the right and y down:
--   * Body: the blob's centre is a mass on a damped spring (about 3.5 Hz, damping ratio 0.3). When the device
--     accelerates, the blob lags behind (the inertial force is -m a), overshoots and settles.
--   * Squash: vertical acceleration of the device squashes or stretches the blob through a second damped
--     spring, keeping its area roughly constant (stretch y by s, x by 1/s).
--   * Pupils: each pupil is a weighted ball in a round eye (googly eyes). It rolls under the component of
--     gravity that lies in the screen plane plus the inertial force, slowed by rolling friction, and
--     bounces off the rim with a restitution of 0.4. Lying flat, gravity is perpendicular to the screen
--     and the pupils stay where they stopped, as real ones would.
--   * Mood: shape and colour approach the target mood exponentially (time constant 0.25 s), not instantly.
--   * Idle life (breathing, slowly turning lobes, blinks) is muscle, not physics, and stops for "alert".
--   * face:nod() acknowledges an event: a kick to the squash spring (the whole body nods) and a blink, after
--     PandAI's rule that a blink means something just arrived. The voice job uses it for "I heard you".

local Face = {}
Face.__index = Face

local BASE = {
  girth = 0.95, lobes = 3, lobe_depth = 0.0, eye_r = 0.26, eye_squash = 1.0,
  eye_sep = 0.42, eye_y = 0.07, rgb = { 79, 168, 139 }, still = false,
}

local function mood(over)
  local m = {}
  for k, v in pairs(BASE) do m[k] = v end
  for k, v in pairs(over) do m[k] = v end
  return m
end

Face.MOODS = {
  calm = mood({ lobe_depth = 0.02 }),
  busy = mood({ girth = 0.90, lobe_depth = 0.06, rgb = { 110, 180, 120 } }),
  think = mood({ girth = 0.90, lobes = 6, lobe_depth = 0.10, eye_squash = 0.30 }),
  alert = mood({ girth = 0.84, lobes = 5, lobe_depth = 0.22, eye_r = 0.30, eye_sep = 0.46,
                 rgb = { 224, 90, 90 }, still = true }),
  focus = mood({ girth = 1.00, lobes = 4, lobe_depth = 0.04, eye_r = 0.29, eye_sep = 0.44,
                 rgb = { 120, 213, 171 } }),
}

-- Physical constants.
Face.BODY_HZ, Face.BODY_ZETA = 3.5, 0.3
Face.SQUASH_HZ, Face.SQUASH_ZETA = 5.0, 0.35
Face.PX_PER_MS2 = 2.5          -- body offset per m/s^2 of steady acceleration, in pixels at radius 150
Face.SQUASH_PER_MS2 = 0.012    -- relative stretch per m/s^2 of vertical acceleration
Face.PUPIL_GAIN = 900          -- px/s^2 of pupil acceleration per 1 g in the screen plane (radius 150)
Face.PUPIL_FRICTION = 3.5      -- 1/s, rolling friction
Face.PUPIL_RESTITUTION = 0.4
Face.MOOD_TAU = 0.25           -- s
Face.NOD_KICK = -3.0           -- 1/s added to the squash velocity: a dip of about 7%, then it springs back
Face.BLINK_S = 0.15            -- s, the eyes closed for an acknowledgement
Face.SUBSTEP = 0.005           -- s, integration step

-- How the sensor axes appear on the screen: screen_x = sx * sensor[ix], screen_y = sy * sensor[iy].
-- Not yet checked on the board: tilt it to the right and the pupils must roll right; fix the signs if not.
Face.AXES = { ix = 1, sx = 1, iy = 2, sy = -1 }

function Face.get(name)
  return Face.MOODS[name] or Face.MOODS.calm
end

local function copy_mood(m)
  return { girth = m.girth, lobes = m.lobes, lobe_depth = m.lobe_depth, eye_r = m.eye_r,
           eye_squash = m.eye_squash, eye_sep = m.eye_sep, eye_y = m.eye_y,
           rgb = { m.rgb[1], m.rgb[2], m.rgb[3] }, still = m.still }
end

function Face.new()
  return setmetatable({
    t = 0,
    name = "calm",
    m = copy_mood(Face.MOODS.calm),
    body = { x = 0, y = 0, vx = 0, vy = 0 },
    squash = { s = 0, v = 0 },
    pupils = { { x = 0, y = 0, vx = 0, vy = 0 }, { x = 0, y = 0, vx = 0, vy = 0 } },
    blink_until = 0,
  }, Face)
end

function Face:nod()
  self.squash.v = self.squash.v + Face.NOD_KICK
  self.blink_until = self.t + Face.BLINK_S
end

-- Sensor-frame pose (lib/pose.lua) to screen-plane motion, in m/s^2.
function Face.motion_from_pose(pose)
  if not pose or not pose.up then return nil end
  local A = Face.AXES
  local g = { -pose.up[1] * 9.80665, -pose.up[2] * 9.80665, -pose.up[3] * 9.80665 }   -- gravity, pointing down
  local lin = pose.lin or { 0, 0, 0 }
  local a_up = lin[1] * pose.up[1] + lin[2] * pose.up[2] + lin[3] * pose.up[3]
  return {
    gx = A.sx * g[A.ix], gy = A.sy * g[A.iy],          -- gravity in the screen plane
    ax = A.sx * lin[A.ix], ay = A.sy * lin[A.iy],      -- device acceleration in the screen plane
    a_up = a_up,                                         -- device acceleration along "up"
  }
end

-- Keeps a pupil inside its eye (in units where the free travel radius is `limit`), bouncing on the rim.
local function confine(p, limit)
  local d = math.sqrt(p.x * p.x + p.y * p.y)
  if d > limit and d > 0 then
    local nx, ny = p.x / d, p.y / d
    p.x, p.y = nx * limit, ny * limit
    local vn = p.vx * nx + p.vy * ny
    if vn > 0 then
      p.vx = p.vx - (1 + Face.PUPIL_RESTITUTION) * vn * nx
      p.vy = p.vy - (1 + Face.PUPIL_RESTITUTION) * vn * ny
    end
  end
end

local function spring_step(x, v, target_force, hz, zeta, dt)
  local w = 2 * math.pi * hz
  local acc = -w * w * x - 2 * zeta * w * v + target_force
  v = v + acc * dt                 -- semi-implicit Euler: stable at this step size
  return x + v * dt, v
end

function Face:update(dt, name, motion)
  dt = math.max(0, math.min(0.25, dt or 0))
  self.t = self.t + dt
  self.name = Face.MOODS[name] and name or "calm"
  local target = Face.MOODS[self.name]
  local k = 1 - math.exp(-dt / Face.MOOD_TAU)
  local m = self.m
  for _, key in ipairs({ "girth", "lobes", "lobe_depth", "eye_r", "eye_squash", "eye_sep", "eye_y" }) do
    m[key] = m[key] + (target[key] - m[key]) * k
  end
  for i = 1, 3 do m.rgb[i] = m.rgb[i] + (target.rgb[i] - m.rgb[i]) * k end
  m.still = target.still

  local mo = motion or { gx = 0, gy = 0, ax = 0, ay = 0, a_up = 0 }
  local steps = math.max(1, math.ceil(dt / Face.SUBSTEP))
  local h = dt / steps
  local wb = 2 * math.pi * Face.BODY_HZ
  for _ = 1, steps do
    -- Body lags the device: force per unit mass = -a (inertial), scaled to pixels.
    -- Steady state of x'' = -w^2 x + F is x = F / w^2, so F = -a * PX_PER_MS2 * w^2 gives -a * PX_PER_MS2 px.
    local fx = -mo.ax * Face.PX_PER_MS2 * wb * wb
    local fy = -mo.ay * Face.PX_PER_MS2 * wb * wb
    self.body.x, self.body.vx = spring_step(self.body.x, self.body.vx, fx, Face.BODY_HZ, Face.BODY_ZETA, h)
    self.body.y, self.body.vy = spring_step(self.body.y, self.body.vy, fy, Face.BODY_HZ, Face.BODY_ZETA, h)
    -- Squash along the screen's vertical: upward acceleration compresses the blob.
    local ws = 2 * math.pi * Face.SQUASH_HZ
    local fs = -mo.a_up * Face.SQUASH_PER_MS2 * ws * ws
    self.squash.s, self.squash.v = spring_step(self.squash.s, self.squash.v, fs, Face.SQUASH_HZ, Face.SQUASH_ZETA, h)
    -- Pupils: roll under in-plane gravity and the inertial force, with friction; bounce on the rim.
    local px_per_ms2 = Face.PUPIL_GAIN / 9.80665
    local ex = (mo.gx - mo.ax) * px_per_ms2
    local ey = (mo.gy - mo.ay) * px_per_ms2
    for _, p in ipairs(self.pupils) do
      p.vx = p.vx + (ex - Face.PUPIL_FRICTION * p.vx) * h
      p.vy = p.vy + (ey - Face.PUPIL_FRICTION * p.vy) * h
      p.x, p.y = p.x + p.vx * h, p.y + p.vy * h
      confine(p, 150 * m.eye_r * 0.5)   -- free travel in the 150 px reference frame
    end
  end
  self.squash.s = math.max(-0.35, math.min(0.35, self.squash.s))
end

local function shade(rgb, k)
  return math.floor(rgb[1] * k), math.floor(rgb[2] * k), math.floor(rgb[3] * k)
end

local function tint(rgb, k)
  return math.floor(rgb[1] + (255 - rgb[1]) * k), math.floor(rgb[2] + (255 - rgb[2]) * k),
    math.floor(rgb[3] + (255 - rgb[3]) * k)
end

local function render(screen, color, m, t, cx, cy, radius, body, squash, pupils, blinking)
  local wobble = m.still and 0 or t
  local breathe = m.still and 1 or (1 + 0.02 * math.sin(wobble * 2.0))
  local scale = radius / 150
  local ox = body and math.floor(body.x * scale + 0.5) or 0
  local oy = body and math.floor(body.y * scale + 0.5) or 0
  local s = squash or 0
  local sy, sx = 1 + s, 1 / (1 + s)       -- area-preserving squash and stretch
  local r = radius * m.girth * breathe
  local rgb = { math.floor(m.rgb[1] + 0.5), math.floor(m.rgb[2] + 0.5), math.floor(m.rgb[3] + 0.5) }
  local lobes = math.max(3, math.floor(m.lobes + 0.5))
  local x0, y0 = cx + ox, cy + oy

  -- Body: a darker rim, the body, lobes around the edge, all squashed by (sx, sy).
  local rr = math.floor(r)
  local body_col = color(rgb[1], rgb[2], rgb[3])
  screen:fill_circle(x0, y0, rr + 3, color(shade(rgb, 0.55)))
  screen:fill_circle(x0, y0, rr, body_col)
  -- Squash: extra lobes on the long axis stand in for an ellipse, which the display API does not have.
  if math.abs(s) > 0.02 then
    local d = math.floor(r * math.abs(s) * 0.9)
    if s > 0 then
      screen:fill_circle(x0, y0 - d, math.floor(r * sx), body_col)
      screen:fill_circle(x0, y0 + d, math.floor(r * sx), body_col)
    else
      screen:fill_circle(x0 - d, y0, math.floor(r * sy), body_col)
      screen:fill_circle(x0 + d, y0, math.floor(r * sy), body_col)
    end
  end
  if m.lobe_depth > 0.005 then
    local lobe_r = math.floor(r * (0.45 + m.lobe_depth))
    local lobe_d = r - lobe_r + r * m.lobe_depth * 0.8
    local turn = wobble * 0.35
    for k = 0, lobes - 1 do
      local a = turn + k * 2 * math.pi / lobes
      screen:fill_circle(x0 + math.floor(lobe_d * math.cos(a) * sx), y0 + math.floor(lobe_d * math.sin(a) * sy),
        lobe_r, body_col)
    end
  end
  screen:fill_circle(x0 - math.floor(r * 0.35), y0 - math.floor(r * 0.4 * sy), math.floor(r * 0.28),
    color(tint(rgb, 0.18)))

  -- Eyes, with pupils placed by physics when there is a state.
  local blink = 1.0
  if blinking then
    blink = 0.15
  elseif not m.still then
    local phase = wobble % 4.0
    if phase < 0.12 then blink = 0.15 end
  end
  local er = math.floor(r * m.eye_r)
  local eh = math.max(2, math.floor(er * m.eye_squash * blink * sy))
  local sep = math.floor(r * m.eye_sep * sx)
  local ey = y0 - math.floor(r * m.eye_y * sy)
  local white, pupil_col = color(238, 242, 246), color(16, 16, 22)
  local pr = math.max(1, math.floor(math.min(er, eh) * 0.5))
  local limit = math.max(0, math.min(er, eh) - pr)
  for i, side in ipairs({ -1, 1 }) do
    local ex = x0 + side * sep
    screen:fill_round_rect(ex - er, ey - eh, er * 2, eh * 2, math.min(er, eh), white)
    local dx, dy = 0, 0
    if pupils then
      local p = pupils[i]
      local travel = 150 * m.eye_r * 0.5    -- free travel in the 150 px reference frame
      local k = travel > 0 and limit / travel or 0
      dx, dy = math.floor(p.x * k + 0.5), math.floor(p.y * k + 0.5)
    end
    screen:fill_circle(ex + dx, ey + dy, pr, pupil_col)
  end
  return m
end

function Face:paint(screen, color, cx, cy, radius)
  return render(screen, color, self.m, self.t, cx, cy, radius, self.body, self.squash.s, self.pupils,
    self.t < self.blink_until)
end

-- Stateless drawing, no physics: used for the small face on the radar view and by the tests.
function Face.draw(screen, color, name, t, cx, cy, radius)
  local m = Face.get(name)
  render(screen, color, m, t, cx, cy, radius, nil, 0, nil)
  return m
end

return Face
