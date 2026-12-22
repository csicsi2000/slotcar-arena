import * as THREE from 'three';
import { CAR_COLORS, driftAngle, sanitizeDesign } from '../core/types';
import type { CarVisual, Vec2 } from '../core/types';
import { PHYSICS } from '../physics/CarPhysics';
import type { TrackModel } from '../track/TrackModel';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { batchStatic, keepUnbatched } from './batchStatic';
import { MarshalHands } from './MarshalHand';
import { cosmeticsKey, racingNumberLabel, type Cosmetics, type FinishId, type LiveryId } from '../core/Cosmetics';

interface CarObject {
  group: THREE.Group;
  ring: THREE.Mesh;
  alert: THREE.Mesh;
  /** The four wheels drawn as instances, one InstancedMesh per wheel part. */
  wheels: WheelSet;
  brakeGlows: THREE.Mesh[];
  /** Push-to-pass: a rear glow, blue and flickering on boost, green with
   * the DRS open. */
  pushGlow: THREE.Sprite;
  sparks: THREE.Mesh[];
  /** Night headlights: two glowing bulbs, a road pool and a local-only spot. */
  headlights: THREE.Object3D;
  spot: THREE.SpotLight;
  label: THREE.Sprite;
  labelKey: string;
  /** colour|style the body was built for — rebuilt when the driver changes it. */
  buildKey: string;
  /** Glow-finish paint: brighter on night circuits. */
  glowMats: THREE.MeshStandardMaterial[];
  /** Parts that stand right in the driver's line of sight (halo post, hood
   * blower): hidden while this car is seen from its own cockpit. */
  cockpitHide: THREE.Object3D[];
  disposables: { dispose(): void }[];
}

/**
 * The four wheels of a car. Each wheel is seven parts (tyre, sidewall, rim,
 * hub, three spokes); drawn one by one that was 28 draw calls per car (56 with
 * shadows). Every part is one InstancedMesh with four instances instead, and
 * the spin is applied to the instance matrices.
 */
class WheelSet {
  spin = 0;
  private readonly parts: THREE.InstancedMesh[];
  private readonly matrix = new THREE.Matrix4();
  private readonly rotation = new THREE.Quaternion();
  private readonly unit = new THREE.Vector3(1, 1, 1);
  private readonly axis = new THREE.Vector3(0, 0, 1);

  constructor(parts: THREE.InstancedMesh[], private readonly centres: THREE.Vector3[]) {
    this.parts = parts;
    this.update();
  }

  /** Turn the wheels by `angle` radians (negative rolls forward). */
  turn(angle: number): void {
    if (angle === 0) return;
    this.spin = (this.spin + angle) % (Math.PI * 2);
    this.update();
  }

  private update(): void {
    this.rotation.setFromAxisAngle(this.axis, this.spin);
    this.centres.forEach((centre, i) => {
      this.matrix.compose(centre, this.rotation, this.unit);
      for (const part of this.parts) part.setMatrixAt(i, this.matrix);
    });
    for (const part of this.parts) {
      part.instanceMatrix.needsUpdate = true;
      // The instances move inside the car, so the default bounds (from the
      // single template wheel) would cull them wrongly.
      part.frustumCulled = false;
    }
  }
}

/** Visual scale for all cars. Slot cars read far better when they are chunky. */
const CAR_SCALE = 1.45;
/** Cars hover this far over the road surface so tyres never z-fight it. */
const RIDE_HEIGHT = 0.08;
/** Rough body box (metres, as drawn) for resting a rolled or flipped car on
 * its side, nose or roof. */
const BODY_HALF_WIDTH = 0.95;
const BODY_HALF_LENGTH = 2.1;
const BODY_HEIGHT = 1.05;

