import * as THREE from 'three';
import { CAR_COLORS } from '../core/types';
import type { Theme, Vec2 } from '../core/types';
import {
  branchProfile, LANE_CHANGE_LENGTH, PIT_BRANCH_LENGTH, PIT_LINE_SWITCH_LENGTH, SAFETY_LANE_LENGTH, type TrackModel,
} from '../track/TrackModel';
import { PropSpace } from './PropSpace';
import { batchStatic, keepUnbatched } from './batchStatic';

interface RibbonOptions {
  colorFn?: (s: number) => number;
  uvRepeat?: number;
  /** Only include a segment when this returns true for its midpoint s. */
  include?: (s: number, y: number) => boolean;
}

function makeRibbonGeometry(
  track: TrackModel,
  startS: number,
  length: number,
  latA: number,
  latB: number,
  yOffset: number,
  closed: boolean,
  options: RibbonOptions = {},
): THREE.BufferGeometry {
  const step = 1.3;
  const count = Math.max(2, Math.ceil(length / step));
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const total = closed ? count : count + 1;
  const uvRepeat = options.uvRepeat ?? 1;

  for (let i = 0; i < total; i++) {
    const s = track.wrapS(startS + (i / count) * length);
    const sample = track.sampleAt(s);
    // Per-edge heights follow the bank of the road.
    positions.push(
      sample.pos.x + sample.normal.x * latA, track.surfaceY(s, latA) + yOffset, sample.pos.z + sample.normal.z * latA,
      sample.pos.x + sample.normal.x * latB, track.surfaceY(s, latB) + yOffset, sample.pos.z + sample.normal.z * latB,
    );
    const hex = options.colorFn ? options.colorFn(s) : 0xffffff;
    const c = new THREE.Color(hex);
    colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
    uvs.push((i / count) * uvRepeat, 0, (i / count) * uvRepeat, 1);
  }

  for (let i = 0; i < count; i++) {
    const midS = track.wrapS(startS + ((i + 0.5) / count) * length);
    if (options.include && !options.include(midS, track.sampleAt(midS).y)) continue;
    const a = i * 2;
    const b = ((i + 1) % total) * 2;
    indices.push(a, a + 1, b + 1, a, b + 1, b);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function standardMaterial(vertexColors: boolean, roughness = 0.92): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors, roughness, metalness: 0.02, side: THREE.DoubleSide,
  });
}

function asphaltTexture(theme: Theme): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = theme === 'night' ? '#171c26' : '#262c38';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle asphalt grain + rubber racing line wear
  for (let i = 0; i < 2400; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const v = Math.random() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)';
    ctx.fillStyle = v;
    ctx.fillRect(x, y, 2, 2);
  }
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(0,0,0,0.12)');
  grad.addColorStop(0.25, 'rgba(0,0,0,0.22)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.03)');
  grad.addColorStop(0.75, 'rgba(0,0,0,0.22)');
  grad.addColorStop(1, 'rgba(0,0,0,0.12)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Unlit material keeps slot guides and markers readable on every theme. */
function glowMaterial(opacity = 0.9): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.DoubleSide, transparent: opacity < 1,
    opacity, depthWrite: false,
  });
}

function textTexture(text: string, color: string, background: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = color;
  ctx.lineWidth = 8;
  ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);
  ctx.fillStyle = color;
  ctx.font = 'bold 72px Rajdhani, Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 4, canvas.width - 36);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Flat track-side decal: local X follows the tangent, local Y the normal. */
function flatDecal(
  track: TrackModel, s: number, lateral: number, along: number, across: number,
  texture: THREE.Texture, opacity = 1,
): THREE.Mesh {
  const p = track.pointAt(s, lateral);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(along, across),
    new THREE.MeshBasicMaterial({
      map: texture, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false,
    }),
  );
  mesh.position.set(p.x, track.surfaceY(s, lateral) + 0.07, p.z);
  const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -track.headingAt(s));
  // Lean with the banked road (rotation about the tangent).
  const bank = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -track.bankAt(s));
  const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  mesh.quaternion.copy(yaw).multiply(bank).multiply(flat);
  return mesh;
}


/**
 * A strip that follows an arbitrary lateral centre curve (lane-change
 * branches, pit and safety-lane grooves, painted lines). Offsets are scaled by
 * the curve's slope so the strip keeps its true width where it runs at an
 * angle across the road — branch slots look as wide as the straight ones.
 * Exported for tests.
 */
