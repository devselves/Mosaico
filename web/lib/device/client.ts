import { NextRequest, NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { normalizeActivity } from '@/lib/device/activity';
import { readSharedState } from '@/lib/device/poller';
import { resolveMood } from '@/lib/twin/face';
import { mockTwinState } from '@/lib/twin/mock';
import { readRadarFeed } from '@/lib/twin/radar-feed';
import {
  TWIN_VERSION,
  type EnvironmentState,
  type Pose,
  type ScreenState,
  type TwinState,
} from '@/lib/twin/types';

// The ESP-Mosaico's Lua app (docs/contracts.md section 4). Only this server
// talks to it: the device's own web UI has no login, so nothing but the JSON
// body is ever forwarded (no cookies, headers or credentials).

const TIMEOUT_MS = 2000;
const CAPTURE_TIMEOUT_MS = 10_000;
const MAX_BODY = 16 * 1024; // bytes
// Only what the contract's routes return. Anything else (say text/html from a
// spoofed device on the shared network) is served as an opaque download, never
// rendered from this app's origin.
const PASS_TYPES = ['application/json', 'image/jpeg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg'];

type Route = { method: 'GET' | 'POST'; path: string; timeout?: number };
const ROUTES: Record<string, Route> = {
  ping: { method: 'GET', path: '/api/lua/twin/ping' },
  state: { method: 'GET', path: '/api/lua/twin/state' },
  face: { method: 'POST', path: '/api/lua/twin/face' },
  view: { method: 'POST', path: '/api/lua/twin/view' },
  radar: { method: 'POST', path: '/api/lua/twin/radar' },
  verdict: { method: 'POST', path: '/api/lua/twin/verdict' },
  clear: { method: 'POST', path: '/api/lua/twin/clear' },
  calibrate: { method: 'POST', path: '/api/lua/twin/calibrate' },
  capture: { method: 'POST', path: '/api/lua/twin/capture', timeout: CAPTURE_TIMEOUT_MS },
  say: { method: 'POST', path: '/api/lua/twin/say' },
  // The Lua HTTP server cuts binary bodies, so the JPEG comes from the file API.
  'capture/latest': { method: 'GET', path: '/files/captures/latest.jpg', timeout: CAPTURE_TIMEOUT_MS },
};

/** The device's base URL, or null in mock mode or when none is set. */
export function deviceBase(): string | null {
  if (process.env.MOSAICO_MOCK === '1') return null;
  const base = process.env.DEVICE_BASE_URL?.trim().replace(/\/+$/, '');
  return base || null;
}

const POSES: readonly Pose[] = ['lifted', 'aimed', 'placed', 'moving', 'still', 'dropped'];
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The device's `state` as twin parts. The device omits what it can't read
 * (contract section 1): a missing sensor field stays missing, a missing
 * battery or operator is unknown (null), a missing or unknown mood is calm,
 * and a value of the wrong type is dropped rather than passed to the UI.
 * `online` is true unless the device says otherwise, since it just answered.
 */
export function normalizeDeviceState(
  raw: unknown,
): Pick<TwinState, 'device' | 'face' | 'environment' | 'screen'> | null {
  if (!isObj(raw)) return null;
  const d = isObj(raw.device) ? raw.device : {};
  const e = isObj(raw.environment) ? raw.environment : {};
  const face = isObj(raw.face) ? raw.face : {};

  const environment: EnvironmentState = {};
  if (isObj(e.motion) && typeof e.motion.detected === 'boolean') environment.motion = { detected: e.motion.detected };
  if (isObj(e.light) && isNum(e.light.percent)) environment.light = { percent: e.light.percent };
  if (typeof e.pose === 'string' && (POSES as readonly string[]).includes(e.pose)) environment.pose = e.pose as Pose;
  if (isObj(e.accel) && isNum(e.accel.x) && isNum(e.accel.y) && isNum(e.accel.z)) {
    environment.accel = { x: e.accel.x, y: e.accel.y, z: e.accel.z };
  }
  if (isNum(e.heading)) environment.heading = e.heading;
  if (typeof e.surface === 'string' && e.surface) environment.surface = e.surface;

  // What its own screen shows: the 3D twin mirrors it (contract section 1, `screen`).
  const view: ScreenState['view'] | undefined = raw.view === 'face' || raw.view === 'radar' ? raw.view : undefined;
  const showing = typeof raw.showing_result === 'boolean' ? raw.showing_result : undefined;
  const screen: ScreenState | undefined =
    view || showing !== undefined ? { view: view ?? 'face', showingResult: showing ?? false } : undefined;

  return {
    ...(screen ? { screen } : {}),
    device: {
      online: typeof d.online === 'boolean' ? d.online : true,
      operator: typeof d.operator === 'string' && d.operator ? d.operator : null,
      battery: isNum(d.battery) ? d.battery : null,
    },
    face: { mood: resolveMood(typeof face.mood === 'string' ? face.mood : undefined) },
    environment,
  };
}

/**
 * The device's raw state. The app's own reads share one copy (lib/device/poller.ts) so the board is read
 * once a second however many tabs are open; a caller that brings its own fetch (the checks) reads directly.
 */
async function readState(base: string, fetchImpl: typeof fetch, since = 0): Promise<unknown> {
  if (fetchImpl === fetch) return readSharedState(base, since);
  const res = await fetchImpl(`${base}${ROUTES.state.path}${since ? `?since=${since}` : ''}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  });
  return res.ok ? res.json() : null;
}

/** The device's state with the events after `since`, for local tools; null when it is not answering. */
export async function readDeviceState(since = 0): Promise<unknown> {
  const base = deviceBase();
  return base ? readSharedState(base, since) : null;
}

/**
 * The twin from the device, or null when it isn't configured or doesn't answer in time. The radar comes from
 * the Mac's feed (lib/twin/radar-feed.ts), not from the device, and is empty while that feed is off.
 */
export async function readDeviceTwin(
  fetchImpl: typeof fetch = fetch,
  now = () => new Date(),
  radar = (at: Date) => readRadarFeed(at.getTime()),
): Promise<TwinState | null> {
  const base = deviceBase();
  if (!base) return null;
  try {
    const raw = (await readState(base, fetchImpl)) as { activity?: unknown } | null;
    const parts = normalizeDeviceState(raw);
    if (!parts) return null;
    const activity = normalizeActivity(raw?.activity);
    const at = now();
    return {
      version: TWIN_VERSION,
      source: 'device',
      updatedAt: at.toISOString(),
      ...parts,
      // The scan result (#32) doesn't come from the device, and neither do mock values.
      radar: radar(at),
      verdict: null,
      ...(activity ? { activity } : {}),
    };
  } catch {
    return null;
  }
}

type Ctx = { params: Promise<{ path?: string[] }> };

export function createDeviceHandlers(fetchImpl: typeof fetch = fetch) {
  async function handle(request: NextRequest, { params }: Ctx, method: 'GET' | 'POST') {
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;

    const name = ((await params).path ?? []).join('/');
    const route = Object.hasOwn(ROUTES, name)
      ? ROUTES[name]
      : // A push-to-talk clip (contract section 4): exactly voice/clip-<n>.wav, nothing else from /files.
        /^voice\/clip-\d{1,9}\.wav$/.test(name)
        ? { method: 'GET' as const, path: `/files/${name}`, timeout: CAPTURE_TIMEOUT_MS }
        : undefined;
    if (!route) return NextResponse.json({ error: 'Unknown device route.' }, { status: 404 });
    if (route.method !== method) {
      return NextResponse.json({ error: `Use ${route.method}.` }, { status: 405, headers: { Allow: route.method } });
    }

    let body: string | undefined;
    if (method === 'POST') {
      const tooLarge = () => NextResponse.json({ error: 'Body too large.' }, { status: 413 });
      if (Number(request.headers.get('content-length')) > MAX_BODY) return tooLarge();
      const text = await request.text();
      if (Buffer.byteLength(text) > MAX_BODY) return tooLarge();
      try {
        body = JSON.stringify(text.trim() ? JSON.parse(text) : {});
      } catch {
        return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
      }
    }

    const base = deviceBase();
    if (!base) return mockAnswer(name);

    try {
      // Only a numeric ?since= goes on to the device.
      const since = name === 'state' ? new URL(request.url).searchParams.get('since') : null;
      const query = since && /^\d{1,12}$/.test(since) ? `?since=${since}` : '';
      if (name === 'state' && fetchImpl === fetch) {
        // From the shared copy, not a read of the board per tab.
        const state = await readSharedState(base, query ? Number(since) : 0);
        if (!state) return NextResponse.json({ error: "The device didn't answer." }, { status: 502 });
        return NextResponse.json(state, { headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
      }
      const res = await fetchImpl(`${base}${route.path}${query}`, {
        method,
        body,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        signal: AbortSignal.timeout(route.timeout ?? TIMEOUT_MS),
        cache: 'no-store',
      });
      if (res.status === 204) return new NextResponse(null, { status: 204 });
      const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      return new NextResponse(await res.arrayBuffer(), {
        status: res.status,
        headers: {
          'content-type': PASS_TYPES.includes(type) ? type : 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return NextResponse.json({ error: "The device didn't answer." }, { status: 502 });
    }
  }

  return {
    GET: (request: NextRequest, ctx: Ctx) => handle(request, ctx, 'GET'),
    POST: (request: NextRequest, ctx: Ctx) => handle(request, ctx, 'POST'),
  };
}

function mockAnswer(name: string) {
  const headers = { 'Cache-Control': 'no-store' };
  if (name === 'ping') return NextResponse.json({ ok: true, mock: true }, { headers });
  if (name === 'state') {
    const { device, face, environment } = mockTwinState();
    return NextResponse.json({ device, face, environment }, { headers });
  }
  if (name === 'capture' || name === 'capture/latest' || name.startsWith('voice/')) {
    return NextResponse.json({ ok: false, error: 'No device in mock mode.' }, { status: 503, headers });
  }
  return new NextResponse(null, { status: 204 });
}
