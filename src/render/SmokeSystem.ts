import * as THREE from 'three';

interface Puff {
  sprite: THREE.Sprite;
  age: number;
  life: number;
  /** Radius in world metres: grows from size0 to size1 over its life. */
  size0: number;
  size1: number;
  alpha: number;
  vx: number;
  vy: number;
  vz: number;
}

const POOL_SIZE = 160;

/** Soft, irregular puff: several overlapping radial blobs on one canvas. */
function puffTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  for (let i = 0; i < 7; i++) {
    const cx = 36 + Math.random() * 56;
    const cy = 36 + Math.random() * 56;
    const r = 16 + Math.random() * 24;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(255,255,255,0.5)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Pooled, world-space tyre-smoke puffs. Sprites live in the scene, not on the
 * car, so each puff stays where the tyre scrubbed it while the car drives on;
 * they drift a little, rise, expand and fade. One shared texture, one
 * material per pooled sprite (per-puff opacity needs its own material).
 */
export class SmokeSystem {
  readonly group = new THREE.Group();

  private puffs: Puff[] = [];
  private cursor = 0;
  private texture = puffTexture();

  constructor() {
    for (let i = 0; i < POOL_SIZE; i++) {
      const material = new THREE.SpriteMaterial({
        map: this.texture,
        color: 0xdfe4ec,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.visible = false;
      this.group.add(sprite);
      this.puffs.push({
        sprite, age: 0, life: 0, size0: 0, size1: 0, alpha: 0,
        vx: 0, vy: 0, vz: 0,
      });
    }
  }

  /**
   * Drop one puff. `intensity` (skidIntensity, 0..1) drives how opaque and how
   * long-lived the smoke is — a car flirting with its limit leaves a haze,
   * a car on the edge leaves a proper plume.
   */
  spawn(x: number, y: number, z: number, vx: number, vz: number, intensity: number): void {
    const p = this.puffs[this.cursor];
    this.cursor = (this.cursor + 1) % this.puffs.length;
    p.age = 0;
    p.life = 0.5 + Math.random() * 0.45 + intensity * 0.35;
    p.size0 = 0.5 + Math.random() * 0.3;
    p.size1 = p.size0 + 1.5 + intensity * 1.6;
    p.alpha = 0.15 + 0.38 * intensity;
    p.vx = vx + (Math.random() - 0.5) * 0.9;
    p.vy = 0.7 + Math.random() * 0.8;
    p.vz = vz + (Math.random() - 0.5) * 0.9;
    p.sprite.position.set(x, y, z);
    p.sprite.visible = true;
    p.sprite.scale.set(p.size0, p.size0, 1);
    p.sprite.material.opacity = 0;
  }

  update(dt: number): void {
    for (const p of this.puffs) {
      if (p.age >= p.life) {
        if (p.sprite.visible) p.sprite.visible = false;
        continue;
      }
      p.age += dt;
      const t = Math.min(1, p.age / p.life);
      // Air drag slows the sideways throw; the puff keeps rising and swelling.
      const drag = Math.exp(-1.7 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.sprite.position.x += p.vx * dt;
      p.sprite.position.y += (p.vy + 0.5 * t) * dt;
      p.sprite.position.z += p.vz * dt;
      const size = p.size0 + (p.size1 - p.size0) * t;
      p.sprite.scale.set(size, size, 1);
      // Quick fade-in so puffs appear rather than pop, then a linear fade.
      const fadeIn = Math.min(1, t / 0.14);
      p.sprite.material.opacity = p.alpha * fadeIn * (1 - t);
    }
  }

  dispose(): void {
    for (const p of this.puffs) p.sprite.material.dispose();
    this.texture.dispose();
    this.group.clear();
    this.puffs = [];
  }
}
