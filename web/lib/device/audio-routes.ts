import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { deviceBase } from './client';
import { AUDIO_ID, getAudio, putAudio } from './audio-store';

const MAX_BYTES = 3 * 1024 * 1024;
const WAV_TYPES = ['audio/wav', 'audio/x-wav', 'audio/wave'];
const SAY_TIMEOUT_MS = 2000;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** The Mac's address on the shared network, which the device can reach. */
const lanUrl = () => process.env.MOSAICO_LAN_URL?.trim().replace(/\/+$/, '') || null;

export function createAudioHandlers(fetchImpl: typeof fetch = fetch) {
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

    const id = putAudio(bytes);
    const lan = lanUrl();
    const url = lan ? `${lan}/api/device/audio/${id}.wav` : null;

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
   * GET /api/device/audio/<id>.wav: readable without a session, because the
   * device fetches it and can't sign in. The 128-bit id and the 5-minute
   * expiry are what protect it.
   */
  async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
    const { file } = await params;
    const id = file.endsWith('.wav') ? file.slice(0, -4) : '';
    const bytes = AUDIO_ID.test(id) ? getAudio(id) : null;
    if (!bytes) return json({ error: 'Not found.' }, 404);
    return new NextResponse(bytes as BodyInit, {
      headers: {
        'content-type': 'audio/wav',
        'content-length': String(bytes.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  }

  return { POST, GET };
}
