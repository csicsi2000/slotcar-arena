import * as THREE from 'three';
import { CAR_COLORS } from '../core/types';
import type { CarVisual, Vec2 } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

interface CarObject {
  group: THREE.Group;
  ring: THREE.Mesh;
  alert: THREE.Mesh;
  wheels: THREE.Mesh[];
  disposables: { dispose(): void }[];
}

function numberTexture(n: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b0e14';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 44px Rajdhani, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n + 1), 32, 34);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Instantiates and positions detailed low-poly slot cars. */
export class CarRenderer {
  readonly group = new THREE.Group();
  private cars = new Map<number, CarObject>();

  private build(colorIndex: number): CarObject {
    const color = CAR_COLORS[colorIndex % CAR_COLORS.length];
    const style = colorIndex % 4;
    const group = new THREE.Group();
    const disposables: { dispose(): void }[] = [];

    const addBox = (
      size: [number, number, number], pos: [number, number, number], mat: THREE.Material,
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

    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.45 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xf2f4f8, roughness: 0.35, metalness: 0.3 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x11161f, roughness: 0.55, metalness: 0.35 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x14202e, roughness: 0.12, metalness: 0.7 });
    const tyreMat = new THREE.MeshStandardMaterial({ color: 0x0a0c11, roughness: 0.95 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xc8ced8, roughness: 0.3, metalness: 0.8 });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff4d6 });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2b40 });

    // Main body varies by style: open wheeler, GT, prototype or muscle car.
    if (style === 0) {
      addBox([2.35, 0.34, 0.86], [0, 0.52, 0], bodyMat);
      addBox([0.95, 0.2, 0.66], [1.28, 0.46, 0], bodyMat);
      addBox([0.8, 0.28, 0.72], [-0.28, 0.82, 0], glassMat);
      addBox([0.55, 0.06, 1.42], [1.34, 0.40, 0], darkMat);
      addBox([0.6, 0.08, 1.28], [-1.32, 0.92, 0], darkMat);
    } else if (style === 1) {
      addBox([2.55, 0.52, 1.22], [0, 0.55, 0], bodyMat);
      addBox([1.0, 0.34, 1.0], [-0.1, 0.94, 0], glassMat);
      addBox([0.22, 0.34, 1.2], [-1.2, 0.95, 0], darkMat);
      addBox([0.42, 0.05, 1.25], [-1.15, 1.16, 0], accentMat);
    } else if (style === 2) {
      addBox([2.7, 0.32, 1.16], [0, 0.48, 0], bodyMat);
      addBox([1.3, 0.24, 0.94], [0.55, 0.66, 0], bodyMat);
      addBox([0.8, 0.28, 0.78], [-0.35, 0.82, 0], glassMat);
      addBox([0.7, 0.08, 1.3], [-1.3, 1.0, 0], darkMat);
      addBox([0.12, 0.5, 0.1], [-1.1, 0.76, 0.5], darkMat);
      addBox([0.12, 0.5, 0.1], [-1.1, 0.76, -0.5], darkMat);
    } else {
      addBox([2.6, 0.6, 1.3], [0, 0.62, 0], bodyMat);
      addBox([1.25, 0.38, 1.12], [-0.1, 1.08, 0], glassMat);
      addBox([0.16, 0.12, 1.34], [1.28, 0.72, 0], accentMat);
      addBox([0.16, 0.12, 1.34], [-1.28, 0.72, 0], tailMat);
    }

    // Racing stripe and number.
    addBox([1.5, 0.02, 0.22], [0.2, style === 3 ? 1.29 : 0.72, 0], accentMat);
    const numberTex = numberTexture(colorIndex);
    const numberGeo = new THREE.PlaneGeometry(0.6, 0.6);
    const numberMat = new THREE.MeshBasicMaterial({ map: numberTex, transparent: true });
    const number = new THREE.Mesh(numberGeo, numberMat);
    number.rotation.x = -Math.PI / 2;
    number.position.set(0.15, style === 3 ? 1.3 : 0.72, 0);
    group.add(number);
    disposables.push(numberGeo, numberMat, numberTex);

    // Helmet.
    const helmetGeo = new THREE.SphereGeometry(0.24, 12, 10);
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0x1c2433, roughness: 0.2, metalness: 0.5 });
    const helmet = new THREE.Mesh(helmetGeo, helmetMat);
    helmet.position.set(-0.25, 1.15, 0);
    helmet.castShadow = true;
    group.add(helmet);
    disposables.push(helmetGeo, helmetMat);

    // Wheels with rims.
    const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.28, 16);
    wheelGeo.rotateX(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.3, 12);
    rimGeo.rotateX(Math.PI / 2);
    const wheels: THREE.Mesh[] = [];
    const wheelZ = style === 0 ? 0.72 : 0.62;
    for (const x of [0.92, -0.92]) {
      for (const z of [wheelZ, -wheelZ]) {
        const wheel = new THREE.Mesh(wheelGeo, tyreMat);
        wheel.position.set(x, 0.35, z);
        wheel.castShadow = true;
        const rim = new THREE.Mesh(rimGeo, rimMat);
        rim.position.copy(wheel.position);
        group.add(wheel, rim);
        wheels.push(wheel);
      }
    }
    disposables.push(wheelGeo, rimGeo);

    addBox([0.12, 0.16, 0.22], [1.35, 0.5, 0.3], headMat);
    addBox([0.12, 0.16, 0.22], [1.35, 0.5, -0.3], headMat);
    addBox([0.1, 0.12, 0.25], [-1.34, 0.55, 0.35], tailMat);
    addBox([0.1, 0.12, 0.25], [-1.34, 0.55, -0.35], tailMat);

    const ringGeo = new THREE.RingGeometry(1.45, 1.72, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x2ee6ff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.07;
    group.add(ring);
    disposables.push(ringGeo, ringMat);

    const alertGeo = new THREE.ConeGeometry(0.42, 0.75, 4);
    alertGeo.rotateX(Math.PI);
    const alertMat = new THREE.MeshBasicMaterial({ color: 0xffb02e });
    const alert = new THREE.Mesh(alertGeo, alertMat);
    alert.position.set(0, 2.5, 0);
    group.add(alert);
    disposables.push(alertGeo, alertMat);

    return { group, ring, alert, wheels, disposables };
  }

  /** A yellow safety car with a flashing roof beacon. */
  static createSafetyCar(): { group: THREE.Group; beacon: THREE.Mesh; dispose(): void } {
    const group = new THREE.Group();
    const disposables: { dispose(): void }[] = [];
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffd23b, roughness: 0.35, metalness: 0.35 });
    const blackMat = new THREE.MeshStandardMaterial({ color: 0x14171e, roughness: 0.7 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1a2738, roughness: 0.15, metalness: 0.6 });
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b3b });
    const add = (size: [number, number, number], pos: [number, number, number], mat: THREE.Material): THREE.Mesh => {
      const geo = new THREE.BoxGeometry(...size);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(...pos);
      mesh.castShadow = true;
      group.add(mesh);
      disposables.push(geo, mat);
      return mesh;
    };
    add([2.8, 0.6, 1.35], [0, 0.6, 0], bodyMat);
    add([1.3, 0.42, 1.1], [-0.1, 1.1, 0], glassMat);
    add([2.8, 0.12, 1.38], [0, 0.42, 0], blackMat);
    const beacon = add([0.42, 0.24, 0.42], [0, 1.4, 0], beaconMat);
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 14);
    wheelGeo.rotateX(Math.PI / 2);
    for (const x of [1.0, -1.0]) for (const z of [0.65, -0.65]) {
      const wheel = new THREE.Mesh(wheelGeo, blackMat);
      wheel.position.set(x, 0.36, z);
      group.add(wheel);
    }
    disposables.push(wheelGeo);
    group.visible = false;
    return { group, beacon, dispose: () => disposables.forEach((d) => d.dispose()) };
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
      const sample = visual.deslotted ? null : track.sampleAt(visual.s);
      const pos: Vec2 = visual.deslotted
        ? visual.world
        : track.pointAt(visual.s, visual.lateral);
      const angle = visual.deslotted ? visual.worldAngle : track.headingAt(visual.s);
      const y = sample ? sample.y : 0.1;
      obj.group.position.set(pos.x, y + 0.08, pos.z);
      obj.group.rotation.y = -angle;
      obj.group.rotation.z = visual.deslotted ? Math.sin(time * 6) * 0.1 : visual.slide * 0.06;
      obj.ring.visible = visual.id === localId;
      obj.alert.visible = visual.deslotted;
      if (obj.alert.visible) obj.alert.position.y = y + 2.4 + Math.sin(time * 5) * 0.18;
      for (const wheel of obj.wheels) wheel.rotation.x += visual.speed * 0.02;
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
