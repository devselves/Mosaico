'use client';

import { useEffect, useRef } from 'react';
import { drawFace, faceParams, mixFace, resolveMood, type FaceParams } from '@/lib/twin/face';

const SIZE = 128; // CSS px
const TRANSITION_MS = 400;

export function TwinFace({ mood }: { mood: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // What is on screen right now, so a mood change eases from wherever it is.
  const shownRef = useRef<FaceParams>(faceParams(mood));

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = SIZE * dpr;
    canvas.height = SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = shownRef.current;
    const to = faceParams(mood);
    const start = performance.now();
    let frame = 0;

    const render = (now: number) => {
      const k = reduced ? 1 : Math.min(1, (now - start) / TRANSITION_MS);
      const eased = 1 - (1 - k) ** 3;
      const m = mixFace(from, to, eased);
      shownRef.current = m;
      ctx.clearRect(0, 0, SIZE, SIZE);
      // Reduced motion: draw at t = 0 with the mood treated as still.
      drawFace(ctx, reduced ? { ...m, still: true } : m, now / 1000, SIZE / 2, SIZE / 2, SIZE * 0.4);
      // Keep animating while easing, or while the mood moves; a still face is drawn once.
      if (k < 1 || (!m.still && !reduced)) frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [mood]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={`Mosaico's face: ${resolveMood(mood)}`}
      style={{ width: SIZE, height: SIZE }}
      className="mx-auto"
    />
  );
}
