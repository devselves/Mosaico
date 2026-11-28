import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { drawFace, faceParams, mixFace, type FaceParams } from './face';
import { radarPoint, radarRingFractions } from './radar';
import type { RadarState } from './types';
import type { TwinSceneTarget } from './scene';

// The live 3D twin: the ESP-Mosaico model from device/cad (exported by device/cad/tools/export-glb.mjs)
// drawn from a TwinSceneTarget (lib/twin/scene.ts). It shows state and never writes to the device.
// Parts are found by the `role` the model gives them (glTF extras), not by name: GLTFLoader rewrites names.
//
// The model is in millimetres with Z up and its core's back face at Z = 0.

export const TWIN_MODEL_URL = '/models/esp-mosaico.glb';

const SCREEN_PX = 480; // the CO5300 is 480 x 480; drawing at that size keeps the device's layout numbers
const SCREEN_FRAME_MS = 1000 / 30;
const MOOD_MS = 400; // same easing time as TwinFace
const SHAKE_MS = 700;
const UP = new THREE.Vector3(0, 0, 1);

export interface TwinView {
  update(target: TwinSceneTarget, radar?: RadarState): void;
  dispose(): void;
}

export interface TwinViewOptions {
  reducedMotion: boolean;
  modelUrl?: string;
}

function disposeMaterial(m: THREE.Material) {
  for (const value of Object.values(m)) if (value instanceof THREE.Texture) value.dispose();
  m.dispose();
}

function freeObject(root: THREE.Object3D) {
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach(disposeMaterial);
    }
  });
}

/** Clone a mesh's material so changing it doesn't change every part that shares it. */
function ownMaterial(mesh: THREE.Mesh): THREE.MeshStandardMaterial | null {
  const m = mesh.material;
  if (Array.isArray(m) || !(m instanceof THREE.MeshStandardMaterial)) return null;
  const own = m.clone();
  mesh.material = own;
  return own;
}

