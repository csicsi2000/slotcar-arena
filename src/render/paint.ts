import * as THREE from 'three';
import type { Theme } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import { hash01, valueNoise } from './PropKit';

/** Metres per repeat of the grass texture. */
const GRASS_TILE = 32;

/**
 * Grass texture coordinates anchored to the world, so the open ground and
 * any grassy slope built elsewhere (banked-turn embankments) line up with
 * no seam where they meet.
 */
export function grassUv(x: number, z: number): [number, number] {
  return [x / GRASS_TILE, -z / GRASS_TILE];
}

/**
 * The slow colour wash laid over the grass texture (lusher, darker hollows
 * and drier, yellower rises), as a vertex colour at world (x, z).
 */
export function grassTint(x: number, z: number, theme: Theme, out = new THREE.Color()): THREE.Color {
  const dark = GRASS_DARK;
  const light = theme === 'night' ? GRASS_LIGHT_NIGHT : GRASS_LIGHT;
  const n = valueNoise(x / 160, z / 160, 5) * 0.6 + valueNoise(x / 55, z / 55, 6) * 0.4;
  return out.setRGB(1, 1, 1).lerp(n < 0.5 ? dark : light, Math.min(1, Math.abs(n - 0.5) * 2.4));
}
const GRASS_DARK = new THREE.Color(0.74, 0.82, 0.72);
const GRASS_LIGHT = new THREE.Color(1.14, 1.1, 0.88);
const GRASS_LIGHT_NIGHT = new THREE.Color(1.08, 1.12, 1.05);

/** A framed text board (billboards, pit signs, painted lane text). */
export function textTexture(text: string, color: string, background: string, frame = true): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (frame) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 8;
    ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);
  }
  ctx.fillStyle = color;
  ctx.font = 'bold 72px Rajdhani, Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 4, canvas.width - 36);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Painted road lettering in one atlas: the grid numbers 1–8 and the pit
 * words, white on transparent, so every bit of lettering on the road shares
 * one material (one draw call).
 */
export const ROAD_GLYPHS = ['1', '2', '3', '4', '5', '6', '7', '8', 'PIT', 'BOX', 'PIT IN', 'PIT OUT', 'POLE'] as const;
export type RoadGlyph = typeof ROAD_GLYPHS[number];

export function roadLetteringTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  const cell = 128;
  canvas.width = cell * 4;
  canvas.height = cell * 4;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ROAD_GLYPHS.forEach((glyph, i) => {
    const cx = (i % 4) * cell + cell / 2;
    const cy = Math.floor(i / 4) * cell + cell / 2;
    const size = glyph.length === 1 ? 104 : glyph.length <= 4 ? 56 : 36;
    ctx.font = `bold ${size}px Rajdhani, Inter, sans-serif`;
    ctx.fillText(glyph, cx, cy + 4, cell - 10);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** The atlas cell of a glyph as [u0, v0, u1, v1]. */
function glyphUv(glyph: RoadGlyph): [number, number, number, number] {
  const i = ROAD_GLYPHS.indexOf(glyph);
  const u0 = (i % 4) / 4;
  const v1 = 1 - Math.floor(i / 4) / 4;
  return [u0, v1 - 0.25, u0 + 0.25, v1];
}

/**
 * Road lettering lying flat on the track, reading in the direction of travel.
 * `size` is the side of the square glyph cell in metres.
 */
export function roadGlyph(
  track: TrackModel, s: number, lateral: number, size: number, glyph: RoadGlyph,
  material: THREE.Material, lift = 0.05,
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(size, size);
  const [u0, v0, u1, v1] = glyphUv(glyph);
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) < 0.5 ? u0 : u1, uv.getY(i) < 0.5 ? v0 : v1);
  }
  geo.userData.decalLift = lift;
  const mesh = new THREE.Mesh(geo, material);
  placeFlat(mesh, track, s, lateral, lift);
  // Text reads from the driver's seat: its top points down the road.
  mesh.rotateZ(-Math.PI / 2);
  return mesh;
}

