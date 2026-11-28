-- The twin radar on the device screen (#17): rings at -50/-70/-90 dBm and one dot per node.
-- Same radius rule as reapan (RSSI_NEAR -30, RSSI_FAR -100); the angle is arbitrary, BLE has no bearing.
--
--   Radar.draw(screen, color, radar_state, cx, cy, radius)

local Radar = {}

Radar.RSSI_NEAR, Radar.RSSI_FAR = -30, -100

function Radar.radius_frac(rssi)
  local f = (Radar.RSSI_NEAR - rssi) / (Radar.RSSI_NEAR - Radar.RSSI_FAR)
  return math.max(0.06, math.min(1.0, f))
end

-- 0 degrees at the top, clockwise (docs/contracts.md, section 1), as in the web radar.
function Radar.position(node, cx, cy, radius)
  local a = math.rad(tonumber(node.angle) or 0)
  local d = radius * Radar.radius_frac(tonumber(node.rssi) or Radar.RSSI_FAR)
  return cx + math.floor(d * math.sin(a) + 0.5), cy - math.floor(d * math.cos(a) + 0.5)
end

function Radar.draw(screen, color, state, cx, cy, radius)
  local ring = color(45, 60, 55)
  local rings = (state and state.rings) or { -50, -70, -90 }
  for _, dbm in ipairs(rings) do
    screen:stroke_circle(cx, cy, math.floor(radius * Radar.radius_frac(dbm)), ring)
  end
  screen:fill_circle(cx, cy, 4, color(90, 210, 255))

  local count = 0
  for _, node in ipairs((state and state.nodes) or {}) do
    local x, y = Radar.position(node, cx, cy, radius)
    local c
    if node.owned then
      c = color(80, 230, 120)
    elseif node.isNew then
      c = color(255, 170, 60)
    else
      c = color(150, 155, 165)
    end
    screen:fill_circle(x, y, node.isNew and 7 or 5, c)
    count = count + 1
  end
  return count
end

return Radar
