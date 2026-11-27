import type { MapDefinition, Projection, TrackSample, Vec2 } from '../core/types';
import { lerp, wrapAngle } from '../core/types';

const SAMPLES_PER_SEGMENT = 48;

/**
 * A closed Catmull-Rom centreline with arc-length lookup, curvature and
 * point-projection helpers. Everything downstream (physics, rendering,
 * collisions) works in metres along this centreline.
 */
export class TrackModel {
  readonly map: MapDefinition;
  readonly samples: TrackSample[] = [];
  readonly length: number;
  readonly laneWidth: number;
  readonly pitOffset: number;
  readonly pitEntryS: number;
  readonly pitExitS: number;

  constructor(map: MapDefinition) {
    this.map = map;
    this.laneWidth = map.width / map.laneCount;
    this.pitOffset = map.width / 2 + 2.4;
    this.buildSamples();
    this.length = this.samples[this.samples.length - 1].s + this.segmentLength(this.samples.length - 1);
    this.pitEntryS = map.pit.start * this.length;
    this.pitExitS = map.pit.end * this.length;
  }

  private catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  }

  private catmullDeriv(p0: number, p1: number, p2: number, p3: number, t: number): number {
    const t2 = t * t;
    return 0.5 * (
      (-p0 + p2) +
      2 * (2 * p0 - 5 * p1 + 4 * p2 - p3) * t +
      3 * (-p0 + 3 * p1 - 3 * p2 + p3) * t2
    );
  }

  private buildSamples(): void {
    const pts = this.map.points;
    const n = pts.length;
    if (n < 4) throw new Error('A track needs at least 4 control points');

    const raw: { pos: Vec2; tangent: Vec2; s: number }[] = [];
    let s = 0;
    let prev: Vec2 | null = null;

    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      const p3 = pts[(i + 2) % n];

      for (let j = 0; j < SAMPLES_PER_SEGMENT; j++) {
        const t = j / SAMPLES_PER_SEGMENT;
        const pos: Vec2 = {
          x: this.catmull(p0.x, p1.x, p2.x, p3.x, t),
          z: this.catmull(p0.z, p1.z, p2.z, p3.z, t),
        };
        let dx = this.catmullDeriv(p0.x, p1.x, p2.x, p3.x, t);
        let dz = this.catmullDeriv(p0.z, p1.z, p2.z, p3.z, t);
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        if (prev) s += Math.hypot(pos.x - prev.x, pos.z - prev.z);
        raw.push({ pos, tangent: { x: dx, z: dz }, s });
        prev = pos;
      }
    }

    // Signed curvature from tangent change per metre, lightly smoothed.
    const curvatures: number[] = new Array(raw.length).fill(0);
    for (let i = 0; i < raw.length; i++) {
      const a = raw[i];
      const b = raw[(i + 1) % raw.length];
      const ds = i === raw.length - 1
        ? this.closingLength(raw)
        : b.s - a.s;
      if (ds > 1e-5) {
        const delta = wrapAngle(Math.atan2(b.tangent.z, b.tangent.x) - Math.atan2(a.tangent.z, a.tangent.x));
        curvatures[i] = delta / ds;
      }
    }
    const smoothed = curvatures.map((_, i) => {
      let sum = 0;
      let count = 0;
      for (let k = -4; k <= 4; k++) {
        sum += curvatures[(i + k + raw.length * 2) % raw.length];
        count++;
      }
      return sum / count;
    });

    for (let i = 0; i < raw.length; i++) {
      const r = raw[i];
      this.samples.push({
        pos: r.pos,
        tangent: r.tangent,
        normal: { x: r.tangent.z, z: -r.tangent.x },
        s: r.s,
        curvature: smoothed[i],
      });
    }
  }

  private closingLength(raw: { pos: Vec2; s: number }[]): number {
    const a = raw[raw.length - 1].pos;
    const b = raw[0].pos;
    const total = raw[raw.length - 1].s + Math.hypot(b.x - a.x, b.z - a.z);
    return Math.max(1e-5, total - raw[raw.length - 1].s);
  }

  private segmentLength(index: number): number {
    const a = this.samples[index];
    const b = this.samples[(index + 1) % this.samples.length];
    if (index === this.samples.length - 1) {
      return Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
    }
    return b.s - a.s;
  }

  wrapS(s: number): number {
    const L = this.length;
    return ((s % L) + L) % L;
  }

  /** Forward distance from a to b, always in [0, length). */
  forwardDistance(a: number, b: number): number {
    return this.wrapS(b - a);
  }

  /** Signed shortest signed distance from a to b, in (-L/2, L/2]. */
  signedDistance(a: number, b: number): number {
    const d = this.forwardDistance(a, b);
    return d > this.length / 2 ? d - this.length : d;
  }

  private indexAtS(s: number): number {
    const target = this.wrapS(s);
    let lo = 0;
    let hi = this.samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[mid].s <= target) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }

  sampleAt(s: number): TrackSample {
    const i = this.indexAtS(s);
    const a = this.samples[i];
    const b = this.samples[(i + 1) % this.samples.length];
    const segLen = this.segmentLength(i);
    const t = segLen > 1e-6 ? clamp01((this.wrapS(s) - a.s) / segLen) : 0;
    const tx = lerp(a.tangent.x, b.tangent.x, t);
    const tz = lerp(a.tangent.z, b.tangent.z, t);
    const tl = Math.hypot(tx, tz) || 1;
    const tangent = { x: tx / tl, z: tz / tl };
    return {
      pos: { x: lerp(a.pos.x, b.pos.x, t), z: lerp(a.pos.z, b.pos.z, t) },
      tangent,
      normal: { x: tangent.z, z: -tangent.x },
      s: this.wrapS(s),
      curvature: lerp(a.curvature, b.curvature, t),
    };
  }

  curvatureAt(s: number): number {
    return this.sampleAt(s).curvature;
  }

  /** Maximum safe speed through the corner at s, in m/s. */
  cornerSpeedLimit(s: number, grip = 1.55): number {
    const k = Math.abs(this.curvatureAt(s));
    if (k < 1e-4) return Infinity;
    return Math.sqrt((grip * 9.81) / k);
  }

  pointAt(s: number, lateral = 0): Vec2 {
    const sample = this.sampleAt(s);
    return {
      x: sample.pos.x + sample.normal.x * lateral,
      z: sample.pos.z + sample.normal.z * lateral,
    };
  }

  headingAt(s: number): number {
    const t = this.sampleAt(s).tangent;
    return Math.atan2(t.z, t.x);
  }

  laneOffset(lane: number): number {
    return (lane - (this.map.laneCount - 1) / 2) * this.laneWidth;
  }

  project(pos: Vec2): Projection {
    let bestDistSq = Infinity;
    let bestS = 0;
    let bestLateral = 0;

    for (let i = 0; i < this.samples.length; i++) {
      const a = this.samples[i];
      const b = this.samples[(i + 1) % this.samples.length];
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const lenSq = dx * dx + dz * dz || 1e-9;
      let t = ((pos.x - a.pos.x) * dx + (pos.z - a.pos.z) * dz) / lenSq;
      t = clamp01(t);
      const px = a.pos.x + dx * t;
      const pz = a.pos.z + dz * t;
      const distSq = (pos.x - px) ** 2 + (pos.z - pz) ** 2;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        const segLen = Math.sqrt(lenSq);
        bestS = this.wrapS(a.s + segLen * t);
        const nx = dz / (segLen || 1);
        const nz = -dx / (segLen || 1);
        bestLateral = (pos.x - px) * nx + (pos.z - pz) * nz;
      }
    }

    return { s: bestS, lateral: bestLateral, distance: Math.sqrt(bestDistSq) };
  }

  inPitZone(s: number): boolean {
    const p = this.wrapS(s);
    const entry = this.wrapS(this.pitEntryS);
    const exit = this.wrapS(this.pitExitS);
    return entry < exit ? p >= entry && p <= exit : p >= entry || p <= exit;
  }

  bounds(): { minX: number; maxX: number; minZ: number; maxZ: number } {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const s of this.samples) {
      minX = Math.min(minX, s.pos.x);
      maxX = Math.max(maxX, s.pos.x);
      minZ = Math.min(minZ, s.pos.z);
      maxZ = Math.max(maxZ, s.pos.z);
    }
    return { minX, maxX, minZ, maxZ };
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}
