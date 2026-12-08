import { describe, expect, it } from 'vitest';
import { BUILTIN_CORNERS, BUILTIN_MAPS } from '../src/track/builtinMaps';
import { validateMap } from '../src/track/MapFormat';
import { findCrossings, planBridges, sideBySide } from '../src/track/Crossings';
import { PIT_BRANCH_LENGTH, SAFETY_LANE_LENGTH, TrackModel } from '../src/track/TrackModel';
import { PIT_SWITCH_CLEARANCE, SPLIT_SWITCH_GAP } from '../src/track/TrackBuilder';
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

describe('lane changes and the box lane', () => {
  for (const map of BUILTIN_MAPS) {
    it(`${map.name} keeps every lane change well clear of the pit branches`, () => {
      const track = new TrackModel(map);
      expect(track.laneChangeZones.length).toBeGreaterThanOrEqual(9);
      for (const zone of track.laneChangeZones) {
        expect(Math.abs(track.signedDistance(zone.s, track.pitEntryS))).toBeGreaterThanOrEqual(PIT_SWITCH_CLEARANCE - 0.5);
        expect(Math.abs(track.signedDistance(zone.s, track.pitExitS))).toBeGreaterThanOrEqual(PIT_SWITCH_CLEARANCE - 0.5);
      }
    });
  }
});

describe('lane changes on multi-lane roads', () => {
  for (const map of BUILTIN_MAPS.filter((m) => m.laneCount >= 3)) {
    it(`${map.name} splits every crossover into a left piece and a right piece`, () => {
      const track = new TrackModel(map);
      const zones = track.laneChangeZones;
      // No two-way X: the driver always knows which side a switch goes.
      expect(zones.every((z) => z.dir !== 0)).toBe(true);
      // Each split pair: opposite directions, SPLIT_SWITCH_GAP apart.
      const pairs = zones.filter((z, i) => {
        const next = zones[(i + 1) % zones.length];
        return next.dir === -z.dir
          && Math.abs(track.forwardDistance(z.s, next.s) - SPLIT_SWITCH_GAP) < 0.5;
      });
      expect(pairs.length).toBeGreaterThanOrEqual(4);
    });
  }
});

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

