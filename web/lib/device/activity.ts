import { dataDb } from '@/lib/data/db';
import type { ActivityState } from '@/lib/twin/types';

// Steps and active kcal counted by the device (docs/contracts.md section 4,
// `state.activity`). The device reports a running total for its own day; the
// web app keeps the highest total seen per member and day, so several tabs
// polling the twin never count a step twice, and a device restart that loses
// a few steps never lowers the figure. No extra request goes to the device:
// the total is saved from the twin read the command centre already makes.
//
// The steps are credited only to the member the device is linked to
// (lib/device/link.ts), when their command centre reads the twin.

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `state.activity` from the device as the twin's shape, or null when it is missing or malformed. */
export function normalizeActivity(raw: unknown): ActivityState | null {
  const a = raw as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || !isNum(a.steps) || !isNum(a.kcal) || typeof a.day !== 'string' || !DAY.test(a.day)) return null;
  return {
    steps: Math.round(a.steps),
    kcal: Math.round(a.kcal * 10) / 10,
    distanceM: isNum(a.distance_m) ? Math.round(a.distance_m) : 0,
    day: a.day,
    walking: a.walking === true,
    estimate: true,
  };
}

/** Keeps the day's highest totals for the member. */
export function saveDeviceActivity(member: string, a: ActivityState) {
  dataDb()
    .prepare(
      `INSERT INTO device_activity (member, day, steps, kcal, distance_m) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(member, day) DO UPDATE SET
         steps = MAX(steps, excluded.steps), kcal = MAX(kcal, excluded.kcal), distance_m = MAX(distance_m, excluded.distance_m)`,
    )
    .run(member, a.day, a.steps, a.kcal, a.distanceM);
}

export type DeviceDay = { steps: number; kcal: number; distanceM: number };

/** The member's device totals per day (YYYY-MM-DD) from `fromDay` on. Never another member's. */
export function deviceActivityByDay(member: string, fromDay: string): Map<string, DeviceDay> {
  const rows = dataDb()
    .prepare('SELECT day, steps, kcal, distance_m FROM device_activity WHERE member = ? AND day >= ?')
    .all(member, fromDay) as { day: string; steps: number; kcal: number; distance_m: number }[];
  return new Map(rows.map((r) => [r.day, { steps: r.steps, kcal: r.kcal, distanceM: r.distance_m }]));
}
