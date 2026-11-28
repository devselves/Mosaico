import { RADAR_RINGS, TWIN_VERSION, type TwinState } from './types';

// A fixed, plausible twin state so the web app can be built without the
// device, the hotspot or the radar scanner. Every value here is made up.

export function mockTwinState(now: Date = new Date()): TwinState {
  const iso = now.toISOString();
  return {
    version: TWIN_VERSION,
    source: 'mock',
    updatedAt: iso,
    device: { online: true, operator: null, battery: 78 },
    face: { mood: 'calm' },
    environment: {
      motion: { detected: false },
      light: { percent: 52 },
      pose: 'still',
      accel: { x: 0.01, y: -0.02, z: 1.0 },
      heading: 135,
    },
    radar: {
      rings: RADAR_RINGS,
      scannedAt: iso,
      nodes: [
        { id: 'n1', name: 'My headphones', rssi: -48, angle: 30, owned: true },
        { id: 'n2', rssi: -63, angle: 140 },
        { id: 'n3', name: 'Unknown tag', rssi: -71, angle: 250, isNew: true },
        { id: 'n4', rssi: -86, angle: 320 },
      ],
    },
    verdict: {
      kind: 'scam',
      level: 'high',
      summary: 'Message asks for an urgent bank transfer from an unknown sender.',
      signals: ['urgency', 'payment request', 'sender not in contacts', 'link domain does not match the bank'],
      capturedAt: iso,
    },
  };
}
