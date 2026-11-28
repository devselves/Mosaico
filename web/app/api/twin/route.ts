import { NextResponse } from 'next/server';
import { mockTwinState } from '@/lib/twin/mock';
import { requireSession } from '@/lib/auth/session';

// GET /api/twin: the current twin state (lib/twin/types.ts).
// Only mock data for now. Reading the real device is a separate ticket; it
// will use DEVICE_BASE_URL and fall back to mock when MOSAICO_MOCK=1.
export async function GET(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;

  return NextResponse.json(mockTwinState(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
