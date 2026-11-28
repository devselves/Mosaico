// Push-to-talk on the device (docs/contracts.md section 4): the device adds a
// `voice` event with the clip's path; the web app plays the clip into the
// Agora call and sends the agent's reply back. Pure helpers, so they can be
// checked without a device or a call.

export type VoiceCursor = { seq: number; uptime: number | null };

const CLIP_PATH = /^\/voice\/clip-\d{1,9}\.wav$/;

export type DeviceEvent = { seq: number; type?: unknown; path?: unknown };

/**
 * The device events after `cursor` from one `state` answer, oldest first, and
 * the cursor for the next poll. The first poll (no cursor) only records where
 * the device is, so events from before the page was watching are skipped. A
 * lower `uptime` means the device restarted and its `seq` began again, so the
 * cursor resets.
 */
export function readEvents(state: unknown, cursor: VoiceCursor | null): { events: DeviceEvent[]; cursor: VoiceCursor } {
  const s = (state ?? {}) as { events?: unknown; uptime?: unknown };
  const uptime = typeof s.uptime === 'number' && Number.isFinite(s.uptime) ? s.uptime : null;
  const all = (Array.isArray(s.events) ? s.events : []).filter(
    (e): e is DeviceEvent => typeof e === 'object' && e !== null && Number.isInteger((e as { seq?: unknown }).seq),
  );
  const maxSeq = all.reduce((m, e) => Math.max(m, e.seq), 0);
  if (!cursor) return { events: [], cursor: { seq: maxSeq, uptime } };
  const restarted = uptime !== null && cursor.uptime !== null && uptime < cursor.uptime;
  const after = restarted ? 0 : cursor.seq;
  const events = all.filter((e) => e.seq > after).sort((a, b) => a.seq - b.seq);
  return { events, cursor: { seq: Math.max(after, maxSeq), uptime } };
}

/** The voice clips to play from one `state` answer (see readEvents), and the next cursor. */
export function newVoiceEvents(state: unknown, cursor: VoiceCursor | null): { clips: string[]; cursor: VoiceCursor } {
  const { events, cursor: next } = readEvents(state, cursor);
  const clips = events
    .filter((e) => e.type === 'voice' && typeof e.path === 'string' && CLIP_PATH.test(e.path))
    .map((e) => e.path as string);
  return { clips, cursor: next };
}

/** Mono 16-bit PCM WAV, downsampled from `fromRate` to `toRate` by averaging. */
export function encodeWav(chunks: Float32Array[], fromRate: number, toRate = 16000): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const input = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    input.set(c, offset);
    offset += c.length;
  }

  const ratio = Math.max(1, fromRate / toRate);
  const outLength = Math.floor(total / ratio);
  const rate = ratio === 1 ? fromRate : toRate;
  const buffer = new ArrayBuffer(44 + outLength * 2);
  const view = new DataView(buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };

  text(0, 'RIFF');
  view.setUint32(4, 36 + outLength * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  text(36, 'data');
  view.setUint32(40, outLength * 2, true);

  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(total, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const v = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}
