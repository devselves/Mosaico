-- Read-only: what the running firmware reports about this board. Writes /nand/mosaico/board_probe.json.
local json = require("json")
local storage = require("storage")
local system = require("system")
local out = { info = system.info() }
local ok_bm, bm = pcall(require, "board_manager")
if ok_bm then
  local names = {}
  for k, v in pairs(bm) do names[#names + 1] = k .. ":" .. type(v) end
  out.board_manager_api = names
  for _, fn in ipairs({ "info", "get_info", "board_info", "get_board_info", "list_devices", "devices" }) do
    if type(bm[fn]) == "function" then
      local ok, r = pcall(bm[fn])
      if ok then out["bm_" .. fn] = r end
    end
  end
end
pcall(storage.mkdir, "/nand/mosaico")
storage.write_file("/nand/mosaico/board_probe.json", json.encode(out))
