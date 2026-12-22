import * as THREE from 'three';
import { CAR_COLORS, type Theme, type Vec2 } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import type { PropSpace } from './PropSpace';
import { hash01, pick, valueNoise, type PropKit } from './PropKit';
import { textTexture } from './paint';

/** Height of the ground (the grass) under the track ribbons. */
export const GROUND_Y = -0.1;

export interface SceneryContext {
  track: TrackModel;
  theme: Theme;
  props: PropSpace;
  group: THREE.Group;
  kit: PropKit;
  disposables: { dispose(): void }[];
  indoors?: boolean;
}

/**
 * Stand a group beside the track at (s, lateral): local +x runs along the
 * road, local -z faces it and +z leads away from it.
 */
export function besideTrack(object: THREE.Object3D, track: TrackModel, s: number, lateral: number, y = GROUND_Y): void {
  const p = track.pointAt(s, lateral);
  object.position.set(p.x, y, p.z);
  object.rotation.set(0, -track.headingAt(s) + (lateral > 0 ? Math.PI : 0), 0);
}

const probe = new THREE.Object3D();
const tmp = new THREE.Vector3();

/** World positions of local (x, z) points of a group stood beside the track. */
function localToWorld(track: TrackModel, s: number, lateral: number, local: [number, number][]): Vec2[] {
  besideTrack(probe, track, s, lateral, 0);
  probe.updateMatrix();
  return local.map(([x, z]) => {
    tmp.set(x, 0, z).applyMatrix4(probe.matrix);
    return { x: tmp.x, z: tmp.z };
  });
}

/** A grid of footprint circles over a local rectangle. */
function rectFootprint(
  track: TrackModel, s: number, lateral: number, w: number, d: number, z0: number, r: number,
): { x: number; z: number; r: number }[] {
  const pts: [number, number][] = [];
  const nx = Math.max(1, Math.round(w / (r * 1.4)));
  const nz = Math.max(1, Math.round(d / (r * 1.4)));
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      pts.push([-w / 2 + (w * (i + 0.5)) / nx, z0 + (d * (j + 0.5)) / nz]);
    }
  }
  return localToWorld(track, s, lateral, pts).map((p) => ({ ...p, r }));
}

// ---------------------------------------------------------------- palettes

const FOLIAGE: Record<Theme, Record<'pine' | 'broadleaf' | 'poplar' | 'autumn', number[]>> = {
  day: {
    pine: [0x2a6b3e, 0x2f7647, 0x245e37],
    broadleaf: [0x4b8b38, 0x5a9b3f, 0x3f7f35, 0x68a347],
    poplar: [0x4d8f3c, 0x3f7f37],
    autumn: [0xd38a2a, 0xc55a29, 0xe0b23c],
  },
  dusk: {
    pine: [0x2c5b3a, 0x33623e, 0x284f33],
    broadleaf: [0x5f7c35, 0x6d8038, 0x557232],
    poplar: [0x5a7536, 0x4c6a30],
    autumn: [0xd2702a, 0xb94827, 0xdba033, 0xa83b2a],
  },
  night: {
    pine: [0x12281e, 0x163022, 0x10231a],
    broadleaf: [0x1a3324, 0x1f3a28, 0x17301f],
    poplar: [0x183223, 0x142b1d],
    autumn: [0x3b2e1d, 0x3a2420],
  },
};
const TRUNK: Record<Theme, number> = { day: 0x5d4330, dusk: 0x553b2a, night: 0x2a2019 };
const ROCK: Record<Theme, number[]> = {
  day: [0x8a8a86, 0x9c968c, 0x77736d],
  dusk: [0x8a7d72, 0x7b6f68, 0x9a8a7c],
  night: [0x3a3d44, 0x34363c],
};
const SHIRTS = [0xe63953, 0x3ba7ff, 0xffd23b, 0xf3f4f7, 0x4ee36a, 0xff8a2b, 0x9b5cff, 0x23262e, 0x2ec4b6, 0xff5fa2];
const SKIN = [0xf1c7a5, 0xd9a47c, 0xb07a52, 0x7b4f32, 0xe8b896];
const TROUSERS = [0x2b3445, 0x3a3a3a, 0x4a5d7e, 0x6b5a45, 0x1d2230];
const CONCRETE = 0xb9bec7;

export type TreeKind = 'pine' | 'broadleaf' | 'poplar' | 'autumn';

