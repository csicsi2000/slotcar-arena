import { describe, expect, it } from 'vitest';
import type { MapDefinition, TrackPiece } from '../src/core/types';
import { validateMap } from '../src/track/MapFormat';
import {
  RADIUS_CLASSES, STARTER_PIT, chainGap, closeLoop, layoutPieces, piecesLaneChanges, piecesToMap, piecesToPoints,
  sanitizePieces, starterPieces,
} from '../src/track/Pieces';
import { checkTrack } from '../src/track/TrackCheck';
import { planBridges } from '../src/track/Crossings';
import { TrackModel } from '../src/track/TrackModel';

function baseMap(): MapDefinition {
  return {
    format: 'slotcar-map', version: 1, id: 'piece_test', name: 'Piece Test', author: 'tests',
    theme: 'day', width: 7.6, laneCount: 2, points: [], pit: { ...STARTER_PIT },
  };
}

/**
 * An L-shaped layout with five left 90° corners and one right-hander. The
 * straights are deliberately a little off so the close-loop helper has
 * something to do.
 */
function lShape(): TrackPiece[] {
  return [
    { kind: 'straight', length: 30 },
    { kind: 'straight', length: 20, laneChange: 0 },
    { kind: 'curve', radius: 2, angle: 90 },
    { kind: 'straight', length: 30 },
    { kind: 'curve', radius: 2, angle: 90 },
    { kind: 'straight', length: 20 },
    { kind: 'curve', radius: 3, angle: -90 },
    { kind: 'straight', length: 20, laneChange: 1 },
    { kind: 'curve', radius: 2, angle: 90 },
    { kind: 'straight', length: 10 },
    { kind: 'curve', radius: 2, angle: 90 },
    { kind: 'straight', length: 30 },
    { kind: 'straight', length: 30 },
    { kind: 'straight', length: 30 },
    { kind: 'curve', radius: 2, angle: 90 },
    { kind: 'straight', length: 30 },
  ];
}

describe('piece geometry', () => {
  it('places a left curve towards -Z (anticlockwise on the editor canvas)', () => {
    const { end } = layoutPieces([{ kind: 'curve', radius: 1, angle: 90 }]);
    const r = RADIUS_CLASSES[1];
    expect(end.x).toBeCloseTo(r, 6);
    expect(end.z).toBeCloseTo(-r, 6);
    expect(end.h).toBeCloseTo(-Math.PI / 2, 6);
  });

  it('the starter oval is closed and raceable', () => {
    const pieces = starterPieces();
    expect(chainGap(pieces).closed).toBe(true);
    const map = piecesToMap(baseMap(), pieces);
    const issues = checkTrack(map);
    expect(issues.errors).toEqual([]);
    expect(issues.warnings).toEqual([]);
    expect(map.laneChanges).toHaveLength(2);
    expect(map.pieces).toEqual(pieces);
  });

  it('turns a closed sample layout into a valid track with one clean radius per curve', () => {
    const res = closeLoop(lShape());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const closed = res.pieces;
    expect(chainGap(closed).closed).toBe(true);
    const map = piecesToMap(baseMap(), closed);
    const valid = validateMap(map);
    expect(valid.ok).toBe(true);
    expect(valid.map!.pieces).toEqual(map.pieces);
    const issues = checkTrack(map);
    expect(issues.errors).toEqual([]);
    const track = new TrackModel(map);
    expect(Math.abs(track.length - layoutPieces(closed).length)).toBeLessThan(1);
    // The tightest curvature is the class-2 radius, not a spline spike.
    let maxK = 0;
    for (const s of track.samples) maxK = Math.max(maxK, Math.abs(s.curvature));
    expect(1 / maxK).toBeGreaterThan(RADIUS_CLASSES[2] * 0.9);
    // Lane changes come from the two lane-change pieces, in lap order.
    expect(map.laneChanges!.map((z) => z.dir)).toEqual([0, 1]);
    expect(map.laneChanges![0].at * track.length).toBeCloseTo(closed[0].length! + 10, 0);
  });

  it('is deterministic', () => {
    expect(piecesToPoints(starterPieces())).toEqual(piecesToPoints(starterPieces()));
  });

  it('refuses to convert an open chain', () => {
    expect(() => piecesToPoints(starterPieces().slice(0, 6))).toThrow(/not closed/);
  });

  it('lane changes sit in the middle of their piece', () => {
    const zones = piecesLaneChanges(starterPieces());
    const L = layoutPieces(starterPieces()).length;
    expect(zones[0].at).toBeCloseTo(40 / L, 4);
  });
});

