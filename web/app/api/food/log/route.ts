import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { addEntry, listEntries, parseEntry } from '@/lib/food/log';

// GET/POST /api/food/log: the signed-in member's food log (docs/contracts.md section 6).

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** GET ?days=N (1 to 90, default 30): the member's entries, newest first. */
export async function GET(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;
  const raw = new URL(request.url).searchParams.get('days');
  const days = raw === null ? 30 : Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 90) return json({ error: 'days must be a whole number from 1 to 90.' }, 400);
  const from = new Date(Date.now() - days * 86_400_000);
  return json({ entries: listEntries(session.name, from) });
}

/** POST { food, servings?, kcal?, at?, place?, source? }: adds an entry for the member. */
export async function POST(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Body must be JSON.' }, 400);
  }
  const fields = parseEntry((body ?? {}) as Record<string, unknown>);
  if (typeof fields === 'string') return json({ error: fields }, 400);
  return json({ entry: addEntry(session.name, fields) }, 201);
}
