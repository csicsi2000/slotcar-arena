import { describe, expect, it } from 'vitest';
import type { MapDefinition } from '../src/core/types';
import { uid } from '../src/core/types';
import { checkTrack } from '../src/track/TrackCheck';
import { planBridges } from '../src/track/Crossings';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { testMap } from './helpers';

/** The pretzel of crossings.test.ts: three strands through the middle. */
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

describe('track usability check', () => {
  it('accepts a sensible oval without errors or warnings', () => {
    const issues = checkTrack(testMap());
    expect(issues.errors).toEqual([]);
    expect(issues.warnings).toEqual([]);
  });

  it('reports every built-in circuit as raceable', () => {
    for (const map of BUILTIN_MAPS) {
      const issues = checkTrack(map);
      expect(issues.errors, map.name).toEqual([]);
    }
  });

  it('rejects the format errors of a broken map object', () => {
    const issues = checkTrack({ ...testMap(), points: [{ x: 1, z: 2 }] });
    expect(issues.errors.length).toBeGreaterThan(0);
    expect(issues.warnings).toEqual([]);
  });

  it('flags an unbuilt triple overlap as sections on the same level', () => {
    // Same geometry as the multi-level test, but with the bridges switched
    // off: three passes lie on top of each other at table height.
    const map = pretzel();
    const flat = new TrackModel(map);
    map.crossings = flat.crossings.map(() => 'flat');
    const issues = checkTrack(map);
    expect(issues.errors).toContain('Two sections of the track overlap on the same level — bridge them or move them apart');
  });

  it('accepts the triple overlap once bridges stack the levels', () => {
    const map = pretzel();
    const track = new TrackModel(map);
    const modes = track.crossings.map(() => 'bridge' as const);
    const plan = planBridges(track, modes, 5);
    const bridged: MapDefinition = { ...map, crossings: modes, elevations: plan.elevations };
    const issues = checkTrack(bridged);
    expect(issues.errors).toEqual([]);
  });

  it('flags an impossibly tight corner', () => {
    const map = testMap();
    // A needle: the spline has to turn around inside a couple of metres.
    map.points = [
      { x: -50, z: 0 }, { x: 0, z: 0 }, { x: 2, z: 3 }, { x: 4, z: 0 },
      { x: 50, z: 0 }, { x: 0, z: -40 },
    ];
    const issues = checkTrack(map);
    expect(issues.errors.join(' ')).toMatch(/impossibly tight|too short|overlap/i);
  });

  it('flags a lap with no room to race', () => {
    const map: MapDefinition = {
      format: 'slotcar-map', version: 1, id: uid('custom_'), name: 'Tiny', author: 't',
      theme: 'day', width: 6.4, laneCount: 2,
      pit: { start: 0.1, end: 0.4 },
      points: [
        { x: -6, z: -4 }, { x: 6, z: -4 }, { x: 6, z: 4 }, { x: -6, z: 4 },
      ],
    };
    const issues = checkTrack(map);
    expect(issues.errors.join(' ')).toMatch(/too short/i);
  });

  it('carries the spline failure through as an error', () => {
    // Zero perimeter: the spline cannot produce a usable centreline at all.
    const issues = checkTrack({ ...testMap(), points: Array.from({ length: 5 }, () => ({ x: 3, z: 3 })) });
    expect(issues.errors.length).toBeGreaterThan(0);
  });
});
