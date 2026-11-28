import { randomBytes } from 'crypto';
import { mkdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { DatabaseSync } from 'node:sqlite';
import type { FoodItem, FoodSource } from '@/lib/twin/types';

// The food log (docs/contracts.md section 6): one entry per scanned or added
// item, per member, in a SQLite file outside the repository. Members are keyed
// by their devself name, and every read and write is scoped to one member.

export type Place = { name: string; lat?: number; lng?: number };
export type FoodLogEntry = {
  id: string;
  memberId: string;
  at: string;
  food: FoodItem;
  servings: number;
  kcal: number;
  place?: Place;
  source: 'device' | 'manual';
};

const SOURCES: readonly FoodSource[] = ['openfoodfacts', 'label', 'manual'];
const MAX_LIST = 500;

/** Where the real log lives: MOSAICO_DATA_DIR, else ~/.mosaico (never inside the repo). */
export function dataDir(): string {
  return process.env.MOSAICO_DATA_DIR?.trim() || join(homedir(), '.mosaico');
}

type Db = InstanceType<typeof DatabaseSync>;
const g = globalThis as typeof globalThis & { __mosaicoFoodDb?: Map<string, Db>; __mosaicoMockSeeded?: Set<string> };
const dbs = (g.__mosaicoFoodDb ??= new Map());
const seeded = (g.__mosaicoMockSeeded ??= new Set());

function open(path: string): Db {
  let db = dbs.get(path);
  if (!db) {
    if (path !== ':memory:') mkdirSync(dataDir(), { recursive: true });
    db = new DatabaseSync(path);
    db.exec(`CREATE TABLE IF NOT EXISTS food_log (
      id TEXT PRIMARY KEY,
      member TEXT NOT NULL,
      at TEXT NOT NULL,
      food TEXT NOT NULL,
      servings REAL NOT NULL,
      kcal REAL NOT NULL,
      place TEXT,
      source TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS food_log_member_at ON food_log (member, at);`);
    dbs.set(path, db);
  }
  return db;
}

/** Mock mode keeps its own in-memory log, so mock entries never reach the real file. */
const mockMode = () => process.env.MOSAICO_MOCK === '1';
const db = () => (mockMode() ? open(':memory:') : open(join(dataDir(), 'food.db')));

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** A FoodItem from untrusted input, or null. Only the contract's fields survive. */
export function cleanFood(v: unknown): FoodItem | null {
  const f = v as Record<string, unknown> | null;
  const name = text(f?.name, 200);
  const source = f?.source as FoodSource;
  if (!f || !name || !SOURCES.includes(source)) return null;
  const num = (x: unknown) => (isNum(x) && x >= 0 ? x : undefined);
  const barcode = typeof f.barcode === 'string' && /^\d{8,14}$/.test(f.barcode) ? f.barcode : undefined;
  return {
    name,
    source,
    ...(barcode ? { barcode } : {}),
    ...(text(f.brand, 120) ? { brand: text(f.brand, 120) } : {}),
    ...(num(f.kcalPerServing) !== undefined ? { kcalPerServing: num(f.kcalPerServing) } : {}),
    ...(num(f.kcalPer100g) !== undefined ? { kcalPer100g: num(f.kcalPer100g) } : {}),
    ...(text(f.servingSize, 40) ? { servingSize: text(f.servingSize, 40) } : {}),
  };
}

function cleanPlace(v: unknown): Place | undefined {
  const p = v as Record<string, unknown> | null;
  const name = text(p?.name, 160);
  if (!p || !name) return undefined;
  const lat = isNum(p.lat) && Math.abs(p.lat) <= 90 ? p.lat : undefined;
  const lng = isNum(p.lng) && Math.abs(p.lng) <= 180 ? p.lng : undefined;
  return { name, ...(lat !== undefined && lng !== undefined ? { lat, lng } : {}) };
}

export type NewEntryInput = { food?: unknown; servings?: unknown; kcal?: unknown; at?: unknown; place?: unknown; source?: unknown };

/** Checks an entry from a request. Returns the entry fields or an error message. */
export function parseEntry(input: NewEntryInput, now = new Date()): Omit<FoodLogEntry, 'id' | 'memberId'> | string {
  const food = cleanFood(input.food);
  if (!food) return 'food needs a name and a source (openfoodfacts, label or manual).';
  const servings = input.servings === undefined ? 1 : input.servings;
  if (!isNum(servings) || servings <= 0 || servings > 50) return 'servings must be a number above 0 (at most 50).';
  let kcal: number | undefined;
  if (input.kcal !== undefined) {
    if (!isNum(input.kcal) || input.kcal < 0 || input.kcal > 20000) return 'kcal must be a number from 0 to 20000.';
    kcal = input.kcal;
  } else if (food.kcalPerServing !== undefined) {
    kcal = servings * food.kcalPerServing;
  }
  if (kcal === undefined) return 'kcal is unknown: give kcal, or food.kcalPerServing.';
  let at = now.toISOString();
  if (input.at !== undefined) {
    const d = typeof input.at === 'string' ? new Date(input.at) : null;
    if (!d || Number.isNaN(d.getTime())) return 'at must be an ISO date and time.';
    at = d.toISOString();
  }
  const source = input.source === undefined ? 'manual' : input.source;
  if (source !== 'device' && source !== 'manual') return 'source must be device or manual.';
  const place = cleanPlace(input.place);
  return { at, food, servings, kcal: Math.round(kcal * 10) / 10, source, ...(place ? { place } : {}) };
}

type Row = { id: string; member: string; at: string; food: string; servings: number; kcal: number; place: string | null; source: string };
const toEntry = (r: Row): FoodLogEntry => ({
  id: r.id,
  memberId: r.member,
  at: r.at,
  food: JSON.parse(r.food) as FoodItem,
  servings: r.servings,
  kcal: r.kcal,
  ...(r.place ? { place: JSON.parse(r.place) as Place } : {}),
  source: r.source === 'device' ? 'device' : 'manual',
});

export function addEntry(memberId: string, fields: Omit<FoodLogEntry, 'id' | 'memberId'>): FoodLogEntry {
  const entry: FoodLogEntry = { id: `f_${randomBytes(9).toString('base64url')}`, memberId, ...fields };
  db()
    .prepare('INSERT INTO food_log (id, member, at, food, servings, kcal, place, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(entry.id, memberId, entry.at, JSON.stringify(entry.food), entry.servings, entry.kcal, entry.place ? JSON.stringify(entry.place) : null, entry.source);
  return entry;
}

/** The member's entries since `from`, newest first. Never another member's. */
export function listEntries(memberId: string, from: Date): FoodLogEntry[] {
  if (mockMode()) seedMockWeek(memberId);
  const rows = db()
    .prepare('SELECT id, member, at, food, servings, kcal, place, source FROM food_log WHERE member = ? AND at >= ? ORDER BY at DESC LIMIT ?')
    .all(memberId, from.toISOString(), MAX_LIST) as Row[];
  return rows.map(toEntry);
}

const MOCK_FOODS: FoodItem[] = [
  { name: 'Nasi lemak', kcalPerServing: 644, servingSize: '1 plate', source: 'manual' },
  { name: 'Chocolate malt drink 3-in-1', brand: 'Example', kcalPerServing: 120, kcalPer100g: 430, servingSize: '28 g', barcode: '0000000000000', source: 'openfoodfacts' },
  { name: 'Roti canai', kcalPerServing: 301, servingSize: '1 piece', source: 'manual' },
  { name: 'Banana', kcalPerServing: 105, servingSize: '1 medium', source: 'label' },
  { name: 'Chicken rice', kcalPerServing: 607, servingSize: '1 plate', source: 'manual' },
];
const MOCK_PLACES: Place[] = [
  { name: 'Grocer, Jalan Example', lat: 3.139, lng: 101.687 },
  { name: 'Mamak corner', lat: 3.147, lng: 101.695 },
];

/** A week of plausible meals for this member, once per process (mock mode only). */
function seedMockWeek(memberId: string, now = new Date()) {
  if (seeded.has(memberId)) return;
  seeded.add(memberId);
  for (let day = 6; day >= 0; day--) {
    for (const [hour, i] of [[8, day % 5], [13, (day + 2) % 5], [20, (day + 4) % 5]] as const) {
      const at = new Date(now.getTime() - day * 86_400_000);
      at.setHours(hour, 15, 0, 0);
      if (at > now) continue;
      const food = MOCK_FOODS[i];
      addEntry(memberId, {
        at: at.toISOString(),
        food,
        servings: 1,
        kcal: food.kcalPerServing ?? 0,
        source: food.source === 'openfoodfacts' ? 'device' : 'manual',
        place: MOCK_PLACES[(day + hour) % 2],
      });
    }
  }
}

/** Closes open log files, as a process restart would (used by the checks). */
export function closeFoodLog() {
  for (const [path, d] of dbs) {
    d.close();
    dbs.delete(path);
  }
  seeded.clear();
}
