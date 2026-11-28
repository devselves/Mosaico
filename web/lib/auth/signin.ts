import { randomBytes } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createSession, isCrossSite, isLoopback, readCookie, secureCookies, setSessionCookie } from './session';

// POST /api/auth/signin (docs/contracts.md section 5).
//
// devself counts wrong codes per address and locks the address for 15 minutes
// at 8. Its count never decays: it resets only on a successful sign-in from
// that address, or when a lock expires. Every member signs in from this
// server's one address, so this handler mirrors that count and refuses before
// devself ever sees an 8th wrong code:
// - in total, 7 wrong codes since the last devself success or lock expiry;
// - per browser, 5 wrong codes in 15 minutes (fairness between members).
// Only devself's 401 counts as wrong.

const BROWSER_WINDOW_MS = 15 * 60 * 1000;
const PER_BROWSER = 5;
const TOTAL = 7;
const TIMEOUT_MS = 5000;
const MAX_CODE_LENGTH = 512;
const CLIENT_COOKIE = 'mosaico_client';
/** Accepted only with MOSAICO_MOCK=1, no DEVSELF_URL, and a request to this machine's loopback address. */
export const MOCK_MEMBER_CODE = 'mock-member-code';
const MOCK_MEMBER_NAME = 'Mock member';

export type LimiterState = {
  /** Wrong codes devself has counted since its last reset (as far as this server knows). */
  wrong: number;
  /** Attempts waiting on devself, counted as wrong until it answers. */
  pending: number;
  /** When devself's observed lock ends (ms), or 0. */
  lockedUntil: number;
  byBrowser: Map<string, number[]>;
};

export const newLimiterState = (): LimiterState => ({ wrong: 0, pending: 0, lockedUntil: 0, byBrowser: new Map() });

const g = globalThis as typeof globalThis & { __mosaicoSignInLimiter?: LimiterState };
/**
 * One count per server process, on globalThis so a hot reload doesn't wipe it.
 * ponytail: a full process restart does clear it while devself keeps its own
 * count; persist it with the member store (#25) if restarts become common.
 */
const sharedState = () => (g.__mosaicoSignInLimiter ??= newLimiterState());

type Deps = { fetchImpl?: typeof fetch; now?: () => number; state?: LimiterState };
type Outcome =
  | { kind: 'member'; name: string; team?: boolean }
  | { kind: 'wrong' }
  | { kind: 'admin' }
  | { kind: 'locked'; retryAfter: number }
  | { kind: 'unavailable' };

const minutes = (seconds: number) => {
  const m = Math.max(1, Math.ceil(seconds / 60));
  return `${m} minute${m === 1 ? '' : 's'}`;
};

export function createSignInHandler({ fetchImpl = fetch, now = Date.now, state }: Deps = {}) {
  const limits = state ?? sharedState();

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
      const body = (await res.json()) as { role?: unknown; name?: unknown; team?: unknown };
      if (body.role === 'member' && typeof body.name === 'string' && body.name.trim()) {
        return { kind: 'member', name: body.name.trim(), ...(typeof body.team === 'boolean' ? { team: body.team } : {}) };
      }
      if (body.role === 'admin') return { kind: 'admin' };
      return { kind: 'unavailable' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  return async function POST(request: NextRequest) {
    // A page a member visits must not be able to spend the shared devself budget.
    if (isCrossSite(request)) {
      return NextResponse.json({ error: 'Cross-site request refused.' }, { status: 403 });
    }
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      return NextResponse.json({ error: 'Send JSON.' }, { status: 415 });
    }

    const t = now();
    const knownClient = readCookie(request, CLIENT_COOKIE);
    const client = knownClient && /^[\w-]{16,64}$/.test(knownClient) ? knownClient : randomBytes(16).toString('base64url');

    const reply = (body: Record<string, unknown>, status: number, headers: Record<string, string> = {}) => {
      const res = NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
      if (client !== knownClient) {
        res.cookies.set(CLIENT_COOKIE, client, {
          httpOnly: true,
          sameSite: 'strict',
          secure: secureCookies(),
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

    // devself resets its count when its lock expires; so does this one.
    if (limits.lockedUntil && t >= limits.lockedUntil) {
      limits.lockedUntil = 0;
      limits.wrong = 0;
    }
    if (limits.lockedUntil) {
      const wait = Math.ceil((limits.lockedUntil - t) / 1000);
      return reply({ error: `devself has paused sign-ins from this server. Try again in ${minutes(wait)}.` }, 429, {
        'Retry-After': String(wait),
      });
    }

    const mine = (limits.byBrowser.get(client) ?? []).filter((x) => t - x < BROWSER_WINDOW_MS);
    if (mine.length) limits.byBrowser.set(client, mine);
    else limits.byBrowser.delete(client);
    if (mine.length >= PER_BROWSER) {
      const wait = Math.max(1, Math.ceil((mine[0] + BROWSER_WINDOW_MS - t) / 1000));
      console.warn('Sign-in refused: too many wrong codes from one browser');
      return reply({ error: `Too many wrong codes. Try again in ${minutes(wait)}.` }, 429, {
        'Retry-After': String(wait),
      });
    }
    if (limits.wrong + limits.pending >= TOTAL) {
      // devself's count doesn't decay, so waiting doesn't help here: only a
      // correct sign-in or the lock expiring resets it, and one more wrong code
      // would lock every member out.
      console.warn('Sign-in refused: the shared devself budget is used up');
      return reply(
        { error: 'Sign-in is paused on this server after too many wrong codes. Ask the person running Mosaico to restart it.' },
        429,
      );
    }

    const base = process.env.DEVSELF_URL?.trim();
    const mock = !base && process.env.MOSAICO_MOCK === '1' && isLoopback(request);
    if (!base && !mock) {
      return reply({ error: "Sign-in isn't set up on this server (DEVSELF_URL)." }, 503);
    }

    // Hold this attempt as wrong while devself decides, so attempts sent at the
    // same moment can't all pass the checks above.
    limits.pending++;
    mine.push(t);
    limits.byBrowser.set(client, mine);
    let outcome: Outcome;
    try {
      outcome = mock
        ? code === MOCK_MEMBER_CODE
          ? { kind: 'member', name: MOCK_MEMBER_NAME }
          : { kind: 'wrong' }
        : await askDevself(base as string, code);
    } finally {
      limits.pending--;
    }
    if (outcome.kind === 'wrong') {
      limits.wrong++;
    } else {
      const i = mine.lastIndexOf(t);
      if (i >= 0) mine.splice(i, 1);
      if (!mine.length && limits.byBrowser.get(client) === mine) limits.byBrowser.delete(client);
    }

    switch (outcome.kind) {
      case 'member': {
        limits.wrong = 0; // devself resets its count on a successful sign-in
        const res = reply({ name: outcome.name }, 200);
        setSessionCookie(res, createSession(outcome.name, code, Date.now(), outcome.team));
        console.info('Sign-in: member signed in');
        return res;
      }
      case 'wrong':
        console.warn('Sign-in: wrong code');
        return reply({ error: "That code wasn't recognised." }, 401);
      case 'admin':
        limits.wrong = 0; // still a successful authentication for devself
        return reply({ error: 'Use your member code, not the admin token.' }, 403);
      case 'locked':
        limits.lockedUntil = t + outcome.retryAfter * 1000;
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