export function makeCenterStrip(
  track: TrackModel,
  startS: number,
  length: number,
  center: (s: number) => number,
  offA: number,
  offB: number,
  yOffset: number,
  colorFn: (s: number) => number,
  include?: (s: number) => boolean,
): THREE.BufferGeometry {
  const step = 0.6;
  const count = Math.max(2, Math.ceil(length / step));
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const c = new THREE.Color();
  for (let i = 0; i <= count; i++) {
    const u = startS + (i / count) * length;
    const s = track.wrapS(u);
    const sample = track.sampleAt(s);
    const lat = center(s);
    // Sample the slope only inside the strip's own range: branch centres
    // jump straight to the far lane just outside their start, and a sample
    // straddling that jump scales the width ~30x, spraying a huge stripe
    // across — and far past — the road at every branch mouth.
    const aU = Math.max(u - 0.05, startS);
    const bU = Math.min(u + 0.05, startS + length);
    const slope = (center(track.wrapS(bU)) - center(track.wrapS(aU))) / (bU - aU || 1e-9);
    const k = Math.sqrt(1 + slope * slope);
    const latA = lat + offA * k;
    const latB = lat + offB * k;
    positions.push(
      sample.pos.x + sample.normal.x * latA, track.surfaceY(s, latA) + yOffset, sample.pos.z + sample.normal.z * latA,
      sample.pos.x + sample.normal.x * latB, track.surfaceY(s, latB) + yOffset, sample.pos.z + sample.normal.z * latB,
    );
    c.setHex(colorFn(s));
    colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  for (let i = 0; i < count; i++) {
    if (include && !include(track.wrapS(startS + ((i + 0.5) / count) * length))) continue;
    const a = i * 2;
    indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** A ribbon between two lateral curves (pit and safety-lane surfaces). */
function makeBetweenRibbon(
  track: TrackModel,
  startS: number,
  length: number,
  latA: (s: number) => number,
  latB: (s: number) => number,
  yOffset: number,
  color: number,
): THREE.BufferGeometry {
  const step = 0.8;
  const count = Math.max(2, Math.ceil(length / step));
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const c = new THREE.Color(color);
  for (let i = 0; i <= count; i++) {
    const s = track.wrapS(startS + (i / count) * length);
    const sample = track.sampleAt(s);
    const a = latA(s);
    const b = latB(s);
    positions.push(
      sample.pos.x + sample.normal.x * a, track.surfaceY(s, a) + yOffset, sample.pos.z + sample.normal.z * a,
      sample.pos.x + sample.normal.x * b, track.surfaceY(s, b) + yOffset, sample.pos.z + sample.normal.z * b,
    );
    colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  for (let i = 0; i < count; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function checkerTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f5f5f5';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#12141a';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if ((x + y) % 2 === 0) ctx.fillRect(x * 8, y * 8, 8, 8);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 10);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** F1 start gantry: a lit red pod and an unlit one. */
const LIT_RED = 0xff2e4c;
const DARK_RED = 0x2a0f16;

/** Builds the complete static track mesh for a map. */
export class TrackRenderer {
  readonly group = new THREE.Group();
  /** Ground already taken by the track and props; shared with the environment. */
  readonly props: PropSpace;
  /** The gantry's five red start-light lens meshes, in lighting order. */
  private startLenses: THREE.Mesh[] = [];
  /** Lens state cache so the F1 lights only repaint on real changes. */
  private litLights = -1;
  private disposables: { dispose(): void }[] = [];

  constructor(track: TrackModel, theme: Theme) {
    this.props = new PropSpace(track);
    this.build(track, theme);
  }

  private add(mesh: THREE.Mesh): void {
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.disposables.push(mesh.geometry, mesh.material as THREE.Material);
  }

  private build(track: TrackModel, theme: Theme): void {
    const w = track.map.width;
    const half = w / 2;
    const L = track.length;
    const elevated = (s: number) => track.sampleAt(s).y > 0.6;
    const flat = (s: number) => track.sampleAt(s).y <= 0.6;
    const pitArea = this.pitArea(track);
    const notFlatCrossing = (s: number) => !track.nearFlatCrossing(s);

    // Plastic slot-track shoulder Apron base underneath the road.
    const apronGeo = makeRibbonGeometry(track, 0, L, -half - 1.25, half + 1.25, 0.005, true);
    const apronMat = standardMaterial(false, 0.85);
    apronMat.color.setHex(theme === 'night' ? 0x0d1018 : 0x1a1f2b);
    this.add(new THREE.Mesh(apronGeo, apronMat));

    // Textured asphalt road surface. Later passes sit a hair higher so a flat
    // crossing shows one surface cleanly instead of flickering.
    const roadTex = asphaltTexture(theme);
    const roadGeo = makeRibbonGeometry(track, 0, L, -half, half, 0.015, true, { uvRepeat: Math.round(L / 10) });
    if (track.crossings.length) {
      const pos = roadGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) + (Math.floor(i / 2) / (pos.count / 2)) * 0.006);
    }
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    this.group.add(roadMesh);
    this.disposables.push(roadGeo, roadMat, roadTex);

    // Kerbs, alternating red/white every 3 metres. They open up where the box
    // lane and the safety-car lane branch off, and at flat crossings.
    const kerbColor = (s: number) => (Math.floor(s / 3) % 2 === 0 ? 0xe63953 : 0xf3f4f7);
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, -half - 0.78, -half, 0.045, true, {
      colorFn: kerbColor, include: (s) => !track.inSafetyLane(s) && notFlatCrossing(s),
    }), standardMaterial(true, 0.75)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, half, half + 0.78, 0.045, true, {
      colorFn: kerbColor, include: (s) => !pitArea(s) && notFlatCrossing(s),
    }), standardMaterial(true, 0.75)));

    // Crisp white edge lines.
    const edgeColor = () => 0xe2e7f2;
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, -half + 0.16, -half + 0.32, 0.032, true, { colorFn: edgeColor, include: notFlatCrossing }), standardMaterial(true)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, half - 0.32, half - 0.16, 0.032, true, { colorFn: edgeColor, include: notFlatCrossing }), standardMaterial(true)));

    // Lane-changer track pieces go under the grooves.
    for (const zone of track.laneChangeZones) this.buildLaneChanger(track, zone);

    // Prominent slot grooves: a deep dark channel with metallic conductor rails
    // on both sides, plus a dashed lane divider so switching places reads clearly.
    for (let lane = 0; lane < track.map.laneCount; lane++) {
      const lat = track.laneOffset(lane);
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, 0, L, lat - 0.19, lat + 0.19, 0.032, true, { colorFn: () => 0x04060a }),
        standardMaterial(true),
      ));
      for (const side of [-1, 1]) {
        // Metallic silver conductor rails stay visible on day, dusk and night maps.
        this.add(new THREE.Mesh(
          makeRibbonGeometry(
            track, 0, L, lat + side * 0.2, lat + side * 0.31, 0.037, true,
            { colorFn: () => (side === -1 ? 0xcad4e2 : 0xf4f8fd) },
          ),
          glowMaterial(0.96),
        ));
        this.add(new THREE.Mesh(
          makeRibbonGeometry(
            track, 0, L, lat + side * 0.32, lat + side * 0.37, 0.038, true,
            { colorFn: () => 0xb58852 },
          ),
          glowMaterial(0.75),
        ));
      }
      if (lane < track.map.laneCount - 1) {
        const divider = lat + track.laneWidth / 2;
        this.add(new THREE.Mesh(
          makeRibbonGeometry(track, 0, L, divider - 0.11, divider + 0.11, 0.034, true, {
            colorFn: () => 0xe8eef6,
            include: (s) => Math.floor(s / 2.6) % 2 === 0 && !this.onLaneChanger(track, s),
          }),
          glowMaterial(0.9),
        ));
      }
    }

    for (const zone of track.laneChangeZones) this.buildLaneChangeBranches(track, zone);

    // Start / finish chequered line & overhead start gantry.
    const finishGeo = makeRibbonGeometry(track, 0, 1.8, -half, half, 0.05, false);
    const finishMat = new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.8, side: THREE.DoubleSide });
    this.disposables.push(finishGeo, finishMat, finishMat.map!);
    this.group.add(new THREE.Mesh(finishGeo, finishMat));
    this.buildStartGantry(track, half, theme);
    const gantryReach = Math.max(half + 1.65, track.inSafetyLane(0.8) ? Math.abs(track.safetyOffset) + 2.1 : 0,
      track.inPitZone(0.8) ? track.pitOffset2 + 2.1 : 0);
    for (const side of [-1, 1]) {
      const leg = track.pointAt(0.8, side * gantryReach);
      this.props.reserve(leg, 0.9);
      if (track.sampleAt(0.8).y < 0.15) this.props.solid(leg, 0.45, 6);
    }

    for (let i = 0; i < 8; i++) {
      const s = track.wrapS(L - 7 - i * 7.5);
      const decal = this.gridDecal(track, s, track.laneOffset(i % track.map.laneCount));
      this.group.add(decal);
      this.disposables.push(decal.geometry, decal.material as THREE.Material);
    }

    this.buildPitLane(track, theme);
    this.buildSafetyLane(track);

    // Night tracks get glowing edge strips on both sides.
    if (theme === 'night') {
      for (const side of [-1, 1]) {
        const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
        const geo = makeRibbonGeometry(
          track, 0, L,
          side * (half + 0.78), side * (half + 0.9),
          0.05, true,
          {
            colorFn: () => (side < 0 ? 0x2fd8ff : 0xb46bff),
            include: (s) => notFlatCrossing(s) && (side < 0 ? !track.inSafetyLane(s) : !pitArea(s)),
          },
        );
        const mesh = new THREE.Mesh(geo, mat);
        this.group.add(mesh);
        this.disposables.push(geo, mat);
      }
    }

    // Bridges: dark underside, support pillars and guardrails on raised sections.
    if (track.samples.some((sample) => sample.y > 0.6)) {
      this.buildBridge(track, half, flat, elevated);
    }

    this.buildCornerBarriers(track, half);
    this.buildScenery(track, theme);

    // Hundreds of trackside meshes share a handful of looks: bake them into
    // one mesh per look so phones issue a few dozen draw calls, not ~1000.
    this.disposables.push(...batchStatic(this.group));
  }

  /** The box lane's footprint: entry branch, lane and exit branch. */
  private pitArea(track: TrackModel): (s: number) => boolean {
    const len = track.forwardDistance(track.pitEntryS, track.pitExitS) + PIT_BRANCH_LENGTH;
    return (s: number) => track.forwardDistance(track.pitEntryS, s) <= len;
  }

  private onLaneChanger(track: TrackModel, s: number): boolean {
    return track.laneChangeZones.some((z) => {
      const d = track.forwardDistance(z.s, s);
      return d <= LANE_CHANGE_LENGTH + 0.6 || d >= track.length - 0.6;
    });
  }

  /**
   * The lane-changer track piece, modelled on a digital lane-change section:
   * a slightly different moulding with joints across the track at both ends
   * and an IR sensor window in each slot just before the switch.
   */
  private buildLaneChanger(track: TrackModel, zone: { s: number; dir: -1 | 0 | 1 }): void {
    const half = track.map.width / 2;
    const start = track.wrapS(zone.s - 1.6);
    const length = LANE_CHANGE_LENGTH + 3.2;
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, start, length, -half + 0.34, half - 0.34, 0.021, false, { colorFn: () => 0x30374a }),
      standardMaterial(true, 0.7),
    ));
    // Joints between the track pieces.
    for (const s of [start, track.wrapS(start + length)]) {
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, s, 0.12, -half, half, 0.024, false, { colorFn: () => 0x0b0d12 }),
        standardMaterial(true),
      ));
    }
    // Sensor windows in the approach slots.
    const sensorMat = new THREE.MeshBasicMaterial({ color: 0xff3348 });
    const sensorGeo = new THREE.CircleGeometry(0.11, 12);
    sensorGeo.rotateX(-Math.PI / 2);
    this.disposables.push(sensorMat, sensorGeo);
    for (let lane = 0; lane < track.map.laneCount; lane++) {
      const usable = zone.dir === 0
        || (zone.dir === 1 && lane < track.map.laneCount - 1)
        || (zone.dir === -1 && lane > 0);
      if (!usable) continue;
      const p = track.pointAt(zone.s - 1.0, track.laneOffset(lane) + 0.45);
      const dot = new THREE.Mesh(sensorGeo, sensorMat);
      dot.position.set(p.x, track.surfaceY(zone.s - 1.0, track.laneOffset(lane) + 0.45) + 0.045, p.z);
      this.group.add(dot);
    }
  }

  /** Branch slots of a lane changer: curved grooves, rails and guide flaps. */
  private buildLaneChangeBranches(track: TrackModel, zone: { s: number; dir: -1 | 0 | 1 }): void {
    const dirs: number[] = zone.dir === 0 ? [1, -1] : [zone.dir];
    dirs.forEach((d, di) => {
      // Slightly different heights keep the two branches of a crossover
      // from z-fighting where their lines cross.
      const y = 0.039 + di * 0.006;
      for (let lane = 0; lane < track.map.laneCount - 1; lane++) {
        const from = d > 0 ? track.laneOffset(lane) : track.laneOffset(lane + 1);
        const to = d > 0 ? track.laneOffset(lane + 1) : track.laneOffset(lane);
        this.addBranch(track, zone.s, LANE_CHANGE_LENGTH, from, to, y, true);
      }
    });
  }

  /** Lateral centre of a branch from fromLat to toLat starting at startS. */
  private branchCenter(track: TrackModel, startS: number, length: number, fromLat: number, toLat: number) {
    return (s: number) => {
      const u = Math.max(0, Math.min(1, track.forwardDistance(startS, s) / length));
      return fromLat + (toLat - fromLat) * branchProfile(u);
    };
  }

  /** One slot branch: dark groove, silver rails, copper braid and a guide flap. */
  private addBranch(
    track: TrackModel, startS: number, length: number, fromLat: number, toLat: number, y: number, flap: boolean,
  ): void {
    const center = this.branchCenter(track, startS, length, fromLat, toLat);
    this.addGroove(track, startS, length, center, y);
    if (flap) {
      // The guide flap sits in the mouth of the branch, angled into it.
      this.add(new THREE.Mesh(
        makeCenterStrip(track, startS, 2.2, center, -0.13, 0.13, y + 0.01, () => 0x6b7385),
        standardMaterial(true, 0.5),
      ));
    }
  }

  /** Groove + rails along any centre curve. */
  private addGroove(track: TrackModel, startS: number, length: number, center: (s: number) => number, y: number): void {
    this.add(new THREE.Mesh(
      makeCenterStrip(track, startS, length, center, -0.19, 0.19, y, () => 0x04060a),
      standardMaterial(true),
    ));
    for (const side of [-1, 1]) {
      this.add(new THREE.Mesh(
        makeCenterStrip(track, startS, length, center, side * 0.2, side * 0.31, y + 0.004, () => (side < 0 ? 0xcad4e2 : 0xf4f8fd)),
        glowMaterial(0.95),
      ));
      this.add(new THREE.Mesh(
        makeCenterStrip(track, startS, length, center, side * 0.32, side * 0.37, y + 0.005, () => 0xb58852),
        glowMaterial(0.75),
      ));
    }
  }

  /**
   * Box lane: its own asphalt that flares out of the road, a slot that follows
   * the entry and exit branches the cars use, and a solid painted line that
   * separates the pit entry and exit from the racing lanes.
   */
  private buildPitLane(track: TrackModel, theme: Theme): void {
    const half = track.map.width / 2;
    const pitLat = track.pitOffset;
    const edgeLat = track.laneOffset(track.roadEdgeLane);
    const body = track.forwardDistance(track.pitEntryS, track.pitExitS);
    const total = body + PIT_BRANCH_LENGTH;
    const flare = (s: number) => {
      const into = track.forwardDistance(track.pitEntryS, s);
      if (into > total) return 0;
      if (into < PIT_BRANCH_LENGTH) return branchProfile(into / PIT_BRANCH_LENGTH);
      if (into > body) return 1 - branchProfile((into - body) / PIT_BRANCH_LENGTH);
      return 1;
    };
    const groove = (s: number) => edgeLat + (pitLat - edgeLat) * flare(s);
    const pitLat2 = track.pitOffset2;
    const outer = (s: number) => edgeLat + (pitLat2 - edgeLat) * flare(s);
    const start = track.pitEntryS;

    this.add(new THREE.Mesh(
      makeBetweenRibbon(track, start, total, () => half - 0.05, (s) => half + (pitLat2 + 1.55 - half) * flare(s), 0.017, 0x323947),
      standardMaterial(true),
    ));
    this.addGroove(track, start, total, groove, 0.04);
    // Second box line: branches off the first just after the entry, runs
    // alongside it past its own box and merges out through the same exit.
    const len2 = track.forwardDistance(track.pitSwitchS, track.pitExitS);
    this.addGroove(track, track.pitSwitchS, len2 + PIT_BRANCH_LENGTH, (s) => {
      const into = track.forwardDistance(track.pitSwitchS, s);
      if (into < PIT_LINE_SWITCH_LENGTH) return pitLat + (pitLat2 - pitLat) * branchProfile(into / PIT_LINE_SWITCH_LENGTH);
      if (into <= len2) return pitLat2;
      return edgeLat + (pitLat2 - edgeLat) * (1 - branchProfile((into - len2) / PIT_BRANCH_LENGTH));
    }, 0.041);
    // The box can be taken from any road lane: the outer-lane groove above is
    // the classic line, and every inner lane gets its own painted branch that
    // cuts across to the same pit mouth.
    for (let lane = 0; lane < track.roadEdgeLane; lane++) {
      const fromLat = track.laneOffset(lane);
      this.addGroove(track, start, PIT_BRANCH_LENGTH, (s) => {
        const into = track.forwardDistance(track.pitEntryS, s);
        return fromLat + (pitLat - fromLat) * branchProfile(into / PIT_BRANCH_LENGTH);
      }, 0.04);
    }

    // Solid white pit-entry / pit-exit line, inside of the box-lane car path.
    const lead = 9;
    const line = (s: number) => {
      const into = track.forwardDistance(track.wrapS(start - lead), s);
      if (into < lead || into > total + lead) return edgeLat - 1.45;
      return groove(s) - 1.45;
    };
    this.add(new THREE.Mesh(
      makeCenterStrip(track, track.wrapS(start - lead), total + lead * 2, line, -0.1, 0.1, 0.046, () => 0xf4f6fb),
      glowMaterial(0.95),
    ));
    // Dashed yellow outer border of the box lane.
    this.add(new THREE.Mesh(
      makeCenterStrip(track, start, total, (s) => outer(s) + 1.45, -0.05, 0.05, 0.047,
        (s) => (Math.floor(s / 2.5) % 2 === 0 ? 0xffd23b : 0x141821)),
      glowMaterial(0.9),
    ));
    // Pit speed-limit lines where the lane is fully separated.
    for (const [s, color] of [[track.wrapS(start + PIT_BRANCH_LENGTH), 0x4ee36a], [track.pitExitS, 0x2ee6ff]] as [number, number][]) {
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, s, 0.8, pitLat - 1.4, pitLat2 + 1.4, 0.052, false, { colorFn: () => color }),
        glowMaterial(0.95),
      ));
    }
    // Box markings where cars stop for service, one per box line.
    for (const lat of [pitLat, pitLat2]) {
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, track.wrapS(track.pitBoxS - 2.6), 5.2, lat - 1.2, lat + 1.2, 0.044, false, {
          colorFn: (s) => (Math.floor(s / 0.9) % 2 ? 0xffd23b : 0x232733),
        }),
        glowMaterial(0.55),
      ));
    }

    const boxTex = textTexture('BOX LANE', '#ffd23b', 'rgba(12,16,24,0.82)');
    const boxDecal = flatDecal(track, track.wrapS(start + PIT_BRANCH_LENGTH + 6), (pitLat + pitLat2) / 2, 7, 2.7, boxTex, 0.92);
    this.group.add(boxDecal);
    this.disposables.push(boxDecal.geometry, boxDecal.material as THREE.Material, boxTex);
    const wallStart = track.wrapS(start + PIT_BRANCH_LENGTH + 2);
    const wallLength = body - PIT_BRANCH_LENGTH - 4;
    if (wallLength > 4) this.buildPitWall(track, wallStart, wallLength, half + 0.45, 0.65);
    this.buildPitBoxes(track, theme);
  }

  /**
   * The safety car's own lane on the inside of the track, with its entry and
   * exit branches. It is walled off from the racing cars by a painted line.
   */
  private buildSafetyLane(track: TrackModel): void {
    const half = track.map.width / 2;
    const start = track.safetyLaneStartS;
    const length = SAFETY_LANE_LENGTH;
    const lane0 = track.laneOffset(0);
    const span = track.safetyOffset - lane0;
    const flare = (s: number) => (track.safetyLaneLateral(s) - lane0) / span;
    const groove = (s: number) => track.safetyLaneLateral(s);

    this.add(new THREE.Mesh(
      makeBetweenRibbon(track, start, length, (s) => -half - (Math.abs(track.safetyOffset) + 1.55 - half) * flare(s), () => -half + 0.05, 0.017, 0x2e3340),
      standardMaterial(true),
    ));
    this.addGroove(track, start, length, groove, 0.04);
    this.add(new THREE.Mesh(
      makeCenterStrip(track, start, length, (s) => groove(s) + 1.45, -0.1, 0.1, 0.046, () => 0xffd23b),
      glowMaterial(0.95),
    ));
    this.add(new THREE.Mesh(
      makeCenterStrip(track, start, length, (s) => groove(s) - 1.45, -0.05, 0.05, 0.047,
        (s) => (Math.floor(s / 1.6) % 2 === 0 ? 0xffd23b : 0x141821)),
      glowMaterial(0.9),
    ));
    // Hatched bay where the safety car waits.
    const bay = track.safetySpotS;
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, track.wrapS(bay - 3.2), 6.4, track.safetyOffset - 1.35, track.safetyOffset + 1.35, 0.044, false, {
        colorFn: (s) => (Math.floor(s / 0.8) % 2 ? 0xffd23b : 0x1a1c24),
      }),
      glowMaterial(0.6),
    ));
    const tex = textTexture('SAFETY CAR', '#ffd23b', 'rgba(12,16,24,0.82)');
    const decal = flatDecal(track, track.wrapS(bay + 9), track.safetyOffset, 6.5, 2.4, tex, 0.92);
    this.group.add(decal);
    this.disposables.push(decal.geometry, decal.material as THREE.Material, tex);
  }

  /** Overhead Start/Finish Gantry with banner and race starting lights. */
  private buildStartGantry(track: TrackModel, half: number, theme: Theme): void {
    const s = 0.8;
    const sample = track.sampleAt(s);
    const angle = track.headingAt(s);
    // Pillars stand clear of the box lane and the safety-car lane.
    const reach = Math.max(
      half + 1.65,
      track.inSafetyLane(s) ? Math.abs(track.safetyOffset) + 2.1 : 0,
      track.inPitZone(s) ? track.pitOffset2 + 2.1 : 0,
    );
    const span = (reach + 0.05) * 2;
    const height = 5.4;

    const gantry = new THREE.Group();
    const center = track.pointAt(s, 0);
    gantry.position.set(center.x, sample.y, center.z);
    gantry.rotation.y = -angle;

    const frameMat = new THREE.MeshStandardMaterial({ color: 0x242b3a, roughness: 0.45, metalness: 0.65 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xe63953, roughness: 0.4, metalness: 0.3 });
    const lightBoxMat = new THREE.MeshStandardMaterial({ color: 0x10131a, roughness: 0.6 });
    // The green lens stays dark: the modern F1 start has no green — the lights
    // simply go out. The red pods light one by one from session state.
    const greenLightMat = new THREE.MeshBasicMaterial({ color: 0x16301f });
    this.startLenses = [];

    const pillarGeo = new THREE.BoxGeometry(0.48, height, 0.48);
    const baseGeo = new THREE.BoxGeometry(0.9, 0.45, 0.9);
    for (const side of [-1, 1]) {
      const z = side * reach;
      const pillar = new THREE.Mesh(pillarGeo, frameMat);
      pillar.position.set(0, height / 2, z);
      pillar.castShadow = true;
      const base = new THREE.Mesh(baseGeo, trimMat);
      base.position.set(0, 0.22, z);
      gantry.add(pillar, base);
    }

    // Overhead truss bridge
    const beamGeo = new THREE.BoxGeometry(0.75, 0.85, span + 0.6);
    const beam = new THREE.Mesh(beamGeo, frameMat);
    beam.position.set(0, height + 0.2, 0);
    beam.castShadow = true;
    gantry.add(beam);

    // Banner sign boards on both faces
    const bannerTex = textTexture('SLOTCAR ARENA', '#2ee6ff', theme === 'night' ? '#090d16' : '#131926');
    const bannerGeo = new THREE.PlaneGeometry(Math.min(7.5, span - 1.2), 0.95);
    const bannerMat = new THREE.MeshBasicMaterial({ map: bannerTex });
    for (const dir of [-1, 1]) {
      const sign = new THREE.Mesh(bannerGeo, bannerMat);
      sign.position.set(dir * 0.4, height + 0.25, 0);
      sign.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      gantry.add(sign);
    }

    // 5-pod F1-style starting light cluster under the gantry
    const podGeo = new THREE.BoxGeometry(0.28, 0.62, 0.34);
    const lensGeo = new THREE.SphereGeometry(0.09, 10, 8);
    this.disposables.push(podGeo, lensGeo);
    for (let i = -2; i <= 2; i++) {
      const z = i * 0.55;
      const pod = new THREE.Mesh(podGeo, lightBoxMat);
      pod.position.set(-0.25, height - 0.5, z);
      gantry.add(pod);
      // One material per pod so the procedure can light them individually.
      const redMat = new THREE.MeshBasicMaterial({ color: DARK_RED });
      const redLens = new THREE.Mesh(lensGeo, redMat);
      redLens.position.set(-0.4, height - 0.38, z);
      keepUnbatched(redLens);
      const greenLens = new THREE.Mesh(lensGeo, greenLightMat);
      greenLens.position.set(-0.4, height - 0.62, z);
      gantry.add(redLens, greenLens);
      this.startLenses.push(redLens);
      this.disposables.push(redMat);
    }

    this.group.add(gantry);
    this.disposables.push(
      frameMat, trimMat, lightBoxMat, greenLightMat,
      pillarGeo, baseGeo, beamGeo, bannerTex, bannerGeo, bannerMat,
    );
  }

  /** Light the first `lit` of the five F1 start pods; 0 = lights out. */
  setStartLights(lit: number): void {
    const n = Math.max(0, Math.min(5, Math.floor(lit)));
    if (n === this.litLights) return;
    this.litLights = n;
    this.startLenses.forEach((lens, i) => {
      (lens.material as THREE.MeshBasicMaterial).color.setHex(i < n ? LIT_RED : DARK_RED);
    });
  }


  /** Red-and-white safety tyre barriers along the outside of sharp bends. */
  private buildCornerBarriers(track: TrackModel, half: number): void {
    const L = track.length;
    const tyreGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.68, 12);
    const redMat = new THREE.MeshStandardMaterial({ color: 0xe63953, roughness: 0.75 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf0f4fa, roughness: 0.75 });
    this.disposables.push(tyreGeo, redMat, whiteMat);

    let idx = 0;
    for (let s = 4; s < L - 4; s += 2.2) {
      const sample = track.sampleAt(s);
      if (sample.y > 0.6) continue;
      if (Math.abs(sample.curvature) < 0.025) continue;
      // Outside of the turn: the curve bends toward -normal when k > 0.
      const outside = sample.curvature > 0 ? 1 : -1;
      const p = track.pointAt(s, outside * (half + 1.45));
      if (this.props.blocked(p, 0.45, 0.45)) continue;
      this.props.reserve(p, 0.45);
      if (sample.y < 0.15) this.props.solid(p, 0.45, 0.7);
      const stack = new THREE.Mesh(tyreGeo, idx % 2 === 0 ? redMat : whiteMat);
      stack.position.set(p.x, track.surfaceY(s, outside * (half + 1.45)) + 0.34, p.z);
      stack.castShadow = true;
      this.group.add(stack);
      idx++;
    }
  }

  private buildPitWall(track: TrackModel, startS: number, length: number, lateral: number, height: number): void {
    const positions: number[] = [];
    const indices: number[] = [];
    const count = Math.max(2, Math.ceil(length / 2));
    for (let i = 0; i <= count; i++) {
      const s = track.wrapS(startS + (i / count) * length);
      const p = track.pointAt(s, lateral);
      const y = track.surfaceY(s, lateral);
      positions.push(p.x, y + 0.02, p.z, p.x, y + height, p.z);
      if (i < count) {
        const a = i * 2;
        indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0xb8c0cf, roughness: 0.8, side: THREE.DoubleSide });
    this.add(new THREE.Mesh(geo, mat));
  }

  private buildPitBoxes(track: TrackModel, theme: Theme): void {
    const body = track.forwardDistance(track.pitEntryS, track.pitExitS) - PIT_BRANCH_LENGTH;
    const count = Math.max(1, Math.floor(body / 7));
    const boxGeo = new THREE.BoxGeometry(5.6, 2.5, 3.4);
    const roofGeo = new THREE.BoxGeometry(6.2, 0.25, 4.2);
    const glassBandGeo = new THREE.BoxGeometry(5.2, 0.45, 0.08);
    const doorGeo = new THREE.BoxGeometry(4.0, 1.65, 0.14);
    const gantryPoleGeo = new THREE.CylinderGeometry(0.08, 0.08, 2.4, 8);
    const gantryArmGeo = new THREE.BoxGeometry(0.14, 0.14, 2.1);

    const boxMat = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x1d2331 : 0x394157, roughness: 0.8 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x222836, roughness: 0.6, metalness: 0.3 });
    const glassMat = new THREE.MeshBasicMaterial({ color: theme === 'night' ? 0x7ce2ff : 0x9ab3d4 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x9aa5b8, roughness: 0.4, metalness: 0.7 });
    const doorMats = [0xff3b5c, 0x3ba7ff, 0xffd23b, 0x4ee36a].map((c) =>
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.45, metalness: 0.2 }));
    this.disposables.push(
      boxGeo, roofGeo, glassBandGeo, doorGeo, gantryPoleGeo, gantryArmGeo,
      boxMat, roofMat, glassMat, metalMat, ...doorMats,
    );

    for (let i = 0; i < count; i++) {
      const s = track.wrapS(track.pitEntryS + PIT_BRANCH_LENGTH + 3.5 + i * (body - 1) / count);
      const p = track.pointAt(s, track.pitOffset2 + 3.6);
      // Garages sit on the table; never on another part of the track.
      const footprint = [-2, 0, 2].map((dx) => {
        const q = track.pointAt(track.wrapS(s + dx), track.pitOffset2 + 3.6);
        return { x: q.x, z: q.z, r: 1.9 };
      });
      if (footprint.some((c) => this.props.blocked(c, c.r, 0.2, s, 14))) continue;
      footprint.forEach((c) => this.props.reserve(c, c.r));
      if (track.sampleAt(s).y < 0.15) {
        for (const dx of [-1.6, 0, 1.6]) this.props.solid(track.pointAt(track.wrapS(s + dx), track.pitOffset2 + 3.6), 1.7, 2.6);
      }
      const y = track.sampleAt(s).y;
      const angle = track.headingAt(s);
      const group = new THREE.Group();
      group.position.set(p.x, y, p.z);
      group.rotation.y = -angle;

      const garage = new THREE.Mesh(boxGeo, boxMat);
      garage.position.set(0, 1.25, 0);
      garage.castShadow = true;
      group.add(garage);

      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.position.set(0, 2.6, 0.35);
      roof.castShadow = true;
      group.add(roof);

      const door = new THREE.Mesh(doorGeo, doorMats[i % doorMats.length]);
      door.position.set(0, 0.88, 1.68);
      group.add(door);

      const windowBand = new THREE.Mesh(glassBandGeo, glassMat);
      windowBand.position.set(0, 2.08, 1.68);
      group.add(windowBand);

      // Overhead pit service boom arm reaching out toward the pit lane
      const pole = new THREE.Mesh(gantryPoleGeo, metalMat);
      pole.position.set(2.2, 1.2, 1.75);
      const arm = new THREE.Mesh(gantryArmGeo, doorMats[i % doorMats.length]);
      arm.position.set(2.2, 2.35, 2.65);
      group.add(pole, arm);

      this.group.add(group);
    }
  }

  private buildBridge(track: TrackModel, half: number, flat: (s: number) => boolean, elevated: (s: number) => boolean): void {
    const L = track.length;
    const deckGeo = makeRibbonGeometry(track, 0, L, -half - 0.8, half + 0.8, -0.42, true, { include: elevated });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x1c202b, roughness: 0.9, side: THREE.DoubleSide });
    this.add(new THREE.Mesh(deckGeo, deckMat));

    const railMat = new THREE.MeshStandardMaterial({ color: 0x8d97a9, roughness: 0.7, side: THREE.DoubleSide });
    for (const side of [-half - 0.85, half + 0.85]) {
      const positions: number[] = [];
      const indices: number[] = [];
      const count = Math.ceil(L / 1.5);
      for (let i = 0; i <= count; i++) {
        const s = track.wrapS((i / count) * L);
        const sample = track.sampleAt(s);
        const x = sample.pos.x + sample.normal.x * side;
        const z = sample.pos.z + sample.normal.z * side;
        const postY = track.surfaceY(s, side);
        positions.push(x, postY + 0.1, z, x, postY + 0.95, z);
        const nextS = track.wrapS(((i + 1) / count) * L);
        if (i < count && (elevated(s) || elevated(nextS))) {
          const a = i * 2;
          indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      this.add(new THREE.Mesh(geo, railMat));
    }

    // Pillars every 12 metres under raised sections — but never standing on
    // the road that passes underneath a crossing.
    const pillarGeo = new THREE.BoxGeometry(0.95, 1, 0.95);
    const beamGeo = new THREE.BoxGeometry(0.9, 0.45, half * 1.65);
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x5a6274, roughness: 0.85 });
    this.disposables.push(pillarGeo, beamGeo, pillarMat);
    const underpass = (s: number) => track.crossings.some((c) => {
      const lowS = track.heightAtS(c.sA) < track.heightAtS(c.sB) ? c.sA : c.sB;
      const highS = lowS === c.sA ? c.sB : c.sA;
      return Math.abs(track.signedDistance(s, highS)) < track.map.width / Math.max(0.35, Math.sin(c.angle)) + 4
        && Math.abs(track.heightAtS(highS) - track.heightAtS(lowS)) > 0.6;
    });
    for (let s = 0; s < L; s += 6) {
      if (!elevated(s) || flat(s)) continue;
      const sample = track.sampleAt(s);
      const spans = underpass(s);
      // Under a crossing the deck spans the road below on wider-set piers.
      const lats = spans ? [] : [-half * 0.65, half * 0.65];
      if (!spans && Math.round(s / 6) % 2 !== 0) continue;
      for (const lat of lats) {
        const p = track.pointAt(s, lat);
        if (this.props.blocked(p, 0.6, 0.6, s, 30)) continue;
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.scale.y = Math.max(0.2, sample.y - 0.4);
        pillar.position.set(p.x, (sample.y - 0.4) / 2, p.z);
        pillar.castShadow = true;
        this.group.add(pillar);
      }
      if (lats.length) {
        const center = track.pointAt(s, 0);
        const crossBeam = new THREE.Mesh(beamGeo, pillarMat);
        crossBeam.position.set(center.x, sample.y - 0.55, center.z);
        crossBeam.rotation.y = -track.headingAt(s);
        this.group.add(crossBeam);
      }
    }
  }

  private buildScenery(track: TrackModel, theme: Theme): void {
    // Multi-tiered pine and broadleaf trees
    const coneLowGeo = new THREE.ConeGeometry(2.0, 3.2, 8);
    const coneMidGeo = new THREE.ConeGeometry(1.5, 2.7, 8);
    const coneTopGeo = new THREE.ConeGeometry(1.0, 2.1, 8);
    const crownGeo = new THREE.DodecahedronGeometry(1.9, 1);
    const trunkGeo = new THREE.CylinderGeometry(0.26, 0.38, 1.7, 7);
    const treeMatA = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x13261d : 0x2d6e46, roughness: 0.95 });
    const treeMatB = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x1a3023 : 0x3b8050, roughness: 0.95 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3d2c1e, roughness: 1 });
    this.disposables.push(coneLowGeo, coneMidGeo, coneTopGeo, crownGeo, trunkGeo, treeMatA, treeMatB, trunkMat);

    const L = track.length;
    const half = track.map.width / 2;

    // Tiered Grandstands with canopy roofs and colorful crowd rows.
    const baseGeo = new THREE.BoxGeometry(26, 1.2, 6.4);
    const backWallGeo = new THREE.BoxGeometry(26, 5.2, 0.45);
    const roofGeo = new THREE.BoxGeometry(26.8, 0.3, 7.2);
    const pillarGeo = new THREE.CylinderGeometry(0.16, 0.16, 5.2, 8);
    const tierGeo = new THREE.BoxGeometry(25.2, 0.6, 1.3);
    const crowdDotGeo = new THREE.BoxGeometry(0.55, 0.65, 0.45);

    const standMat = new THREE.MeshStandardMaterial({ color: 0x3b4459, roughness: 0.85 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xdbe3f0, roughness: 0.4, metalness: 0.3 });
    const tierMats = [0x2a3242, 0x323b4e, 0x262e3d, 0x364054].map((c) =>
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 }));
    const crowdMats = CAR_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 }));

    this.disposables.push(
      baseGeo, backWallGeo, roofGeo, pillarGeo, tierGeo, crowdDotGeo,
      standMat, roofMat, ...tierMats, ...crowdMats,
    );

    /** A stand is 26 m long: test it as a row of circles parallel to the track. */
    const standFootprint = (s: number, lateral: number, sign: number) => {
      const center = track.pointAt(s, lateral);
      const heading = track.headingAt(s);
      const tx = Math.cos(heading), tz = Math.sin(heading);
      const n = track.sampleAt(s).normal;
      return [-10.5, -5.25, 0, 5.25, 10.5].map((d) => ({
        x: center.x + tx * d + n.x * sign * 0.6, z: center.z + tz * d + n.z * sign * 0.6, r: 3.9,
      }));
    };

    for (const frac of [0.07, 0.54]) {
      let placed = false;
      for (const shift of [0, 12, -12, 24, -24, 40, -40]) {
        for (const side of [-1, 1]) {
          for (const dist of [12.5, 16, 21]) {
            const s = track.wrapS(frac * L + shift);
            if (track.sampleAt(s).y > 0.6) continue;
            const lateral = side * (half + dist);
            const footprint = standFootprint(s, lateral, side);
            if (!this.props.tryPlace(footprint)) continue;
            for (const c of footprint) this.props.solid(c, 3.2, 4);
            const p = track.pointAt(s, lateral);
            const stand = new THREE.Group();
            stand.position.set(p.x, 0, p.z);
            // The stand faces the track: its seating rises away from the road.
            stand.rotation.y = -track.headingAt(s) + (side > 0 ? Math.PI : 0);
            this.buildGrandstand(stand, baseGeo, backWallGeo, roofGeo, pillarGeo, tierGeo, crowdDotGeo, standMat, roofMat, tierMats, crowdMats);
            this.group.add(stand);
            placed = true;
            break;
          }
          if (placed) break;
        }
        if (placed) break;
      }
    }

    // Trackside sponsor billboards on key curves
    const boardGeo = new THREE.BoxGeometry(7.5, 1.8, 0.24);
    const legGeo = new THREE.CylinderGeometry(0.12, 0.12, 1.8, 6);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x262d3d, roughness: 0.7 });
    const slogans: [string, string, string][] = [
      ['TURBO SLOT', '#2ee6ff', '#0c1626'],
      ['GRID GP', '#ffd23b', '#1c1408'],
      ['APEX GRIP', '#ff3b5c', '#1f0b12'],
    ];
    this.disposables.push(boardGeo, legGeo, legMat);

    slogans.forEach(([label, fg, bg], i) => {
      for (const shift of [0, 10, -10, 20, -20, 35]) {
        const s = track.wrapS(((i + 0.28) / slogans.length) * L + shift);
        if (track.sampleAt(s).y > 0.5) continue;
        const lateral = half + 7.2;
        const center = track.pointAt(s, lateral);
        const heading = track.headingAt(s);
        const footprint = [-2.6, 0, 2.6].map((d) => ({
          x: center.x + Math.cos(heading) * d, z: center.z + Math.sin(heading) * d, r: 1.4,
        }));
        if (!this.props.tryPlace(footprint)) continue;
        for (const d of [-3.3, -2.2, -1.1, 0, 1.1, 2.2, 3.3]) {
          this.props.solid({ x: center.x + Math.cos(heading) * d, z: center.z + Math.sin(heading) * d }, 0.55, 2.6);
        }
        const tex = textTexture(label, fg, bg);
        const mat = new THREE.MeshBasicMaterial({ map: tex });
        this.disposables.push(tex, mat);

        const boardGroup = new THREE.Group();
        boardGroup.position.set(center.x, 0, center.z);
        boardGroup.rotation.y = -heading;

        const board = new THREE.Mesh(boardGeo, mat);
        board.position.set(0, 1.65, 0);
        board.castShadow = true;
        const legL = new THREE.Mesh(legGeo, legMat);
        legL.position.set(-2.6, 0.9, 0);
        const legR = new THREE.Mesh(legGeo, legMat);
        legR.position.set(2.6, 0.9, 0);
        boardGroup.add(board, legL, legR);
        this.group.add(boardGroup);
        break;
      }
    });

    // Trees fill the remaining space, never on the track or another prop.
    for (let s = 0; s < L; s += 12) {
      const idx = Math.floor(s / 12);
      const scale = 0.85 + (idx % 4) * 0.12;
      const radius = 2.1 * scale;
      const first = idx % 2 === 0 ? -1 : 1;
      let spot: Vec2 | null = null;
      for (const side of [first, -first]) {
        for (const extra of [8.5, 11, 14, 18]) {
          const p = track.pointAt(s, side * (half + extra + (idx % 3) * 1.4));
          if (!this.props.blocked(p, radius, 1.4)) { spot = p; break; }
        }
        if (spot) break;
      }
      if (!spot) continue;
      this.props.reserve(spot, radius);
      this.props.solid(spot, 0.4 * scale, 7 * scale);

      const treeGroup = new THREE.Group();
      treeGroup.position.set(spot.x, 0, spot.z);
      treeGroup.scale.setScalar(scale);

      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 0.85;
      trunk.castShadow = true;
      treeGroup.add(trunk);

      if (idx % 3 === 0) {
        const crown = new THREE.Mesh(crownGeo, treeMatB);
        crown.position.y = 2.85;
        crown.castShadow = true;
        treeGroup.add(crown);
      } else {
        const low = new THREE.Mesh(coneLowGeo, treeMatA);
        low.position.y = 2.4;
        low.castShadow = true;
        const mid = new THREE.Mesh(coneMidGeo, treeMatB);
        mid.position.y = 3.7;
        mid.castShadow = true;
        const top = new THREE.Mesh(coneTopGeo, treeMatA);
        top.position.y = 4.9;
        top.castShadow = true;
        treeGroup.add(low, mid, top);
      }
      this.group.add(treeGroup);
    }
  }

  private buildGrandstand(
    stand: THREE.Group,
    baseGeo: THREE.BufferGeometry, backWallGeo: THREE.BufferGeometry, roofGeo: THREE.BufferGeometry,
    pillarGeo: THREE.BufferGeometry, tierGeo: THREE.BufferGeometry, crowdDotGeo: THREE.BufferGeometry,
    standMat: THREE.Material, roofMat: THREE.Material, tierMats: THREE.Material[], crowdMats: THREE.Material[],
  ): void {
    const base = new THREE.Mesh(baseGeo, standMat);
    base.position.set(0, 0.6, 0);
    base.castShadow = true;
    stand.add(base);

    const back = new THREE.Mesh(backWallGeo, standMat);
    back.position.set(0, 2.8, 2.95);
    back.castShadow = true;
    stand.add(back);

    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.position.set(0, 5.4, 0.2);
    roof.rotation.x = -0.08;
    roof.castShadow = true;
    stand.add(roof);

    for (const x of [-12.2, 0, 12.2]) {
      const post = new THREE.Mesh(pillarGeo, roofMat);
      post.position.set(x, 2.7, 2.6);
      stand.add(post);
    }

    for (let t = 0; t < 4; t++) {
      const tier = new THREE.Mesh(tierGeo, tierMats[t]);
      const ty = 1.35 + t * 0.68;
      const tz = -1.9 + t * 1.25;
      tier.position.set(0, ty, tz);
      stand.add(tier);
      for (let sx = -11; sx <= 11; sx += 1.4) {
        if (((sx * 7 + t * 3) & 3) === 0) continue;
        const fan = new THREE.Mesh(crowdDotGeo, crowdMats[Math.abs(Math.round(sx + t * 3)) % crowdMats.length]);
        fan.position.set(sx, ty + 0.55, tz);
        stand.add(fan);
      }
    }
  }

  private gridDecal(track: TrackModel, s: number, lateral: number): THREE.Mesh {
    const sample = track.sampleAt(s);
    const w = track.laneWidth * 0.78;
    const l = 4.4;
    const corners: [number, number][] = [
      [-w / 2, -l / 2], [w / 2, -l / 2], [w / 2, l / 2], [-w / 2, l / 2],
    ];
    const positions: number[] = [];
    for (const [lat, along] of corners) {
      positions.push(
        sample.pos.x + sample.normal.x * (lateral + lat) + sample.tangent.x * along,
        track.surfaceY(sample.s, lateral + lat) + 0.028,
        sample.pos.z + sample.normal.z * (lateral + lat) + sample.tangent.z * along,
      );
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false,
    }));
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}
