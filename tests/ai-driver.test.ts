import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASE_GRIP } from '../src/core/types';
import { AIDriver } from '../src/game/AIDriver';
import { RaceManager } from '../src/game/RaceManager';
import { TrackModel } from '../src/track/TrackModel';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { createCar, PHYSICS, stepCar } from '../src/physics/CarPhysics';
import { disableDeslots, makeCtx, makeTrack } from './helpers';

const RACE = { type: 'race' as const, totalLaps: 8 };

describe('AIDriver pit strategy', () => {
  const realRandom = Math.random;
  afterEach(() => { Math.random = realRandom; });

  it('never turns into the box from an overtaking wish at the pit line', () => {
    disableDeslots();
    const track = makeTrack();
    // A robot fighting for position just before the pit entry: it sits right
    // behind a slower car and holds the lane-change control to pass it —
    // exactly the wish that used to drag cars into the box for no reason.
    const car = createCar(100, 'AI 1', 0, track, track.wrapS(track.pitEntryS - 40), 0, true);
    const blocker = createCar(101, 'Rival', 1, track, track.wrapS(track.pitEntryS - 33), 0);
    car.speed = 40;
    const driver = new AIDriver(100, 'hard');
    const ctx = makeCtx(track, [car, blocker]);
    // Make every probabilistic decision fire, so the wish is guaranteed live.
    Math.random = () => 0;

    let heldDuringApproach = false;
    for (let frame = 0; frame < 200; frame++) {
      const input = driver.update(car, track, [car, blocker], 1 / 60);
      // Worst case: the robot holds lane change all the way across the
      // painted line (an overtaking wish that happens to coincide with it).
      input.laneChangeHeld = true;
      if (input.laneChangeHeld) heldDuringApproach = true;
      stepCar(car, input, 1 / 60, ctx);
      if (track.forwardDistance(track.pitEntryS, car.s) < 30) break;
    }
    // The overtake wish really was held across the approach…
    expect(heldDuringApproach).toBe(true);
    // …the car did reach and pass the painted pit-entry line…
    expect(track.forwardDistance(track.pitEntryS, car.s)).toBeLessThan(30);
    // …yet it stayed on the road: robots only box on an armed request.
    expect(track.isPitLane(car.lane)).toBe(false);
    expect(track.isPitLane(car.targetLane)).toBe(false);
    expect(car.inPit).toBe(false);
  });

  it('boxes on low fuel or worn tyres, but not when the race ends first', () => {
    const track = makeTrack();
    const car = createCar(100, 'AI 1', 0, track, track.wrapS(track.pitEntryS - 100), 0, true);
    const driver = new AIDriver(100, 'hard');

    // Low fuel early in the race: a stop is genuinely needed.
    car.fuel = 0.2;
    car.wear = 0;
    car.lap = 2;
    expect(driver.update(car, track, [car], 1 / 60, RACE).pitToggle).toBe(true);

    // The same low fuel on the final lap: the flag is reachable — no stop.
    car.lap = 8;
    car.pitRequest = false;
    expect(driver.update(car, track, [car], 1 / 60, RACE).pitToggle).toBe(false);

    // Worn tyres early in the race still call for the box…
    car.fuel = 1;
    car.wear = 0.7;
    car.lap = 2;
    expect(driver.update(car, track, [car], 1 / 60, RACE).pitToggle).toBe(true);

    // …but not when the tyres will hold to the flag.
    car.lap = 8;
    expect(driver.update(car, track, [car], 1 / 60, RACE).pitToggle).toBe(false);
  });

  it('takes an armed box call back when the reason disappears', () => {
    const track = makeTrack();
    const car = createCar(100, 'AI 1', 0, track, track.wrapS(track.pitEntryS - 100), 0, true);
    const driver = new AIDriver(100, 'hard');
    const ctx = makeCtx(track, [car]);

    // The call was armed a lap ago when a stop still looked necessary.
    car.fuel = 1;
    car.wear = 0;
    car.lap = 8;
    car.pitRequest = true;

    const input = driver.update(car, track, [car], 1 / 60, RACE);
    expect(input.pitToggle).toBe(true);
    stepCar(car, { ...input, throttle: 0.5 }, 1 / 60, ctx);
    expect(car.pitRequest).toBe(false);
    expect(car.inPit).toBe(false);
  });

  it('still boxes on low fuel when no session info is available', () => {
    const track = makeTrack();
    const car = createCar(100, 'AI 1', 0, track, track.wrapS(track.pitEntryS - 100), 0, true);
    const driver = new AIDriver(100, 'hard');
    car.fuel = 0.2;
    car.wear = 0;
    car.lap = 8;
    // Without race context the driver cannot know the flag is close, so it
    // boxes on the plain threshold — the safe default.
    const input = driver.update(car, track, [car], 1 / 60);
    expect(input.pitToggle).toBe(true);
  });
});

