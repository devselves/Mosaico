import { randomBytes } from 'crypto';
import { NextResponse } from 'next/server';
import { isCrossSite, requireSession } from '@/lib/auth/session';
import { dataDb, mockMode } from '@/lib/data/db';

// Each member links their own Strava account (docs/contracts.md section 8).
// Tokens stay on the server, keyed by the member (their devself name); the
// browser only ever learns whether a link exists.

const AUTHORIZE_URL = 'https://www.strava.com/oauth/authorize';
const TOKEN_URL = 'https://www.strava.com/oauth/token';
const DEAUTHORIZE_URL = 'https://www.strava.com/oauth/deauthorize';
const SCOPE = 'read,activity:read';
const STATE_TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 8000;
// Refresh a little before the token expires, not after.
const REFRESH_MARGIN_S = 60;

type Link = { athleteId: string; accessToken: string; refreshToken: string; expiresAt: number; scope: string; linkedAt: string };
type TokenAnswer = { access_token?: unknown; refresh_token?: unknown; expires_at?: unknown; athlete?: { id?: unknown } };

const g = globalThis as typeof globalThis & { __mosaicoStravaStates?: Map<string, { member: string; expires: number }> };
// The OAuth state ties Strava's redirect back to the member who started it.
const states = (g.__mosaicoStravaStates ??= new Map());

const credentials = () => {
  const id = process.env.STRAVA_CLIENT_ID?.trim();
  const secret = process.env.STRAVA_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
};

function readLink(member: string): Link | null {
  const row = dataDb()
    .prepare('SELECT athlete_id, access_token, refresh_token, expires_at, scope, linked_at FROM strava_links WHERE member = ?')
    .get(member) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    athleteId: String(row.athlete_id),
    accessToken: String(row.access_token),
    refreshToken: String(row.refresh_token),
    expiresAt: Number(row.expires_at),
    scope: String(row.scope),
    linkedAt: String(row.linked_at),
  };
}

function saveLink(member: string, link: Link) {
  dataDb()
    .prepare(
      `INSERT INTO strava_links (member, athlete_id, access_token, refresh_token, expires_at, scope, linked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(member) DO UPDATE SET athlete_id = excluded.athlete_id, access_token = excluded.access_token,
         refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, scope = excluded.scope`,
    )
    .run(member, link.athleteId, link.accessToken, link.refreshToken, link.expiresAt, link.scope, link.linkedAt);
}

function deleteLink(member: string) {
  dataDb().prepare('DELETE FROM strava_links WHERE member = ?').run(member);
  // Cached activities (lib/strava/activities.ts) go too, so they aren't shown after unlinking.
  (globalThis as { __mosaicoStravaCache?: Map<string, unknown> }).__mosaicoStravaCache?.delete(member);
}

/** Whether the member has linked Strava. Never returns a token. */
export function stravaStatus(member: string) {
  const link = readLink(member);
  return {
    configured: mockMode() || Boolean(credentials()),
    connected: Boolean(link),
    ...(link ? { athleteId: link.athleteId, linkedAt: link.linkedAt } : {}),
  };
}

type Deps = { fetchImpl?: typeof fetch; now?: () => number };

/** A valid access token for the member, refreshed when it is about to expire; null if not linked or refresh failed. */
export function createTokenSource({ fetchImpl = fetch, now = Date.now }: Deps = {}) {
  return async function accessToken(member: string): Promise<string | null> {
    const link = readLink(member);
    if (!link) return null;
    if (link.expiresAt - REFRESH_MARGIN_S > now() / 1000) return link.accessToken;
    const creds = credentials();
    if (!creds) return null;
    try {
      const res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: creds.id, client_secret: creds.secret, grant_type: 'refresh_token', refresh_token: link.refreshToken }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
      if (res.status === 400 || res.status === 401) {
        // The member revoked access on Strava: forget the link.
        deleteLink(member);
        return null;
      }
      if (!res.ok) return null;
      const t = (await res.json()) as TokenAnswer;
      if (typeof t.access_token !== 'string' || typeof t.refresh_token !== 'string' || typeof t.expires_at !== 'number') return null;
      saveLink(member, { ...link, accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: t.expires_at });
      return t.access_token;
    } catch {
      return null;
    }
  };
}

