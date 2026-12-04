import { beforeEach, describe, expect, it } from 'vitest';
import { BASE_GRIP, DEFAULT_SETUP, sanitizeSetup, setupFactors, type CarInput } from '../src/core/types';
import { AIDriver } from '../src/game/AIDriver';
import { raceConsumption, RaceManager } from '../src/game/RaceManager';
import { createCar, gripAvailable, PHYSICS, stepCar } from '../src/physics/CarPhysics';
import { PIT_BRANCH_LENGTH, SAFETY_LANE_LENGTH, TrackModel } from '../src/track/TrackModel';
import { BUILTIN_MAPS, getBuiltinMap } from '../src/track/builtinMaps';
import { makeCtx, makeTrack, testMap } from './helpers';

beforeEach(() => { PHYSICS.grip = BASE_GRIP; });

function runRace(race: RaceManager, drivers: AIDriver[], seconds: number): number {
  let stops = 0;
  const pitting = new Set<number>();
  for (let t = 0; t < seconds && race.session.phase !== 'finished'; t += 1 / 60) {
    const inputs = new Map<number, CarInput>();
    for (const d of drivers) inputs.set(d.carId, d.update(race.getCar(d.carId)!, race.track, race.cars, 1 / 60, race.session));
    race.update(1 / 60, inputs);
    for (const car of race.cars) {
      if (car.pitTimer > 0 && !pitting.has(car.id)) { pitting.add(car.id); stops++; }
      if (car.pitTimer <= 0) pitting.delete(car.id);
    }
  }
  return stops;
}

describe('race length', () => {
  it('scales consumption so long races still need a single stop', () => {
    expect(raceConsumption(3)).toBe(1);
    expect(raceConsumption(8)).toBeCloseTo(1, 1);
    // 20 laps: a tank must last more than 10 laps but less than 20.
    const fuelLaps20 = PHYSICS.fuelLaps / raceConsumption(20);
    expect(fuelLaps20).toBeGreaterThan(10);
    expect(fuelLaps20).toBeLessThan(20);
    // 5 laps: a tank must not reach the flag.
    expect(PHYSICS.fuelLaps / raceConsumption(5)).toBeLessThan(5);
  });

  it('runs a lap race of the chosen distance', () => {
    const race = new RaceManager(makeTrack());
    race.raceLength = { laps: 3, minutes: 0 };
    race.addCar(100, 'AI', 0, true);
    race.startSession('race');
    expect(race.session.totalLaps).toBe(3);
    const stops = runRace(race, [new AIDriver(100, 'hard')], 400);
    expect(race.session.phase).toBe('finished');
    expect(race.cars[0].laps.length).toBe(3);
    // A three-lap sprint runs on one tank.
    expect(stops).toBe(0);
  });

  it('ends a timed race on the first crossing after the clock runs out', () => {
    const race = new RaceManager(makeTrack());
    race.raceLength = { laps: 0, minutes: 1 };
    race.addCar(100, 'A', 0, true);
    race.addCar(101, 'B', 1, true);
    race.startSession('race');
    expect(race.session.totalLaps).toBe(0);
    expect(race.session.timeLimit).toBe(60);
    runRace(race, [new AIDriver(100, 'hard'), new AIDriver(101, 'easy')], 300);
    expect(race.session.phase).toBe('finished');
    const winner = race.session.results[0];
    expect(winner.finished).toBe(true);
    // The leader finished after the minute, but within one more lap of it.
    expect(race.session.clock).toBeGreaterThan(60);
    expect(winner.laps).toBeGreaterThan(1);
  });

  it('one stop covers a 12-lap race for the AI', () => {
    const race = new RaceManager(makeTrack());
    race.raceLength = { laps: 12, minutes: 0 };
    race.addCar(100, 'AI', 0, true);
    race.startSession('race');
    const stops = runRace(race, [new AIDriver(100, 'hard')], 900);
    expect(race.session.phase).toBe('finished');
    expect(stops).toBe(1);
    expect(race.cars[0].fuel).toBeGreaterThan(0);
  });
});

