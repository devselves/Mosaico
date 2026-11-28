// Headless check of the ESP-Mosaico model (device/cad/index.html):
//   1. the page loads with no page errors,
//   2. each part's bounding box matches the dimension table,
//   3. the main bodies are closed solids (ray parity, method from KiCad/3d tools/mesh_check.mjs),
//   4. a screenshot is saved so a person can look at it.
//
//   npm i playwright-core                      (once, anywhere on the module path)
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tools/check.mjs [index.html] [shot.png]
//
// Parity: from random points, cast rays in opposite directions; on a closed surface both agree on inside or
// outside. Passing means no hole was found at this sampling, not a proof. SAMPLES_X=10 for a release check.
import { chromium } from 'playwright-core';
import { resolve } from 'node:path';

const file = resolve(process.argv[2] || new URL('../index.html', import.meta.url).pathname);
const shot = process.argv[3] || 'mosaico-check.png';
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.goto('file://' + file);
await page.waitForFunction(() => window.__mosaico && window.__mosaico.ready, null, { timeout: 60000 });
await page.waitForTimeout(1500);

let failed = 0;
const fail = msg => { failed++; console.log('FAIL ', msg); };
const pass = msg => console.log('PASS ', msg);

if (errors.length) errors.forEach(e => fail('page error: ' + e)); else pass('page loaded with no errors');

// Bounding boxes of the named bodies, in mm.
const boxes = await page.evaluate(() => {
  const out = {};
  for (const m of window.__mosaico.solids()) {
    m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
    out[m.name] = { min: b.min.toArray(), max: b.max.toArray() };
  }
  return { out, P: window.__mosaico.P, FIX: window.__mosaico.FIX };
});
const { out: B, P, FIX } = boxes;
const size = n => B[n].max.map((v, i) => v - B[n].min[i]);
const near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol;
const expect = (name, want) => {
  if (!B[name]) return fail(`${name}: missing`);
  const got = size(name);
  const ok = want.every((w, i) => w == null || near(got[i], w));
  (ok ? pass : fail)(`${name}: ${got.map(v => v.toFixed(2)).join(' × ')} mm (want ${want.map(w => w == null ? '-' : w.toFixed(2)).join(' × ')})`);
};
expect('core housing', [P.coreW, P.coreH, P.coreT]);
expect('cover glass', [P.glassW, P.glassW, FIX.glassT]);
expect('camera body', [P.camD, P.camL, P.camT]);
expect('PCB', [P.boardW, P.boardH, FIX.pcbT]);
const glassTop = B['cover glass'].max[2], coreTop = B['core housing'].max[2];
(near(glassTop, coreTop) ? pass : fail)(`glass flush with housing front (${glassTop.toFixed(2)} vs ${coreTop.toFixed(2)})`);
const pirTop = B['PIR dome'].max[2], wantPir = P.boardZ + FIX.pcbT + P.pirH;
(near(pirTop, wantPir) ? pass : fail)(`PIR top at ${pirTop.toFixed(2)} mm above the core back (want ${wantPir.toFixed(2)})`);

// Parity on the parts a case is built around.
const N = Math.round(1500 * (Number(process.env.SAMPLES_X) || 1));
for (const name of ['core housing', 'cover glass', 'camera body', 'PCB', 'focus ring']) {
  const r = await page.evaluate(([name, N]) => {
    const m = window.__mosaico.solids().find(s => s.name === name);
    const g = m.geometry, pos = g.attributes.position, ix = g.index;
    const nTri = (ix ? ix.count : pos.count) / 3, T = new Float64Array(nTri * 9); let k9 = 0;
    for (let t = 0; t < nTri; t++) for (let k = 0; k < 3; k++) { const i = ix ? ix.getX(3*t+k) : 3*t+k; T[k9++] = pos.getX(i); T[k9++] = pos.getY(i); T[k9++] = pos.getZ(i); }
    g.computeBoundingBox(); const bb = g.boundingBox;
    let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const cross = (o, d) => { let a = 0, c = 0;
      for (let t = 0; t < nTri; t++) { const b9 = t*9, ax=T[b9], ay=T[b9+1], az=T[b9+2], e1x=T[b9+3]-ax, e1y=T[b9+4]-ay, e1z=T[b9+5]-az, e2x=T[b9+6]-ax, e2y=T[b9+7]-ay, e2z=T[b9+8]-az;
        const px=d[1]*e2z-d[2]*e2y, py=d[2]*e2x-d[0]*e2z, pz=d[0]*e2y-d[1]*e2x, det=e1x*px+e1y*py+e1z*pz; if (Math.abs(det) < 1e-12) continue; const inv = 1/det;
        const tx=o[0]-ax, ty=o[1]-ay, tz=o[2]-az, u=(tx*px+ty*py+tz*pz)*inv; if (u < 0 || u > 1) continue;
        const qx=ty*e1z-tz*e1y, qy=tz*e1x-tx*e1z, qz=tx*e1y-ty*e1x, v=(d[0]*qx+d[1]*qy+d[2]*qz)*inv; if (v < 0 || u+v > 1) continue;
        const tt=(e2x*qx+e2y*qy+e2z*qz)*inv; if (tt > 1e-9) a++; else if (tt < -1e-9) c++; }
      return [a, c]; };
    let mismatch = 0;
    for (let n = 0; n < N; n++) {
      const o = [bb.min.x+rnd()*(bb.max.x-bb.min.x), bb.min.y+rnd()*(bb.max.y-bb.min.y), bb.min.z+rnd()*(bb.max.z-bb.min.z)];
      let d; do { d = [rnd()*2-1, rnd()*2-1, rnd()*2-1]; } while (d[0]*d[0]+d[1]*d[1]+d[2]*d[2] > 1 || d[0]*d[0]+d[1]*d[1]+d[2]*d[2] < 0.1);
      const L = Math.hypot(...d); d = d.map(x => x / L);
      const [a, c] = cross(o, d); if ((a % 2) !== (c % 2)) mismatch++;
    }
    return { tris: nTri, mismatch };
  }, [name, N]);
  (r.mismatch ? fail : pass)(`${name}: closed at ${N} samples (${r.tris} tris, ${r.mismatch} mismatched)`);
}

await page.screenshot({ path: shot });
console.log(`\nscreenshot: ${resolve(shot)}`);
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
