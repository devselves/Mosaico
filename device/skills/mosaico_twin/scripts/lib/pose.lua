-- Posture from the BMI270 (#14): lifted (angkat), placed (letak), moving, still.
-- Pure logic: feed it accelerometer samples in g, gyroscope samples in degrees per second (optional),
-- and a millisecond clock; no hardware access here.
--
--   local pose = Pose.new()
--   local state, changed = pose:update(ax, ay, az, now_ms, gx, gy, gz)
--
-- At rest the acceleration magnitude is a steady 1 g and the gyroscope reads near zero. A gentle pick-up
-- hardly changes the magnitude (the first version missed it), but it always rotates the device, so the
-- gyroscope decides most lifts; a change of tilt from the resting attitude counts too.

local Pose = {}
Pose.__index = Pose

Pose.MOVE_DEV = 0.06      -- g: one sample this far from 1 g means movement
Pose.REST_SPREAD = 0.03   -- g: max - min of the window under this means at rest
Pose.GYRO_MOVE = 12       -- deg/s: rotation faster than this means movement
Pose.GYRO_REST = 4        -- deg/s: rest needs rotation slower than this across the window
Pose.TILT_MOVE = 8        -- degrees: the gravity direction moving this far from the resting attitude
Pose.WINDOW_MS = 400      -- rest must hold for this long
Pose.EVENT_MS = 1500      -- lifted and placed are shown this long before settling

function Pose.new()
  return setmetatable({
    state = "still",
    since = 0,
    resting = true,
    window = {},
    rest_g = nil,   -- unit gravity vector while at rest
  }, Pose)
end

local function norm(x, y, z)
  return math.sqrt(x * x + y * y + z * z)
end

local function angle_deg(a, b)
  local dot = a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
  return math.deg(math.acos(math.max(-1, math.min(1, dot))))
end

function Pose:_set(state, now)
  if self.state ~= state then
    self.state = state
    self.since = now
    return true
  end
  return false
end

function Pose:update(ax, ay, az, now, gx, gy, gz)
  local mag = norm(ax, ay, az)
  local rate = (gx and gy and gz) and norm(gx, gy, gz) or 0
  local w = self.window
  w[#w + 1] = { t = now, m = mag, r = rate }
  while #w > 1 and now - w[1].t > Pose.WINDOW_MS do
    table.remove(w, 1)
  end

  local lo, hi, rmax = math.huge, -math.huge, 0
  for i = 1, #w do
    lo = math.min(lo, w[i].m)
    hi = math.max(hi, w[i].m)
    rmax = math.max(rmax, w[i].r)
  end
  local unit = mag > 0.2 and { ax / mag, ay / mag, az / mag } or nil
  local tilted = self.resting and self.rest_g and unit and angle_deg(self.rest_g, unit) >= Pose.TILT_MOVE

  local window_full = now - w[1].t >= Pose.WINDOW_MS * 0.9
  local at_rest = window_full and (hi - lo) < Pose.REST_SPREAD and math.abs(mag - 1.0) < Pose.MOVE_DEV
    and rmax < Pose.GYRO_REST
  local moving_now = math.abs(mag - 1.0) >= Pose.MOVE_DEV or (hi - lo) >= Pose.REST_SPREAD * 2
    or rate >= Pose.GYRO_MOVE or tilted

  if self.resting and at_rest and unit then
    self.rest_g = unit  -- follow slow drift while resting
  end

  local changed = false
  if self.resting and moving_now then
    self.resting = false
    changed = self:_set("lifted", now)
  elseif not self.resting and at_rest then
    self.resting = true
    self.rest_g = unit
    changed = self:_set("placed", now)
  elseif now - self.since >= Pose.EVENT_MS then
    if self.state == "lifted" then
      changed = self:_set("moving", now)
    elseif self.state == "placed" then
      changed = self:_set("still", now)
    end
  end
  return self.state, changed
end

return Pose
