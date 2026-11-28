import { RADAR_RINGS } from './types';

// Closest a node may sit to the centre, so it never hides under the device dot.
const MIN_FRACTION = 0.06;

/** The rings actually drawn, strongest first: the device's, or -50/-70/-90 when it sent none. */
export const radarRings = (rings: readonly number[] | null | undefined): number[] => {
  const valid = (rings ?? []).filter((r) => Number.isFinite(r));
  return [...(valid.length ? valid : RADAR_RINGS)].sort((a, b) => b - a);
};

/**
 * Distance from the centre as a fraction of the outer ring (0 to 1).
 * Rings are spaced evenly; between rings the position is linear in dBm, so a
 * node always sits in the band its rssi belongs to. The centre stands for one
 * ring step stronger than the first ring (-30 dBm for -50/-70/-90).
 */
export function radarFraction(rssi: number, rings?: readonly number[] | null): number {
  const rs = radarRings(rings);
  const n = rs.length;
  const step = n > 1 ? rs[0] - rs[1] : 20;
  const stops: [number, number][] = [[rs[0] + step, 0], ...rs.map((r, i): [number, number] => [r, (i + 1) / n])];

  if (!Number.isFinite(rssi) || rssi <= rs[n - 1]) return 1;
  for (let i = 0; i < stops.length - 1; i++) {
    const [hi, fHi] = stops[i];
    const [lo, fLo] = stops[i + 1];
    if (rssi >= lo) {
      const f = rssi >= hi ? fHi : fHi + ((hi - rssi) / (hi - lo)) * (fLo - fHi);
      return Math.max(f, MIN_FRACTION);
    }
  }
  return 1;
}

/** Unit-circle position: angle 0 is up, clockwise. The angle is for drawing only. */
export function radarPoint(rssi: number, angle: number, rings?: readonly number[] | null) {
  const f = radarFraction(rssi, rings);
  const a = ((Number.isFinite(angle) ? angle : 0) * Math.PI) / 180;
  return { x: f * Math.sin(a), y: -f * Math.cos(a) };
}

export function radarRingFractions(rings?: readonly number[] | null): number[] {
  const n = radarRings(rings).length;
  return Array.from({ length: n }, (_, i) => (i + 1) / n);
}
