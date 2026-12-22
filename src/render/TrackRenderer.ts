import * as THREE from 'three';
import type { Theme, Vec2 } from '../core/types';
import {
  BANK_SHELF, branchProfile, LANE_CHANGE_LENGTH, PIT_BRANCH_LENGTH, PIT_LINE_SWITCH_LENGTH, SAFETY_LANE_LENGTH, type TrackModel,
} from '../track/TrackModel';
import { PropSpace } from './PropSpace';
import { batchStatic, keepUnbatched } from './batchStatic';
import { PropKit, hash01 } from './PropKit';
import { GROUND_Y, buildScenery, type SceneryContext } from './Scenery';
import { buildPitComplex, garageFront } from './PitComplex';
import { drsZones, paintClear } from '../game/PushToPass';
import { flatDecal, grassTexture, grassTint, grassUv, roadGlyph, roadLetteringTexture, textTexture, type RoadGlyph } from './paint';

import { jointCount } from '../track/joints';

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
  geometry.userData.decalLift = yOffset;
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
  geometry.userData.decalLift = yOffset;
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
  geometry.userData.decalLift = yOffset;
  return geometry;
}

/**
 * The road is a stack of flat layers (apron, asphalt, lane-changer plates,
 * grooves, rails, lines, kerbs, grid boxes, lettering) only millimetres
 * apart. From the overview camera hundreds of metres away a millimetre is
 * below the depth buffer's resolution, so the layers flickered through each
 * other and the grass showed through the asphalt. Each layer gets a polygon
 * offset in proportion to its lift (1 unit per mm), which keeps the stacking
 * order at any distance while the physical lift still handles close-ups.
 */
function stackDecals(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const lift = mesh.isMesh ? mesh.geometry.userData.decalLift : undefined;
    if (typeof lift !== 'number' || lift <= 0 || Array.isArray(mesh.material)) return;
    const material = mesh.material as THREE.Material;
    material.polygonOffset = true;
    material.polygonOffsetFactor = 0;
    material.polygonOffsetUnits = -Math.round(lift * 1000);
  });
}

/**
 * The grass bank under the raised side of a banked turn, from the shelf
 * behind the kerb down to the ground. Zero width where that side is not
 * raised. Textured and tinted exactly like the ground it runs into.
 */
