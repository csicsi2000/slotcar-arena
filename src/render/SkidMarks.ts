import * as THREE from 'three';
import type { TrackModel } from '../track/TrackModel';

/** Quads kept; the oldest are overwritten once the budget is spent. */
const MAX_QUADS = 6000;
/** Shortest and longest stretch of road one quad covers, in metres. */
const MIN_STEP = 0.8;
const MAX_STEP = 6;
/** Half the width of one tyre's mark, and how far the tyres sit off-centre. */
const HALF_WIDTH = 0.19;
const TYRE_OFFSET = 0.82;
/** How often one spot of road may be marked before it counts as black. */
const MAX_LAYERS = 3;
const LIFT = 0.041;

interface Trail { s: number; lateral: number; points: number[] }

/**
 * Rubber left on the road by sliding cars. The marks stay for the whole
 * session, so the corners people overdrive tell on them. One mesh, one draw
 * call; every spot takes only a few layers, so a long race stays in budget.
 */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private geometry = new THREE.BufferGeometry();
  private material: THREE.MeshBasicMaterial;
  private positions = new THREE.BufferAttribute(new Float32Array(MAX_QUADS * 12), 3);
  private colors = new THREE.BufferAttribute(new Float32Array(MAX_QUADS * 16), 4);
  private cursor = 0;
  private used = 0;
  private trails = new Map<number, Trail>();
  private layers = new Map<string, number>();

  constructor() {
    const index = new Uint32Array(MAX_QUADS * 6);
    for (let q = 0; q < MAX_QUADS; q++) {
      const v = q * 4;
      index.set([v, v + 1, v + 3, v, v + 3, v + 2], q * 6);
    }
    this.positions.setUsage(THREE.DynamicDrawUsage);
    this.colors.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positions);
    this.geometry.setAttribute('color', this.colors);
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setDrawRange(0, 0);
    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -Math.round(LIFT * 1000),
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    // The marks are spread over the whole lap: their bounds say nothing.
    this.mesh.frustumCulled = false;
  }

  /** Number of quads on the road (for tests). */
  get count(): number {
    return this.used;
  }

  clear(): void {
    this.cursor = 0;
    this.used = 0;
    this.trails.clear();
    this.layers.clear();
    this.geometry.setDrawRange(0, 0);
  }

  /** The car stopped marking the road (grip came back, or it left the slot). */
  lift(id: number): void {
    this.trails.delete(id);
  }

  /** Lay rubber under a sliding car. `yaw` is its slip angle in radians. */
  mark(id: number, track: TrackModel, s: number, lateral: number, yaw: number, intensity: number): void {
    const points: number[] = [];
    // The rear axle swings out as the car pivots on its guide pin.
    const rear = lateral - Math.sin(yaw) * 1.7;
    for (const side of [-1, 1]) {
      for (const edge of [-1, 1]) {
        const lat = rear + side * TYRE_OFFSET + edge * HALF_WIDTH;
        const p = track.pointAt(s, lat);
        points.push(p.x, track.surfaceY(s, lat) + LIFT, p.z);
      }
    }
    const last = this.trails.get(id);
    if (!last) {
      this.trails.set(id, { s, lateral, points });
      return;
    }
    const step = track.forwardDistance(last.s, s);
    if (step < MIN_STEP) return;
    this.trails.set(id, { s, lateral, points });
    if (step > MAX_STEP) return;
    const key = `${Math.floor(s / 1.5)}|${Math.round(rear / 0.5)}`;
    const layers = this.layers.get(key) ?? 0;
    if (layers >= MAX_LAYERS) return;
    this.layers.set(key, layers + 1);
    const alpha = 0.12 + 0.3 * intensity;
    for (const tyre of [0, 1]) this.quad(last.points, points, tyre * 6, alpha);
  }

  private quad(from: number[], to: number[], at: number, alpha: number): void {
    const q = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_QUADS;
    this.used = Math.min(MAX_QUADS, this.used + 1);
    const pos = this.positions.array as Float32Array;
    const col = this.colors.array as Float32Array;
    pos.set(from.slice(at, at + 6), q * 12);
    pos.set(to.slice(at, at + 6), q * 12 + 6);
    for (let v = 0; v < 4; v++) col.set([0.008, 0.008, 0.01, alpha], q * 16 + v * 4);
    this.positions.addUpdateRange(q * 12, 12);
    this.colors.addUpdateRange(q * 16, 16);
    this.positions.needsUpdate = true;
    this.colors.needsUpdate = true;
    this.geometry.setDrawRange(0, this.used * 6);
  }

  /** Call once the frame has been drawn: the uploaded ranges are done with. */
  flushed(): void {
    this.positions.clearUpdateRanges();
    this.colors.clearUpdateRanges();
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