describe('AIDriver pace and racecraft', () => {
  // Other suites switch deslotting off by raising grip; these need the real limit.
  beforeEach(() => { PHYSICS.grip = BASE_GRIP; });
  const lapTime = (difficulty: 'easy' | 'medium' | 'hard', mapIndex: number) => {
    const track = new TrackModel(BUILTIN_MAPS[mapIndex]);
    const race = new RaceManager(track);
    race.addCar(100, 'AI', 0, true);
    race.startSession('practice');
    const driver = new AIDriver(100, difficulty);
    const car = race.cars[0];
    for (let t = 0; car.laps.length < 2 && t < 200; t += 1 / 60) {
      race.update(1 / 60, new Map([[100, driver.update(car, track, race.cars, 1 / 60)]]));
      race.session.clock = 0;
    }
    return { lap: Math.min(...car.laps), offs: car.offCount };
  };

  it('separates the difficulties clearly and keeps every level on the track', () => {
    for (const mapIndex of [0, 2]) {
      const easy = lapTime('easy', mapIndex);
      const medium = lapTime('medium', mapIndex);
      const hard = lapTime('hard', mapIndex);
      expect(hard.lap).toBeLessThan(medium.lap * 0.95);
      expect(medium.lap).toBeLessThan(easy.lap * 0.95);
      expect(hard.offs + medium.offs + easy.offs).toBe(0);
    }
  });

  it('plans its braking: never faster than the corner allows when it gets there', () => {
    const track = new TrackModel(BUILTIN_MAPS[2]);
    const driver = new AIDriver(100, 'hard');
    const car = createCar(100, 'AI', 0, track, 0, 0, true);
    const ctx = makeCtx(track, [car]);
    let worst = 0;
    for (let frame = 0; frame < 60 * 40; frame++) {
      stepCar(car, driver.update(car, track, [car], 1 / 60), 1 / 60, ctx);
      worst = Math.max(worst, car.slide);
    }
    expect(car.offCount).toBe(0);
    expect(worst).toBeLessThan(0.85);
  });

  it('a Hard driver gets past a slow car using the lane-change points', () => {
    const track = new TrackModel(BUILTIN_MAPS[0]);
    const race = new RaceManager(track);
    race.addCar(100, 'Slow', 0, true);
    race.addCar(101, 'Hard', 1, true);
    race.startSession('practice');
    race.update(4, new Map());
    const slow = new AIDriver(100, 'easy');
    const hard = new AIDriver(101, 'hard');
    const slowCar = race.getCar(100)!;
    const hardCar = race.getCar(101)!;
    // Same lane, the slow car just ahead.
    hardCar.lane = hardCar.targetLane = slowCar.lane;
    hardCar.lateral = slowCar.lateral;
    hardCar.s = track.wrapS(slowCar.s - 12);
    const ahead = () => track.signedDistance(slowCar.s, hardCar.s) + (hardCar.lap - slowCar.lap) * track.length;
    let passed = false;
    for (let t = 0; t < 60 && !passed; t += 1 / 60) {
      race.update(1 / 60, new Map([
        [100, slow.update(slowCar, track, race.cars, 1 / 60)],
        [101, hard.update(hardCar, track, race.cars, 1 / 60)],
      ]));
      race.session.clock = 0;
      if (ahead() > 10) passed = true;
    }
    expect(passed).toBe(true);
    expect(hardCar.penalties.length).toBe(0);
  });

  it('launches a Hard field sharper than an Easy one', () => {
    const hard = new AIDriver(1, 'hard');
    const easy = new AIDriver(2, 'easy');
    for (let i = 0; i < 20; i++) expect(hard.launchDelay()).toBeLessThan(easy.launchDelay());
  });
});
