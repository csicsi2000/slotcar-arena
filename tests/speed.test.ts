import { describe, expect, it } from 'vitest';
import { emptyInput } from '../src/core/types';
import { createCar, PHYSICS, stepCar } from '../src/physics/CarPhysics';
import { makeCtx, makeTrack } from './helpers';

describe('speed tuning', () => {
  it('uses the faster acceleration, lift-off braking and cornering tuning', () => {
    expect(PHYSICS.acceleration).toBeGreaterThan(30);
    expect(PHYSICS).not.toHaveProperty('brakeForce');
    expect(PHYSICS.motorBrake).toBeGreaterThan(30);
    expect(PHYSICS.grip).toBeGreaterThan(5);
  });

  it('switches lanes at racing speed without deslotting', () => {
    const track = makeTrack();
    const zone = track.laneChangeZones[0];
    const car = createCar(0, 'P1', 0, track, track.wrapS(zone.s - 5), 0);
    car.speed = 40; // 144 km/h — would have been near the old global speed cap
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 60; i++) {
      stepCar(car, { ...emptyInput(), laneChangeHeld: true }, 1 / 60, ctx);
      if (car.deslotted) break;
    }
    expect(car.deslotted).toBe(false);
    expect(car.lane).toBe(1);
  });

  it('keeps the corner speed limit consistent with the base grip', () => {
    // The HUD corner warning and the AI both rely on cornerSpeedLimit's
    // default grip matching the physics grip; if one is re-tuned without the
    // other, corner targets drift away from the real deslot threshold.
    const track = makeTrack();
    for (const frac of [0.05, 0.25, 0.5, 0.75]) {
      const s = frac * track.length;
      const expected = Math.sqrt((PHYSICS.grip * 9.81) / Math.abs(track.curvatureAt(s)));
      expect(track.cornerSpeedLimit(s)).toBeCloseTo(expected, 1);
    }
  });

  it('carries well past the corner target without deslotting', () => {
    // 1.35x the HUD/AI corner target used to be past the deslot threshold;
    // the wider grip margin must let the player keep the car in the slot.
    const track = makeTrack();
    let bendS = 0;
    for (const sample of track.samples) {
      if (Math.abs(sample.curvature) > Math.abs(track.sampleAt(bendS).curvature)) bendS = sample.s;
    }
    const car = createCar(0, 'P1', 0, track, bendS, 0);
    car.speed = track.cornerSpeedLimit(bendS) * 1.35;
    const ctx = makeCtx(track, [car]);
    for (let i = 0; i < 20 && !car.deslotted; i++) {
      stepCar(car, { ...emptyInput() }, 1 / 60, ctx);
    }
    expect(car.deslotted).toBe(false);
  });

  it('exceeds the old speed cap on a straight without deslotting', () => {
    const track = makeTrack();
    // s = 60 is mid-straight on the test oval (the old 46 m/s global cap was
    // barely reachable; the new tuning must sustain well past it).
    const car = createCar(0, 'P1', 0, track, 60, 0);
    car.speed = 52;
    const ctx = makeCtx(track, [car]);
    let max = 0;
    for (let i = 0; i < 45 && !car.deslotted; i++) {
      stepCar(car, { ...emptyInput() }, 1 / 60, ctx);
      max = Math.max(max, car.speed);
    }
    expect(car.deslotted).toBe(false);
    expect(max).toBeGreaterThan(46);
  });
});
