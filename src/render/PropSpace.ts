import type { Vec2 } from '../core/types';
import { PIT_BRANCH_LENGTH, type Obstacle, type TrackModel } from '../track/TrackModel';

interface Circle { x: number; z: number; r: number }

/**
 * Keeps track of the ground that is already taken — the road, kerbs, box
 * lane, safety-car lane and every placed prop — so trees, stands, barriers
 * and lamps never clip into the track or into each other. Works across all
 * passes of the track, so it also respects crossings and bridges.
 */
export class PropSpace {
  private track: TrackModel;
  private circles: Circle[] = [];
  /** The solid part of each placed prop, for car collisions (the reserved
   * circles above are generous keep-clear zones, not the prop itself). */
  readonly solids: Obstacle[] = [];
  /** Per-sample lateral extent [lo, hi] of everything track-related. */
  private lo: Float32Array;
  private hi: Float32Array;
  private spacing: Float32Array;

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
      if (track.forwardDistance(track.pitEntryS, s) <= pitLen) hi = track.pitOffset2 + 1.6;
      if (track.inSafetyLane(s)) lo = track.safetyOffset - 1.6;
      this.lo[i] = lo;
      this.hi[i] = hi;
    }
  }

  /**
   * True when a circle of radius r at p overlaps the track corridor (grown by
   * `margin`) or a reserved prop. Samples within `ignoreS` metres of
   * `ownS` are skipped, for props that belong to that stretch of track.
   */
  blocked(p: Vec2, r: number, margin = 1.4, ownS?: number, ignoreS = 0): boolean {
    for (const c of this.circles) {
      if ((c.x - p.x) ** 2 + (c.z - p.z) ** 2 < (c.r + r) ** 2) return true;
    }
    const samples = this.track.samples;
    for (let i = 0; i < samples.length; i++) {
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
    return false;
  }

  /** Record the solid core of a prop standing on the table. */
  solid(p: Vec2, r: number, h: number): void {
    this.solids.push({ x: p.x, z: p.z, r, h });
  }

  reserve(p: Vec2, r: number): void {
    this.circles.push({ x: p.x, z: p.z, r });
  }

  /** Try a footprint made of several circles; reserve it when all are free. */
  tryPlace(circles: Circle[], margin = 1.4): boolean {
    if (circles.some((c) => this.blocked(c, c.r, margin))) return false;
    for (const c of circles) this.reserve(c, c.r);
    return true;
  }
}
