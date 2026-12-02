import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { codeFor, isLoopback } from '@/lib/auth/session';
import { saveDeviceActivity } from '@/lib/device/activity';
import { readDeviceState, readDeviceTwin } from '@/lib/device/client';
import { linkedMember } from '@/lib/device/link';
import { sharedPollerStats } from '@/lib/device/poller';
import { buildProgress } from '@/lib/diet/progress';
import { lastScan } from '@/lib/scan/pipeline';
import { teamConfigured } from '@/lib/team/devself';
import { mockTwinState } from '@/lib/twin/mock';
import { radarConfigured } from '@/lib/twin/radar-feed';
import { RADAR_RINGS, type TwinState } from '@/lib/twin/types';

// GET /api/local/summary: the twin and the linked member's day as one small
// JSON, for tools on this Mac that have no browser session (the panvim panel).
// It answers only to this machine's loopback address and only with
// MOSAICO_LOCAL_TOKEN, so it is not reachable through the tunnel. It shows the
// data of the member the device is linked to, and no member data when unlinked.

const TWIN_TTL_MS = 3000; // a panel on a timer must not add another steady poller to the device

/** The check every local route makes: this machine only, with MOSAICO_LOCAL_TOKEN. A response when refused. */
export function refuseLocal(request: Request): NextResponse | null {
  const json = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
  const token = process.env.MOSAICO_LOCAL_TOKEN?.trim();
  if (!token) return json('MOSAICO_LOCAL_TOKEN is not set.', 503);
  if (!isLoopback(request)) return json('Local only.', 403);
  const given = Buffer.from((request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(token);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return json('Wrong token.', 401);
  return null;
}

/** GET /api/local/poller: how the reads of the board have gone lately (times only), for the model panel. */
export function pollerGET(request: Request) {
  const refused = refuseLocal(request);
  if (refused) return refused;
  return NextResponse.json(sharedPollerStats() ?? { pollMs: null, polls: [] }, { headers: { 'Cache-Control': 'no-store' } });
}

/** GET /api/local/device-state?since=N: the shared copy of the device's state, for direct talk on this Mac. */
export async function deviceStateGET(request: Request) {
  const refused = refuseLocal(request);
  if (refused) return refused;
  const since = new URL(request.url).searchParams.get('since') ?? '';
  const state = await readDeviceState(/^\d{1,12}$/.test(since) ? Number(since) : 0);
  if (!state) return NextResponse.json({ error: "The device didn't answer." }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  return NextResponse.json(state, { headers: { 'Cache-Control': 'no-store' } });
}

export function createLocalSummaryHandler(fetchImpl: typeof fetch = fetch, now: () => Date = () => new Date()) {
  let cached: { at: number; twin: TwinState } | null = null;
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  return async function GET(request: Request) {
    const refused = refuseLocal(request);
    if (refused) return refused;

    const t = now();
    if (!cached || t.getTime() - cached.at > TWIN_TTL_MS) {
      // No radar here: this summary feeds voice answers, and a tap could read out nearby devices' names.
      const noRadar = () => ({ rings: RADAR_RINGS, nodes: [], scannedAt: null });
      cached = { at: t.getTime(), twin: (await readDeviceTwin(fetchImpl, now, noRadar)) ?? { ...mockTwinState(t), device: { online: false, operator: null, battery: null } } };
    }
    const twin = cached.twin;
    const real = twin.source === 'device';
    const member = linkedMember();
    if (member && real && twin.activity) saveDeviceActivity(member, twin.activity);
    const progress = member ? buildProgress(member, 7, t, { kind: 'unlinked' }) : null;
    const scan = member ? lastScan(member) : null;
    return json({
      at: t.toISOString(),
      device: { online: real, linkedTo: member },
      face: real ? twin.face : null,
      environment: real ? twin.environment : null,
      activity: real ? (twin.activity ?? null) : null,
      diet: progress && {
        budget: progress.budget,
        eaten: progress.today.eaten,
        burned: progress.today.burned,
        remaining: progress.today.remaining,
        steps: progress.today.device?.steps ?? null,
        items: progress.today.items.map((e) => ({ name: e.food.name, kcal: Math.round(e.kcal), estimate: e.food.estimate === true })),
        days: progress.days,
      },
      lastScan: scan && { summary: scan.summary, level: scan.level, capturedAt: scan.capturedAt },
      // What this build can do, for the model panel; and whether team by voice can work right now.
      features: { team: teamConfigured(), radar: radarConfigured() },
      team: { signedIn: member ? codeFor(member, t.getTime()) !== null : null },
    });
  };
}
