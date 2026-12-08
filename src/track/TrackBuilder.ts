import type { LaneChangeZone, Vec2 } from '../core/types';
import type { TrackModel } from './TrackModel';

/**
 * Geometry kit for authoring circuits the way a real slot-car track is
 * assembled: straights and constant-radius corner pieces. Every corner is a
 * single circular arc — one curve, entered and left through the spline's
 * natural short transition, never a hand-drawn blob that sharpens mid-turn —
 * so the curvature trace through a bend is a flat plateau instead of a
 * spike. That is what keeps a fast car in the slot: the grip demand rises
 * smoothly to the corner's design radius, holds there and falls away again.
 *
 * Circuits are sketched as a CLOSED POLYGON of corner points: each vertex is
 * a corner of the lap, the edge between two vertices is the straight that
 * joins them, and the corner is the fillet of that polygon vertex at the
 * chosen radius. Filleting a closed polygon can only produce a closed
 * centreline — the tangent offsets are known exactly — so the closure
 * problem disappears: there are no free lengths to "solve", and no straight
 * can be pulled negative. The authored shape is what gets driven.
 *
 * The polygon is sampled into the map format's control points: dense enough
 * on the arcs (max 18° / 11 m between points) that the centripetal
 * Catmull-Rom hugs the true circle, with "shoulder" points close to each
 * straight↔arc join so the blend happens over a couple of metres rather
 * than corner-cutting a whole straight.
 */

export type TurnDir = 'L' | 'R';

export interface StraightEl {
  t: 'straight';
  /** Length in metres. The polygon fillet computes this exactly. */
  len: number;
  name?: string;
  /** Named marks as fractions (0..1) along this straight. */
  marks?: Record<string, number>;
}

export interface ArcEl {
  t: 'arc';
  /** Corner radius in metres. One arc = one corner = one constant curve. */
  r: number;
  /** Sweep in degrees. */
  deg: number;
  dir: TurnDir;
  name?: string;
}

export type SpecElement = StraightEl | ArcEl;

export interface CornerInfo {
  name: string;
  /** Lap fraction where the corner starts. */
  from: number;
  /** Lap fraction where it ends. */
  to: number;
  /** Design radius in metres. */
  radius: number;
  dir: TurnDir;
}

export interface BuiltTrack {
  points: Vec2[];
  /** Geometric lap length in metres (the spline measures within ~0.1%). */
  length: number;
  /** Every corner of the spec, with lap-fraction windows. */
  corners: CornerInfo[];
  /** Lap fraction of every named metre-mark. */
  fractions: Record<string, number>;
  /** Signed total turn of the lap in degrees (0 for a figure-eight). */
  netTurn: number;
}

const STRAIGHT_MAX = 11;
const ARC_MAX_DEG = 18;
const ARC_MAX_LEN = 11;
const SHOULDER = 2.6;

interface Pose {
  x: number;
  z: number;
  /** Heading in radians; 0 = +x, π/2 = +z. */
  h: number;
}

function arcOf(p: Pose, r: number, deg: number, dir: TurnDir) {
  const sign = dir === 'L' ? 1 : -1;
  const theta = (deg * Math.PI) / 180;
  const center = { x: p.x - Math.sin(p.h) * sign * r, z: p.z + Math.cos(p.h) * sign * r };
  return {
    sign,
    theta,
    center,
    /** Position at arc-length offset (0..r·θ). */
    at: (offset: number): Vec2 => {
      const phi = (offset / r) * sign;
      const vx = p.x - center.x;
      const vz = p.z - center.z;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      return { x: center.x + vx * c - vz * s, z: center.z + vx * s + vz * c };
    },
    end: { x: 0, z: 0, h: p.h + sign * theta } as Pose,
  };
}

function endPose(p: Pose, el: SpecElement): Pose {
  if (el.t === 'straight') {
    return { x: p.x + Math.cos(p.h) * el.len, z: p.z + Math.sin(p.h) * el.len, h: p.h };
  }
  const a = arcOf(p, el.r, el.deg, el.dir);
  const end = a.at(a.theta * el.r);
  return { x: end.x, z: end.z, h: p.h + a.sign * a.theta };
}

function straightOffsets(len: number, max = STRAIGHT_MAX): number[] {
  if (len < 4) return [];
  const offs: number[] = [];
  if (len >= 9) {
    const sh = Math.min(SHOULDER, len / 3);
    offs.push(sh);
    const inner = len - 2 * sh;
    const gaps = Math.max(1, Math.ceil(inner / max));
    for (let k = 1; k < gaps; k++) offs.push(sh + (inner * k) / gaps);
    offs.push(len - sh);
  } else {
    const gaps = Math.max(1, Math.ceil(len / max));
    for (let k = 1; k < gaps; k++) offs.push((len * k) / gaps);
  }
  return offs;
}

