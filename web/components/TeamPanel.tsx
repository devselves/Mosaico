'use client';

import { useEffect, useState } from 'react';
import type { TeamEvent, TeamProject } from '@/lib/team/devself';
import { CommandCentrePanel } from './CommandCentrePanel';

type Load<T> = { state: 'loading' } | { state: 'ok'; items: T[] } | { state: 'team-only' } | { state: 'error' };

const fmtDay = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

// Loads once: team projects and events change on the scale of days.
function useTeam<T>(path: 'projects' | 'events', key: 'projects' | 'events'): Load<T> {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/team/${path}`, { cache: 'no-store', signal: ctrl.signal })
      .then(async (res) => {
        if (res.status === 401) {
          // The session ended: the page then shows the sign-in card.
          window.location.reload();
          return;
        }
        if (res.status === 403) return setLoad({ state: 'team-only' });
        if (!res.ok) return setLoad({ state: 'error' });
        const body = (await res.json()) as Record<string, T[]>;
        setLoad({ state: 'ok', items: Array.isArray(body[key]) ? body[key] : [] });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoad({ state: 'error' });
      });
    return () => ctrl.abort();
  }, [path, key]);
  return load;
}

function Section<T>({
  title,
  load,
  empty,
  render,
}: {
  title: string;
  load: Load<T>;
  empty: string;
  render: (item: T, index: number) => React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {load.state === 'loading' && <p className="text-muted-foreground">Loading…</p>}
      {load.state === 'error' && <p className="text-muted-foreground">Couldn&apos;t load this from devself.</p>}
      {load.state === 'ok' &&
        (load.items.length === 0 ? (
          <p className="text-muted-foreground">{empty}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">{load.items.map(render)}</ul>
        ))}
    </div>
  );
}

export function TeamPanel() {
  const projects = useTeam<TeamProject>('projects', 'projects');
  const events = useTeam<TeamEvent>('events', 'events');

  if (projects.state === 'team-only' || events.state === 'team-only') {
    return <CommandCentrePanel title="Team" note="This is for devself team members only." />;
  }

  return (
    <CommandCentrePanel title="Team">
      <div className="flex flex-col gap-4 text-sm">
        <Section
          title="Your projects"
          load={projects}
          empty="You're not on any project yet."
          render={(p) => (
            <li key={p.id} className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate">{p.title}</span>
              <span className="text-xs text-muted-foreground">{p.status}</span>
              {p.deadline && <span className="text-xs tabular-nums text-muted-foreground">due {fmtDay(p.deadline)}</span>}
            </li>
          )}
        />
        <Section
          title="Coming up"
          load={events}
          empty="Nothing on the calendar."
          render={(e, i) => (
            <li key={`${i}-${e.date}`} className="flex flex-col">
              <span className="flex items-baseline gap-2">
                <span className="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">{fmtDay(e.date)}</span>
                {e.href ? (
                  <a href={e.href} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate underline-offset-2 hover:underline">
                    {e.title}
                  </a>
                ) : (
                  <span className="min-w-0 truncate">{e.title}</span>
                )}
              </span>
              {(e.time || e.where) && (
                <span className="pl-14 text-xs text-muted-foreground">{[e.time, e.where].filter(Boolean).join(' · ')}</span>
              )}
            </li>
          )}
        />
      </div>
    </CommandCentrePanel>
  );
}
