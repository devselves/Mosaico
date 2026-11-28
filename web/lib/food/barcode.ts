import { NextRequest, NextResponse } from 'next/server';
import type { FoodItem } from '@/lib/twin/types';
import { mockTwinState } from '@/lib/twin/mock';

// Open Food Facts v2, with only the fields the contract names (docs/contracts.md section 7).
const OFF_URL = 'https://world.openfoodfacts.org/api/v2/product/';
const OFF_FIELDS = 'product_name,brands,nutriments,serving_size,labels_tags';
// OFF asks for a User-Agent naming the app; no personal contact details go out.
const USER_AGENT = 'Mosaico/0.1 (hackathon app; https://github.com/devselves/Mosaico)';

const HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE = 1000;
const TIMEOUT_MS = 8000;
// OFF allows 100 product reads per minute; keep headroom.
const MAX_PER_MINUTE = 90;

const BARCODE = /^\d{8,14}$/;

type Nutriments = Record<string, unknown>;
type OffProduct = {
  product_name?: unknown;
  brands?: unknown;
  serving_size?: unknown;
  nutriments?: Nutriments;
};

const num = (v: unknown): number | undefined => {
  // Number('') is 0, so a blank field would read as 0 kcal rather than unknown.
  const n = typeof v === 'string' ? (v.trim() ? Number(v) : NaN) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
};
const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;
const round1 = (n: number | undefined) => (n === undefined ? undefined : Math.round(n * 10) / 10);

/** kcal from the kcal field, else from kJ (OFF's `energy_*` fields are kJ). */
function kcal(n: Nutriments, basis: '100g' | 'serving'): number | undefined {
  const k = num(n[`energy-kcal_${basis}`]);
  if (k !== undefined) return round1(k);
  const kj = num(n[`energy-kj_${basis}`]) ?? num(n[`energy_${basis}`]);
  return kj === undefined ? undefined : round1(kj / 4.184);
}

export function toFoodItem(barcode: string, p: OffProduct): FoodItem {
  const n = p.nutriments ?? {};
  // `brands` is a comma-separated list; the first is the label brand.
  const brand = text(p.brands)?.split(',')[0].trim() || undefined;
  return {
    barcode,
    name: text(p.product_name) ?? brand ?? `Product ${barcode}`,
    brand,
    kcalPerServing: kcal(n, 'serving'),
    kcalPer100g: kcal(n, '100g'),
    servingSize: text(p.serving_size),
    source: 'openfoodfacts',
  };
}

type Deps = {
  fetchImpl?: typeof fetch;
  now?: () => number;
  maxPerMinute?: number;
};

type Cached = { item: FoodItem | null; expires: number };

export type LookupResult =
  | { kind: 'found'; item: FoodItem; cache: 'miss' | 'hit' | 'mock' }
  | { kind: 'unknown'; cache: 'miss' | 'hit' | 'mock' }
  | { kind: 'invalid' }
  | { kind: 'busy'; retryAfter: number }
  | { kind: 'error' };

/**
 * The lookup itself, shared by the route and the scan pipeline (#32):
 * validation, mock mode, the cache and the per-minute limit.
 */
export function createBarcodeLookup({ fetchImpl = fetch, now = Date.now, maxPerMinute = MAX_PER_MINUTE }: Deps = {}) {
  // ponytail: in-memory, per server process; it empties on restart. Move to the
  // food-log store (#25) if lookups need to survive restarts.
  const cache = new Map<string, Cached>();
  const calls: number[] = [];

  const remember = (code: string, item: FoodItem | null) => {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
    cache.set(code, { item, expires: now() + (item ? HIT_TTL_MS : MISS_TTL_MS) });
  };

  return async function lookup(code: string): Promise<LookupResult> {
    if (!BARCODE.test(code)) return { kind: 'invalid' };

    // Mock mode makes no network calls (docs/contracts.md section 10): only the mock product exists.
    if (process.env.MOSAICO_MOCK === '1') {
      const mock = mockTwinState().verdict?.food;
      return mock?.barcode === code ? { kind: 'found', item: mock, cache: 'mock' } : { kind: 'unknown', cache: 'mock' };
    }

    const hit = cache.get(code);
    if (hit && hit.expires > now()) {
      return hit.item ? { kind: 'found', item: hit.item, cache: 'hit' } : { kind: 'unknown', cache: 'hit' };
    }

    const t = now();
    while (calls.length && t - calls[0] >= 60_000) calls.shift();
    if (calls.length >= maxPerMinute) {
      return { kind: 'busy', retryAfter: Math.max(1, Math.ceil((60_000 - (t - calls[0])) / 1000)) };
    }
    calls.push(t);

    try {
      const res = await fetchImpl(`${OFF_URL}${code}?fields=${OFF_FIELDS}`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
      // OFF answers an unknown product with 404 and `status: 0`.
      if (res.status === 404) {
        remember(code, null);
        return { kind: 'unknown', cache: 'miss' };
      }
      if (res.status === 429) return { kind: 'busy', retryAfter: Number(res.headers.get('retry-after')) || 60 };
      if (!res.ok) throw new Error(`Open Food Facts ${res.status}`);
      const body = (await res.json()) as { status?: number; product?: OffProduct };
      if (body.status !== 1 || !body.product) {
        remember(code, null);
        return { kind: 'unknown', cache: 'miss' };
      }
      const item = toFoodItem(code, body.product);
      remember(code, item);
      return { kind: 'found', item, cache: 'miss' };
    } catch (error) {
      console.error('Barcode lookup failed:', error instanceof Error ? error.message : error);
      return { kind: 'error' };
    }
  };
}

export function createBarcodeHandler(deps: Deps = {}) {
  const lookup = createBarcodeLookup(deps);
  const reply = (body: unknown, status: number, cacheState: string, extra: Record<string, string> = {}) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Cache': cacheState, ...extra } });

  return async function GET(_request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
    const { code } = await params;
    const r = await lookup(code);
    switch (r.kind) {
      case 'invalid':
        return reply({ error: 'A barcode is 8 to 14 digits.' }, 400, 'none');
      case 'found':
        return reply(r.item, 200, r.cache);
      case 'unknown':
        return reply({ error: `No product found for barcode ${code}.` }, 404, r.cache);
      case 'busy':
        return reply({ error: 'Product lookups are busy. Try again shortly.' }, 503, 'none', {
          'Retry-After': String(r.retryAfter),
        });
      default:
        return reply({ error: 'Could not reach the product database. Try again.' }, 502, 'none');
    }
  };
}
