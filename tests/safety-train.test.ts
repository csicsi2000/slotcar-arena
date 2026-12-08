import { afterEach, describe, expect, it } from 'vitest';
import { createCar, PHYSICS } from '../src/physics/CarPhysics';
import { RaceManager } from '../src/game/RaceManager';
import { AIDriver } from '../src/game/AIDriver';
import {
  isLapped, safetyTrain, SC_DELTA, SC_WAVE_SPEED, stepTyreTemp, TRAIN_GAP, TYRE_COLD_FLOOR, tyreTempGrip,
} from '../src/game/SafetyTrain';
import type { CarInput, CarState, SafetyCarState } from '../src/core/types';
import { makeTrack } from './helpers';

const track = makeTrack();
const savedGrip = PHYSICS.grip;
afterEach(() => { PHYSICS.grip = savedGrip; });

function car(id: number, s: number, lap: number, speed = SC_DELTA): CarState {
  const c = createCar(id, `Car ${id}`, id, track, s, 0);
  c.s = track.wrapS(s);
  c.lap = lap;
  c.speed = speed;
  return c;
}

function pacing(s: number, speed = 26): SafetyCarState {
  return {
    active: true, s, speed, duration: 22, remaining: 10, reason: 'test', spotS: 0, deploying: false,
    lateral: 0, phase: 'pacing', enabled: true,
  };
}

