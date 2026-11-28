// Write the assembled model as a GLB for the web twin (web/lib/twin/three-twin.ts).
// Run it after changing a dimension, so the twin and this model stay the same shape.
//
//   cd device/cad && npm i --no-save playwright-core     (once)
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tools/export-glb.mjs [out.glb]
//
// Default output: ../../web/public/models/esp-mosaico.glb
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const here = new URL('..', import.meta.url).pathname;
const out = resolve(process.argv[2] || resolve(here, '../../web/public/models/esp-mosaico.glb'));
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto('file://' + resolve(here, 'index.html'));
await page.waitForFunction(() => window.__mosaico && window.__mosaico.ready, null, { timeout: 60000 });
const b64 = await page.evaluate(() => window.__mosaico.exportGLB());
await browser.close();
if (errors.length) {
  console.error('page errors:\n' + errors.join('\n'));
  process.exit(1);
}
const buf = Buffer.from(b64, 'base64');
if (buf.toString('ascii', 0, 4) !== 'glTF') {
  console.error('export did not produce a GLB');
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, buf);
console.log(`${out}  ${(buf.length / 1024).toFixed(0)} KB`);
