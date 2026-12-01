-- Which module sits in each expansion slot, from scans of the slot I2C bus. Pure logic: the UI job does
-- the I2C and passes in what it found, so this runs on the Mac too (device/tests/test_logic.lua).
--
-- Each module carries an EEPROM descriptor that starts with "ESP" and a board type byte. The left slot's
-- EEPROM answers at 0x50 and the right slot's at 0x51 (esp-mosaico-bsp, mosaico_module_mgr).

local Modules = {}
Modules.__index = Modules

Modules.SLOTS = { { name = "left", addr = 0x50 }, { name = "right", addr = 0x51 } }

Modules.NAMES = {
  [0x02] = "Power", [0x03] = "Dock", [0x04] = "Handle", [0x05] = "Balance car", [0x06] = "Display",
  [0x07] = "Camera", [0x08] = "Sensor", [0x09] = "I/O", [0x10] = "Distance", [0x11] = "LED matrix",
  [0x12] = "Thermal", [0x13] = "Relay", [0x16] = "Interaction",
}

-- A module being pushed in makes and breaks contact, so a change counts only after this many scans agree.
Modules.CONFIRM = 2

--- The type byte from the first bytes of a descriptor, or nil when it is not one.
function Modules.type_of(raw)
  if type(raw) ~= "string" or #raw < 4 or raw:sub(1, 3) ~= "ESP" then return nil end
  return raw:byte(4)
end

function Modules.name_of(board_type)
  return Modules.NAMES[board_type] or "Module"
end

function Modules.new(confirm)
  local self = setmetatable({ confirm = confirm or Modules.CONFIRM, ready = false, slots = {} }, Modules)
  for _, s in ipairs(Modules.SLOTS) do
    self.slots[s.name] = { module = false, seen = nil, count = 0 }   -- module: false (empty) or { type, name }
  end
  return self
end

--- Feed one scan. `present` is a set of the 7-bit addresses that answered, or nil when the scan failed (then
--- nothing changes: a failed scan is never a removal). `read_type(addr)` returns the descriptor's type byte or
--- nil; it is called once per new module. Returns the confirmed changes, each { slot, attached, type, name }.
--- The first scan only records what is there, so a restart does not announce every module.
function Modules:update(present, read_type)
  local changes = {}
  if type(present) ~= "table" then return changes end
  for _, s in ipairs(Modules.SLOTS) do
    local slot = self.slots[s.name]
    local here = present[s.addr] == true
    local had = slot.module ~= false
    if not self.ready then
      slot.seen, slot.count = here, 0
      if here then
        local t = read_type and read_type(s.addr) or nil
        slot.module = { type = t, name = Modules.name_of(t) }
      end
    elseif here == had then
      slot.seen, slot.count = here, 0
    else
      slot.count = (slot.seen == here) and slot.count + 1 or 1
      slot.seen = here
      if slot.count >= self.confirm then
        slot.count = 0
        if here then
          local t = read_type and read_type(s.addr) or nil
          slot.module = { type = t, name = Modules.name_of(t) }
          changes[#changes + 1] = { slot = s.name, attached = true, type = t, name = slot.module.name }
        else
          changes[#changes + 1] = { slot = s.name, attached = false, type = slot.module.type, name = slot.module.name }
          slot.module = false
        end
      end
    end
  end
  self.ready = true
  return changes
end

--- What is in each slot now, small enough for the state JSON: { left = "Camera" | false, right = ... }.
function Modules:summary()
  local out = {}
  for _, s in ipairs(Modules.SLOTS) do
    local m = self.slots[s.name].module
    out[s.name] = m and m.name or false
  end
  return out
end

return Modules