describe('safety-car train', () => {
  it('holds every car to delta time while the safety car waits for the leader', () => {
    const cars = [car(0, 100, 2), car(1, 60, 2)];
    const slots = safetyTrain(track, cars, { ...pacing(0), phase: 'deploying', hold: true });
    expect([...slots.values()].every((s) => s.role === 'delta' && s.limit === SC_DELTA)).toBe(true);
  });

  it('queues the cars in road order and stops them closing past the gap', () => {
    const scS = 200;
    // Leader 9 m behind the safety car, P2 tucked right under its gearbox.
    const leader = car(0, scS - 9, 3, 26);
    const second = car(1, scS - 12, 3, 30);
    const third = car(2, scS - 80, 3, 26);
    const slots = safetyTrain(track, [third, second, leader], pacing(scS));
    expect(slots.get(0)).toMatchObject({ role: 'train', place: 1 });
    expect(slots.get(1)).toMatchObject({ role: 'train', place: 2 });
    expect(slots.get(2)).toMatchObject({ role: 'train', place: 3 });
    // Too close to the leader: P2 must drop back below the leader's speed.
    expect(slots.get(1)!.limit).toBeLessThan(26);
    // Far behind: P3 may close up at delta speed.
    expect(slots.get(2)!.limit).toBe(SC_DELTA);
    // Exactly at the train gap a car matches the car ahead.
    const at = safetyTrain(track, [car(0, scS - TRAIN_GAP, 3, 26)], pacing(scS, 26));
    expect(at.get(0)!.limit).toBeCloseTo(26);
  });

  it('waves lapped cars between the safety car and the leader past', () => {
    const scS = 300;
    const lapped = car(5, scS - 10, 1);
    const leader = car(0, scS - 30, 2);
    const tail = car(1, scS - 60, 2);
    // Ahead on the road, a lap down in the race: not passed by the leader
    // yet, but out of order in the queue.
    expect(isLapped(lapped, leader, track)).toBe(false);
    expect(isLapped(tail, leader, track)).toBe(false);
    expect(isLapped(car(6, scS - 60, 1), leader, track)).toBe(true);
    const slots = safetyTrain(track, [lapped, leader, tail], pacing(scS));
    expect(slots.get(5)).toMatchObject({ role: 'wave', limit: SC_WAVE_SPEED });
    expect(slots.get(0)).toMatchObject({ role: 'train', place: 1 });
    expect(slots.get(1)).toMatchObject({ role: 'train', place: 2 });
  });

  it('lets the leader set the pace at the restart, with the queue held behind', () => {
    const leader = car(0, 150, 4, 30);
    const second = car(1, 144, 4, 30);
    const slots = safetyTrain(track, [second, leader], { ...pacing(0), phase: 'returning', restart: true });
    expect(slots.get(0)).toMatchObject({ role: 'restart', place: 1, limit: SC_DELTA });
    expect(slots.get(1)!.role).toBe('restart');
    expect(slots.get(1)!.limit).toBeLessThan(30);
  });

  it('leaves cars in the pits and off the slot out of the queue', () => {
    const boxed = car(0, 50, 2);
    boxed.pitTimer = 2;
    const off = car(1, 60, 2);
    off.deslotted = true;
    const slots = safetyTrain(track, [boxed, off, car(2, 70, 2)], pacing(100));
    expect(slots.has(0)).toBe(false);
    expect(slots.has(1)).toBe(false);
    expect(slots.get(2)!.place).toBe(1);
  });

  it('cools the tyres behind the safety car and costs a little grip until they warm up', () => {
    let t = 1;
    for (let i = 0; i < 60 * 40; i++) t = stepTyreTemp(t, true, 0.4, 0, 1 / 60);
    expect(t).toBe(TYRE_COLD_FLOOR);
    expect(tyreTempGrip(t)).toBeLessThan(0.96);
    expect(tyreTempGrip(undefined)).toBe(1);
    let seconds = 0;
    while (t < 1 && seconds < 60) { t = stepTyreTemp(t, false, 0.8, 0, 0.1); seconds += 0.1; }
    expect(t).toBe(1);
    expect(seconds).toBeGreaterThan(8);
    expect(seconds).toBeLessThan(20);
  });

  it('runs a full procedure in a race: pickup, no overtaking in the queue, green flag', () => {
    PHYSICS.grip = 1000;
    const race = new RaceManager(track);
    const ids = [100, 101, 102, 103];
    ids.forEach((id, i) => race.addCar(id, `AI ${i}`, i, true));
    const drivers = new Map(ids.map((id) => [id, new AIDriver(id, 'medium')]));
    race.setSafetyCarEnabled(true);
    race.startSession('race');
    race.update(8, new Map());
    const step = () => {
      const inputs = new Map<number, CarInput>();
      for (const [id, d] of drivers) inputs.set(id, d.update(race.getCar(id)!, track, race.cars, 1 / 60, race.session));
      race.update(1 / 60, inputs);
    };
    for (let i = 0; i < 60 * 20; i++) step();
    race.triggerSafetyCar('test');
    expect(race.safety.hold).toBe(true);
    // Everyone slows to delta time at once.
    for (let i = 0; i < 60 * 2; i++) step();
    expect(Math.max(...race.cars.map((c) => c.speed))).toBeLessThanOrEqual(SC_DELTA + 0.01);

    // Wait for the queue to form, then watch it: the order behind the
    // safety car never changes while it leads.
    let formed = false;
    let order = '';
    let swaps = 0;
    let coldest = 1;
    for (let i = 0; i < 60 * 90 && race.safety.active; i++) {
      step();
      for (const c of race.cars) coldest = Math.min(coldest, c.tyreTemp ?? 1);
      if (race.safety.phase !== 'pacing') continue;
      const queued = race.cars.filter((c) => c.scRole === 'train').sort((a, b) => a.scPlace! - b.scPlace!);
      const now = queued.map((c) => c.id).join(',');
      if (!formed && race.safety.remaining < race.safety.duration - 12) { formed = true; order = now; continue; }
      if (formed && now !== order && queued.length === race.cars.length) swaps++;
      if (queued.length === race.cars.length) order = now;
    }
    expect(formed).toBe(true);
    expect(swaps).toBe(0);
    expect(race.safety.active).toBe(false);
    expect(race.events.some((e) => e.text.includes('GREEN FLAG'))).toBe(true);
    expect(coldest).toBeLessThan(0.9);
    // Limits are lifted after the restart.
    step();
    expect(race.cars.every((c) => c.scLimit === undefined)).toBe(true);
  });
});
