import type { LaneChangeZone, MapDefinition, TrackPiece, Vec2 } from '../core/types';

/**
 * Geometry of piece-built tracks — the Carrera-style set the track editor's
 * "Set pieces" mode snaps together. A track is a chain of straights and
 * constant-radius curves that starts at the origin heading along +X; the
 * start/finish line is the start of the first piece.
 *
 * Conventions:
 *  - Heading `h` is in radians, 0 = +X, π/2 = +Z (the editor canvas draws +Z
 *    downwards, exactly like the overview camera).
 *  - A curve's `angle` is in degrees, positive = LEFT. Seen from above with Y
 *    up, a car heading +X has +Z on its right, so a left turn makes the
 *    heading decrease (anticlockwise on the editor canvas).
 *  - A curve's `radius` is a radius CLASS 1 (tight) … 4 (sweeping), mapped
 *    to metres by RADIUS_CLASSES. Neighbouring classes differ by about one
 *    track width, so concentric curves nest like a real set.
 *
 * Converting to the map format samples the chain exactly the way the
 * built-in circuits are sampled (TrackBuilder): dense on the arcs, with
 * "shoulder" points near every straight↔arc join, so the closed centripetal
 * Catmull–Rom the game builds hugs one clean constant radius per curve.
 */

/** Metres per radius class. The tightest is the built-in circuits' tightest. */
export const RADIUS_CLASSES: Readonly<Record<number, number>> = { 1: 14, 2: 20, 3: 26, 4: 32 };
/** Straight lengths offered by the palette, in metres. */
export const STRAIGHT_LENGTHS = [5, 10, 20, 30] as const;
/** Curve sweeps offered by the palette, in degrees. */
export const CURVE_ANGLES = [22.5, 45, 90] as const;
/** Length of a lane-change straight, in metres. */
export const LANE_CHANGE_LENGTH = 20;
/** A chain counts as closed when its end meets its start this well. */
export const CLOSE_GAP = 0.5;
export const CLOSE_HEADING_DEG = 1;
/** The map format caps control points at 200. */
const MAX_POINTS = 195;
const MAX_PIECES = 400;

export interface Pose {
  x: number;
  z: number;
  /** Heading in radians; 0 = +X, π/2 = +Z. */
  h: number;
}

export interface PlacedPiece {
  piece: TrackPiece;
  index: number;
  start: Pose;
  end: Pose;
  /** Arc length at the start of the piece, metres from the start line. */
  s0: number;
  /** Driven length of the piece in metres. */
  length: number;
  /** Curves only: radius in metres, turn sign (+1 = heading increases, i.e. right). */
  radiusM?: number;
  sign?: 1 | -1;
  center?: Vec2;
}

export interface PieceLayout {
  placed: PlacedPiece[];
  end: Pose;
  /** Total driven length of the chain, metres. */
  length: number;
  /** Signed total turn in degrees, positive = left. */
  totalTurn: number;
}

export interface ChainGap {
  /** Distance from the chain's end to its start, metres. */
  gap: number;
  /** Heading mismatch at the join, degrees in (-180, 180]. */
  headingError: number;
  totalTurn: number;
  closed: boolean;
}

const DEG = Math.PI / 180;

function wrapDeg(a: number): number {
  let v = ((a + 180) % 360 + 360) % 360 - 180;
  if (v === -180) v = 180;
  return v;
}

export function isValidPiece(p: unknown): p is TrackPiece {
  if (!p || typeof p !== 'object') return false;
  const piece = p as TrackPiece;
  if (piece.laneChange !== undefined && ![-1, 0, 1].includes(piece.laneChange)) return false;
  if (piece.kind === 'straight') {
    return typeof piece.length === 'number' && Number.isFinite(piece.length)
      && piece.length > 0 && piece.length <= 500;
  }
  if (piece.kind === 'curve') {
    return typeof piece.radius === 'number' && RADIUS_CLASSES[piece.radius] !== undefined
      && typeof piece.angle === 'number' && Number.isFinite(piece.angle)
      && piece.angle !== 0 && Math.abs(piece.angle) <= 180
      && piece.laneChange === undefined;
  }
  return false;
}

