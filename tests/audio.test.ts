import { describe, expect, it } from 'vitest';
import { skidIntensity } from '../src/audio/SoundManager';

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
});
