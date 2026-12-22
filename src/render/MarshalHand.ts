import * as THREE from 'three';
import { PHYSICS } from '../physics/CarPhysics';
import { smoothstep } from '../core/types';

/** Seconds before the reslot at which the hand starts to come down. */
const REACH = 0.75;
/** Seconds before the reslot at which it has the car and starts lifting. */
const GRAB = 0.28;
/** Seconds the hand takes to leave again after setting the car down. */
const LEAVE = 0.34;
/** The car is lowered into the slot over the first moments after the reslot. */
const DROP = 0.14;
const HIGH = 26;
const LIFT = 2.4;

/** Where the hand is `t` seconds after the car came to rest off the slot. */
export function handPose(offTime: number, sinceReslot: number): { visible: boolean; hand: number; car: number } {
  if (sinceReslot >= 0) {
    if (sinceReslot > LEAVE) return { visible: false, hand: HIGH, car: 0 };
    const down = 1 - smoothstep(sinceReslot / DROP);
    const away = Math.max(0, (sinceReslot - DROP) / (LEAVE - DROP));
    return { visible: true, hand: LIFT * 0.5 * down + HIGH * away, car: LIFT * 0.5 * down };
  }
  const left = PHYSICS.autoReslotDelay - offTime;
  if (offTime < 0 || left > REACH) return { visible: false, hand: HIGH, car: 0 };
  if (left > GRAB) return { visible: true, hand: HIGH * (1 - smoothstep(1 - (left - GRAB) / (REACH - GRAB))), car: 0 };
  const lift = LIFT * smoothstep(1 - Math.max(0, left) / GRAB);
  return { visible: true, hand: lift, car: lift };
}

/**
 * The marshal: a giant hand that reaches down, picks a deslotted car up and
 * sets it back in its slot, the way every real slot-car race is run. It only
 * dresses up the reslot the simulation does anyway, on the same clock.
 */
export class MarshalHands {
  readonly group = new THREE.Group();
  private hands = new Map<number, { object: THREE.Group; off: number; since: number }>();
  private geometries: THREE.BufferGeometry[] = [];
  private skin = new THREE.MeshStandardMaterial({ color: 0xe0ac84, roughness: 0.72 });
  private nail = new THREE.MeshStandardMaterial({ color: 0xf1cdb4, roughness: 0.45 });
  private sleeve = new THREE.MeshStandardMaterial({ color: 0xff7a1f, roughness: 0.85 });
  private cuff = new THREE.MeshStandardMaterial({ color: 0xf3f4f7, roughness: 0.8 });

  private build(): THREE.Group {
    const hand = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D = hand) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      parent.add(mesh);
      this.geometries.push(geo);
      return mesh;
    };
    // Origin: between the fingertips, at the car's sills. Fingers reach down
    // one flank (+z) and the thumb down the other; the arm rises behind.
    const palm = add(new THREE.SphereGeometry(1, 16, 12), this.skin);
    palm.scale.set(1.65, 0.85, 1.35);
    palm.position.set(-0.2, 3.35, 0);
    const finger = (x: number, side: 1 | -1, length: number, radius: number) => {
      const root = new THREE.Group();
      root.position.set(x, 3.2, side * 0.95);
      hand.add(root);
      const upper = add(new THREE.CapsuleGeometry(radius, length * 0.42, 4, 10), this.skin, root);
      upper.position.set(0, -length * 0.16, side * 0.28);
      upper.rotation.x = -side * 0.75;
      const lower = add(new THREE.CapsuleGeometry(radius * 0.92, length * 0.5, 4, 10), this.skin, root);
      lower.position.set(0, -length * 0.62, side * 0.42);
      lower.rotation.x = side * 0.2;
      const tip = add(new THREE.SphereGeometry(radius * 0.62, 8, 6), this.nail, root);
      tip.scale.set(1, 1.3, 0.45);
      tip.position.set(0, -length * 0.86, side * (0.36 + radius * 0.8));
    };
    finger(1.05, 1, 2.9, 0.34);
    finger(0.32, 1, 3.05, 0.36);
    finger(-0.42, 1, 2.95, 0.35);
    finger(-1.12, 1, 2.6, 0.3);
    finger(0.5, -1, 2.8, 0.42);
    const arm = new THREE.Group();
    arm.position.set(-0.6, 3.7, 0);
    arm.rotation.z = 0.5;
    hand.add(arm);
    const wrist = add(new THREE.CylinderGeometry(0.95, 1.05, 2.4, 14), this.skin, arm);
    wrist.position.y = 1;
    const cuff = add(new THREE.CylinderGeometry(1.35, 1.35, 0.6, 16), this.cuff, arm);
    cuff.position.y = 2.3;
    const sleeve = add(new THREE.CylinderGeometry(1.9, 1.3, 26, 16), this.sleeve, arm);
    sleeve.position.y = 15.4;
    this.group.add(hand);
    return hand;
  }

  /**
   * Advance one car's marshal. Returns how far the car is held above the road.
   * `resting` is false while the car is still falling: nobody grabs that.
   */
  step(id: number, dt: number, deslotted: boolean, resting: boolean, x: number, y: number, z: number, heading: number): number {
    let entry = this.hands.get(id);
    if (!entry) {
      if (!deslotted) return 0;
      entry = { object: this.build(), off: 0, since: -1 };
      this.hands.set(id, entry);
    }
    if (deslotted) {
      if (entry.since >= 0) { entry.since = -1; entry.off = 0; }
      // The simulation waits for the landing too, so hold just short of the grab.
      entry.off = resting ? entry.off + dt : Math.min(entry.off + dt, PHYSICS.autoReslotDelay - REACH);
    } else if (entry.since < 0) {
      entry.since = entry.off > 0 ? 0 : LEAVE * 2;
      entry.off = 0;
    } else {
      entry.since += dt;
    }
    const pose = handPose(entry.off, deslotted ? -1 : entry.since);
    entry.object.visible = pose.visible;
    if (pose.visible) {
      entry.object.position.set(x, y + 0.35 + pose.hand, z);
      entry.object.rotation.y = -heading;
    }
    return pose.car;
  }

  hideAll(): void {
    for (const entry of this.hands.values()) {
      entry.object.visible = false;
      entry.since = LEAVE * 2;
      entry.off = 0;
    }
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of [this.skin, this.nail, this.sleeve, this.cuff]) m.dispose();
    this.group.clear();
  }
}
