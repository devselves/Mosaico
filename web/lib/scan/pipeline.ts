import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/auth/session';
import { deviceBase } from '@/lib/device/client';
import { createBarcodeLookup } from '@/lib/food/barcode';
import { buildProgress } from '@/lib/diet/progress';
import { addEntry, type FoodLogEntry } from '@/lib/food/log';
import { createActivitySource } from '@/lib/strava/activities';
import { mockTwinState } from '@/lib/twin/mock';
import type { FoodItem, Verdict, VerdictLevel } from '@/lib/twin/types';

// The scan (#32): the device's camera captures the product, the local
// processor on the Mac reads its barcode or nutrition label, the barcode is
// looked up, the item goes in the member's food log, and the result is shown
// on the device and the twin. Contract sections 4, 6 and 7.

const CAPTURE_TIMEOUT_MS = 10_000;
const PROCESSOR_TIMEOUT_MS = 20_000;
const VERDICT_TIMEOUT_MS = 2000;
const BARCODE = /^\d{8,14}$/;
// One device, possibly several command-centre tabs: a lift is seen by every
// open tab, so only one scan runs at a time, then a short cooldown.
const COOLDOWN_MS = 5000;

type ProcessorReading = {
  barcodes?: { payload?: unknown }[];
  nutrition?: { read?: unknown; kcalPerServing?: unknown; kcalPer100g?: unknown; servingSize?: unknown };
};

const g = globalThis as typeof globalThis & { __mosaicoLastScan?: Map<string, Verdict> };
const lastScans = (g.__mosaicoLastScan ??= new Map());
/** The member's last scan, for the twin. In memory: a restart forgets it (the log keeps the entry). */
export const lastScan = (memberId: string) => lastScans.get(memberId) ?? null;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Midnight today in Asia/Kuala_Lumpur (UTC+8, no daylight saving), where daily totals are counted. */
export function startOfKlDay(now: Date): Date {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(now);
  return new Date(`${day}T00:00:00+08:00`);
}

/** A FoodItem from the processor's label reading, or null. Numbers only: never "healthy" or "halal". */
export function fromLabel(reading: ProcessorReading): FoodItem | null {
  const n = reading.nutrition;
  if (!n || n.read !== 'label') return null;
  const perServing = isNum(n.kcalPerServing) ? n.kcalPerServing : undefined;
  const per100g = isNum(n.kcalPer100g) ? n.kcalPer100g : undefined;
  if (perServing === undefined && per100g === undefined) return null;
  return {
    name: 'Labelled product',
    source: 'label',
    ...(perServing !== undefined ? { kcalPerServing: perServing } : {}),
    ...(per100g !== undefined ? { kcalPer100g: per100g } : {}),
    ...(typeof n.servingSize === 'string' && n.servingSize.trim() ? { servingSize: n.servingSize.trim().slice(0, 40) } : {}),
  };
}

/**
 * Impact on today's budget (contract section 1): the item's share of what was
 * left before it. Unknown without a budget or a kcal figure.
 */
export function budgetImpact(kcal: number | undefined, remainingBefore: number | null): { level: VerdictLevel; share?: number } {
  if (kcal === undefined || remainingBefore === null) return { level: 'unknown' };
  if (remainingBefore <= 0) return { level: 'high' };
  const share = kcal / remainingBefore;
  return { level: share >= 0.25 ? 'high' : share >= 0.1 ? 'medium' : 'low', share };
}

/** The scan result in the twin's Verdict shape (contract section 1). */
export function toVerdict(
  item: FoodItem | null,
  todayKcal: number,
  logged: boolean,
  capturedAt: string,
  imageUrl?: string,
  remainingBefore: number | null = null,
): Verdict {
  const impact = budgetImpact(item?.kcalPerServing, remainingBefore);
  const base = { kind: 'food' as const, level: impact.level, capturedAt, ...(imageUrl ? { imageUrl } : {}) };
  if (!item) {
    return { ...base, summary: "Couldn't read a barcode or a nutrition label.", signals: [`today so far: ${Math.round(todayKcal)} kcal`] };
  }
  const signals: string[] = [];
  if (item.kcalPerServing !== undefined) signals.push(`${Math.round(item.kcalPerServing)} kcal per serving`);
  if (item.kcalPer100g !== undefined) signals.push(`${Math.round(item.kcalPer100g)} kcal per 100 g`);
  if (impact.share !== undefined) signals.push(`${Math.round(impact.share * 100)}% of today's remaining budget`);
  else if (impact.level === 'high' && remainingBefore !== null) signals.push("today's budget was already used");
  signals.push(`today so far: ${Math.round(todayKcal)} kcal`);
  if (!logged) signals.push('not logged: no kcal per serving');
  const amount =
    item.kcalPerServing !== undefined
      ? `${Math.round(item.kcalPerServing)} kcal per serving`
      : item.kcalPer100g !== undefined
        ? `${Math.round(item.kcalPer100g)} kcal per 100 g`
        : 'kcal unknown';
  return { ...base, summary: `${item.name}: ${amount}.`, signals, food: item };
}

