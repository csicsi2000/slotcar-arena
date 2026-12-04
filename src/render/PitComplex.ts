import * as THREE from 'three';
import { PIT_BRANCH_LENGTH, type TrackModel } from '../track/TrackModel';
import { hash01 } from './PropKit';
import { GROUND_Y, addPerson, besideTrack, type SceneryContext } from './Scenery';
import { textTexture } from './paint';

/** Team liveries for the garages: door, stripe and crew shirts. */
const TEAMS = [0xe63953, 0x2f6fd6, 0xffd23b, 0x4ee36a, 0xff8a2b, 0x9b5cff, 0x2ec4b6, 0xf3f4f7];

/** Garage bay width along the pit lane, metres. */
const BAY = 6.6;
/** Building depth away from the pit lane. */
const DEPTH = 8;

/** Where the garage fronts stand: just outside the outer box line. */
export function garageFront(track: TrackModel): number {
  return track.pitOffset2 + 2.3;
}

/**
 * The pit building: a continuous row of team garages along the box lane
 * with glazed hospitality suites above, a race-control tower at the head of
 * the row and an overhead PIT STOP gantry above the service box, where the
 * crew waits with fresh tyres.
 */
export function buildPitComplex(ctx: SceneryContext): void {
  const { track } = ctx;
  const body = track.forwardDistance(track.pitEntryS, track.pitExitS) - PIT_BRANCH_LENGTH;
  if (body < BAY) return;
  const first = track.wrapS(track.pitEntryS + PIT_BRANCH_LENGTH + 1);
  const count = Math.max(1, Math.floor((body - 2) / BAY));
  const front = garageFront(track);
  let boxBay = -1;
  let bestGap = Infinity;
  for (let i = 0; i < count; i++) {
    const gap = Math.abs(track.signedDistance(track.pitBoxS, track.wrapS(first + (i + 0.5) * BAY)));
    if (gap < bestGap) { bestGap = gap; boxBay = i; }
  }

  // Decide every bay against the rest of the track first, then reserve them
  // all: neighbouring bays share walls, so they must not block each other.
  const bays: { i: number; s: number; footprint: { x: number; z: number; r: number }[] }[] = [];
  for (let i = 0; i < count; i++) {
    const s = track.wrapS(first + (i + 0.5) * BAY);
    // Bays stand on the table; never on another part of the track.
    const footprint = [-2.2, 0, 2.2].flatMap((dx) => [1.8, 4.2, 6.4].map((dz) => {
      const p = track.pointAt(track.wrapS(s + dx), front + dz);
      return { x: p.x, z: p.z, r: 1.6 };
    }));
    if (track.sampleAt(s).y > 0.15 || footprint.some((c) => ctx.props.blocked(c, c.r, 0.2, s, 16))) continue;
    bays.push({ i, s, footprint });
  }
  let placedTower = false;
  for (const { i, s, footprint } of bays) {
    footprint.forEach((c) => ctx.props.reserve(c, c.r));
    for (const dx of [-2.2, 0, 2.2]) {
      for (const dz of [2, 5.5]) ctx.props.solid(track.pointAt(track.wrapS(s + dx), front + dz), 1.9, 6);
    }
    const tower = !placedTower && i !== boxBay;
    garageBay(ctx, s, front, i, i === boxBay, tower);
    if (tower) placedTower = true;
  }
  pitStopGantry(ctx);
}

