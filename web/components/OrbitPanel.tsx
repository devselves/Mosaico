'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Orbit } from '@/lib/orbit/build';
import { decodePolyline, type LatLng } from '@/lib/strava/polyline';
import { CommandCentrePanel } from './CommandCentrePanel';

// The orbit (#30): where the member keeps going, drawn to scale from their own
// food log places and Strava routes. No map tiles: nothing about where a member
// goes leaves the Mac. Places are numbered, and the list below is the text view.

const W = 320;
const H = 220;
const PAD = 18;

function projector(points: LatLng[]) {
  const lats = points.map((p) => p[0]);
  const lngs = points.map((p) => p[1]);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  const midLat = (minLat + maxLat) / 2;
  // Equirectangular: a degree of longitude is shorter by cos(latitude).
  const kx = Math.cos((midLat * Math.PI) / 180);
  const spanX = Math.max((maxLng - minLng) * kx, 1e-4);
  const spanY = Math.max(maxLat - minLat, 1e-4);
  const scale = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY);
  const offX = (W - spanX * scale) / 2;
  const offY = (H - spanY * scale) / 2;
  return ([lat, lng]: LatLng) => [offX + (lng - minLng) * kx * scale, H - offY - (lat - minLat) * scale] as const;
}

export function OrbitPanel() {
  const [orbit, setOrbit] = useState<Orbit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/api/orbit', { cache: 'no-store', signal: ctrl.signal })
      .then(async (res) => {
        if (res.status === 401) {
          window.location.reload();
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        setOrbit((await res.json()) as Orbit);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError("Couldn't load your orbit.");
      });
    return () => ctrl.abort();
  }, []);

  const drawn = useMemo(() => {
    if (!orbit) return null;
    const routes = orbit.routes.flatMap((r) => {
      try {
        return [decodePolyline(r)];
      } catch {
        return [];
      }
    });
    const points: LatLng[] = [...orbit.places.map((p) => [p.lat, p.lng] as LatLng), ...routes.flat(), ...orbit.heat.map(([la, ln]) => [la, ln] as LatLng)];
    if (!points.length) return null;
    const at = projector(points);
    return {
      routes: routes.map((r) => r.map((p) => at(p).map((v) => v.toFixed(1)).join(',')).join(' ')),
      heat: orbit.heat.map(([la, ln, w]) => ({ xy: at([la, ln]), w })),
      places: orbit.places.map((p) => ({ ...p, xy: at([p.lat, p.lng]) })),
    };
  }, [orbit]);

  const current = orbit?.places.find((p) => p.id === selected) ?? null;

  return (
    <CommandCentrePanel title="Orbit">
      <div className="flex flex-col gap-2 text-sm">
        {error && (
          <p role="status" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {!orbit && !error && <p className="text-muted-foreground">Loading…</p>}
        {orbit && !drawn && <p className="text-muted-foreground">Places you log food at, and your Strava routes, will show here.</p>}

        {drawn && (
          <>
            <ul className="flex gap-3 text-xs text-muted-foreground" aria-label="Legend">
              <li className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full opacity-60" style={{ background: 'var(--series-2)' }} />
                Often here
              </li>
              <li className="flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-4 rounded" style={{ background: 'var(--series-1)' }} />
                Routes
              </li>
              <li className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-card bg-foreground" />
                Places
              </li>
            </ul>
            <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-md bg-muted/40" role="img" aria-label={`Your orbit: ${orbit?.places.length ?? 0} places and ${drawn.routes.length} routes, to scale, north up`}>
              {drawn.heat.map((h, i) => (
                <circle key={i} cx={h.xy[0]} cy={h.xy[1]} r={5 + 13 * h.w} fill="var(--series-2)" opacity={0.12 + 0.45 * h.w} />
              ))}
              {drawn.routes.map((pts, i) => (
                <polyline key={i} points={pts} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" opacity={0.85} />
              ))}
              {drawn.places.map((p, i) => (
                <g
                  key={p.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${p.name}, ${p.visits} visits`}
                  onClick={() => setSelected(p.id === selected ? null : p.id)}
                  onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setSelected(p.id === selected ? null : p.id)}
                  className="cursor-pointer outline-none"
                >
                  {/* Hit area larger than the dot. */}
                  <circle cx={p.xy[0]} cy={p.xy[1]} r={12} fill="transparent" />
                  <circle cx={p.xy[0]} cy={p.xy[1]} r={p.id === selected ? 7 : 5} className="fill-foreground stroke-card" strokeWidth={2} />
                  <text x={p.xy[0] + 8} y={p.xy[1] - 6} fontSize={10} className="fill-foreground">
                    {i + 1}
                  </text>
                </g>
              ))}
            </svg>
            <p className="text-xs text-muted-foreground">To scale, north up. No map tiles, so where you go stays on this Mac.</p>
          </>
        )}

        {orbit && orbit.places.length > 0 && (
          <ol className="flex flex-col gap-1">
            {orbit.places.map((p, i) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => setSelected(p.id === selected ? null : p.id)}
                  aria-expanded={p.id === selected}
                  className="flex w-full items-baseline gap-2 text-left hover:underline"
                >
                  <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className="text-xs text-muted-foreground">{p.visits} visits</span>
                </button>
                {current?.id === p.id && (
                  <ul className="ml-6 mt-1 flex flex-col gap-0.5 text-xs">
                    {p.notes.map((n) => (
                      <li key={n.title} className="flex gap-2">
                        <span className="min-w-0 flex-1 truncate">{n.title}</span>
                        <span className="text-muted-foreground">×{n.count}</span>
                        <span className="tabular-nums">{n.kcal} kcal</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </CommandCentrePanel>
  );
}
