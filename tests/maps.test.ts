import { describe, expect, it } from 'vitest';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { validateMap } from '../src/track/MapFormat';
import { findCrossings, planBridges } from '../src/track/Crossings';
import { PIT_BRANCH_LENGTH, SAFETY_LANE_LENGTH, TrackModel } from '../src/track/TrackModel';
import { testMap } from './helpers';

/** Distance from p to the nearest centreline sample further than `skip` metres (arc) from s. */
function clearance(track: TrackModel, s: number, lateral: number, skip: number): number {
  const p = track.pointAt(s, lateral);
  let best = Infinity;
  for (const sample of track.samples) {
    if (Math.abs(track.signedDistance(s, sample.s)) < skip) continue;
    best = Math.min(best, Math.hypot(sample.pos.x - p.x, sample.pos.z - p.z));
  }
  return best;
}

describe('built-in circuits', () => {
  for (const map of BUILTIN_MAPS) {
    describe(map.name, () => {
      const track = new TrackModel(map);

      it('is a valid map', () => {
        expect(validateMap(map).ok).toBe(true);
      });

      it('has no corner tighter than a slot-car hairpin', () => {
        const maxK = Math.max(...track.samples.map((s) => Math.abs(s.curvature)));
        expect(1 / maxK).toBeGreaterThan(6.5);
      });

      it('keeps the box lane and the safety-car lane clear of other parts of the track', () => {
        const half = map.width / 2;
        const pitLen = track.forwardDistance(track.pitEntryS, track.pitExitS) + PIT_BRANCH_LENGTH;
        for (let d = 0; d <= pitLen; d += 2) {
          const s = track.wrapS(track.pitEntryS + d);
          expect(clearance(track, s, track.pitOffset + 1.5, 40)).toBeGreaterThan(half + 1);
        }
        for (let d = 0; d <= SAFETY_LANE_LENGTH; d += 2) {
          const s = track.wrapS(track.safetyLaneStartS + d);
          expect(clearance(track, s, track.safetyLaneLateral(s) - 1.5, 40)).toBeGreaterThan(half + 1);
          expect(track.sampleAt(s).y).toBeLessThan(0.3);
        }
      });

      it('only crosses itself on a bridge', () => {
        for (const c of track.crossings) {
          expect(Math.abs(track.heightAtS(c.sA) - track.heightAtS(c.sB))).toBeGreaterThan(3);
        }
      });
    });
  }
});

describe('automatic bridges', () => {
  const figureEight = () => {
    const map = testMap();
    map.points = [
      { x: -60, z: -40 }, { x: 0, z: 0 }, { x: 60, z: 40 }, { x: 80, z: 0 },
      { x: 60, z: -40 }, { x: 0, z: 0.5 }, { x: -60, z: 40 }, { x: -80, z: 0 },
    ];
    map.pit = { start: 0.9, end: 0.95 };
    return map;
  };

  it('finds the crossing of a figure-eight', () => {
    const track = new TrackModel(figureEight());
    const crossings = findCrossings(track);
    expect(crossings.length).toBe(1);
    expect(Math.hypot(crossings[0].pos.x, crossings[0].pos.z)).toBeLessThan(2);
  });

  it('lifts one pass over the other, or leaves a flat crossing', () => {
    const map = figureEight();
    const flatTrack = new TrackModel(map);
    const bridge = planBridges(flatTrack, ['bridge'], 5);
    const bridged = new TrackModel({ ...map, elevations: bridge.elevations });
    const c = bridged.crossings[0];
    expect(Math.abs(bridged.heightAtS(c.sA) - bridged.heightAtS(c.sB))).toBeCloseTo(5, 1);
    expect(bridged.nearFlatCrossing(c.sA)).toBe(false);

    const flat = planBridges(flatTrack, ['flat'], 5);
    expect(flat.elevations.length).toBe(0);
    expect(flatTrack.nearFlatCrossing(flatTrack.crossings[0].sA)).toBe(true);
  });
});
