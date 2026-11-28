import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';

// GET /api/auth/session: the signed-in member's name, or 401.
export async function GET(request: Request) {
  const session = requireSession(request);
  if (session instanceof NextResponse) return session;
  return NextResponse.json({ name: session.name }, { headers: { 'Cache-Control': 'no-store' } });
}
