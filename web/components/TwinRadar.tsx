import type { RadarNode } from '@/lib/twin/types';
import { radarPoint, radarRingFractions, radarRings } from '@/lib/twin/radar';

const R = 100;

type TwinRadarProps = {
  rings?: readonly number[] | null;
  /** Strongest first; the first `labelled` get the numbers the Nearby list uses. */
  nodes: RadarNode[];
  labelled: number;
};

// Decorative: the Nearby list next to it carries the same information as text.
export function TwinRadar({ rings, nodes, labelled }: TwinRadarProps) {
  return (
    <figure className="flex flex-col gap-1">
      <svg
        viewBox="-115 -115 230 230"
        className="mx-auto aspect-square w-full max-w-[16rem] overflow-visible text-emerald-600 dark:text-emerald-400"
        aria-hidden="true"
      >
        {radarRingFractions(rings).map((f) => (
          <circle
            key={f}
            r={f * R}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeDasharray="0.5 5"
            strokeLinecap="round"
          />
        ))}
        <circle r={3} className="fill-foreground" />
  
        {nodes.map((node, i) => {
          const p = radarPoint(node.rssi, node.angle, rings);
          const x = p.x * R;
          const y = p.y * R;
          const label = i < labelled ? String(i + 1) : null;
          return (
            <g key={`${i}-${node.id}`} transform={`translate(${x} ${y})`}>
              {node.isNew && (
                <circle
                  r={7}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  className="opacity-60 motion-safe:animate-ping"
                  style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
                />
              )}
              <circle
                r={label ? 4 : 2.5}
                className={node.owned ? 'fill-current' : 'fill-foreground'}
                style={node.owned ? { stroke: 'hsl(var(--background))', strokeWidth: 1 } : undefined}
              />
              {label && (
                <text x={7} y={4} fontSize={11} className="fill-foreground">
                  {label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="text-center text-xs text-muted-foreground">
        Rings at {radarRings(rings).join(', ')} dBm. Nearer the centre is a stronger
        signal; the direction means nothing.
      </figcaption>
    </figure>
  );
}
