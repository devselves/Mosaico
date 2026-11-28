'use client';

import { useState, type PointerEvent } from 'react';
import type { Day } from '@/lib/diet/progress';

// Kcal eaten vs burned per day, one y-axis, with the budget as a dashed
// reference. Colors are the validated dataviz slots 1-2 (--series-1/2);
// text stays in text tokens; a legend, direct end labels and a table view
// carry identity, so it never rests on color alone.

const W = 320;
const H = 150;
const PAD = { top: 10, right: 46, bottom: 18, left: 34 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

const SERIES = [
  { key: 'eaten' as const, label: 'Eaten', color: 'var(--series-1)' },
  { key: 'burned' as const, label: 'Burned', color: 'var(--series-2)' },
];

const shortDate = (d: string) =>
  new Date(`${d}T12:00:00+08:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** A tidy top for the y-axis just above the largest value (2100 -> 2500, not 5000). */
function niceMax(v: number) {
  if (v <= 0) return 500;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((x) => x >= v) as number;
}

export function DietChart({ days, budget }: { days: Day[]; budget: number | null }) {
  const [hover, setHover] = useState<number | null>(null);
  const top = niceMax(Math.max(...days.map((d) => Math.max(d.eaten, d.burned)), budget ?? 0) * 1.05);
  const x = (i: number) => PAD.left + (days.length === 1 ? PLOT_W / 2 : (i / (days.length - 1)) * PLOT_W);
  const y = (v: number) => PAD.top + PLOT_H - (v / top) * PLOT_H;
  const path = (key: 'eaten' | 'burned') => days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');
  const last = days.length - 1;

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const fraction = (e.clientX - box.left) / box.width;
    setHover(Math.max(0, Math.min(last, Math.round(fraction * last))));
  };

  // End labels: keep the two from colliding when the lines end close together.
  const ends = SERIES.map((s) => ({ ...s, y: y(days[last][s.key]) }));
  if (Math.abs(ends[0].y - ends[1].y) < 11) {
    const [hi, lo] = ends[0].y < ends[1].y ? [ends[0], ends[1]] : [ends[1], ends[0]];
    hi.y -= 6;
    lo.y += 6;
  }

  return (
    <figure className="flex flex-col gap-1">
      <ul className="flex gap-3 text-xs text-muted-foreground" aria-label="Legend">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 rounded" style={{ background: s.color }} />
            {s.label}
          </li>
        ))}
        {budget !== null && (
          <li className="flex items-center gap-1.5">
            <span className="inline-block w-4 border-t border-dashed border-muted-foreground" />
            Budget
          </li>
        )}
      </ul>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" role="img" aria-label={`Kcal eaten and burned per day, last ${days.length} days`}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={PAD.left} x2={PAD.left + PLOT_W} y1={y(top * f)} y2={y(top * f)} className="stroke-border" strokeWidth={1} />
              <text x={PAD.left - 4} y={y(top * f) + 3} textAnchor="end" fontSize={9} className="fill-muted-foreground">
                {Math.round(top * f)}
              </text>
            </g>
          ))}
          {budget !== null && budget <= top && (
            <g>
              <line x1={PAD.left} x2={PAD.left + PLOT_W} y1={y(budget)} y2={y(budget)} strokeDasharray="4 3" strokeWidth={1} className="stroke-muted-foreground" />
              <text x={PAD.left + PLOT_W + 4} y={y(budget) + 3} fontSize={9} className="fill-muted-foreground">
                budget
              </text>
            </g>
          )}
          {SERIES.map((s) => (
            <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {ends.map((s) => (
            <text key={s.key} x={x(last) + 5} y={s.y + 3} fontSize={9} className="fill-foreground">
              {s.label.toLowerCase()}
            </text>
          ))}
          <text x={PAD.left} y={H - 4} fontSize={9} className="fill-muted-foreground">
            {shortDate(days[0].date)}
          </text>
          <text x={PAD.left + PLOT_W} y={H - 4} fontSize={9} textAnchor="end" className="fill-muted-foreground">
            {shortDate(days[last].date)}
          </text>
          {hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + PLOT_H} className="stroke-muted-foreground" strokeWidth={1} />
              {SERIES.map((s) => (
                <circle key={s.key} cx={x(hover)} cy={y(days[hover][s.key])} r={4} fill={s.color} className="stroke-card" strokeWidth={2} />
              ))}
            </g>
          )}
          {/* Hit area larger than the lines: the whole plot. */}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={PLOT_W}
            height={PLOT_H}
            fill="transparent"
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
          />
        </svg>
        {hover !== null && (
          <div
            className="pointer-events-none absolute top-0 rounded-md border border-border bg-popover px-2 py-1 text-xs shadow-sm"
            style={{ left: `${(x(hover) / W) * 100}%`, transform: hover > last / 2 ? 'translateX(-105%)' : 'translateX(5%)' }}
          >
            <p className="font-medium">{shortDate(days[hover].date)}</p>
            {SERIES.map((s) => (
              <p key={s.key} className="flex items-center gap-1.5 text-muted-foreground">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
                {s.label} <span className="text-foreground tabular-nums">{days[hover][s.key]} kcal</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Show as table</summary>
        <table className="mt-1 w-full tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th className="text-left font-normal">Day</th>
              <th className="text-right font-normal">Eaten</th>
              <th className="text-right font-normal">Burned</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.date}>
                <td>{shortDate(d.date)}</td>
                <td className="text-right">{d.eaten}</td>
                <td className="text-right">{d.burned}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
