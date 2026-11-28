import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { buildProgress } from '@/lib/diet/progress';
import { createActivitySource } from '@/lib/strava/activities';

// GET /api/diet?days=7|30: kcal eaten and burned per day, and today's remaining budget (#29).
const activitiesFor = createActivitySource();

export async function GET(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;
  const days = Number(new URL(request.url).searchParams.get('days') ?? 7);
  if (days !== 7 && days !== 30) {
    return NextResponse.json({ error: 'days must be 7 or 30.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const progress = buildProgress(session.name, days, new Date(), await activitiesFor(session.name));
  return NextResponse.json(progress, { headers: { 'Cache-Control': 'no-store' } });
}