/**
 * One tree. `u` (0..1) varies shade, lean and shape; `simple` builds the
 * cheap far-field version used for the forests around the circuit.
 */
export function addTree(
  kit: PropKit, parent: THREE.Object3D, x: number, z: number, kind: TreeKind, scale: number,
  u: number, theme: Theme, cast: boolean, simple = false, y = GROUND_Y,
): void {
  const tree = new THREE.Group();
  tree.position.set(x, y, z);
  tree.scale.setScalar(scale);
  tree.rotation.y = u * Math.PI * 2;
  const shades = FOLIAGE[theme][kind];
  const shade = (k: number) => shades[Math.floor((u * 7 + k) * shades.length) % shades.length];
  const add = (mesh: THREE.Mesh, px: number, py: number, pz: number, castThis = cast) => {
    mesh.position.set(px, py, pz);
    mesh.castShadow = castThis;
    tree.add(mesh);
    return mesh;
  };

  if (kind === 'pine') {
    add(kit.cylinder(0.2, 0.32, 1.6, TRUNK[theme], 'matte', 6), 0, 0.8, 0, false);
    if (simple) {
      add(kit.cone(2.0, 3.6, shade(0)), 0, 3.0, 0);
      add(kit.cone(1.3, 2.6, shade(1)), 0, 4.7, 0);
    } else {
      add(kit.cone(2.15, 3.0, shade(0)), 0, 2.6, 0);
      add(kit.cone(1.65, 2.6, shade(1)), 0, 3.9, 0);
      add(kit.cone(1.1, 2.1, shade(2)), 0, 5.1, 0);
    }
  } else if (kind === 'poplar') {
    add(kit.cylinder(0.14, 0.22, 1.8, TRUNK[theme], 'matte', 6), 0, 0.9, 0, false);
    const crown = add(kit.blob(1.2, shade(0), 'foliage', simple ? 0 : 1), 0, 4.3, 0);
    crown.scale.set(1, 2.6, 1);
  } else {
    add(kit.cylinder(0.22, 0.34, 2.3, TRUNK[theme], 'matte', 6), 0, 1.15, 0, false);
    add(kit.blob(1.9, shade(0), 'foliage', simple ? 0 : 1), 0, 3.5, 0);
    if (!simple) {
      add(kit.blob(1.35, shade(1)), 1.0, 3.0, 0.35);
      add(kit.blob(1.25, shade(2)), -0.85, 3.1, -0.45);
      add(kit.blob(1.15, shade(3)), 0.15, 4.6, -0.2);
    }
  }
  parent.add(tree);
}

/** A low clump of shrubs. */
function addBush(kit: PropKit, parent: THREE.Object3D, p: Vec2, u: number, theme: Theme): void {
  const shades = FOLIAGE[theme].broadleaf;
  for (let i = 0; i < 3; i++) {
    const r = 0.55 + hash01(i, Math.floor(u * 1e6)) * 0.4;
    const b = kit.blob(r, shades[(i + Math.floor(u * 10)) % shades.length]);
    const a = u * 6 + i * 2.1;
    b.position.set(p.x + Math.cos(a) * 0.6, GROUND_Y + r * 0.6, p.z + Math.sin(a) * 0.6);
    b.scale.y = 0.75;
    parent.add(b);
  }
}

function addRock(kit: PropKit, parent: THREE.Object3D, p: Vec2, u: number, theme: Theme): void {
  const r = 0.6 + u * 0.9;
  const rock = kit.rock(1, pick(ROCK[theme], hash01(Math.floor(u * 1e5), 4)));
  rock.position.set(p.x, GROUND_Y + r * 0.25, p.z);
  rock.scale.set(r * 1.3, r * 0.65, r);
  rock.rotation.set(u * 3, u * 11, u * 5);
  rock.castShadow = r > 1.1;
  parent.add(rock);
}