describe('banked corners', () => {
  it('raises the corner speed limit and tilts the road surface', () => {
    const flat = new TrackModel(testMap());
    const banked = new TrackModel({ ...testMap(), banking: 25 });
    let corner = 0;
    for (let s = 0; s < flat.length; s += 2) {
      if (Math.abs(flat.curvatureAt(s)) > Math.abs(flat.curvatureAt(corner))) corner = s;
    }
    expect(banked.cornerSpeedLimit(corner)).toBeGreaterThan(flat.cornerSpeedLimit(corner) * 1.1);
    expect(Math.abs(banked.bankAt(corner))).toBeGreaterThan(0.2);
    // The outside of the corner sits higher than the inside. Work out which
    // side is the inside from the geometry: the road ahead bends toward it.
    const here = banked.sampleAt(corner);
    const ahead = banked.pointAt(corner + 6, 0);
    const toward = (ahead.x - here.pos.x) * here.normal.x + (ahead.z - here.pos.z) * here.normal.z;
    const inside = Math.sign(toward) * 3;
    expect(banked.surfaceY(corner, -inside)).toBeGreaterThan(banked.surfaceY(corner, inside) + 0.5);
    // The turn is lifted, not sunk: its low edge rests on the table.
    const half = banked.map.width / 2;
    expect(banked.surfaceY(corner, Math.sign(inside) * half)).toBeCloseTo(banked.heightAtS(corner), 6);
    for (let lat = -half - 8; lat <= half + 8; lat += 0.5) {
      expect(banked.surfaceY(corner, lat)).toBeGreaterThanOrEqual(banked.heightAtS(corner) - 1e-9);
    }
    // Flat maps are untouched.
    expect(flat.bankAt(corner)).toBe(0);
    expect(flat.surfaceY(corner, 3)).toBe(flat.heightAtS(corner));
  });

  it('keeps straights flat on the banked Sunset Speedway', () => {
    const track = new TrackModel(getBuiltinMap('builtin_speedway')!);
    let flatStretch = 0;
    for (let s = 0; s < track.length; s += 1) if (Math.abs(track.bankAt(s)) < 0.01) flatStretch++;
    expect(flatStretch).toBeGreaterThan(track.length * 0.2);
    let max = 0;
    for (let s = 0; s < track.length; s += 1) max = Math.max(max, Math.abs(track.bankAt(s)));
    expect(max).toBeGreaterThan((20 * Math.PI) / 180);
  });
});

describe('lanes beside banked turns', () => {
  it('keeps the box lane and the safety-car lane on flat road', () => {
    const banked = BUILTIN_MAPS.filter((m) => m.banking);
    expect(banked.length).toBeGreaterThan(0);
    for (const map of banked) {
      const track = new TrackModel(map);
      const flatOver = (from: number, length: number) => {
        for (let d = 0; d <= length; d += 1) {
          if (Math.abs(track.bankAt(track.wrapS(from + d))) > 0.002) return false;
        }
        return true;
      };
      const pitLength = track.forwardDistance(track.pitEntryS, track.pitExitS) + PIT_BRANCH_LENGTH;
      expect(flatOver(track.pitEntryS, pitLength), `${map.name} box lane`).toBe(true);
      expect(flatOver(track.safetyLaneStartS, SAFETY_LANE_LENGTH), `${map.name} safety lane`).toBe(true);
    }
  });
});

describe('car setup', () => {
  it('is neutral by default and clamps garbage', () => {
    const f = setupFactors(DEFAULT_SETUP);
    expect(f.grip).toBeCloseTo(1, 6);
    expect(f.topSpeed).toBeCloseTo(1, 6);
    expect(f.accel).toBeCloseTo(1, 6);
    expect(sanitizeSetup({ magnet: 9, gear: 'x' })).toEqual({ magnet: 1, gear: 0.5 });
  });

  it('trades corner grip against top speed, and launch against top speed', () => {
    const track = makeTrack();
    const strong = createCar(0, 'Magnet', 0, track, 0, 0, false, 0, { magnet: 1, gear: 0.5 });
    const weak = createCar(1, 'Light', 0, track, 0, 0, false, 0, { magnet: 0, gear: 0.5 });
    expect(gripAvailable(strong)).toBeGreaterThan(gripAvailable(weak) * 1.2);

    const topSpeed = (gear: number) => {
      const car = createCar(0, 'Gear', 0, track, 0, 0, false, 0, { magnet: 0.5, gear });
      PHYSICS.grip = 1000;
      const ctx = makeCtx(track, [car]);
      let at1s = 0;
      for (let i = 0; i < 60 * 30; i++) {
        stepCar(car, { throttle: 1, laneChangeHeld: false, pitToggle: false, horn: false }, 1 / 60, ctx);
        if (i === 59) at1s = car.speed;
      }
      PHYSICS.grip = BASE_GRIP;
      return { top: car.speed, at1s };
    };
    const short = topSpeed(0);
    const long = topSpeed(1);
    expect(long.top).toBeGreaterThan(short.top);
    expect(short.at1s).toBeGreaterThan(long.at1s);
  });
});

describe('time trial', () => {
  it('runs practice with no clock limit, fuel use or tyre wear', () => {
    const race = new RaceManager(makeTrack());
    race.timeTrial = true;
    race.addCar(0, 'Me', 0);
    race.startSession('practice');
    expect(race.session.timeLimit).toBe(0);
    expect(race.session.consumption).toBe(0);
    const driver = new AIDriver(0, 'hard');
    for (let t = 0; t < 120; t += 1 / 60) {
      race.update(1 / 60, new Map([[0, driver.update(race.getCar(0)!, race.track, race.cars, 1 / 60, race.session)]]));
    }
    const car = race.getCar(0)!;
    expect(race.session.phase).toBe('running');
    expect(car.lap).toBeGreaterThan(1);
    expect(car.fuel).toBe(1);
    expect(car.wear).toBe(0);
  });
});
