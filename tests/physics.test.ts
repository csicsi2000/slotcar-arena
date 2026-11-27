import { beforeEach, describe, expect, it } from 'vitest';
import { emptyInput } from '../src/core/types';
import { createCar, deslot, PHYSICS, recoverDeslotted, resolveCarContacts, stepCar } from '../src/physics/CarPhysics';
import { disableDeslots, makeCtx, makeTrack } from './helpers';

beforeEach(() => disableDeslots());

const input = (overrides: Partial<ReturnType<typeof emptyInput>> = {}) => ({
  ...emptyInput(), ...overrides,
});

describe('lane changes', () => {
  it('switches lanes at the next marker while the button is held', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[0];
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 3), 0);
    car.speed = 10;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 60; i++) stepCar(car, input({ laneChangeHeld: true, throttle: 0.4 }), 0.02, ctx);
    expect(car.lane).toBe(1);
  });

  it('remembers a short press until the marker is reached', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[0];
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 2), 0);
    car.speed = 12;
    const ctx = makeCtx(track, [car]);
    stepCar(car, input({ laneChangeHeld: true }), 0.02, ctx);
    for (let i = 0; i < 60; i++) stepCar(car, input(), 0.02, ctx);
    expect(car.lane).toBe(1);
  });

  it('refuses to change into a lane occupied at the marker', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[0];
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 3), 0);
    car.speed = 10;
    const rival = createCar(1, 'P2', 1, track, zone.s, 1);
    rival.speed = 10;
    const ctx = makeCtx(track, [car, rival]);
    for (let i = 0; i < 60; i++) {
      stepCar(car, input({ laneChangeHeld: true }), 0.02, ctx);
      stepCar(rival, input(), 0.02, ctx);
    }
    expect(car.lane).toBe(0);
  });

  it('honours one-way markers', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones.find((z) => z.dir === -1)!;
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 3), 0);
    car.speed = 10;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 60; i++) stepCar(car, input({ laneChangeHeld: true }), 0.02, ctx);
    expect(car.lane).toBe(0);
  });
});

describe('box / pit lane', () => {
  it('can be entered by holding lane change beside another car', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones.find((z) => z.dir === 1)!;
    expect(track.inPitZone(zone.s)).toBe(true);
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 3), track.roadEdgeLane);
    car.speed = 10;
    // A rival alongside in the adjacent road lane must not block pit entry.
    const rival = createCar(1, 'P2', 1, track, zone.s, 0);
    rival.speed = 10;
    const ctx = makeCtx(track, [car, rival]);
    let entered = false;
    for (let i = 0; i < 60 && !entered; i++) {
      stepCar(car, input({ laneChangeHeld: true }), 0.02, ctx);
      entered = car.targetLane === track.pitLane;
    }
    expect(entered).toBe(true);
    expect(car.inPit).toBe(true);
  });

  it('can be entered with the pit request while another car is alongside', () => {
    const track = makeTrack();
    const rival = createCar(1, 'P2', 1, track, 0.1 * track.length, 0);
    const car = createCar(0, 'P1', 0, track, 0.1 * track.length, track.roadEdgeLane);
    car.speed = 12;
    const ctx = makeCtx(track, [car, rival]);
    stepCar(car, input({ pitToggle: true }), 0.02, ctx);
    expect(car.targetLane).toBe(track.pitLane);
  });

  it('merges back into the outer road lane automatically at the end', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, track.wrapS(track.pitExitS - 4), track.pitLane);
    car.speed = 12;
    const ctx = makeCtx(track, [car]);
    let merged = false;
    for (let i = 0; i < 160; i++) {
      stepCar(car, input(), 0.02, ctx);
      if (car.lane === track.roadEdgeLane && !car.inPit) { merged = true; break; }
    }
    expect(merged).toBe(true);
  });

  it('scales acceleration with the analog throttle', () => {
    const track = makeTrack();
    const low = createCar(0, 'Low', 0, track, 10, 0);
    const high = createCar(1, 'High', 1, track, 10, 1);
    const ctx = makeCtx(track, [low, high]);
    for (let i = 0; i < 25; i++) {
      stepCar(low, input({ throttle: 0.25 }), 0.02, ctx);
      stepCar(high, input({ throttle: 1 }), 0.02, ctx);
    }
    expect(high.speed).toBeGreaterThan(low.speed * 2);
  });

  it('caps speed and services tyres while in the box lane', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.1 * track.length, track.pitLane);
    car.wear = 0.5;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 20; i++) stepCar(car, input({ throttle: 1 }), 0.02, ctx);
    expect(car.speed).toBeLessThanOrEqual(PHYSICS.pitSpeed + 1e-6);
    expect(car.wear).toBeLessThan(0.5);
  });
});

describe('car-to-car contact', () => {
  it('never lets a faster car pass a slower car in the same lane', () => {
    const track = makeTrack();
    const rear = createCar(0, 'Rear', 0, track, 50, 0);
    const front = createCar(1, 'Front', 1, track, 54.6, 0);
    rear.speed = 30;
    front.speed = 0;
    const ctx = makeCtx(track, [rear, front]);
    for (let i = 0; i < 120; i++) {
      rear.speed = 30;
      rear.s = track.wrapS(rear.s + 0.6);
      resolveCarContacts([rear, front], ctx);
      expect(track.forwardDistance(rear.s, front.s)).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-6);
    }
  });

  it('lets cars in different lanes run side by side', () => {
    const track = makeTrack();
    const a = createCar(0, 'A', 0, track, 50, 0);
    const b = createCar(1, 'B', 1, track, 50, 1);
    a.speed = 20;
    b.speed = 20;
    const ctx = makeCtx(track, [a, b]);
    resolveCarContacts([a, b], ctx);
    // They are laterally separated, so no longitudinal clamp is applied.
    expect(a.s).toBe(50);
    expect(b.s).toBe(50);
  });

  it('penalises an unsafe lane change into an occupied lane', () => {
    const track = makeTrack();
    const changer = createCar(0, 'Changer', 0, track, 50, 0);
    const victim = createCar(1, 'Victim', 1, track, 51, 1);
    changer.targetLane = 1;
    changer.laneT = 0.5;
    changer.lateral = (track.laneOffset(0) + track.laneOffset(1)) / 2;
    changer.speed = 20;
    victim.speed = 20;
    const penalties: string[] = [];
    const ctx = makeCtx(track, [changer, victim]);
    ctx.addPenalty = (car, seconds, reason) => penalties.push(reason);
    resolveCarContacts([changer, victim], ctx);
    expect(penalties.some((p) => p.includes('Unsafe lane change'))).toBe(true);
  });
});

describe('deslot and recovery', () => {
  it('recovers a deslotted car onto the road with a penalty', () => {
    const track = makeTrack();
    const car = createCar(0, 'P1', 0, track, 0.3 * track.length, 0);
    car.speed = 20;
    const ctx = makeCtx(track, [car]);
    deslot(car, ctx, 'test');
    expect(car.deslotted).toBe(true);
    const recovered = recoverDeslotted(
      car, track, track.pointAt(0.3 * track.length, track.laneOffset(0)),
      ctx.addPenalty, ctx.emit,
    );
    expect(recovered).toBe(true);
    expect(car.deslotted).toBe(false);
    expect(car.lane).toBe(0);
    expect(car.recoverGrace).toBeGreaterThan(0);
    expect(car.penalties.length).toBeGreaterThan(0);
  });
});
