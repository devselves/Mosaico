import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';

// Member sessions (docs/contracts.md section 5). The cookie holds only a random
// id; the member's name and devself code stay in this process's memory.

export const SESSION_COOKIE = 'mosaico_session';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type Session = { name: string; code: string; expires: number };

type Store = Map<string, Session>;
const g = globalThis as typeof globalThis & { __mosaicoSessions?: Store };
// Next can load this module once for route handlers and once for server
// components; one store on globalThis serves both.
// ponytail: in memory in one process, so a restart signs everyone out and a
// second instance wouldn't see these sessions. Move it to the member store (#25)
// before running more than one process.
const store: Store = (g.__mosaicoSessions ??= new Map());

export function createSession(name: string, code: string, now = Date.now()): string {
  for (const [key, s] of store) if (s.expires <= now) store.delete(key);
  const id = randomBytes(32).toString('base64url');
  store.set(id, { name, code, expires: now + TTL_MS });
  return id;
}

export function getSession(id: string | null | undefined, now = Date.now()): Session | null {
  if (!id) return null;
  const session = store.get(id);
  if (!session) return null;
  if (session.expires <= now) {
    store.delete(id);
    return null;
  }
  return session;
}

export function deleteSession(id: string | null | undefined) {
  if (id) store.delete(id);
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export const sessionFrom = (request: Request) => getSession(readCookie(request, SESSION_COOKIE));

/** The session, or a 401 to return as is. Call it first in every gated route. */
export function requireSession(request: Request): Session | NextResponse {
  return (
    sessionFrom(request) ??
    NextResponse.json({ error: 'Sign in first.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  );
}

// Behind several proxies x-forwarded-proto is a list; the first is the client's.
export const isHttps = (request: Request) =>
  new URL(request.url).protocol === 'https:' ||
  request.headers.get('x-forwarded-proto')?.split(',')[0].trim() === 'https';

export function setSessionCookie(response: NextResponse, request: Request, id: string) {
  response.cookies.set(SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: 'strict',
    secure: isHttps(request),
    path: '/',
    maxAge: TTL_MS / 1000,
  });
}

export function clearSessionCookie(response: NextResponse, request: Request) {
  response.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'strict',
    secure: isHttps(request),
    path: '/',
    maxAge: 0,
  });
}
