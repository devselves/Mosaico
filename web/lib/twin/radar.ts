import { RADAR_RINGS } from './types';

// Closest a node may sit to the centre, so it never hides under the device dot.
const MIN_FRACTION = 0.06;

/** The rings actually drawn, strongest first: the device's, or -50/-70/-90 when it sent none. */
export const radarRings = (rings: readonly number[] | null | undefined): number[] => {
  const valid = (rings ?? []).filter((r) => Number.isFinite(r));
  return [...(valid.length ? valid : RADAR_RINGS)].sort((a, b) => b - a);
};

/**
 * Distance from the centre as a fraction of the outer radius, by reapan's
 * formula that the device and panvim also use (docs/contracts.md section 1):
 * clamp((-30 - rssi) / 70, 0.06, 1). Rings -50/-70/-90 sit at 0.29, 0.57, 0.86.
 * The floor keeps a very strong node off the centre dot; a missing rssi sits
 * on the edge.
 */
export function radarFraction(rssi: number): number {
  if (!Number.isFinite(rssi)) return 1;
  return Math.min(1, Math.max(MIN_FRACTION, (-30 - rssi) / 70));
}

/** Unit-circle position: angle 0 is up, clockwise. The angle is for drawing only. */
export function radarPoint(rssi: number, angle: number) {
  const f = radarFraction(rssi);
  const a = ((Number.isFinite(angle) ? angle : 0) * Math.PI) / 180;
  return { x: f * Math.sin(a), y: -f * Math.cos(a) };
}

/** Where each ring is drawn, by the same formula as the nodes. */
export function radarRingFractions(rings?: readonly number[] | null): number[] {
  return radarRings(rings).map((r) => radarFraction(r));
}
