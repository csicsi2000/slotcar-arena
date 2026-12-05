import { describe, expect, it } from 'vitest';
import { BASE_GRIP, DEFAULT_SETUP, setupFactors, type CarSetup } from '../src/core/types';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { PHYSICS } from '../src/physics/CarPhysics';

/**
 * A deterministic lap-time proxy used only by this balance test. It is not
 * the game's simulation: it is a tread depth of the trade-offs. Each 2 m
 * segment is limited by the corner speed the current grip allows and by the
 * car's top speed, with acceleration and the motor brake connecting the two.
 * Tyre wear is included lap by lap, so a strong magnet's grip advantage has
 * to survive a long race.
 */
function raceTime(track: TrackModel, setup: CarSetup, laps: number): number {
  const f = setupFactors(setup);
  const grip0 = BASE_GRIP * f.grip;
  const top = PHYSICS.maxSpeed * f.topSpeed;
  const accel = PHYSICS.acceleration * f.accel;
  const step = 2;
  let v = 18;
  let total = 0;
  for (let lap = 0; lap < laps; lap++) {
    const wear = Math.min(1, lap * PHYSICS.wearPerLap * f.wear);
    const grip = grip0 * (1 - PHYSICS.wearGripLoss * wear);
    for (let s = 0; s < track.length; s += step) {
      const limit = Math.min(top, track.cornerSpeedLimit(s, grip));
      v = v < limit
        ? Math.min(limit, Math.sqrt(v * v + 2 * accel * step))
        : Math.max(limit, Math.sqrt(Math.max(0, v * v - 2 * PHYSICS.motorBrake * step)));
      total += step / Math.max(1, v);
    }
  }
  return total;
}

const SETUPS: { label: string; setup: CarSetup }[] = [
  { label: 'default', setup: { ...DEFAULT_SETUP } },
  ...[0, 0.5, 1].flatMap((magnet) => [0, 0.5, 1].map((gear) => ({
    label: `magnet ${magnet} / gear ${gear}`,
    setup: { magnet, gear },
  }))),
];
const LENGTHS = [3, 8, 20];

describe('car setup balance', () => {
  const tracks = BUILTIN_MAPS.map((map) => ({ name: map.name, track: new TrackModel(map) }));

  it('rewards a strong magnet in corners but not in top speed', () => {
    const weak = setupFactors({ magnet: 0, gear: 0.5 });
    const strong = setupFactors({ magnet: 1, gear: 0.5 });
    expect(strong.grip).toBeGreaterThan(weak.grip);
    // Diminishing returns: the last half of the magnet range buys less than
    // the first half.
    const half = setupFactors({ magnet: 0.5, gear: 0.5 });
    expect(half.grip - weak.grip).toBeGreaterThan(strong.grip - half.grip);
    // The grip gain costs top speed (magnetic drag) and tyre life.
    expect(strong.topSpeed).toBeLessThan(weak.topSpeed);
    expect(strong.wear).toBeGreaterThan(weak.wear * 1.25);
  });

  it('trades gearing acceleration against top speed', () => {
    const short = setupFactors({ magnet: 0.5, gear: 0 });
    const long = setupFactors({ magnet: 0.5, gear: 1 });
    expect(short.accel).toBeGreaterThan(long.accel * 1.4);
    expect(long.topSpeed).toBeGreaterThan(short.topSpeed * 1.08);
  });

  it('has no setup that is fastest on every circuit and race length', () => {
    const results = new Map<string, number[]>();
    for (const { label, setup } of SETUPS) {
      const times: number[] = [];
      for (const { track } of tracks) {
        for (const laps of LENGTHS) times.push(raceTime(track, setup, laps));
      }
      results.set(label, times);
    }
    // Pairwise dominance: A beats B at every single combination.
    const dominated: string[] = [];
    for (const a of SETUPS) {
      for (const b of SETUPS) {
        if (a === b) continue;
        const ta = results.get(a.label)!;
        const tb = results.get(b.label)!;
        const beatsEverywhere = ta.every((t, i) => t < tb[i] - 1e-9);
        if (beatsEverywhere) dominated.push(`${b.label} is always beaten by ${a.label}`);
      }
    }
    expect(dominated).toEqual([]);
  });

  it('gives every corner of the setup grid a circuit where it beats the default', () => {
    const times = new Map<string, number[]>();
    for (const { label, setup } of SETUPS) {
      const list: number[] = [];
      for (const { track } of tracks) {
        for (const laps of LENGTHS) list.push(raceTime(track, setup, laps));
      }
      times.set(label, list);
    }
    const base = times.get('default')!;
    for (const { label, setup } of SETUPS) {
      // The default itself (and the grid point equal to it) cannot beat itself.
      if (setup.magnet === DEFAULT_SETUP.magnet && setup.gear === DEFAULT_SETUP.gear) continue;
      const t = times.get(label)!;
      const winsSomewhere = t.some((v, i) => v < base[i] - 1e-9);
      expect(winsSomewhere, `${label} never beats the default setup`).toBe(true);
    }
  });
});
