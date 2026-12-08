import { smoothstep, type CrossingMode, type ElevationPoint, type MapDefinition, type Vec2 } from '../core/types';
import type { TrackModel } from './TrackModel';

/** A place where the centreline crosses itself. */
export interface Crossing {
  /** Arc length of the first pass through the crossing. */
  sA: number;
  /** Arc length of the second pass. */
  sB: number;
  pos: Vec2;
  /** Angle between the two passes, 0..PI/2. */
  angle: number;
}

/** Minimum arc distance between two passes for them to count as a crossing. */
const MIN_SEPARATION = 25;

function segmentHit(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { t: number; u: number } | null {
  const rx = b.x - a.x, rz = b.z - a.z;
  const sx = d.x - c.x, sz = d.z - c.z;
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qx = c.x - a.x, qz = c.z - a.z;
  const t = (qx * sz - qz * sx) / denom;
  const u = (qx * rz - qz * rx) / denom;
  if (t < 0 || t >= 1 || u < 0 || u >= 1) return null;
  return { t, u };
}

/** Every self-intersection of the centreline, ordered by the first pass. */
export function findCrossings(track: TrackModel): Crossing[] {
  const samples = track.samples;
  const n = samples.length;
  // A uniform spatial grid keeps this linear in the number of samples instead
  // of comparing every pair. Built-in circuits are sampled into ~6k tiny
  // segments, so the old O(n²) scan did ~36M pair tests on every map build —
  // three times per circuit (TrackModel, planBridges, withAutoBridges).
  // Inserting each segment into the 4 m cells its bounding box overlaps means
  // two intersecting segments always share a cell, while neighbours along the
  // same straight are cheaply filtered by the arc-separation test below.
  const bounds = track.bounds();
  const CELL = 4;
  const cols = Math.max(1, Math.floor((bounds.maxX - bounds.minX) / CELL) + 1);
  const rows = Math.max(1, Math.floor((bounds.maxZ - bounds.minZ) / CELL) + 1);
  const grid = new Map<number, number[]>();
  const cellKey = (cx: number, cz: number) => cz * cols + cx;
  const cellIndex = (v: number, min: number, max: number) =>
    Math.max(0, Math.min(max, Math.floor((v - min) / CELL)));

  const cellsOf = (a: Vec2, b: Vec2): number[] => {
    const x0 = cellIndex(Math.min(a.x, b.x), bounds.minX, cols - 1);
    const x1 = cellIndex(Math.max(a.x, b.x), bounds.minX, cols - 1);
    const z0 = cellIndex(Math.min(a.z, b.z), bounds.minZ, rows - 1);
    const z1 = cellIndex(Math.max(a.z, b.z), bounds.minZ, rows - 1);
    const keys: number[] = [];
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) keys.push(cellKey(cx, cz));
    }
    return keys;
  };

  for (let i = 0; i < n; i++) {
    const keys = cellsOf(samples[i].pos, samples[(i + 1) % n].pos);
    for (const key of keys) {
      const bucket = grid.get(key);
      if (bucket) bucket.push(i);
      else grid.set(key, [i]);
    }
  }

  const result: Crossing[] = [];
  const seen = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = samples[i];
    const b = samples[(i + 1) % n];
    const minX = Math.min(a.pos.x, b.pos.x), maxX = Math.max(a.pos.x, b.pos.x);
    const minZ = Math.min(a.pos.z, b.pos.z), maxZ = Math.max(a.pos.z, b.pos.z);
    for (const key of cellsOf(a.pos, b.pos)) {
      const bucket = grid.get(key);
      if (!bucket) continue;
      for (const j of bucket) {
        if (j <= i + 1) continue;
        if (seen[j] === i) continue;
        seen[j] = i;
        const c = samples[j];
        const d = samples[(j + 1) % n];
        if (Math.max(c.pos.x, d.pos.x) < minX || Math.min(c.pos.x, d.pos.x) > maxX) continue;
        if (Math.max(c.pos.z, d.pos.z) < minZ || Math.min(c.pos.z, d.pos.z) > maxZ) continue;
        const separation = Math.min(track.forwardDistance(a.s, c.s), track.forwardDistance(c.s, a.s));
        if (separation < MIN_SEPARATION) continue;
        const hit = segmentHit(a.pos, b.pos, c.pos, d.pos);
        if (!hit) continue;
        const sA = track.wrapS(a.s + track.forwardDistance(a.s, b.s) * hit.t);
        const sB = track.wrapS(c.s + track.forwardDistance(c.s, d.s) * hit.u);
        const dot = Math.abs(a.tangent.x * c.tangent.x + a.tangent.z * c.tangent.z);
        const pos = { x: a.pos.x + (b.pos.x - a.pos.x) * hit.t, z: a.pos.z + (b.pos.z - a.pos.z) * hit.t };
        // Only the *same* pair of passes dedupes (a near-tangent double hit).
        // Distinct pairs that cross at the same spot — a triple overlap, where
        // three passes meet — must all be kept so every pass can be given its
        // own bridge level.
        if (result.some((r) => Math.abs(track.signedDistance(r.sA, sA)) < 3
          && Math.abs(track.signedDistance(r.sB, sB)) < 3)) continue;
        result.push({ sA, sB, pos, angle: Math.acos(Math.min(1, dot)) });
      }
    }
  }
  return result.sort((p, q) => p.sA - q.sA);
}

