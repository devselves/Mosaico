-- Posture from the BMI270 accelerometer (#14): lifted (angkat), placed (letak), moving, still.
-- Pure logic: feed it samples in g with a millisecond clock; no hardware access here.
--
--   local pose = Pose.new()
--   local state, changed = pose:update(ax, ay, az, now_ms)
--
-- At rest the magnitude of the acceleration is 1 g and steady. Movement shows as the magnitude
-- leaving 1 g or wobbling. "lifted" is the first moments of movement after rest; "placed" is the
-- first moments of rest after movement; both then settle into "moving" or "still".

local Pose = {}
Pose.__index = Pose

Pose.MOVE_DEV = 0.08      -- g: one sample this far from 1 g means movement started
Pose.REST_SPREAD = 0.03   -- g: max - min of the window under this means at rest
Pose.WINDOW_MS = 400      -- rest must hold for this long
Pose.EVENT_MS = 1500      -- lifted and placed are shown this long before settling
Pose.FLAT_Z = 0.85        -- |z| above this (in g) at rest means lying flat, face up or down

function Pose.new()
  return setmetatable({
    state = "still",
    since = 0,
    resting = true,
    window = {},
    flat = true,
  }, Pose)
end

local function magnitude(x, y, z)
  return math.sqrt(x * x + y * y + z * z)
end

function Pose:_set(state, now)
  if self.state ~= state then
    self.state = state
    self.since = now
    return true
  end
  return false
end

function Pose:update(ax, ay, az, now)
  local mag = magnitude(ax, ay, az)
  local w = self.window
  w[#w + 1] = { t = now, m = mag }
  while #w > 1 and now - w[1].t > Pose.WINDOW_MS do
    table.remove(w, 1)
  end

  local lo, hi = math.huge, -math.huge
  for i = 1, #w do
    lo = math.min(lo, w[i].m)
    hi = math.max(hi, w[i].m)
  end
  local window_full = now - w[1].t >= Pose.WINDOW_MS * 0.9
  local at_rest = window_full and (hi - lo) < Pose.REST_SPREAD and math.abs(mag - 1.0) < Pose.MOVE_DEV
  local moving_now = math.abs(mag - 1.0) >= Pose.MOVE_DEV or (hi - lo) >= Pose.REST_SPREAD * 2

  local changed = false
  if self.resting and moving_now then
    self.resting = false
    changed = self:_set("lifted", now)
  elseif not self.resting and at_rest then
    self.resting = true
    self.flat = math.abs(az) / mag >= Pose.FLAT_Z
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
