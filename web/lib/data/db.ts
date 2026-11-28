import { mkdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { DatabaseSync } from 'node:sqlite';

// The app's local data (food log, Strava links): one SQLite file outside the
// repository. Mock mode uses a separate in-memory database, so mock data never
// reaches the real file.

/** Where the data lives: MOSAICO_DATA_DIR, else ~/.mosaico (never inside the repo). */
export function dataDir(): string {
  return process.env.MOSAICO_DATA_DIR?.trim() || join(homedir(), '.mosaico');
}

export type Db = InstanceType<typeof DatabaseSync>;
const g = globalThis as typeof globalThis & { __mosaicoDbs?: Map<string, Db>; __mosaicoDbClosers?: Set<() => void> };
const dbs = (g.__mosaicoDbs ??= new Map());
const closers = (g.__mosaicoDbClosers ??= new Set());

const SCHEMA = `CREATE TABLE IF NOT EXISTS food_log (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL,
  at TEXT NOT NULL,
  food TEXT NOT NULL,
  servings REAL NOT NULL,
  kcal REAL NOT NULL,
  place TEXT,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS food_log_member_at ON food_log (member, at);
CREATE TABLE IF NOT EXISTS strava_links (
  member TEXT PRIMARY KEY,
  athlete_id TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  scope TEXT NOT NULL,
  linked_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS member_settings (
  member TEXT PRIMARY KEY,
  daily_kcal INTEGER
);
CREATE TABLE IF NOT EXISTS device_activity (
  member TEXT NOT NULL,
  day TEXT NOT NULL,
  steps INTEGER NOT NULL,
  kcal REAL NOT NULL,
  distance_m INTEGER NOT NULL,
  PRIMARY KEY (member, day)
);
CREATE TABLE IF NOT EXISTS device_link (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  member TEXT NOT NULL,
  linked_at TEXT NOT NULL
);`;

function open(path: string): Db {
  let db = dbs.get(path);
  if (!db) {
    if (path !== ':memory:') mkdirSync(dataDir(), { recursive: true });
    db = new DatabaseSync(path);
    db.exec(SCHEMA);
    dbs.set(path, db);
  }
  return db;
}

export const mockMode = () => process.env.MOSAICO_MOCK === '1';
export const dataDb = (): Db => (mockMode() ? open(':memory:') : open(join(dataDir(), 'mosaico.db')));

/** Lets a module forget per-process state when the data is closed (as a restart would). */
export const onDataClose = (fn: () => void) => closers.add(fn);

/** Closes open data files, as a process restart would (used by the checks). */
export function closeDataDb() {
  for (const [path, d] of dbs) {
    d.close();
    dbs.delete(path);
  }
  for (const fn of closers) fn();
}
