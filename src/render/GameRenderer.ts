import * as THREE from 'three';
import type { CameraMode, CarVisual, SafetyCarState, Vec2 } from '../core/types';
import { skidIntensity, wrapAngle } from '../core/types';
import { TrackModel } from '../track/TrackModel';
import { CameraController } from './CameraController';
import { CarRenderer } from './CarRenderer';
import { Environment } from './Environment';
import { SmokeSystem } from './SmokeSystem';
import { TrackRenderer } from './TrackRenderer';

/** Owns the WebGL scene and produces smooth visuals from authoritative state. */
export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: CameraController;

  private canvas: HTMLCanvasElement;
  private track: TrackModel | null = null;
  private trackRenderer: TrackRenderer | null = null;
  private environment: Environment;
  private carRenderer = new CarRenderer();
  private smoke = new SmokeSystem();
  /** Per-car emission budget so smoke rate is frame-rate independent. */
  private smokeCarry = new Map<number, number>();
  private safetyCar = CarRenderer.createSafetyCar();
  private smooth = new Map<number, CarVisual>();
  private time = 0;
  private scPrev = { s: 0, lat: 0 };
  private scYaw = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.camera = new CameraController(window.innerWidth / Math.max(1, window.innerHeight));
    this.environment = new Environment(this.scene, this.placeholderTrack(), 'day');
    this.scene.add(this.environment.group);
    this.scene.add(this.carRenderer.group);
    this.scene.add(this.smoke.group);
    this.scene.add(this.safetyCar.group);
    this.resize();
  }

  /** Temporary track used before a map is loaded, so the scene is never empty. */
  private placeholderTrack(): TrackModel {
    // Lazy import avoided: construct a minimal valid map inline.
    return new TrackModel({
      format: 'slotcar-map', version: 1, id: 'placeholder', name: '', author: '', theme: 'day',
      width: 8, laneCount: 2, pit: { start: 0.01, end: 0.15 },
      points: [
        { x: -60, z: 0 }, { x: 0, z: 0 }, { x: 60, z: 0 }, { x: 60, z: -60 },
        { x: 0, z: -60 }, { x: -60, z: -60 },
      ],
    });
  }

  loadTrack(track: TrackModel): void {
    this.track = track;
    if (this.trackRenderer) {
      this.trackRenderer.group.removeFromParent();
      this.trackRenderer.dispose();
    }
    this.trackRenderer = new TrackRenderer(track, track.map.theme);
    this.scene.add(this.trackRenderer.group);
    this.environment.rebuild(track, track.map.theme, this.trackRenderer.props);
    this.camera.setTrack(track);
    this.smooth.clear();
    this.smokeCarry.clear();
  }

  update(dt: number, visuals: CarVisual[], localId: number, mode: CameraMode, safety?: SafetyCarState): void {
    this.time += dt;
    this.camera.setMode(mode);
    const smoothed = this.smoothVisuals(visuals, dt);
    this.carRenderer.sync(smoothed, localId, this.track!, this.time);
    this.emitTyreSmoke(smoothed, dt);
    this.smoke.update(dt);
    if (safety) this.updateSafetyCar(safety);
    const focus = smoothed.find((v) => v.id === localId) ?? smoothed[0];
    this.camera.update(dt, focus);
    if (focus) {
      const pos = focus.deslotted ? focus.world : this.track!.pointAt(focus.s, focus.lateral);
      this.environment.update(pos);
    }
  }

  /**
   * Tyre smoke from the rear wheels, driven by the same strain curve as the
   * squeal: a haze as the car approaches its grip limit, a proper plume as it
   * slides. Puffs spawn in world space at the wheel, so they linger behind
   * the car exactly like real tyre smoke.
   */
  private emitTyreSmoke(visuals: CarVisual[], dt: number): void {
    const track = this.track;
    if (!track) return;
    for (const v of visuals) {
      if (v.deslotted || v.speed < 5) continue;
      const intensity = skidIntensity(v.slide, v.gripLoad, v.speed);
      if (intensity <= 0.04) continue;
      // Budget accumulates per car: at 60 fps a full-intensity car sheds a
      // puff every ~3 frames, regardless of frame rate.
      const carry = (this.smokeCarry.get(v.id) ?? 0) + dt * (2 + intensity * 16);
      if (carry < 1) {
        this.smokeCarry.set(v.id, carry);
        continue;
      }
      this.smokeCarry.set(v.id, carry % 1);
      const angle = track.headingAt(v.s) + (v.yawOffset ?? 0);
      const fx = Math.cos(angle);
      const fz = Math.sin(angle);
      const base = track.pointAt(v.s, v.lateral);
      const y = track.sampleAt(v.s).y + 0.5;
      const side = Math.random() < 0.5 ? -1 : 1;
      const sideThrow = 0.4 + Math.random() * 0.8;
      this.smoke.spawn(
        base.x - fx * 1.35 - fz * side * 1.0,
        y,
        base.z - fz * 1.35 + fx * side * 1.0,
        -fx * (1.5 + v.speed * 0.06) - fz * side * sideThrow,
        -fz * (1.5 + v.speed * 0.06) + fx * side * sideThrow,
        intensity,
      );
    }
  }

  private smoothVisuals(visuals: CarVisual[], dt: number): CarVisual[] {
    const alpha = 1 - Math.exp(-13 * dt);
    const track = this.track;
    return visuals.map((v) => {
      const prev = this.smooth.get(v.id);
      if (!prev || !track) {
        const copy = { ...v, world: { ...v.world } };
        this.smooth.set(v.id, copy);
        return copy;
      }
      // Extrapolate along the track between network snapshots, then gently correct.
      const predicted = prev.deslotted || v.deslotted
        ? prev.s
        : track.wrapS(prev.s + prev.speed * dt);
      const next: CarVisual = {
        ...v,
        s: predicted + track.signedDistance(predicted, v.s) * alpha,
        lateral: prev.lateral + (v.lateral - prev.lateral) * alpha,
        yawOffset: prev.yawOffset + wrapAngle(v.yawOffset - prev.yawOffset) * alpha,
        speed: prev.speed + (v.speed - prev.speed) * alpha,
        worldAngle: prev.worldAngle + wrapAngle(v.worldAngle - prev.worldAngle) * alpha,
        world: {
          x: prev.world.x + (v.world.x - prev.world.x) * alpha,
          z: prev.world.z + (v.world.z - prev.world.z) * alpha,
        },
      };
      next.s = track.wrapS(next.s);
      this.smooth.set(v.id, next);
      return next;
    });
  }

  private updateSafetyCar(safety: SafetyCarState): void {
    const group = this.safetyCar.group;
    // The safety car is always visible: parked in its own lane, or out on track.
    group.visible = !!this.track && (safety.enabled ?? true);
    if (!this.track || !group.visible) return;
    const sample = this.track.sampleAt(safety.s);
    const lateral = Number.isFinite(safety.lateral) ? safety.lateral : this.track.laneOffset(0);
    const p = this.track.pointAt(safety.s, lateral);
    // Yaw follows the branch slope while it merges out of / into its lane.
    const ds = this.track.signedDistance(this.scPrev.s, safety.s);
    if (ds > 0.02) {
      const target = -Math.atan((lateral - this.scPrev.lat) / ds);
      this.scYaw += (target - this.scYaw) * 0.35;
    } else if (safety.phase === 'parked') {
      this.scYaw = 0;
    }
    this.scPrev = { s: safety.s, lat: lateral };
    group.position.set(p.x, sample.y + 0.08, p.z);
    group.rotation.y = -(this.track.headingAt(safety.s) + this.scYaw);
    this.safetyCar.beacon.visible = safety.phase !== 'parked' && Math.sin(this.time * 12) > 0;
  }

  render(): void {
    this.renderer.render(this.scene, this.camera.camera);
  }

  resize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.camera.resize(w / h);
  }

  screenToWorld(clientX: number, clientY: number): Vec2 | null {
    return this.camera.screenToWorld(clientX, clientY, this.canvas.getBoundingClientRect());
  }

  /** Find the car whose screen-space position is closest to the pointer. */
  pickCar(clientX: number, clientY: number, visuals: CarVisual[]): number | null {
    if (!this.track) return null;
    const rect = this.canvas.getBoundingClientRect();
    let best: number | null = null;
    let bestDist = 56;
    const p = new THREE.Vector3();
    for (const raw of visuals) {
      // Pick the car the player actually sees: the smoothed, extrapolated
      // position, not the lagging network snapshot.
      const v = this.smooth.get(raw.id) ?? raw;
      const world = v.deslotted ? v.world : this.track.pointAt(v.s, v.lateral);
      // Include elevation so cars on bridges can be picked in the close view.
      const y = v.deslotted ? 0.1 : this.track.sampleAt(v.s).y + 0.6;
      p.set(world.x, y, world.z).project(this.camera.camera);
      if (p.z > 1) continue;
      const sx = rect.left + (p.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-p.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < bestDist) {
        bestDist = d;
        best = v.id;
      }
    }
    return best;
  }

  dispose(): void {
    this.carRenderer.dispose();
    this.smoke.dispose();
    this.safetyCar.dispose();
    this.trackRenderer?.dispose();
    this.environment.dispose();
    this.renderer.dispose();
  }
}
