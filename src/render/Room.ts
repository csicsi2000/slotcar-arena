import * as THREE from 'three';
import type { Theme } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import { keepUnbatched } from './batchStatic';
import { hash01, type PropKit } from './PropKit';
import { GROUND_Y } from './Scenery';

/** The track is 1:32, so one real metre of room is 32 metres of world. */
export const ROOM_SCALE = 32;

/** Floor, walls and light tones for each time of day. */
const TONES: Record<Theme, { wall: number; trim: number; floor: [string, string]; window: number; lamp: number }> = {
  day: { wall: 0xd9d2c3, trim: 0xf6f3ec, floor: ['#b07f4e', '#9c6d40'], window: 0xcfe8ff, lamp: 0xfff2d8 },
  dusk: { wall: 0xa9836b, trim: 0xd8bda4, floor: ['#8a5a36', '#784b2b'], window: 0xffa564, lamp: 0xffd9a0 },
  night: { wall: 0x2b3146, trim: 0x4a5270, floor: ['#3b2c25', '#32251f'], window: 0x1b2a55, lamp: 0xffcf8a },
};

function floorTexture(colors: [string, string]): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const board = 64;
  for (let row = 0; row < 8; row++) {
    for (let k = -1; k < 3; k++) {
      const x = k * 256 + (row % 2) * 128;
      ctx.fillStyle = colors[(row * 3 + k + 4) % 2];
      ctx.fillRect(x, row * board, 256, board);
      ctx.fillStyle = `rgba(0,0,0,${0.03 + hash01(row, k + 9) * 0.1})`;
      ctx.fillRect(x, row * board, 256, board);
      // Grain, then the gaps between the boards.
      ctx.strokeStyle = 'rgba(40,20,8,0.13)';
      for (let g = 0; g < 5; g++) {
        const y = row * board + 6 + hash01(row, k + 9, g) * (board - 12);
        ctx.beginPath();
        ctx.moveTo(x + 4, y);
        ctx.bezierCurveTo(x + 80, y + 5, x + 170, y - 5, x + 252, y + 2);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(20,10,4,0.55)';
      ctx.fillRect(x, row * board, 2, board);
    }
    ctx.fillStyle = 'rgba(20,10,4,0.55)';
    ctx.fillRect(0, row * board, 512, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * The room the slot-car set is laid out in: a wooden floor around the play
 * mat, walls, a window and life-size furniture towering over the cars.
 * Everything stands clear of the mat, so it never meets a car.
 */
export function buildRoom(
  group: THREE.Group, kit: PropKit, track: TrackModel, theme: Theme, disposables: { dispose(): void }[],
): { half: number } {
  const tone = TONES[theme];
  const t = track.tableBounds();
  const cx = (t.minX + t.maxX) / 2;
  const cz = (t.minZ + t.maxZ) / 2;
  const matX = (t.maxX - t.minX) / 2;
  const matZ = (t.maxZ - t.minZ) / 2;
  const half = Math.max(matX, matZ) + 95;
  const wallH = 2.7 * ROOM_SCALE;
  const floorY = GROUND_Y - 0.9;

  const tex = floorTexture(tone.floor);
  tex.repeat.set(half / 34, half / 34);
  const floorGeo = new THREE.PlaneGeometry(half * 2, half * 2);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.set(cx, floorY, cz);
  floor.receiveShadow = true;
  keepUnbatched(floor);
  group.add(floor);
  disposables.push(tex, floorGeo, floorMat);

  const at = (mesh: THREE.Mesh, x: number, y: number, z: number, cast = true) => {
    mesh.position.set(cx + x, floorY + y, cz + z);
    mesh.castShadow = cast;
    group.add(mesh);
    return mesh;
  };

  // The mat's bound edge.
  for (const side of [-1, 1]) {
    at(kit.box(matX * 2 + 3, 1.1, 1.5, 0x2f5d34), 0, 0.5, side * (matZ + 0.75), false);
    at(kit.box(1.5, 1.1, matZ * 2, 0x2f5d34), side * (matX + 0.75), 0.5, 0, false);
  }

  // Walls and ceiling face inward only: the overview camera, high above,
  // looks straight in as if into a doll's house.
  const wallMat = new THREE.MeshStandardMaterial({ color: tone.wall, roughness: 0.95 });
  const ceilingMat = new THREE.MeshStandardMaterial({ color: tone.trim, roughness: 0.95 });
  const wallGeo = new THREE.PlaneGeometry(half * 2, wallH);
  const ceilingGeo = new THREE.PlaneGeometry(half * 2, half * 2);
  ceilingGeo.rotateX(Math.PI / 2);
  disposables.push(wallMat, ceilingMat, wallGeo, ceilingGeo);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const wall = new THREE.Mesh(wallGeo, wallMat);
    wall.position.set(cx - Math.sin(a) * half, floorY + wallH / 2, cz - Math.cos(a) * half);
    wall.rotation.y = a;
    keepUnbatched(wall);
    group.add(wall);
    const skirting = kit.box(half * 2, 4, 0.8, tone.trim);
    skirting.position.set(cx - Math.sin(a) * (half - 0.4), floorY + 2, cz - Math.cos(a) * (half - 0.4));
    skirting.rotation.y = a;
    group.add(skirting);
  }
  const ceiling = new THREE.Mesh(ceilingGeo, ceilingMat);
  ceiling.position.set(cx, floorY + wallH, cz);
  keepUnbatched(ceiling);
  group.add(ceiling);

  // A big window on the far wall, with whatever time of day is outside.
  const windowMat = new THREE.MeshBasicMaterial({ color: tone.window });
  windowMat.color.multiplyScalar(theme === 'night' ? 1 : 1.25);
  const paneGeo = new THREE.PlaneGeometry(74, 44);
  disposables.push(windowMat, paneGeo);
  for (const x of [-half * 0.42, half * 0.42]) {
    const pane = new THREE.Mesh(paneGeo, windowMat);
    pane.position.set(cx + x, floorY + 48, cz - half + 0.5);
    keepUnbatched(pane);
    group.add(pane);
    at(kit.box(80, 3, 2, tone.trim), x, 71, -half + 1, false);
    at(kit.box(84, 2.4, 6, tone.trim), x, 25, -half + 2.5, false);
    for (const px of [-38.5, 0, 38.5]) at(kit.box(2.4, 46, 1.6, tone.trim), x + px, 48, -half + 1, false);
    at(kit.box(76, 1.6, 1.4, tone.trim), x, 48, -half + 1, false);
    // Curtains.
    for (const side of [-1, 1]) {
      for (let k = 0; k < 5; k++) {
        at(kit.cylinder(2.2, 2.6, 68, theme === 'night' ? 0x4a2f52 : 0xb4543f, 'matte', 8), x + side * (42 + k * 3.6), 38, -half + 5, false);
      }
    }
  }

  // Sofa along one wall, a bookcase on another, a side table with a lamp.
  const sofa = theme === 'night' ? 0x34425f : 0x4f7388;
  const sofaX = half - 20;
  at(kit.box(30, 9, 74, sofa), sofaX, 8.5, 0);
  at(kit.box(9, 30, 74, sofa), sofaX + 12, 15, 0);
  for (const side of [-1, 1]) {
    at(kit.box(30, 20, 9, sofa), sofaX, 10, side * 41);
    at(kit.box(24, 6, 34, sofa === 0x4f7388 ? 0x5d8297 : 0x3f4f70), sofaX - 1, 15.5, side * 17.5);
    for (const lx of [-12, 12]) at(kit.cylinder(1.2, 0.8, 4, 0x3a2618, 'matte', 8), sofaX + lx, 2, side * 40);
  }
  at(kit.box(6, 15, 17, 0xe0a83a), sofaX + 4, 25, -24).rotation.z = -0.3;

  const caseX = -half + 7;
  at(kit.box(12, 66, 2, 0x6a4529), caseX, 33, -30);
  at(kit.box(12, 66, 2, 0x6a4529), caseX, 33, 30);
  at(kit.box(1, 66, 60, 0x55361f), caseX - 5.5, 33, 0);
  for (let shelf = 0; shelf < 5; shelf++) {
    const y = 2 + shelf * 15.5;
    at(kit.box(12, 1.6, 60, 0x6a4529), caseX, y, 0);
    if (shelf === 4) break;
    let z = -28;
    let n = 0;
    while (z < 24) {
      const u = hash01(shelf, n, 71);
      const w = 1.4 + hash01(shelf, n, 72) * 2;
      const h = 8.5 + hash01(shelf, n, 73) * 4.5;
      if (u > 0.12) {
        const covers = [0x9b3a3a, 0x2f5d7c, 0xd8a440, 0x3f7a55, 0x6b4a86, 0xe7e0d0, 0x24304a];
        const book = at(kit.box(9, 1, 1, covers[Math.floor(u * 97) % covers.length]), caseX, y + 0.8 + h / 2, z + w / 2, false);
        book.scale.set(1, h, w);
      }
      z += w + (u > 0.9 ? 5 : 0.15);
      n++;
    }
  }

  const tableX = sofaX;
  const tableZ = -68;
  at(kit.cylinder(12, 12, 1.4, 0x7a5232, 'gloss', 24), tableX, 18, tableZ);
  at(kit.cylinder(1.4, 1.4, 17, 0x3a2618, 'matte', 10), tableX, 9, tableZ);
  at(kit.cylinder(6, 7, 1, 0x3a2618, 'matte', 20), tableX, 0.5, tableZ);
  at(kit.cylinder(1, 2.6, 9, 0xe9e2d2, 'gloss', 14), tableX, 23, tableZ);
  const shadeGeo = new THREE.CylinderGeometry(4.6, 7.2, 9, 20, 1, true);
  const shadeMat = new THREE.MeshBasicMaterial({ color: tone.lamp, side: THREE.DoubleSide });
  shadeMat.color.multiplyScalar(theme === 'day' ? 0.9 : 1.5);
  disposables.push(shadeGeo, shadeMat);
  const shade = new THREE.Mesh(shadeGeo, shadeMat);
  shade.position.set(cx + tableX, floorY + 32, cz + tableZ);
  group.add(shade);
  if (theme !== 'day') {
    const light = new THREE.PointLight(tone.lamp, theme === 'night' ? 9000 : 5000, 320, 1.7);
    light.position.set(cx + tableX - 8, floorY + 34, cz + tableZ);
    group.add(light);
  }

  // Things left lying around the mat: a mug, pencils, building bricks and
  // the hand controllers the race is run with.
  const near = matZ + 26;
  at(kit.cylinder(3.4, 3.1, 8, 0xd9483b, 'gloss', 20), -matX * 0.55, 4, near);
  at(kit.cylinder(2.9, 2.9, 0.2, 0x3a2012, 'matte', 20), -matX * 0.55, 7.95, near, false);
  const handle = new THREE.TorusGeometry(2.2, 0.55, 8, 18);
  const mugMat = new THREE.MeshStandardMaterial({ color: 0xd9483b, roughness: 0.38 });
  disposables.push(handle, mugMat);
  const loop = new THREE.Mesh(handle, mugMat);
  loop.position.set(cx - matX * 0.55 - 3.8, floorY + 4.2, cz + near);
  group.add(loop);
  const bricks = [0xe63953, 0x3ba7ff, 0xffd23b, 0x4ee36a, 0xff8a2b];
  for (let i = 0; i < 16; i++) {
    const x = -matX * 0.1 + hash01(i, 81) * matX;
    const z = near - 9 + hash01(i, 82) * 24;
    const brick = at(kit.box(4, 1.9, 2, bricks[i % bricks.length], 'gloss'), x, 0.95, z);
    brick.rotation.y = hash01(i, 83) * 6;
  }
  for (let i = 0; i < 3; i++) {
    const pencil = at(kit.cylinder(0.32, 0.32, 17, [0xe6b422, 0x2f7de1, 0xd9483b][i], 'gloss', 6), -matX * 0.2 + i * 5, 0.35, -near + i * 2.5);
    pencil.rotation.set(0, 0.5 + i * 0.7, Math.PI / 2, 'YXZ');
  }
  for (const [i, color] of [0xff3b5c, 0x3ba7ff].entries()) {
    const x = -matX * 0.3 - i * 14;
    const grip = at(kit.box(2.4, 6.4, 2, 0x1b202b, 'gloss'), x, 1.1, near - 6);
    grip.rotation.set(Math.PI / 2, 0, 0.4 + i * 0.5);
    const trigger = at(kit.box(1.4, 2.8, 1.4, color, 'gloss'), x + 0.7, 2.4, near - 7.4);
    trigger.rotation.copy(grip.rotation);
  }
  return { half };
}
