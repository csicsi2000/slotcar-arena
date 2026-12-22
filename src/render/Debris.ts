import * as THREE from 'three';

const POOL = 96;
const GRAVITY = 24;

interface Chip {
  pos: THREE.Vector3; vel: THREE.Vector3;
  rot: THREE.Euler; spin: THREE.Vector3;
  size: THREE.Vector3; floor: number; age: number; life: number;
}

/**
 * Plastic shards thrown off a car that leaves its slot. Pooled instances in
 * one draw call; they bounce once or twice, settle and shrink away. Purely
 * visual: nothing here touches the simulation.
 */
export class Debris {
  readonly mesh: THREE.InstancedMesh;
  private chips: Chip[] = [];
  private cursor = 0;
  private live = false;
  private matrix = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private scale = new THREE.Vector3();
  private color = new THREE.Color();

  constructor() {
    this.mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.15 }),
      POOL,
    );
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.visible = false;
    for (let i = 0; i < POOL; i++) {
      this.chips.push({
        pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Euler(), spin: new THREE.Vector3(),
        size: new THREE.Vector3(), floor: 0, age: 1, life: 0,
      });
      // Creates the instance colour buffer up front, so it is in the first compile.
      this.mesh.setColorAt(i, this.color.setHex(0xffffff));
    }
  }

  /** Throw `count` shards from a point, carried along by the car's velocity. */
  burst(x: number, y: number, z: number, vx: number, vz: number, paint: number, count: number): void {
    const r = () => Math.random() - 0.5;
    for (let i = 0; i < count; i++) {
      const index = this.cursor;
      const chip = this.chips[index];
      this.cursor = (this.cursor + 1) % POOL;
      chip.pos.set(x + r() * 1.6, y + 0.3 + Math.random() * 0.6, z + r() * 1.6);
      chip.vel.set(vx * (0.25 + Math.random() * 0.6) + r() * 9, 3 + Math.random() * 7, vz * (0.25 + Math.random() * 0.6) + r() * 9);
      chip.rot.set(r() * 6, r() * 6, r() * 6);
      chip.spin.set(r() * 24, r() * 24, r() * 24);
      chip.size.set(0.14 + Math.random() * 0.34, 0.04 + Math.random() * 0.05, 0.1 + Math.random() * 0.22);
      chip.floor = y + 0.04;
      chip.age = 0;
      chip.life = 1.8 + Math.random() * 1.4;
      this.mesh.setColorAt(index, this.color.setHex(i % 3 === 0 ? 0x1a1e28 : i % 7 === 0 ? 0xf4f7fc : paint));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.live = true;
  }

  update(dt: number): void {
    if (!this.live) return;
    let any = false;
    this.chips.forEach((c, i) => {
      if (c.age >= c.life) {
        this.mesh.setMatrixAt(i, this.matrix.makeScale(0, 0, 0));
        return;
      }
      any = true;
      c.age += dt;
      c.vel.y -= GRAVITY * dt;
      c.pos.addScaledVector(c.vel, dt);
      if (c.pos.y < c.floor) {
        c.pos.y = c.floor;
        c.vel.set(c.vel.x * 0.5, Math.abs(c.vel.y) > 2 ? -c.vel.y * 0.35 : 0, c.vel.z * 0.5);
        c.spin.multiplyScalar(0.4);
      }
      c.rot.x += c.spin.x * dt;
      c.rot.y += c.spin.y * dt;
      c.rot.z += c.spin.z * dt;
      const fade = Math.min(1, Math.max(0, (c.life - c.age) / 0.4));
      this.matrix.compose(c.pos, this.quat.setFromEuler(c.rot), this.scale.copy(c.size).multiplyScalar(fade));
      this.mesh.setMatrixAt(i, this.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = any;
    this.live = any;
  }

  clear(): void {
    for (const c of this.chips) c.age = c.life;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
