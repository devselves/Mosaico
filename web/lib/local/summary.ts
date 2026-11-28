import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { isLoopback } from '@/lib/auth/session';
import { saveDeviceActivity } from '@/lib/device/activity';
import { readDeviceTwin } from '@/lib/device/client';
import { linkedMember } from '@/lib/device/link';
import { buildProgress } from '@/lib/diet/progress';
import { lastScan } from '@/lib/scan/pipeline';
import { mockTwinState } from '@/lib/twin/mock';
import type { TwinState } from '@/lib/twin/types';

// GET /api/local/summary: the twin and the linked member's day as one small
// JSON, for tools on this Mac that have no browser session (the panvim panel).
// It answers only to this machine's loopback address and only with
// MOSAICO_LOCAL_TOKEN, so it is not reachable through the tunnel. It shows the
// data of the member the device is linked to, and no member data when unlinked.

const TWIN_TTL_MS = 3000; // a panel on a timer must not add another steady poller to the device

export function createLocalSummaryHandler(fetchImpl: typeof fetch = fetch, now: () => Date = () => new Date()) {
  let cached: { at: number; twin: TwinState } | null = null;
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  return async function GET(request: Request) {
    const token = process.env.MOSAICO_LOCAL_TOKEN?.trim();
    if (!token) return json({ error: 'MOSAICO_LOCAL_TOKEN is not set.' }, 503);
    if (!isLoopback(request)) return json({ error: 'Local only.' }, 403);
    const given = Buffer.from((request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(token);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return json({ error: 'Wrong token.' }, 401);

    const t = now();
    if (!cached || t.getTime() - cached.at > TWIN_TTL_MS) {
      cached = { at: t.getTime(), twin: (await readDeviceTwin(fetchImpl, now)) ?? { ...mockTwinState(t), device: { online: false, operator: null, battery: null } } };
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
    });
  };
}
