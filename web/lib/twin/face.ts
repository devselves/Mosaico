import type { Mood } from './types';

// Port of the device face (device/skills/mosaico_twin/scripts/lib/face.lua, as of
// 802d535 on main), so both screens draw the same PandAI blob. Keep the numbers in step
// with that file; docs/contracts.md section 2 describes the moods.

export type RGB = readonly [number, number, number];

export interface FaceParams {
  girth: number;
  lobes: number;
  lobeDepth: number;
  eyeR: number;
  eyeSquash: number;
  eyeSep: number;
  eyeY: number;
  rgb: RGB;
  still: boolean;
}

const BASE: FaceParams = {
  girth: 0.95, lobes: 3, lobeDepth: 0, eyeR: 0.26, eyeSquash: 1,
  eyeSep: 0.42, eyeY: 0.07, rgb: [79, 168, 139], still: false,
};

export const FACE_MOODS: Record<Mood, FaceParams> = {
  calm: { ...BASE, lobeDepth: 0.02 },
  busy: { ...BASE, girth: 0.9, lobeDepth: 0.06, rgb: [110, 180, 120] },
  think: { ...BASE, girth: 0.9, lobes: 6, lobeDepth: 0.1, eyeSquash: 0.3 },
  alert: {
    ...BASE, girth: 0.84, lobes: 5, lobeDepth: 0.22, eyeR: 0.3, eyeSep: 0.46,
    rgb: [224, 90, 90], still: true,
  },
  focus: { ...BASE, girth: 1, lobes: 4, lobeDepth: 0.04, eyeR: 0.29, eyeSep: 0.44, rgb: [120, 213, 171] },
};

/** The mood actually drawn: the given one if it is a known mood, else calm. */
export function resolveMood(mood: string | null | undefined): Mood {
  // Own keys only, so a string such as "constructor" can't reach Object.prototype.
  return mood && Object.hasOwn(FACE_MOODS, mood) ? (mood as Mood) : 'calm';
}

export function faceParams(mood: string | null | undefined): FaceParams {
  return FACE_MOODS[resolveMood(mood)];
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/**
 * Parameters part-way from `a` to `b` (k from 0 to 1). The lobe count and
 * stillness switch to the target at once: they can't be blended, and alert
 * should stop moving as soon as it is asked for.
 */
export function mixFace(a: FaceParams, b: FaceParams, k: number): FaceParams {
  const t = Math.min(1, Math.max(0, k));
  return {
    girth: mix(a.girth, b.girth, t),
    lobes: b.lobes,
    lobeDepth: mix(a.lobeDepth, b.lobeDepth, t),
    eyeR: mix(a.eyeR, b.eyeR, t),
    eyeSquash: mix(a.eyeSquash, b.eyeSquash, t),
    eyeSep: mix(a.eyeSep, b.eyeSep, t),
    eyeY: mix(a.eyeY, b.eyeY, t),
    rgb: [mix(a.rgb[0], b.rgb[0], t), mix(a.rgb[1], b.rgb[1], t), mix(a.rgb[2], b.rgb[2], t)],
    still: b.still,
  };
}

const css = ([r, g, b]: RGB) => `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
const shade = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];
const tint = (c: RGB, k: number): RGB => [c[0] + (255 - c[0]) * k, c[1] + (255 - c[1]) * k, c[2] + (255 - c[2]) * k];

/** Draws the face centred on (cx, cy); `t` is seconds and drives breathing, lobes and blinks. */
export function drawFace(
  ctx: CanvasRenderingContext2D,
  m: FaceParams,
  t: number,
  cx: number,
  cy: number,
  radius: number,
) {
  const circle = (x: number, y: number, r: number, fill: string) => {
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0, r), 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const wobble = m.still ? 0 : t;
  const breathe = m.still ? 1 : 1 + 0.02 * Math.sin(wobble * 2);
  const r = radius * m.girth * breathe;
  const unit = radius / 60; // face.lua's 3 px rim is for a ~60 px radius

  // Body: a darker rim, the body, and lobes around the edge that turn slowly.
  const lobeR = r * (0.45 + m.lobeDepth);
  const lobeD = r - lobeR + r * m.lobeDepth * 0.8;
  const turn = wobble * 0.35;
  const body = css(m.rgb);
  circle(cx, cy, r + 3 * unit, css(shade(m.rgb, 0.55)));
  circle(cx, cy, r, body);
  if (m.lobeDepth > 0) {
    for (let k = 0; k < m.lobes; k++) {
      const a = turn + (k * 2 * Math.PI) / m.lobes;
      circle(cx + lobeD * Math.cos(a), cy + lobeD * Math.sin(a), lobeR, body);
    }
  }
  // A soft highlight, upper left.
  circle(cx - r * 0.35, cy - r * 0.4, r * 0.28, css(tint(m.rgb, 0.18)));

  // Eyes: white, squashed by eyeSquash; a blink every 4 s unless still.
  const blink = !m.still && wobble % 4 < 0.12 ? 0.15 : 1;
  const er = r * m.eyeR;
  const eh = Math.max(2 * unit, er * m.eyeSquash * blink);
  const sep = r * m.eyeSep;
  const ey = cy - r * m.eyeY;
  for (const side of [-1, 1]) {
    const ex = cx + side * sep;
    ctx.beginPath();
    ctx.roundRect(ex - er, ey - eh, er * 2, eh * 2, Math.min(er, eh));
    ctx.fillStyle = 'rgb(238 242 246)';
    ctx.fill();
    circle(ex, ey, Math.max(unit, Math.min(er, eh) * 0.5), 'rgb(16 16 22)');
  }
}
