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

  it('needs a hit on every event; a miss replays the event', () => {
    const qte = new PitQte(() => 0.5);
    expect(qte.update(0.016, false, false)).toBe(QTE_NONE);
    expect(qte.view()).toBeNull();
    qte.update(0.001, true, false);
    // A press far from the green is a miss and keeps the same event.
    const v0 = qte.view()!;
    expect(angleGap(v0.pointer, v0.greenCenter)).toBeGreaterThan(v0.greenWidth / 2);
    expect(qte.update(0.001, true, true)).toBe(QTE_MISS);
    expect(qte.view()!.round).toBe(0);
    expect(qte.view()!.misses).toBe(1);
    expect(qte.view()!.paused).toBe(true);
    // Mashing during the stall after a miss does nothing.
    expect(qte.update(0.05, true, true)).toBe(QTE_NONE);
    // Hit every event dead centre.
    const grades: number[] = [];
    for (let i = 0; i < 20000 && grades.length < PIT_QTE_ROUNDS; i++) {
      const v = qte.view()!;
      const g = qte.update(0.002, true, !v.paused && angleGap(v.pointer, v.greenCenter) < 2);
      if (g !== QTE_NONE) grades.push(g);
    }
    expect(grades).toEqual([QTE_PERFECT, QTE_PERFECT, QTE_PERFECT]);
    expect(qte.view()!.results.length).toBe(PIT_QTE_ROUNDS);
    // Leaving the box resets it for the next stop.
    qte.update(0.02, false, false);
    expect(qte.view()).toBeNull();
    qte.update(0.02, true, false);
    expect(qte.view()!.results.length).toBe(0);
    expect(qte.view()!.misses).toBe(0);
  });

  it('moves on to the next event almost at once after a hit', () => {
    const qte = new PitQte(() => 0.5);
    qte.update(0.001, true, false);
    let grade = QTE_NONE;
    for (let i = 0; i < 20000 && grade === QTE_NONE; i++) {
      const v = qte.view()!;
      grade = qte.update(0.002, true, angleGap(v.pointer, v.greenCenter) < 2);
    }
    expect(qte.view()!.round).toBe(1);
    let waited = 0;
    while (qte.view()!.paused) { qte.update(0.01, true, false); waited += 0.01; }
    expect(waited).toBeLessThan(0.2);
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

  it('holds the car in its box until every crew event is hit', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitBoxS - 0.3), track.pitLane);
    const ctx = makeCtx(track, [car]);
    stepCar(car, input(), 0.02, ctx);
    expect(car.pitTimer).toBeGreaterThan(0);
    expect(car.pitJobs).toBe(PIT_QTE.rounds);
    // The service time runs out, but the car still waits for its crew.
    for (let i = 0; i < 300; i++) stepCar(car, input(), 0.02, ctx);
    expect(car.pitTimer).toBeGreaterThan(0);
    expect(car.serviced).toBe(false);
    // Misses never let it go …
    for (let i = 0; i < 5; i++) stepCar(car, input({ pitQte: QTE_MISS }), 0.02, ctx);
    expect(car.pitJobs).toBe(PIT_QTE.rounds);
    // … hits do.
    for (let i = 0; i < PIT_QTE.rounds; i++) stepCar(car, input({ pitQte: QTE_GOOD }), 0.02, ctx);
    expect(car.pitJobs).toBe(0);
    for (let i = 0; i < 300 && !car.serviced; i++) stepCar(car, input(), 0.02, ctx);
    expect(car.serviced).toBe(true);
  });

  it('the crew releases a car that never hits, but only after a long wait', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitBoxS - 0.3), track.pitLane);
    const ctx = makeCtx(track, [car]);
    let t = 0;
    while (!car.serviced && t < 30) {
      stepCar(car, input(t > 0.5 && Math.round(t / 0.02) % 10 === 0 ? { pitQte: QTE_MISS } : {}), 0.02, ctx);
      t += 0.02;
    }
    expect(car.serviced).toBe(true);
    expect(t).toBeGreaterThanOrEqual(PIT_QTE.releaseAfter);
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
      // Our driver hits the crew dial; the blocker's crew is still busy.
      stepCar(car, input({ laneChangeHeld: i < 10, throttle: 0.6, pitQte: car.pitTimer > 0 ? QTE_GOOD : 0 }), 0.02, ctx);
      blocker.pitStand = 0;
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
