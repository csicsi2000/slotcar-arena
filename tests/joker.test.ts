import { beforeEach, describe, expect, it } from 'vitest';
import { BASE_GRIP, type CarInput } from '../src/core/types';
import { AIDriver } from '../src/game/AIDriver';
import { JOKER_PENALTY, RaceManager } from '../src/game/RaceManager';
import { penaltyTime, PHYSICS } from '../src/physics/CarPhysics';
import { makeTrack } from './helpers';

beforeEach(() => { PHYSICS.grip = BASE_GRIP; });

/** Runs the race; `noPit` drivers never ask for the box themselves. */
function runRace(race: RaceManager, drivers: AIDriver[], seconds: number, noPit = new Set<number>()) {
  const stops = new Map<number, number>();
  const pitting = new Set<number>();
  for (let t = 0; t < seconds && race.session.phase !== 'finished'; t += 1 / 60) {
    const inputs = new Map<number, CarInput>();
    for (const d of drivers) {
      const input = d.update(race.getCar(d.carId)!, race.track, race.cars, 1 / 60, race.session);
      if (noPit.has(d.carId)) {
        input.pitToggle = false;
        input.laneChangeHeld = false;
      }
      inputs.set(d.carId, input);
    }
    race.update(1 / 60, inputs);
    for (const car of race.cars) {
      if (car.pitTimer > 0 && !pitting.has(car.id)) {
        pitting.add(car.id);
        stops.set(car.id, (stops.get(car.id) ?? 0) + 1);
      }
      if (car.pitTimer <= 0) pitting.delete(car.id);
    }
  }
  return stops;
}

describe('joker-lap race', () => {
  it('turns off fuel and tyre wear and flags the session', () => {
    const race = new RaceManager(makeTrack());
    race.jokerMode = true;
    race.addCar(100, 'AI', 0, true);
    race.startSession('race');
    expect(race.session.joker).toBe(true);
    expect(race.session.consumption).toBe(0);
    // Practice keeps the classic rules.
    race.startSession('practice');
    expect(race.session.joker).toBeUndefined();
  });

  it('every AI serves exactly one joker, even in a sprint', () => {
    const race = new RaceManager(makeTrack());
    race.jokerMode = true;
    race.raceLength = { laps: 3, minutes: 0 };
    const ids = [100, 101, 102, 103];
    ids.forEach((id, i) => race.addCar(id, `AI${i}`, i, true));
    race.startSession('race');
    const stops = runRace(race, ids.map((id) => new AIDriver(id, 'hard')), 600);
    expect(race.session.phase).toBe('finished');
    for (const car of race.cars) {
      expect(car.jokerDone).toBe(true);
      expect(stops.get(car.id)).toBe(1);
      expect(car.fuel).toBe(1);
      expect(penaltyTime(car)).toBeLessThan(JOKER_PENALTY);
    }
  });

  it('calls a driver who never boxes into the pits on the last chance', () => {
    const race = new RaceManager(makeTrack());
    race.jokerMode = true;
    race.raceLength = { laps: 4, minutes: 0 };
    race.addCar(1, 'Human', 0, false);
    race.startSession('race');
    let calledOnLap = -1;
    const driver = new AIDriver(1, 'hard');
    const stops = new Map<number, number>();
    const pitting = new Set<number>();
    for (let t = 0; t < 600 && race.session.phase !== 'finished'; t += 1 / 60) {
      const car = race.getCar(1)!;
      const input = driver.update(car, race.track, race.cars, 1 / 60, race.session);
      input.pitToggle = false;
      input.laneChangeHeld = false;
      race.update(1 / 60, new Map([[1, input]]));
      if (car.pitRequest && calledOnLap < 0) calledOnLap = car.lap;
      if (car.pitTimer > 0 && !pitting.has(1)) { pitting.add(1); stops.set(1, (stops.get(1) ?? 0) + 1); }
      if (car.pitTimer <= 0) pitting.delete(1);
    }
    const car = race.getCar(1)!;
    expect(race.session.phase).toBe('finished');
    expect(stops.get(1)).toBe(1);
    expect(car.jokerDone).toBe(true);
    // Called in no earlier than the second-last lap (the box may sit past
    // the line), and served without a penalty.
    expect(calledOnLap).toBeGreaterThanOrEqual(3);
    expect(penaltyTime(car)).toBe(0);
  });
});
