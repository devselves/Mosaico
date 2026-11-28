import { dataDb } from '@/lib/data/db';
import { deviceActivityByDay, type DeviceDay } from '@/lib/device/activity';
import { listEntries, type FoodLogEntry } from '@/lib/food/log';
import type { ActivitiesResult } from '@/lib/strava/activities';

// Diet progression (#29): kcal eaten (food log) against kcal burned (Strava
// activities plus the steps the device counted) per day, and today's remaining budget. Days are local to Kuala Lumpur
// (docs/contracts.md section 6).

export const MIN_BUDGET = 500;
export const MAX_BUDGET = 6000;

/** YYYY-MM-DD of `d` in Asia/Kuala_Lumpur. */
export const klDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(d);
/** Midnight at the start of a KL day (UTC+8, no daylight saving). */
const klMidnight = (day: string) => new Date(`${day}T00:00:00+08:00`);

export function getBudget(member: string): number | null {
  const row = dataDb().prepare('SELECT daily_kcal FROM member_settings WHERE member = ?').get(member) as { daily_kcal: number | null } | undefined;
  return row?.daily_kcal ?? null;
}

/** Saves the member's daily budget, or clears it with null. */
export function setBudget(member: string, kcal: number | null) {
  dataDb()
    .prepare('INSERT INTO member_settings (member, daily_kcal) VALUES (?, ?) ON CONFLICT(member) DO UPDATE SET daily_kcal = excluded.daily_kcal')
    .run(member, kcal);
}

/** Remaining today: budget − eaten + burned (exercise earns food back). */
export const remaining = (budget: number | null, eaten: number, burned: number) =>
  budget === null ? null : Math.round(budget - eaten + burned);

export type Day = { date: string; eaten: number; burned: number };
export type Progress = {
  budget: number | null;
  days: Day[];
  today: {
    date: string;
    eaten: number;
    burned: number;
    remaining: number | null;
    items: FoodLogEntry[];
    /** What the device counted today (an estimate), or null when it reported nothing. Already inside `burned`. */
    device: DeviceDay | null;
  };
  strava: 'linked' | 'unlinked' | 'unavailable';
};

export function buildProgress(member: string, days: number, now: Date, activities: ActivitiesResult): Progress {
  const today = klDay(now);
  // Each of the last `days` KL days, oldest first, ending today.
  const dates = Array.from({ length: days }, (_, i) => klDay(new Date(klMidnight(today).getTime() - (days - 1 - i) * 86_400_000 + 12 * 3600_000)));
  const byDay = new Map<string, Day>(dates.map((date) => [date, { date, eaten: 0, burned: 0 }]));

  const entries = listEntries(member, klMidnight(dates[0]));
  for (const e of entries) {
    const d = byDay.get(klDay(new Date(e.at)));
    if (d) d.eaten += e.kcal;
  }
  if (activities.kind === 'ok') {
    for (const a of activities.activities) {
      const d = byDay.get(klDay(new Date(a.start)));
      if (d && a.kcal !== undefined) d.burned += a.kcal;
    }
  }
  // A walk recorded by both Strava and the device would count twice; nothing reconciles them yet.
  const device = deviceActivityByDay(member, dates[0]);
  for (const [day, a] of device) {
    const d = byDay.get(day);
    if (d) d.burned += a.kcal;
  }
  const list = dates.map((date) => {
    const d = byDay.get(date) as Day;
    return { date, eaten: Math.round(d.eaten), burned: Math.round(d.burned) };
  });
  const t = list[list.length - 1];
  const budget = getBudget(member);
  return {
    budget,
    days: list,
    today: {
      ...t,
      remaining: remaining(budget, t.eaten, t.burned),
      items: entries.filter((e) => klDay(new Date(e.at)) === today),
      device: device.get(today) ?? null,
    },
    strava: activities.kind === 'ok' ? 'linked' : activities.kind === 'unlinked' ? 'unlinked' : 'unavailable',
  };
}
