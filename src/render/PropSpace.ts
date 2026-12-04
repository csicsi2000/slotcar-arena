import type { Vec2 } from '../core/types';
import { PIT_BRANCH_LENGTH, type Obstacle, type TrackModel } from '../track/TrackModel';

interface Circle { x: number; z: number; r: number }

/** Grid cell for the reserved-circle buckets, metres. */
const CELL = 16;

/**
 * Keeps track of the ground that is already taken — the road, kerbs, box
 * lane, safety-car lane and every placed prop — so trees, stands, barriers
 * and lamps never clip into the track or into each other. Works across all
 * passes of the track, so it also respects crossings and bridges.
 */
export class PropSpace {
  private track: TrackModel;
  /** Reserved circles, bucketed in a coarse grid for quick lookups. */
  private circles = new Map<string, Circle[]>();
  private maxCircle = 0;
  /** The solid part of each placed prop, for car collisions (the reserved
   * circles above are generous keep-clear zones, not the prop itself). */
  readonly solids: Obstacle[] = [];
  /** Per-sample lateral extent [lo, hi] of everything track-related. */
  private lo: Float32Array;
  private hi: Float32Array;
  private spacing: Float32Array;
  /** Runs of samples with a bounding circle, so far-away stretches are skipped whole. */
  private chunks: { from: number; to: number; x: number; z: number; r: number }[] = [];

  constructor(track: TrackModel) {
    this.track = track;
    const n = track.samples.length;
    this.lo = new Float32Array(n);
    this.hi = new Float32Array(n);
    this.spacing = new Float32Array(n);
    const half = track.map.width / 2;
    const pitLen = track.forwardDistance(track.pitEntryS, track.pitExitS) + PIT_BRANCH_LENGTH;
    for (let i = 0; i < n; i++) {
      const s = track.samples[i].s;
      const next = track.samples[(i + 1) % n];
      this.spacing[i] = Math.hypot(next.pos.x - track.samples[i].pos.x, next.pos.z - track.samples[i].pos.z);
      let lo = -half;
      let hi = half;
      // A banked turn's shelf and embankment are part of the corridor.
      const raised = track.bankRaisedSide(s);
      if (raised > 0) hi += track.bankFootprint(s);
      else if (raised < 0) lo -= track.bankFootprint(s);
      if (track.forwardDistance(track.pitEntryS, s) <= pitLen) hi = Math.max(hi, track.pitOffset2 + 1.6);
      if (track.inSafetyLane(s)) lo = Math.min(lo, track.safetyOffset - 1.6);
      this.lo[i] = lo;
      this.hi[i] = hi;
    }
    const CHUNK = 32;
    for (let from = 0; from < n; from += CHUNK) {
      const to = Math.min(n, from + CHUNK);
      let x = 0;
      let z = 0;
      for (let i = from; i < to; i++) { x += track.samples[i].pos.x; z += track.samples[i].pos.z; }
      x /= to - from;
      z /= to - from;
      let r = 0;
      for (let i = from; i < to; i++) {
        const sp = track.samples[i].pos;
        r = Math.max(r, Math.hypot(sp.x - x, sp.z - z) + Math.max(this.hi[i], -this.lo[i]) + this.spacing[i]);
      }
      this.chunks.push({ from, to, x, z, r });
    }
  }

  /**
   * True when a circle of radius r at p overlaps the track corridor (grown by
   * `margin`) or a reserved prop. Samples within `ignoreS` metres of
   * `ownS` are skipped, for props that belong to that stretch of track.
   */
  blocked(p: Vec2, r: number, margin = 1.4, ownS?: number, ignoreS = 0): boolean {
    const reachC = r + this.maxCircle;
    for (let gx = Math.floor((p.x - reachC) / CELL); gx <= Math.floor((p.x + reachC) / CELL); gx++) {
      for (let gz = Math.floor((p.z - reachC) / CELL); gz <= Math.floor((p.z + reachC) / CELL); gz++) {
        for (const c of this.circles.get(`${gx},${gz}`) ?? []) {
          if ((c.x - p.x) ** 2 + (c.z - p.z) ** 2 < (c.r + r) ** 2) return true;
        }
      }
    }
    const samples = this.track.samples;
    for (const chunk of this.chunks) {
      const reachChunk = chunk.r + r + margin;
      if ((p.x - chunk.x) ** 2 + (p.z - chunk.z) ** 2 > reachChunk * reachChunk) continue;
      for (let i = chunk.from; i < chunk.to; i++) {
        const sample = samples[i];
        const dx = p.x - sample.pos.x;
        const dz = p.z - sample.pos.z;
        const reach = r + margin + Math.max(this.hi[i], -this.lo[i]) + this.spacing[i];
        if (dx * dx + dz * dz > reach * reach) continue;
        if (ownS !== undefined && Math.abs(this.track.signedDistance(ownS, sample.s)) < ignoreS) continue;
        const along = dx * sample.tangent.x + dz * sample.tangent.z;
        if (along < -r || along > this.spacing[i] + r) continue;
        const lat = dx * sample.normal.x + dz * sample.normal.z;
        if (lat > this.lo[i] - margin - r && lat < this.hi[i] + margin + r) return true;
      }
    }
    return false;
  }

  /** Record the solid core of a prop standing on the table. */
  solid(p: Vec2, r: number, h: number): void {
    this.solids.push({ x: p.x, z: p.z, r, h });
  }

  reserve(p: Vec2, r: number): void {
    const key = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`;
    let bucket = this.circles.get(key);
    if (!bucket) {
      bucket = [];
      this.circles.set(key, bucket);
    }
    bucket.push({ x: p.x, z: p.z, r });
    this.maxCircle = Math.max(this.maxCircle, r);
  }

  /** Try a footprint made of several circles; reserve it when all are free. */
  tryPlace(circles: Circle[], margin = 1.4): boolean {
    if (circles.some((c) => this.blocked(c, c.r, margin))) return false;
    for (const c of circles) this.reserve(c, c.r);
    return true;
  }
}
