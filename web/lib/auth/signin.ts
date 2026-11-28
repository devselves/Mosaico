import { randomBytes } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createSession, isHttps, readCookie, setSessionCookie } from './session';

// POST /api/auth/signin (docs/contracts.md section 5).
//
// devself locks this server's address for 15 minutes after 8 wrong codes, and
// every member signs in from the same address, so this handler refuses before
// devself ever sees an 8th: at most 5 wrong codes per browser and 7 in total
// in any 15 minutes. Only devself's 401 counts as wrong.

const WINDOW_MS = 15 * 60 * 1000;
const PER_BROWSER = 5;
const TOTAL = 7;
const TIMEOUT_MS = 5000;
const MAX_CODE_LENGTH = 512;
const CLIENT_COOKIE = 'mosaico_client';
/** Accepted only with MOSAICO_MOCK=1 and no DEVSELF_URL, so a configured server never takes it. */
export const MOCK_MEMBER_CODE = 'mock-member-code';
const MOCK_MEMBER_NAME = 'Mock member';

type Deps = { fetchImpl?: typeof fetch; now?: () => number };
type Outcome =
  | { kind: 'member'; name: string }
  | { kind: 'wrong' }
  | { kind: 'admin' }
  | { kind: 'locked'; retryAfter: number }
  | { kind: 'unavailable' };

export function createSignInHandler({ fetchImpl = fetch, now = Date.now }: Deps = {}) {
  const wrongByBrowser = new Map<string, number[]>();
  const wrongTotal: number[] = [];

  // In place, so an attempt still waiting on devself keeps its slot in the same array.
  const prune = (times: number[], t: number) => {
    while (times.length && t - times[0] >= WINDOW_MS) times.shift();
    return times;
  };
  const minutes = (seconds: number) => {
    const m = Math.max(1, Math.ceil(seconds / 60));
    return `${m} minute${m === 1 ? '' : 's'}`;
  };

  async function askDevself(base: string, code: string): Promise<Outcome> {
    try {
      const res = await fetchImpl(`${base.replace(/\/+$/, '')}/whoami`, {
        headers: { authorization: `Bearer ${code}`, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
      if (res.status === 401) return { kind: 'wrong' };
      if (res.status === 429) {
        return { kind: 'locked', retryAfter: Number(res.headers.get('retry-after')) || 900 };
      }
      if (!res.ok) return { kind: 'unavailable' };
      const body = (await res.json()) as { role?: unknown; name?: unknown };
      if (body.role === 'member' && typeof body.name === 'string' && body.name.trim()) {
        return { kind: 'member', name: body.name.trim() };
      }
      if (body.role === 'admin') return { kind: 'admin' };
      return { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  return async function POST(request: NextRequest) {
    const t = now();
    const knownClient = readCookie(request, CLIENT_COOKIE);
    const client = knownClient && /^[\w-]{16,64}$/.test(knownClient) ? knownClient : randomBytes(16).toString('base64url');

    const reply = (body: Record<string, unknown>, status: number, headers: Record<string, string> = {}) => {
      const res = NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
      if (client !== knownClient) {
        res.cookies.set(CLIENT_COOKIE, client, {
          httpOnly: true,
          sameSite: 'strict',
          secure: isHttps(request),
          path: '/',
          maxAge: 24 * 60 * 60,
        });
      }
      return res;
    };

    let code = '';
    try {
      const body = (await request.json()) as { code?: unknown };
      code = typeof body.code === 'string' ? body.code.trim() : '';
    } catch {
      return reply({ error: 'Enter your member code.' }, 400);
    }
    if (!code || code.length > MAX_CODE_LENGTH) return reply({ error: 'Enter your member code.' }, 400);

    const mine = prune(wrongByBrowser.get(client) ?? [], t);
    if (mine.length) wrongByBrowser.set(client, mine);
    else wrongByBrowser.delete(client);
    prune(wrongTotal, t);
    const limited = mine.length >= PER_BROWSER ? mine : wrongTotal.length >= TOTAL ? wrongTotal : null;
    if (limited) {
      const wait = Math.max(1, Math.ceil((limited[0] + WINDOW_MS - t) / 1000));
      console.warn('Sign-in refused: too many wrong codes');
      return reply({ error: `Too many wrong codes. Try again in ${minutes(wait)}.` }, 429, {
        'Retry-After': String(wait),
      });
    }

    const base = process.env.DEVSELF_URL?.trim();
    if (!base && process.env.MOSAICO_MOCK !== '1') {
      return reply({ error: "Sign-in isn't set up on this server (DEVSELF_URL)." }, 503);
    }

    // Count this attempt as wrong while devself decides, so attempts sent at the
    // same moment can't all pass the check above; give the slot back unless it was wrong.
    mine.push(t);
    wrongByBrowser.set(client, mine);
    wrongTotal.push(t);
    const release = () => {
      for (const times of [mine, wrongTotal]) {
        const i = times.lastIndexOf(t);
        if (i >= 0) times.splice(i, 1);
      }
      if (!mine.length && wrongByBrowser.get(client) === mine) wrongByBrowser.delete(client);
    };

    const outcome: Outcome = !base
      ? code === MOCK_MEMBER_CODE
        ? { kind: 'member', name: MOCK_MEMBER_NAME }
        : { kind: 'wrong' }
      : await askDevself(base, code);
    if (outcome.kind !== 'wrong') release();

    switch (outcome.kind) {
      case 'member': {
        const res = reply({ name: outcome.name }, 200);
        setSessionCookie(res, request, createSession(outcome.name, code));
        console.info('Sign-in: member signed in');
        return res;
      }
      case 'wrong':
        console.warn('Sign-in: wrong code');
        return reply({ error: "That code wasn't recognised." }, 401);
      case 'admin':
        return reply({ error: 'Use your member code, not the admin token.' }, 403);
      case 'locked':
        console.warn('Sign-in: devself has locked this address');
        return reply(
          { error: `devself has paused sign-ins from this server. Try again in ${minutes(outcome.retryAfter)}.` },
          429,
          { 'Retry-After': String(outcome.retryAfter) },
        );
      default:
        console.error('Sign-in: devself unavailable');
        return reply({ error: "Couldn't reach devself. Try again." }, 502);
    }
  };
}
