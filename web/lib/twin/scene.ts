import { resolveMood, type RGB } from './face';
import type { Mood, TwinState, Vector3, VerdictLevel } from './types';

// What the 3D twin (lib/twin/three-twin.ts) should show for a twin state. Pure, so it can be
// checked without WebGL (scripts/verify-twin-scene.ts). It shows only what the state carries:
// it never infers a result from a timestamp and never guesses a compass heading.

/** The verdict colour on the six WS2812 LEDs, as the device sets it (ui.lua LEVEL_RGB). */
export const LEVEL_RGB: Record<VerdictLevel, RGB> = {
  high: [200, 30, 30],
  medium: [200, 120, 0],
  low: [20, 160, 60],
  unknown: [90, 90, 90],
};

/** The face the device shows while a result is up (ui.lua LEVEL_MOOD). */
const LEVEL_MOOD: Record<VerdictLevel, Mood> = { high: 'alert', medium: 'think', low: 'calm', unknown: 'busy' };

/**
 * How the BMI270's axes sit in the model's frame (X right, Y up the screen, Z out of the glass).
 * Mirrors Face.AXES in device/skills/mosaico_twin/scripts/lib/face.lua (screen x = sensor x,
 * screen y down = -sensor y). That file says the signs are not yet checked on the board: tilt the
 * device and fix both places together if the twin leans the wrong way.
 */
export const DEVICE_AXES = { x: { from: 'x', sign: 1 }, y: { from: 'y', sign: 1 }, z: { from: 'z', sign: 1 } } as const;

/** Readings further than this from 1 g are the device moving, not gravity, so they are ignored. */
const GRAVITY_TOLERANCE_G = 0.25;

/**
 * How long after a scan starts (verdict.capturedAt, the server's clock) its verdict can still be the
 * one on the device's screen: capture and lookup take up to about 15 s, then the device shows it for 30 s.
 * Past that, a result on the device came from somewhere else (its tap-through demo, server/talk.py,
 * another member's scan), and the twin doesn't know what it says.
 */
const RESULT_WINDOW_MS = 50_000;
const CLOCK_SKEW_MS = 5_000;

export type ScreenContent =
  | { mode: 'off' }
  | { mode: 'face'; mood: Mood; status: string }
  | { mode: 'radar'; mood: Mood }
  | { mode: 'result'; mood: Mood; big: string; name: string }
  /** The device shows a result this app didn't make: say so, show no number. */
  | { mode: 'device-result'; mood: Mood };

export interface TwinSceneTarget {
  online: boolean;
  /** Which way is up, as a unit vector in the device frame; null keeps the last good one. */
  up: Vector3 | null;
  /** Millimetres the model floats above the desk. */
  lift: number;
  aiming: boolean;
  dropped: boolean;
  screen: ScreenContent;
  /** One colour for all six LEDs, or off. */
  leds: RGB | null;
  /** The PIR sees motion. */
  motion: boolean;
  /** The LDR, 0 to 1, or null when unknown. */
  light: number | null;
  /** A short description for screen readers. */
  label: string;
}

/** The accelerometer's reading as an up vector in the model's frame, or null if it isn't gravity. */
export function gravityUp(accel: Vector3 | undefined): Vector3 | null {
  if (!accel || ![accel.x, accel.y, accel.z].every(Number.isFinite)) return null;
  const v = {
    x: DEVICE_AXES.x.sign * accel[DEVICE_AXES.x.from],
    y: DEVICE_AXES.y.sign * accel[DEVICE_AXES.y.from],
    z: DEVICE_AXES.z.sign * accel[DEVICE_AXES.z.from],
  };
  const g = Math.hypot(v.x, v.y, v.z);
  if (Math.abs(g - 1) > GRAVITY_TOLERANCE_G) return null;
  return { x: v.x / g, y: v.y / g, z: v.z / g };
}

/** Tilt from lying flat, in degrees, for the description. */
const tiltDegrees = (up: Vector3) => Math.round((Math.acos(Math.min(1, Math.max(-1, up.z))) * 180) / Math.PI);

