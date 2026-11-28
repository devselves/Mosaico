import { NextResponse } from 'next/server';
import { SESSION_COOKIE, clearSessionCookie, deleteSession, isCrossSite, readCookie } from '@/lib/auth/session';

// POST /api/auth/signout: ends the session and clears its cookie.
export async function POST(request: Request) {
  // Another site can't sign a member out.
  if (isCrossSite(request)) return NextResponse.json({ error: 'Cross-site request refused.' }, { status: 403 });
  deleteSession(readCookie(request, SESSION_COOKIE));
  const res = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  clearSessionCookie(res);
  return res;
}