/** A standing spectator, ~1.75 m. Every few hold a little flag. */
export function addPerson(kit: PropKit, parent: THREE.Object3D, x: number, z: number, seed: number, y = 0, seated = false): void {
  const shirt = pick(SHIRTS, hash01(seed, 1));
  const legs = pick(TROUSERS, hash01(seed, 2));
  const skin = pick(SKIN, hash01(seed, 3));
  const base = seated ? -0.6 : 0;
  if (!seated) {
    const l = kit.box(0.34, 0.8, 0.22, legs);
    l.position.set(x, y + 0.4, z);
    parent.add(l);
  }
  const torso = kit.box(0.46, 0.62, 0.28, shirt);
  torso.position.set(x, y + 1.11 + base, z);
  const head = kit.blob(0.15, skin, 'matte');
  head.position.set(x, y + 1.58 + base, z);
  parent.add(torso, head);
  if (hash01(seed, 5) < 0.16) {
    const flag = kit.panel(0.5, 0.32, pick(SHIRTS, hash01(seed, 6)), 'matte');
    flag.position.set(x + 0.32, y + 2.1 + base, z);
    const stick = kit.box(0.03, 0.75, 0.03, 0x2a2a2a);
    stick.position.set(x + 0.08, y + 1.85 + base, z);
    parent.add(flag, stick);
  }
}

/** A flag on a pole, ~6 m. */
function addFlagpole(kit: PropKit, parent: THREE.Object3D, x: number, y: number, z: number, color: number, h = 5.5): void {
  const pole = kit.cylinder(0.05, 0.07, h, 0xdfe4ec, 'metal', 6);
  pole.position.set(x, y + h / 2, z);
  const flag = kit.panel(1.5, 0.95, color, 'matte');
  flag.position.set(x + 0.78, y + h - 0.55, z);
  parent.add(pole, flag);
}

// ------------------------------------------------------------ the builders

/** Fills the trackside with stands, crowds, marshals, trees and the odd balloon. */
export function buildScenery(ctx: SceneryContext): void {
  buildGrandstands(ctx);
  buildBillboards(ctx);
  if (ctx.theme === 'night') buildNeonChevrons(ctx);
  buildTvTower(ctx);
  buildMarshalPosts(ctx);
  buildSpectatorBanks(ctx);
  buildFanZone(ctx);
  buildTrees(ctx);
  if (ctx.theme !== 'night' && !ctx.indoors) buildBalloons(ctx);
}

function buildGrandstands(ctx: SceneryContext): void {
  const { track, props } = ctx;
  const L = track.length;
  const half = track.map.width / 2;
  for (const [n, frac] of [0.07, 0.54].entries()) {
    let placed = false;
    for (const shift of [0, 12, -12, 24, -24, 40, -40]) {
      for (const side of [-1, 1]) {
        for (const dist of [12.5, 16, 21]) {
          const s = track.wrapS(frac * L + shift);
          if (track.sampleAt(s).y > 0.6) continue;
          const lateral = side * (half + dist);
          const footprint = rectFootprint(track, s, lateral, 27, 7.6, -3.6, 2.6);
          if (!props.tryPlace(footprint)) continue;
          for (const c of footprint) props.solid(c, 2.2, 5);
          const stand = new THREE.Group();
          besideTrack(stand, track, s, lateral);
          grandstand(ctx, stand, n);
          ctx.group.add(stand);
          placed = true;
          break;
        }
        if (placed) break;
      }
      if (placed) break;
    }
  }
}

