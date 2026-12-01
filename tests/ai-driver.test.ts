import { afterEach, describe, expect, it } from 'vitest';
import { AIDriver } from '../src/game/AIDriver';
import { createCar, stepCar } from '../src/physics/CarPhysics';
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
