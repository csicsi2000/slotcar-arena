import * as THREE from 'three';
import type { CameraMode, CarVisual } from '../core/types';
import { clamp, driftAngle, lerp } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import { PHYSICS } from '../physics/CarPhysics';
import { paceOf } from '../core/Feel';
import { cockpitEye, styleOf } from './CarRenderer';
import type { BroadcastShot } from '../game/Broadcast';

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
  /** Party-mode broadcast shot; null for a player's own camera. */
  shot: BroadcastShot | null = null;
  /** The next update jumps straight to its framing (a TV cut, not a pan). */
  private snap = false;
  /** Trackside camera: where it stands, the arc length it covers, whose car it waits for. */
  private tv: { pos: THREE.Vector3; s: number; carId: number } | null = null;
  private heliAngle = 0;
  /** Dynamic camera (speed lens, corner swing, shake). Off = reduced motion. */
  motion = true;
  /** Phone layout: the lap panel sits bottom centre, so frame the car higher. */
  raised = false;
  /** Eased 0..1 pace that opens the lens and drops the camera back. */
  private pace = 0;
  /** 0..1 shake energy; the picture moves with its square and it dies out fast. */
  private trauma = 0;
  private shakeTime = 0;
  private shakeOffset = new THREE.Vector3();
  /** Direction the followed car was heading when it left the slot. */
  private crash: { id: number; angle: number; side: number } | null = null;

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

  /** Knock the camera (0..1). Ignored with reduced motion. */
  shake(amount: number): void {
    if (this.motion) this.trauma = Math.min(1, this.trauma + amount);
  }

  private applyShake(dt: number): void {
    if (this.trauma <= 0) return;
    this.trauma = this.motion ? Math.max(0, this.trauma - dt * 1.9) : 0;
    this.shakeTime += dt;
    const t = this.shakeTime;
    const power = this.trauma * this.trauma * (this.mode === 'driver' ? 0.09 : 0.5);
    // Two incommensurate sines per axis: jittery, but smooth at any frame rate.
    this.shakeOffset.set(
      (Math.sin(t * 61) + Math.sin(t * 97 + 1)) * 0.5 * power,
      (Math.sin(t * 71 + 2) + Math.sin(t * 113 + 4)) * 0.5 * power,
      (Math.sin(t * 67 + 3) + Math.sin(t * 103 + 5)) * 0.5 * power,
    );
    this.camera.position.add(this.shakeOffset);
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

  /** Party mode: set the director's shot; `cut` makes the camera jump to it. */
  setShot(shot: BroadcastShot | null, cut = false): void {
    if (cut) {
      this.snap = true;
      this.tv = null;
      this.heliAngle = (Math.random() - 0.5) * 1.6;
    }
    this.shot = shot;
  }

  /** Where a car is drawn, on or off the slot. */
  private carPos(car: CarVisual): THREE.Vector3 {
    const track = this.track!;
    if (car.deslotted) return new THREE.Vector3(car.world.x, (car.worldY ?? 0) + 0.6, car.world.z);
    const p = track.pointAt(car.s, car.lateral);
    return new THREE.Vector3(p.x, track.surfaceY(car.s, car.lateral) + 0.6, p.z);
  }

  /**
   * Broadcast angles. `tv` is a trackside camera on a tripod: it stands
   * ahead of the car beside the road, pans and zooms as the car approaches
   * and passes, then the next camera down the road takes over — the classic
   * TV look. `heli` circles slowly high above the car.
   */
  private updateBroadcast(dt: number, focus: CarVisual, other?: CarVisual): void {
    const track = this.track!;
    const target = this.carPos(focus);
    let spread = 0;
    if (other) {
      const o = this.carPos(other);
      const d = o.distanceTo(target);
      // Frame both cars of a battle while they are close together.
      if (d < 28) {
        spread = d;
        target.lerp(o, 0.5);
      }
    }
    const snap = this.snap;
    this.snap = false;
    let desired: THREE.Vector3;
    let fov: number;
    if (this.shot === 'tv') {
      const passed = this.tv
        ? track.forwardDistance(this.tv.s, focus.s) < track.length / 2 && track.forwardDistance(this.tv.s, focus.s) > 24
        : true;
      if (!this.tv || this.tv.carId !== focus.id || passed || this.tv.pos.distanceTo(target) > 140) {
        const s = track.wrapS(focus.s + 42 + focus.speed * 0.7);
        const k = track.curvatureAt(s);
        // Outside of the coming bend (the road turns toward +normal when k > 0).
        const side = Math.abs(k) > 0.004 ? (k > 0 ? -1 : 1) : (Math.random() < 0.5 ? -1 : 1);
        const lateral = side * (track.map.width / 2 + 2.4 + 8 + Math.random() * 6);
        const p = track.pointAt(s, lateral);
        this.tv = {
          pos: new THREE.Vector3(p.x, track.surfaceY(s, 0) + 5 + Math.random() * 4, p.z),
          s, carId: focus.id,
        };
        this.camera.position.copy(this.tv.pos);
        this.look.copy(target);
      }
      desired = this.tv.pos;
      const dist = Math.max(4, desired.distanceTo(target));
      // Long lens when the car is far, wide when it rushes past.
      fov = clamp(2 * Math.atan((4.5 + spread * 0.6) / dist) * (180 / Math.PI), 9, 58);
      this.camera.position.copy(desired);
    } else {
      this.heliAngle += dt * 0.14;
      const heading = focus.deslotted ? focus.worldAngle : track.headingAt(focus.s);
      const a = heading + Math.PI + this.heliAngle;
      const r = 30 + spread * 0.5;
      desired = new THREE.Vector3(target.x + Math.cos(a) * r, target.y + 24 + spread * 0.3, target.z + Math.sin(a) * r);
      fov = 40;
      this.camera.position.lerp(desired, snap ? 1 : 1 - Math.exp(-4 * dt));
    }
    const t = snap ? 1 : 1 - Math.exp(-10 * dt);
    this.look.lerp(target, t);
    this.camera.up.copy(UP);
    this.camera.lookAt(this.look);
    if (snap) this.camera.fov = fov;
    else this.camera.fov = lerp(this.camera.fov, fov, 1 - Math.exp(-6 * dt));
    this.fitClipPlanes(false);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Scale the near and far planes with how far the camera stands from what it
   * looks at. Depth precision is set mostly by the near plane: at a fixed
   * 0.1 m the overview, hundreds of metres up, could not separate the road's
   * millimetre-thin layers or even the asphalt from the grass. The cockpit
   * keeps the short near plane, since the car's own nose is right there.
   */
  private fitClipPlanes(cockpit: boolean): boolean {
    const d = cockpit ? 0 : this.camera.position.distanceTo(this.look);
    const near = clamp(d * 0.02, 0.1, 25);
    const far = Math.max(1200, d + this.radius * 3);
    if (Math.abs(near - this.camera.near) < this.camera.near * 0.01 && far === this.camera.far) return false;
    this.camera.near = near;
    this.camera.far = far;
    return true;
  }

  update(dt: number, focus?: CarVisual, other?: CarVisual): void {
    if (!this.track) return;
    // The shake is laid over the camera's own path, so take last frame's off
    // before easing from it.
    this.camera.position.sub(this.shakeOffset);
    this.shakeOffset.set(0, 0, 0);
    this.frameShot(dt, focus, other);
    this.applyShake(dt);
  }

  private frameShot(dt: number, focus?: CarVisual, other?: CarVisual): void {
    if (!this.track) return;
    const pace = this.motion && focus && !focus.deslotted ? paceOf(focus.speed, PHYSICS.maxSpeed) : 0;
    // Opens gently on the way up, tightens quickly on lift-off.
    this.pace += (pace - this.pace) * (1 - Math.exp(-(pace > this.pace ? 2.2 : 4.5) * dt));
    if (!focus?.deslotted || this.crash?.id !== focus.id) this.crash = null;
    if ((this.shot === 'tv' || this.shot === 'heli') && focus) {
      this.updateBroadcast(dt, focus, other);
      return;
    }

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
        focus.deslotted ? 0 : this.track.slopeAt(focus.s, focus.lateral),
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
        const pos = focus.deslotted
          ? focus.world
          : this.track.pointAt(focus.s, focus.lateral);
        if (focus.deslotted && !this.crash) {
          // Watch the tumble from behind and a little to the outside. The
          // direction is held: the car itself is spinning.
          const k = this.track.sampleAt(focus.s).curvature;
          this.crash = { id: focus.id, angle: this.track.headingAt(focus.s), side: k >= 0 ? -1 : 1 };
        }
        const angle = this.crash ? this.crash.angle : this.track.headingAt(focus.s);
        const fx = Math.cos(angle);
        const fz = Math.sin(angle);
        const ground = focus.deslotted ? (focus.worldY ?? 0) : this.track.surfaceY(focus.s, focus.lateral);
        const behind = 9.5 * this.followZoom * (1 + 0.16 * this.pace);
        const height = 4.8 * this.followZoom * (1 + 0.05 * this.pace);
        desired = new THREE.Vector3(pos.x - fx * behind, ground + height, pos.z - fz * behind);
        // Scale the look-ahead too, so the car keeps the same place on screen
        // while zooming instead of sliding off the bottom when close in.
        const lead = 7 * this.followZoom;
        lookAt = new THREE.Vector3(pos.x + fx * lead, ground + 1.1 - (this.raised ? 1.9 * this.followZoom : 0), pos.z + fz * lead);
        if (this.crash) {
          const out = this.crash.side * 3.2 * this.followZoom;
          desired.x += -fz * out;
          desired.z += fx * out;
          desired.y += 0.9 * this.followZoom;
          lookAt.set(pos.x + fx * 1.2, ground + 0.7, pos.z + fz * 1.2);
        } else if (this.motion) {
          // Glance into the bend: aim part of the way toward where the road
          // will be, more the faster the car is going.
          const ahead = this.track.pointAt(this.track.wrapS(focus.s + lead + 6 + 10 * this.pace), focus.lateral);
          const swing = 0.32 + 0.18 * this.pace;
          const reach = lead / (lead + 6 + 10 * this.pace);
          lookAt.x += (pos.x + (ahead.x - pos.x) * reach - lookAt.x) * swing;
          lookAt.z += (pos.z + (ahead.z - pos.z) * reach - lookAt.z) * swing;
        }
      } else {
        const dist = this.radius * 2.05 * this.zoom;
        desired = new THREE.Vector3(
          this.center.x + this.pan.x,
          dist * 0.96,
          this.center.z + this.pan.y + dist * 0.62,
        );
        lookAt = new THREE.Vector3(this.center.x + this.pan.x, 0, this.center.z + this.pan.y);
      }

      // Follow and overview ease in gently — unless the director just cut.
      const t = this.snap ? 1 : 1 - Math.exp(-7 * dt);
      this.snap = false;
      this.camera.position.lerp(desired, t);
      // Eyes on the car at once when it goes flying; the camera body follows.
      this.look.lerp(lookAt, this.crash && this.mode === 'follow' ? 1 - Math.exp(-14 * dt) : t);
      this.camera.up.copy(UP);
      this.camera.lookAt(this.look);
    }

    // A narrower field of view in follow mode makes the car and the road ahead
    // much easier to read, especially on a phone in landscape. The cockpit
    // needs the wide, immersive end instead.
    const following = this.mode !== 'overview' && !!focus;
    const pushing = this.motion && focus?.push ? 3 : 0;
    const targetFov = this.mode === 'driver' ? 62 + 10 * this.pace + pushing
      : following ? 44 + 12 * this.pace + pushing : 48;
    if (this.mode === 'driver') this.snap = false;
    if (Math.abs(this.camera.fov - targetFov) > 0.02 && this.shot) {
      // Broadcast cuts change lens at once.
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    } else if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = lerp(this.camera.fov, targetFov, 1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
    }
    if (this.fitClipPlanes(this.mode === 'driver' && !!focus)) this.camera.updateProjectionMatrix();
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