/** Loose shape check of a stored piece list; null when it is unusable. */
export function sanitizePieces(input: unknown): TrackPiece[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_PIECES) return null;
  if (!input.every(isValidPiece)) return null;
  return input.map((p: TrackPiece) => {
    const out: TrackPiece = { kind: p.kind };
    if (p.kind === 'straight') out.length = p.length;
    else { out.radius = p.radius; out.angle = p.angle; }
    if (p.laneChange !== undefined) out.laneChange = p.laneChange;
    return out;
  });
}

export function pieceRadius(piece: TrackPiece): number {
  return RADIUS_CLASSES[piece.radius ?? 1] ?? RADIUS_CLASSES[1];
}

export function pieceLength(piece: TrackPiece): number {
  if (piece.kind === 'straight') return piece.length ?? 0;
  return pieceRadius(piece) * Math.abs(piece.angle ?? 0) * DEG;
}

/** Position on a placed piece at arc-length offset `off` (0..length). */
export function poseOnPiece(pp: PlacedPiece, off: number): Pose {
  const { start } = pp;
  if (pp.piece.kind === 'straight' || !pp.center || !pp.radiusM || !pp.sign) {
    return { x: start.x + Math.cos(start.h) * off, z: start.z + Math.sin(start.h) * off, h: start.h };
  }
  const phi = (off / pp.radiusM) * pp.sign;
  const vx = start.x - pp.center.x;
  const vz = start.z - pp.center.z;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return { x: pp.center.x + vx * c - vz * s, z: pp.center.z + vx * s + vz * c, h: start.h + phi };
}

/** Place every piece of the chain, starting at the origin heading +X. */
export function layoutPieces(pieces: TrackPiece[]): PieceLayout {
  const placed: PlacedPiece[] = [];
  let pose: Pose = { x: 0, z: 0, h: 0 };
  let s = 0;
  let totalTurn = 0;
  pieces.forEach((piece, index) => {
    const length = pieceLength(piece);
    let pp: PlacedPiece;
    if (piece.kind === 'curve') {
      const r = pieceRadius(piece);
      // Positive angle = left = heading decreases.
      const sign: 1 | -1 = (piece.angle ?? 0) > 0 ? -1 : 1;
      const center = { x: pose.x - Math.sin(pose.h) * sign * r, z: pose.z + Math.cos(pose.h) * sign * r };
      pp = { piece, index, start: pose, end: pose, s0: s, length, radiusM: r, sign, center };
      totalTurn += piece.angle ?? 0;
    } else {
      pp = { piece, index, start: pose, end: pose, s0: s, length };
    }
    pp.end = poseOnPiece(pp, length);
    placed.push(pp);
    pose = pp.end;
    s += length;
  });
  return { placed, end: pose, length: s, totalTurn };
}

export function chainGap(pieces: TrackPiece[]): ChainGap {
  const layout = layoutPieces(pieces);
  const gap = Math.hypot(layout.end.x, layout.end.z);
  const headingError = wrapDeg(-layout.totalTurn);
  return {
    gap,
    headingError,
    totalTurn: layout.totalTurn,
    closed: pieces.length >= 3 && gap <= CLOSE_GAP && Math.abs(headingError) <= CLOSE_HEADING_DEG,
  };
}