describe('character circuits', () => {
  const byId = (id: string) => {
    const map = BUILTIN_MAPS.find((m) => m.id === id);
    expect(map, id).toBeDefined();
    return { map: map!, track: new TrackModel(map!), corners: BUILTIN_CORNERS[id] };
  };
  const ids: [string, string][] = [
    ['builtin_crowsnest_climb', 'dusk'], ['builtin_brackwater_dogbone', 'day'],
    ['builtin_skyway_terminal', 'night'], ['builtin_steepwall_velodrome', 'day'],
    ['builtin_gaslight_downtown', 'night'], ['builtin_willowmere_esses', 'day'],
  ];
  /** Corner angle in degrees, from its lap fractions and radius. */
  const sweep = (track: TrackModel, c: { from: number; to: number; radius: number }) =>
    ((((c.to - c.from) % 1) + 1) % 1) * track.length / c.radius / (Math.PI / 180);

  for (const [id, theme] of ids) {
    it(`${id} is themed, has named corners and grids up on a straight`, () => {
      const { map, track, corners } = byId(id);
      expect(map.theme).toBe(theme);
      expect(map.description.length).toBeGreaterThan(60);
      expect(corners.length).toBeGreaterThanOrEqual(6);
      for (const c of corners) expect(c.name).toMatch(/\w{3}/);
      // The 8-car grid (about 60 m behind the line) stands on a straight or a
      // near-straight kink.
      for (let d = 0; d <= 60; d += 1) expect(Math.abs(track.curvatureAt(track.wrapS(-d)))).toBeLessThan(0.013);
    });
  }

  it('Crowsnest Climb climbs a ladder of hairpins higher than any other circuit', () => {
    const { track, corners } = byId('builtin_crowsnest_climb');
    const rise = (t: TrackModel) => Math.max(...t.samples.map((s) => s.y)) - Math.min(...t.samples.map((s) => s.y));
    const others = BUILTIN_MAPS.filter((m) => m.id !== 'builtin_crowsnest_climb').map((m) => rise(new TrackModel(m)));
    expect(rise(track)).toBeGreaterThan(Math.max(...others));
    expect(corners.filter((c) => /switchback/.test(c.name) && sweep(track, c) > 170)).toHaveLength(4);
  });

  it('Brackwater Dogbone pinches its straights together at the Waist', () => {
    const { map, track } = byId('builtin_brackwater_dogbone');
    expect(track.length).toBeLessThan(650);
    // Centrelines of the two straights a few metres apart, cars in opposite directions.
    let closest = Infinity;
    for (const a of track.samples) {
      for (const b of track.samples) {
        if (Math.abs(track.signedDistance(a.s, b.s)) < track.length / 4) continue;
        closest = Math.min(closest, Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z));
      }
    }
    expect(closest).toBeLessThan(map.width * 3);
    expect(track.crossings).toHaveLength(0);
  });

  it('Skyway Terminal stacks the upper deck right over the road below', () => {
    const { map, track } = byId('builtin_skyway_terminal');
    expect(track.crossings).toHaveLength(1);
    const c = track.crossings[0];
    expect(Math.sin(c.angle)).toBeLessThan(0.35);
    const up = track.heightAtS(c.sA) > track.heightAtS(c.sB) ? c.sA : c.sB;
    const low = up === c.sA ? c.sB : c.sA;
    const run = sideBySide(track, up, low);
    expect(run.back + run.ahead).toBeGreaterThan(80);
    // Metres of upper deck within a road width of the lower road, all raised clear of it.
    let stacked = 0;
    for (let d = -run.back; d <= run.ahead; d += 1) {
      const s = track.wrapS(up + d);
      const p = track.pointAt(s);
      const under = track.samples.find((o) => Math.abs(track.signedDistance(o.s, s)) > 60
        && Math.hypot(o.pos.x - p.x, o.pos.z - p.z) < map.width);
      if (!under) continue;
      stacked += 1;
      expect(track.heightAtS(s) - under.y).toBeGreaterThan(3);
    }
    expect(stacked).toBeGreaterThan(60);
  });

  it('Steepwall Velodrome has a 30° bowl and a flat infield road course', () => {
    const { map, track, corners } = byId('builtin_steepwall_velodrome');
    expect(map.banking).toBe(30);
    expect(map.bankZones).toHaveLength(1);
    const banks = track.samples.map((s) => Math.abs(track.bankAt(s.s)) / (Math.PI / 180));
    expect(Math.max(...banks)).toBeGreaterThan(28);
    // The infield is flat: the bowl's banking runs out on the short drop
    // into the first and out of the last infield corner (a last few degrees
    // at most), and the two corners across the middle are dead flat.
    const infield = corners.filter((c) => c.radius < 15);
    expect(infield.length).toBe(4);
    infield.forEach((c, i) => {
      for (let f = c.from; f <= c.to; f += 0.002) {
        const deg = Math.abs(track.bankAt(f * track.length)) / (Math.PI / 180);
        if (i === 1 || i === 2) expect(deg).toBe(0);
        else expect(deg).toBeLessThan(3);
      }
    });
    for (const c of corners.filter((x) => x.radius >= 15)) {
      expect(Math.abs(track.bankAt(((c.from + c.to) / 2) * track.length)) / (Math.PI / 180)).toBeGreaterThan(28);
    }
  });

  it('Gaslight Downtown turns only through right angles on tight city corners', () => {
    const { track, corners } = byId('builtin_gaslight_downtown');
    expect(corners.length).toBeGreaterThanOrEqual(12);
    for (const c of corners) {
      expect(c.radius).toBeLessThanOrEqual(12);
      expect(Math.abs(sweep(track, c) - 90)).toBeLessThan(3);
    }
  });

  it('Willowmere Esses links S-bends with barely a straight between them', () => {
    const { track, corners } = byId('builtin_willowmere_esses');
    expect(corners.length).toBeGreaterThanOrEqual(16);
    // Corners alternate direction almost all the way round.
    let flips = 0;
    corners.forEach((c, i) => { if (c.dir !== corners[(i + 1) % corners.length].dir) flips++; });
    expect(flips).toBeGreaterThanOrEqual(corners.length - 4);
    // Only the pit straight (split by a kink at the line) runs longer than a few car lengths.
    const runs: number[] = [];
    let run = 0;
    for (let s = 0; s < track.length; s += 1) {
      if (Math.abs(track.curvatureAt(s)) < 0.004) run += 1;
      else if (run) { runs.push(run); run = 0; }
    }
    if (run) runs[0] = (runs[0] ?? 0) + run;
    expect(runs.filter((r) => r > 12).length).toBeLessThanOrEqual(2);
  });
});
