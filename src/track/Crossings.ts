import type { CrossingMode, ElevationPoint, MapDefinition, Vec2 } from '../core/types';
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
  // Coarse bounding-box rejection keeps this cheap enough to run on every
  // editor redraw (a few hundred samples → ~10^5 cheap pair tests).
  const result: Crossing[] = [];
  for (let i = 0; i < n; i++) {
    const a = samples[i];
    const b = samples[(i + 1) % n];
    const minX = Math.min(a.pos.x, b.pos.x), maxX = Math.max(a.pos.x, b.pos.x);
    const minZ = Math.min(a.pos.z, b.pos.z), maxZ = Math.max(a.pos.z, b.pos.z);
    for (let j = i + 2; j < n; j++) {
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
      if (result.some((r) => Math.hypot(r.pos.x - pos.x, r.pos.z - pos.z) < 4)) continue;
      result.push({ sA, sB, pos, angle: Math.acos(Math.min(1, dot)) });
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

/**
 * Build an elevation profile that lifts one pass over the other at every
 * crossing marked 'bridge'. The pass away from the pits and the start line is
 * preferred, so the grid and the box lane stay on the table.
 */
export function planBridges(track: TrackModel, modes: CrossingMode[], height = 5): BridgePlan {
  const crossings = findCrossings(track);
  const L = track.length;
  const ramp = Math.max(30, height * 7);
  const intervals: { start: number; end: number; idx: number }[] = [];
  const raised: (number | null)[] = crossings.map(() => null);
  const conflicts: number[] = [];

  const busy = (s: number) => track.inPitZone(s) || track.forwardDistance(s, 0) < 40
    || track.forwardDistance(0, s) < 25;

  crossings.forEach((c, idx) => {
    if ((modes[idx] ?? 'bridge') !== 'bridge') return;
    const up = busy(c.sB) && !busy(c.sA) ? c.sA : c.sB;
    const low = up === c.sA ? c.sB : c.sA;
    const plateau = Math.min(40, (track.map.width + 4) / (2 * Math.max(0.35, Math.sin(c.angle))) + 4);
    const start = up - plateau - ramp;
    const end = up + plateau + ramp;
    // The other pass must stay flat, so it may not sit under this ramp.
    const lowInside = track.forwardDistance(track.wrapS(start), low) < end - start;
    if (lowInside) {
      conflicts.push(idx);
      return;
    }
    raised[idx] = up;
    intervals.push({ start, end, idx });
  });

  // Merge overlapping raised sections into one long viaduct.
  intervals.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else merged.push({ start: iv.start, end: iv.end });
  }
  if (merged.length > 1) {
    const first = merged[0];
    const last = merged[merged.length - 1];
    if (last.end - L >= first.start) {
      first.start = last.start - L;
      merged.pop();
    }
  }

  const points: ElevationPoint[] = [];
  for (const m of merged) {
    const at = (s: number) => track.wrapS(s) / L;
    points.push(
      { at: at(m.start), height: 0 },
      { at: at(m.start + ramp), height },
      { at: at(m.end - ramp), height },
      { at: at(m.end), height: 0 },
    );
  }
  points.sort((a, b) => a.at - b.at);
  return { elevations: points, conflicts, raised };
}

/** Return a copy of the map with bridges generated from its crossing modes. */
export function withAutoBridges(map: MapDefinition, track: TrackModel, height = 5): MapDefinition {
  const count = findCrossings(track).length;
  const modes = Array.from({ length: count }, (_, i) => map.crossings?.[i] ?? 'bridge');
  return { ...map, crossings: modes, elevations: planBridges(track, modes, height).elevations };
}
