import { NextResponse } from 'next/server';
import { SESSION_COOKIE, clearSessionCookie, deleteSession, readCookie } from '@/lib/auth/session';

// POST /api/auth/signout: ends the session and clears its cookie.
export async function POST(request: Request) {
  deleteSession(readCookie(request, SESSION_COOKIE));
  const res = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  clearSessionCookie(res, request);
  return res;
}
