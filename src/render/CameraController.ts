import * as THREE from 'three';
import type { CameraMode, CarVisual } from '../core/types';
import { clamp, driftAngle, lerp } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import { PHYSICS } from '../physics/CarPhysics';
import { cockpitEye, styleOf } from './CarRenderer';

const UP = new THREE.Vector3(0, 1, 0);

/** Tabletop overview plus a genuinely close follow camera that tracks your car. */
export class CameraController {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'follow';

  private track: TrackModel | null = null;
  private center = new THREE.Vector3();
  private radius = 100;
  private zoom = 1;
  private followZoom = 1;
  private pan = new THREE.Vector2();
  private look = new THREE.Vector3();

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
    this.followZoom = 1;
    this.pan.set(0, 0);
    this.look.copy(this.center);
    const dist = this.radius * 2.05;
    this.camera.position.set(this.center.x, dist * 0.96, this.center.z + dist * 0.62);
    this.camera.lookAt(this.center);
  }

  setMode(mode: CameraMode): void {
    if (mode !== this.mode) {
      this.mode = mode;
      // Start each follow session at the default, readable zoom.
      if (mode === 'follow') this.followZoom = 1;
    }
  }

  /** Cycle through the three views: follow → cockpit → overview. */
  toggle(): CameraMode {
    const order: CameraMode[] = ['follow', 'driver', 'overview'];
    this.setMode(order[(order.indexOf(this.mode) + 1) % order.length]);
    return this.mode;
  }

  /** Wheel-style zoom. Positive delta = zoom out (like scrolling down). */
  zoomBy(delta: number): void {
    const factor = clamp(1 + delta * 0.0012, 0.2, 5);
    // A positive wheel delta scrolls down / zooms out, i.e. the inverse of a
    // pinch-spread (which zooms in).
    this.zoomByScale(1 / factor);
  }

  /**
   * Ratio-based zoom used by touch pinch and the on-screen zoom buttons.
   * `scale > 1` means fingers spread outward / "+" pressed = zoom in.
   * A ratio is refresh-rate independent, unlike applying a raw pixel delta
   * once per pointermove (which made pinch zoom barely visible on phones).
   * The cockpit view is the driver's own eyes — there is nothing to zoom.
   */
  zoomByScale(scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0) return;
    if (this.mode === 'driver') return;
    const factor = clamp(scale, 0.2, 5);
    if (this.mode === 'follow') {
      this.followZoom = clamp(this.followZoom / factor, 0.42, 2.2);
    } else {
      this.zoom = clamp(this.zoom / factor, 0.4, 3);
    }
  }

  /** Current zoom factor (1 = default); useful for UI feedback. */
  get zoomLevel(): number {
    return this.mode === 'follow' ? this.followZoom : this.mode === 'driver' ? 1 : this.zoom;
  }

  panBy(dx: number, dy: number): void {
    this.pan.x = clamp(this.pan.x - dx * this.radius * 0.004, -this.radius, this.radius);
    this.pan.y = clamp(this.pan.y - dy * this.radius * 0.004, -this.radius, this.radius);
  }

  resetView(): void {
    this.zoom = 1;
    this.followZoom = 1;
    this.pan.set(0, 0);
  }

  update(dt: number, focus?: CarVisual): void {
    if (!this.track) return;

    if (this.mode === 'driver' && focus) {
      // The eye is bolted inside the driver's helmet: same position, same
      // yaw / gradient pitch / weight-transfer roll as the car body that
      // CarRenderer draws (identical inputs, identical YZX order), and no
      // smoothing of any kind. The car's nose therefore never moves in the
      // picture — only the world does — however fast the car is going.
      const sample = focus.deslotted ? null : this.track.sampleAt(focus.s);
      const pos = focus.deslotted ? focus.world : this.track.pointAt(focus.s, focus.lateral);
      const slip = !focus.deslotted && sample
        ? driftAngle(sample.curvature, focus.slide, focus.gripLoad, focus.speed, PHYSICS.maxSpeed)
        : 0;
      const heading = focus.deslotted
        ? focus.worldAngle
        : this.track.headingAt(focus.s) + (focus.yawOffset ?? 0);
      const ground = focus.deslotted ? (focus.worldY ?? 0) : this.track.surfaceY(focus.s, focus.lateral);
      const carQuaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(
        focus.deslotted ? 0 : slip * 0.22 - this.track.bankAt(focus.s),
        -heading - slip,
        focus.deslotted ? 0 : this.track.slopeAt(focus.s),
        'YZX',
      ));
      const helmet = cockpitEye(styleOf(focus));
      const eye = new THREE.Vector3(helmet.x, helmet.y, 0).applyQuaternion(carQuaternion);
      const desired = new THREE.Vector3(pos.x + eye.x, ground + eye.y, pos.z + eye.z);
      // The car nose points along local +X while the camera looks down local
      // -Z: turn the camera basis a quarter turn, then reuse the car's pose.
      const cameraQuaternion = carQuaternion.multiply(
        new THREE.Quaternion().setFromAxisAngle(UP, -Math.PI / 2),
      );
      this.camera.position.copy(desired);
      this.camera.quaternion.copy(cameraQuaternion);
      // Keep the smoothed look point near the car for the next mode switch.
      this.look.copy(desired);
    } else {
      let desired: THREE.Vector3;
      let lookAt: THREE.Vector3;

      if (this.mode === 'follow' && focus) {
        const sample = focus.deslotted ? null : this.track.sampleAt(focus.s);
        const pos = focus.deslotted
          ? focus.world
          : this.track.pointAt(focus.s, focus.lateral);
        const angle = focus.deslotted ? focus.worldAngle : this.track.headingAt(focus.s);
        const fx = Math.cos(angle);
        const fz = Math.sin(angle);
        const ground = focus.deslotted ? (focus.worldY ?? 0) : this.track.surfaceY(focus.s, focus.lateral);
        void sample;
        const behind = 9.5 * this.followZoom;
        const height = 4.8 * this.followZoom;
        desired = new THREE.Vector3(pos.x - fx * behind, ground + height, pos.z - fz * behind);
        // Scale the look-ahead too, so the car keeps the same place on screen
        // while zooming instead of sliding off the bottom when close in.
        const lead = 7 * this.followZoom;
        lookAt = new THREE.Vector3(pos.x + fx * lead, ground + 1.1, pos.z + fz * lead);
      } else {
        const dist = this.radius * 2.05 * this.zoom;
        desired = new THREE.Vector3(
          this.center.x + this.pan.x,
          dist * 0.96,
          this.center.z + this.pan.y + dist * 0.62,
        );
        lookAt = new THREE.Vector3(this.center.x + this.pan.x, 0, this.center.z + this.pan.y);
      }

      // Follow and overview ease in gently.
      const t = 1 - Math.exp(-7 * dt);
      this.camera.position.lerp(desired, t);
      this.look.x = lerp(this.look.x, lookAt.x, t);
      this.look.y = lerp(this.look.y, lookAt.y, t);
      this.look.z = lerp(this.look.z, lookAt.z, t);
      this.camera.up.copy(UP);
      this.camera.lookAt(this.look);
    }

    // A narrower field of view in follow mode makes the car and the road ahead
    // much easier to read, especially on a phone in landscape. The cockpit
    // needs the wide, immersive end instead.
    const following = this.mode !== 'overview' && !!focus;
    const targetFov = this.mode === 'driver' ? 62 : following ? 44 : 48;
    if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = lerp(this.camera.fov, targetFov, 1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
    }
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
