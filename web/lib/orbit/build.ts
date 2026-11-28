import { klDay } from '@/lib/diet/progress';
import type { FoodLogEntry } from '@/lib/food/log';
import type { Activity } from '@/lib/strava/activities';
import { decodePolyline } from '@/lib/strava/polyline';

// The orbit (docs/contracts.md section 9): the places a member keeps going to,
// from their food log places and Strava routes, each place with its notes.

export type OrbitPlace = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  visits: number;
  notes: { title: string; count: number; kcal: number }[];
};
export type Orbit = { places: OrbitPlace[]; heat: [number, number, number][]; routes: string[] };

const MAX_NOTES = 10;
const MAX_ROUTES = 30;
const MAX_HEAT = 500;
// About 100 m: route points and places within a cell add up.
const CELL = 1e-3;
// Route points weigh less than a place visit.
const ROUTE_WEIGHT = 0.15;
const ROUTE_STEP = 3;

export function buildOrbit(entries: FoodLogEntry[], activities: Activity[]): Orbit {
  const byPlace = new Map<string, { name: string; lat: number; lng: number; days: Set<string>; items: Map<string, { count: number; kcal: number }> }>();
  for (const e of entries) {
    const p = e.place;
    if (!p || p.lat === undefined || p.lng === undefined) continue;
    const key = `${p.name}|${p.lat.toFixed(3)}|${p.lng.toFixed(3)}`;
    let place = byPlace.get(key);
    if (!place) {
      place = { name: p.name, lat: p.lat, lng: p.lng, days: new Set(), items: new Map() };
      byPlace.set(key, place);
    }
    place.days.add(klDay(new Date(e.at)));
    const item = place.items.get(e.food.name) ?? { count: 0, kcal: 0 };
    item.count += 1;
    item.kcal += e.kcal;
    place.items.set(e.food.name, item);
  }

  const places: OrbitPlace[] = [...byPlace.values()]
    .map((p, i) => ({
      id: `p${i + 1}`,
      name: p.name,
      lat: p.lat,
      lng: p.lng,
      visits: p.days.size,
      notes: [...p.items.entries()]
        .map(([title, v]) => ({ title, count: v.count, kcal: Math.round(v.kcal) }))
        .sort((a, b) => b.count - a.count || b.kcal - a.kcal)
        .slice(0, MAX_NOTES),
    }))
    .sort((a, b) => b.visits - a.visits)
    .map((p, i) => ({ ...p, id: `p${i + 1}` }));

  // The same route run again is one route on the orbit.
  const routes = [...new Set(activities.map((a) => a.polyline).filter((p): p is string => Boolean(p)))].slice(0, MAX_ROUTES);

  const cells = new Map<string, [number, number, number]>();
  const add = (lat: number, lng: number, w: number) => {
    const la = Math.round(lat / CELL) * CELL;
    const ln = Math.round(lng / CELL) * CELL;
    const key = `${la.toFixed(3)},${ln.toFixed(3)}`;
    const cell = cells.get(key) ?? [Number(la.toFixed(3)), Number(ln.toFixed(3)), 0];
    cell[2] += w;
    cells.set(key, cell);
  };
  for (const p of places) add(p.lat, p.lng, p.visits);
  for (const r of routes) {
    try {
      decodePolyline(r).forEach(([la, ln], i) => i % ROUTE_STEP === 0 && add(la, ln, ROUTE_WEIGHT));
    } catch {
      // A malformed route adds no heat.
    }
  }
  const all = [...cells.values()].sort((a, b) => b[2] - a[2]).slice(0, MAX_HEAT);
  const max = all[0]?.[2] ?? 1;
  const heat = all.map(([la, ln, w]) => [la, ln, Math.round((w / max) * 100) / 100] as [number, number, number]);
  return { places, heat, routes };
}
