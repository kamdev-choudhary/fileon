/**
 * The hero's byte block: the first 64 bytes of a file as an 8 × 8 slab of
 * rounded blocks, each raised by its byte value. Signature bytes are gold.
 * Renders on demand; it only moves in answer to loading, pointer or scroll.
 */
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  Group,
  InstancedMesh,
  Matrix4,
  MeshPhysicalMaterial,
  PerspectiveCamera,
  PMREMGenerator,
  Raycaster,
  Scene,
  SpotLight,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const SIDE = 8;
const COUNT = SIDE * SIDE;
const PITCH = 1.04;
const BASE = 0.35;
const RANGE = 1.5;

export interface Terrain {
  setBytes(bytes: Uint8Array, lit: ReadonlySet<number>): void;
  focus(index: number | null): void;
  setTheme(light: boolean): void;
  onHover(cb: (index: number | null) => void): void;
  dispose(): void;
}

export function createTerrain(canvas: HTMLCanvasElement, reducedMotion: boolean): Terrain | null {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.35;

  const camera = new PerspectiveCamera(26, 1, 0.1, 100);
  camera.position.set(0, 0, 28);

  // Studio light: a hard key from the top left, a cool rim from behind.
  const key = new SpotLight(0xffffff, 260, 0, 0.55, 0.65, 1.6);
  key.position.set(-8, 10, 12);
  scene.add(key);
  const rim = new DirectionalLight(0xbcd2ff, 1.6);
  rim.position.set(9, -4, -6);
  scene.add(rim);
  const fill = new DirectionalLight(0xffffff, 0.25);
  fill.position.set(4, -6, 10);
  scene.add(fill);

  const geometry = new RoundedBoxGeometry(0.96, 1, 0.96, 4, 0.09);
  geometry.translate(0, 0.5, 0);
  const material = new MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 0.55,
    roughness: 0.34,
    clearcoat: 1,
    clearcoatRoughness: 0.22,
  });
  const mesh = new InstancedMesh(geometry, material, COUNT);

  // The slab faces the camera, turned into a diamond and tipped back.
  const slab = new Group();
  slab.add(mesh);
  const pose = new Group();
  pose.add(slab);
  slab.rotation.x = Math.PI / 2;
  pose.rotation.z = Math.PI / 4;
  scene.add(pose);

  const from = new Float32Array(COUNT).fill(BASE);
  const to = new Float32Array(COUNT).fill(BASE);
  const now = new Float32Array(COUNT).fill(BASE);
  const colors: Color[] = Array.from({ length: COUNT }, () => new Color(0x15171c));
  let focused: number | null = null;

  // Low and high byte colours: black glass in dark mode, ceramic in light.
  const dark = new Color(0x0c0d10);
  const steel = new Color(0x3a404b);
  let light = false;
  let lastBytes: Uint8Array = new Uint8Array();
  let lastLit: ReadonlySet<number> = new Set();
  const shade = (b: number | undefined, isLit: boolean): Color => {
    if (b === undefined) return light ? new Color(0xdfe3e8) : dark.clone();
    if (isLit) return gold.clone();
    const t = Math.pow(b / 255, 1.4);
    return light ? new Color(0xf4f5f7).lerp(new Color(0x8e97a4), t) : dark.clone().lerp(steel, t);
  };
  const gold = new Color(0xf5c518);
  const tmp = new Color();
  const m = new Matrix4();

  const paint = (): void => {
    for (let i = 0; i < COUNT; i++) {
      const x = ((i % SIDE) - (SIDE - 1) / 2) * PITCH;
      const z = (Math.floor(i / SIDE) - (SIDE - 1) / 2) * PITCH;
      m.makeScale(1, now[i]!, 1).setPosition(x, 0, z);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, i === focused ? tmp.copy(colors[i]!).lerp(gold, 0.6) : colors[i]!);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };

  // Resting tilt, nudged by pointer and scroll.
  const tilt = { x: -0.5, y: 0.42, toX: -0.5, toY: 0.42, spin: 0, toSpin: 0 };

  let raf = 0;
  let tweenStart = 0;
  let tweening = false;

  const tick = (t: number): void => {
    raf = 0;
    let busy = false;

    if (tweening) {
      if (!tweenStart) tweenStart = t;
      const elapsed = t - tweenStart;
      let done = true;
      for (let i = 0; i < COUNT; i++) {
        const delay = ((i % SIDE) + Math.floor(i / SIDE)) * 45;
        const p = Math.min(1, Math.max(0, (elapsed - delay) / 700));
        if (p < 1) done = false;
        const e = 1 - Math.pow(1 - p, 4);
        now[i] = from[i]! + (to[i]! - from[i]!) * e;
      }
      tweening = !done;
      busy ||= tweening;
    }

    for (const [a, b] of [
      ['x', 'toX'],
      ['y', 'toY'],
      ['spin', 'toSpin'],
    ] as const) {
      const d = tilt[b] - tilt[a];
      if (Math.abs(d) > 0.0004) {
        tilt[a] += d * 0.075;
        busy = true;
      }
    }
    pose.rotation.x = tilt.x;
    pose.rotation.y = tilt.y;
    pose.rotation.z = Math.PI / 4 + tilt.spin;

    paint();
    renderer.render(scene, camera);
    if (busy) kick();
  };
  const kick = (): void => {
    if (!raf) raf = requestAnimationFrame(tick);
  };

  const resize = (): void => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w / h < 1 ? 34 : 26;
    camera.updateProjectionMatrix();
    kick();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  const raycaster = new Raycaster();
  const ndc = new Vector2();
  let hoverCb: ((i: number | null) => void) | null = null;
  let lastHover: number | null = null;

  const onMove = (e: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    if (!reducedMotion) {
      tilt.toY = 0.42 + ndc.x * 0.28;
      tilt.toX = -0.5 - ndc.y * 0.2;
    }
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObject(mesh)[0]?.instanceId ?? null;
    if (hit !== lastHover) {
      lastHover = hit;
      focused = hit;
      hoverCb?.(hit);
    }
    kick();
  };
  const onLeave = (): void => {
    tilt.toX = -0.5;
    tilt.toY = 0.42;
    lastHover = null;
    focused = null;
    hoverCb?.(null);
    kick();
  };
  const onScroll = (): void => {
    if (reducedMotion) return;
    tilt.toSpin = Math.min(scrollY, 900) * 0.0007;
    kick();
  };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  addEventListener('scroll', onScroll, { passive: true });

  resize();

  return {
    setBytes(bytes, lit) {
      lastBytes = bytes;
      lastLit = lit;
      for (let i = 0; i < COUNT; i++) {
        const b = bytes[i];
        from[i] = now[i]!;
        to[i] = b === undefined ? 0.12 : BASE + (b / 255) * RANGE;
        colors[i] = shade(b, lit.has(i));
      }
      if (reducedMotion) {
        now.set(to);
        tweening = false;
      } else {
        tweenStart = 0;
        tweening = true;
      }
      kick();
    },
    setTheme(isLight) {
      light = isLight;
      scene.environmentIntensity = light ? 0.9 : 0.35;
      renderer.toneMappingExposure = light ? 1.05 : 0.95;
      material.metalness = light ? 0.15 : 0.55;
      material.roughness = light ? 0.42 : 0.34;
      rim.intensity = light ? 0.6 : 1.6;
      for (let i = 0; i < COUNT; i++) colors[i] = shade(lastBytes[i], lastLit.has(i));
      kick();
    },
    focus(index) {
      focused = index;
      kick();
    },
    onHover(cb) {
      hoverCb = cb;
    },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      removeEventListener('scroll', onScroll);
      geometry.dispose();
      material.dispose();
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}
