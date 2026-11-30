import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';

// Member sessions (docs/contracts.md section 5). The cookie holds only a random
// id; the member's name and devself code stay in this process's memory.

export const SESSION_COOKIE = 'mosaico_session';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** `team` is devself's own flag from /whoami when it sends one; undefined when it doesn't. */
export type Session = { name: string; code: string; expires: number; team?: boolean };

type Store = Map<string, Session>;
const g = globalThis as typeof globalThis & { __mosaicoSessions?: Store };
// Next can load this module once for route handlers and once for server
// components; one store on globalThis serves both.
// ponytail: in memory in one process, so a restart signs everyone out and a
// second instance wouldn't see these sessions. Move it to the member store (#25)
// before running more than one process.
const store: Store = (g.__mosaicoSessions ??= new Map());

export function createSession(name: string, code: string, now = Date.now(), team?: boolean): string {
  for (const [key, s] of store) if (s.expires <= now) store.delete(key);
  const id = randomBytes(32).toString('base64url');
  store.set(id, { name, code, expires: now + TTL_MS, ...(typeof team === 'boolean' ? { team } : {}) });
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

/**
 * The devself code of this member's live session, for a turn they make without the browser (the device linked
 * to them). It is read from memory only and never stored anywhere else; null when they are not signed in.
 */
export function codeFor(name: string, now = Date.now()): string | null {
  let best: Session | null = null;
  for (const [key, s] of store) {
    if (s.expires <= now) store.delete(key);
    else if (s.name === name && (!best || s.expires > best.expires)) best = s;
  }
  return best?.code ?? null;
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

// From the deployment, not the request: request headers can be spoofed.
export const secureCookies = () => process.env.NODE_ENV === 'production';

const requestHost = (request: Request) => request.headers.get('host') ?? new URL(request.url).host;

/**
 * True when a browser says the request came from another site: a
 * `Sec-Fetch-Site` other than same-origin (or none, for a typed URL), or an
 * `Origin` whose host isn't this one. Sign-in and sign-out refuse these, so a
 * page a member visits can't spend the shared devself budget or sign them out.
 */
export function isCrossSite(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== requestHost(request);
  } catch {
    return true;
  }
}

/** The request came to this machine's own loopback address (localhost, 127.0.0.1, ::1). */
export function isLoopback(request: Request): boolean {
  const host = requestHost(request).replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export function setSessionCookie(response: NextResponse, id: string) {
  response.cookies.set(SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: 'strict',
    secure: secureCookies(),
    path: '/',
    maxAge: TTL_MS / 1000,
  });
}

export function clearSessionCookie(response: NextResponse) {
  response.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    sameSite: 'strict',
    secure: secureCookies(),
    path: '/',
    maxAge: 0,
  });
}
