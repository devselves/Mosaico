-- The PandAI face on the device screen (#16), drawn with the display module's shapes.
-- Mood values follow PandAI's src/blob.rs (docs/contracts.md, section 2). A circle-and-lobes
-- approximation of the ray-marched terminal blob: same colours, proportions and eyes.
--
--   Face.draw(screen, color, mood, t_seconds, cx, cy, radius)
--
-- `screen` is a display screen inside begin()/present(); `color(r, g, b)` packs a colour.

local Face = {}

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

function Face.get(name)
  return Face.MOODS[name] or Face.MOODS.calm
end

local function shade(rgb, k)
  return math.floor(rgb[1] * k), math.floor(rgb[2] * k), math.floor(rgb[3] * k)
end

local function tint(rgb, k)
  return math.floor(rgb[1] + (255 - rgb[1]) * k), math.floor(rgb[2] + (255 - rgb[2]) * k),
    math.floor(rgb[3] + (255 - rgb[3]) * k)
end

-- Draws the face centred on (cx, cy) with an overall radius `radius` (pixels).
function Face.draw(screen, color, name, t, cx, cy, radius)
  local m = Face.get(name)
  local wobble = m.still and 0 or t
  local breathe = m.still and 1 or (1 + 0.02 * math.sin(wobble * 2.0))
  local r = math.floor(radius * m.girth * breathe)

  -- Body: a darker rim, the body, and lobes around the edge that turn slowly.
  local lobe_r = math.floor(r * (0.45 + m.lobe_depth))
  local lobe_d = r - lobe_r + math.floor(r * m.lobe_depth * 0.8)
  local turn = wobble * 0.35
  screen:fill_circle(cx, cy, r + 3, color(shade(m.rgb, 0.55)))
  screen:fill_circle(cx, cy, r, color(m.rgb[1], m.rgb[2], m.rgb[3]))
  if m.lobe_depth > 0 then
    for k = 0, m.lobes - 1 do
      local a = turn + k * 2 * math.pi / m.lobes
      screen:fill_circle(cx + math.floor(lobe_d * math.cos(a)), cy + math.floor(lobe_d * math.sin(a)), lobe_r,
        color(m.rgb[1], m.rgb[2], m.rgb[3]))
    end
  end
  -- A soft highlight, upper left.
  screen:fill_circle(cx - math.floor(r * 0.35), cy - math.floor(r * 0.4), math.floor(r * 0.28),
    color(tint(m.rgb, 0.18)))

  -- Eyes: white, squashed by eye_squash; a blink every few seconds unless still.
  local blink = 1.0
  if not m.still then
    local phase = wobble % 4.0
    if phase < 0.12 then blink = 0.15 end
  end
  local er = math.floor(r * m.eye_r)
  local eh = math.max(2, math.floor(er * m.eye_squash * blink))
  local sep = math.floor(r * m.eye_sep)
  local ey = cy - math.floor(r * m.eye_y)
  local white = color(238, 242, 246)
  local pupil = color(16, 16, 22)
  for _, side in ipairs({ -1, 1 }) do
    local ex = cx + side * sep
    screen:fill_round_rect(ex - er, ey - eh, er * 2, eh * 2, math.min(er, eh), white)
    local pr = math.max(1, math.floor(math.min(er, eh) * 0.5))
    screen:fill_circle(ex, ey, pr, pupil)
  end
  return m
end

return Face
