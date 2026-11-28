import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { deviceBase } from './client';
import { AUDIO_ID, getAudioItem, putAudio } from './audio-store';
import { type Transcode, wavToMp3 } from './transcode';

const MAX_BYTES = 3 * 1024 * 1024;
const WAV_TYPES = ['audio/wav', 'audio/x-wav', 'audio/wave'];
const SAY_TIMEOUT_MS = 2000;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** The Mac's address on the shared network, which the device can reach. */
const lanUrl = () => process.env.MOSAICO_LAN_URL?.trim().replace(/\/+$/, '') || null;

export function createAudioHandlers(fetchImpl: typeof fetch = fetch, transcode: Transcode = wavToMp3) {
  /** POST /api/device/audio: a member uploads the agent's reply; the device is told to play it. */
  async function POST(request: Request) {
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;

    const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!WAV_TYPES.includes(type)) return json({ error: 'Send audio/wav.' }, 415);
    if (Number(request.headers.get('content-length')) > MAX_BYTES) return json({ error: 'Audio too large.' }, 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_BYTES) return json({ error: 'Audio too large.' }, 413);
    const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
    if (bytes.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
      return json({ error: 'Not a WAV file.' }, 415);
    }

    // The device plays MP3 but not WAV; keep the WAV only if conversion fails.
    const mp3 = await transcode(bytes).catch(() => null);
    const ext = mp3 ? 'mp3' : 'wav';
    const id = putAudio(mp3 ?? bytes, Date.now(), ext);
    const lan = lanUrl();
    const url = lan ? `${lan}/api/device/audio/${id}.${ext}` : null;

    let sent = false;
    const base = deviceBase();
    if (url && base) {
      try {
        const res = await fetchImpl(`${base}/api/lua/twin/say`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url }),
          signal: AbortSignal.timeout(SAY_TIMEOUT_MS),
          cache: 'no-store',
        });
        sent = res.ok;
      } catch {
        sent = false;
      }
    }
    return json({ id, url, sent });
  }

  /**
   * GET /api/device/audio/<id>.mp3 (or .wav): readable without a session, because the
   * device fetches it and can't sign in. The 128-bit id and the 5-minute
   * expiry are what protect it.
   */
  async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
    const { file } = await params;
    const dot = file.lastIndexOf('.');
    const id = dot > 0 ? file.slice(0, dot) : '';
    const item = AUDIO_ID.test(id) ? getAudioItem(id) : null;
    // The extension must match the stored format: <id>.wav does not serve an MP3.
    if (!item || file.slice(dot + 1) !== item.ext) return json({ error: 'Not found.' }, 404);
    const bytes = item.bytes;
    return new NextResponse(bytes as BodyInit, {
      headers: {
        'content-type': item.ext === 'mp3' ? 'audio/mpeg' : 'audio/wav',
        'content-length': String(bytes.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  }

  return { POST, GET };
}