function arcOffsets(r: number, deg: number): number[] {
  const len = (r * deg * Math.PI) / 180;
  const steps = Math.max(2, Math.ceil(deg / ARC_MAX_DEG), Math.ceil(len / ARC_MAX_LEN));
  const stepLen = len / steps;
  const offs: number[] = [];
  const sh = len >= 7 ? Math.min(SHOULDER, len / 3) : 0;
  if (sh > 0) offs.push(sh);
  for (let k = 1; k < steps; k++) offs.push(stepLen * k);
  if (sh > 0) offs.push(len - sh);
  return offs
    .sort((a, b) => a - b)
    // Drop a uniform sample that lands right next to a shoulder point. Two
    // points a few centimetres apart make the spline's curvature spike there
    // (a fake "bump" that survived even a metres-wide smoother); keeping the
    // samples at least 1.2 m apart keeps the arc's curvature on its design R.
    .filter((o, i, arr) => i === 0 || o - arr[i - 1] > 1.2)
    .filter((o) => o > 0.35 && o < len - 0.35);
}

/**
 * Walk the elements and emit the sampled centreline. The straight lengths
 * are authored exactly (the polygon fillet computes them), so the walk must
 * land back on the start; a mismatch means a hand-authored spec is broken.
 */
export function buildTrack(elements: SpecElement[]): BuiltTrack {
  if (elements.length < 4) throw new Error('A spec needs at least four elements');

  let turn = 0;
  for (const el of elements) {
    if (el.t === 'arc') {
      if (!Number.isFinite(el.r) || el.r < 6.5) {
        throw new Error(`Corner "${el.name ?? '?'}" radius ${el.r} is below the slot-car floor (6.5 m)`);
      }
      if (!Number.isFinite(el.deg) || el.deg <= 0 || el.deg > 180) {
        throw new Error(`Corner "${el.name ?? '?'}" sweep ${el.deg}° is outside (0, 180]`);
      }
      turn += el.dir === 'L' ? el.deg : -el.deg;
    } else if (!Number.isFinite(el.len) || el.len < 0) {
      throw new Error(`Straight "${el.name ?? '?'}" has an invalid length ${el.len}`);
    }
  }

  // Total lap length is known up front.
  const length = elements.reduce(
    (total, el) => total + (el.t === 'straight' ? el.len : (el.r * el.deg * Math.PI) / 180),
    0,
  );

  // A big circuit's long straights would blow the map format's point cap at
  // the usual spacing. Points on a straight are collinear, so spacing them
  // out leaves the driven line unchanged; every layout that already fits
  // keeps exactly the points it always had.
  let walked: { points: Vec2[]; corners: CornerInfo[]; fractions: Record<string, number> } | null = null;
  for (const straightMax of [STRAIGHT_MAX, 16, 22, 30, 40]) {
    walked = walk(elements, length, straightMax);
    if (walked.points.length <= MAX_POINTS) break;
  }
  const { points, corners, fractions } = walked!;
  if (points.length < 4) throw new Error('Spec produced too few points');
  if (points.length > MAX_POINTS) {
    throw new Error(`Spec produced ${points.length} control points (format caps at 200)`);
  }
  return { points, length, corners, fractions, netTurn: turn };
}

/** Control points kept clear of the map format's 200-point cap. */
const MAX_POINTS = 195;

/** Final walk: sample points, arc-length windows and named marks. */
function walk(elements: SpecElement[], length: number, straightMax: number) {
  const points: Vec2[] = [{ x: 0, z: 0 }];
  const corners: CornerInfo[] = [];
  const fractions: Record<string, number> = {};
  let p: Pose = { x: 0, z: 0, h: 0 };
  let s = 0;
  for (const el of elements) {
    if (el.t === 'straight') {
      for (const off of straightOffsets(el.len, straightMax)) {
        points.push({ x: p.x + Math.cos(p.h) * off, z: p.z + Math.sin(p.h) * off });
      }
      for (const [name, at] of Object.entries(el.marks ?? {})) {
        if (!(at >= 0 && at <= 1)) throw new Error(`Mark ${name} is not a fraction of its straight`);
        fractions[name] = (s + at * el.len) / length;
      }
      p = { x: p.x + Math.cos(p.h) * el.len, z: p.z + Math.sin(p.h) * el.len, h: p.h };
      s += el.len;
    } else {
      const a = arcOf(p, el.r, el.deg, el.dir);
      const arcLen = a.theta * el.r;
      const from = s / length;
      const to = (s + arcLen) / length;
      // Adjacent arcs of the same radius and direction (a polygon straight
      // that filleted to zero length) are one corner to the driver.
      const prev = corners[corners.length - 1];
      if (prev && prev.dir === el.dir && prev.radius === el.r && Math.abs(prev.to - from) < 1e-9) {
        prev.to = to;
      } else {
        corners.push({ name: el.name ?? 'corner', from, to, radius: el.r, dir: el.dir });
      }
      for (const off of arcOffsets(el.r, el.deg)) points.push(a.at(off));
      const endPos = a.at(arcLen);
      p = { x: endPos.x, z: endPos.z, h: p.h + a.sign * a.theta };
      s += arcLen;
    }
    points.push({ x: p.x, z: p.z });
  }
  // The loop must close by construction; drop the duplicated start point.
  const last = points[points.length - 1];
  if (Math.hypot(last.x, last.z) > 0.05) {
    throw new Error(`Spec end does not meet its start (off by ${Math.hypot(last.x, last.z).toFixed(2)} m)`);
  }
  points.pop();
  return { points, corners, fractions };
}

