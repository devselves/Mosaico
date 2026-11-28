-- Posture from the BMI270 (#14), estimated physically: lifted (angkat), aimed, placed (letak), moving,
-- still, and dropped. Pure logic: accelerometer in g, gyroscope in degrees per second, a millisecond clock.
--
--   local pose = Pose.new()
--   local state, changed = pose:update(ax, ay, az, now_ms, gx, gy, gz)
--   pose.up        unit "up" vector in the sensor frame (opposite to gravity)
--   pose.lin       linear acceleration with gravity removed, m/s^2, sensor frame
--   pose.vz, pose.h  vertical velocity (m/s) and height change (m) since the last rest
--   pose.tilt      angle between the current and the resting "up", degrees
--
-- The physics:
--   An accelerometer measures specific force f = a - g. At rest f points up with magnitude g (1 g).
--   1. Attitude: the "up" direction is propagated with the gyroscope (a rotating body sees the world turn
--      the other way) and pulled towards the measured f when |f| is close to 1 g (a complementary filter),
--      so it stays right while the device moves and does not drift while it rests.
--   2. Linear acceleration: lin = (f - g0 * up) * 9.80665, where g0 is the magnitude of f measured at rest.
--      Using the measured g0 instead of exactly 1 g cancels the sensor's scale error.
--   3. Vertical motion: the vertical component a_z = dot(lin, up) is integrated into velocity and height
--      during a motion episode only, and both are reset to zero whenever the device is at rest (a zero-
--      velocity update), so integration drift cannot build up.
--   4. Events: lifted when the height rises past LIFT_H or the upward speed passes LIFT_V, or the device
--      tilts past TILT_LIFT while moving; placed when it comes to rest after moving; still after that
--      settles; dropped after free fall (|f| near 0 g for FALL_MS) followed by an impact.
--   5. Aimed (the scan trigger): after a lift, the device is held steady (slow rotation, little
--      acceleration, a looser test than rest, so a hand's tremor passes) for AIM_MS, and it is held up
--      for a reason: tilted AIM_TILT from where it lay, or still AIM_H above it. Putting it back down flat
--      is neither, so it gives placed, never aimed.

local Pose = {}
Pose.__index = Pose

local G = 9.80665

Pose.REST_DEV = 0.008     -- g: |f| within this of g0 (rest noise measured on the board: +-0.0025 g), and
Pose.REST_GYRO = 3.0      -- deg/s: rotation slower than this, across
Pose.REST_MS = 300        -- ms, means at rest (the zero-velocity condition)
Pose.MOVE_DEV = 0.015     -- g: |f| this far from g0 starts a motion episode, or
Pose.MOVE_GYRO = 10.0     -- deg/s: rotation this fast does
Pose.LIFT_H = 0.03        -- m: rising this far means lifted
Pose.LIFT_V = 0.12        -- m/s: or moving up this fast
Pose.TILT_LIFT = 15       -- degrees from the resting attitude while moving also counts as picked up
Pose.FALL_G = 0.3         -- g: |f| below this is free fall
Pose.FALL_MS = 80         -- ms of free fall before an impact counts as a drop
Pose.IMPACT_G = 2.0       -- g: an impact this hard after free fall
Pose.EVENT_MS = 1500      -- lifted, placed and dropped are reported this long before settling
Pose.MAX_EPISODE_MS = 4000 -- integration stops after this long in motion (drift would dominate)
Pose.ATTITUDE_GAIN = 2.0  -- 1/s: how fast "up" is pulled towards the measured gravity when |f| ~ 1 g
Pose.AIM_GYRO = 6.0       -- deg/s: steady enough to aim
Pose.AIM_LIN = 0.4        -- m/s^2: and accelerating less than this
Pose.AIM_MS = 250         -- ms held steady (shorter than REST_MS, so aiming wins over placed)
Pose.AIM_TILT = 20        -- degrees from the resting attitude, or
Pose.AIM_H = 0.05         -- m above it

local function len(x, y, z) return math.sqrt(x * x + y * y + z * z) end
local function dot(a, b) return a[1] * b[1] + a[2] * b[2] + a[3] * b[3] end
local function normalise(v)
  local n = len(v[1], v[2], v[3])
  if n < 1e-9 then return { 0, 0, 1 } end
  return { v[1] / n, v[2] / n, v[3] / n }
end
local function cross(a, b)
  return { a[2] * b[3] - a[3] * b[2], a[3] * b[1] - a[1] * b[3], a[1] * b[2] - a[2] * b[1] }
end
local function angle_deg(a, b)
  return math.deg(math.acos(math.max(-1, math.min(1, dot(a, b)))))
end

function Pose.new()
  return setmetatable({
    state = "still",
    since = 0,
    resting = true,
    up = nil,          -- set from the first sample
    rest_up = nil,
    g0 = 1.0,          -- |f| at rest, in g, learned
    lin = { 0, 0, 0 },
    vz = 0, h = 0,
    tilt = 0,
    t = nil,
    quiet_since = nil, -- start of the current at-rest stretch
    episode_start = nil,
    fall_since = nil,
    fell = false,
  }, Pose)
end

function Pose:_set(state, now)
  if self.state ~= state then
    self.state, self.since = state, now
    return true
  end
  return false
end

function Pose:update(ax, ay, az, now, gx, gy, gz)
  local dt = self.t and math.max(0, math.min(0.2, (now - self.t) / 1000)) or 0
  self.t = now
  local f = { ax, ay, az }
  local fmag = len(ax, ay, az)
  local w = { math.rad(gx or 0), math.rad(gy or 0), math.rad(gz or 0) }   -- rad/s
  local rate = math.deg(len(w[1], w[2], w[3]))                           -- deg/s

  -- 1. Attitude: propagate "up" with the gyroscope, then pull it towards f when |f| ~ 1 g.
  if not self.up then
    self.up = normalise(f)
    self.rest_up = self.up
  else
    -- In the body frame a fixed world vector changes as d(up)/dt = -w x up.
    local d = cross(w, self.up)
    local up = { self.up[1] - d[1] * dt, self.up[2] - d[2] * dt, self.up[3] - d[3] * dt }
    local trust = math.max(0, 1 - math.abs(fmag - self.g0) / 0.15)   -- 1 at 1 g, 0 beyond +-0.15 g
    local k = math.min(1, Pose.ATTITUDE_GAIN * dt * trust)
    if fmag > 0.2 then
      local m = normalise(f)
      up = { up[1] + (m[1] - up[1]) * k, up[2] + (m[2] - up[2]) * k, up[3] + (m[3] - up[3]) * k }
    end
    self.up = normalise(up)
  end

  -- 2. Linear acceleration with gravity removed, m/s^2.
  self.lin = { (ax - self.g0 * self.up[1]) * G, (ay - self.g0 * self.up[2]) * G, (az - self.g0 * self.up[3]) * G }
  local a_up = dot(self.lin, self.up)

  -- Rest and motion conditions.
  local quiet = math.abs(fmag - self.g0) < Pose.REST_DEV and rate < Pose.REST_GYRO
  local moving_now = math.abs(fmag - self.g0) >= Pose.MOVE_DEV or rate >= Pose.MOVE_GYRO
  if quiet then
    self.quiet_since = self.quiet_since or now
  else
    self.quiet_since = nil
  end
  local at_rest = self.quiet_since ~= nil and now - self.quiet_since >= Pose.REST_MS

  local changed = false

  -- Free fall then impact: dropped.
  if fmag < Pose.FALL_G then
    self.fall_since = self.fall_since or now
    if now - self.fall_since >= Pose.FALL_MS then self.fell = true end
  else
    self.fall_since = nil
    if self.fell and fmag >= Pose.IMPACT_G then
      self.fell = false
      self.resting = false
      self.episode_start = now
      self.vz, self.h = 0, 0
      local dropped = self:_set("dropped", now)
      return self.state, dropped or changed
    end
  end

  if self.resting then
    if at_rest then
      -- Learn g0 and the resting attitude slowly while truly at rest.
      self.g0 = self.g0 + (fmag - self.g0) * math.min(1, 0.5 * dt)
      self.rest_up = self.up
    end
    if moving_now then
      self.resting = false
      self.episode_start = now
      self.vz, self.h = 0, 0
      self.tilt = 0
      changed = self:_set("moving", now)
    end
  else
    -- 3. Vertical motion inside the episode.
    if now - self.episode_start <= Pose.MAX_EPISODE_MS then
      self.vz = self.vz + a_up * dt
      self.h = self.h + self.vz * dt
    end
    self.tilt = angle_deg(self.rest_up or self.up, self.up)
    -- Aimed: steady after a lift, and held up (tilted or raised), once per motion.
    local lin_mag = len(self.lin[1], self.lin[2], self.lin[3])
    if rate < Pose.AIM_GYRO and lin_mag < Pose.AIM_LIN then
      self.steady_since = self.steady_since or now
    else
      self.steady_since = nil
    end
    local held_up = angle_deg(self.rest_up or self.up, self.up) >= Pose.AIM_TILT or self.h >= Pose.AIM_H
    if self.lifted_once and not self.aimed_once and held_up and self.steady_since
        and now - self.steady_since >= Pose.AIM_MS then
      self.aimed_once = true
      changed = self:_set("aimed", now) or changed
    end
    local rose = self.h >= Pose.LIFT_H or self.vz >= Pose.LIFT_V
    local turned = self.tilt >= Pose.TILT_LIFT
    if (rose or turned) and self.state ~= "lifted" and self.state ~= "dropped" and self.state ~= "aimed"
        and not (self.state == "moving" and self.lifted_once) then
      self.lifted_once = true
      changed = self:_set("lifted", now) or changed
    end
    if at_rest then
      -- Zero-velocity update: the device is still, so its velocity is zero; keep the height change.
      self.resting = true
      self.last_h = self.h
      self.vz = 0
      self.lifted_once = false
      self.aimed_once = false
      self.steady_since = nil
      self.rest_up = self.up
      changed = self:_set("placed", now) or changed
    end
  end

  -- Settle the short-lived events.
  if now - self.since >= Pose.EVENT_MS then
    if self.state == "lifted" or self.state == "dropped" or self.state == "aimed" then
      changed = self:_set(self.resting and "still" or "moving", now) or changed
    elseif self.state == "placed" then
      changed = self:_set("still", now) or changed
    end
  end
  return self.state, changed
end

return Pose
