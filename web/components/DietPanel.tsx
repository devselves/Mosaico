'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Progress } from '@/lib/diet/progress';
import { CommandCentrePanel } from './CommandCentrePanel';
import { DietChart } from './DietChart';

// Diet progression (#29): kcal eaten against kcal burned, today's remaining
// budget, today's items, and the member's daily budget.
export function DietPanel() {
  const [days, setDays] = useState<7 | 30>(7);
  const [data, setData] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [budgetInput, setBudgetInput] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (n: 7 | 30) => {
    try {
      const res = await fetch(`/api/diet?days=${n}`, { cache: 'no-store' });
      if (res.status === 401) {
        window.location.reload();
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as Progress;
      setData(body);
      setBudgetInput(body.budget === null ? '' : String(body.budget));
      setError(null);
    } catch {
      setError("Couldn't load your diet progression.");
    }
  }, []);

  useEffect(() => {
    void load(days);
  }, [days, load]);

  // Scans, voice requests and steps change the numbers without this panel doing anything.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible' && document.activeElement?.tagName !== 'INPUT') void load(days);
    };
    const timer = setInterval(refresh, 10_000);
    return () => clearInterval(timer);
  }, [days, load]);

  const saveBudget = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const value = budgetInput.trim() === '' ? null : Number(budgetInput);
      const res = await fetch('/api/diet/budget', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyKcal: value }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't save the budget.");
        return;
      }
      await load(days);
    } finally {
      setSaving(false);
    }
  };

  const today = data?.today;
  return (
    <CommandCentrePanel title="Diet">
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex gap-1" role="group" aria-label="Range">
          {([7, 30] as const).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setDays(n)}
              aria-pressed={days === n}
              className={`rounded-md border px-2 py-0.5 text-xs ${days === n ? 'border-foreground' : 'border-border text-muted-foreground hover:bg-muted'}`}
            >
              {n} days
            </button>
          ))}
        </div>

        {error && (
          <p role="status" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {!data && !error && <p className="text-muted-foreground">Loading…</p>}

        {data && today && (
          <>
            <div>
              {today.remaining !== null ? (
                <p>
                  <span className="text-lg font-semibold tabular-nums">{today.remaining}</span>
                  <span className="text-muted-foreground"> kcal left today</span>
                </p>
              ) : (
                <p className="text-muted-foreground">Set a daily budget to see what&apos;s left today.</p>
              )}
              <p className="text-xs text-muted-foreground">
                Eaten {today.eaten} · burned {today.burned}
                {data.budget !== null && ` · budget ${data.budget}`} (left = budget − eaten + burned)
              </p>
              {today.device && (
                <p className="text-xs text-muted-foreground">
                  Burned includes about {Math.round(today.device.kcal)} kcal from {today.device.steps} steps counted by the device (an estimate).
                </p>
              )}
            </div>

            <DietChart days={data.days} budget={data.budget} />

            <div className="flex flex-col gap-1">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Today</h3>
              {today.items.length === 0 ? (
                <p className="text-muted-foreground">Nothing logged yet today.</p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {today.items.map((e) => (
                    <li key={e.id} className="flex gap-2">
                      <span className="w-11 shrink-0 text-xs tabular-nums text-muted-foreground">
                        {new Date(e.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{e.food.name}</span>
                      <span className="tabular-nums">{e.kcal}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <form onSubmit={saveBudget} className="flex items-end gap-2">
              <label className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground">
                Daily budget (kcal)
                <input
                  type="number"
                  inputMode="numeric"
                  min={500}
                  max={6000}
                  step={50}
                  value={budgetInput}
                  onChange={(e) => setBudgetInput(e.target.value)}
                  placeholder="e.g. 2000"
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
                />
              </label>
              <button
                type="submit"
                disabled={saving}
                className="h-8 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-60"
              >
                Save
              </button>
            </form>
          </>
        )}
      </div>
    </CommandCentrePanel>
  );
}
