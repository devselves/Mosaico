import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { listEntries } from '@/lib/food/log';
import { buildOrbit } from '@/lib/orbit/build';
import { createActivitySource } from '@/lib/strava/activities';

// GET /api/orbit: the member's places, heat and routes (docs/contracts.md section 9).
// Only the session member's own log and Strava routes are used.
const activitiesFor = createActivitySource();
const DAYS = 90;

export async function GET(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;
  const entries = listEntries(session.name, new Date(Date.now() - DAYS * 86_400_000));
  const acts = await activitiesFor(session.name);
  const orbit = buildOrbit(entries, acts.kind === 'ok' ? acts.activities : []);
  return NextResponse.json(orbit, { headers: { 'Cache-Control': 'no-store' } });
}