/** A covered grandstand, 26 m long; local -z faces the track. */
function grandstand(ctx: SceneryContext, stand: THREE.Group, seed: number): void {
  const { kit, theme } = ctx;
  const add = (mesh: THREE.Mesh, x: number, y: number, z: number, cast = false) => {
    mesh.position.set(x, y, z);
    mesh.castShadow = cast;
    stand.add(mesh);
    return mesh;
  };
  add(kit.box(26.4, 1.1, 7.6, CONCRETE), 0, 0.55, 0, true);
  // Stepped terraces with seats in blocks of colour.
  const seatColors = [0x2f6fd6, 0xe63953, 0xf3f4f7, 0x2f6fd6];
  for (let t = 0; t < 5; t++) {
    const ty = 1.1 + t * 0.62;
    const tz = -2.9 + t * 1.3;
    add(kit.box(26, 0.62, 1.3 + (4 - t) * 0.02, t % 2 ? 0xa9afb9 : 0xc3c8d0), 0, ty + 0.31, tz);
    for (let b = 0; b < 4; b++) {
      add(kit.box(6.2, 0.22, 0.5, seatColors[(b + seed) % seatColors.length], 'gloss'), -9.6 + b * 6.4, ty + 0.73, tz + 0.25);
    }
    for (let sx = -12.2; sx <= 12.2; sx += 0.85) {
      const id = Math.round(sx * 10) * 31 + t * 7 + seed * 1000;
      if (hash01(id, 9) < 0.22) continue;
      addPerson(kit, stand, sx + (hash01(id, 8) - 0.5) * 0.2, tz + 0.1, id, ty + 0.62, true);
    }
  }
  // Back and side walls, roof on columns, a coloured fascia and flags.
  add(kit.box(26.4, 6.2, 0.35, 0x8d95a3), 0, 3.1, 3.75, true);
  for (const x of [-13.05, 13.05]) add(kit.box(0.3, 4.4, 7.4, 0x9aa2b0), x, 3.0, 0);
  for (const x of [-12.4, -4.1, 4.1, 12.4]) add(kit.cylinder(0.16, 0.16, 6.6, 0xdfe4ec, 'metal'), x, 3.3, 3.3);
  const roof = add(kit.box(27.2, 0.28, 8.6, theme === 'night' ? 0x9aa4b4 : 0xe6ebf2, 'metal'), 0, 6.65, 0.1, true);
  roof.rotation.x = -0.07;
  add(kit.box(27.2, 0.6, 0.18, 0xe63953, 'gloss'), 0, 6.3, -4.2);
  for (let i = 0; i < 5; i++) addFlagpole(kit, stand, -11 + i * 5.5, 6.8, 3.6, SHIRTS[(i + seed) % SHIRTS.length], 3.2);
  if (theme !== 'day') {
    // Floodlit underside of the roof.
    for (let x = -10; x <= 10; x += 5) add(kit.box(1.2, 0.08, 0.4, 0xfff1c9, 'lit'), x, 6.42, -2.6);
  }
}

function buildBillboards(ctx: SceneryContext): void {
  const { track, props, kit } = ctx;
  const L = track.length;
  const half = track.map.width / 2;
  const slogans: [string, string, string][] = [
    ['TURBO SLOT', '#2ee6ff', '#0c1626'],
    ['GRID GP', '#ffd23b', '#1c1408'],
    ['APEX GRIP', '#ff3b5c', '#1f0b12'],
  ];
  const boardGeo = new THREE.PlaneGeometry(7.3, 1.7);
  ctx.disposables.push(boardGeo);
  slogans.forEach(([label, fg, bg], i) => {
    for (const shift of [0, 10, -10, 20, -20, 35]) {
      const s = track.wrapS(((i + 0.28) / slogans.length) * L + shift);
      if (track.sampleAt(s).y > 0.5) continue;
      const lateral = half + 7.2;
      const footprint = localToWorld(track, s, lateral, [[-2.6, 0], [0, 0], [2.6, 0]]).map((p) => ({ ...p, r: 1.4 }));
      if (!props.tryPlace(footprint)) continue;
      for (const p of localToWorld(track, s, lateral, [[-3.3, 0], [-2.2, 0], [-1.1, 0], [0, 0], [1.1, 0], [2.2, 0], [3.3, 0]])) {
        props.solid(p, 0.55, 2.6);
      }
      const tex = textTexture(label, fg, bg);
      const mat = new THREE.MeshBasicMaterial({ map: tex });
      if (ctx.theme === 'night') mat.color.setScalar(2);
      ctx.disposables.push(tex, mat);
      const board = new THREE.Group();
      besideTrack(board, track, s, lateral);
      // Frame, two legs and the printed face toward the road.
      const frame = kit.box(7.6, 2.0, 0.22, 0x1d222c, 'metal');
      frame.position.set(0, 1.85, 0);
      frame.castShadow = true;
      for (const x of [-2.6, 2.6]) {
        const leg = kit.cylinder(0.1, 0.12, 1.9, 0x3a4252, 'metal', 6);
        leg.position.set(x, 0.95, 0.05);
        board.add(leg);
      }
      const face = new THREE.Mesh(boardGeo, mat);
      face.position.set(0, 1.85, -0.12);
      face.rotation.y = Math.PI;
      board.add(frame, face);
      ctx.group.add(board);
      break;
    }
  });
}

/** Night circuits: neon arrows on the outside of the sharp bends, pointing
 * the way round. They light the scene and warn of the corner. */
