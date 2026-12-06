import { describe, expect, it } from 'vitest';
import { AdaptiveQuality, MAX_ADAPTIVE_LEVEL } from '../src/render/AdaptiveQuality';

function run(q: AdaptiveQuality, ms: number, seconds: number): void {
  for (let t = 0; t < seconds * 1000; t += ms) q.sample(ms);
}

describe('AdaptiveQuality', () => {
  it('stays put at a steady 60 fps', () => {
    const q = new AdaptiveQuality();
    run(q, 16.7, 30);
    expect(q.level).toBe(0);
  });

  it('steps down under sustained load, one level at a time', () => {
    const q = new AdaptiveQuality();
    run(q, 33, 3);
    expect(q.level).toBe(1);
    run(q, 33, 60);
    expect(q.level).toBe(MAX_ADAPTIVE_LEVEL);
  });

  it('ignores single hitches and background gaps', () => {
    const q = new AdaptiveQuality();
    for (let i = 0; i < 2000; i++) q.sample(i % 120 === 0 ? 250 : 16.7);
    expect(q.level).toBe(0);
  });

  it('steps back up once frames are on time again, backing off after a failed try', () => {
    const q = new AdaptiveQuality();
    run(q, 30, 4);
    expect(q.level).toBe(1);
    run(q, 16.7, 15);
    expect(q.level).toBe(0);
    // That step up was too optimistic: load returns at once.
    run(q, 30, 6);
    expect(q.level).toBe(1);
    // The next try waits longer than the first one did.
    run(q, 16.7, 10);
    expect(q.level).toBe(1);
    run(q, 16.7, 20);
    expect(q.level).toBe(0);
  });
});
