import * as THREE from 'three';
import type { CameraMode, CarVisual, SafetyCarState } from '../core/types';
import { CAR_COLORS, driftAngle, skidIntensity } from '../core/types';
import { TrackModel } from '../track/TrackModel';
import { CameraController } from './CameraController';
import { CarRenderer } from './CarRenderer';
import { Environment } from './Environment';
import { SmokeSystem } from './SmokeSystem';
import { AdaptiveQuality } from './AdaptiveQuality';
import { TrackRenderer } from './TrackRenderer';
import { SkidMarks } from './SkidMarks';
import { Debris } from './Debris';
import { PostFx } from './PostFx';
import type { Setting } from './Environment';
import { PHYSICS } from '../physics/CarPhysics';
import type { DirectorCall } from '../game/Broadcast';

/** Owns the WebGL scene and produces smooth visuals from authoritative state. */
export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  /** One camera per local player: [0] is player 1 (and the only one alone). */
  readonly cameras: CameraController[];
  /** Two local players: the screen splits top / bottom. */
  private split = false;
  /** Per view: the car whose cockpit the camera sits in, if any. */
  private cockpitIds: (number | null)[] = [null, null];
  /** Tyre smoke emission scale (graphics quality). */
  private smokeDensity = 1;
  /** The chosen preset; `adaptive` trims it further on a struggling device. */
  private quality: 'low' | 'medium' | 'high' = 'high';
  readonly adaptive = new AdaptiveQuality();
  /** Whether the WebGL context was made with antialiasing (fixed for its life). */
  readonly antialias: boolean;

  private track: TrackModel | null = null;
  private trackRenderer: TrackRenderer | null = null;
  /** DRS race: the zone paint is shown. */
  private drsMarkers = false;
  private environment: Environment;
  private carRenderer = new CarRenderer();
  private smoke = new SmokeSystem();
  private skids = new SkidMarks();
  private debris = new Debris();
  /** Bloom, made the first time a dusk or night circuit needs it. */
  private post: PostFx | null = null;
  /** The sky (or room) baked into a reflection map for paint and chrome. */
  private skyLight: THREE.WebGLRenderTarget | null = null;
  /** Per car, last frame's state: what just happened to it? */
  private moments = new Map<number, { off: boolean; falling: boolean; x: number; z: number }>();
  /** Per view: what the sun's shadow map is centred on. */
  private shadowAim: ({ x: number; z: number; heading: number } | null)[] = [null, null];
  /** Per-car emission budget so smoke rate is frame-rate independent. */
  private smokeCarry = new Map<number, number>();
  private safetyCar = CarRenderer.createSafetyCar();
  private time = 0;
  private scPrev = { s: 0, lat: 0 };
  private scYaw = 0;
  /** Party mode: the second car of a battle, framed with the focus car. */
  private broadcastOther: number | null = null;
  private lastCut = -1;

  constructor(canvas: HTMLCanvasElement, quality: 'low' | 'medium' | 'high' = 'high') {
    // No logarithmic depth buffer: it writes depth from the fragment shader,
    // which turns off early depth testing and costs phones dearly. Distant
    // z-fighting is handled by the camera's distance-scaled near plane and by
    // polygon offsets on the stacked road layers instead.
    // Antialiasing is fixed when the context is made: low quality goes
    // without (a changed preset takes effect on the next launch).
    this.antialias = quality !== 'low';
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: this.antialias, powerPreference: 'high-performance' });
    this.quality = quality;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.cameras = [new CameraController(aspect), new CameraController(aspect)];
    this.environment = new Environment(this.scene, this.placeholderTrack(), 'day');
    this.scene.add(this.environment.group);
    this.scene.add(this.carRenderer.group);
    this.scene.add(this.smoke.group);
    this.scene.add(this.skids.mesh);
    this.scene.add(this.debris.mesh);
    this.renderer.info.autoReset = false;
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
    this.trackRenderer = new TrackRenderer(track, track.map.theme, this.environment.setting === 'room');
    this.trackRenderer.setDrsVisible(this.drsMarkers);
    this.scene.add(this.trackRenderer.group);
    this.carRenderer.setNight(track.map.theme === 'night');
    this.environment.rebuild(track, track.map.theme, this.trackRenderer.props);
    // The props are placed now: hand their solid cores to the physics so
    // deslotted cars hit trees and stands instead of passing through.
    track.obstacles = [...this.trackRenderer.props.solids];
    for (const camera of this.cameras) camera.setTrack(track);
    this.smokeCarry.clear();
    this.clearMarks();
    this.bakeSkyLight();
  }

  /** Wipe skid marks, debris and half-finished marshals (a new session). */
  clearMarks(): void {
    this.skids.clear();
    this.debris.clear();
    this.moments.clear();
    this.carRenderer.resetHands();
  }

  /** Lay the set out in the countryside or on a living-room floor. */
  setSetting(setting: Setting): void {
    if (this.environment.setting === setting) return;
    this.environment.setting = setting;
    if (this.track) this.loadTrack(this.track);
  }

  /** Speed lens, corner swing and shake; off for reduced motion. */
  setMotion(on: boolean): void {
    for (const camera of this.cameras) camera.motion = on;
  }

  /**
   * Render the surroundings once into a blurred cube map that lights every
   * material. Without it metallic paint has nothing to reflect and goes
   * nearly black away from the sun.
   */
  private bakeSkyLight(): void {
    const shown = this.scene.children.filter((o) => o.visible && o !== this.environment.group);
    for (const o of shown) o.visible = false;
    this.scene.environment = null;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const baked = pmrem.fromScene(this.scene, 0.02, 0.1, 3000);
    pmrem.dispose();
    for (const o of shown) o.visible = true;
    this.skyLight?.dispose();
    this.skyLight = baked;
    this.scene.environment = baked.texture;
    const theme = this.track?.map.theme ?? 'day';
    this.scene.environmentIntensity = theme === 'night' ? 1.15 : theme === 'dusk' ? 1.15 : 0.6;
  }

  /** Player 1's camera (the only one outside split screen). */
  get camera(): CameraController {
    return this.cameras[0];
  }

  /** Party mode: put player 1's camera under the race director (null = a driver's own camera). */
  setBroadcast(call: Pick<DirectorCall, 'shot' | 'otherId' | 'cut'> | null): void {
    const camera = this.cameras[0];
    if (!call) {
      if (camera.shot) camera.setShot(null);
      this.broadcastOther = null;
      return;
    }
    const cut = call.cut !== this.lastCut;
    this.lastCut = call.cut;
    camera.setShot(call.shot, cut);
    this.broadcastOther = call.otherId;
  }

  /** Switch between one full-screen view and a top/bottom split. */
  setSplit(split: boolean): void {
    if (split === this.split) return;
    this.split = split;
    this.resize();
  }

  get isSplit(): boolean {
    return this.split;
  }

  /**
   * Graphics quality: pixel density, real-time shadows and their resolution,
   * the night lamps' point-light budget and tyre-smoke density. Low is for
   * phones that struggle to hold 60 fps.
   */
  setQuality(quality: 'low' | 'medium' | 'high'): void {
    this.quality = quality;
    this.adaptive.reset();
    this.applyQuality();
  }

  /**
   * Feed one drawn frame's duration (ms) to the frame-time watchdog; it
   * trims the preset on a device that cannot hold its frame rate.
   */
  sampleFrame(frameMs: number): void {
    if (this.adaptive.sample(frameMs)) this.applyQuality();
  }

  /** The preset, trimmed by the adaptive level (0 = untouched). */
  private applyQuality(): void {
    const quality = this.quality;
    const level = this.adaptive.level;
    const dpr = window.devicePixelRatio || 1;
    const base = quality === 'low' ? 1 : quality === 'medium' ? Math.min(dpr, 1.5) : Math.min(dpr, 2);
    // Pixel density is the cheapest big win, so it goes first.
    const trim = [1, 0.85, 0.72, 0.6][level] ?? 0.6;
    this.renderer.setPixelRatio(Math.max(0.5, base * trim));
    const shadows = quality !== 'low';
    if (this.renderer.shadowMap.enabled !== shadows) {
      this.renderer.shadowMap.enabled = shadows;
      // Materials compile shadow support in; make them rebuild.
      this.scene.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (!mesh.material) return;
        for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) mat.needsUpdate = true;
      });
    }
    const shadowSize = (quality === 'high' ? 2048 : 1024) >> (level >= 2 ? 1 : 0);
    const lights = quality === 'low' ? 2 : quality === 'medium' ? 4 : 8;
    this.environment.setQuality(shadowSize, level >= 3 ? Math.min(lights, 2) : lights);
    this.smokeDensity = (quality === 'low' ? 0.3 : quality === 'medium' ? 0.65 : 1) * (level >= 2 ? 0.5 : 1);
    this.resize();
  }

  /** Accessibility: bold, position-numbered car name tags. */
  /** Show the painted DRS detection lines and zone markers (DRS races). */
  setDrsMarkers(on: boolean): void {
    this.drsMarkers = on;
    this.trackRenderer?.setDrsVisible(on);
  }

  setContrastMarkers(on: boolean): void {
    this.carRenderer.setContrastMarkers(on);
  }

  /** What the performance overlay shows. */
  get qualityInfo(): { preset: string; level: number; pixelRatio: number; frameMs: number; antialias: boolean; smoke: number } {
    return {
      preset: this.quality,
      level: this.adaptive.level,
      pixelRatio: this.renderer.getPixelRatio(),
      frameMs: this.adaptive.frameMs,
      antialias: this.antialias,
      smoke: this.smoke.liveCount,
    };
  }

  /**
   * `focusIds[i]` is the car player i's camera follows, `modes[i]` its view.
   * Visuals arrive either fresh from the local simulation (host/solo) or
   * already interpolated between network snapshots (guest), so they are
   * used exactly as given.
   */
  update(
    dt: number, visuals: CarVisual[], focusIds: number | number[], modes: CameraMode | CameraMode[],
    safety?: SafetyCarState, startLights = 0,
  ): void {
    this.time += dt;
    const ids = Array.isArray(focusIds) ? focusIds : [focusIds];
    const camModes = Array.isArray(modes) ? modes : [modes];
    this.carRenderer.sync(visuals, ids, this.track!, this.time);
    this.emitTyreSmoke(visuals, dt);
    this.smoke.update(dt);
    this.trackMoments(visuals, ids, dt);
    this.debris.update(dt);
    if (safety) this.updateSafetyCar(safety);
    // The 3D gantry mirrors the F1 start procedure light for light.
    this.trackRenderer?.setStartLights(startLights);
    const views = this.split ? 2 : 1;
    const phone = document.documentElement.classList.contains('mobile-ui');
    for (let i = 0; i < views; i++) {
      const camera = this.cameras[i];
      camera.raised = phone;
      camera.setMode(camModes[i] ?? camModes[0]);
      // Once our own car has finished and been lifted off, the camera follows
      // the best-placed car still racing instead.
      const racing = visuals.filter((v) => !v.ghost && !v.parked).sort((a, b) => a.position - b.position);
      const focus = visuals.find((v) => v.id === ids[i] && !v.ghost && !v.parked) ?? racing[0]
        ?? visuals.find((v) => !v.ghost);
      const other = i === 0 && this.broadcastOther !== null
        ? visuals.find((v) => v.id === this.broadcastOther && !v.parked)
        : undefined;
      camera.update(dt, focus, other);
      this.cockpitIds[i] = camera.mode === 'driver' && focus ? focus.id : null;
      if (focus && camera.mode !== 'overview') {
        const at = focus.deslotted ? focus.world : this.track!.pointAt(focus.s, focus.lateral);
        this.shadowAim[i] = { x: at.x, z: at.z, heading: this.track!.headingAt(focus.s) };
      } else this.shadowAim[i] = null;
      if (i === 0 && focus) {
        const pos = focus.deslotted ? focus.world : this.track!.pointAt(focus.s, focus.lateral);
        this.environment.update(pos);
      }
    }
  }

  /** Spot the frame a car leaves its slot or lands, and make it felt. */
  private trackMoments(visuals: CarVisual[], ids: number[], dt: number): void {
    const track = this.track;
    if (!track) return;
    for (const v of visuals) {
      if (v.ghost) continue;
      const at = v.deslotted ? v.world : track.pointAt(v.s, v.lateral);
      const was = this.moments.get(v.id);
      const vx = was && dt > 0 ? (at.x - was.x) / dt : 0;
      const vz = was && dt > 0 ? (at.z - was.z) / dt : 0;
      if (was && v.deslotted) {
        const views = ids.map((id, i) => (id === v.id ? i : -1)).filter((i) => i >= 0);
        const paint = CAR_COLORS[v.colorIndex % CAR_COLORS.length];
        const y = v.worldY ?? 0;
        if (!was.off) {
          this.debris.burst(at.x, y, at.z, vx * 0.6, vz * 0.6, paint, 16);
          for (const i of views) this.cameras[i]?.shake(0.75);
        } else if (was.falling && !v.falling) {
          this.debris.burst(at.x, y, at.z, 0, 0, paint, 8);
          for (const i of views) this.cameras[i]?.shake(0.5);
        }
      }
      this.moments.set(v.id, { off: v.deslotted, falling: v.falling, x: at.x, z: at.z });
      const intensity = v.deslotted || v.parked ? 0 : skidIntensity(v.slide, v.gripLoad, v.speed);
      // Rubber only goes down once the tyres are really scrubbing.
      if (intensity < 0.55 || v.speed < 8) this.skids.lift(v.id);
      else {
        const yaw = driftAngle(track.curvatureAt(v.s), v.slide, v.gripLoad, v.speed, PHYSICS.maxSpeed);
        this.skids.mark(v.id, track, v.s, v.lateral, yaw, (intensity - 0.55) / 0.45);
      }
    }
  }

  /** Jolt player `i`'s picture: a bump from another car. */
  shake(i: number, amount: number): void {
    this.cameras[i]?.shake(amount);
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
      if (v.deslotted || v.speed < 5 || v.ghost || v.parked) continue;
      const intensity = skidIntensity(v.slide, v.gripLoad, v.speed);
      if (intensity <= 0.04) continue;
      // Budget accumulates per car: at 60 fps a full-intensity car sheds a
      // puff every ~3 frames, regardless of frame rate.
      const carry = (this.smokeCarry.get(v.id) ?? 0) + dt * (2 + intensity * 16) * this.smokeDensity;
      if (carry < 1) {
        this.smokeCarry.set(v.id, carry);
        continue;
      }
      this.smokeCarry.set(v.id, carry % 1);
      const angle = track.headingAt(v.s) + (v.yawOffset ?? 0);
      const fx = Math.cos(angle);
      const fz = Math.sin(angle);
      const base = track.pointAt(v.s, v.lateral);
      const y = track.surfaceY(v.s, v.lateral) + 0.5;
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
    group.position.set(p.x, this.track.surfaceY(safety.s, lateral) + 0.08, p.z);
    group.rotation.y = -(this.track.headingAt(safety.s) + this.scYaw);
    // Like the racers, the safety car pitches with the track gradient
    // instead of sitting level on climbs and descents.
    group.rotation.z = this.track.slopeAt(safety.s, lateral);
    group.rotation.x = -this.track.bankAt(safety.s);
    this.safetyCar.beacon.visible = safety.phase !== 'parked' && Math.sin(this.time * 12) > 0;
  }

  private lastRenderAt = 0;

  render(): void {
    // Every drawn frame feeds the frame-time watchdog. Gaps (a paused
    // picture, a background tab) are ignored by it.
    const now = performance.now();
    if (this.lastRenderAt) this.sampleFrame(now - this.lastRenderAt);
    this.lastRenderAt = now;
    this.renderer.info.reset();
    this.drawViews();
    this.skids.flushed();
  }

  /** Bloom only where there is light to bloom, and only with power to spare. */
  private get bloomStrength(): number {
    if (this.quality !== 'high' || this.adaptive.level > 0) return 0;
    const theme = this.track?.map.theme;
    return theme === 'night' ? 0.6 : theme === 'dusk' ? 0.35 : 0;
  }

  private drawViews(): void {
    this.environment.aimShadow(this.shadowAim[0], this.shadowAim[0]?.heading);
    if (!this.split) {
      this.carRenderer.setCockpit(this.cockpitIds[0]);
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
      const bloom = this.bloomStrength;
      if (bloom > 0) {
        if (!this.post) {
          this.post = new PostFx(this.renderer, this.scene, this.cameras[0].camera, this.antialias);
          this.post.setSize(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
        }
        this.post.render(this.cameras[0].camera, bloom);
        return;
      }
      this.renderer.render(this.scene, this.cameras[0].camera);
      return;
    }
    // Player 1 on top, player 2 below (viewport y runs bottom-up).
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const half = Math.floor(h / 2);
    this.renderer.setScissorTest(true);
    for (let i = 0; i < 2; i++) {
      const y = i === 0 ? h - half : 0;
      const height = i === 0 ? half : h - half;
      this.renderer.setViewport(0, y, w, height);
      this.renderer.setScissor(0, y, w, height);
      this.carRenderer.setCockpit(this.cockpitIds[i]);
      this.environment.aimShadow(this.shadowAim[i], this.shadowAim[i]?.heading);
      this.renderer.render(this.scene, this.cameras[i].camera);
    }
    this.renderer.setScissorTest(false);
  }

  resize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.post?.setSize(w, h);
    const viewH = this.split ? h / 2 : h;
    for (const camera of this.cameras) camera.resize(w / viewH);
  }

  /** Draw calls and triangles of the last frame (for the performance readout). */
  get stats(): { calls: number; triangles: number } {
    return { calls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles };
  }

  dispose(): void {
    this.carRenderer.dispose();
    this.smoke.dispose();
    this.skids.dispose();
    this.debris.dispose();
    this.post?.dispose();
    this.skyLight?.dispose();
    this.safetyCar.dispose();
    this.trackRenderer?.dispose();
    this.environment.dispose();
    this.renderer.dispose();
  }
}