function buildNeonChevrons(ctx: SceneryContext): void {
  const { track, props, kit } = ctx;
  const half = track.map.width / 2;
  const colors = [0xff2f7d, 0x2ee6ff, 0xffb020];
  let bend = 0;
  let last = -Infinity;
  for (let s = 0; s < track.length; s += 7) {
    const k = track.curvatureAt(s);
    if (Math.abs(k) < 0.022 || track.sampleAt(s).y > 0.5) continue;
    if (s - last > 30) bend++;
    last = s;
    // Outside of the turn: the road bends toward -normal when k > 0.
    const side = k > 0 ? 1 : -1;
    const lateral = side * (half + 3.4);
    const p = track.pointAt(s, lateral);
    if (!props.tryPlace([{ ...p, r: 0.9 }], 0.9)) continue;
    props.solid(p, 0.5, 2.2);
    const sign = new THREE.Group();
    besideTrack(sign, track, s, lateral);
    const board = kit.box(1.9, 1.5, 0.14, 0x0d1018, 'metal');
    board.position.set(0, 1.35, 0);
    board.castShadow = true;
    const leg = kit.cylinder(0.08, 0.1, 0.8, 0x2a3040, 'metal', 6);
    leg.position.set(0, 0.35, 0);
    sign.add(board, leg);
    // besideTrack turns the left-hand (+lateral) side about, so local +x is
    // against the lap there.
    const along = lateral > 0 ? -1 : 1;
    for (const x of [-0.36, 0.32]) {
      for (const half of [-1, 1]) {
        const bar = kit.box(0.72, 0.16, 0.08, colors[bend % colors.length], 'lit');
        bar.position.set(x * along, 1.35 + half * 0.23, -0.11);
        bar.rotation.z = -half * along * 0.78;
        sign.add(bar);
      }
    }
    ctx.group.add(sign);
  }
}

/** A scaffold camera tower overlooking the grid. */
function buildTvTower(ctx: SceneryContext): void {
  const { track, props, kit } = ctx;
  const half = track.map.width / 2;
  for (const s0 of [track.length - 38, track.length - 70, 40]) {
    for (const side of [-1, 1]) {
      const s = track.wrapS(s0);
      const lateral = side * (half + 11);
      const footprint = rectFootprint(track, s, lateral, 3, 3, -1.5, 1.6);
      if (track.sampleAt(s).y > 0.3 || !props.tryPlace(footprint, 1.2)) continue;
      props.solid(track.pointAt(s, lateral), 1.4, 9);
      const tower = new THREE.Group();
      besideTrack(tower, track, s, lateral);
      for (const [x, z] of [[-1.1, -1.1], [1.1, -1.1], [-1.1, 1.1], [1.1, 1.1]]) {
        const leg = kit.cylinder(0.08, 0.08, 8.4, 0xb7bfcb, 'metal', 6);
        leg.position.set(x, 4.2, z);
        tower.add(leg);
      }
      for (const y of [2.5, 5.2]) {
        for (const z of [-1.1, 1.1]) {
          const brace = kit.box(2.3, 0.08, 0.08, 0xb7bfcb, 'metal');
          brace.position.set(0, y, z);
          tower.add(brace);
        }
      }
      const deck = kit.box(3.0, 0.2, 3.0, 0x5b6474, 'metal');
      deck.position.set(0, 8.4, 0);
      deck.castShadow = true;
      const roof = kit.box(3.2, 0.12, 3.2, 0x2f6fd6, 'gloss');
      roof.position.set(0, 10.7, 0);
      roof.castShadow = true;
      const cam = kit.box(0.5, 0.45, 0.9, 0x1d2129, 'metal');
      cam.position.set(0, 9.1, -0.9);
      const lens = kit.cylinder(0.14, 0.14, 0.4, 0x0b0d10, 'gloss', 8);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(0, 9.1, -1.5);
      tower.add(deck, roof, cam, lens);
      for (const [x, z] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) {
        const post = kit.cylinder(0.05, 0.05, 2.3, 0xb7bfcb, 'metal', 5);
        post.position.set(x, 9.6, z);
        tower.add(post);
      }
      addPerson(kit, tower, 0.6, -0.2, 4242, 8.5);
      ctx.group.add(tower);
      return;
    }
  }
}

