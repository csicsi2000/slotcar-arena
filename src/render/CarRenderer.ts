import * as THREE from 'three';
import { CAR_COLORS } from '../core/types';
import type { CarVisual, Vec2 } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

interface CarObject {
  group: THREE.Group;
  ring: THREE.Mesh;
  alert: THREE.Mesh;
  disposables: { dispose(): void }[];
}

/** Instantiates and positions the low-poly slot cars. */
export class CarRenderer {
  readonly group = new THREE.Group();
  private cars = new Map<number, CarObject>();

  private build(colorIndex: number): CarObject {
    const color = CAR_COLORS[colorIndex % CAR_COLORS.length];
    const group = new THREE.Group();
    const disposables: { dispose(): void }[] = [];

    const addBox = (
      size: [number, number, number],
      pos: [number, number, number],
      mat: THREE.Material,
    ): THREE.Mesh => {
      const geo = new THREE.BoxGeometry(...size);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(...pos);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      disposables.push(geo, mat);
      return mesh;
    };

    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.35 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x10141c, roughness: 0.5, metalness: 0.3 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x14202e, roughness: 0.15, metalness: 0.6 });
    const tyreMat = new THREE.MeshStandardMaterial({ color: 0x0a0c11, roughness: 0.95 });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff4d6 });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2b40 });

    addBox([1.85, 0.3, 0.9], [0, 0.42, 0], bodyMat);
    addBox([0.75, 0.18, 0.76], [1.05, 0.36, 0], bodyMat);
    addBox([0.5, 0.22, 0.72], [-0.55, 0.5, 0], bodyMat);
    addBox([0.8, 0.24, 0.62], [-0.08, 0.67, 0], glassMat);
    addBox([0.42, 0.06, 1.12], [-1.02, 0.74, 0], darkMat);
    addBox([0.08, 0.3, 0.08], [-0.92, 0.58, 0.42], darkMat);
    addBox([0.08, 0.3, 0.08], [-0.92, 0.58, -0.42], darkMat);
    addBox([0.12, 0.16, 0.2], [1.32, 0.4, 0.28], headMat);
    addBox([0.12, 0.16, 0.2], [1.32, 0.4, -0.28], headMat);
    addBox([0.1, 0.12, 0.2], [-1.16, 0.45, 0.3], tailMat);
    addBox([0.1, 0.12, 0.2], [-1.16, 0.45, -0.3], tailMat);

    const wheelGeo = new THREE.CylinderGeometry(0.23, 0.23, 0.16, 14);
    wheelGeo.rotateX(Math.PI / 2);
    for (const x of [0.62, -0.62]) {
      for (const z of [0.52, -0.52]) {
        const wheel = new THREE.Mesh(wheelGeo, tyreMat);
        wheel.position.set(x, 0.25, z);
        wheel.castShadow = true;
        group.add(wheel);
      }
    }
    disposables.push(wheelGeo);

    const ringGeo = new THREE.RingGeometry(1.15, 1.38, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x2ee6ff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.07;
    group.add(ring);
    disposables.push(ringGeo, ringMat);

    const alertGeo = new THREE.ConeGeometry(0.32, 0.6, 4);
    alertGeo.rotateX(Math.PI);
    const alertMat = new THREE.MeshBasicMaterial({ color: 0xffb02e });
    const alert = new THREE.Mesh(alertGeo, alertMat);
    alert.position.set(0, 2.1, 0);
    group.add(alert);
    disposables.push(alertGeo, alertMat);

    return { group, ring, alert, disposables };
  }

  sync(visuals: CarVisual[], localId: number, track: TrackModel, time: number): void {
    const ids = new Set(visuals.map((v) => v.id));
    for (const [id, obj] of this.cars) {
      if (!ids.has(id)) {
        obj.group.removeFromParent();
        obj.disposables.forEach((d) => d.dispose());
        this.cars.delete(id);
      }
    }

    for (const visual of visuals) {
      let obj = this.cars.get(visual.id);
      if (!obj) {
        obj = this.build(visual.colorIndex);
        this.cars.set(visual.id, obj);
        this.group.add(obj.group);
      }
      const pos: Vec2 = visual.deslotted
        ? visual.world
        : track.pointAt(visual.s, visual.lateral);
      const angle = visual.deslotted ? visual.worldAngle : track.headingAt(visual.s);
      obj.group.position.set(pos.x, 0.06, pos.z);
      obj.group.rotation.y = -angle;
      obj.group.rotation.z = visual.deslotted ? Math.sin(time * 6) * 0.08 : 0;
      obj.ring.visible = visual.id === localId;
      obj.alert.visible = visual.deslotted;
      if (obj.alert.visible) obj.alert.position.y = 2.0 + Math.sin(time * 5) * 0.18;
    }
  }

  dispose(): void {
    for (const obj of this.cars.values()) {
      obj.group.removeFromParent();
      obj.disposables.forEach((d) => d.dispose());
    }
    this.cars.clear();
    this.group.clear();
  }
}
