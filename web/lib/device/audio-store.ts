import { randomBytes } from 'crypto';

// The agent's spoken replies, kept briefly so the device can fetch one by URL
// (it has no other way in). An id is 128 random bits, and a reply expires
// after 5 minutes.

const TTL_MS = 5 * 60 * 1000;
const MAX_ITEMS = 20;
export const AUDIO_ID = /^[A-Za-z0-9_-]{22}$/;

export type AudioExt = 'wav' | 'mp3';
type Item = { bytes: Uint8Array; ext: AudioExt; expires: number };
const g = globalThis as typeof globalThis & { __mosaicoAudio?: Map<string, Item> };
// Shared by the upload and download routes, which Next may load separately.
// ponytail: one process's memory (20 replies, 3 MB each at most); a second
// instance wouldn't see them. Fine on the Mac; needs shared storage to scale out.
const store = (g.__mosaicoAudio ??= new Map<string, Item>());

function sweep(now: number) {
  for (const [id, item] of store) if (item.expires <= now) store.delete(id);
  while (store.size >= MAX_ITEMS) store.delete(store.keys().next().value as string);
}

export function putAudio(bytes: Uint8Array, now = Date.now(), ext: AudioExt = 'wav'): string {
  sweep(now);
  const id = randomBytes(16).toString('base64url');
  store.set(id, { bytes, ext, expires: now + TTL_MS });
  return id;
}

/** The stored reply and its format, or null when unknown or expired. */
export function getAudioItem(id: string, now = Date.now()): { bytes: Uint8Array; ext: AudioExt } | null {
  const bytes = getAudio(id, now);
  const item = bytes ? store.get(id) : undefined;
  return item ? { bytes: item.bytes, ext: item.ext } : null;
}

export function getAudio(id: string, now = Date.now()): Uint8Array | null {
  if (!AUDIO_ID.test(id)) return null;
  const item = store.get(id);
  if (!item) return null;
  if (item.expires <= now) {
    store.delete(id);
    return null;
  }
  return item.bytes;
}