export async function createTwinView(container: HTMLElement, opts: TwinViewOptions): Promise<TwinView> {
  const reduced = opts.reducedMotion;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const pmrem = new THREE.PMREMGenerator(renderer);
  let disposed = false;
  let raf = 0;
  const cleanups: (() => void)[] = [];

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 1, 2000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement);

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    cleanups.forEach((c) => c());
    controls.dispose();
    freeObject(scene);
    scene.environment?.dispose();
    pmrem.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  }

  try {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    const hemi = new THREE.HemisphereLight(0xffffff, 0x445566, 1.2);
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(80, -120, 200);
    const fill = new THREE.DirectionalLight(0x9fc4ff, 0.6);
    fill.position.set(-150, 120, 90);
    scene.add(hemi, key, fill);

    const gltf = await new GLTFLoader().loadAsync(opts.modelUrl ?? TWIN_MODEL_URL);
    const model = gltf.scene;
    if (disposed) {
      // Unmounted while the model loaded: the scene is already freed, so free the model on its own.
      freeObject(model);
      return { update() {}, dispose };
    }
    scene.add(model); // owned by the scene from here, so dispose() frees it
    const found = {
      coreT: 12,
      screen: null as THREE.Mesh | null,
      lens: null as THREE.MeshStandardMaterial | null,
      leds: [] as THREE.MeshStandardMaterial[],
      pir: [] as THREE.MeshStandardMaterial[],
    };
    model.traverse((o) => {
      const role = o.userData?.role;
      if (role === 'mosaico' && typeof o.userData.params?.coreT === 'number') found.coreT = o.userData.params.coreT;
      if (!(o instanceof THREE.Mesh)) return;
      if (role === 'screen') found.screen = o;
      const own = role === 'led' || role === 'pir' || role === 'lens' ? ownMaterial(o) : null;
      if (own && role === 'led') found.leds.push(own);
      if (own && role === 'pir') found.pir.push(own);
      if (own && role === 'lens') found.lens = own;
    });
    const { coreT, leds, pir, lens } = found;
    const screenMesh = found.screen;
    if (!screenMesh) throw new Error('twin model has no screen');

    // The screen: a canvas at the panel's own resolution, unlit like a real AMOLED.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SCREEN_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2D canvas');
    const screenTex = new THREE.CanvasTexture(canvas);
    screenTex.colorSpace = THREE.SRGBColorSpace;
    screenTex.anisotropy = 4;
    (Array.isArray(screenMesh.material) ? screenMesh.material : [screenMesh.material]).forEach(disposeMaterial);
    screenMesh.material = new THREE.MeshBasicMaterial({
      map: screenTex, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2,
    });

    // Pivot at the core's centre, so a tilt turns the device about itself; `jitter` shakes it after a drop.
    const pivot = new THREE.Group();
    const jitter = new THREE.Group();
    model.position.set(0, 0, -coreT / 2);
    jitter.add(model);
    pivot.add(jitter);
    pivot.position.z = coreT / 2;
    scene.add(pivot);

    // A soft shadow on the desk that fades as the device is lifted.
    const sc = document.createElement('canvas');
    sc.width = sc.height = 128;
    const sg = sc.getContext('2d');
    if (sg) {
      const grad = sg.createRadialGradient(64, 64, 4, 64, 64, 64);
      grad.addColorStop(0, 'rgba(0,0,0,0.55)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      sg.fillStyle = grad;
      sg.fillRect(0, 0, 128, 128);
    }
    const shadowMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false });
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(size.x * 1.25, size.y * 1.9), shadowMat);
    shadow.position.set(centre.x, centre.y, -0.2);
    scene.add(shadow);

    // Framing: fit the model's bounding sphere, looking down at it on a desk from the front.
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius;
    const lookFrom = new THREE.Vector3(0.12, -0.72, 0.68).normalize();
    controls.enableZoom = false; // the panel scrolls with the page
    controls.enablePan = false;
    controls.enableDamping = !reduced;
    function fit() {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      const vfov = (camera.fov * Math.PI) / 180;
      const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
      // The model is long and flat, so its bounding sphere over-fits; 0.85 of it fills the panel
      // and still leaves room for a tilt or a lift.
      const dist = (radius * 0.85) / Math.sin(Math.min(vfov, hfov) / 2);
      camera.position.copy(centre).addScaledVector(lookFrom, dist);
      camera.near = dist / 20;
      camera.far = dist * 10;
      camera.updateProjectionMatrix();
      controls.target.copy(centre);
      controls.update();
    }
    fit();

    // State, eased towards each new target.
    let target: TwinSceneTarget | null = null;
    let radar: RadarState | undefined;
    const qTarget = new THREE.Quaternion();
    const upVec = new THREE.Vector3();
    let lift = 0;
    let shakeUntil = 0;
    let wasDropped = false;
    let moodKey = '';
    let moodFrom: FaceParams = faceParams('calm');
    let moodTo: FaceParams = moodFrom;
    let moodStart = 0;
    let shown: FaceParams = moodFrom;

    function drawScreen(now: number) {
      const c = ctx as CanvasRenderingContext2D;
      const W = SCREEN_PX;
      const content = target?.screen ?? { mode: 'off' as const };
      if (content.mode === 'off') {
        c.fillStyle = '#000';
        c.fillRect(0, 0, W, W);
        return;
      }
      c.fillStyle = '#0b1412'; // the device's screen background (ui.lua draw)
      c.fillRect(0, 0, W, W);
      const k = reduced ? 1 : Math.min(1, (now - moodStart) / MOOD_MS);
      shown = mixFace(moodFrom, moodTo, 1 - (1 - k) ** 3);
      const face = reduced ? { ...shown, still: true } : shown;
      const t = reduced ? 0 : now / 1000;
      const text = (s: string, y: number, px: number, colour: string, weight = 400) => {
        c.font = `${weight} ${px}px system-ui, sans-serif`;
        c.fillStyle = colour;
        c.textAlign = 'center';
        c.textBaseline = 'top';
        c.fillText(s, W / 2, y, W - 16);
      };
      if (content.mode === 'face') {
        drawFace(c, face, t, W / 2, W * 0.42, W * 0.28);
        text(content.status, W * 0.82, 20, '#5f8f80');
      } else if (content.mode === 'result') {
        drawFace(c, face, t, W / 2, W * 0.32, W * 0.2);
        text(content.big, W * 0.58, 56, '#ffffff', 600);
        text(content.name, W * 0.74, 24, '#9fd8c4');
      } else if (content.mode === 'device-result') {
        // A result the app didn't make: the layout, but no number to get wrong.
        drawFace(c, face, t, W / 2, W * 0.32, W * 0.2);
        text('Result on the device', W * 0.6, 30, '#ffffff', 600);
        text('not from this app', W * 0.72, 22, '#5f8f80');
      } else {
        const R = W * 0.45;
        c.lineWidth = 2;
        c.strokeStyle = 'rgba(120, 213, 171, 0.35)';
        for (const f of radarRingFractions(radar?.rings)) {
          c.beginPath();
          c.arc(W / 2, W / 2, f * R, 0, Math.PI * 2);
          c.stroke();
        }
        for (const n of radar?.nodes ?? []) {
          if (!Number.isFinite(n.rssi)) continue;
          const p = radarPoint(n.rssi, n.angle);
          c.beginPath();
          c.arc(W / 2 + p.x * R, W / 2 + p.y * R, 7, 0, Math.PI * 2);
          c.fillStyle = n.isNew ? '#f0c060' : n.owned ? '#9fd8c4' : '#5f8f80';
          c.fill();
        }
        drawFace(c, face, t, W / 2, W / 2, 34);
      }
    }

    function applyLight(light: number | null) {
      const k = light == null ? 1 : 0.45 + 0.55 * light; // the room as bright as the LDR says
      hemi.intensity = 1.2 * k;
      key.intensity = 2.2 * k;
      scene.environmentIntensity = 0.8 * k;
    }

    let lastScreen = -Infinity;
    function frame(now: number, dt: number) {
      const tg = target;
      const ease = (rate: number) => (reduced ? 1 : 1 - Math.exp(-dt * rate));
      pivot.quaternion.slerp(qTarget, ease(5));
      lift += ((tg?.lift ?? 0) - lift) * ease(6);
      pivot.position.z = coreT / 2 + lift;
      if (!reduced && now < shakeUntil) {
        const a = (0.05 * (shakeUntil - now)) / SHAKE_MS;
        jitter.rotation.set((Math.random() - 0.5) * a, (Math.random() - 0.5) * a, 0);
      } else jitter.rotation.set(0, 0, 0);
      const pulse = reduced ? 1 : 0.5 + 0.5 * Math.sin(now / 220);
      // The PIR dome is translucent, so its glow needs to be strong to read through the transmission.
      for (const m of pir) m.emissiveIntensity = tg?.motion ? 0.6 + 0.9 * pulse : 0;
      if (lens) lens.emissiveIntensity = tg?.aiming ? 0.6 + 1.2 * pulse : 0;
      shadowMat.opacity = Math.max(0.15, 1 - lift / 25);
      if (now - lastScreen >= SCREEN_FRAME_MS || reduced) {
        drawScreen(now);
        screenTex.needsUpdate = true;
        lastScreen = now;
      }
      controls.update();
      renderer.render(scene, camera);
    }

    const ledBase = leds.map((m) => m.color.clone());
    const pirBase = pir.map((m) => m.color.clone());
    const pirLit = new THREE.Color(1, 0.6, 0.25);
    for (const m of pir) m.emissive.setRGB(1, 0.5, 0.12);
    lens?.emissive.setRGB(0.3, 0.75, 1);

    // Run only while the panel is on screen and the tab is visible; with reduced motion, draw on change.
    let onScreen = true;
    const io = new IntersectionObserver(([e]) => { onScreen = e?.isIntersecting ?? true; });
    io.observe(container);
    const ro = new ResizeObserver(() => { fit(); if (reduced) frame(performance.now(), 0); });
    ro.observe(container);
    cleanups.push(() => io.disconnect(), () => ro.disconnect());
    if (reduced) {
      const redraw = () => frame(performance.now(), 0);
      controls.addEventListener('change', redraw);
      cleanups.push(() => controls.removeEventListener('change', redraw));
    } else {
      let last = performance.now();
      const tick = (now: number) => {
        raf = requestAnimationFrame(tick);
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        if (!onScreen || document.hidden) return;
        frame(now, dt);
      };
      raf = requestAnimationFrame(tick);
    }

    return {
      update(next, nextRadar) {
        if (disposed) return;
        target = next;
        radar = nextRadar;
        if (next.up) qTarget.setFromUnitVectors(upVec.set(next.up.x, next.up.y, next.up.z), UP);
        const mood = next.screen.mode === 'off' ? moodKey : next.screen.mood;
        if (mood && mood !== moodKey) {
          moodFrom = shown;
          moodTo = faceParams(mood);
          moodStart = performance.now();
          moodKey = mood;
        }
        if (next.dropped && !wasDropped) shakeUntil = performance.now() + SHAKE_MS;
        wasDropped = next.dropped;
        // A lit WS2812 reads as its colour, not as a white part with a tint: colour the body and the glow.
        leds.forEach((m, i) => {
          if (next.leds) {
            m.color.setRGB(next.leds[0] / 255, next.leds[1] / 255, next.leds[2] / 255, THREE.SRGBColorSpace);
            m.emissive.copy(m.color);
            m.emissiveIntensity = 2.5;
          } else {
            m.color.copy(ledBase[i] ?? m.color);
            m.emissiveIntensity = 0;
          }
        });
        pir.forEach((m, i) => m.color.copy(next.motion ? pirLit : (pirBase[i] ?? m.color)));
        applyLight(next.light);
        if (reduced) frame(performance.now(), 0);
      },
      dispose,
    };
  } catch (err) {
    dispose();
    throw err;
  }
}
