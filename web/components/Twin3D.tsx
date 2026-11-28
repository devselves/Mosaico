'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TwinState } from '@/lib/twin/types';
import { twinScene } from '@/lib/twin/scene';
import type { TwinView } from '@/lib/twin/three-twin';

// The 3D twin in the Twin panel: the ESP-Mosaico model, live from the twin state (lib/twin/scene.ts).
// three.js loads only here, on the client. If WebGL or the model fails, `fallback` (the 2D face) shows
// instead, so a bad GPU or a missing file never takes the panel down.
export function Twin3D({ twin, fallback }: { twin: TwinState; fallback: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<TwinView | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const target = useMemo(() => twinScene(twin), [twin]);
  const latest = useRef({ target, radar: twin.radar });

  useEffect(() => {
    latest.current = { target, radar: twin.radar };
    viewRef.current?.update(target, twin.radar);
  }, [target, twin.radar]);

  useEffect(() => {
    let cancelled = false;
    let view: TwinView | null = null;
    (async () => {
      try {
        const { createTwinView } = await import('@/lib/twin/three-twin');
        const box = boxRef.current;
        if (cancelled || !box) return;
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        view = await createTwinView(box, { reducedMotion });
        if (cancelled) {
          view.dispose();
          return;
        }
        viewRef.current = view;
        view.update(latest.current.target, latest.current.radar);
        setReady(true);
      } catch (err) {
        // Say why once, or a missing model or a blocked WebGL context looks like a design choice.
        console.warn('3D twin unavailable, showing the 2D face:', err instanceof Error ? err.message : err);
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      viewRef.current = null;
      view?.dispose();
    };
  }, []);

  if (failed) return <>{fallback}</>;
  return (
    <div
      ref={boxRef}
      role="img"
      aria-label={target.label}
      title="Drag to turn the twin"
      className="relative h-56 w-full cursor-grab touch-none overflow-hidden rounded-md active:cursor-grabbing"
    >
      {!ready && (
        <p role="status" className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
          Loading the 3D twin…
        </p>
      )}
    </div>
  );
}
