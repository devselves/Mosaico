-- Probe: play a URL and log the player's state every 100 ms to /nand/mosaico/play_probe.json.
local audio, json, storage, system, delay = require("audio"), require("json"), require("storage"), require("system"), require("delay")
local url = type(args) == "table" and args.url
local log, t0 = {}, system.millis()
local function save() pcall(storage.mkdir, "/nand/mosaico"); storage.write_file("/nand/mosaico/play_probe.json", json.encode(log)) end
local okrun, runerr = pcall(function()
local output = assert(audio.open_output())
output:set_volume(70)
local player = assert(audio.player({ output = output }))
local ok, err = player:play(url)
log[#log + 1] = { t = 0, ev = "play", ok = ok, err = err and tostring(err) }
local last
for _ = 1, 150 do
  local st = player:poll()
  local s = st and st.state or "nil"
  if s ~= last then
    log[#log + 1] = { t = system.millis() - t0, state = s, running = st and st.running, info = st and st.music_info }
    last = s
  end
  if s == "finished" or s == "error" or s == "stopped" then break end
  delay.delay_ms(100)
end
player:close(); output:close()
end)
if not okrun then log[#log + 1] = { error = tostring(runerr) } end
save()