type Deps = { fetchImpl?: typeof fetch; now?: () => Date };

export function createScanHandler({ fetchImpl = fetch, now = () => new Date() }: Deps = {}) {
  const lookup = createBarcodeLookup({ fetchImpl });
  const activitiesFor = createActivitySource({ fetchImpl });
  let busyUntil = 0; // ms; Infinity while a scan runs
  const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

  /** Capture on the device, then read the image on the Mac's processor. */
  async function captureAndRead(base: string, processor: string, token: string): Promise<ProcessorReading | string> {
    const capture = await fetchImpl(`${base}/api/lua/twin/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(CAPTURE_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!capture.ok) return "The device couldn't take a photo.";
    const image = await fetchImpl(`${base}/files/captures/latest.jpg`, {
      signal: AbortSignal.timeout(CAPTURE_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!image.ok) return "The device's photo couldn't be fetched.";
    const read = await fetchImpl(`${processor}/v1/image`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'image/jpeg' },
      body: await image.arrayBuffer(),
      signal: AbortSignal.timeout(PROCESSOR_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!read.ok) return `The processor couldn't read the photo (${read.status}).`;
    return (await read.json()) as ProcessorReading;
  }

  return async function POST(request: Request) {
    const session = requireSession(request);
    if (session instanceof NextResponse) return session;

    const mock = process.env.MOSAICO_MOCK === '1';
    const base = deviceBase();
    const processor = process.env.PROCESSOR_URL?.trim().replace(/\/+$/, '');
    const token = process.env.PROCESSOR_TOKEN?.trim();
    if (!mock && (!base || !processor || !token)) {
      return json({ error: "Scanning isn't set up: it needs DEVICE_BASE_URL, PROCESSOR_URL and PROCESSOR_TOKEN." }, 503);
    }

    const t = now();
    if (t.getTime() < busyUntil) {
      return json({ error: 'A scan is already running. Try again in a moment.' }, 409);
    }
    busyUntil = Infinity;
    try {
      return await runScan(session.name, t, mock, base, processor, token);
    } finally {
      busyUntil = now().getTime() + COOLDOWN_MS;
    }
  };

  async function runScan(member: string, t: Date, mock: boolean, base: string | null, processor?: string, token?: string) {
    let item: FoodItem | null = null;
    try {
      if (mock) {
        item = mockTwinState(t).verdict?.food ?? null;
      } else {
        const reading = await captureAndRead(base as string, processor as string, token as string);
        if (typeof reading === 'string') return json({ error: reading }, 502);
        const code = (reading.barcodes ?? [])
          .map((b) => (typeof b.payload === 'string' ? b.payload.trim() : ''))
          .find((p) => BARCODE.test(p));
        if (code) {
          const found = await lookup(code);
          if (found.kind === 'found') item = found.item;
        }
        item ??= fromLabel(reading);
      }
    } catch (error) {
      console.error('Scan failed:', error instanceof Error ? error.message : error);
      return json({ error: "The scan didn't finish. Try again." }, 502);
    }

    let entry: FoodLogEntry | undefined;
    if (item?.kcalPerServing !== undefined) {
      entry = addEntry(member, { at: t.toISOString(), food: item, servings: 1, kcal: item.kcalPerServing, source: 'device' });
    }
    const progress = buildProgress(member, 7, t, await activitiesFor(member));
    // What was left before this item: the remaining figure already counts it.
    const remainingBefore = progress.today.remaining === null ? null : progress.today.remaining + (entry?.kcal ?? 0);
    const verdict = toVerdict(item, progress.today.eaten, Boolean(entry), t.toISOString(), mock ? undefined : '/api/device/capture/latest', remainingBefore);
    lastScans.set(member, verdict);

    if (!mock) {
      // Best effort: the scan is logged and on the twin even if the device misses it.
      await fetchImpl(`${base}/api/lua/twin/verdict`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(verdict),
        signal: AbortSignal.timeout(VERDICT_TIMEOUT_MS),
        cache: 'no-store',
      }).catch(() => undefined);
    }
    return json({ verdict, ...(entry ? { entry } : {}) });
  }
}
