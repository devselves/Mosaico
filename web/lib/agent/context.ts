import type { ActivitiesResult } from '@/lib/strava/activities';
import { buildProgress, klDay } from '@/lib/diet/progress';
import { listEntries } from '@/lib/food/log';
import { lastScan } from '@/lib/scan/pipeline';

// What the voice agent knows about the person it is talking to: only this
// member's own data, as short text. No coordinates and no images (contract
// section 7): place names and totals only.

const DAY_MS = 86_400_000;

export function buildMemberContext(member: string, now: Date, activities: ActivitiesResult): string {
  const p = buildProgress(member, 7, now, activities);
  const lines: string[] = [`Name: ${member}. Today is ${klDay(now)} (Kuala Lumpur).`];

  lines.push(
    p.budget === null
      ? `No daily kcal budget is set. Eaten today: ${p.today.eaten} kcal.`
      : `Daily budget ${p.budget} kcal. Eaten today ${p.today.eaten}, burned ${p.today.burned}, remaining ${p.today.remaining}.`,
  );
  if (p.today.device) {
    lines.push(
      `The device counted ${p.today.device.steps} steps today, about ${Math.round(p.today.device.kcal)} kcal burned walking (an estimate, already in "burned").`,
    );
  }
  lines.push(
    p.today.items.length
      ? `Today's food log, newest first: ${p.today.items.map((e) => `${e.food.name} (${Math.round(e.kcal)} kcal)`).join('; ')}.`
      : 'Nothing is logged today yet.',
  );
  lines.push(`Last 7 days, eaten/burned kcal: ${p.days.map((d) => `${d.date.slice(5)} ${d.eaten}/${d.burned}`).join(', ')}.`);

  // Habits over 30 days: what they have most often, and where.
  const month = listEntries(member, new Date(now.getTime() - 30 * DAY_MS));
  const count = (keys: (string | undefined)[]) => {
    const m = new Map<string, number>();
    for (const k of keys) if (k) m.set(k, (m.get(k) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  };
  const foods = count(month.map((e) => e.food.name));
  const places = count(month.map((e) => e.place?.name));
  if (foods.length) lines.push(`Most logged in 30 days: ${foods.map(([n, c]) => `${n} x${c}`).join(', ')}.`);
  if (places.length) lines.push(`Places they buy food: ${places.map(([n, c]) => `${n} x${c}`).join(', ')}.`);

  if (activities.kind === 'ok') {
    const week = activities.activities.filter((a) => now.getTime() - new Date(a.start).getTime() < 7 * DAY_MS);
    lines.push(
      week.length
        ? `Strava, last 7 days: ${week.length} activities, ${Math.round(week.reduce((s, a) => s + (a.kcal ?? 0), 0))} kcal burned.`
        : 'Strava is linked; no activity in the last 7 days.',
    );
  } else {
    lines.push(activities.kind === 'unlinked' ? 'Strava is not linked, so burned kcal come only from the device step count.' : 'Strava data is unavailable right now.');
  }

  const scan = lastScan(member);
  if (scan) lines.push(`Last thing the device scanned: ${scan.summary}`);
  return lines.join('\n');
}
