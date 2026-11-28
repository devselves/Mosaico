# ESP-Mosaico in 3D

A parametric 3D model of our ESP-Mosaico as we use it: the core, the camera module in the left slot and the Module-Interaction v1.1 board in the right slot. It is the reference body the case gets designed around.

![The model, modules slid out of their sockets](render.jpg)

- Open `index.html` in a browser. It loads three.js from unpkg, so it needs a network connection. There are no build steps.
- Every dimension can be edited in the sidebar, and each one is tagged with its source. Change one and the model rebuilds.
- **STL** downloads every visible solid in one file, always assembled, whatever the explode slider shows. Use it as a reference body in other CAD, not as a print: the parts overlap where pins enter sockets.
- **GLB** downloads the coloured model with the screen and board artwork, for viewers and slides.

## How sure the numbers are

Espressif publishes no mechanical drawing for the ESP-Mosaico. The user guides, the camera and interaction pages and the CNX Software spec list ("Dimensions – TBD") give no outline, thickness or port positions. The numbers come from these sources, best first:

| Tag | Source |
|---|---|
| `datasheet` | The display spec, [H0216F002AMT004](https://dl.espressif.com/AE/H0216F002AMT004-1%20V1%E8%A7%84%E6%A0%BC%E4%B9%A62.16%E5%AF%B8%20480X480%20QSPI%20MIPI%20%20AMOLED.pdf): cover glass 43.3 × 43.3 × 0.7 mm, active area 38.39 × 38.39 mm |
| `wokwi` | Wokwi's board definition, [board.svg and board.json](https://github.com/wokwi/wokwi-boards/tree/main/boards/esp-mosaico), drawn in millimetres: body, screen, USB-C, buttons and the header pin coordinates |
| `photo` | Our photos, [01](../../docs/images/01-device-front.jpg) and [02](../../docs/images/02-device-back-pins.jpg), measured in pixels. Photo 01 is scaled by the 43.3 mm cover glass (10.65 px/mm) and photo 02 by the 2.54 mm header pitch (12.5 px/mm). |
| `render` | Ratios read off Espressif's V1.2 product renders in the [user guide](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s31/esp-mosaico/user_guide.html), using the 2.54 mm socket pitch as the ruler |
| `guess` | Nothing to measure from |

The core outline is still unconfirmed:

- Wokwi draws the body at 44.95 mm, and photo 01 scaled by the glass gives 45.2 mm.
- Wokwi's board is a drawn icon, not a measurement. It draws the glass at 43.5 mm, where the datasheet says 43.3 mm.
- Photo 02 gives 47.5 mm. That reading is probably inflated, because the back plate sits closer to the lens than the header pins used as the ruler and the side walls are in frame. Nobody has checked by how much.
- The two photos also disagree on the core-to-board ratio: 1.16 in photo 01 and 1.22 in photo 02.

Measure the core width and height with calipers before printing anything that has to fit.

| Part | Dimension | Value (mm) | Source | Trust |
|---|---|---|---|---|
| Core | width × height | 44.95 × 44.95 | wokwi; photo 01 gives 45.2, photo 02 47.5 | **±1, measure** |
| | thickness | 12.0 | render: side face against socket pitch, 11.8 | **±1, measure** |
| | plan corner radius | 1.75 | wokwi | ±0.5 |
| | cover glass | 43.3 × 43.3 × 0.7, corner radius 4.7 | datasheet; radius from wokwi | exact |
| | active area | 38.39 × 38.39 | datasheet | exact |
| Bottom edge | USB-C opening | 9.06 × 3.33, centred | wokwi | ±0.2 |
| | POWER (+X) and BOOT (−X) buttons | 8.3 × 2.4 at ±10.1 | wokwi; which is which from the V1.2 back render labels | ±0.3 |
| | port and button centre line | 3.7 above the back face | wokwi (69 % of the edge depth from the front) | ±0.5 |
| | mic and charge LED ports | 3 at x −5.6, 0, 5.6 | render | cosmetic |
| Top edge | AI (function) button | 7.0 × 3.2, x +12.6, 5.3 above the back | x from wokwi, size from render | ±0.5 |
| | speaker slots | 6, from x −16 to −4.5 | render | cosmetic |
| Sides | 2 × 10 sockets | 1.0 square, pitch 2.54, centred 0.25 below the middle | wokwi | ±0.2 |
| | socket rows | 2.5 and 5.04 above the back face | render (60 % and 79 % of the depth from the front) | ±0.5 |
| Back | screws | 4, at x ±19.4, y ±16.0 | photo 02 | ±0.5 |
| | pads GND BOOT RST RX TX 5V GND | row at y −14.5, pitch 2.8 | photo 02 | ±0.5 |
| Camera module | body | 15.0 deep × 44.2 long | photo 01 | ±0.5 |
| | hinge knuckles | stand 1.2 proud of the outer edge | photo 01 | ±0.3 |
| | thickness | 12.0 | guess | **measure** |
| | focus ring | ∅ 11.5, top 3.5 above the module | ∅ photo 01, height a guess | **measure height** |
| | gap to core | 0.3 | photo 01 | ±0.3 |
| Interaction board | PCB | 40.0 deep × 38.9 long × 1.6 | photo 02 by pin pitch; photo 01 agrees | ±0.5 |
| | height of the PCB's back face above the core's back face | 6.5 | guess, from a standard right-angle header | **measure** |
| | mounting holes | ∅ 2.2 at 9.6 and 31.6 from the header edge, y −16.5 and +16.9 | photo 01 | ±0.5 |
| | PIR dome | ∅ 12.5, top 9.0 above the PCB, overhangs the outer edge by about 2 | ∅ photo 01, height a guess | **measure height** |
| | LEDs 0–3, LED 4–5, keys, LDR, IR emitter | positions in `buildBoard` | photo 01 | ±0.5 |

Assembled, the model comes to about 104 × 45 × 17 mm. The PIR dome sets the height, standing about 5 mm proud of the glass.

## Checking a change

`tools/check.mjs` loads the page in headless Chrome and does four things. It fails on any page error, compares each body's bounding box with its dimensions, ray-tests the main bodies for holes, and saves a screenshot.

```sh
cd device/cad
npm i --no-save playwright-core     # once; node_modules/ is ignored
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tools/check.mjs index.html shot.png
```

`SAMPLES_X=10` makes the hole test ten times denser. Use it before trusting a printable part.

## The web twin uses this model

The Twin panel in the web app draws this model, live, from `web/public/models/esp-mosaico.glb`. The parts it drives carry a `role` in `userData`, which glTF keeps as extras: `screen`, `led` (with `index`), `pir`, `lens`, `focus-ring`, and `mosaico` on the root, which also carries the dimensions. Names don't work for this, because GLTFLoader rewrites them.

After changing a dimension or a part, write the GLB again so the twin keeps the same shape:

```sh
cd device/cad
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tools/export-glb.mjs
```

## Frame

All values are in millimetres:

- X points right, towards the interaction board. Y points up, towards the AI button. Z points out of the screen.
- The core is centred on X and Y, and its back face is at Z = 0.
