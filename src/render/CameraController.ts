import * as THREE from 'three';
import type { CameraMode, CarVisual } from '../core/types';
import { clamp, driftAngle, lerp } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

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
    let desired: THREE.Vector3;
    let lookAt: THREE.Vector3;

    if (this.mode === 'driver' && focus) {
      // Cockpit view: the camera sits just in front of the driver's helmet,
      // looks down the road and swings with the drift exactly like the car
      // body does, so a slide reads as the world rotating around you.
      const sample = focus.deslotted ? null : this.track.sampleAt(focus.s);
      const pos = focus.deslotted ? focus.world : this.track.pointAt(focus.s, focus.lateral);
      const slip = !focus.deslotted && sample
        ? driftAngle(sample.curvature, focus.slide, focus.gripLoad, focus.speed)
        : 0;
      const angle = (focus.deslotted ? focus.worldAngle : this.track.headingAt(focus.s))
        + (focus.yawOffset ?? 0) + slip;
      const fx = Math.cos(angle);
      const fz = Math.sin(angle);
      const ground = focus.deslotted ? (focus.worldY ?? 0) : (sample?.y ?? 0);
      // Helmet top of the chunky visual car, a touch forward so the helmet
      // itself never blocks the view — the nose and front wing stay visible.
      const eye = 1.38;
      const ahead = 0.55;
      desired = new THREE.Vector3(pos.x + fx * ahead, ground + eye, pos.z + fz * ahead);
      // Look straight down the road, pitching with the gradient like the
      // car's body does on climbs and descents.
      const slope = focus.deslotted ? 0 : this.track.slopeAt(focus.s);
      const lead = 16;
      lookAt = new THREE.Vector3(
        pos.x + fx * (ahead + lead),
        ground + eye + Math.tan(slope) * lead,
        pos.z + fz * (ahead + lead),
      );
    } else if (this.mode === 'follow' && focus) {
      const sample = focus.deslotted ? null : this.track.sampleAt(focus.s);
      const pos = focus.deslotted
        ? focus.world
        : this.track.pointAt(focus.s, focus.lateral);
      const angle = focus.deslotted ? focus.worldAngle : this.track.headingAt(focus.s);
      const fx = Math.cos(angle);
      const fz = Math.sin(angle);
      const ground = focus.deslotted ? (focus.worldY ?? 0) : (sample?.y ?? 0);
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

    // The cockpit is welded to the car; everything else eases in.
    const t = 1 - Math.exp(-(this.mode === 'driver' ? 30 : 7) * dt);
    this.camera.position.lerp(desired, t);
    this.look.x = lerp(this.look.x, lookAt.x, t);
    this.look.y = lerp(this.look.y, lookAt.y, t);
    this.look.z = lerp(this.look.z, lookAt.z, t);
    this.camera.lookAt(this.look);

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