/** True when the twin's verdict is recent enough to be the result the device is showing. */
function verdictIsOnScreen(twin: TwinState): boolean {
  const at = Date.parse(twin.verdict?.capturedAt ?? '');
  const now = Date.parse(twin.updatedAt);
  if (!Number.isFinite(at) || !Number.isFinite(now)) return false;
  return now - at >= -CLOCK_SKEW_MS && now - at <= RESULT_WINDOW_MS;
}

/** The device's idle status line (ui.lua draw): pose, steps, kcal, light. */
function statusLine(twin: TwinState): string {
  // The mock is also what /api/twin answers when the board doesn't: never dress it up as sensor readings.
  if (twin.source === 'mock') return 'Mock data: no device connected';
  const env = twin.environment ?? {};
  const pose = env.pose ?? '-';
  const steps = twin.activity ? Math.round(twin.activity.steps) : 0;
  const kcal = twin.activity ? Math.round(twin.activity.kcal) : 0;
  const light = typeof env.light?.percent === 'number' ? String(Math.round(env.light.percent)) : '-';
  return `${pose}  ${steps} steps  ~${kcal} kcal  light ${light}%`;
}

/** The result screen's two lines (ui.lua draw): kcal per serving (else per 100 g), and the name. */
function resultLines(verdict: NonNullable<TwinState['verdict']>) {
  const food = verdict.food;
  const kcal = food?.kcalPerServing ?? food?.kcalPer100g;
  const big = typeof kcal === 'number' && Number.isFinite(kcal) ? `${Math.round(kcal)} kcal` : '?';
  let name = String(food?.name ?? verdict.summary ?? '');
  if (name.length > 30) name = `${name.slice(0, 29)}.`;
  return { big, name };
}

export function twinScene(twin: TwinState): TwinSceneTarget {
  const online = twin.device?.online !== false;
  const env = twin.environment ?? {};
  const mood = resolveMood(twin.face?.mood);
  const up = gravityUp(env.accel);
  const pose = env.pose;
  const verdict = twin.verdict;
  // Only the device says whether its result screen is up; the mock and an old device don't, so no result.
  // The result's content comes from this app's last scan, so use it only while it can be the one shown.
  const deviceShowing = online && twin.screen?.showingResult === true;
  const showing = deviceShowing && verdict != null && verdictIsOnScreen(twin);
  const level: VerdictLevel = verdict && Object.hasOwn(LEVEL_RGB, verdict.level) ? verdict.level : 'unknown';

  let screen: ScreenContent;
  if (!online) screen = { mode: 'off' };
  else if (showing && verdict) screen = { mode: 'result', mood: LEVEL_MOOD[level], ...resultLines(verdict) };
  else if (deviceShowing) screen = { mode: 'device-result', mood };
  else if (twin.screen?.view === 'radar') screen = { mode: 'radar', mood };
  else screen = { mode: 'face', mood, status: statusLine(twin) };

  const lift = !online ? 0 : pose === 'lifted' || pose === 'aimed' ? 14 : pose === 'moving' ? 4 : 0;
  const light = typeof env.light?.percent === 'number' ? Math.min(1, Math.max(0, env.light.percent / 100)) : null;
  const motion = online && env.motion?.detected === true;

  const parts = [twin.source === 'mock' ? 'mock data, no device connected' : online ? 'online' : 'offline'];
  if (online) {
    parts.push(
      screen.mode === 'result'
        ? `showing ${screen.big}, ${screen.name}`
        : screen.mode === 'device-result'
          ? 'showing a result this app did not make'
          : `${mood} face`,
    );
    if (up) parts.push(tiltDegrees(up) < 10 ? 'lying flat' : `tilted ${tiltDegrees(up)} degrees`);
    if (pose) parts.push(pose);
    if (motion) parts.push('motion seen');
  }

  return {
    online,
    up,
    lift,
    aiming: online && pose === 'aimed',
    dropped: online && pose === 'dropped',
    screen,
    leds: showing ? LEVEL_RGB[level] : null,
    motion,
    light,
    label: `3D twin of the Mosaico: ${parts.join(', ')}.`,
  };
}
