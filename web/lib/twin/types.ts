// Twin state: the one picture of the ESP-Mosaico that the device screen, the
// web app and panvim all draw. The contract is in ../../../docs/contracts.md.
//
// Ownership: `environment` and `radar` are filled by the device lane and will
// change while that work is in progress. Every field inside them is optional,
// so the UI must render whatever is present and skip what is missing.

export const TWIN_VERSION = 1 as const;

export type TwinSource = 'mock' | 'device';

/** PandAI moods. The shapes behind them are described in docs/contracts.md. */
export type Mood = 'calm' | 'busy' | 'think' | 'alert' | 'focus';

export interface DeviceInfo {
  online: boolean;
  /** The member the device is linked to (their account gets its steps and scans), if any. */
  operator: string | null;
  /** True when that member is the one asking. */
  mine?: boolean;
  /** Battery charge, 0 to 100, when the fuel gauge reports it. */
  battery: number | null;
}

/** IMU-derived posture: lifted up (angkat), put down (letak), carried, or at rest. */
export type Pose = 'lifted' | 'aimed' | 'placed' | 'moving' | 'still' | 'dropped';

export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

/** Environment awareness. Owned by the device lane; every field may be absent. */
export interface EnvironmentState {
  /** PIR on the Module-Interaction board. */
  motion?: { detected: boolean };
  /** LDR on the Module-Interaction board, 0 to 100. */
  light?: { percent: number };
  /** BMI270 posture. */
  pose?: Pose;
  /** BMI270 acceleration in g. */
  accel?: Vector3;
  /** BMM150 compass heading in degrees, 0 to 359. */
  heading?: number;
  /** Not defined yet: the notebook says "surface"; its meaning is an open question. */
  surface?: string;
}

/** One nearby BLE device, from reapan's scan.json. */
export interface RadarNode {
  /** Short stable label for display. Never the raw Bluetooth address. */
  id: string;
  name?: string;
  /** Smoothed signal strength in dBm. */
  rssi: number;
  /** Drawing angle in degrees. Arbitrary: BLE gives no bearing. */
  angle: number;
  /** Newly appeared, so the UI can flare it. */
  isNew?: boolean;
  /** One of the user's own registered devices (registered in reapan). */
  owned?: boolean;
}

export interface RadarState {
  /** Ring radii in dBm, strongest first. */
  rings: readonly number[];
  nodes: RadarNode[];
  scannedAt: string | null;
}

export type VerdictKind = 'food' | 'environment';
/** For food: the item's impact on today's kcal budget. */
export type VerdictLevel = 'high' | 'medium' | 'low' | 'unknown';

export type FoodSource = 'openfoodfacts' | 'label' | 'manual' | 'photo';

/** A product as read from Open Food Facts or its label. Never claims halal or healthy. */
export interface FoodItem {
  barcode?: string;
  name: string;
  brand?: string;
  kcalPerServing?: number;
  kcalPer100g?: number;
  servingSize?: string;
  source: FoodSource;
  /** True when the kcal figure is a guess (a photo, or a dish named aloud), not read from data or a label. */
  estimate?: boolean;
  /** The estimated range for everything in a photo; kcalPerServing is then its midpoint. */
  kcalLow?: number;
  kcalHigh?: number;
}

/** The result of the last scan. Reports what the data and the label say. */
export interface Verdict {
  kind: VerdictKind;
  level: VerdictLevel;
  summary: string;
  signals: string[];
  capturedAt: string;
  /** Same-origin URL of the captured image, when there is one. */
  imageUrl?: string;
  /** Present when kind is food. */
  food?: FoodItem;
}

/** Steps and active kcal the device counted today from its motion sensor. Always an estimate. */
export interface ActivityState {
  steps: number;
  /** Active kcal above resting, from steps, height and weight. */
  kcal: number;
  distanceM: number;
  /** The device's day, YYYY-MM-DD. */
  day: string;
  walking: boolean;
  estimate: true;
}

/** What the device's own screen shows, from its state's `view` and `showing_result`. */
export interface ScreenState {
  view: 'face' | 'radar';
  /** A scan result (kcal, name, LEDs in the verdict colour) is up, for 30 s after the verdict. */
  showingResult: boolean;
}

export interface TwinState {
  version: typeof TWIN_VERSION;
  source: TwinSource;
  updatedAt: string;
  device: DeviceInfo;
  face: { mood: Mood };
  environment: EnvironmentState;
  radar: RadarState;
  verdict: Verdict | null;
  /** Present when the device reports it. */
  activity?: ActivityState;
  /** Present only when the device reports it; the mock has none. */
  screen?: ScreenState;
}

export const RADAR_RINGS: readonly number[] = [-50, -70, -90];
