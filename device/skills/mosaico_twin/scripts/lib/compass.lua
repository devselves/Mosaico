-- Compass heading from the BMM150 (µT) with tilt compensation from the BMI270 (g) (#15).
-- Pure logic. Assumes both sensors share axes; if the board mounts them differently, the heading will be
-- off by a fixed rotation or mirrored, which the test against a phone compass (#15) shows.
--
--   Compass.heading(mx, my, mz, ax, ay, az) -> degrees 0..359, or nil when the field reading is unusable

local Compass = {}

function Compass.heading(mx, my, mz, ax, ay, az)
  if not (mx and my and mz) then return nil end
  if (mx * mx + my * my + mz * mz) < 1e-6 then return nil end
  local roll, pitch = 0, 0
  if ax and ay and az and (ax * ax + ay * ay + az * az) > 0.25 then
    roll = math.atan(ay, az)
    pitch = math.atan(-ax, math.sqrt(ay * ay + az * az))
  end
  local xh = mx * math.cos(pitch) + mz * math.sin(pitch)
  local yh = mx * math.sin(roll) * math.sin(pitch) + my * math.cos(roll) - mz * math.sin(roll) * math.cos(pitch)
  local deg = math.deg(math.atan(-yh, xh))
  if deg < 0 then deg = deg + 360 end
  return math.floor(deg + 0.5) % 360
end

return Compass
