'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Progress } from '@/lib/diet/progress';
import type { Activity } from '@/lib/strava/activities';
import { CommandCentrePanel } from './CommandCentrePanel';

type Status = { configured: boolean; connected: boolean; athleteId?: string; linkedAt?: string };

// Kcal burned: the steps the device counts from its motion sensor, and Strava
// for workouts and routes (#27, #28). Strava tokens never reach the browser:
// it only learns whether a link exists.
export function ActivityPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [activities, setActivities] = useState<{ list: Activity[]; fetchedAt: string } | null>(null);
  const [device, setDevice] = useState<Progress['today']['device']>(null);

  // The device's count is saved by the twin's own polling; this only reads the saved total.
  useEffect(() => {
    let stop = false;
    const read = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/diet?days=7', { cache: 'no-store' });
        if (res.ok && !stop) setDevice(((await res.json()) as Progress).today.device);
      } catch {
        // keep the last figure
      }
    };
    void read();
    const timer = setInterval(read, 10_000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/strava/status', { cache: 'no-store' });
      if (res.status === 401) {
        window.location.reload();
        return;
      }
      const next = res.ok ? ((await res.json()) as Status) : null;
      setStatus(next);
      if (!res.ok) setError("Couldn't check Strava.");
      if (next?.connected) {
        const acts = await fetch('/api/strava/activities', { cache: 'no-store' });
        if (acts.ok) {
          const body = (await acts.json()) as { activities: Activity[]; fetchedAt?: string };
          setActivities({ list: body.activities, fetchedAt: body.fetchedAt ?? new Date().toISOString() });
        }
      } else {
        setActivities(null);
      }
    } catch {
      setError("Couldn't check Strava.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/strava/disconnect', { method: 'POST' });
      if (!res.ok) setError("Couldn't disconnect Strava.");
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <CommandCentrePanel title="Activity">
      <div className="flex flex-col gap-2 text-sm">
        {device ? (
          <div>
            <p>
              <span className="text-lg font-semibold tabular-nums">{device.steps.toLocaleString()}</span>
              <span className="text-muted-foreground"> steps today</span>
            </p>
            <p className="text-xs text-muted-foreground">
              About {Math.round(device.kcal)} kcal burned · {(device.distanceM / 1000).toFixed(2)} km · counted by the device, an estimate
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground">Link the Mosaico to you in the Twin panel, carry it, and it counts your steps.</p>
        )}
        {!status && !error && <p className="text-muted-foreground">Checking Strava…</p>}
        {error && (
          <p role="status" className="text-destructive">
            {error}
          </p>
        )}
        {status && !status.configured && (
          <p className="text-xs text-muted-foreground">Strava isn&apos;t set up on this server yet.</p>
        )}
        {status?.configured && !status.connected && (
          <>
            <p className="text-muted-foreground">Link Strava to add your workouts and routes.</p>
            <a
              href="/api/strava/connect"
              className="w-fit rounded-md border border-border px-3 py-1 text-xs font-medium hover:bg-muted"
            >
              Connect Strava
            </a>
          </>
        )}
        {status?.connected && activities && <ActivitySummary activities={activities.list} asOf={activities.fetchedAt} />}
        {status?.connected && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Strava connected</span>
            <button
              type="button"
              onClick={disconnect}
              disabled={busy}
              className="rounded-md border border-border px-3 py-1 text-xs hover:bg-muted disabled:opacity-60"
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    </CommandCentrePanel>
  );
}

const WEEK_MS = 7 * 86_400_000;

// The week ends when the list was fetched, so the summary matches the data shown.
function ActivitySummary({ activities, asOf }: { activities: Activity[]; asOf: string }) {
  const since = Date.parse(asOf) - WEEK_MS;
  const week = activities.filter((a) => Date.parse(a.start) >= since);
  const burned = week.reduce((sum, a) => sum + (a.kcal ?? 0), 0);
  return (
    <div className="flex flex-col gap-1">
      <p>
        <span className="font-medium">{Math.round(burned)} kcal</span>
        <span className="text-muted-foreground"> burned in {week.length} activities this week</span>
      </p>
      <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        {activities.slice(0, 3).map((a) => (
          <li key={a.id} className="flex gap-2">
            <span className="w-14 shrink-0">
              {new Date(a.start).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
            </span>
            <span className="min-w-0 flex-1 truncate">
              {a.type} · {(a.distanceM / 1000).toFixed(1)} km
            </span>
            {a.kcal !== undefined && <span>{a.kcal} kcal</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