function numberTexture(label: string, accentHex: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);

  // Roundel decal with metallic rim
  ctx.beginPath();
  ctx.arc(64, 64, 56, 0, Math.PI * 2);
  ctx.fillStyle = '#f6f9ff';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#' + accentHex.toString(16).padStart(6, '0');
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(64, 64, 48, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#101520';
  ctx.stroke();

  ctx.fillStyle = '#0d111a';
  ctx.font = `italic bold ${label.length > 1 ? 58 : 70}px Rajdhani, Impact, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 62, 68, 84);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Name tag drawn above each car so racers can tell who is who. */
function nameTexture(name: string, accentHex: number, local: boolean, position = 0): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 112;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 56px Rajdhani, Inter, sans-serif';
  // High-contrast markers lead with the race position, the same number the
  // standings show, so a car is never told apart by its paint alone.
  const tag = position > 0 ? `P${position} ` : '';
  const text = tag + (name.length > 16 ? `${name.slice(0, 15)}…` : name);
  const width = Math.min(500, ctx.measureText(text).width + 64);
  const x0 = (512 - width) / 2;
  const contrast = position > 0;
  ctx.fillStyle = contrast ? '#000' : local ? 'rgba(10,40,52,0.88)' : 'rgba(10,13,20,0.82)';
  ctx.beginPath();
  ctx.roundRect(x0, 14, width, 84, 20);
  ctx.fill();
  ctx.fillStyle = '#' + accentHex.toString(16).padStart(6, '0');
  ctx.beginPath();
  ctx.roundRect(x0, 14, 18, 84, [20, 0, 0, 20]);
  ctx.fill();
  if (local || contrast) {
    ctx.strokeStyle = local ? (contrast ? '#ffe600' : '#2ee6ff') : '#fff';
    ctx.lineWidth = contrast ? 7 : 5;
    ctx.beginPath();
    ctx.roundRect(x0 + 3.5, 17.5, width - 7, 77, 18);
    ctx.stroke();
  }
  ctx.fillStyle = contrast ? '#fff' : '#f4f7fc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256 + 9, 58, width - 40);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft round glow used for the headlight bulbs at night. */
/** A car-shaped blur: dark under the floorpan, gone just past the wheels. */
function contactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  // Stacked, shrinking boxes: a blur that needs no canvas filter support.
  ctx.fillStyle = 'rgba(255,255,255,0.13)';
  for (let i = 0; i < 12; i++) ctx.fillRect(i, i * 0.85, 64 - i * 2, 48 - i * 1.7);
  return new THREE.CanvasTexture(canvas);
}

function headGlowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,250,225,1)');
  grad.addColorStop(0.35, 'rgba(255,240,190,0.75)');
  grad.addColorStop(1, 'rgba(255,220,140,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

/**
 * The pair of light pools a car throws down the road ahead: two elongated
 * warm gradients fading out with distance, drawn left (at the lamps) to
 * right (far ahead) so the texture maps straight onto a flat plane.
 */
function headlightPoolTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 128);
  const pool = (x: number, y: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(2.7, 1);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 40);
    grad.addColorStop(0, 'rgba(255,246,210,0.85)');
    grad.addColorStop(0.42, 'rgba(255,228,150,0.35)');
    grad.addColorStop(1, 'rgba(255,214,120,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, 40, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  pool(62, 40);
  pool(62, 88);
  const wash = ctx.createLinearGradient(0, 0, 256, 0);
  wash.addColorStop(0, 'rgba(255,236,180,0.18)');
  wash.addColorStop(0.55, 'rgba(255,228,160,0.06)');
  wash.addColorStop(1, 'rgba(255,220,150,0)');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 26, 256, 76);
  return new THREE.CanvasTexture(canvas);
}

export function extrudeProfile(pts: [number, number][], width: number, bevel = 0.05): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  pts.forEach(([x, y], i) => {
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  const depth = Math.max(0.05, width - bevel * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 12,
  });
  geo.translate(0, 0, -depth / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Placement of the racing-number decals for each body style. The planes
 * hover a small fixed distance off the bodywork — like the track's flat
 * decals — instead of touching it: a decal that intersects the sculpted
 * body z-fights with the paint and flickers as the car drives. The
 * tilted styles (0 and 2) pitch the roundel to follow the nose slope so
 * the gap stays small and even along the whole decal, and the side
 * numbers sit just proud of each style's widest flank panel.
 */
export const NUMBER_DECALS: Record<number, {
  /** Nose/roof roundel: centre x, height y, pitch in radians (+ dips the
   * nose-ward edge down) and edge length. */
  top: { x: number; y: number; tilt: number; size: number };
  /** Flank numbers: centre x/y and |z| just clear of the body side.
   * Null for the open-wheeler, whose flanks are bare wheels. */
  side: { x: number; y: number; z: number; size: number } | null;
}> = {
  0: { top: { x: 0.70, y: 0.66, tilt: 0.12, size: 0.48 }, side: null },
  1: { top: { x: -0.20, y: 1.125, tilt: 0, size: 0.54 }, side: { x: -0.08, y: 0.51, z: 0.70, size: 0.42 } },
  2: { top: { x: 0.85, y: 0.65, tilt: 0.113, size: 0.42 }, side: { x: 0.05, y: 0.42, z: 0.72, size: 0.42 } },
  3: { top: { x: -0.21, y: 1.165, tilt: 0, size: 0.54 }, side: { x: 0.05, y: 0.48, z: 0.71, size: 0.42 } },
  4: { top: { x: -0.5, y: 1.23, tilt: 0, size: 0.6 }, side: { x: -0.05, y: 0.52, z: 0.72, size: 0.38 } },
  5: { top: { x: 0.7, y: 0.66, tilt: 0.05, size: 0.5 }, side: { x: -0.1, y: 0.42, z: 0.73, size: 0.38 } },
  6: { top: { x: 0.8, y: 0.68, tilt: 0.0666, size: 0.44 }, side: null },
};

/** Material slots a data-driven body part can be painted with. */
export type BodyMaterial = 'body' | 'dark' | 'glass' | 'accent' | 'carbon' | 'chrome' | 'head';

/** One extruded side-profile panel of a body: outline in the car's x/y
 * plane (x forward, y up), extruded `width` across and centred on z. */
export interface BodyPart {
  pts: [number, number][];
  width: number;
  bevel: number;
  /** Lateral offset; the part is mirrored to -z when `mirror` is set. */
  z?: number;
  mirror?: boolean;
  mat: BodyMaterial;
}

/** A detail box: [size], [position] (mirrored to -z when `mirror` is set). */
export interface BodyBox {
  size: [number, number, number];
  pos: [number, number, number];
  mat: BodyMaterial;
  mirror?: boolean;
}

/**
 * The newer body styles are pure data, so the decal tests can check the
 * very geometry the renderer builds. Styles 0–3 are the original hand-built
 * bodies inside build().
 */
export const DATA_BODIES: Record<number, { parts: BodyPart[]; boxes: BodyBox[] }> = {
  // Style 4: Rally hatch — short boxy hatchback, roof scoop, light pod, mud flaps.
  4: {
    parts: [
      { pts: [[-1.2, 0.26], [1.3, 0.26], [1.36, 0.5], [1.12, 0.66], [0.5, 0.7], [-1.18, 0.74], [-1.24, 0.6]], width: 1.34, bevel: 0.07, mat: 'body' },
      { pts: [[-1.1, 0.72], [0.5, 0.68], [0.12, 1.12], [-1.02, 1.14]], width: 1.1, bevel: 0.05, mat: 'glass' },
      { pts: [[-1.0, 1.1], [0.14, 1.1], [0.08, 1.17], [-0.96, 1.17]], width: 1.0, bevel: 0.03, mat: 'body' },
    ],
    boxes: [
      { size: [0.24, 0.07, 0.3], pos: [-0.02, 1.235, 0], mat: 'carbon' },     // roof scoop
      { size: [0.3, 0.05, 1.0], pos: [-1.08, 1.2, 0], mat: 'dark' },          // roof spoiler
      { size: [0.08, 0.1, 0.5], pos: [1.38, 0.5, 0], mat: 'head' },           // rally light bar in the grille
      { size: [0.04, 0.22, 0.3], pos: [-1.24, 0.36, 0.6], mat: 'carbon', mirror: true }, // mud flaps
      { size: [2.2, 0.06, 0.06], pos: [0.05, 0.3, 0.69], mat: 'accent', mirror: true },  // sill stripe
    ],
  },
  // Style 5: Can-Am roadster — wide open-top body, wrap windscreen, roll hoop.
  5: {
    parts: [
      { pts: [[-1.36, 0.24], [1.4, 0.24], [1.46, 0.4], [1.1, 0.56], [0.3, 0.6], [-1.2, 0.64], [-1.38, 0.56]], width: 1.4, bevel: 0.06, mat: 'body' },
      { pts: [[0.18, 0.6], [0.34, 0.6], [0.16, 0.86], [0.08, 0.86]], width: 0.9, bevel: 0.02, mat: 'glass' },
      { pts: [[-1.25, 0.62], [-0.55, 0.62], [-0.7, 0.78], [-1.2, 0.76]], width: 0.7, bevel: 0.04, mat: 'dark' },
    ],
    boxes: [
      { size: [0.05, 0.36, 0.05], pos: [-0.45, 0.8, 0.22], mat: 'chrome', mirror: true }, // roll hoop legs
      { size: [0.05, 0.05, 0.5], pos: [-0.45, 0.98, 0], mat: 'chrome' },                  // roll hoop bar
      { size: [0.2, 0.12, 1.36], pos: [-1.3, 0.74, 0], mat: 'carbon' },                   // rear lip spoiler
    ],
  },
  // Style 6: Vintage cigar — slim 1960s open-wheeler, no wings, headrest fairing.
  6: {
    parts: [
      { pts: [[-1.3, 0.3], [1.2, 0.3], [1.5, 0.42], [1.2, 0.56], [0.3, 0.62], [-0.4, 0.64], [-0.9, 0.6], [-1.3, 0.46]], width: 0.62, bevel: 0.08, mat: 'body' },
      { pts: [[-0.75, 0.6], [-0.35, 0.62], [-0.6, 0.86], [-0.8, 0.8]], width: 0.2, bevel: 0.03, mat: 'dark' },
      { pts: [[0.08, 0.62], [0.2, 0.62], [0.06, 0.8], [0.0, 0.8]], width: 0.44, bevel: 0.02, mat: 'glass' },
    ],
    boxes: [
      { size: [0.05, 0.03, 1.38], pos: [0.92, 0.36, 0], mat: 'carbon' },  // front wishbone
      { size: [0.05, 0.03, 1.38], pos: [-0.92, 0.36, 0], mat: 'carbon' }, // rear wishbone
      { size: [1.6, 0.05, 0.02], pos: [0.1, 0.45, 0.34], mat: 'accent', mirror: true }, // flank pinstripes
    ],
  },
};

/** Per-style rig: helmet height, track width of the wheels, where the
 * hood stripe runs (x ranges along the main body's top surface, or null)
 * and where the door mirrors sit (on a surface, never in mid-air). */
interface StyleRig {
  helmetY: number;
  wheelZ: number;
  stripe: [number, number][] | null;
  mirror: { x: number; y: number; z: number } | null;
}
const STYLE_RIG: Record<number, StyleRig> = {
  // Open-wheeler: stripe on the nose only, mirrors on the sidepods.
  0: { helmetY: 0.74, wheelZ: 0.74, stripe: [[0.22, 1.5]], mirror: { x: 0.2, y: 0.68, z: 0.5 } },
  1: { helmetY: 0.82, wheelZ: 0.66, stripe: [[0.5, 1.38], [-1.3, -1.0]], mirror: { x: 0.28, y: 0.78, z: 0.7 } },
  // Prototype: the nose carries the roundel between the fenders, no stripe.
  2: { helmetY: 0.82, wheelZ: 0.66, stripe: null, mirror: { x: 0.22, y: 0.68, z: 0.6 } },
  3: { helmetY: 0.82, wheelZ: 0.66, stripe: [[0.42, 1.34], [-1.32, -0.98]], mirror: { x: 0.28, y: 0.8, z: 0.7 } },
  4: { helmetY: 0.84, wheelZ: 0.66, stripe: null, mirror: { x: 0.36, y: 0.8, z: 0.7 } },
  5: { helmetY: 0.8, wheelZ: 0.68, stripe: null, mirror: { x: 0.4, y: 0.69, z: 0.64 } },
  // Vintage cigar: a single small mirror each side of the cowl.
  6: { helmetY: 0.74, wheelZ: 0.74, stripe: null, mirror: { x: 0.34, y: 0.74, z: 0.3 } },
};

/** Height of an extruded part's outer surface above the outline point at
 * x: the bevel pushes the surface out along the edge normal, which on a
 * sloped edge is more than `bevel` straight up. -Infinity off the part. */
export function profileTopAt(pts: [number, number][], bevel: number, x: number): number {
  let best = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    if (x1 === x2 || x < Math.min(x1, x2) || x > Math.max(x1, x2)) continue;
    const m = (y2 - y1) / (x2 - x1);
    // A near-vertical edge is a bumper face or tail, not a top surface.
    if (Math.abs(m) > 2) continue;
    best = Math.max(best, y1 + (x - x1) * m + bevel * Math.sqrt(1 + m * m));
  }
  return best;
}

/** A thin ribbon laid along a body's top surface over [x0, x1]: a racing
 * stripe that follows the bonnet slope instead of a flat plank that floats
 * over the nose and sinks into the cockpit. */
function surfaceRibbon(pts: [number, number][], bevel: number, x0: number, x1: number, width: number, lift: number): THREE.BufferGeometry {
  const steps = Math.max(2, Math.ceil((x1 - x0) / 0.04));
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps;
    const top = profileTopAt(pts, bevel, x);
    const y = (top === -Infinity ? 0 : top) + lift;
    pos.push(x, y, -width / 2, x, y, width / 2);
    if (i > 0) {
      const a = (i - 1) * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Glow paint: a faint sheen by day, properly lit up on night circuits. */
const GLOW_DAY = 0.12;
const GLOW_NIGHT = 0.85;
/** The garage turntable shows the glow halfway, so it can be seen at all. */
const GLOW_PREVIEW = 0.55;

/**
 * Re-surface the paint materials for a finish. Everything stays in the
 * car's own two paint materials, so a finish costs no extra draw calls.
 * Returns true for the glow finish (the caller keeps its materials to
 * switch with the night).
 */
export function applyFinish(mats: THREE.MeshPhysicalMaterial[], finish: FinishId | undefined, glow: number): boolean {
  const white = new THREE.Color(0xffffff);
  mats.forEach((mat, i) => {
    switch (finish) {
      case 'metallic':
        mat.color.offsetHSL(0, -0.04, 0.05);
        Object.assign(mat, { roughness: 0.3, metalness: 0.82, clearcoat: 0.55, clearcoatRoughness: 0.2 });
        break;
      case 'matte':
        mat.color.offsetHSL(0, -0.08, -0.04);
        Object.assign(mat, { roughness: 0.86, metalness: 0.04, clearcoat: 0, clearcoatRoughness: 1 });
        break;
      case 'chrome':
        // Without an environment map a true mirror renders black: keep it
        // bright and lean on the clear coat for the highlights.
        mat.color.lerp(white, i === 0 ? 0.55 : 0.4);
        Object.assign(mat, { roughness: 0.1, metalness: 0.78, clearcoat: 1, clearcoatRoughness: 0.03 });
        break;
      case 'gold':
        mat.color.set(i === 0 ? 0xffc53d : 0xc8902a);
        Object.assign(mat, { roughness: 0.2, metalness: 0.8, clearcoat: 0.8, clearcoatRoughness: 0.1 });
        break;
      case 'glow':
        mat.emissive.copy(mat.color);
        mat.emissiveIntensity = glow;
        mat.userData.glow = true;
        Object.assign(mat, { roughness: 0.35, metalness: 0.2 });
        break;
      default:
        break;
    }
  });
  return finish === 'glow';
}

/** The x range over which an outline has a top surface, a little inset. */
function topRange(pts: [number, number][], bevel: number): [number, number] | null {
  const xs = pts.map(([x]) => x);
  const min = Math.min(...xs);
  const max = Math.max(...xs);
  let best: [number, number] | null = null;
  let start: number | null = null;
  for (let x = min; x <= max + 1e-9; x += 0.02) {
    const ok = profileTopAt(pts, bevel, x) > -Infinity;
    if (ok && start === null) start = x;
    if ((!ok || x + 0.02 > max + 1e-9) && start !== null) {
      const end = ok ? x : x - 0.02;
      if (!best || end - start > best[1] - best[0]) best = [start, end];
      start = null;
    }
  }
  return best && best[1] - best[0] > 0.3 ? [best[0] + 0.06, best[1] - 0.06] : null;
}

/** Livery stripes laid on a body outline (one material, so one draw). */
function liveryGeometries(
  livery: LiveryId | undefined, outline: { pts: [number, number][]; bevel: number; width: number },
): THREE.BufferGeometry[] {
  if (!livery || livery === 'none') return [];
  const range = topRange(outline.pts, outline.bevel);
  if (!range) return [];
  const [x0, x1] = range;
  const w = outline.width;
  const ribbon = (z: number, width: number) =>
    surfaceRibbon(outline.pts, outline.bevel, x0, x1, width, 0.012).translate(0, 0, z);
  switch (livery) {
    case 'twin': return [ribbon(w * 0.2, Math.min(0.12, w * 0.16)), ribbon(-w * 0.2, Math.min(0.12, w * 0.16))];
    case 'centre': return [ribbon(0, w * 0.42)];
    case 'pinstripe': return [ribbon(w * 0.33, 0.035), ribbon(-w * 0.33, 0.035), ribbon(w * 0.26, 0.02), ribbon(-w * 0.26, 0.02)];
    case 'side': {
      // A band along each flank, clear of the wheel arches.
      const length = Math.min(1.0, (x1 - x0) * 0.5);
      const cx = Math.max(-0.05, Math.min(0.05, (x0 + x1) / 2));
      const ys = outline.pts.map(([, y]) => y);
      const y = Math.min(...ys) + Math.min(0.14, (Math.max(...ys) - Math.min(...ys)) * 0.3);
      return [1, -1].map((side) => {
        const g = new THREE.PlaneGeometry(length, 0.08);
        g.deleteAttribute('uv');
        if (side < 0) g.rotateY(Math.PI);
        return g.translate(cx, y, side * (w / 2 + 0.006));
      });
    }
    default: return [];
  }
}

/** Visual body style for a car: its chosen design, or the classic one. */
export function styleOf(visual: { colorIndex: number; design?: number }): number {
  return sanitizeDesign(visual.design, visual.colorIndex);
}

/**
 * The driver's eye in world units relative to the car's origin (x forward,
 * y up), for the cockpit camera: just in front of the helmet centre, at
 * visor height, so the camera is literally inside the driver's head.
 */
export function cockpitEye(style: number): { x: number; y: number } {
  const rig = STYLE_RIG[style] ?? STYLE_RIG[0];
  return { x: (-0.18 + 0.14) * CAR_SCALE, y: (rig.helmetY + 0.1) * CAR_SCALE + RIDE_HEIGHT };
}

/** Instantiates and positions detailed 3D slot cars with sculpted bodies and details. */
/** Turn a freshly built car into a translucent time-trial ghost. Every car
 * owns its own materials, so this never leaks onto a real car. */
function makeGhost(group: THREE.Group): void {
  group.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      mat.transparent = true;
      mat.opacity = Math.min(mat.opacity, 1) * 0.34;
      mat.depthWrite = false;
    }
  });
}

export class CarRenderer {
  readonly group = new THREE.Group();
  private cars = new Map<number, CarObject>();
  /** Night maps switch on every car's lamps and road-light pools. */
  private night = false;
  /** Accessibility: bold, position-numbered name tags. */
  private contrastMarkers = false;
  /** The marshal's hands that put deslotted cars back. */
  private hands = new MarshalHands();
  private lastTime = 0;

  constructor() {
    this.group.add(this.hands.group);
  }

  setContrastMarkers(on: boolean): void {
    this.contrastMarkers = on;
  }

  /** Toggle the night lighting rig (headlight bulbs, road pools, spot light). */
  setNight(night: boolean): void {
    if (this.night === night) return;
    this.night = night;
    for (const obj of this.cars.values()) {
      obj.headlights.visible = night;
      obj.spot.visible = night;
      for (const mat of obj.glowMats) mat.emissiveIntensity = night ? GLOW_NIGHT : GLOW_DAY;
    }
  }

  /** A stand-alone model of a car for the menu's garage preview: the same
   * body the race draws, without the race-only bits (ring, tag, sparks). */
  buildModel(colorIndex: number, style: number, cosmetics?: Cosmetics): { group: THREE.Group; dispose(): void } {
    const obj = this.build(colorIndex, style, cosmetics);
    for (const mat of obj.glowMats) mat.emissiveIntensity = GLOW_PREVIEW;
    obj.headlights.visible = false;
    for (const node of [obj.ring, obj.alert, obj.label, ...obj.sparks, ...obj.brakeGlows]) node.visible = false;
    return { group: obj.group, dispose: () => obj.disposables.forEach((d) => d.dispose()) };
  }

  private build(colorIndex: number, style: number, cosmetics?: Cosmetics): CarObject {
    const color = CAR_COLORS[colorIndex % CAR_COLORS.length];
    const rig = STYLE_RIG[style] ?? STYLE_RIG[0];
    const group = new THREE.Group();
    // Vehicle orientation order: yaw about the world up axis, then pitch
    // about the car's own lateral axis, then roll about its forward axis
    // (three.js applies the last-listed axis first, in local space). The
    // default 'XYZ' order would roll about the WORLD x axis, which is only
    // the car's forward axis when the heading happens to point that way.
    group.rotation.order = 'YZX';
    const disposables: { dispose(): void }[] = [];

    const addMesh = (
      geo: THREE.BufferGeometry, pos: [number, number, number], mat: THREE.Material,
      castShadow = true,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(...pos);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      group.add(mesh);
      disposables.push(geo);
      return mesh;
    };

    const addBox = (
      size: [number, number, number], pos: [number, number, number], mat: THREE.Material,
      castShadow = true,
    ): THREE.Mesh => addMesh(new THREE.BoxGeometry(...size), pos, mat, castShadow);

    const bodyMat = new THREE.MeshPhysicalMaterial({
      color, roughness: 0.2, metalness: 0.38, clearcoat: 0.92, clearcoatRoughness: 0.12,
    });
    const secondaryColor = new THREE.Color(color).offsetHSL(0.04, 0.08, -0.18);
    const bodyDarkMat = new THREE.MeshPhysicalMaterial({
      color: secondaryColor, roughness: 0.28, metalness: 0.42, clearcoat: 0.7,
    });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xf4f7fc, roughness: 0.25, metalness: 0.35 });
    const carbonMat = new THREE.MeshStandardMaterial({ color: 0x12161f, roughness: 0.5, metalness: 0.45 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xe2e9f5, roughness: 0.15, metalness: 0.92 });
    const copperMat = new THREE.MeshStandardMaterial({ color: 0xd98745, roughness: 0.3, metalness: 0.85 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0d1a29, roughness: 0.08, metalness: 0.25, clearcoat: 1.0, transparent: true, opacity: 0.9,
    });
    const tyreMat = new THREE.MeshStandardMaterial({ color: 0x10131a, roughness: 0.88, metalness: 0.08 });
    const tyreWallMat = new THREE.MeshStandardMaterial({ color: 0x1c212c, roughness: 0.78 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xdce4f0, roughness: 0.2, metalness: 0.92 });
    const discMat = new THREE.MeshStandardMaterial({ color: 0x7b8494, roughness: 0.35, metalness: 0.8 });
    const caliperMat = new THREE.MeshStandardMaterial({ color: 0xff3b5c, roughness: 0.35 });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff8e2 });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2238 });
    headMat.color.multiplyScalar(1.6);
    tailMat.color.multiplyScalar(1.8);
    const brakeGlowMat = new THREE.MeshBasicMaterial({
      color: 0xff5533, transparent: true, opacity: 0.85,
    });
    brakeGlowMat.color.multiplyScalar(2.2);

    applyFinish([bodyMat, bodyDarkMat], cosmetics?.finish, this.night ? GLOW_NIGHT : GLOW_DAY);
    disposables.push(
      bodyMat, bodyDarkMat, accentMat, carbonMat, chromeMat, copperMat,
      glassMat, tyreMat, tyreWallMat, rimMat, discMat, caliperMat,
      headMat, tailMat, brakeGlowMat,
    );

    // Soft contact shadow keeps the cars grounded on the track.
    const shadowGeo = new THREE.PlaneGeometry(4, 2.6);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowTex = contactShadowTexture();
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex, color: 0x000000, transparent: true, opacity: 0.62, depthWrite: false,
    });
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.position.y = 0.015;
    group.add(shadow);
    disposables.push(shadowGeo, shadowMat, shadowTex);

    // Slot car guide flag and braided copper pickup shoes under the nose.
    addBox([0.42, 0.06, 0.14], [1.18, 0.07, 0], accentMat);
    addBox([0.34, 0.03, 0.08], [1.16, 0.03, 0.14], copperMat);
    addBox([0.34, 0.03, 0.08], [1.16, 0.03, -0.14], copperMat);

    // Flat carbon floorpan & rear diffuser fins.
    addBox([2.72, 0.07, 1.32], [0, 0.22, 0], carbonMat);
    for (const z of [-0.42, -0.14, 0.14, 0.42]) {
      addBox([0.32, 0.12, 0.03], [-1.32, 0.24, z], carbonMat);
    }

    // Dual chrome exhaust tips.
    const exhaustGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.22, 10);
    exhaustGeo.rotateZ(Math.PI / 2);
    addMesh(exhaustGeo, [-1.36, 0.32, 0.24], chromeMat);
    addMesh(exhaustGeo.clone(), [-1.36, 0.32, -0.24], chromeMat);

    // The main body's side profile: the stripe follows its top surface.
    let mainProfile: { pts: [number, number][]; bevel: number } | null = null;
    // The widest body panel, for the livery stripes.
    let outline: { pts: [number, number][]; bevel: number; width: number } | null = null;
    const data = DATA_BODIES[style];
    if (data) {
      const body = data.parts[0];
      if (body) outline = { pts: body.pts, bevel: body.bevel, width: body.width };
      const mats: Record<BodyMaterial, THREE.Material> = {
        body: bodyMat, dark: bodyDarkMat, glass: glassMat, accent: accentMat,
        carbon: carbonMat, chrome: chromeMat, head: headMat,
      };
      for (const part of data.parts) {
        const geo = extrudeProfile(part.pts, part.width, part.bevel);
        addMesh(geo, [0, 0, part.z ?? 0], mats[part.mat]);
        if (part.mirror) addMesh(geo.clone(), [0, 0, -(part.z ?? 0)], mats[part.mat]);
      }
      for (const box of data.boxes) {
        addBox(box.size, box.pos, mats[box.mat]);
        if (box.mirror) addBox(box.size, [box.pos[0], box.pos[1], -box.pos[2]], mats[box.mat]);
      }
    } else if (style === 0) {
      // Style 0: Formula Open-Wheeler — sleek tapered nose, sidepods, airbox & halo
      mainProfile = { pts: [
        [-1.3, 0.24], [1.46, 0.24], [1.54, 0.35], [0.85, 0.56],
        [0.18, 0.64], [-0.55, 0.64], [-0.85, 0.96], [-1.18, 0.92], [-1.32, 0.48],
      ], bevel: 0.06 };
      outline = { ...mainProfile, width: 0.58 };
      const monocoque = extrudeProfile(mainProfile.pts, 0.58, mainProfile.bevel);
      addMesh(monocoque, [0, 0, 0], bodyMat);

      const sidepod = extrudeProfile([
        [-0.95, 0.24], [0.45, 0.24], [0.58, 0.44], [0.35, 0.58], [-0.72, 0.54], [-1.02, 0.38],
      ], 0.34, 0.05);
      addMesh(sidepod, [0, 0, 0.44], bodyDarkMat);
      addMesh(sidepod.clone(), [0, 0, -0.44], bodyDarkMat);

      // Sidepod radiator intakes
      addBox([0.08, 0.2, 0.24], [0.55, 0.41, 0.46], carbonMat);
      addBox([0.08, 0.2, 0.24], [0.55, 0.41, -0.46], carbonMat);

      // Suspension wishbones
      for (const x of [0.95, -0.92]) {
        addBox([0.05, 0.03, 1.38], [x, 0.34, 0], carbonMat);
        addBox([0.05, 0.03, 1.38], [x - 0.12, 0.42, 0], carbonMat);
      }

      // Multi-element front wing
      addBox([0.42, 0.04, 1.56], [1.38, 0.22, 0], carbonMat);
      addBox([0.24, 0.04, 1.52], [1.28, 0.28, 0], accentMat);
      addBox([0.48, 0.22, 0.04], [1.35, 0.28, 0.78], bodyMat);
      addBox([0.48, 0.22, 0.04], [1.35, 0.28, -0.78], bodyMat);

      // High-downforce rear wing
      addBox([0.38, 0.05, 1.24], [-1.28, 1.02, 0], carbonMat);
      addBox([0.24, 0.05, 1.22], [-1.32, 1.14, 0], accentMat);
      addBox([0.48, 0.56, 0.04], [-1.28, 0.92, 0.62], bodyMat);
      addBox([0.48, 0.56, 0.04], [-1.28, 0.92, -0.62], bodyMat);

      // Cockpit opening & halo bar
      addBox([0.62, 0.1, 0.42], [-0.15, 0.64, 0], carbonMat);
      addBox([0.58, 0.04, 0.04], [-0.08, 0.85, 0.2], carbonMat);
      addBox([0.58, 0.04, 0.04], [-0.08, 0.85, -0.2], carbonMat);
      addBox([0.05, 0.22, 0.04], [0.22, 0.74, 0], carbonMat).userData.cockpitHide = true;
    } else if (style === 1) {
      // Style 1: Le Mans GT3 Coupe — sculpted fastback, flared arches & swan-neck wing
      mainProfile = { pts: [
        [-1.35, 0.24], [1.36, 0.24], [1.44, 0.42], [1.18, 0.58],
        [0.55, 0.66], [-1.18, 0.72], [-1.38, 0.66],
      ], bevel: 0.07 };
      outline = { ...mainProfile, width: 1.34 };
      const body = extrudeProfile(mainProfile.pts, 1.34, mainProfile.bevel);
      addMesh(body, [0, 0, 0], bodyMat);

      const cabin = extrudeProfile([
        [-0.95, 0.64], [0.55, 0.62], [0.18, 1.04], [-0.48, 1.04], [-1.08, 0.72],
      ], 1.02, 0.06);
      addMesh(cabin, [0, 0, 0], glassMat);

      const roof = extrudeProfile([
        [-0.52, 1.01], [0.15, 1.01], [0.05, 1.08], [-0.45, 1.08],
      ], 0.88, 0.03);
      addMesh(roof, [0, 0, 0], bodyMat);

      // Wheel arches & side skirts
      addBox([2.1, 0.08, 1.44], [0, 0.25, 0], carbonMat);
      addBox([0.9, 0.05, 0.75], [0.85, 0.64, 0], carbonMat); // Hood vent

      // Swan-neck GT wing
      addBox([0.12, 0.44, 0.04], [-1.16, 0.94, 0.36], carbonMat);
      addBox([0.12, 0.44, 0.04], [-1.16, 0.94, -0.36], carbonMat);
      addBox([0.36, 0.05, 1.42], [-1.24, 1.16, 0], carbonMat);
      addBox([0.44, 0.24, 0.04], [-1.24, 1.12, 0.71], bodyDarkMat);
      addBox([0.44, 0.24, 0.04], [-1.24, 1.12, -0.71], bodyDarkMat);
    } else if (style === 2) {
      // Style 2: LMP Prototype — low wide fenders, dorsal shark fin & bubble canopy
      const deckPts: [number, number][] = [
        [-1.38, 0.24], [1.42, 0.24], [1.48, 0.38], [0.95, 0.56],
        [-1.25, 0.58], [-1.38, 0.48],
      ];
      outline = { pts: deckPts, bevel: 0.06, width: 1.38 };
      const deck = extrudeProfile(deckPts, 1.38, 0.06);
      addMesh(deck, [0, 0, 0], bodyMat);

      // Raised front & rear fender pods
      const frontFender = extrudeProfile([
        [0.35, 0.48], [1.32, 0.38], [1.22, 0.64], [0.55, 0.66],
      ], 0.36, 0.04);
      addMesh(frontFender, [0, 0, 0.48], bodyDarkMat);
      addMesh(frontFender.clone(), [0, 0, -0.48], bodyDarkMat);

      const rearFender = extrudeProfile([
        [-1.32, 0.48], [-0.35, 0.48], [-0.52, 0.68], [-1.26, 0.66],
      ], 0.36, 0.04);
      addMesh(rearFender, [0, 0, 0.48], bodyDarkMat);
      addMesh(rearFender.clone(), [0, 0, -0.48], bodyDarkMat);

      // Teardrop canopy
      const canopy = extrudeProfile([
        [-0.78, 0.54], [0.62, 0.52], [0.22, 0.96], [-0.32, 0.96], [-0.82, 0.62],
      ], 0.76, 0.06);
      addMesh(canopy, [0, 0, 0], glassMat);

      // Dorsal shark fin & wide rear wing
      const fin = extrudeProfile([
        [-1.26, 0.58], [-0.3, 0.92], [-0.45, 1.08], [-1.26, 1.08],
      ], 0.05, 0.01);
      addMesh(fin, [0, 0, 0], accentMat);

      addBox([0.36, 0.05, 1.44], [-1.28, 1.06, 0], carbonMat);
      addBox([0.46, 0.48, 0.04], [-1.26, 0.86, 0.72], bodyMat);
      addBox([0.46, 0.48, 0.04], [-1.26, 0.86, -0.72], bodyMat);
    } else {
      // Style 3: Vintage Muscle Stock Car — aggressive long hood, supercharger & ducktail
      mainProfile = { pts: [
        [-1.36, 0.26], [1.38, 0.26], [1.4, 0.58], [1.26, 0.66],
        [0.42, 0.68], [-1.22, 0.72], [-1.38, 0.66],
      ], bevel: 0.06 };
      outline = { ...mainProfile, width: 1.36 };
      const body = extrudeProfile(mainProfile.pts, 1.36, mainProfile.bevel);
      addMesh(body, [0, 0, 0], bodyMat);

      const greenhouse = extrudeProfile([
        [-0.86, 0.68], [0.44, 0.66], [0.16, 1.08], [-0.54, 1.08], [-0.95, 0.72],
      ], 1.08, 0.05);
      addMesh(greenhouse, [0, 0, 0], glassMat);

      const roof = extrudeProfile([
        [-0.56, 1.05], [0.15, 1.05], [0.06, 1.12], [-0.48, 1.12],
      ], 0.96, 0.03);
      addMesh(roof, [0, 0, 0], bodyMat);

      // Chrome supercharger blower on the hood
      for (const blower of [
        addBox([0.52, 0.14, 0.38], [0.72, 0.72, 0], chromeMat),
        addBox([0.44, 0.1, 0.28], [0.74, 0.82, 0], carbonMat),
        addBox([0.04, 0.1, 0.26], [0.96, 0.82, 0], tailMat),
      ]) blower.userData.cockpitHide = true;

      // Chrome front & rear bumpers + ducktail spoiler
      addBox([0.12, 0.16, 1.4], [1.38, 0.36, 0], chromeMat);
      addBox([0.12, 0.16, 1.4], [-1.36, 0.36, 0], chromeMat);
      addBox([0.18, 0.2, 1.32], [-1.3, 0.78, 0], carbonMat);
    }

    // Front splitter & racing stripe across the hood/roof.
    addBox([0.34, 0.05, 1.44], [1.34, 0.22, 0], carbonMat);
    if (rig.stripe && mainProfile) {
      // Pulled toward the camera in the depth test so the thin ribbon
      // never z-fights with the paint underneath it.
      const stripeMat = accentMat.clone();
      stripeMat.polygonOffset = true;
      stripeMat.polygonOffsetFactor = -2;
      stripeMat.polygonOffsetUnits = -2;
      stripeMat.side = THREE.DoubleSide;
      disposables.push(stripeMat);
      for (const [x0, x1] of rig.stripe) {
        addMesh(surfaceRibbon(mainProfile.pts, mainProfile.bevel, x0, x1, 0.22, 0.006), [0, 0, 0], stripeMat, false);
      }
    }

    // Livery stripes, in one material of their own (one draw call).
    const stripes = outline ? liveryGeometries(cosmetics?.livery, outline) : [];
    if (stripes.length) {
      const gold = cosmetics?.livery === 'pinstripe';
      const liveryMat = new THREE.MeshStandardMaterial({
        color: gold ? 0xffc93c : 0xf4f7fc, roughness: 0.3, metalness: gold ? 0.75 : 0.25,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, side: THREE.DoubleSide,
      });
      disposables.push(liveryMat);
      for (const geo of stripes) addMesh(geo, [0, 0, 0], liveryMat, false);
    }

    // Side mirrors, resting on the bodywork.
    if (rig.mirror) {
      const m = rig.mirror;
      for (const side of [-1, 1]) {
        addBox(style === 6 ? [0.1, 0.08, 0.12] : [0.14, 0.1, 0.18], [m.x, m.y, side * m.z], bodyMat);
      }
    }

    // Driver helmet + visor inside open cockpit (style 0) or visible through glass.
    const helmetGeo = new THREE.SphereGeometry(0.22, 14, 12);
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0xf4f7fc, roughness: 0.2, metalness: 0.3 });
    const helmet = addMesh(helmetGeo, [-0.18, rig.helmetY, 0], helmetMat);
    disposables.push(helmetMat);
    const visorGeo = new THREE.BoxGeometry(0.18, 0.1, 0.32);
    addMesh(visorGeo, [-0.05, helmet.position.y + 0.02, 0], carbonMat);

    // Top racing roundel number + side number decals, hovering just clear
    // of the bodywork so they can never clip into it and z-fight.
    const decal = NUMBER_DECALS[style] ?? NUMBER_DECALS[0];
    const numberTex = numberTexture(racingNumberLabel(cosmetics, colorIndex % CAR_COLORS.length), color);
    const numberGeo = new THREE.PlaneGeometry(decal.top.size, decal.top.size);
    const numberMat = new THREE.MeshBasicMaterial({ map: numberTex, transparent: true, depthWrite: false });
    const topNumber = new THREE.Mesh(numberGeo, numberMat);
    topNumber.rotation.x = -Math.PI / 2;
    // Pitch the roundel with the nose slope (styles 0 and 2) so the gap to
    // the sloped surface stays small along the whole decal.
    topNumber.rotation.y = decal.top.tilt;
    topNumber.rotation.z = -Math.PI / 2;
    topNumber.position.set(decal.top.x, decal.top.y, 0);
    group.add(topNumber);
    disposables.push(numberGeo, numberMat, numberTex);

    if (decal.side) {
      for (const side of [-1, 1]) {
        const sideGeo = new THREE.PlaneGeometry(decal.side.size, decal.side.size);
        const sideNum = new THREE.Mesh(sideGeo, numberMat);
        sideNum.position.set(decal.side.x, decal.side.y, side * decal.side.z);
        if (side < 0) sideNum.rotation.y = Math.PI;
        group.add(sideNum);
        disposables.push(sideGeo);
      }
    }

    // Detailed multi-spoke wheels with brake discs and calipers.
    const tyreGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.32, 24);
    tyreGeo.rotateX(Math.PI / 2);
    const wallGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.33, 20);
    wallGeo.rotateX(Math.PI / 2);
    const rimOuterGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.34, 16);
    rimOuterGeo.rotateX(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.36, 12);
    hubGeo.rotateX(Math.PI / 2);
    const spokeGeo = new THREE.BoxGeometry(0.4, 0.045, 0.35);
    const discGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.06, 16);
    discGeo.rotateX(Math.PI / 2);
    const caliperGeo = new THREE.BoxGeometry(0.1, 0.14, 0.1);
    disposables.push(tyreGeo, wallGeo, rimOuterGeo, hubGeo, spokeGeo, discGeo, caliperGeo);

    const wheelZ = rig.wheelZ;
    const centres: THREE.Vector3[] = [];
    for (const x of [0.92, -0.92]) {
      for (const z of [wheelZ, -wheelZ]) {
        centres.push(new THREE.Vector3(x, 0.36, z));
        // Static brake disc and red caliper inside the wheel
        const disc = new THREE.Mesh(discGeo, discMat);
        disc.position.set(x, 0.36, z * 0.85);
        const caliper = new THREE.Mesh(caliperGeo, caliperMat);
        caliper.position.set(x - 0.1, 0.4, z * 0.86);
        group.add(disc, caliper);
      }
    }
    const spokesGeo = mergeGeometries([0, 1, 2].map((k) => spokeGeo.clone().rotateZ((k * Math.PI) / 3)));
    disposables.push(spokesGeo);
    const wheelParts = ([
      [tyreGeo, tyreMat, true], [wallGeo, tyreWallMat, false], [rimOuterGeo, rimMat, false],
      [hubGeo, caliperMat, false], [spokesGeo, chromeMat, false],
    ] as const).map(([geo, mat, shadow]) => {
      const part = new THREE.InstancedMesh(geo, mat, centres.length);
      part.castShadow = shadow;
      group.add(part);
      return part;
    });
    const wheels = new WheelSet(wheelParts, centres);

    // Headlights & glowing brake/tail lights
    addBox([0.12, 0.12, 0.26], [1.38, 0.44, 0.44], headMat);
    addBox([0.12, 0.12, 0.26], [1.38, 0.44, -0.44], headMat);
    addBox([0.08, 0.1, 0.3], [-1.36, 0.48, 0.42], tailMat);
    addBox([0.08, 0.1, 0.3], [-1.36, 0.48, -0.42], tailMat);

    const brakeGlows: THREE.Mesh[] = [];
    for (const z of [0.42, -0.42]) {
      const glow = addBox([0.14, 0.16, 0.36], [-1.38, 0.48, z], brakeGlowMat, false);
      glow.visible = false;
      brakeGlows.push(glow);
    }

    // Night lamps: a soft glow at each headlight, a warm pool thrown down the
    // road, and a single spot light that actually lifts the tarmac ahead of
    // the local driver's car. Everything is a child of the car, so it banks,
    // pitches and turns with the body.
    const headlights = new THREE.Group();
    const glowTex = headGlowTexture();
    const glowMat = new THREE.SpriteMaterial({
      map: glowTex, color: 0xfff4d0, transparent: true, opacity: 0.92,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    for (const z of [0.44, -0.44]) {
      const bulb = new THREE.Sprite(glowMat);
      bulb.position.set(1.46, 0.44, z);
      bulb.scale.set(0.42, 0.42, 1);
      headlights.add(bulb);
    }
    const poolGeo = new THREE.PlaneGeometry(7.0, 2.4);
    poolGeo.rotateX(-Math.PI / 2);
    const poolTex = headlightPoolTexture();
    const poolMat = new THREE.MeshBasicMaterial({
      map: poolTex, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    });
    const pool = new THREE.Mesh(poolGeo, poolMat);
    pool.position.set(4.0, 0.02, 0);
    pool.renderOrder = 3;
    headlights.add(pool);
    const spotTarget = new THREE.Object3D();
    spotTarget.position.set(8, -0.4, 0);
    const spot = new THREE.SpotLight(0xfff0c8, 80, 18, 0.55, 0.75, 2);
    spot.position.set(1.42, 0.5, 0);
    spot.target = spotTarget;
    headlights.add(spotTarget, spot);
    headlights.visible = this.night;
    group.add(headlights);
    disposables.push(glowTex, glowMat, poolTex, poolGeo, poolMat);

    // Push-to-pass glow out of the back of the car (its own material, so
    // each car can tint it for boost or DRS).
    const pushTex = headGlowTexture();
    const pushMat = new THREE.SpriteMaterial({
      map: pushTex, color: 0x5fb8ff, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const pushGlow = new THREE.Sprite(pushMat);
    pushGlow.position.set(-1.62, 0.4, 0);
    pushGlow.scale.set(1.1, 0.7, 1);
    pushGlow.visible = false;
    group.add(pushGlow);
    disposables.push(pushTex, pushMat);

    // Cornering / slot contact sparks under the car when sliding hard
    const sparkGeo = new THREE.SphereGeometry(0.11, 6, 6);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffd24c });
    disposables.push(sparkGeo, sparkMat);
    const sparks: THREE.Mesh[] = [];
    for (let i = 0; i < 4; i++) {
      const sp = new THREE.Mesh(sparkGeo, sparkMat);
      sp.visible = false;
      group.add(sp);
      sparks.push(sp);
    }

    const ringGeo = new THREE.RingGeometry(1.5, 1.74, 36);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x2ee6ff, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.05;
    group.add(ring);
    disposables.push(ringGeo, ringMat);

    const alertGeo = new THREE.ConeGeometry(0.42, 0.78, 4);
    alertGeo.rotateX(Math.PI);
    const alertMat = new THREE.MeshBasicMaterial({ color: 0xffb02e });
    const alert = new THREE.Mesh(alertGeo, alertMat);
    alert.position.set(0, 2.3, 0);
    group.add(alert);
    disposables.push(alertGeo, alertMat);

    // Screen-space name tag (constant size at any zoom), filled in by sync().
    const labelMat = new THREE.SpriteMaterial({ transparent: true, depthTest: false, sizeAttenuation: false });
    const label = new THREE.Sprite(labelMat);
    label.center.set(0.5, 0);
    label.position.set(0, 1.9, 0);
    label.renderOrder = 10;
    group.add(label);
    disposables.push(labelMat);

    group.scale.setScalar(CAR_SCALE);
    const cockpitHide: THREE.Object3D[] = [];
    group.traverse((node) => { if (node.userData.cockpitHide) cockpitHide.push(node); });
    // Bake the static bodywork into one mesh per material: a car is ~60
    // separate parts otherwise, and with a full field the cars were most of
    // the frame's draw calls. Parts shown, hidden or moved at run time stay
    // separate.
    for (const node of [ring, alert, label, headlights, pushGlow, ...sparks, ...brakeGlows, ...cockpitHide]) keepUnbatched(node);
    disposables.push(...batchStatic(group));
    // Glow paint, wherever batching left it (it may share a merged mesh).
    const glowMats = new Set<THREE.MeshStandardMaterial>();
    group.traverse((node) => {
      const mat = (node as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if ((node as THREE.Mesh).isMesh && mat && !Array.isArray(mat) && mat.userData.glow) glowMats.add(mat);
    });
    return {
      group, ring, alert, wheels, brakeGlows, pushGlow, sparks, headlights, spot, label, labelKey: '',
      buildKey: `${colorIndex}|${style}|${cosmeticsKey(cosmetics)}`, disposables, cockpitHide, glowMats: [...glowMats],
    };
  }

  /** A detailed yellow safety car with lightbar and roof beacons. */
  static createSafetyCar(): { group: THREE.Group; beacon: THREE.Mesh; dispose(): void } {
    const group = new THREE.Group();
    // Same vehicle orientation order as the racing cars: yaw, then pitch,
    // then roll in the car's own frame.
    group.rotation.order = 'YZX';
    const disposables: { dispose(): void }[] = [];
    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: 0xffcf2e, roughness: 0.22, metalness: 0.35, clearcoat: 0.9,
    });
    const blackMat = new THREE.MeshStandardMaterial({ color: 0x12161f, roughness: 0.6 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.35 });
    const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x101c2b, roughness: 0.1, metalness: 0.4, clearcoat: 1 });
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b3b });
    const amberBeaconMat = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
    disposables.push(bodyMat, blackMat, stripeMat, glassMat, beaconMat, amberBeaconMat);

    const addMesh = (geo: THREE.BufferGeometry, pos: [number, number, number], mat: THREE.Material): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(...pos);
      mesh.castShadow = true;
      group.add(mesh);
      disposables.push(geo);
      return mesh;
    };
    const add = (size: [number, number, number], pos: [number, number, number], mat: THREE.Material): THREE.Mesh =>
      addMesh(new THREE.BoxGeometry(...size), pos, mat);

    const body = extrudeProfile([
      [-1.4, 0.24], [1.4, 0.24], [1.45, 0.46], [1.18, 0.62],
      [0.48, 0.68], [-1.22, 0.72], [-1.4, 0.64],
    ], 1.38, 0.06);
    addMesh(body, [0, 0, 0], bodyMat);

    const cabin = extrudeProfile([
      [-0.9, 0.66], [0.5, 0.64], [0.18, 1.08], [-0.52, 1.08], [-1.02, 0.72],
    ], 1.08, 0.05);
    addMesh(cabin, [0, 0, 0], glassMat);

    add([2.82, 0.1, 1.42], [0, 0.26, 0], blackMat);
    add([2.1, 0.12, 1.41], [0, 0.46, 0], stripeMat);

    // Roof lightbar base + flashing beacons
    add([0.32, 0.08, 0.96], [-0.15, 1.15, 0], blackMat);
    add([0.28, 0.14, 0.34], [-0.15, 1.22, -0.28], amberBeaconMat);
    const beacon = add([0.28, 0.16, 0.36], [-0.15, 1.22, 0.28], beaconMat);

    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 18);
    wheelGeo.rotateX(Math.PI / 2);
    for (const x of [0.95, -0.95]) for (const z of [0.66, -0.66]) {
      const wheel = new THREE.Mesh(wheelGeo, blackMat);
      wheel.position.set(x, 0.36, z);
      group.add(wheel);
    }
    disposables.push(wheelGeo);
    group.scale.setScalar(CAR_SCALE);
    group.visible = false;
    return { group, beacon, dispose: () => disposables.forEach((d) => d.dispose()) };
  }

  /** Hide the line-of-sight parts of the car seen from its own cockpit
   * (`carId`), and show them on every other car. Null: show them all. */
  setCockpit(carId: number | null): void {
    for (const [id, obj] of this.cars) {
      const visible = id !== carId;
      for (const part of obj.cockpitHide) part.visible = visible;
    }
  }

  /** Stop every marshal mid-reach (new track or session). */
  resetHands(): void {
    this.hands.hideAll();
  }

  sync(visuals: CarVisual[], localId: number | number[], track: TrackModel, time: number): void {
    const dt = Math.min(0.1, Math.max(0, time - this.lastTime));
    this.lastTime = time;
    const locals = new Set(Array.isArray(localId) ? localId : [localId]);
    const ids = new Set(visuals.map((v) => v.id));
    for (const [id, obj] of this.cars) {
      if (!ids.has(id)) {
        obj.label.material.map?.dispose();
        obj.group.removeFromParent();
        obj.disposables.forEach((d) => d.dispose());
        this.cars.delete(id);
      }
    }

    for (const visual of visuals) {
      let obj = this.cars.get(visual.id);
      const style = styleOf(visual);
      const buildKey = `${visual.colorIndex}|${style}|${cosmeticsKey(visual.cosmetics)}|${visual.ghost ? 'ghost' : 'car'}`;
      if (obj && obj.buildKey !== buildKey) {
        // The driver picked another paint or body between sessions.
        obj.label.material.map?.dispose();
        obj.group.removeFromParent();
        obj.disposables.forEach((d) => d.dispose());
        this.cars.delete(visual.id);
        obj = undefined;
      }
      if (!obj) {
        obj = this.build(visual.colorIndex, style, visual.ghost ? undefined : visual.cosmetics);
        obj.buildKey = buildKey;
        if (visual.ghost) makeGhost(obj.group);
        this.cars.set(visual.id, obj);
        this.group.add(obj.group);
      }
      // A finished car has been lifted off the track: it is not drawn, so it
      // can never hide the drivers who are still racing.
      obj.group.visible = !visual.parked;
      if (visual.parked) continue;
      const sample = visual.deslotted ? null : track.sampleAt(visual.s);
      const pos: Vec2 = visual.deslotted
        ? visual.world
        : track.pointAt(visual.s, visual.lateral);
      // On a lane-change branch the car yaws to follow the moulded slot.
      const angle = visual.deslotted ? visual.worldAngle : track.headingAt(visual.s) + (visual.yawOffset ?? 0);
      const y = visual.deslotted ? (visual.worldY ?? 0) : track.surfaceY(visual.s, visual.lateral);
      // A rolled or pitched body rests on its side, roof or nose, so lift it
      // by how far its lowest corner would otherwise sink into the surface.
      const roll = visual.deslotted ? (visual.roll ?? 0) : 0;
      const pitch = visual.deslotted ? (visual.pitch ?? 0) : 0;
      const lift = visual.deslotted
        ? BODY_HALF_WIDTH * Math.abs(Math.sin(roll)) + BODY_HALF_LENGTH * Math.abs(Math.sin(pitch))
          + BODY_HEIGHT * Math.max(0, -Math.cos(roll) * Math.cos(pitch))
        : 0;
      const held = visual.ghost ? 0
        : this.hands.step(visual.id, dt, visual.deslotted, !visual.falling, pos.x, y, pos.z, angle);
      obj.group.position.set(pos.x, y + RIDE_HEIGHT + lift + held, pos.z);
      // Yaw, then pitch, then roll about the car's own axes — so a car that
      // has spun round still rolls over its own side, not the world's.
      obj.group.rotation.order = 'YZX';

      // Oversteer slip: the tail steps out, so the nose points INTO the
      // corner (heading +sign(k)·angle from the tangent — rotation.y is the
      // negated heading, hence the minus). One shared curve (driftAngle)
      // drives this, the roll below and the cockpit camera, so all three
      // always agree; it starts as soon as the corner eats into the grip
      // budget, so a car that is merely a bit too fast already drifts like a
      // real Carrera Digital 124 pivoting on its guide pin.
      const slipHeading = !visual.deslotted && sample
        ? driftAngle(sample.curvature, visual.slide, visual.gripLoad, visual.speed, PHYSICS.maxSpeed)
        : 0;
      obj.group.rotation.y = -angle - slipHeading;
      // Pitch: the body follows the track gradient — nose up on a climb, down
      // on a descent — instead of sitting horizontal on slopes. Off the slot
      // the free car's pitch comes from the physics (tipping off a deck,
      // tumbling, bouncing on landing).
      obj.group.rotation.z = visual.deslotted ? pitch : track.slopeAt(visual.s, visual.lateral);
      // Roll: weight transfer banks a drifting car toward the outside of the
      // corner, curvature-signed like the slip yaw above.
      // On banked corners the whole car leans with the road (+lateral is the
      // car's local -Z, so a bank lowering +lateral is a negative X roll).
      obj.group.rotation.x = !visual.deslotted && sample ? slipHeading * 0.22 - track.bankAt(visual.s) : roll;

      const isLocal = locals.has(visual.id);
      // Lamps only burn at night, never on a time-trial ghost. The real spot
      // light is kept to the local driver so eight rigs never overwhelm the
      // light budget; everyone else still gets the cheap glowing pool.
      const headOn = this.night && !visual.ghost;
      obj.headlights.visible = headOn;
      obj.spot.visible = headOn && isLocal;
      // The ring marks a place on the road: it must not tumble with the car.
      obj.ring.visible = isLocal && !visual.ghost && !visual.deslotted;

      const position = this.contrastMarkers && !visual.ghost ? visual.position : 0;
      const key = `${visual.name}|${isLocal}|${position}`;
      if (key !== obj.labelKey) {
        const mat = obj.label.material;
        mat.map?.dispose();
        mat.map = nameTexture(visual.name, CAR_COLORS[visual.colorIndex % CAR_COLORS.length], isLocal, position);
        mat.needsUpdate = true;
        obj.labelKey = key;
      }
      // sizeAttenuation=false: scale is in screen units, so tags stay readable
      // but small at every zoom level (the group scale also applies).
      const tagScale = this.contrastMarkers ? 0.021 : 0.016;
      obj.label.scale.set(tagScale * (512 / 112), tagScale, 1);
      obj.alert.visible = visual.deslotted;
      if (obj.alert.visible) obj.alert.position.y = 2.3 + Math.sin(time * 5) * 0.18;

      const brakingOrSlowing = visual.slide > 0.15 || visual.inPit || visual.speed < 6;
      for (const glow of obj.brakeGlows) glow.visible = brakingOrSlowing;

      const push = visual.deslotted ? undefined : visual.push;
      obj.pushGlow.visible = !!push;
      if (push) {
        const mat = obj.pushGlow.material;
        const color = push === 'boost' ? 0x5fb8ff : 0x4ee36a;
        if (mat.color.getHex() !== color) mat.color.setHex(color);
        // Boost flickers like an exhaust flame; the DRS glow is steady.
        const flicker = push === 'boost' ? 0.8 + 0.2 * Math.sin(time * 47 + visual.id * 1.7) : 0.75;
        obj.pushGlow.scale.set(1.1 * flicker + 0.3, 0.7 * flicker, 1);
      }

      const showSparks = !visual.deslotted && visual.slide > 0.22 && visual.speed > 8;
      obj.sparks.forEach((sp, i) => {
        sp.visible = showSparks && ((Math.floor(time * 28) + i) % 2 === 0);
        if (sp.visible) {
          const jitter = Math.sin(time * 43 + i * 2.1) * 0.25;
          sp.position.set(-1.1 - (i * 0.22), 0.12 + (i % 2) * 0.08, jitter);
          sp.scale.setScalar(0.6 + visual.slide * 0.9);
        }
      });

      obj.wheels.turn(-visual.speed * 0.018);
    }
  }

  dispose(): void {
    this.hands.dispose();
    for (const obj of this.cars.values()) {
      obj.group.removeFromParent();
      obj.label.material.map?.dispose();
      obj.disposables.forEach((d) => d.dispose());
    }
    this.cars.clear();
    this.group.clear();
  }
}
