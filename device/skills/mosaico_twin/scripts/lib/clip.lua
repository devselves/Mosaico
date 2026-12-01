-- Pure helpers for the voice job's recording, tested on the Mac (device/tests/test_logic.lua):
-- the WAV header for raw PCM read from the microphone, and when a recording stops.
--
-- There is no end-of-speech detection. Measured on our board (2026-12-01), the microphone stream alternates
-- between 100 ms windows of digital silence and a level near -24 dBFS whether or not anyone speaks (the same
-- with the recorder and with input:read, so it happens before Lua), and speech from about half a metre was only
-- 2 to 5 dB above the rest, so a loudness threshold would either cut people off or never fire.
-- A recording ends at its length limit, or earlier when they tap again to say they are done.

local Clip = {}

Clip.TAP_GUARD_MS = 600   -- a tap this soon after listening starts is the first touch bouncing, not "I'm done"

-- A 44-byte header for data_bytes of little-endian PCM.
function Clip.wav_header(data_bytes, rate, channels, bits)
  local block = channels * bits // 8
  return string.pack("<c4I4c4c4I4I2I2I4I4I2I2c4I4", "RIFF", 36 + data_bytes, "WAVE", "fmt ", 16, 1, channels,
    rate, rate * block, block, bits, "data", data_bytes)
end

-- Bytes of PCM in ms milliseconds, a whole number of frames.
function Clip.bytes_for(ms, rate, frame_bytes)
  return math.floor(rate * ms / 1000) * frame_bytes
end

-- Why a recording stops after the chunk just read, or nil to keep listening: "tap" when they tapped to say they
-- are done (not in the first TAP_GUARD_MS), "max" at the length limit.
function Clip.ends(got_bytes, max_bytes, tapped, elapsed_ms)
  if tapped and elapsed_ms >= Clip.TAP_GUARD_MS then return "tap" end
  if got_bytes >= max_bytes then return "max" end
  return nil
end

return Clip
