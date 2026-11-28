-- Steps and active kcal from the accelerometer, while the device is carried. Pure logic.
--
--   local steps = Steps.new({ weight_kg = 70, height_cm = 170 })
--   steps:update(accel_magnitude_g, now_ms)
--   steps.count, steps:distance_m(), steps:kcal()
--
-- Walking shows as a rhythm in the acceleration magnitude: one bump per step, 1.4 to 2.5 times a second.
--   1. Remove gravity and drift with a slow average (about 1 s), then smooth lightly.
--   2. A step is an upward crossing of a threshold that adapts to the recent swing (so pocket, hand and bag
--      all work), at least MIN_GAP_MS after the last one.
--   3. Steps count only once a rhythm is established: CONFIRM steps in a row with gaps under MAX_GAP_MS.
--      A single shake, a tap, or putting the device down is not walking.
-- Energy: distance = steps x stride, stride = 0.415 x height (a common estimate); walking costs about
-- 0.53 kcal per kg per km above resting (net). So this is an ESTIMATE, good to perhaps +-20-30%, and it
-- only sees movement while the device is on the person. It does not know heart rate, slope or load.

local Steps = {}
Steps.__index = Steps

Steps.MIN_GAP_MS = 280     -- no more than about 3.5 steps a second
Steps.MAX_GAP_MS = 1500    -- a longer pause ends the walk
Steps.CONFIRM = 6          -- steps in rhythm before any are counted
Steps.MIN_SWING = 0.04     -- g: swings smaller than this are not steps
Steps.STRIDE_PER_HEIGHT = 0.415
Steps.KCAL_PER_KG_KM = 0.53

function Steps.new(profile)
  profile = profile or {}
  return setmetatable({
    weight_kg = tonumber(profile.weight_kg) or 70,
    height_cm = tonumber(profile.height_cm) or 170,
    count = 0,
    mean = 1.0, smooth = 0, swing = 0.1,
    above = false, last_step = nil, run = 0, t = nil,
    walking = false,
  }, Steps)
end

function Steps:update(mag, now)
  local dt = self.t and math.max(0.001, math.min(0.2, (now - self.t) / 1000)) or 0.05
  self.t = now
  self.mean = self.mean + (mag - self.mean) * math.min(1, dt / 1.0)
  local x = mag - self.mean
  self.smooth = self.smooth + (x - self.smooth) * math.min(1, dt / 0.08)
  -- The recent swing: rises at once, decays over about 2 s.
  local a = math.abs(self.smooth)
  self.swing = a > self.swing and a or self.swing + (a - self.swing) * math.min(1, dt / 2.0)
  local threshold = math.max(Steps.MIN_SWING, self.swing * 0.45)

  if self.last_step and now - self.last_step > Steps.MAX_GAP_MS then
    self.run, self.walking = 0, false
  end
  local stepped = false
  if not self.above and self.smooth > threshold then
    self.above = true
    if not self.last_step or now - self.last_step >= Steps.MIN_GAP_MS then
      self.run = (self.last_step and now - self.last_step <= Steps.MAX_GAP_MS) and self.run + 1 or 1
      self.last_step = now
      if self.run == Steps.CONFIRM then
        self.count = self.count + Steps.CONFIRM   -- the rhythm is real: count the steps that proved it
        self.walking, stepped = true, true
      elseif self.run > Steps.CONFIRM then
        self.count = self.count + 1
        stepped = true
      end
    end
  elseif self.above and self.smooth < threshold * 0.5 then
    self.above = false
  end
  return stepped
end

function Steps:distance_m()
  return self.count * Steps.STRIDE_PER_HEIGHT * self.height_cm / 100
end

function Steps:kcal()
  return self:distance_m() / 1000 * self.weight_kg * Steps.KCAL_PER_KG_KM
end

return Steps
