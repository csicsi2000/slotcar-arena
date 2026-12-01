import { describe, expect, it } from 'vitest';
import type { MapDefinition } from '../src/core/types';
import { findCrossings, planBridges } from '../src/track/Crossings';
import { TrackModel } from '../src/track/TrackModel';
import { testMap } from './helpers';

/**
 * A three-strand pretzel: the loop dives through the middle of the table
 * three times — once leftwards along the x-axis, once climbing to the upper
 * right, once diving to the lower right — so every pair of strands crosses
 * the other two within a few metres of the origin. This is the shape a
 * "triple overlap" has to plan as a real multi-level bridge.
 */
function pretzel(): MapDefinition {
  const map = testMap();
  map.width = 6.4;
  map.points = [
    { x: 80, z: 0 }, { x: 0, z: 0 }, { x: -80, z: 0 },
    { x: -40, z: 70 }, { x: -1, z: -1 }, { x: 40, z: -70 },
    { x: -40, z: -70 }, { x: 1, z: -1 }, { x: 40, z: 70 },
  ];
  // Along the quiet upper-left link, clear of every other pass (the box lane
  // must not run through the strands that dive through the middle).
  map.pit = { start: 0.25, end: 0.33 };
  return map;
}

describe('multi-level bridges', () => {
  it('keeps all three crossings of a triple overlap (they are distinct pairs)', () => {
    const track = new TrackModel(pretzel());
    const crossings = findCrossings(track);
    expect(crossings.length).toBe(3);
    // Every pair of strands meets exactly once, near the middle of the table.
    for (const c of crossings) expect(Math.hypot(c.pos.x, c.pos.z)).toBeLessThan(15);
  });

  it('stacks the levels so every pass clears the one below it', () => {
    const map = pretzel();
    const track = new TrackModel(map);
    const crossings = findCrossings(track);
    const modes = crossings.map(() => 'bridge' as const);
    const plan = planBridges(track, modes, 5);
    expect(plan.conflicts).toEqual([]);
    expect(plan.raised.every((r) => r !== null)).toBe(true);

    const bridged = new TrackModel({ ...map, crossings: modes, elevations: plan.elevations });
    expect(bridged.crossings.length).toBe(3);
    // Every crossing opened up to a full level of clearance...
    for (const c of bridged.crossings) {
      expect(Math.abs(bridged.heightAtS(c.sA) - bridged.heightAtS(c.sB))).toBeGreaterThanOrEqual(4);
    }
    // ...and at least one pass had to climb a *second* level over an
    // already-raised one: 0 / 5 / 10 rather than three flats.
    const heights = bridged.crossings.flatMap((c) => [bridged.heightAtS(c.sA), bridged.heightAtS(c.sB)]);
    expect(Math.max(...heights)).toBeGreaterThanOrEqual(9.5);
    expect(Math.min(...heights)).toBeLessThanOrEqual(0.5);
  });

  it('still bridges a plain figure-eight as a single level', () => {
    const map = testMap();
    map.points = [
      { x: -60, z: -40 }, { x: 0, z: 0 }, { x: 60, z: 40 }, { x: 80, z: 0 },
      { x: 60, z: -40 }, { x: 0, z: 0.5 }, { x: -60, z: 40 }, { x: -80, z: 0 },
    ];
    map.pit = { start: 0.9, end: 0.95 };
    const track = new TrackModel(map);
    const plan = planBridges(track, ['bridge'], 5);
    expect(plan.conflicts).toEqual([]);
    const bridged = new TrackModel({ ...map, elevations: plan.elevations });
    const c = bridged.crossings[0];
    expect(Math.abs(bridged.heightAtS(c.sA) - bridged.heightAtS(c.sB))).toBeCloseTo(5, 1);
    expect(bridged.nearFlatCrossing(c.sA)).toBe(false);
  });

  it('leaves every crossing flat when asked to', () => {
    const track = new TrackModel(pretzel());
    const plan = planBridges(track, ['flat', 'flat', 'flat'], 5);
    expect(plan.elevations.length).toBe(0);
    expect(track.nearFlatCrossing(track.crossings[0].sA)).toBe(true);
  });
});
