-- Probe (#voice): can Lua record the microphone and play audio from a URL while the twin runs?
-- Started by twin.lua's POST /api/lua/twin/dev {"name": "voice_probe", "args": {"url": "..."}}.
-- Writes its findings to /nand/mosaico/voice_probe.json.
local audio = require("audio")
local json = require("json")
local storage = require("storage")

local result = {}
local function note(k, v) result[k] = v end
pcall(storage.mkdir, "/nand/mosaico")

local input, in_err = audio.open_input({ sample_rate = 16000, channels = 1, bits = 16 })
note("input", input and input:info() or tostring(in_err))
if input then
  local rec, rec_err = audio.recorder({ input = input })
  if rec then
    local meta, err = rec:record("/nand/mosaico/probe.wav", { duration_ms = 3000 })
    note("record", meta or tostring(err))
    rec:close()
  else
    note("record", tostring(rec_err))
  end
  input:close()
end

local url = type(args) == "table" and args.url or nil
local output, out_err = audio.open_output()
note("output", output and output:info() or tostring(out_err))
if output then
  output:set_volume(60)
  output:play_tone(880, 200)
  if url then
    local player, p_err = audio.player({ output = output })
    if player then
      local t0 = os.clock()
      local ok, err = player:play(url, { wait = true })
      note("play_url", { ok = ok, err = err and tostring(err), state = player:poll() })
      player:close()
    else
      note("play_url", tostring(p_err))
    end
  end
  output:close()
end
storage.write_file("/nand/mosaico/voice_probe.json", json.encode(result))
print("[voice_probe] " .. json.encode(result))