export interface BridgePlan {
  elevations: ElevationPoint[];
  /** Crossings that could not be bridged because a ramp would cover the other pass. */
  conflicts: number[];
  /** Which pass (arc length) is raised for each bridged crossing. */
  raised: (number | null)[];
}

/** One raised stretch of road: a trapezoid over the arc window [start, end]. */
interface Bridge {
  start: number;
  end: number;
  /** Full height reached over the plateau (ramp + plateau + ramp). */
  height: number;
  /** Ramp length in metres on each side, sized from the final height. */
  ramp: number;
  /** Crossing index that created this bridge (excluded when judging its own level). */
  from: number;
}

/** Height of the trapezoid stack at arc length s (wrap-safe). */
function bridgeHeightAt(bridges: Bridge[], s: number, track: TrackModel): number {
  let h = 0;
  for (const b of bridges) {
    const span = b.end - b.start;
    const into = track.forwardDistance(b.start, s);
    if (into > span) continue;
    let hb = b.height;
    if (into < b.ramp) hb *= smoothstep(into / b.ramp);
    else if (into > span - b.ramp) hb *= smoothstep((span - into) / b.ramp);
    h = Math.max(h, hb);
  }
  return h;
}

/**
 * How far (metres, back and ahead along the raised pass from the crossing
 * at `up`) the other pass stays close enough to clip: within 1.7 road widths
 * plus a margin, the distance at which TrackCheck stops caring about levels.
 * Only the other pass's own stretch around `low` counts, never road just
 * before or after the raised point itself.
 */
export function sideBySide(track: TrackModel, up: number, low: number): { back: number; ahead: number } {
  const reach = track.map.width * 1.7 + 2;
  const window = 400;
  // Samples are a few tens of centimetres apart; every third is plenty for
  // a reach of several metres.
  const others = track.samples.filter((sample, i) => i % 3 === 0
    && Math.abs(track.signedDistance(low, sample.s)) < window);
  const near = (s: number): boolean => {
    const p = track.pointAt(s);
    return others.some((o) => Math.abs(track.signedDistance(s, o.s)) > MIN_SEPARATION * 1.6
      && Math.hypot(o.pos.x - p.x, o.pos.z - p.z) < reach);
  };
  const walk = (dir: 1 | -1): number => {
    let last = 0;
    for (let d = 1; d <= window; d += 1) {
      if (near(track.wrapS(up + dir * d))) last = d;
      else if (d - last > 6) break;
    }
    return last;
  };
  return { back: walk(-1), ahead: walk(1) };
}

/** Which pass of a crossing is lifted, and which stays low. */
function pickPasses(c: Crossing, track: TrackModel, busy: (s: number) => boolean): { up: number; low: number } {
  const up = busy(c.sB) && !busy(c.sA) ? c.sA : c.sB;
  return { up, low: up === c.sA ? c.sB : c.sA };
}

/**
 * Build an elevation profile that lifts one pass over the other at every
 * crossing marked 'bridge'. The pass away from the pits and the start line is
 * preferred, so the grid and the box lane stay on the table.
 *
 * Where three or more passes overlap, the levels stack: a pass that crosses
 * another already-raised pass is lifted by a further `height` on top of it,
 * so a triple overlap becomes a real multi-level bridge (table / `height` /
 * `2 × height`). Heights relax to a fixpoint — each pass only ever needs to
 * clear what it actually crosses — and any crossing that cannot be given a
 * clear level (its ramp would drag the other pass up with it) falls back to
 * a flat crossing and is reported as a conflict.
 */
