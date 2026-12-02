import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RADAR_RINGS, type RadarNode, type RadarState } from './types';

// The live radar, from the file `device/tools/radar_feed.py --out` keeps up to date (docs/radar.md). Off unless
// MOSAICO_RADAR_FILE names that file. Only the device's twin uses it, so mock data never mixes with it.

/** Older than this, the feed or the scanner has stopped. The feed writes every 2 s and allows the scan 5 s. */
export const RADAR_STALE_MS = 15_000;
const MAX_NODES = 24;
const MAX_NAME = 40;
// The feed's own label shape ("n" and four hex digits). Anything else, such as a Bluetooth address, is dropped.
const LABEL = /^n[0-9a-f]{4}$/;

export const radarConfigured = () => Boolean(process.env.MOSAICO_RADAR_FILE?.trim());

const empty = (): RadarState => ({ rings: RADAR_RINGS, nodes: [], scannedAt: null });

function radarPath(value = process.env.MOSAICO_RADAR_FILE): string | null {
  const path = value?.trim();
  if (!path) return null;
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function node(raw: unknown): RadarNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const n = raw as Record<string, unknown>;
  if (typeof n.id !== 'string' || !LABEL.test(n.id)) return null;
  if (!finite(n.rssi) || n.rssi < -127 || n.rssi > 20 || !finite(n.angle)) return null;
  const out: RadarNode = { id: n.id, rssi: Math.round(n.rssi), angle: ((n.angle % 360) + 360) % 360 };
  const name = typeof n.name === 'string' ? n.name.trim().slice(0, MAX_NAME) : '';
  if (name) out.name = name;
  if (n.owned === true) out.owned = true;
  if (n.isNew === true) out.isNew = true;
  return out;
}

/** A RadarState from the feed's JSON, or an empty one when it is malformed or stale. */
export function parseRadarFeed(raw: unknown, nowMs: number): RadarState {
  if (!raw || typeof raw !== 'object') return empty();
  const { rings, nodes, scannedAt } = raw as Record<string, unknown>;
  const at = typeof scannedAt === 'string' ? Date.parse(scannedAt) : Number.NaN;
  if (!Number.isFinite(at) || Math.abs(nowMs - at) > RADAR_STALE_MS || !Array.isArray(nodes)) return empty();
  const validRings = Array.isArray(rings) && rings.length > 0 && rings.length <= 5 && rings.every(finite);
  return {
    rings: validRings ? (rings as number[]) : RADAR_RINGS,
    nodes: nodes.map(node).filter((n): n is RadarNode => n !== null).slice(0, MAX_NODES),
    scannedAt: new Date(at).toISOString(),
  };
}

/** The live radar for the device's twin; empty when the feed is off, missing, malformed or stale. */
export function readRadarFeed(
  nowMs = Date.now(),
  path = radarPath(),
  read: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): RadarState {
  if (!path) return empty();
  try {
    return parseRadarFeed(JSON.parse(read(path)), nowMs);
  } catch {
    return empty();
  }
}
