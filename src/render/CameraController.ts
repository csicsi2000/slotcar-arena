import * as THREE from 'three';
import type { CameraMode, CarVisual, Vec2 } from '../core/types';
import { clamp, lerp } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

/** Fixed tabletop overview plus a smooth chase camera. */
export class CameraController {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'overview';

  private track: TrackModel | null = null;
  private center = new THREE.Vector3();
  private radius = 100;
  private zoom = 1;
  private pan = new THREE.Vector2();
  private look = new THREE.Vector3();
  private raycaster = new THREE.Raycaster();
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(48, aspect, 0.1, 1200);
    this.camera.position.set(0, 120, 90);
  }

  setTrack(track: TrackModel): void {
    this.track = track;
    const b = track.bounds();
    this.center.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
    this.radius = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) / 2;
    this.zoom = 1;
    this.pan.set(0, 0);
    this.look.copy(this.center);
    const dist = this.radius * 2.05;
    this.camera.position.set(this.center.x, dist * 0.96, this.center.z + dist * 0.62);
    this.camera.lookAt(this.center);
  }

  setMode(mode: CameraMode): void {
    this.mode = mode;
  }

  toggle(): CameraMode {
    this.mode = this.mode === 'overview' ? 'follow' : 'overview';
    return this.mode;
  }

  zoomBy(delta: number): void {
    this.zoom = clamp(this.zoom * (1 + delta * 0.0012), 0.4, 2.6);
  }

  panBy(dx: number, dy: number): void {
    this.pan.x = clamp(this.pan.x - dx * this.radius * 0.004, -this.radius, this.radius);
    this.pan.y = clamp(this.pan.y - dy * this.radius * 0.004, -this.radius, this.radius);
  }

  resetView(): void {
    this.zoom = 1;
    this.pan.set(0, 0);
  }

  update(dt: number, focus?: CarVisual): void {
    if (!this.track) return;
    let desired: THREE.Vector3;
    let lookAt: THREE.Vector3;

    if (this.mode === 'follow' && focus) {
      const pos = focus.deslotted
        ? focus.world
        : this.track.pointAt(focus.s, focus.lateral);
      const angle = focus.deslotted ? focus.worldAngle : this.track.headingAt(focus.s);
      const fx = Math.cos(angle);
      const fz = Math.sin(angle);
      desired = new THREE.Vector3(pos.x - fx * 14, 8.4, pos.z - fz * 14);
      lookAt = new THREE.Vector3(pos.x + fx * 8, 1.0, pos.z + fz * 8);
    } else {
      const dist = this.radius * 2.05 * this.zoom;
      desired = new THREE.Vector3(
        this.center.x + this.pan.x,
        dist * 0.96,
        this.center.z + this.pan.y + dist * 0.62,
      );
      lookAt = new THREE.Vector3(this.center.x + this.pan.x, 0, this.center.z + this.pan.y);
    }

    const t = 1 - Math.exp(-6 * dt);
    this.camera.position.lerp(desired, t);
    this.look.x = lerp(this.look.x, lookAt.x, t);
    this.look.y = lerp(this.look.y, lookAt.y, t);
    this.look.z = lerp(this.look.z, lookAt.z, t);
    this.camera.lookAt(this.look);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Convert a pointer position to a world point on the table plane. */
  screenToWorld(clientX: number, clientY: number, rect: DOMRect): Vec2 | null {
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.plane, hit)) return null;
    return { x: hit.x, z: hit.z };
  }
}
