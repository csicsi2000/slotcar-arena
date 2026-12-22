import * as THREE from 'three';
import type { Theme } from '../core/types';

/** The handful of looks every scenery part is made from. */
export type KitLook = 'matte' | 'gloss' | 'metal' | 'foliage' | 'glass' | 'lit' | 'sky';

/**
 * Builds scenery from vertex-coloured parts that share a handful of
 * materials. A tree, a garage or a spectator is a few boxes and blobs in
 * their own colours, yet everything made with one look bakes (batchStatic)
 * into a single draw call — so the trackside can be busy and colourful
 * without costing phones hundreds of draw calls.
 */
export class PropKit {
  private looks: Record<KitLook, THREE.Material>;
  private shapes = new Map<string, THREE.BufferGeometry>();
  private tinted = new Map<string, THREE.BufferGeometry>();
  private color = new THREE.Color();

  constructor(theme: Theme) {
    const night = theme === 'night';
    this.looks = {
      matte: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04 }),
      gloss: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.18 }),
      metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.7 }),
      foliage: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, flatShading: true }),
      glass: new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.12, metalness: 0.55,
        emissive: night ? 0x1f3550 : 0x000000,
      }),
      // Lit windows and strips: brighter than white at night, so they bloom.
      lit: new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setScalar(night ? 1.7 : 1) }),
      // Clouds: lit, but never fogged into the horizon colour.
      sky: new THREE.MeshLambertMaterial({ vertexColors: true, fog: false, flatShading: true, emissive: 0x707070 }),
    };
  }

  /** One mesh of a cached shape in a colour; receives shadows, casts none until asked. */
  private make(key: string, build: () => THREE.BufferGeometry, color: number, look: KitLook): THREE.Mesh {
    const tintKey = `${key}#${color}`;
    let geo = this.tinted.get(tintKey);
    if (!geo) {
      let shape = this.shapes.get(key);
      if (!shape) {
        shape = build();
        this.shapes.set(key, shape);
      }
      geo = shape.clone();
      this.color.setHex(color);
      const n = geo.getAttribute('position').count;
      const colors = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        colors[i * 3] = this.color.r;
        colors[i * 3 + 1] = this.color.g;
        colors[i * 3 + 2] = this.color.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      this.tinted.set(tintKey, geo);
    }
    const mesh = new THREE.Mesh(geo, this.looks[look]);
    mesh.receiveShadow = look !== 'lit' && look !== 'sky';
    return mesh;
  }

  box(w: number, h: number, d: number, color: number, look: KitLook = 'matte'): THREE.Mesh {
    return this.make(`box${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d), color, look);
  }

  cylinder(rTop: number, rBottom: number, h: number, color: number, look: KitLook = 'matte', segments = 8): THREE.Mesh {
    return this.make(`cyl${rTop}|${rBottom}|${h}|${segments}`,
      () => new THREE.CylinderGeometry(rTop, rBottom, h, segments), color, look);
  }

  cone(r: number, h: number, color: number, look: KitLook = 'foliage', segments = 7): THREE.Mesh {
    return this.make(`cone${r}|${h}|${segments}`, () => new THREE.ConeGeometry(r, h, segments), color, look);
  }

  /** A low-poly ball: foliage clumps, heads, clouds. */
  blob(r: number, color: number, look: KitLook = 'foliage', detail = 0): THREE.Mesh {
    return this.make(`ico${r}|${detail}`, () => new THREE.IcosahedronGeometry(r, detail), color, look);
  }

  rock(r: number, color: number): THREE.Mesh {
    return this.make(`rock${r}`, () => new THREE.DodecahedronGeometry(r, 0), color, 'matte');
  }

  /** A flat panel facing +z (signs, flags, window strips). */
  panel(w: number, h: number, color: number, look: KitLook = 'matte'): THREE.Mesh {
    return this.make(`panel${w}|${h}`, () => {
      // A thin box rather than a plane: it reads from both sides and shares
      // the box attribute layout, so it bakes with everything else.
      return new THREE.BoxGeometry(w, h, 0.06);
    }, color, look);
  }

  /** Every geometry and material the kit made (the baked copies are the caller's). */
  dispose(): void {
    for (const g of this.shapes.values()) g.dispose();
    for (const g of this.tinted.values()) g.dispose();
    for (const m of Object.values(this.looks)) m.dispose();
    this.shapes.clear();
    this.tinted.clear();
  }
}

/** Deterministic 0..1 noise from integers (placement must match on every client). */
export function hash01(a: number, b = 0, c = 0): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth 2D value noise in 0..1, deterministic; `period` makes it tile. */
export function valueNoise(x: number, z: number, seed = 0, period = 0): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fz = z - zi;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const w = (v: number) => (period ? ((v % period) + period) % period : v);
  const a = hash01(w(xi), w(zi), seed);
  const b = hash01(w(xi + 1), w(zi), seed);
  const c = hash01(w(xi), w(zi + 1), seed);
  const d = hash01(w(xi + 1), w(zi + 1), seed);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** Pick from a palette by a 0..1 value. */
export function pick<T>(list: readonly T[], u: number): T {
  return list[Math.min(list.length - 1, Math.floor(u * list.length))];
}
