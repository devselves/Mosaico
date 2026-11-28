import { NextResponse } from 'next/server';
import { mockTwinState } from '@/lib/twin/mock';
import { requireSession } from '@/lib/auth/session';
import { readDeviceTwin } from '@/lib/device/client';

// GET /api/twin: the current twin state (lib/twin/types.ts). From the device
// when DEVICE_BASE_URL is set and it answers within 2 s; otherwise the mock.
export async function GET(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;

  const twin = (await readDeviceTwin()) ?? mockTwinState();
  return NextResponse.json(twin, { headers: { 'Cache-Control': 'no-store' } });
}
