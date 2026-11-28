import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { mockMode } from '@/lib/data/db';
import { createTokenSource } from './link';
import { encodePolyline, type LatLng } from './polyline';

// The member's last 30 days of Strava activities (docs/contracts.md section 8),
// for kcal burned (#29) and routes (#30). Strava rate-limits per 15 minutes and
// per day, so each member's list is cached for 15 minutes.

const DAYS = 30;
const CACHE_MS = 15 * 60 * 1000;
const PER_PAGE = 100;
const MAX_PAGES = 2;
const TIMEOUT_MS = 8000;
const API = 'https://www.strava.com/api/v3/athlete/activities';

export type Activity = {
  id: string;
  type: string;
  start: string;
  distanceM: number;
  movingTimeS: number;
  /** Strava's `calories` when present, else `kilojoules` (≈ kcal for cycling); missing when neither is sent. */
  kcal?: number;
  polyline?: string;
};

type Cached = { activities: Activity[]; fetchedAt: number };
const g = globalThis as typeof globalThis & { __mosaicoStravaCache?: Map<string, Cached> };
// ponytail: in-memory per process; a restart refetches once. Fine for 15-minute freshness.
const cache = (g.__mosaicoStravaCache ??= new Map());

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** One Strava summary activity in the contract's fields, or null. */
export function toActivity(raw: unknown): Activity | null {
  const a = raw as Record<string, unknown> | null;
  if (!a || (typeof a.id !== 'number' && typeof a.id !== 'string')) return null;
  const start = typeof a.start_date === 'string' && !Number.isNaN(Date.parse(a.start_date)) ? a.start_date : null;
  if (!start) return null;
  const type = typeof a.sport_type === 'string' ? a.sport_type : typeof a.type === 'string' ? a.type : 'Workout';
  const kcal = num(a.calories) ?? num(a.kilojoules);
  const map = a.map as { summary_polyline?: unknown } | undefined;
  const polyline = typeof map?.summary_polyline === 'string' && map.summary_polyline ? map.summary_polyline : undefined;
  return {
    id: String(a.id),
    type,
    start,
    distanceM: num(a.distance) ?? 0,
    movingTimeS: num(a.moving_time) ?? 0,
    ...(kcal !== undefined ? { kcal: Math.round(kcal) } : {}),
    ...(polyline ? { polyline } : {}),
  };
}

/** A month of plausible activities around Kuala Lumpur (mock mode only). */
export function mockActivities(now: Date): Activity[] {
  const loop = (lat: number, lng: number, r: number): LatLng[] =>
    Array.from({ length: 13 }, (_, i) => [lat + r * Math.sin((i / 12) * 2 * Math.PI), lng + r * Math.cos((i / 12) * 2 * Math.PI)]);
  const routes = [encodePolyline(loop(3.139, 101.687, 0.01)), encodePolyline(loop(3.155, 101.712, 0.006))];
  const out: Activity[] = [];
  for (let day = 0; day < DAYS; day += 2) {
    const start = new Date(now.getTime() - day * 86_400_000);
    start.setHours(7, 0, 0, 0);
    if (start > now) continue;
    const run = day % 4 === 0;
    out.push({
      id: `mock-${day}`,
      type: run ? 'Run' : 'Walk',
      start: start.toISOString(),
      distanceM: run ? 5200 : 3100,
      movingTimeS: run ? 1800 : 2400,
      kcal: run ? 380 : 170,
      polyline: routes[run ? 0 : 1],
    });
  }
  return out;
}

type Deps = { fetchImpl?: typeof fetch; now?: () => number };

export type ActivitiesResult =
  | { kind: 'ok'; activities: Activity[]; fetchedAt: number; cached: boolean; stale?: boolean }
  | { kind: 'unlinked' }
  | { kind: 'busy' }
  | { kind: 'error' };

/** The member's last 30 days of activities: mock, cached, or from Strava. Shared by the routes. */
export function createActivitySource({ fetchImpl = fetch, now = Date.now }: Deps = {}) {
  const tokens = createTokenSource({ fetchImpl, now });

  async function fetchFromStrava(token: string, after: number): Promise<Activity[] | 'busy' | 'error'> {
    const out: Activity[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = `${API}?${new URLSearchParams({ after: String(after), per_page: String(PER_PAGE), page: String(page) })}`;
      const res = await fetchImpl(url, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
      if (res.status === 429) return 'busy';
      if (!res.ok) return 'error';
      const list = (await res.json()) as unknown[];
      if (!Array.isArray(list)) return 'error';
      for (const a of list) {
        const act = toActivity(a);
        if (act) out.push(act);
      }
      if (list.length < PER_PAGE) break;
    }
    return out.sort((a, b) => b.start.localeCompare(a.start));
  }

  return async function activitiesFor(member: string): Promise<ActivitiesResult> {
    const t = now();
    if (mockMode()) return { kind: 'ok', activities: mockActivities(new Date(t)), fetchedAt: t, cached: false };
    const hit = cache.get(member);
    if (hit && t - hit.fetchedAt < CACHE_MS) return { kind: 'ok', activities: hit.activities, fetchedAt: hit.fetchedAt, cached: true };
    const token = await tokens(member);
    if (!token) {
      cache.delete(member);
      return { kind: 'unlinked' };
    }
    try {
      const got = await fetchFromStrava(token, Math.floor(t / 1000) - DAYS * 86400);
      if (typeof got === 'string') {
        // Strava busy or failing: serve what we have, however old, rather than nothing.
        if (hit) return { kind: 'ok', activities: hit.activities, fetchedAt: hit.fetchedAt, cached: true, stale: true };
        return { kind: got };
      }
      cache.set(member, { activities: got, fetchedAt: t });
      return { kind: 'ok', activities: got, fetchedAt: t, cached: false };
    } catch {
      return { kind: 'error' };
    }
  };
}

export function createActivitiesHandler(deps: Deps = {}) {
  const activitiesFor = createActivitySource(deps);
  const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  /** GET /api/strava/activities: the member's last 30 days, newest first. */
  return async function GET(request: Request) {
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;
    const r = await activitiesFor(session.name);
    switch (r.kind) {
      case 'ok':
        return json({ linked: true, activities: r.activities, fetchedAt: new Date(r.fetchedAt).toISOString(), cached: r.cached, ...(r.stale ? { stale: true } : {}) });
      case 'unlinked':
        return json({ linked: false, activities: [] });
      case 'busy':
        return json({ error: 'Strava is busy. Try again in a few minutes.' }, 503);
      default:
        return json({ error: "Couldn't load activities from Strava." }, 502);
    }
  };
}
