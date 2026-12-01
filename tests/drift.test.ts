import { describe, expect, it } from 'vitest';
import { driftAngle, skidIntensity } from '../src/core/types';

describe('driftAngle — the Carrera-style tail-out curve', () => {
  it('does nothing at parking speeds or on straights', () => {
    expect(driftAngle(0.1, 1, 1, 3)).toBe(0);
    expect(driftAngle(0, 1, 1, 40)).toBe(0);
  });

  it('starts hanging the tail out before the grip limit is reached', () => {
    // A right-hand corner taken merely fast: no sustained slide yet, but the
    // corner already eats 80% of the grip budget — the car must look drifty.
    const calm = driftAngle(0.05, 0, 0.4, 40);
    const brisk = driftAngle(0.05, 0, 0.8, 40);
    expect(calm).toBe(0);
    expect(brisk).toBeGreaterThan(0.02);
    expect(brisk).toBeLessThan(driftAngle(0.05, 1, 1.4, 40));
  });

  it('grows with speed, and points into the corner', () => {
    const slow = Math.abs(driftAngle(0.05, 0.9, 1.2, 15));
    const fast = Math.abs(driftAngle(0.05, 0.9, 1.2, 55));
    expect(fast).toBeGreaterThan(slow);
    expect(Math.sign(driftAngle(0.05, 0.9, 1.2, 40))).toBe(1);
    expect(Math.sign(driftAngle(-0.05, 0.9, 1.2, 40))).toBe(-1);
  });

  it('agrees with the tyre-smoke curve at the limit', () => {
    // Both effects must switch on in the same window so the driver sees and
    // hears the drift at the same time.
    const slide = 1;
    const gripLoad = 1.2;
    const speed = 40;
    expect(skidIntensity(slide, gripLoad, speed)).toBeGreaterThan(0.5);
    expect(Math.abs(driftAngle(0.05, slide, gripLoad, speed))).toBeGreaterThan(0.1);
    // And both are quiet in a calm corner.
    expect(skidIntensity(0, 0.35, speed)).toBe(0);
    expect(Math.abs(driftAngle(0.05, 0, 0.35, speed))).toBeLessThan(0.005);
  });
});
