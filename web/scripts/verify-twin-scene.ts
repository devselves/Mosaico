// Checks for the 3D twin's state mapping (lib/twin/scene.ts) and the device fields it relies on
// (normalizeDeviceState's `screen`). Run: node --import tsx scripts/verify-twin-scene.ts
import type { TwinState } from '../lib/twin/types';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main() {
  const { twinScene, gravityUp, LEVEL_RGB } = await import('../lib/twin/scene');
  const { mockTwinState } = await import('../lib/twin/mock');
  const { normalizeDeviceState } = await import('../lib/device/client');

  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  const base = (): TwinState => mockTwinState(new Date('2026-11-28T04:00:00Z'));

  // The mock carries a verdict but no screen state: the face, never an invented result.
  const mock = twinScene(base());
  assert(mock.online && mock.screen.mode === 'face', 'the mock shows the face');
  assert(mock.leds === null, 'no result, no LEDs');
  // The mock is also /api/twin's answer when the board is unreachable: say so, never show it as readings.
  assert(mock.screen.mode === 'face' && mock.screen.status === 'Mock data: no device connected', 'the mock says it is mock');
  assert(mock.label.includes('mock data'), 'the description says it is mock data');
  assert(mock.up !== null && mock.up.z > 0.99, 'the mock lies flat');
  const live = base();
  live.source = 'device';
  live.activity = { steps: 1234.4, kcal: 56.6, distanceM: 900, day: '2026-11-28', walking: false, estimate: true };
  const lv = twinScene(live);
  assert(lv.screen.mode === 'face' && lv.screen.status === 'still  1234 steps  ~57 kcal  light 52%', 'the status line matches the device');
  assert(lv.label.includes('lying flat'), 'the description says it lies flat');

  // Gravity: only readings near 1 g count, mapped through DEVICE_AXES and normalised.
  const tilted = gravityUp({ x: 0, y: 0.5, z: 0.866 });
  assert(tilted && near(tilted.y, 0.5) && near(Math.hypot(tilted.x, tilted.y, tilted.z), 1), 'a tilt is a unit vector');
  assert(gravityUp({ x: 0, y: 0, z: 2.1 }) === null, 'a shake is not gravity');
  assert(gravityUp({ x: 0, y: 0, z: 0.2 }) === null, 'free fall is not gravity');
  assert(gravityUp(undefined) === null, 'no reading, no tilt');
  assert(gravityUp({ x: Number.NaN, y: 0, z: 1 }) === null, 'a bad number is ignored');

  // The device's result screen: kcal, name, the verdict colour on the LEDs and the level's face.
  const result = base();
  result.source = 'device';
  result.screen = { view: 'face', showingResult: true };
  result.verdict = { ...result.verdict!, level: 'high' };
  const r = twinScene(result);
  assert(r.screen.mode === 'result' && r.screen.big === '120 kcal', 'the result shows kcal per serving');
  assert(r.screen.mode === 'result' && r.screen.mood === 'alert', 'a high-impact item shows the alert face');
  assert(r.leds === LEVEL_RGB.high, 'the LEDs take the verdict colour');
  const long = base();
  long.screen = { view: 'face', showingResult: true };
  long.verdict = { ...long.verdict!, food: { name: 'A very long product name that runs past thirty characters', source: 'label' } };
  const lr = twinScene(long);
  assert(lr.screen.mode === 'result' && lr.screen.name.length === 30 && lr.screen.big === '?', 'long names are cut like the device');

  // A result on the device that this app didn't make (no verdict, or one too old to be on screen):
  // say so, with no number, no name and no verdict colour.
  const noVerdict = base();
  noVerdict.screen = { view: 'face', showingResult: true };
  noVerdict.verdict = null;
  const nv = twinScene(noVerdict);
  assert(nv.screen.mode === 'device-result' && nv.leds === null, 'no verdict: a result on the device, unknown');
  const stale = base();
  stale.screen = { view: 'face', showingResult: true };
  stale.verdict = { ...stale.verdict!, capturedAt: new Date(Date.parse(stale.updatedAt) - 5 * 60_000).toISOString() };
  const st = twinScene(stale);
  assert(st.screen.mode === 'device-result' && st.leds === null, 'an old scan is not what the device shows');
  const fresh = base();
  fresh.screen = { view: 'face', showingResult: true };
  fresh.verdict = { ...fresh.verdict!, capturedAt: new Date(Date.parse(fresh.updatedAt) - 40_000).toISOString() };
  assert(twinScene(fresh).screen.mode === 'result', 'a scan 40 s ago is still on the device');
  const notShowing = base();
  notShowing.screen = { view: 'face', showingResult: false };
  assert(twinScene(notShowing).screen.mode === 'face' && twinScene(notShowing).leds === null, 'a recent scan the device stopped showing is gone');
  const radar = base();
  radar.screen = { view: 'radar', showingResult: false };
  assert(twinScene(radar).screen.mode === 'radar', 'the radar view');

  // Offline: screen off, LEDs off, nothing moving.
  const off = base();
  off.device = { ...off.device, online: false };
  off.screen = { view: 'face', showingResult: true };
  off.environment = { ...off.environment, motion: { detected: true }, pose: 'lifted' };
  const o = twinScene(off);
  assert(o.screen.mode === 'off' && o.leds === null && !o.motion && o.lift === 0, 'offline is dark and still');

  // Pose and sensors.
  const lifted = base();
  lifted.environment = { ...lifted.environment, pose: 'aimed', motion: { detected: true }, light: { percent: 130 } };
  const l = twinScene(lifted);
  assert(l.lift > 0 && l.aiming && l.motion && l.light === 1, 'aimed lifts, motion glows, light is clamped');
  const dropped = base();
  dropped.environment = { ...dropped.environment, pose: 'dropped' };
  assert(twinScene(dropped).dropped, 'a drop is reported');
  const unknownMood = base();
  unknownMood.face = { mood: 'constructor' as never };
  const um = twinScene(unknownMood);
  assert(um.screen.mode === 'face' && um.screen.mood === 'calm', 'an unknown mood is calm');

  // The device's screen fields pass through the normaliser, and only with the right types.
  const withScreen = normalizeDeviceState({ device: {}, face: { mood: 'calm' }, environment: {}, view: 'radar', showing_result: true });
  assert(withScreen?.screen?.view === 'radar' && withScreen.screen.showingResult === true, 'view and showing_result pass through');
  const partial = normalizeDeviceState({ environment: {}, showing_result: false });
  assert(partial?.screen?.view === 'face' && partial.screen.showingResult === false, 'a missing view is the face');
  const bad = normalizeDeviceState({ environment: {}, view: 'disco', showing_result: 'yes' });
  assert(bad !== null && bad.screen === undefined, 'wrong types are dropped');

  console.log('twin scene checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
