'use client';

import { useCallback, useEffect, useState } from 'react';
import Image from 'next/image';
import type { TwinState, VerdictLevel } from '@/lib/twin/types';
import { environmentRows, foodRows } from '@/lib/twin/format';
import { CommandCentrePanel } from './CommandCentrePanel';
import { TwinRadar } from './TwinRadar';
import { TwinFace } from './TwinFace';
import { Twin3D } from './Twin3D';
import { useScanOnLift } from './useScanOnLift';

const POLL_MS = 2000;
// A hung request would otherwise hold back every later poll and never show as stale.
const REQUEST_TIMEOUT_MS = 5000;
// A crowded room can hold dozens of BLE devices; show the strongest few.
const MAX_NODES = 6;

const LEVEL_LABEL: Record<VerdictLevel, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  unknown: 'Unknown',
};

const time = (iso: string) => new Date(iso).toLocaleTimeString();
const dateTime = (iso: string) => new Date(iso).toLocaleString();
const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function TwinPanel() {
  const [twin, setTwin] = useState<TwinState | null>(null);
  const [stale, setStale] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Scan the product in front of the device: on a lift, or with Scan now (#32).
  // Only Scan now asks for a photo estimate of unpackaged food: that sends the photo to Claude.
  const scan = useCallback(async (photo = false) => {
    setScanning(true);
    setScanError(null);
    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photo }),
      });
      const body = (await res.json().catch(() => ({}))) as { verdict?: TwinState['verdict']; error?: string };
      if (res.status === 403 && !photo) return; // someone else's device: an automatic scan just doesn't happen
      if (!res.ok || !body.verdict) {
        setScanError(body.error ?? "The scan didn't finish. Try again.");
        return;
      }
      setTwin((prev) => (prev ? { ...prev, verdict: body.verdict ?? null } : prev));
    } catch {
      setScanError("The scan didn't finish. Try again.");
    } finally {
      setScanning(false);
    }
  }, []);
  // Link the device to this account (its steps and scans then count for this member), or unlink it.
  const [linking, setLinking] = useState(false);
  const setLink = useCallback(async (link: boolean) => {
    setLinking(true);
    try {
      const res = await fetch('/api/device/link', { method: link ? 'POST' : 'DELETE', cache: 'no-store' });
      if (res.ok) {
        const body = (await res.json()) as { linkedTo: string | null; mine: boolean };
        setTwin((prev) => (prev ? { ...prev, device: { ...prev.device, operator: body.linkedTo, mine: body.mine } } : prev));
      }
    } catch {
      // The next twin poll shows the true state.
    } finally {
      setLinking(false);
    }
  }, []);
  // Put the radar on the device's own screen, or the face back (docs/radar.md).
  const [switching, setSwitching] = useState(false);
  const setBoardView = useCallback(async (view: 'face' | 'radar') => {
    setSwitching(true);
    try {
      const res = await fetch('/api/device/view', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ view }),
      });
      if (res.ok) setTwin((prev) => (prev?.screen ? { ...prev, screen: { ...prev.screen, view } } : prev));
    } catch {
      // The next twin poll shows the true state.
    } finally {
      setSwitching(false);
    }
  }, []);
  const scanOnAim = useCallback(() => scan(false), [scan]);
  useScanOnLift(scanOnAim);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();

    // Schedule the next poll only after this one settles, so slow answers never overlap.
    const poll = async () => {
      try {
        const res = await fetch('/api/twin', {
          cache: 'no-store',
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        });
        if (res.status === 401) {
          // The session ended (expired, signed out elsewhere, or a server restart).
          window.location.reload();
          return;
        }
        if (!res.ok) throw new Error(`GET /api/twin ${res.status}`);
        const data = (await res.json()) as TwinState;
        if (!stopped) {
          setTwin(data);
          setStale(false);
        }
      } catch {
        if (!stopped) setStale(true);
      } finally {
        if (!stopped) timer = setTimeout(poll, POLL_MS);
      }
    };

    poll();
    return () => {
      stopped = true;
      ctrl.abort();
      clearTimeout(timer);
    };
  }, []);

  if (!twin) {
    return (
      <CommandCentrePanel title="Twin">
        <p role="status" className="text-sm text-muted-foreground">
          {stale ? "Couldn't reach the twin. Retrying." : 'Connecting to the twin…'}
        </p>
      </CommandCentrePanel>
    );
  }

  const { device, face, environment, radar, verdict } = twin;
  const env = environmentRows(environment);
  const food = foodRows(verdict?.food);
  // A node without a usable rssi can be neither placed nor ranked, so it is left out of both views.
  const allNodes = (radar?.nodes ?? [])
    .filter((n) => Number.isFinite(n.rssi))
    .sort((a, b) => b.rssi - a.rssi);
  const nodes = allNodes.slice(0, MAX_NODES);
  // Only a live device reports its screen; the mock has none.
  const radarOnBoard = twin.screen?.view === 'radar';

  return (
    <CommandCentrePanel title="Twin">
      <div className="flex flex-col gap-4 text-sm">
        <Twin3D twin={twin} fallback={<TwinFace mood={face?.mood ?? 'calm'} />} />
        {stale && (
          <p role="status" className="text-xs text-destructive">
            Couldn&apos;t reach the twin. Showing the update from {time(twin.updatedAt)}.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={device?.online ? 'text-foreground' : 'text-destructive'}>
            {device?.online ? 'Online' : 'Offline'}
          </span>
          {/* The device omits fields it can't read (contracts section 1), so test the type, not null. */}
          {typeof device?.battery === 'number' && (
            <span className="text-muted-foreground">Battery {Math.round(device.battery)}%</span>
          )}
          <span className="text-muted-foreground">Mood {capitalize(face?.mood ?? 'calm')}</span>
          <span className="text-muted-foreground">
            {device?.operator ? (device.mine ? 'Linked to you' : `Linked to ${device.operator}`) : 'Not linked'}
          </span>
          <button
            type="button"
            onClick={() => void setLink(!device?.mine)}
            disabled={linking}
            className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-60"
          >
            {device?.mine ? 'Unlink' : device?.operator ? 'Link to me instead' : 'Link to me'}
          </button>
          {twin.source === 'mock' && (
            <span className="rounded border border-border px-1.5 text-xs text-muted-foreground">
              Mock data
            </span>
          )}
        </div>

        {env.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {env.map((row) => (
              <div key={row.label} className="contents">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="min-w-0 break-words">{row.value}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Nearby
            </h3>
            {twin.source === 'device' && twin.screen && (
              <button
                type="button"
                onClick={() => void setBoardView(radarOnBoard ? 'face' : 'radar')}
                disabled={switching}
                className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-60"
              >
                {radarOnBoard ? 'Face on the device' : 'Radar on the device'}
              </button>
            )}
          </div>
          {nodes.length > 0 && (
            <TwinRadar rings={radar?.rings} nodes={allNodes} labelled={nodes.length} />
          )}
          {nodes.length === 0 ? (
            <p className="text-muted-foreground">No devices nearby.</p>
          ) : (
            <ol className="flex flex-col gap-1">
              {nodes.map((n, i) => (
                <li key={`${i}-${n.id}`} className="flex items-center gap-2">
                  <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{n.name ?? n.id}</span>
                  {n.owned && <span className="text-xs text-muted-foreground">yours</span>}
                  {n.isNew && <span className="text-xs text-primary">new</span>}
                  <span className="tabular-nums text-muted-foreground">{n.rssi} dBm</span>
                </li>
              ))}
              {allNodes.length > nodes.length && (
                <li className="text-xs text-muted-foreground">
                  +{allNodes.length - nodes.length} more
                </li>
              )}
            </ol>
          )}
        </div>

        <div className="flex flex-col gap-1 rounded-md border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Last scan
            </h3>
            <button
              type="button"
              onClick={() => void scan(true)}
              disabled={scanning}
              className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-60"
            >
              {scanning ? 'Scanning…' : 'Scan now'}
            </button>
          </div>
          {scanError && (
            <p role="status" className="text-xs text-destructive">
              {scanError}
            </p>
          )}
          {verdict ? (
            <>
              {verdict.food?.name && (
                <p className="font-medium">
                  {verdict.food.name}
                  {verdict.food.brand && (
                    <span className="font-normal text-muted-foreground"> · {verdict.food.brand}</span>
                  )}
                </p>
              )}
              <p className="text-muted-foreground">
                {verdict.kind === 'food'
                  ? `${LEVEL_LABEL[verdict.level] ?? 'Unknown'} impact on today's budget`
                  : `${capitalize(verdict.kind)} · ${LEVEL_LABEL[verdict.level] ?? 'Unknown'}`}
              </p>
              <p>{verdict.summary}</p>
              {food.length > 0 && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  {food.map((row) => (
                    <div key={row.label} className="contents">
                      <dt className="text-muted-foreground">{row.label}</dt>
                      <dd className="min-w-0 break-words">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {Array.isArray(verdict.signals) && verdict.signals.length > 0 && (
                <ul className="flex flex-wrap gap-1">
                  {verdict.signals.map((s, i) => (
                    <li key={`${i}-${s}`} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                      {s}
                    </li>
                  ))}
                </ul>
              )}
              {verdict.imageUrl && (
                <Image
                  src={verdict.imageUrl}
                  alt="Captured image of the scanned product"
                  width={320}
                  height={240}
                  className="h-auto w-full rounded"
                />
              )}
              <p className="text-xs text-muted-foreground">Captured {dateTime(verdict.capturedAt)}</p>
            </>
          ) : (
            <p className="text-muted-foreground">Nothing scanned yet.</p>
          )}
        </div>
      </div>
    </CommandCentrePanel>
  );
}