/** Minimum distance, metres, between a lane change and a box-lane branch. */
export const PIT_SWITCH_CLEARANCE = 45;

/**
 * On a road of three or more lanes a two-way crossover is a guess: it sends
 * the car left or right depending on where it last went. There each X is
 * split into a one-way piece for each direction, this far apart (metres,
 * start to start), so the driver picks the side by picking the piece.
 */
export const SPLIT_SWITCH_GAP = 30;

/**
 * Spread lane-change points over the calm stretches of a lap: flat
 * curvature, clear of the start line and the box-lane branches. Keeps a
 * predictable rhythm so every circuit offers regular passing spots. Asks for
 * `count` points and settles for fewer only when a short, twisty lap really
 * has no more calm straights to put them on.
 */
export function pickLaneChanges(track: TrackModel, count = 9): LaneChangeZone[] {
  const L = track.length;
  const split = track.map.laneCount >= 3;
  // Box entry shares the lane-change button, so a switch right next to the
  // pit branch makes the driver guess which one a press will take. Keep
  // switches well clear of both box branches.
  const bad = (s: number): boolean =>
    Math.abs(track.signedDistance(s, 0)) < 14
    || Math.abs(track.signedDistance(s, track.pitEntryS)) < PIT_SWITCH_CLEARANCE
    || Math.abs(track.signedDistance(s, track.pitExitS)) < PIT_SWITCH_CLEARANCE;

  // Alternate two-way X spots with one-way ones.
  const pattern: (0 | 1 | -1)[] = [0, 1, 0, -1];
  // Where switches may go at all. On a short lap the box lane's keep-clear
  // zone can swallow two or three of the evenly spaced targets, which then
  // find no room on either side; aiming at even shares of this usable
  // stretch instead still spreads the points evenly over the road they can
  // actually use. Tried only when the plain lap-wide targets fail.
  const usable: number[] = [];
  for (let s = 0; s < L; s += 1) if (!bad(s)) usable.push(s);
  const schemes: ((k: number, want: number) => number)[] = [
    (k, want) => ((k + 0.5) / want) * L,
    (k, want) => usable[Math.min(usable.length - 1, Math.floor(((k + 0.5) / want) * usable.length))] ?? 0,
  ];
  for (let want = count; want >= 4; want--) {
    // Neighbouring switches need room for the branch itself plus a short
    // run-up, but no more than an even share of the lap.
    const spacing = Math.max(26, Math.min(L / 16, L / (want * 1.5)));
    for (const scheme of schemes) for (const limit of [0.008, 0.02, 0.045, 0.12]) {
      const calm = (c: number): boolean => Math.abs(track.curvatureAt(c)) <= limit && !bad(c);
      // Aim each switch at an even share of the lap and take the nearest
      // calm spot to that target, so the points spread round the whole lap
      // instead of bunching up on the first straights a greedy scan meets.
      // A split X occupies two spots, both of which must be calm.
      const taken: number[] = [];
      const picks: { s: number; x: boolean }[] = [];
      const step = L / 480;
      for (let k = 0; k < want; k++) {
        const x = split && pattern[k % pattern.length] === 0;
        const spots = (c: number): number[] => (x ? [c, track.wrapS(c + SPLIT_SWITCH_GAP)] : [c]);
        const target = scheme(k, want);
        for (let j = 0; j <= 240; j++) {
          const candidates = j === 0 ? [target] : [target + j * step, target - j * step];
          const s = candidates.map((c) => track.wrapS(c)).find((c) => spots(c).every((p) =>
            calm(p) && !taken.some((t) => Math.abs(track.signedDistance(t, p)) < spacing)));
          if (s !== undefined) { taken.push(...spots(s)); picks.push({ s, x }); break; }
        }
      }
      if (picks.length === want) {
        // Directions follow lap order: X, one way, X, the other way, ...
        // A split X keeps the spot it was checked for, so its second piece
        // is known to be calm too.
        picks.sort((p, q) => p.s - q.s);
        const zones: LaneChangeZone[] = [];
        let splits = 0;
        let oneWay = 0;
        picks.forEach((pick, i) => {
          if (pick.x) {
            // Alternate which side comes first, so neither direction is
            // always the late one.
            const first: 1 | -1 = splits++ % 2 === 0 ? 1 : -1;
            zones.push({ at: pick.s / L, dir: first });
            zones.push({ at: track.wrapS(pick.s + SPLIT_SWITCH_GAP) / L, dir: -first as 1 | -1 });
          } else if (split) {
            zones.push({ at: pick.s / L, dir: oneWay++ % 2 === 0 ? 1 : -1 });
          } else {
            zones.push({ at: pick.s / L, dir: pattern[i % pattern.length] });
          }
        });
        return zones.sort((p, q) => p.at - q.at);
      }
    }
  }
  return [{ at: 0.5, dir: 0 }];
}