const page = (location: string) =>
  // The browser arrives here from strava.com, so the SameSite=Strict session
  // cookie isn't sent on this request or on a redirect from it. A page that
  // moves on by itself starts a new same-site navigation, which carries it.
  new NextResponse(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${location}"><title>Mosaico</title><p>Back to <a href="${location}">Mosaico</a>…</p>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } },
  );

export function createStravaHandlers({ fetchImpl = fetch, now = Date.now }: Deps = {}) {
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  /** GET /api/strava/connect: sends the member to Strava to approve read access. */
  async function connect(request: Request) {
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;
    if (mockMode()) {
      // No Strava in mock mode: link a mock athlete so the UI works offline.
      saveLink(session.name, { athleteId: 'mock-athlete', accessToken: 'mock', refreshToken: 'mock', expiresAt: 4102444800, scope: SCOPE, linkedAt: new Date(now()).toISOString() });
      return NextResponse.redirect(new URL('/?strava=connected', request.url));
    }
    const creds = credentials();
    if (!creds) return json({ error: "Strava isn't set up on this server (STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET)." }, 503);
    for (const [k, v] of states) if (v.expires <= now()) states.delete(k);
    const state = randomBytes(24).toString('base64url');
    states.set(state, { member: session.name, expires: now() + STATE_TTL_MS });
    const redirect = process.env.STRAVA_REDIRECT_URI?.trim() || new URL('/api/strava/callback', request.url).toString();
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({ client_id: creds.id, response_type: 'code', redirect_uri: redirect, approval_prompt: 'auto', scope: SCOPE, state }).toString();
    return NextResponse.redirect(url);
  }

  /** GET /api/strava/callback: Strava sends the member back here with a one-time code. */
  async function callback(request: Request) {
    const q = new URL(request.url).searchParams;
    const state = q.get('state') ?? '';
    const pending = states.get(state);
    states.delete(state); // single use
    if (!pending || pending.expires <= now()) return page('/?strava=expired');
    if (q.get('error')) return page('/?strava=denied');
    const granted = (q.get('scope') ?? '').split(',');
    if (!granted.includes('activity:read')) return page('/?strava=scope');
    const code = q.get('code');
    const creds = credentials();
    if (!code || !creds) return page('/?strava=failed');
    try {
      const res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: creds.id, client_secret: creds.secret, code, grant_type: 'authorization_code' }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
      const t = (await res.json()) as TokenAnswer;
      if (!res.ok || typeof t.access_token !== 'string' || typeof t.refresh_token !== 'string' || typeof t.expires_at !== 'number') {
        return page('/?strava=failed');
      }
      saveLink(pending.member, {
        athleteId: String(t.athlete?.id ?? ''),
        accessToken: t.access_token,
        refreshToken: t.refresh_token,
        expiresAt: t.expires_at,
        scope: granted.join(','),
        linkedAt: new Date(now()).toISOString(),
      });
      return page('/?strava=connected');
    } catch {
      return page('/?strava=failed');
    }
  }

  /** GET /api/strava/status: whether this member is linked. */
  async function status(request: Request) {
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;
    return json(stravaStatus(session.name));
  }

  /** POST /api/strava/disconnect: revokes the link on Strava (best effort) and deletes the tokens. */
  async function disconnect(request: Request) {
    if (isCrossSite(request)) return json({ error: 'Cross-site request refused.' }, 403);
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;
    const link = readLink(session.name);
    if (link && !mockMode()) {
      await fetchImpl(DEAUTHORIZE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ access_token: link.accessToken }).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      }).catch(() => undefined);
    }
    deleteLink(session.name);
    return json({ connected: false });
  }

  return { connect, callback, status, disconnect };
}
