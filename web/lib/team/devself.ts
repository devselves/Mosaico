import { NextResponse } from 'next/server';
import { SESSION_COOKIE, deleteSession, readCookie, requireSession } from '@/lib/auth/session';

// The member's team data from devself (docs/contracts.md section 3), read with
// the session's own code, so each member sees only what devself lets them see.

const TIMEOUT_MS = 5000;
const MAX_EVENTS = 10;

export type TeamProject = {
  id: string;
  title: string;
  status: string;
  deadline: string | null;
  role: string;
  kind: string;
};
export type TeamEvent = {
  date: string;
  end: string | null;
  time: string | null;
  where: string | null;
  title: string;
  deadline: string | null;
  href: string | null;
};

const MOCK_PROJECTS: TeamProject[] = [
  { id: 'mosaico', title: 'Mosaico', status: 'active', deadline: '2026-11-30', role: 'member', kind: 'hackathon' },
];
/** YYYY-MM-DD in the server's own time zone (the Mac's), not UTC. */
export function localDay(d: Date, addDays = 0): string {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + addDays);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

// Dated from today, so mock mode always has coming events.
const mockEvents = (now: Date): TeamEvent[] => [
  { date: localDay(now, 1), end: null, time: '10:00', where: 'Online', title: 'Team check-in', deadline: null, href: null },
  { date: localDay(now, 2), end: null, time: '14:00', where: 'Demo hall', title: 'Hackathon demo', deadline: localDay(now, 2), href: null },
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const day = (v: unknown) => (typeof v === 'string' && DAY.test(v) ? v : null);

export function toProjects(body: unknown): TeamProject[] {
  const list = (body as { projects?: unknown })?.projects;
  if (!Array.isArray(list)) return [];
  return list.flatMap((p): TeamProject[] => {
    const r = p as Record<string, unknown>;
    const id = str(r?.id, 80);
    const title = str(r?.title);
    if (!id || !title) return [];
    return [{ id, title, status: str(r.status, 40) ?? 'unknown', deadline: day(r.deadline), role: str(r.role, 40) ?? 'member', kind: str(r.kind, 40) ?? 'project' }];
  });
}

/** The coming events (ending today or later), soonest first. devself's own entries say `what` instead of `title`. */
export function toComingEvents(body: unknown, today: string): TeamEvent[] {
  const list = (body as { events?: unknown })?.events;
  if (!Array.isArray(list)) return [];
  return list
    .flatMap((e): TeamEvent[] => {
      const r = e as Record<string, unknown>;
      const date = day(r?.date);
      const title = str(r?.title) ?? str(r?.what);
      if (!date || !title) return [];
      const href = typeof r.href === 'string' && /^https:\/\/\S{1,300}$/i.test(r.href) ? r.href : null;
      return [{ date, end: day(r.end), time: str(r.time, 20), where: str(r.where, 120), title, deadline: day(r.deadline), href }];
    })
    .filter((e) => (e.end ?? e.date) >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, MAX_EVENTS);
}

type Deps = { fetchImpl?: typeof fetch; now?: () => Date };

export function createTeamHandlers({ fetchImpl = fetch, now = () => new Date() }: Deps = {}) {
  const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

  async function fromDevself(request: Request, path: '/me' | '/events', shape: (body: unknown) => unknown, mock: unknown) {
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;

    const base = process.env.DEVSELF_URL?.trim().replace(/\/+$/, '');
    if (!base) {
      if (process.env.MOSAICO_MOCK === '1') return reply(mock);
      return reply({ error: "Team data isn't set up on this server (DEVSELF_URL)." }, 503);
    }

    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        headers: { authorization: `Bearer ${session.code}`, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
    } catch {
      return reply({ error: "Couldn't reach devself. Try again." }, 502);
    }

    if (res.ok) {
      try {
        return reply(shape(await res.json()));
      } catch {
        return reply({ error: 'devself sent an unexpected answer.' }, 502);
      }
    }
    if (res.status === 401) {
      // The stored code no longer works (changed or removed in devself): end the session.
      deleteSession(readCookie(request, SESSION_COOKIE));
      return reply({ error: 'Your devself code no longer works. Sign in again.' }, 401);
    }
    if (res.status === 403) return reply({ error: 'This is for devself team members only.' }, 403);
    if (res.status === 429) {
      return reply({ error: 'devself is busy. Try again shortly.' }, 429, {
        'Retry-After': res.headers.get('retry-after') ?? '60',
      });
    }
    console.error(`Team data: devself answered ${res.status}`);
    return reply({ error: "Couldn't load team data from devself." }, 502);
  }

  return {
    projects: (request: Request) =>
      fromDevself(request, '/me', (b) => ({ projects: toProjects(b) }), { projects: MOCK_PROJECTS }),
    events: (request: Request) =>
      fromDevself(
        request,
        '/events',
        (b) => ({ events: toComingEvents(b, localDay(now())) }),
        { events: mockEvents(now()) },
      ),
  };
}