function garageBay(ctx: SceneryContext, s: number, front: number, index: number, isBox: boolean, tower: boolean): void {
  const { kit, track, theme } = ctx;
  const night = theme !== 'day';
  const team = TEAMS[index % TEAMS.length];
  const bay = new THREE.Group();
  besideTrack(bay, track, s, front);
  // Follow the pit lane's own slope, if any.
  bay.position.y = track.sampleAt(s).y + GROUND_Y;
  const add = (mesh: THREE.Mesh, x: number, y: number, z: number, cast = false) => {
    mesh.position.set(x, y, z);
    mesh.castShadow = cast;
    bay.add(mesh);
    return mesh;
  };
  const wall = theme === 'night' ? 0xc5cbd6 : 0xeef1f5;
  const trim = 0x2a3140;

  // Ground floor: the garage itself.
  add(kit.box(BAY, 3.5, DEPTH, wall), 0, 1.75, DEPTH / 2, true);
  add(kit.box(0.55, 3.6, 0.6, trim, 'gloss'), -BAY / 2 + 0.27, 1.8, -0.05);
  const open = isBox || hash01(index, 3) < 0.45;
  if (open) {
    // Open door: dark garage, lit ceiling strip and the team's back wall.
    add(kit.box(BAY - 1.2, 2.8, 0.1, 0x14171d), 0, 1.4, 0.04);
    add(kit.box(BAY - 1.6, 0.12, 0.3, 0xfff6dc, 'lit'), 0, 2.7, 0.2);
    add(kit.box(BAY - 1.4, 0.35, 0.12, team, 'gloss'), 0, 1.0, 0.1);
    // Tyre stacks waiting by the door.
    for (const [x, n] of [[-2.3, 4], [2.3, 3]] as [number, number][]) {
      for (let k = 0; k < n; k++) {
        const tyre = kit.cylinder(0.36, 0.36, 0.28, 0x16181d, 'matte', 10);
        tyre.position.set(x, 0.15 + k * 0.3, -0.5);
        bay.add(tyre);
      }
    }
  } else {
    // Roller door in team colours, with slats.
    add(kit.box(BAY - 1.2, 2.8, 0.1, team, 'gloss'), 0, 1.4, -0.03);
    for (let k = 0; k < 6; k++) add(kit.box(BAY - 1.25, 0.04, 0.12, 0x000000, 'matte'), 0, 0.35 + k * 0.42, -0.06);
  }
  add(kit.box(BAY - 1.0, 0.5, 0.1, team, 'gloss'), 0, 3.05, -0.05);

  // Hospitality floor: a glass band, with the slab overhanging the pit apron.
  const floors = tower ? 3 : 1;
  add(kit.box(BAY + 0.05, 0.28, DEPTH + 1.6, wall), 0, 3.6, DEPTH / 2 - 0.8, true);
  for (let f = 0; f < floors; f++) {
    const y = 3.75 + f * 2.7;
    add(kit.box(BAY - 0.1, 2.4, DEPTH - 0.8, night ? 0xffd99a : 0x2f5274, night ? 'lit' : 'glass'), 0, y + 1.2, DEPTH / 2 + 0.2);
    // Mullions across the glass front.
    for (let m = -2; m <= 2; m++) add(kit.box(0.12, 2.4, 0.14, trim, 'metal'), m * 1.3, y + 1.2, 0.58);
    add(kit.box(BAY, 0.2, DEPTH - 0.4, trim, 'gloss'), 0, y + 2.5, DEPTH / 2);
    for (const x of [-BAY / 2 + 0.15, BAY / 2 - 0.15]) add(kit.box(0.25, 2.4, DEPTH - 0.6, wall), x, y + 1.2, DEPTH / 2 + 0.1);
  }
  const roofY = 3.75 + floors * 2.7;
  add(kit.box(BAY + 0.05, 0.4, DEPTH + 2.4, 0xdfe4ec, 'metal'), 0, roofY, DEPTH / 2 - 1.0, true);
  add(kit.box(BAY + 0.05, 0.5, 0.15, team, 'gloss'), 0, roofY - 0.1, -2.2);
  if (tower) {
    // Race control: a sign on the roof edge and an aerial.
    const tex = textTexture('RACE CONTROL', '#f3f4f7', '#1b2230');
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    const geo = new THREE.PlaneGeometry(BAY - 0.4, 1.2);
    ctx.disposables.push(tex, mat, geo);
    const sign = new THREE.Mesh(geo, mat);
    sign.position.set(0, roofY + 0.9, -2.0);
    sign.rotation.y = Math.PI;
    add(kit.box(BAY - 0.2, 1.4, 0.12, trim, 'metal'), 0, roofY + 0.9, -1.92);
    bay.add(sign);
    add(kit.cylinder(0.05, 0.08, 4, 0xdfe4ec, 'metal', 5), 2.4, roofY + 2, 4);
    add(kit.blob(0.18, 0xff3b3b, 'lit'), 2.4, roofY + 4.05, 4);
  }

  if (isBox) {
    // The crew in team kit, waiting at the box with tyres and the jack.
    for (let k = 0; k < 6; k++) {
      // In front of the door, clear of a car standing on the outer line.
      const x = -2.4 + k * 0.95;
      const z = -0.45 - (k % 2) * 0.3;
      addPerson(kit, bay, x, z, 9000 + k, 0);
      const vest = kit.box(0.5, 0.4, 0.32, team, 'gloss');
      vest.position.set(x, 1.24, z);
      bay.add(vest);
    }
    const jack = kit.box(1.4, 0.25, 0.3, 0xd7dde6, 'metal');
    jack.position.set(-2.9, 0.13, -0.3);
    bay.add(jack);
  }
  ctx.group.add(bay);
}