/** Marshal huts with a flag marshal behind the sharpest corners. */
function buildMarshalPosts(ctx: SceneryContext): void {
  const { track, props, kit, theme } = ctx;
  const half = track.map.width / 2;
  // The apex of every bend tighter than ~28 m.
  const apexes: { s: number; k: number }[] = [];
  let best: { s: number; k: number } | null = null;
  for (let s = 0; s < track.length; s += 2) {
    const k = track.curvatureAt(s);
    if (Math.abs(k) > 1 / 28 && track.sampleAt(s).y < 0.3) {
      if (!best || Math.abs(k) > Math.abs(best.k)) best = { s, k };
    } else if (best) {
      apexes.push(best);
      best = null;
    }
  }
  apexes.sort((a, b) => Math.abs(b.k) - Math.abs(a.k));
  let placed = 0;
  for (const apex of apexes) {
    if (placed >= 6) break;
    const outside = apex.k > 0 ? 1 : -1;
    for (const extra of [9, 11.5, 14]) {
      const lateral = outside * (half + extra);
      const footprint = rectFootprint(track, apex.s, lateral, 4.2, 2.4, -1.2, 1.4);
      if (!props.tryPlace(footprint, 1.0)) continue;
      props.solid(track.pointAt(apex.s, lateral), 1.1, 2.6);
      const post = new THREE.Group();
      besideTrack(post, track, apex.s, lateral);
      const hut = kit.box(2.0, 2.3, 1.8, 0xf3f4f7);
      hut.position.set(0.6, 1.15, 0.3);
      hut.castShadow = true;
      const roof = kit.box(2.4, 0.18, 2.2, 0xff8a2b, 'gloss');
      roof.position.set(0.6, 2.38, 0.3);
      const glass = kit.box(1.7, 0.6, 0.05, theme === 'night' ? 0xffe6a8 : 0x6f8fb3, theme === 'night' ? 'lit' : 'glass');
      glass.position.set(0.6, 1.6, -0.62);
      post.add(hut, roof, glass);
      // The marshal in orange, with a yellow flag on its pole.
      const legs = kit.box(0.34, 0.8, 0.22, 0xff8a2b);
      legs.position.set(-1.3, 0.4, -0.6);
      const body = kit.box(0.48, 0.64, 0.3, 0xff8a2b);
      body.position.set(-1.3, 1.12, -0.6);
      const head = kit.blob(0.15, pick(SKIN, hash01(placed, 3)), 'matte');
      head.position.set(-1.3, 1.6, -0.6);
      post.add(legs, body, head);
      addFlagpole(kit, post, -1.75, 0, -0.6, 0xffd23b, 2.3);
      ctx.group.add(post);
      placed++;
      break;
    }
  }
}

/** Fenced spectator areas along the straights, crowds two or three deep. */
function buildSpectatorBanks(ctx: SceneryContext): void {
  const { track, props, kit } = ctx;
  const L = track.length;
  const half = track.map.width / 2;
  const banks = Math.max(4, Math.min(9, Math.round(L / 260)));
  for (let b = 0; b < banks; b++) {
    for (const shift of [0, 15, -15, 30, -30, 45]) {
      const s = track.wrapS(((b + 0.62) / banks) * L + shift);
      if (track.sampleAt(s).y > 0.3 || Math.abs(track.curvatureAt(s)) > 0.012) continue;
      const side = hash01(b, 77) < 0.5 ? -1 : 1;
      let done = false;
      for (const sd of [side, -side]) {
        const lateral = sd * (half + 9.5);
        const footprint = rectFootprint(track, s, lateral, 16, 3.2, -0.4, 1.8);
        if (!props.tryPlace(footprint, 1.0)) continue;
        for (const c of localToWorld(track, s, lateral, [[-6, 0.6], [-2, 0.6], [2, 0.6], [6, 0.6]])) props.solid(c, 1.6, 1.8);
        const bank = new THREE.Group();
        besideTrack(bank, track, s, lateral);
        // Catch fence: posts and two rails.
        for (let x = -8; x <= 8; x += 2) {
          const post = kit.cylinder(0.05, 0.05, 1.25, 0x8c95a3, 'metal', 5);
          post.position.set(x, 0.62, -0.6);
          bank.add(post);
        }
        for (const y of [0.55, 1.15]) {
          const rail = kit.box(16, 0.06, 0.06, 0xb8c0cc, 'metal');
          rail.position.set(0, y, -0.6);
          bank.add(rail);
        }
        for (let row = 0; row < 3; row++) {
          for (let x = -7.5; x <= 7.5; x += 0.78) {
            const id = b * 10007 + row * 911 + Math.round(x * 10);
            if (hash01(id, 3) < 0.25 + row * 0.15) continue;
            addPerson(kit, bank, x + (hash01(id, 4) - 0.5) * 0.3, 0.1 + row * 0.85, id, GROUND_Y + (row > 0 ? 0.35 : 0));
          }
        }
        // A raised grass bank behind the front row.
        const mound = kit.box(16.5, 0.5, 2.4, ctx.theme === 'night' ? 0x1a2b21 : 0x4f8a3c, 'foliage');
        mound.position.set(0, GROUND_Y + 0.1, 1.9);
        mound.scale.y = 1;
        bank.add(mound);
        ctx.group.add(bank);
        done = true;
        break;
      }
      if (done) break;
    }
  }
}

