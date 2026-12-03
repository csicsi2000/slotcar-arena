import { beforeEach, describe, expect, it } from 'vitest';
import { emptyInput } from '../src/core/types';
import { createCar, PIT_QTE, stepCar } from '../src/physics/CarPhysics';
import {
  angleGap, gradeQte, PitQte, PIT_QTE_ROUNDS, QTE_GOOD, QTE_MISS, QTE_NONE, QTE_PERFECT,
} from '../src/game/PitQte';
import { disableDeslots, makeCtx, makeTrack } from './helpers';

beforeEach(() => disableDeslots());

const input = (overrides: Partial<ReturnType<typeof emptyInput>> = {}) => ({ ...emptyInput(), ...overrides });

describe('pit-crew quick-time event', () => {
  it('grades the pointer against the green sector', () => {
    expect(angleGap(350, 10)).toBeCloseTo(20);
    expect(gradeQte(200, 200, 60, 16)).toBe(QTE_PERFECT);
    expect(gradeQte(220, 200, 60, 16)).toBe(QTE_GOOD);
    expect(gradeQte(240, 200, 60, 16)).toBe(QTE_MISS);
    // Wraps round 12 o'clock.
    expect(gradeQte(355, 5, 60, 16)).toBe(QTE_GOOD);
  });

  it('plays a few rounds while the car is in its box, then rests', () => {
    const qte = new PitQte(() => 0.5);
    expect(qte.update(0.016, false, false)).toBe(QTE_NONE);
    expect(qte.view()).toBeNull();
    const grades: number[] = [];
    for (let i = 0; i < 400; i++) {
      const g = qte.update(0.02, true, i % 40 === 39);
      if (g !== QTE_NONE) grades.push(g);
    }
    expect(grades.length).toBe(PIT_QTE_ROUNDS);
    expect(qte.view()!.results.length).toBe(PIT_QTE_ROUNDS);
    // Leaving the box resets it for the next stop.
    qte.update(0.02, false, false);
    expect(qte.view()).toBeNull();
    qte.update(0.02, true, false);
    expect(qte.view()!.results.length).toBe(0);
  });

  it('a stop pressed exactly on the green is perfect', () => {
    const qte = new PitQte(() => 0.5);
    qte.update(0.001, true, false);
    const target = qte.view()!.greenCenter;
    let grade = QTE_NONE;
    for (let i = 0; i < 2000 && grade === QTE_NONE; i++) {
      const v = qte.view()!;
      grade = qte.update(0.001, true, angleGap(v.pointer, target) < 1);
    }
    expect(grade).toBe(QTE_PERFECT);
  });

  it('shortens or lengthens the stop on the host', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.pitBoxS, track.pitLane);
    const ctx = makeCtx(track, [car]);
    car.pitTimer = 4;
    stepCar(car, input({ pitQte: QTE_PERFECT }), 0, ctx);
    expect(car.pitTimer).toBeCloseTo(4 * PIT_QTE.perfect);
    stepCar(car, input({ pitQte: QTE_MISS }), 0, ctx);
    expect(car.pitTimer).toBeCloseTo(4 * PIT_QTE.perfect + PIT_QTE.miss);
  });
});

describe('second box line', () => {
  it('a fresh lane-change press before the branch takes the outer line', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitEntryS - 6), track.roadEdgeLane);
    car.speed = 15;
    const ctx = makeCtx(track, [car]);
    // Hold to enter the box …
    for (let i = 0; i < 25; i++) stepCar(car, input({ laneChangeHeld: true, throttle: 0.5 }), 0.02, ctx);
    expect(car.targetLane === track.pitLane || car.lane === track.pitLane).toBe(true);
    // … release, press again before the branch point.
    for (let i = 0; i < 5; i++) stepCar(car, input({ throttle: 0.5 }), 0.02, ctx);
    let tookLine2 = false;
    for (let i = 0; i < 200; i++) {
      stepCar(car, input({ laneChangeHeld: true, throttle: 0.5 }), 0.02, ctx);
      if (car.lane === track.pitLane2) { tookLine2 = true; break; }
    }
    expect(tookLine2).toBe(true);
    expect(car.lateral).toBeCloseTo(track.pitOffset2, 3);
  });

  it('holding the button through the entry stays on the first line', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitEntryS - 6), track.roadEdgeLane);
    car.speed = 15;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 150; i++) {
      stepCar(car, input({ laneChangeHeld: true, throttle: 0.5 }), 0.02, ctx);
      if (car.pitTimer > 0) break;
    }
    expect(car.lane).toBe(track.pitLane);
  });

  it('passes a car stopped at the first box and is serviced at its own', () => {
    const track = makeTrack();
    const blocker = createCar(1, 'P2', 1, track, track.pitBoxS, track.pitLane);
    blocker.pitTimer = 30;
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitSwitchS - 4), track.pitLane);
    car.speed = 12;
    const ctx = makeCtx(track, [car, blocker]);
    let serviced = false;
    for (let i = 0; i < 1500 && !serviced; i++) {
      stepCar(car, input({ laneChangeHeld: i < 10, throttle: 0.6 }), 0.02, ctx);
      stepCar(blocker, input(), 0.02, ctx);
      serviced = car.serviced;
    }
    expect(serviced).toBe(true);
    expect(blocker.pitTimer).toBeGreaterThan(0);
    // It merges back onto the road on its own.
    for (let i = 0; i < 400 && car.inPit; i++) stepCar(car, input({ throttle: 0.6 }), 0.02, ctx);
    expect(car.inPit).toBe(false);
    expect(car.lane).toBe(track.roadEdgeLane);
  });
});