function makeEmbankment(track: TrackModel, side: -1 | 1, theme: Theme): THREE.BufferGeometry {
  const half = track.map.width / 2;
  const step = 0.8;
  const count = Math.max(2, Math.ceil(track.length / step));
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const tint = new THREE.Color();
  for (let i = 0; i <= count; i++) {
    const s = track.wrapS((i / count) * track.length);
    const sample = track.sampleAt(s);
    const raised = track.bankRaisedSide(s) === side;
    const top = side * (half + BANK_SHELF);
    const foot = side * (half + (raised ? track.bankFootprint(s) : BANK_SHELF));
    // The foot tucks down to the grass (which sits a little below the table)
    // so no lip shows where the bank meets the ground.
    const ys = [track.surfaceY(s, top) + 0.003, raised ? track.heightAtS(s) + GROUND_Y : track.surfaceY(s, foot) + 0.003];
    [top, foot].forEach((lat, k) => {
      const x = sample.pos.x + sample.normal.x * lat;
      const z = sample.pos.z + sample.normal.z * lat;
      positions.push(x, ys[k], z);
      uvs.push(...grassUv(x, z));
      grassTint(x, z, theme, tint).toArray(colors, colors.length);
    });
  }
  // Wind the triangles so the slope faces up on either side of the road
  // (the lap direction and the side decide which way round that is).
  const flip = facesDown(positions, count);
  for (let i = 0; i < count; i++) {
    const a = i * 2;
    if (flip) indices.push(a, a + 3, a + 1, a, a + 2, a + 3);
    else indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** True when the strip's (a, a+1, a+3) triangles face downward on average. */
function facesDown(positions: number[], count: number): boolean {
  let up = 0;
  const p = (k: number) => new THREE.Vector3(positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]);
  for (let i = 0; i < count; i++) {
    const a = i * 2;
    const n = new THREE.Vector3().crossVectors(p(a + 1).sub(p(a)), p(a + 3).sub(p(a)));
    up += n.y;
  }
  return up < 0;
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
  /** DRS paint (detection lines, zone start/end), shown in DRS races only. */
  private drs: THREE.Group | null = null;

  /** `indoors`: the set is on a living-room floor, so nothing floats in the sky. */
  constructor(private track: TrackModel, theme: Theme, private indoors = false) {
    this.props = new PropSpace(track);
    this.build(track, theme);
  }

  /** Show or hide the DRS detection lines and zone markers. Built lazily. */
  setDrsVisible(on: boolean): void {
    if (on && !this.drs) this.buildDrsPaint(this.track);
    if (this.drs) this.drs.visible = on;
  }

  /**
   * DRS paint across the road: a white detection line with a DETECTION
   * label, a double green line where the zone opens with a DRS label, and a
   * single green line where it ends. The zone finder keeps every line clear
   * of lane changers, pit branches and the grid; a label is only painted
   * where it fits clear of them too.
   */
  private buildDrsPaint(track: TrackModel): void {
    const group = new THREE.Group();
    group.name = 'drs-paint';
    const half = track.map.width / 2 - 0.15;
    const line = (s: number, length: number, color: number) => {
      const mesh = new THREE.Mesh(
        makeRibbonGeometry(track, track.wrapS(s), length, -half, half, 0.056, false, { colorFn: () => color }),
        glowMaterial(0.92),
      );
      keepUnbatched(mesh);
      group.add(mesh);
      this.disposables.push(mesh.geometry, mesh.material as THREE.Material);
    };
    const label = (s: number, text: string, color: string) => {
      // Ahead of the line if it fits, else behind it.
      const along = 5.2;
      const at = [s + 1.2, s - 1.2 - along].find((from) => paintClear(track, track.wrapS(from), along));
      if (at === undefined) return;
      const tex = textTexture(text, color, 'rgba(10,14,22,0.78)');
      const decal = flatDecal(track, track.wrapS(at + along / 2), 0, along, Math.min(2.2, half * 1.2), tex, 0.9);
      keepUnbatched(decal);
      group.add(decal);
      this.disposables.push(decal.geometry, decal.material as THREE.Material, tex);
    };
    for (const zone of drsZones(track)) {
      line(zone.detectS - 0.2, 0.4, 0xf4f6fb);
      label(zone.detectS, 'DRS DETECTION', '#f4f6fb');
      line(zone.startS - 0.9, 0.35, 0x4ee36a);
      line(zone.startS - 0.2, 0.35, 0x4ee36a);
      label(zone.startS, 'DRS', '#4ee36a');
      line(zone.endS - 0.2, 0.35, 0x4ee36a);
    }
    group.visible = false;
    this.group.add(group);
    this.drs = group;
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

    // Plastic slot-track shoulder: an apron strip along each road edge. Two
    // strips, not one ribbon under the whole road: a ribbon is straight from
    // edge to edge, and on a banked turn (tilted road, flat beyond its edges)
    // it would cut up through the inside lanes and cover them.
    const apronMat = standardMaterial(false, 0.85);
    apronMat.color.setHex(theme === 'night' ? 0x0d1018 : 0x1a1f2b);
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, -half - 1.25, -half, 0.005, true), apronMat));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, half, half + 1.25, 0.005, true), apronMat));

    // Banked corners raise their outside edge; a grass embankment runs from
    // the shelf behind the kerb down to the ground so the turn sits on a
    // solid bank instead of floating.
    if (track.hasBanking) {
      // Same texture, world-anchored mapping and colour wash as the open
      // ground, so the bank reads as the grass rising up to the track.
      const grassTex = grassTexture(theme);
      const grassMat = new THREE.MeshStandardMaterial({ map: grassTex, vertexColors: true, roughness: 0.96, metalness: 0 });
      this.disposables.push(grassTex);
      for (const side of [-1, 1] as const) this.add(new THREE.Mesh(makeEmbankment(track, side, theme), grassMat));
    }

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

    this.buildRubberLine(track);
    this.buildJoints(track, half, notFlatCrossing);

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

    this.buildGrid(track);
    this.buildPitLane(track, theme);
    this.buildSafetyLane(track);

    // Night tracks get glowing edge strips on both sides.
    if (theme === 'night') {
      for (const side of [-1, 1]) {
        const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
        mat.color.setScalar(1.9);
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

    this.buildGravelTraps(track, half, pitArea);
    this.buildCornerBarriers(track, half);
    const kit = new PropKit(theme);
    const scenery: SceneryContext = {
      track, theme, props: this.props, group: this.group, kit, disposables: this.disposables, indoors: this.indoors,
    };
    buildPitComplex(scenery);
    buildScenery(scenery);

    stackDecals(this.group);
    // Hundreds of trackside meshes share a handful of looks: bake them into
    // one mesh per look so phones issue a few dozen draw calls, not ~1000.
    this.disposables.push(...batchStatic(this.group), kit);
  }

  /** Darkened, rubbered-in road round each slot, heavier through the bends. */
  private buildRubberLine(track: TrackModel): void {
    const step = 1.6;
    const count = Math.ceil(track.length / step);
    // Load builds up into a bend and fades out of it.
    const load: number[] = [];
    for (let i = 0; i < count; i++) {
      let peak = 0;
      for (let d = -8; d <= 14; d += 2) peak = Math.max(peak, Math.abs(track.curvatureAt(track.wrapS((i / count) * track.length + d))));
      load.push(Math.min(1, peak / 0.05));
    }
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    // Soft edges: transparent, dark, dark, transparent across the road.
    const profile: [number, number][] = [[-1.25, 0], [-0.75, 1], [0.75, 1], [1.25, 0]];
    for (let lane = 0; lane < track.map.laneCount; lane++) {
      const base = positions.length / 3;
      for (let i = 0; i < count; i++) {
        const s = (i / count) * track.length;
        for (const [off, a] of profile) {
          const lat = track.laneOffset(lane) + off;
          const p = track.pointAt(s, lat);
          positions.push(p.x, track.surfaceY(s, lat) + 0.0225, p.z);
          colors.push(0.004, 0.004, 0.006, a * (0.14 + 0.36 * load[i]));
        }
        const next = (i + 1) % count;
        for (let k = 0; k < 3; k++) {
          const v = base + i * 4 + k;
          const w = base + next * 4 + k;
          indices.push(v, v + 1, w + 1, v, w + 1, w);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    geo.setIndex(indices);
    geo.userData.decalLift = 0.0225;
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.group.add(mesh);
    this.disposables.push(geo, mesh.material as THREE.Material);
  }

  /** The joints between the plastic track pieces: a dark gap with a worn,
   * lighter lip, every JOINT_SPACING metres. Heard as well as seen. */
  private buildJoints(track: TrackModel, half: number, include: (s: number) => boolean): void {
    const count = jointCount(track.length);
    const positions: number[] = [];
    const colors: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const c = new THREE.Color();
    const slices = 4;
    for (let i = 0; i < count; i++) {
      const s0 = (i / count) * track.length;
      if (!include(s0)) continue;
      for (const [from, to, hex] of [[-0.05, 0.05, 0x05070b], [0.05, 0.11, 0x4a5264]] as const) {
        c.setHex(hex);
        for (let k = 0; k < slices; k++) {
          const v = positions.length / 3;
          for (const s of [s0 + from, s0 + to]) {
            for (const lat of [-half + (k / slices) * half * 2, -half + ((k + 1) / slices) * half * 2]) {
              const p = track.pointAt(track.wrapS(s), lat);
              positions.push(p.x, track.surfaceY(track.wrapS(s), lat) + 0.0255, p.z);
              colors.push(c.r, c.g, c.b);
              normals.push(0, 1, 0);
            }
          }
          indices.push(v, v + 1, v + 3, v, v + 3, v + 2);
        }
      }
    }
    if (!indices.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setIndex(indices);
    geo.userData.decalLift = 0.0255;
    this.add(new THREE.Mesh(geo, standardMaterial(true, 0.7)));
  }

  /** Lettering painted on the road: one atlas, one material for all of it. */
  private letteringMaterial: THREE.MeshBasicMaterial | null = null;

  private paint(track: TrackModel, s: number, lateral: number, size: number, glyph: RoadGlyph, color = 0xffffff): void {
    if (!this.letteringMaterial) {
      const tex = roadLetteringTexture();
      this.letteringMaterial = new THREE.MeshBasicMaterial({
        map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      });
      this.disposables.push(tex, this.letteringMaterial);
    }
    // Coloured lettering clones the material (same texture), one per colour.
    let mat: THREE.Material = this.letteringMaterial;
    if (color !== 0xffffff) {
      const tinted = this.letteringMaterial.clone();
      tinted.color.setHex(color);
      this.disposables.push(tinted);
      mat = tinted;
    }
    const mesh = roadGlyph(track, s, lateral, size, glyph, mat, 0.055);
    this.group.add(mesh);
    this.disposables.push(mesh.geometry);
  }

  /**
   * The starting grid: a painted box per slot, staggered across the lanes
   * like the cars line up — a bright front bar, two side legs, the slot
   * number ahead of the car, and POLE on the first box.
   */
  private buildGrid(track: TrackModel): void {
    const L = track.length;
    const lanes = track.map.laneCount;
    const w = track.laneWidth * 0.86;
    for (let i = 0; i < 8; i++) {
      // Same spacing and lanes as RaceManager.resetCarsToGrid.
      const s = track.wrapS(L - 7 - i * 7.5);
      const lat = track.laneOffset(i % lanes);
      const frontS = track.wrapS(s + 2.45);
      const white = () => 0xf4f6fb;
      // Front bar across the slot.
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, frontS, 0.3, lat - w / 2, lat + w / 2, 0.05, false, { colorFn: white }),
        glowMaterial(0.95),
      ));
      // Side legs reaching back along the car.
      for (const side of [-1, 1]) {
        const edge = lat + side * (w / 2 - 0.12);
        this.add(new THREE.Mesh(
          makeRibbonGeometry(track, track.wrapS(frontS - 1.7), 1.7, edge - 0.12, edge + 0.12, 0.05, false, { colorFn: white }),
          glowMaterial(0.95),
        ));
      }
      this.paint(track, track.wrapS(s + 3.75), lat, 1.6, (i === 0 ? 'POLE' : String(i + 1)) as RoadGlyph, i === 0 ? 0xffd23b : 0xffffff);
    }
  }

  /**
   * Gravel run-off on the outside of the sharper bends, between the kerb and
   * the tyre wall, so a car that flies off lands in the sand.
   */
  private buildGravelTraps(track: TrackModel, half: number, pitArea: (s: number) => boolean): void {
    const L = track.length;
    const sand = (s: number) => {
      const u = hash01(Math.floor(s * 2.3), 5);
      return u < 0.33 ? 0xc8a874 : u < 0.66 ? 0xbf9f6a : 0xd2b27c;
    };
    for (const outside of [-1, 1]) {
      const include = (s: number, y: number) => {
        const k = track.curvatureAt(s);
        if (y > 0.15 || Math.abs(k) < 0.028 || (k > 0 ? 1 : -1) !== outside) return false;
        // A banked turn has its embankment there instead.
        if (track.bankRaisedSide(s) !== 0) return false;
        if (outside > 0 ? pitArea(s) : track.inSafetyLane(s)) return false;
        return !track.nearFlatCrossing(s, 10);
      };
      const inner = outside * (half + 0.78);
      const outer = outside * (half + 5.4);
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, 0, L, Math.min(inner, outer), Math.max(inner, outer), -0.03, true, { colorFn: sand, include }),
        standardMaterial(true, 1),
      ));
    }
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
    // The service box on each line: a solid red pad with a thick yellow
    // frame, BOX painted on the approach and the stop bar at its head, so
    // the stopping point is unmistakable from any camera.
    const boxLen = 6.4;
    const boxStart = track.wrapS(track.pitBoxS - boxLen / 2);
    const yellow = () => 0xffd23b;
    for (const lat of [pitLat, pitLat2]) {
      const hw = 1.2;
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, boxStart, boxLen, lat - hw, lat + hw, 0.043, false, { colorFn: () => 0xb8202f }),
        glowMaterial(0.88),
      ));
      for (const edge of [lat - hw, lat + hw]) {
        this.add(new THREE.Mesh(
          makeRibbonGeometry(track, boxStart, boxLen, edge - 0.14, edge + 0.14, 0.049, false, { colorFn: yellow }),
          glowMaterial(0.97),
        ));
      }
      for (const [at, len] of [[boxStart, 0.28], [track.wrapS(boxStart + boxLen - 0.45), 0.45]] as [number, number][]) {
        this.add(new THREE.Mesh(
          makeRibbonGeometry(track, at, len, lat - hw - 0.14, lat + hw + 0.14, 0.05, false, {
            colorFn: at === boxStart ? yellow : () => 0xf4f6fb,
          }),
          glowMaterial(0.97),
        ));
      }
      this.paint(track, track.wrapS(boxStart - 2.2), lat, 2.4, 'BOX', 0xffd23b);
    }
    // Arrows of the lane's purpose at both ends.
    this.paint(track, track.wrapS(start + PIT_BRANCH_LENGTH + 5), (pitLat + pitLat2) / 2, 4.2, 'PIT IN');
    this.paint(track, track.wrapS(track.pitExitS - 5), (pitLat + pitLat2) / 2, 4.2, 'PIT OUT');
    // Concrete apron between the box lane and the garage fronts.
    const front = garageFront(track);
    this.add(new THREE.Mesh(
      makeBetweenRibbon(track, track.wrapS(start + PIT_BRANCH_LENGTH), body - PIT_BRANCH_LENGTH, () => pitLat2 + 1.5, () => front + 0.3, 0.012, 0x8b919c),
      standardMaterial(true),
    ));

    const wallStart = track.wrapS(start + PIT_BRANCH_LENGTH + 2);
    const wallLength = body - PIT_BRANCH_LENGTH - 4;
    if (wallLength > 4) this.buildPitWall(track, wallStart, wallLength, half + 0.45, 0.8);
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
    if (theme === 'night') bannerMat.color.setScalar(1.8);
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
      const color = (lens.material as THREE.MeshBasicMaterial).color.setHex(i < n ? LIT_RED : DARK_RED);
      if (i < n) color.multiplyScalar(2.5);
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
      // Behind the gravel where there is any, else just off the kerb.
      const lat = outside * (half + (Math.abs(sample.curvature) >= 0.028 ? 5.95 : 1.45));
      const p = track.pointAt(s, lat);
      if (this.props.blocked(p, 0.45, 0.45)) continue;
      this.props.reserve(p, 0.45);
      if (sample.y < 0.15) this.props.solid(p, 0.45, 0.7);
      const stack = new THREE.Mesh(tyreGeo, idx % 2 === 0 ? redMat : whiteMat);
      stack.position.set(p.x, track.surfaceY(s, lat) + 0.24, p.z);
      stack.castShadow = true;
      this.group.add(stack);
      idx++;
    }
  }

  /**
   * The pit wall between the racing line and the box lane: a solid
   * concrete barrier with a red-and-white capping and a lit timing strip.
   */
  private buildPitWall(track: TrackModel, startS: number, length: number, lateral: number, height: number): void {
    const thick = 0.32;
    const faces: [number, number, number, number, (s: number) => number][] = [
      // [latA, latB, yA, yB, colour] — inner face, top cap, outer face.
      [lateral - thick / 2, lateral - thick / 2, 0.02, height, () => 0xc9ced8],
      [lateral - thick / 2, lateral + thick / 2, height, height, (s) => (Math.floor(s / 2) % 2 ? 0xe63953 : 0xf3f4f7)],
      [lateral + thick / 2, lateral + thick / 2, height, 0.02, () => 0xb4bac6],
    ];
    for (const [latA, latB, yA, yB, color] of faces) {
      const positions: number[] = [];
      const colors: number[] = [];
      const indices: number[] = [];
      const c = new THREE.Color();
      const count = Math.max(2, Math.ceil(length / 1));
      for (let i = 0; i <= count; i++) {
        const s = track.wrapS(startS + (i / count) * length);
        const a = track.pointAt(s, latA);
        const b = track.pointAt(s, latB);
        positions.push(a.x, track.surfaceY(s, latA) + yA, a.z, b.x, track.surfaceY(s, latB) + yB, b.z);
        c.setHex(color(s));
        colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
        if (i < count) {
          const k = i * 2;
          indices.push(k, k + 1, k + 3, k, k + 3, k + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      this.add(new THREE.Mesh(geo, standardMaterial(true, 0.8)));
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
    const portalGeo = new THREE.BoxGeometry(1, 0.45, 0.9);
    this.disposables.push(pillarGeo, beamGeo, portalGeo, pillarMat);
    const underpass = (s: number) => track.crossings.some((c) => {
      const lowS = track.heightAtS(c.sA) < track.heightAtS(c.sB) ? c.sA : c.sB;
      const highS = lowS === c.sA ? c.sB : c.sA;
      return Math.abs(track.signedDistance(s, highS)) < track.map.width / Math.max(0.35, Math.sin(c.angle)) + 4
        && Math.abs(track.heightAtS(highS) - track.heightAtS(lowS)) > 0.6;
    });
    // A shallow crossing is a long stretch of deck over the road it shadows.
    const stackedOver = (s: number) => track.crossings.some((c) => Math.sin(c.angle) < 0.35
      && [c.sA, c.sB].some((cs) => Math.abs(track.signedDistance(s, cs)) < track.map.width / 0.35 + 4));
    for (let s = 0; s < L; s += 6) {
      if (!elevated(s) || flat(s)) continue;
      const sample = track.sampleAt(s);
      const stacked = sample.y > 3.5 && stackedOver(s);
      const spans = underpass(s) && !stacked;
      // Under a crossing the deck spans the road below on wider-set piers.
      const lats = spans ? [] : [-half * 0.65, half * 0.65];
      if (!spans && Math.round(s / 6) % 2 !== 0) continue;
      if (stacked && this.buildPortal(track, s, half, sample.y, pillarGeo, portalGeo, pillarMat)) continue;
      const free = lats.filter((lat) => !this.props.blocked(track.pointAt(s, lat), 0.6, 0.6, s, 30));
      for (const lat of free) {
        const p = track.pointAt(s, lat);
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.scale.y = Math.max(0.2, sample.y - 0.4);
        pillar.position.set(p.x, (sample.y - 0.4) / 2, p.z);
        pillar.castShadow = true;
        this.group.add(pillar);
      }
      // A deck stacked over a parallel road can't stand on it: a portal frame
      // straddles both roads instead, legs outside, beam well above the cars.
      if (lats.length && !free.length && sample.y > 3.5
        && this.buildPortal(track, s, half, sample.y, pillarGeo, portalGeo, pillarMat)) continue;
      if (lats.length) {
        const center = track.pointAt(s, 0);
        const crossBeam = new THREE.Mesh(beamGeo, pillarMat);
        crossBeam.position.set(center.x, sample.y - 0.55, center.z);
        crossBeam.rotation.y = -track.headingAt(s);
        this.group.add(crossBeam);
      }
    }
  }

  /** Two legs clear of every road and a cross beam under the deck at s. */
  private buildPortal(track: TrackModel, s: number, half: number, deckY: number,
    legGeo: THREE.BufferGeometry, beamGeo: THREE.BufferGeometry, mat: THREE.Material): boolean {
    const leg = (side: number): Vec2 | null => {
      for (let lat = half + 1.2; lat <= half + 18; lat += 0.5) {
        const p = track.pointAt(s, side * lat);
        if (!this.props.blocked(p, 0.6, 0.6, s, 30)) return p;
      }
      return null;
    };
    const a = leg(-1);
    const b = leg(1);
    if (!a || !b) return false;
    const top = deckY - 0.4;
    for (const p of [a, b]) {
      const pillar = new THREE.Mesh(legGeo, mat);
      pillar.scale.y = top;
      pillar.position.set(p.x, top / 2, p.z);
      pillar.castShadow = true;
      this.group.add(pillar);
    }
    const beam = new THREE.Mesh(beamGeo, mat);
    beam.scale.x = Math.hypot(b.x - a.x, b.z - a.z) + 0.95;
    beam.position.set((a.x + b.x) / 2, deckY - 0.62, (a.z + b.z) / 2);
    beam.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    this.group.add(beam);
    return true;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}
