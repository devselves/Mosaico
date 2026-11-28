import { NextResponse } from 'next/server';
import { mockTwinState } from '@/lib/twin/mock';
import { requireSession } from '@/lib/auth/session';
import { saveDeviceActivity } from '@/lib/device/activity';
import { readDeviceTwin } from '@/lib/device/client';
import { linkedMember } from '@/lib/device/link';
import { lastScan } from '@/lib/scan/pipeline';

// GET /api/twin: the current twin state (lib/twin/types.ts). From the device
// when DEVICE_BASE_URL is set and it answers within 2 s; otherwise the mock.
export async function GET(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;

  const twin = (await readDeviceTwin()) ?? mockTwinState();
  // Whose device it is comes from the link kept here, never from the device itself.
  const linked = linkedMember();
  twin.device = { ...twin.device, operator: linked, mine: linked === session.name };
  // Steps the device counted go to the linked member's day (burned kcal in the diet view), and to nobody else's.
  if (twin.source === 'device' && twin.activity && linked === session.name) saveDeviceActivity(session.name, twin.activity);
  // The member's own last scan replaces the default result (#32).
  const scan = lastScan(session.name);
  if (scan) twin.verdict = scan;
  return NextResponse.json(twin, { headers: { 'Cache-Control': 'no-store' } });
}
