import { beforeEach, describe, expect, it } from 'vitest';
import { emptyInput, type CarState } from '../src/core/types';
import { createCar, DRAFT, resolveCarContacts, stepCar, updateDrafting } from '../src/physics/CarPhysics';
import { disableDeslots, makeCtx, makeTrack } from './helpers';

beforeEach(() => disableDeslots());

const full = { ...emptyInput(), throttle: 1 };
const DT = 1 / 60;

/** Simulate like RaceManager: draft first, then move, then contacts. */
function simulate(track: ReturnType<typeof makeTrack>, cars: CarState[], seconds: number, safetyActive = false): void {
  const ctx = { ...makeCtx(track, cars), safetyActive, safetySpeed: 20 };
  for (let i = 0; i < seconds / DT; i++) {
    updateDrafting(cars, ctx, DT);
    for (const car of cars) stepCar(car, full, DT, ctx);
    resolveCarContacts(cars, ctx);
  }
}

describe('slipstream', () => {
  it('lets a chaser close on an equal car ahead', () => {
    const track = makeTrack();
    const chaser = createCar(0, 'Chaser', 0, track, 100, 0);
    const leader = createCar(1, 'Leader', 1, track, 114, 0);
    chaser.speed = 40;
    leader.speed = 40;
    simulate(track, [chaser, leader], 4);
    expect(chaser.draft).toBeGreaterThan(0.5);
    expect(track.forwardDistance(chaser.s, leader.s)).toBeLessThan(10);
  });

  it('gives no tow beyond its range', () => {
    const track = makeTrack();
    const chaser = createCar(0, 'Chaser', 0, track, 100, 0);
    const leader = createCar(1, 'Leader', 1, track, 100 + DRAFT.range + 10, 0);
    chaser.speed = 40;
    leader.speed = 40;
    simulate(track, [chaser, leader], 0.5);
    expect(chaser.draft).toBe(0);
  });

  it('switches off under the safety car', () => {
    const track = makeTrack();
    const chaser = createCar(0, 'Chaser', 0, track, 100, 0);
    const leader = createCar(1, 'Leader', 1, track, 108, 0);
    chaser.speed = 20;
    leader.speed = 20;
    simulate(track, [chaser, leader], 1, true);
    expect(chaser.draft).toBe(0);
  });
});

describe('bump drafting', () => {
  it('runs a coupled pair faster than a lone car', () => {
    const track = makeTrack();
    const solo = createCar(2, 'Solo', 2, track, 100, 1);
    simulate(track, [solo], 12);

    const pusher = createCar(0, 'Pusher', 0, track, 100, 0);
    const pushed = createCar(1, 'Pushed', 1, track, 104.2, 0);
    simulate(track, [pusher, pushed], 12);

    expect(pushed.tandem).toBeGreaterThan(0.9);
    expect(pusher.tandem).toBeGreaterThan(0.9);
    expect(pushed.speed).toBeGreaterThan(solo.speed * 1.05);
  });
});
