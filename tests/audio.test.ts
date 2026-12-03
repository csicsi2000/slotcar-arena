import { describe, expect, it } from 'vitest';
import { skidIntensity } from '../src/core/types';
import { hornLevel } from '../src/audio/SoundManager';

describe('tyre-squeal feedback', () => {
  it('stays quiet well below the grip limit and at walking speed', () => {
    expect(skidIntensity(0, 0.3, 40)).toBe(0);
    expect(skidIntensity(0, 0.9, 2)).toBe(0);
  });

  it('starts before the car slides and grows as it approaches the limit', () => {
    const early = skidIntensity(0, 0.7, 40);
    expect(early).toBeGreaterThan(0);
    expect(skidIntensity(0, 0.95, 40)).toBeGreaterThan(early);
    expect(skidIntensity(1, 1.5, 40)).toBe(1);
  });

  it('kicks in from half the grip budget so the limit is heard early', () => {
    // Half the available grip already whispers — the warning must precede
    // the slide, not arrive with it.
    expect(skidIntensity(0, 0.5, 40)).toBeGreaterThan(0);
    expect(skidIntensity(0, 0.5, 40)).toBeLessThan(skidIntensity(0, 0.7, 40));
  });
});

describe('horn', () => {
  it('is loudest in your own car and fades with distance for rivals', () => {
    expect(hornLevel(true, 0)).toBe(1);
    expect(hornLevel(false, 5)).toBeGreaterThan(hornLevel(false, 60));
    expect(hornLevel(false, 5)).toBeLessThan(1);
    expect(hornLevel(false, 1e6)).toBeGreaterThan(0);
  });
});
