import { NextResponse } from 'next/server';
import { mockTwinState } from '@/lib/twin/mock';

// GET /api/twin: the current twin state (lib/twin/types.ts).
// Only mock data for now. Reading the real device is a separate ticket; it
// will use DEVICE_BASE_URL and fall back to mock when MOSAICO_MOCK=1.
export async function GET() {
  return NextResponse.json(mockTwinState(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