/** Lay a plane flat on the road at (s, lateral), local X along the track. */
export function placeFlat(mesh: THREE.Mesh, track: TrackModel, s: number, lateral: number, lift: number): void {
  const p = track.pointAt(s, lateral);
  mesh.position.set(p.x, track.surfaceY(s, lateral) + lift, p.z);
  const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -track.headingAt(s));
  // Lean with the banked road (rotation about the tangent).
  const bank = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -track.bankAt(s));
  const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  mesh.quaternion.copy(yaw).multiply(bank).multiply(flat);
}

/** Flat track-side decal: local X follows the tangent, local Y the normal. */
export function flatDecal(
  track: TrackModel, s: number, lateral: number, along: number, across: number,
  texture: THREE.Texture, opacity = 1,
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(along, across),
    new THREE.MeshBasicMaterial({
      map: texture, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false,
    }),
  );
  placeFlat(mesh, track, s, lateral, 0.07);
  mesh.geometry.userData.decalLift = 0.07;
  return mesh;
}

/** Ground colours per theme: base grass and the two tints the noise blends to. */
export const GROUND_COLORS: Record<Theme, { base: string; dark: string; light: string }> = {
  day: { base: '#5a8a45', dark: '#4a7a3b', light: '#73a050' },
  dusk: { base: '#5a7039', dark: '#465a2e', light: '#788040' },
  night: { base: '#1e3427', dark: '#162a1f', light: '#284232' },
};

/**
 * Seamless grass: soft clumps of darker and lighter turf, fine blades and a
 * few bare patches. Tiles every few tens of metres; the ground mesh adds a
 * slow colour wash on top so the repeat does not read.
 */
export function grassTexture(theme: Theme): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const colors = GROUND_COLORS[theme];
  ctx.fillStyle = colors.base;
  ctx.fillRect(0, 0, size, size);

  // Clumps: soft blobs drawn at every wrap offset so the tile is seamless.
  const blob = (x: number, y: number, r: number, color: string, alpha: number) => {
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const gx = x + ox;
        const gy = y + oy;
        if (gx + r < 0 || gx - r > size || gy + r < 0 || gy - r > size) continue;
        const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
        g.addColorStop(0, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = alpha;
        ctx.fillStyle = g;
        ctx.fillRect(gx - r, gy - r, r * 2, r * 2);
      }
    }
    ctx.globalAlpha = 1;
  };
  // Kept small and faint: the ground mesh supplies the big colour changes,
  // and large clumps here would repeat as a visible pattern from above.
  for (let i = 0; i < 140; i++) {
    blob(hash01(i, 1) * size, hash01(i, 2) * size, 10 + hash01(i, 3) * 22,
      i % 2 ? colors.dark : colors.light, 0.22);
  }
  // A few worn, earthy patches.
  for (let i = 0; i < 4; i++) {
    blob(hash01(i, 7) * size, hash01(i, 8) * size, 8 + hash01(i, 9) * 10,
      theme === 'night' ? '#1d2420' : '#7d6b45', 0.18);
  }
  // Blades: short strokes in light and dark, each pointing its own way.
  // Seen from above grass has no grain; strokes all drawn the same way read
  // as streaks, worst on a slope facing the camera (banked-turn embankments).
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 9000; i++) {
    const x = hash01(i, 11) * size;
    const y = hash01(i, 12) * size;
    const len = 1.5 + hash01(i, 13) * 2.5;
    const angle = hash01(i, 14) * Math.PI * 2;
    const light = hash01(i, 15) > 0.5;
    ctx.strokeStyle = theme === 'night'
      ? (light ? 'rgba(120,170,150,0.10)' : 'rgba(0,0,0,0.18)')
      : (light ? 'rgba(220,240,170,0.13)' : 'rgba(10,40,10,0.16)');
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
    ctx.stroke();
  }
  // Faint large-scale variation inside the tile.
  const img = ctx.getImageData(0, 0, size, size);
  for (let y = 0; img?.data && y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // The lattice wraps every 8 cells, so the tile stays seamless.
      const n = valueNoise((x / size) * 8, (y / size) * 8, 3, 8) - 0.5;
      const k = 1 + n * 0.05;
      const o = (y * size + x) * 4;
      img.data[o] = Math.min(255, img.data[o] * k);
      img.data[o + 1] = Math.min(255, img.data[o + 1] * k);
      img.data[o + 2] = Math.min(255, img.data[o + 2] * k);
    }
  }
  if (img?.data) ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
