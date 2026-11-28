'use client';

import { useEffect, useRef } from 'react';
import { readEvents, type VoiceCursor } from '@/lib/device/voice';

// Aim the device at a product and it's scanned (#32): while the command centre is
// open, an `aimed` event (lifted, then held steady towards something) asks the
// server to scan. A bare `lifted` fired on any bump, which made scans look random. The device can't
// call the server itself (contract section 4).

const POLL_MS = 1000;
const PING_RETRY_MS = 5000;

export function useScanOnLift(scan: () => Promise<void>) {
  const scanRef = useRef(scan);
  useEffect(() => {
    scanRef.current = scan;
  }, [scan]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor: VoiceCursor | null = null;
    let busy = false;

    async function poll() {
      try {
        const res = await fetch(`/api/device/state${cursor ? `?since=${cursor.seq}` : ''}`, { cache: 'no-store' });
        if (res.ok) {
          const next = readEvents(await res.json(), cursor);
          cursor = next.cursor;
          // Several aims between polls make one scan; one is still running, skip.
          if (!busy && next.events.some((e) => e.type === 'aimed')) {
            busy = true;
            void scanRef.current().finally(() => {
              busy = false;
            });
          }
        }
      } catch {
        // The device may be off the network for a moment.
      } finally {
        if (!stopped) timer = setTimeout(poll, POLL_MS);
      }
    }

    // Only with a real device: mock mode answers `mock: true` (use Scan now there).
    async function ping() {
      try {
        const res = await fetch('/api/device/ping', { cache: 'no-store' });
        if (res.ok) {
          if (!((await res.json()) as { mock?: boolean }).mock && !stopped) void poll();
          return;
        }
      } catch {
        // Unreachable for now.
      }
      if (!stopped) timer = setTimeout(ping, PING_RETRY_MS);
    }
    void ping();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
}