export function planBridges(track: TrackModel, modes: CrossingMode[], height = 5): BridgePlan {
  const crossings = track.crossings;
  const L = track.length;
  const raised: (number | null)[] = crossings.map(() => null);
  const conflicts: number[] = [];

  const busy = (s: number) => track.inPitZone(s) || track.forwardDistance(s, 0) < 40
    || track.forwardDistance(0, s) < 25;

  // Start optimistic: every 'bridge' crossing wants a bridge. Crossings that
  // cannot be satisfied drop out one at a time and the rest re-plan without
  // them, so the survivors always form a consistent stack.
  let active = crossings
    .map((c, idx) => ({ c, idx }))
    .filter(({ idx }) => (modes[idx] ?? 'bridge') === 'bridge');

  let bridges: Bridge[] = [];
  const sides = new Map<number, { back: number; ahead: number }>();
  while (active.length) {
    // Height fixpoint: raising one pass can put it under another, so repeat
    // until no bridge grows any further. Heights only ever rise, and every
    // level costs one iteration, so this converges in at most one per
    // crossing — the cap is just belt and braces.
    for (let iter = 0; iter <= crossings.length + 1; iter++) {
      let changed = false;
      const next: Bridge[] = [];
      for (const { c, idx } of active) {
        const { up, low } = pickPasses(c, track, busy);
        // Exclude this crossing's own bridge when judging what the low pass
        // already carries: including it would feed the ramp's own height back
        // into its target and spiral upwards.
        const lowH = bridgeHeightAt(bridges.filter((b) => b.from !== idx), low, track);
        const target = Math.max(height, lowH + height);
        const plateau = Math.min(40, (track.map.width + 4) / (2 * Math.max(0.35, Math.sin(c.angle))) + 4);
        // The angle estimate stops at ~20°. A shallower crossing runs the two
        // passes side by side — one deck stacked over the other — for far
        // longer, so measure that stretch and hold the deck up over all of it.
        let side = sides.get(idx);
        if (!side) {
          side = Math.sin(c.angle) < 0.35 ? sideBySide(track, up, low) : { back: 0, ahead: 0 };
          sides.set(idx, side);
        }
        const ramp = Math.max(30, target * 7);
        next.push({
          start: up - Math.max(plateau, side.back) - ramp,
          end: up + Math.max(plateau, side.ahead) + ramp,
          height: target, ramp, from: idx,
        });
        const prev = bridges.find((b) => b.from === idx);
        if (!prev || prev.height !== target) changed = true;
      }
      bridges = next;
      if (!changed) break;
    }

    // A crossing is only satisfied when its two passes really ended up a full
    // level apart — the ramp of another bridge may still cover the low pass,
    // or the up window may have swallowed the low pass's own arc.
    const failed = active.filter(({ c }) => {
      const { up, low } = pickPasses(c, track, busy);
      return bridgeHeightAt(bridges, up, track) - bridgeHeightAt(bridges, low, track) < height * 0.75;
    });
    if (!failed.length) break;

    // Demote the deepest-stack offender to a flat crossing and re-plan the
    // rest around it; its own bridge must not count as an "excluded" level.
    failed.sort((a, b) =>
      bridgeHeightAt(bridges, pickPasses(b.c, track, busy).up, track)
      - bridgeHeightAt(bridges, pickPasses(a.c, track, busy).up, track));
    const worst = failed[0];
    conflicts.push(worst.idx);
    active = active.filter((a) => a !== worst);
    bridges = [];
  }

  for (const { c, idx } of active) {
    raised[idx] = pickPasses(c, track, busy).up;
  }

  // Envelope of all bridges: every trapezoid contributes its corners, and
  // each corner is lifted to the max of every bridge covering it, so stacked
  // and overlapping viaducts never dip below a level they must clear.
  const points: ElevationPoint[] = [];
  const cornerAt = (s: number) => {
    points.push({ at: track.wrapS(s) / L, height: bridgeHeightAt(bridges, s, track) });
  };
  for (const b of bridges) {
    cornerAt(b.start);
    cornerAt(b.start + b.ramp);
    if (b.end - b.start > 2 * b.ramp + 0.5) cornerAt(b.end - b.ramp);
    cornerAt(b.end);
  }
  points.sort((a, b) => a.at - b.at);
  // Collapse corners that land on (almost) the same fraction of the lap,
  // keeping the tallest — a stack's inner corner is also the outer corner of
  // the level below it.
  const merged: ElevationPoint[] = [];
  for (const p of points) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(p.at - last.at) < 1e-4) last.height = Math.max(last.height, p.height);
    else merged.push({ ...p });
  }
  return { elevations: merged, conflicts: conflicts.sort((a, b) => a - b), raised };
}

/** Return a copy of the map with bridges generated from its crossing modes. */
export function withAutoBridges(map: MapDefinition, track: TrackModel, height = 5): MapDefinition {
  const count = track.crossings.length;
  const modes = Array.from({ length: count }, (_, i) => map.crossings?.[i] ?? 'bridge');
  return { ...map, crossings: modes, elevations: planBridges(track, modes, height).elevations };
}