/** Hospitality tents, a food truck and a car park out in the paddock. */
function buildFanZone(ctx: SceneryContext): void {
  const { track, props, kit, theme } = ctx;
  const L = track.length;
  const half = track.map.width / 2;
  let zones = 0;
  for (const frac of [0.3, 0.78, 0.15, 0.62]) {
    if (zones >= 2) break;
    for (const dist of [30, 38, 46]) {
      let done = false;
      for (const side of [1, -1]) {
        const s = track.wrapS(frac * L);
        const lateral = side * (half + dist);
        const footprint = rectFootprint(track, s, lateral, 30, 18, -9, 3.2);
        if (!props.tryPlace(footprint, 2)) continue;
        const zone = new THREE.Group();
        besideTrack(zone, track, s, lateral);
        const tentColors = [0xf3f4f7, 0xe63953, 0x2f6fd6, 0xf3f4f7];
        for (let i = 0; i < 4; i++) {
          const x = -11 + i * 6.2;
          const base = kit.box(5, 2.3, 5, 0xf3f4f7);
          base.position.set(x, GROUND_Y + 1.15, -4.5);
          base.castShadow = true;
          const roof = kit.cone(3.75, 1.9, tentColors[(i + zones) % tentColors.length], 'gloss', 4);
          roof.position.set(x, GROUND_Y + 3.25, -4.5);
          roof.rotation.y = Math.PI / 4;
          roof.castShadow = true;
          zone.add(base, roof);
          if (theme !== 'day') {
            const glow = kit.box(3.6, 1.2, 0.05, 0xffe2a6, 'lit');
            glow.position.set(x, GROUND_Y + 1.2, -7.03);
            zone.add(glow);
          }
          for (let k = 0; k < 4; k++) {
            addPerson(kit, zone, x - 2 + k * 1.3, -8 - hash01(i, k) * 2, zones * 100 + i * 10 + k, GROUND_Y);
          }
        }
        // Food truck.
        const truck = kit.box(5.5, 2.4, 2.3, 0xffd23b, 'gloss');
        truck.position.set(12, GROUND_Y + 1.5, -6);
        truck.castShadow = true;
        const cab = kit.box(1.8, 1.8, 2.2, 0xf3f4f7, 'gloss');
        cab.position.set(15.5, GROUND_Y + 1.2, -6);
        const hatch = kit.box(3.2, 0.9, 0.06, theme === 'night' ? 0xfff0c0 : 0x2c3445, theme === 'night' ? 'lit' : 'matte');
        hatch.position.set(12, GROUND_Y + 1.9, -7.2);
        zone.add(truck, cab, hatch);
        for (const x of [10.5, 13.5, 15.5]) {
          const wheel = kit.cylinder(0.42, 0.42, 2.35, 0x15171c, 'matte', 8);
          wheel.rotation.x = Math.PI / 2;
          wheel.position.set(x, GROUND_Y + 0.42, -6);
          zone.add(wheel);
        }
        // Car park: three rows of visitors' cars.
        for (let row = 0; row < 2; row++) {
          for (let c = 0; c < 9; c++) {
            const id = zones * 1000 + row * 50 + c;
            if (hash01(id, 2) < 0.2) continue;
            const color = pick(CAR_COLORS, hash01(id, 3));
            const body = kit.box(1.9, 0.75, 4.1, color, 'gloss');
            body.position.set(-13 + c * 3, GROUND_Y + 0.6, 2.5 + row * 5.5);
            const cabin = kit.box(1.7, 0.6, 2.2, 0x1d2430, 'glass');
            cabin.position.set(-13 + c * 3, GROUND_Y + 1.25, 2.4 + row * 5.5);
            zone.add(body, cabin);
          }
        }
        for (let i = 0; i < 3; i++) addFlagpole(kit, zone, -14 + i * 4, GROUND_Y, -8.5, SHIRTS[(i * 3 + zones) % SHIRTS.length]);
        for (const c of footprint) props.solid(c, 2.6, 3);
        ctx.group.add(zone);
        zones++;
        done = true;
        break;
      }
      if (done) break;
    }
  }
}

