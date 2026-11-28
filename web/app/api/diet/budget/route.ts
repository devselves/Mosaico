import { NextResponse } from 'next/server';
import { isCrossSite, requireSession } from '@/lib/auth/session';
import { MAX_BUDGET, MIN_BUDGET, setBudget } from '@/lib/diet/progress';

// PUT /api/diet/budget { dailyKcal: number | null }: the member's daily budget (#29).
export async function PUT(request: Request) {
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  if (isCrossSite(request)) return json({ error: 'Cross-site request refused.' }, 403);
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;
  let body: { dailyKcal?: unknown };
  try {
    body = (await request.json()) as { dailyKcal?: unknown };
  } catch {
    return json({ error: 'Body must be JSON.' }, 400);
  }
  const v = body.dailyKcal;
  if (v === null) {
    setBudget(session.name, null);
    return json({ budget: null });
  }
  if (typeof v !== 'number' || !Number.isInteger(v) || v < MIN_BUDGET || v > MAX_BUDGET) {
    return json({ error: `The daily budget is a whole number of kcal from ${MIN_BUDGET} to ${MAX_BUDGET}.` }, 400);
  }
  setBudget(session.name, v);
  return json({ budget: v });
}