/** Points along every piece for drawing (not for the map: see piecesToPoints). */
export function piecePolyline(pp: PlacedPiece, step = 2): Vec2[] {
  const n = Math.max(1, Math.ceil(pp.length / step));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const p = poseOnPiece(pp, (pp.length * i) / n);
    out.push({ x: p.x, z: p.z });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sampling into map control points (mirrors TrackBuilder's sampler).

const SHOULDER = 2.6;

function straightOffsets(len: number, maxGap: number): number[] {
  if (len < 4) return [];
  const offs: number[] = [];
  if (len >= 9) {
    const sh = Math.min(SHOULDER, len / 3);
    offs.push(sh);
    const inner = len - 2 * sh;
    const gaps = Math.max(1, Math.ceil(inner / maxGap));
    for (let k = 1; k < gaps; k++) offs.push(sh + (inner * k) / gaps);
    offs.push(len - sh);
  } else {
    const gaps = Math.max(1, Math.ceil(len / maxGap));
    for (let k = 1; k < gaps; k++) offs.push((len * k) / gaps);
  }
  return offs;
}

function arcOffsets(len: number, deg: number, maxDeg: number, maxLen: number): number[] {
  const steps = Math.max(2, Math.ceil(deg / maxDeg), Math.ceil(len / maxLen));
  const stepLen = len / steps;
  const offs: number[] = [];
  const sh = len >= 7 ? Math.min(SHOULDER, len / 3) : 0;
  if (sh > 0) offs.push(sh);
  for (let k = 1; k < steps; k++) offs.push(stepLen * k);
  if (sh > 0) offs.push(len - sh);
  return offs
    .sort((a, b) => a - b)
    .filter((o, i, arr) => i === 0 || o - arr[i - 1] > 1.2)
    .filter((o) => o > 0.35 && o < len - 0.35);
}

/**
 * Merge neighbouring pieces that are one element to the driver: straights in
 * a row, and curves of the same radius turning the same way (two 45° pieces
 * are one 90° corner — sampling them as one keeps the arc perfectly round).
 */
function mergedRuns(placed: PlacedPiece[]): PlacedPiece[] {
  const runs: PlacedPiece[] = [];
  for (const pp of placed) {
    const prev = runs[runs.length - 1];
    const same = prev && prev.piece.kind === pp.piece.kind
      && (pp.piece.kind === 'straight'
        || (prev.radiusM === pp.radiusM && prev.sign === pp.sign));
    if (same) {
      const merged: PlacedPiece = { ...prev, length: prev.length + pp.length, end: pp.end };
      if (pp.piece.kind === 'curve') {
        merged.piece = { ...prev.piece, angle: (prev.piece.angle ?? 0) + (pp.piece.angle ?? 0) };
      }
      runs[runs.length - 1] = merged;
    } else {
      runs.push(pp);
    }
  }
  return runs;
}

/**
 * Sample a closed piece chain into map control points. Throws if the chain
 * is not closed (see chainGap / closeLoop). Any tiny residual gap is spread
 * evenly over the lap so the spline closes without a kink. Deterministic:
 * the same pieces always give the same points (ShareLink relies on this).
 */
export function piecesToPoints(pieces: TrackPiece[]): Vec2[] {
  if (!pieces.every(isValidPiece)) throw new Error('The piece list contains an invalid piece');
  const gap = chainGap(pieces);
  if (!gap.closed) {
    throw new Error(`The track is not closed (gap ${gap.gap.toFixed(1)} m, heading off by ${gap.headingError.toFixed(1)}°)`);
  }
  const layout = layoutPieces(pieces);
  const runs = mergedRuns(layout.placed);
  for (let stretch = 1; stretch < 8; stretch *= 1.25) {
    const pts: { p: Vec2; s: number }[] = [{ p: { x: 0, z: 0 }, s: 0 }];
    for (const run of runs) {
      const offs = run.piece.kind === 'straight'
        ? straightOffsets(run.length, 11 * stretch)
        : arcOffsets(run.length, Math.abs(run.piece.angle ?? 0), 18 * stretch, 11 * stretch);
      for (const off of offs) {
        const p = poseOnPiece(run, off);
        pts.push({ p: { x: p.x, z: p.z }, s: run.s0 + off });
      }
      pts.push({ p: { x: run.end.x, z: run.end.z }, s: run.s0 + run.length });
    }
    pts.pop(); // the closing point duplicates the start
    if (pts.length > MAX_POINTS) continue;
    const L = layout.length;
    const ex = layout.end.x;
    const ez = layout.end.z;
    return pts.map(({ p, s }) => ({
      x: round(p.x - (ex * s) / L),
      z: round(p.z - (ez * s) / L),
    }));
  }
  throw new Error('The track has too many pieces to save');
}

function round(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

/** Lane-change zones (lap fractions) from the lane-change pieces. */
export function piecesLaneChanges(pieces: TrackPiece[]): LaneChangeZone[] {
  const layout = layoutPieces(pieces);
  if (layout.length <= 0) return [];
  return layout.placed
    .filter((pp) => pp.piece.kind === 'straight' && pp.piece.laneChange !== undefined)
    .map((pp) => ({ at: round((pp.s0 + pp.length / 2) / layout.length), dir: pp.piece.laneChange! }));
}

/**
 * A copy of `base` rebuilt from `pieces`: points, lane changes and the
 * stored piece list. Throws if the chain is not closed.
 */
export function piecesToMap(base: MapDefinition, pieces: TrackPiece[]): MapDefinition {
  const clean = sanitizePieces(pieces);
  if (!clean) throw new Error('The piece list is empty or invalid');
  return {
    ...base,
    points: piecesToPoints(clean),
    laneChanges: piecesLaneChanges(clean),
    pieces: clean,
  };
}

export type CloseResult =
  | { ok: true; pieces: TrackPiece[]; note: string }
  | { ok: false; reason: string };

/** Largest gap the close-loop helper is willing to bridge, metres. */
const MAX_CLOSE_GAP = 40;
const MIN_STRAIGHT = 2;

/**
 * Close a nearly-closed chain. The heading must already turn a whole number
 * of laps (curves cannot be stretched); the remaining position gap is closed
 * by appending a final straight when that alone lines up, otherwise by
 * lengthening/shortening the existing straights as little as possible
 * (least-squares). Returns the new piece list, or why it cannot be done.
 */
export function closeLoop(pieces: TrackPiece[]): CloseResult {
  if (pieces.length < 3) return { ok: false, reason: 'Lay down a few more pieces first' };
  const g = chainGap(pieces);
  if (g.closed) return { ok: true, pieces: pieces.map((p) => ({ ...p })), note: 'The track is already closed' };
  if (Math.abs(g.headingError) > CLOSE_HEADING_DEG) {
    const need = g.headingError;
    return {
      ok: false,
      reason: `The curves turn ${fmt(g.totalTurn)}° in total — a closed lap needs a multiple of 360°. `
        + `Add ${fmt(Math.abs(need))}° of ${need > 0 ? 'left' : 'right'} curve, or ${fmt(360 - Math.abs(need))}° of ${need > 0 ? 'right' : 'left'} curve`,
    };
  }
  if (g.gap > MAX_CLOSE_GAP) {
    return { ok: false, reason: `The gap is ${g.gap.toFixed(1)} m — bring the end within ${MAX_CLOSE_GAP} m of the start first` };
  }
  const layout = layoutPieces(pieces);
  const end = layout.end;
  const dx = -end.x;
  const dz = -end.z;
  const fx = Math.cos(end.h);
  const fz = Math.sin(end.h);
  const along = dx * fx + dz * fz;
  const lateral = -dx * fz + dz * fx;

  // 1. A straight on the end lines up on its own.
  if (Math.abs(lateral) <= 0.05 && along > 0) {
    return {
      ok: true,
      pieces: [...pieces.map((p) => ({ ...p })), { kind: 'straight', length: round2(along) }],
      note: `Added a ${along.toFixed(1)} m straight`,
    };
  }

  // 2. Stretch the straights: find length changes δ (least-norm) with
  //    Σ δ_i·u_i = gap, u_i the direction of straight i, plus an optional
  //    new final straight that may only grow.
  type Col = { index: number; ux: number; uz: number; len: number };
  const cols: Col[] = layout.placed
    // Lane-change straights are fixed-length set pieces: leave them alone.
    .filter((pp) => pp.piece.kind === 'straight' && pp.piece.laneChange === undefined)
    .map((pp) => ({ index: pp.index, ux: Math.cos(pp.start.h), uz: Math.sin(pp.start.h), len: pp.length }));
  const appended: Col = { index: -1, ux: fx, uz: fz, len: 0 };
  const solve = (set: Col[]): number[] | null => {
    // δ = Uᵀ (U Uᵀ)⁻¹ d with U the 2×n matrix of directions.
    let a = 0, b = 0, c = 0;
    for (const col of set) { a += col.ux * col.ux; b += col.ux * col.uz; c += col.uz * col.uz; }
    const det = a * c - b * b;
    if (set.length === 0) return null;
    if (Math.abs(det) < 1e-6) {
      // Every straight is parallel: only a gap along that line can close.
      const e = set[0];
      if (Math.abs(e.ux * dz - e.uz * dx) > 0.05 || a < 1e-9) return null;
      const along = (e.ux * dx + e.uz * dz) / a;
      return set.map((col) => (col.ux * e.ux + col.uz * e.uz) * along);
    }
    const yx = (c * dx - b * dz) / det;
    const yz = (a * dz - b * dx) / det;
    return set.map((col) => col.ux * yx + col.uz * yz);
  };
  const attempt = (set: Col[]): { pieces: TrackPiece[]; cost: number; note: string } | null => {
    const delta = solve(set);
    if (!delta) return null;
    const okLengths = set.every((col, i) =>
      col.index === -1 ? delta[i] >= -1e-6 : col.len + delta[i] >= MIN_STRAIGHT);
    if (!okLengths) return null;
    const next = pieces.map((p) => ({ ...p }));
    let changed = 0;
    let cost = 0;
    set.forEach((col, i) => {
      cost += Math.abs(delta[i]);
      if (col.index >= 0 && Math.abs(delta[i]) > 1e-4) {
        next[col.index].length = round2(col.len + delta[i]);
        changed++;
      }
    });
    const extra = set.findIndex((col) => col.index === -1);
    const added = extra >= 0 && delta[extra] > 0.05;
    if (added) next.push({ kind: 'straight', length: round2(delta[extra]) });
    if (!chainGap(next).closed) return null;
    const parts: string[] = [];
    if (changed) parts.push(`${changed === 1 ? 'Stretched' : 'Adjusted'} ${changed} straight${changed === 1 ? '' : 's'}`);
    if (added) parts.push(`${changed ? 'added' : 'Added'} a ${delta[extra].toFixed(1)} m straight`);
    return { pieces: next, cost, note: parts.join(' and ') || 'Closed the track' };
  };
  // Prefer touching as few straights as possible: one, then the cheapest
  // pair, then spread the change over all of them (least-squares).
  const pool = [...cols].reverse().concat(appended);
  const pick = (sets: Col[][]) => {
    let best: ReturnType<typeof attempt> = null;
    for (const set of sets) {
      const res = attempt(set);
      if (res && (!best || res.cost < best.cost - 1e-6)) best = res;
    }
    return best;
  };
  const pairs: Col[][] = [];
  for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) pairs.push([pool[i], pool[j]]);
  const found = pick(pool.map((c) => [c])) ?? pick(pairs) ?? pick([[...cols, appended], cols]);
  if (found) return { ok: true, pieces: found.pieces, note: found.note };
  return {
    ok: false,
    reason: `Cannot close the ${g.gap.toFixed(1)} m gap by stretching straights — the straights all run the same way or would get too short. Move the end closer by hand`,
  };
}

function round2(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function fmt(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/**
 * A closed starter layout: a clockwise oval (on the editor canvas) with a
 * lane change on each straight. Clockwise keeps the box lane, which runs on
 * the driver's left, on the outside. The first straight is 80 m long, room
 * for the box lane of STARTER_PIT.
 */
export const STARTER_PIT = { start: 0.01, end: 0.23 };

export function starterPieces(): TrackPiece[] {
  return [
    { kind: 'straight', length: 30 },
    { kind: 'straight', length: LANE_CHANGE_LENGTH, laneChange: 0 },
    { kind: 'straight', length: 30 },
    { kind: 'curve', radius: 3, angle: -90 },
    { kind: 'curve', radius: 3, angle: -90 },
    { kind: 'straight', length: 30 },
    { kind: 'straight', length: LANE_CHANGE_LENGTH, laneChange: 1 },
    { kind: 'straight', length: 30 },
    { kind: 'curve', radius: 3, angle: -90 },
    { kind: 'curve', radius: 3, angle: -90 },
  ];
}