/** Trees in clumps of one species, with meadows between, plus shrubs and rocks. */
function buildTrees(ctx: SceneryContext): void {
  const { track, props, kit, theme } = ctx;
  const L = track.length;
  const half = track.map.width / 2;
  let i = 0;
  for (let s = 0; s < L; s += 6.5) {
    for (const side of [-1, 1]) {
      i++;
      const u = hash01(i, 101);
      const probeP = track.pointAt(s, side * (half + 14));
      const density = valueNoise(probeP.x / 55, probeP.z / 55, 17);
      if (density < 0.42 && u > 0.18) {
        // Meadow: now and then a shrub or a rock near the verge.
        if (u < 0.5) {
          const p = track.pointAt(s, side * (half + 6 + u * 6));
          if (!props.blocked(p, 1.0, 1.2)) {
            props.reserve(p, 1.0);
            if (u < 0.3) addBush(kit, ctx.group, p, u, theme);
            else {
              addRock(kit, ctx.group, p, u, theme);
              props.solid(p, 0.6, 0.8);
            }
          }
        }
        continue;
      }
      const kindNoise = valueNoise(probeP.x / 80, probeP.z / 80, 23);
      const kind: TreeKind = kindNoise < 0.38 ? 'pine'
        : kindNoise < 0.66 ? (theme === 'dusk' && hash01(i, 7) < 0.45 ? 'autumn' : 'broadleaf')
          : kindNoise < 0.8 ? 'poplar'
            : (theme !== 'night' && hash01(i, 8) < 0.3 ? 'autumn' : 'broadleaf');
      const scale = 0.8 + hash01(i, 102) * 0.5;
      const radius = (kind === 'poplar' ? 1.4 : 2.1) * scale;
      let spot: Vec2 | null = null;
      for (const extra of [8.5 + u * 5, 13 + u * 6, 19 + u * 6]) {
        const p = track.pointAt(s, side * (half + extra));
        const jitter = track.pointAt(track.wrapS(s + (hash01(i, 103) - 0.5) * 5), side * (half + extra));
        if (!props.blocked(jitter, radius, 1.4)) { spot = jitter; break; }
        if (!props.blocked(p, radius, 1.4)) { spot = p; break; }
      }
      if (!spot) continue;
      props.reserve(spot, radius);
      props.solid(spot, 0.4 * scale, 7 * scale);
      addTree(kit, ctx.group, spot.x, spot.z, kind, scale, u, theme, true);
    }
  }
}

/** Hot-air balloons drifting high over the infield (static). */
function buildBalloons(ctx: SceneryContext): void {
  const { track, kit } = ctx;
  const b = track.bounds();
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const colors: [number, number][] = [[0xe63953, 0xffd23b], [0x2f6fd6, 0xf3f4f7], [0x4ee36a, 0xff8a2b]];
  colors.forEach(([a, c], i) => {
    const balloon = new THREE.Group();
    const ang = i * 2.2 + 0.6;
    balloon.position.set(
      cx + Math.cos(ang) * (b.maxX - b.minX) * 0.32,
      48 + i * 11,
      cz + Math.sin(ang) * (b.maxZ - b.minZ) * 0.32,
    );
    const env = kit.blob(6, a, 'gloss', 1);
    env.scale.set(1, 1.2, 1);
    const band = kit.blob(6, c, 'gloss', 1);
    band.scale.set(1.02, 1.19, 0.45);
    const skirt = kit.cylinder(1.6, 1.0, 2.0, a, 'gloss', 8);
    skirt.position.y = -7.6;
    const basket = kit.box(1.4, 1.0, 1.4, 0x7a5434);
    basket.position.y = -10.2;
    balloon.add(env, band, skirt, basket);
    for (const [x, z] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) {
      const rope = kit.cylinder(0.03, 0.03, 1.8, 0x3a3a3a, 'matte', 4);
      rope.position.set(x, -8.9, z);
      balloon.add(rope);
    }
    ctx.group.add(balloon);
  });
}
