-- Mosaico twin, voice job (#42, #43): owns the microphone and the speaker.
-- Push to talk: a tap on the screen (from the UI job) or the left key pad records a clip; a second tap while it
-- listens ends the clip early, and a tap while it speaks stops the reply and listens instead.
-- POST /api/lua/twin/say plays a URL.
-- Started by twin.lua. Commands arrive on "twin_voice"; status goes to the UI job on "twin_cmd".

local audio = require("audio")
local button = require("button")
local json = require("json")
local storage = require("storage")
local system = require("system")
local thread = require("thread")
local delay = require("delay")
local Clip = require("lib.clip")

local VOICE_Q, CMD_Q = "twin_voice", "twin_cmd"
local KEY_GPIO = 11              -- KEY_L on the Module-Interaction board, pressed reads 0
local CLIP_MS = 5000             -- the longest clip; /nand/mosaico/voice.json can set clip_ms (2000 to 15000)
local CLIP_DIR = "/nand/voice"
local KEEP = 5
local CHIRP_VOLUME = 45
local HEARD_TONES = { { 880, 50 }, { 1320, 70 } }   -- rising: "got it"
local LISTEN_TONES = { { 1320, 40 } }               -- one short tick: "your turn", before the mic opens by itself
local FOLLOW_GAP_MS = 250        -- after the reply ends, so the mic does not catch the speaker's tail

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

-- /nand/mosaico/voice.json: {"channels": 2} records both codec channels (diagnostics); {"clip_ms": n} the longest clip.
local function voice_config()
  local cfg = { channels = 1, clip_ms = CLIP_MS }
  local ok, txt = pcall(storage.read_file, "/nand/mosaico/voice.json")
  if not ok or type(txt) ~= "string" then return cfg end
  local okj, data = pcall(json.decode, txt)
  if not okj or type(data) ~= "table" then return cfg end
  if data.channels == 2 then cfg.channels = 2 end
  local ms = tonumber(data.clip_ms)
  if ms then cfg.clip_ms = math.max(2000, math.min(15000, math.floor(ms))) end
  return cfg
end

-- Short tones on the speaker: an acknowledgement that needs no network and no file.
local function chirp(tones)
  local out = audio.open_output()
  if not out then return end
  pcall(out.set_volume, out, CHIRP_VOLUME)
  local total = 0
  for _, t in ipairs(tones) do
    pcall(out.play_tone, out, t[1], t[2])
    total = total + t[2]
  end
  delay.delay_ms(total + 40)      -- let the last tone finish before the output closes
  pcall(out.close, out)
end

-- Commands that arrive while the microphone is open: a tap (or the key) means "I'm done"; anything else waits.
local pending = {}
local function tapped_while_listening()
  local tapped = false
  if key then button.dispatch() end
  if want_record then want_record, tapped = false, true end
  while true do
    local msg = thread.sync.queue_recv(VOICE_Q, 0)
    if not msg then return tapped end
    local ok, cmd = pcall(json.decode, msg)
    if ok and type(cmd) == "table" then
      if cmd.cmd == "done" or cmd.cmd == "record" or cmd.cmd == "stop" then
        tapped = true
      else
        pending[#pending + 1] = cmd
      end
    end
  end
end

local function save_wav(path, header, parts)
  local f, err = io.open(path, "wb")
  if not f then return nil, err end
  local ok, werr = f:write(header)
  for _, p in ipairs(parts) do
    if not ok then break end
    ok, werr = f:write(p)
  end
  f:close()
  if not ok then return nil, werr end
  return true
end

local clip_n = 0
local function next_path()
  clip_n = clip_n + 1
  local old = string.format("%s/clip-%d.wav", CLIP_DIR, clip_n - KEEP)
  if clip_n > KEEP then pcall(storage.remove, old) end
  return string.format("%s/clip-%d.wav", CLIP_DIR, clip_n)
end

-- Older firmware without input:read: the recorder, for the whole clip length.
local function record_fixed(input, cfg)
  local rec = audio.recorder({ input = input })
  local path = next_path()
  local meta, rec_err = rec:record(path, { duration_ms = cfg.clip_ms, channels = cfg.channels })
  rec:close()
  if not meta then return nil, rec_err end
  return { path = path, duration_ms = meta.duration_ms, bytes = meta.bytes, ended = "max" }
end

local function record_chunks(input, cfg)
  local info = input:info()
  local rate, frame = info.sample_rate, info.bytes_per_frame
  local chunk = Clip.bytes_for(100, rate, frame)
  local max_bytes = Clip.bytes_for(cfg.clip_ms, rate, frame)
  local parts, got, ended = {}, 0, nil
  local started = system.millis()
  while not ended do
    local pcm, err = input:read(chunk)
    if not pcm then return nil, err end
    parts[#parts + 1] = pcm
    got = got + #pcm
    ended = Clip.ends(got, max_bytes, tapped_while_listening(), system.millis() - started)
  end
  local path = next_path()
  local ok, err = save_wav(path, Clip.wav_header(got, rate, info.channels, info.bits), parts)
  if not ok then return nil, err end
  return { path = path, duration_ms = math.floor(got / frame * 1000 / rate), bytes = got + 44, ended = ended }
end

-- follow: it is listening by itself for the answer to a question it just asked, not because of a tap.
local function record_clip(follow)
  local cfg = voice_config()
  local input, err = audio.open_input({ sample_rate = 16000, channels = cfg.channels, bits = 16 })
  if not input then
    tell_ui({ cmd = "voice_error", error = tostring(err) })
    return
  end
  tell_ui({ cmd = "listening", on = true })
  local clip, rec_err
  if input.read then
    clip, rec_err = record_chunks(input, cfg)
  else
    clip, rec_err = record_fixed(input, cfg)
  end
  input:close()
  tell_ui({ cmd = "listening", on = false })
  if not clip then
    tell_ui({ cmd = "voice_error", error = tostring(rec_err) })
    return
  end
  tell_ui({ cmd = "heard" })      -- the face nods at once; the Mac is told next, then the chirp plays
  -- The file API serves /nand/... as /...
  tell_ui({ cmd = "voice", path = clip.path:gsub("^/nand", ""), duration_ms = clip.duration_ms, bytes = clip.bytes,
            ended = clip.ended, follow = follow == true or nil })
  chirp(HEARD_TONES)
end

-- Playback -----------------------------------------------------------------------
local output, player = nil, nil
local follow_after = false       -- listen for an answer once the current reply has played to its end
local function stop_playback()
  if player then pcall(player.close, player) end
  if output then pcall(output.close, output) end
  player, output, follow_after = nil, nil, false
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

local function handle(cmd)
  if cmd.cmd == "say" and type(cmd.url) == "string" then
    play(cmd.url, cmd.volume)
    follow_after = player ~= nil and cmd.follow == true
  elseif cmd.cmd == "record" then
    want_record = true
  elseif cmd.cmd == "stop" then
    stop_playback()
  end
end

-- Loop ---------------------------------------------------------------------------
local period = delay.periodic(50)
local ok, err = xpcall(function()
  while true do
    if key then button.dispatch() end
    if want_record then
      want_record = false
      if player then stop_playback() end   -- a tap while it speaks: they want to talk, so it stops and listens
      record_clip()
    end
    while #pending > 0 do handle(table.remove(pending, 1)) end
    local msg = thread.sync.queue_recv(VOICE_Q, 0)
    if msg then
      local decoded, cmd = pcall(json.decode, msg)
      if decoded and type(cmd) == "table" then handle(cmd) end
    end
    if player then
      local st = player:poll()
      if st and (st.state == "finished" or st.state == "error" or st.state == "stopped") then
        if st.state == "error" then tell_ui({ cmd = "voice_error", error = "playback failed" }) end
        local follow = follow_after and st.state == "finished"
        stop_playback()
        if follow and not want_record then
          -- It asked a question: a tick, then it listens for the answer as if tapped (one clip, tap to finish).
          delay.delay_ms(FOLLOW_GAP_MS)
          chirp(LISTEN_TONES)
          record_clip(true)
        end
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