describe('piece figure-eight', () => {
  it('closes, crosses itself once and gets a bridge', () => {
    const C = (radius: number, angle: number): TrackPiece => ({ kind: 'curve', radius, angle });
    const S = (length: number): TrackPiece => ({ kind: 'straight', length });
    const pieces: TrackPiece[] = [
      S(30), { kind: 'straight', length: 20, laneChange: 0 }, S(30), C(2, 90), S(20), C(2, 90), S(20), C(2, 90),
      S(30), S(30), C(2, -90), S(20), C(2, -90), S(20), C(2, -90),
    ];
    expect(chainGap(pieces).totalTurn).toBe(0);
    const res = closeLoop(pieces);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // The lane-change piece keeps its set length.
    expect(res.pieces[1].length).toBe(20);
    let map = piecesToMap({ ...baseMap(), pit: { start: 0.3, end: 0.45 } }, res.pieces);
    const track = new TrackModel(map);
    expect(track.crossings).toHaveLength(1);
    const modes = track.crossings.map(() => 'bridge' as const);
    const plan = planBridges(track, modes, 5);
    expect(plan.conflicts).toEqual([]);
    map = { ...map, crossings: modes, elevations: plan.elevations };
    expect(checkTrack(map).errors).toEqual([]);
  });
});

describe('close-loop helper', () => {
  it('adds the missing final straight', () => {
    const pieces = starterPieces().slice(1); // drop the first 30 m straight
    expect(chainGap(pieces).closed).toBe(false);
    const res = closeLoop(pieces);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(chainGap(res.pieces).closed).toBe(true);
    expect(res.pieces[res.pieces.length - 1]).toEqual({ kind: 'straight', length: 30 });
  });

  it('shortens a straight when the chain overshoots its start', () => {
    const pieces = starterPieces().filter((_, i) => i !== 7); // drop the back 30 m straight
    const res = closeLoop(pieces);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(chainGap(res.pieces).closed).toBe(true);
    // Exactly one straight changed, by 10 m.
    const changed = res.pieces.filter((p, i) => p.length !== pieces[i].length);
    expect(changed).toHaveLength(1);
  });

  it('stretches straights to close a sideways gap, and says when it cannot', () => {
    // An oval with one R4 end and one R3 end: the gap is sideways and every
    // straight runs parallel to it — nothing can be stretched to close it.
    const oval = starterPieces();
    oval[3] = { kind: 'curve', radius: 4, angle: -90 };
    oval[4] = { kind: 'curve', radius: 4, angle: -90 };
    expect(chainGap(oval).closed).toBe(false);
    const bad = closeLoop(oval);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/stretching straights/);

    // The L shape has straights both ways, so a diagonal gap can be closed.
    const res = closeLoop(lShape());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(chainGap(res.pieces).closed).toBe(true);
      expect(res.pieces.every((p) => p.kind !== 'straight' || p.length! >= 2)).toBe(true);
    }
  });

  it('reports a heading that does not add up to a full lap', () => {
    const res = closeLoop(starterPieces().slice(0, 9));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/-270°.*90° of right/);
  });
});

describe('map format: pieces and banking', () => {
  it('keeps well-formed pieces and drops malformed ones', () => {
    const map = piecesToMap(baseMap(), starterPieces());
    expect(validateMap(map).map!.pieces).toEqual(starterPieces());
    const bad = { ...map, pieces: [{ kind: 'curve', radius: 9, angle: 90 }] };
    expect(validateMap(bad).ok).toBe(true);
    expect(validateMap(bad).map!.pieces).toBeUndefined();
    expect(sanitizePieces('nope')).toBeNull();
  });

  it('clamps banking to 0–30 and omits flat', () => {
    const map = piecesToMap(baseMap(), starterPieces());
    expect(validateMap({ ...map, banking: 12 }).map!.banking).toBe(12);
    expect(validateMap({ ...map, banking: 99 }).map!.banking).toBe(30);
    expect(validateMap({ ...map, banking: 0 }).map!.banking).toBeUndefined();
    expect(validateMap({ ...map, banking: 'x' }).map!.banking).toBeUndefined();
    expect('banking' in validateMap({ ...map, banking: -5 }).map!).toBe(false);
  });
});
