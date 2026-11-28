-- Mosaico twin, voice job (#42, #43): owns the microphone and the speaker.
-- Push to talk: a tap on the screen (from the UI job) or the left key pad records a clip;
-- POST /api/lua/twin/say plays a URL.
-- Started by twin.lua. Commands arrive on "twin_voice"; status goes to the UI job on "twin_cmd".

local audio = require("audio")
local button = require("button")
local json = require("json")
local storage = require("storage")
local system = require("system")
local thread = require("thread")
local delay = require("delay")

local VOICE_Q, CMD_Q = "twin_voice", "twin_cmd"
local KEY_GPIO = 11              -- KEY_L on the Module-Interaction board, pressed reads 0
local CLIP_MS = 5000
local CLIP_DIR = "/nand/voice"
local KEEP = 5

local function tell_ui(cmd)
  thread.sync.queue_send(CMD_Q, json.encode(cmd), 100)
end

pcall(storage.mkdir, CLIP_DIR)

-- Push to talk -------------------------------------------------------------------
local key, key_err = button.new(KEY_GPIO, 0)
if not key then print("[twin-voice] no key: " .. tostring(key_err)) end
local want_record = false
if key then
  button.on(key, "press_down", function(_evt) want_record = true end)
end

local clip_n = 0
-- Diagnostics: /nand/mosaico/voice.json can set {"channels": 2} to record both codec channels.
local function voice_channels()
  local ok, txt = pcall(storage.read_file, "/nand/mosaico/voice.json")
  if not ok or type(txt) ~= "string" then return 1 end
  local okj, cfg = pcall(json.decode, txt)
  return (okj and type(cfg) == "table" and cfg.channels == 2) and 2 or 1
end

local function record_clip()
  local channels = voice_channels()
  local input, err = audio.open_input({ sample_rate = 16000, channels = channels, bits = 16 })
  if not input then
    tell_ui({ cmd = "voice_error", error = tostring(err) })
    return
  end
  local rec = audio.recorder({ input = input })
  clip_n = clip_n + 1
  local path = string.format("%s/clip-%d.wav", CLIP_DIR, clip_n)
  tell_ui({ cmd = "listening", on = true })
  local meta, rec_err = rec:record(path, { duration_ms = CLIP_MS, channels = channels })
  rec:close()
  input:close()
  tell_ui({ cmd = "listening", on = false })
  if not meta then
    tell_ui({ cmd = "voice_error", error = tostring(rec_err) })
    return
  end
  -- The file API serves /nand/... as /...
  tell_ui({ cmd = "voice", path = path:gsub("^/nand", ""), duration_ms = meta.duration_ms, bytes = meta.bytes })
  local old = string.format("%s/clip-%d.wav", CLIP_DIR, clip_n - KEEP)
  if clip_n > KEEP then pcall(storage.remove, old) end
end

-- Playback -----------------------------------------------------------------------
local output, player = nil, nil
local function stop_playback()
  if player then pcall(player.close, player) end
  if output then pcall(output.close, output) end
  player, output = nil, nil
  tell_ui({ cmd = "speaking", on = false })
end

local function play(url, volume)
  stop_playback()
  local err
  output, err = audio.open_output()
  if not output then
    tell_ui({ cmd = "voice_error", error = tostring(err) })
    return
  end
  output:set_volume(math.max(0, math.min(100, math.floor(tonumber(volume) or 70))))
  player, err = audio.player({ output = output })
  if not player then
    tell_ui({ cmd = "voice_error", error = tostring(err) })
    stop_playback()
    return
  end
  local ok, play_err = player:play(url)
  if not ok then
    tell_ui({ cmd = "voice_error", error = tostring(play_err) })
    stop_playback()
    return
  end
  tell_ui({ cmd = "speaking", on = true })
end

-- Loop ---------------------------------------------------------------------------
local period = delay.periodic(50)
local ok, err = xpcall(function()
  while true do
    if key then button.dispatch() end
    if want_record and not player then
      want_record = false
      record_clip()
    end
    local msg = thread.sync.queue_recv(VOICE_Q, 0)
    if msg then
      local decoded, cmd = pcall(json.decode, msg)
      if decoded and type(cmd) == "table" and cmd.cmd == "say" and type(cmd.url) == "string" then
        play(cmd.url, cmd.volume)
      elseif decoded and type(cmd) == "table" and cmd.cmd == "record" then
        want_record = true
      elseif decoded and type(cmd) == "table" and cmd.cmd == "stop" then
        stop_playback()
      end
    end
    if player then
      local st = player:poll()
      if st and (st.state == "finished" or st.state == "error" or st.state == "stopped") then
        if st.state == "error" then tell_ui({ cmd = "voice_error", error = "playback failed" }) end
        stop_playback()
      end
    end
    period:wait()
  end
end, debug.traceback)

stop_playback()
if key then pcall(button.close, key) end
if not ok then
  print("[twin-voice] " .. tostring(err))
  error(err)
end
