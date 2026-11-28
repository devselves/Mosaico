'use client';

import { useCallback, useEffect, useState } from 'react';
import { CommandCentrePanel } from './CommandCentrePanel';

type Status = { configured: boolean; connected: boolean; athleteId?: string; linkedAt?: string };

// Strava for kcal burned and routes (#27, #28). Tokens never reach the
// browser: it only learns whether a link exists.
export function ActivityPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/strava/status', { cache: 'no-store' });
      if (res.status === 401) {
        window.location.reload();
        return;
      }
      setStatus(res.ok ? ((await res.json()) as Status) : null);
      if (!res.ok) setError("Couldn't check Strava.");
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
        {!status && !error && <p className="text-muted-foreground">Checking Strava…</p>}
        {error && (
          <p role="status" className="text-destructive">
            {error}
          </p>
        )}
        {status && !status.configured && (
          <p className="text-muted-foreground">Strava isn&apos;t set up on this server yet.</p>
        )}
        {status?.configured && !status.connected && (
          <>
            <p className="text-muted-foreground">Link Strava to count the kilocalories you burn.</p>
            <a
              href="/api/strava/connect"
              className="w-fit rounded-md border border-border px-3 py-1 text-xs font-medium hover:bg-muted"
            >
              Connect Strava
            </a>
          </>
        )}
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