/**
 * The overhead PIT STOP gantry: a post on the pit wall, a beam out to the
 * garage canopy, a lit sign over both box lines and a light above each box,
 * so the stopping point reads from anywhere on the circuit.
 */
function pitStopGantry(ctx: SceneryContext): void {
  const { kit, track } = ctx;
  const s = track.pitBoxS;
  const half = track.map.width / 2;
  const wallLat = half + 0.45;
  const front = garageFront(track);
  const mid = (track.pitOffset + track.pitOffset2) / 2;
  const g = new THREE.Group();
  const c = track.pointAt(s, 0);
  g.position.set(c.x, track.sampleAt(s).y, c.z);
  // Local x along the track; local z = -lateral.
  g.rotation.y = -track.headingAt(s);
  const h = 4.6;
  const span = front - wallLat + 0.6;
  const post = kit.box(0.35, h + 0.3, 0.35, 0x2a3140, 'metal');
  post.position.set(0, (h + 0.3) / 2, -wallLat);
  post.castShadow = true;
  const beam = kit.box(0.5, 0.45, span, 0x2a3140, 'metal');
  beam.position.set(0, h, -(wallLat + span / 2 - 0.3));
  beam.castShadow = true;
  g.add(post, beam);
  ctx.props.solid(track.pointAt(s, wallLat), 0.25, h);

  // Lit sign facing the arriving cars.
  const tex = textTexture('PIT STOP', '#ffd23b', '#141821');
  const mat = new THREE.MeshBasicMaterial({ map: tex });
  const geo = new THREE.PlaneGeometry(4.6, 1.3);
  ctx.disposables.push(tex, mat, geo);
  const sign = new THREE.Mesh(geo, mat);
  sign.position.set(-0.32, h - 0.95, -mid);
  sign.rotation.y = -Math.PI / 2;
  const board = kit.box(0.2, 1.45, 4.8, 0x141821, 'metal');
  board.position.set(-0.18, h - 0.95, -mid);
  g.add(board, sign);
  // A green box light above each line, red on the back.
  for (const lat of [track.pitOffset, track.pitOffset2]) {
    const lamp = kit.box(0.3, 0.3, 0.5, 0x3dff7a, 'lit');
    lamp.position.set(0, h - 0.35, -lat);
    const housing = kit.box(0.32, 0.4, 0.62, 0x101318, 'metal');
    housing.position.set(0.17, h - 0.35, -lat);
    g.add(lamp, housing);
  }
  ctx.group.add(g);
}
