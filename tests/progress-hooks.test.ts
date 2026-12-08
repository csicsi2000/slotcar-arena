import { describe, expect, it } from 'vitest';
import type { AchievementStorage } from '../src/game/Achievements';
import { Progression } from '../src/game/Progression';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';

function memory(): AchievementStorage {
  const data: Record<string, string> = {};
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
}

describe('local progress events', () => {
  it('a time-trial medal and a boosted pass feed the local achievements', () => {
    const p = new Progression(memory(), false);
    expect(p.tracker.isUnlocked('medal-first')).toBe(false);
    p.record({ type: 'medal', carId: 0, circuit: BUILTIN_MAPS[0].id, medal: 'author' }, 0);
    expect(p.tracker.isUnlocked('medal-first')).toBe(true);
    expect(p.tracker.isUnlocked('author-any')).toBe(true);
    expect(p.tracker.medalCount('gold')).toBe(1);
    p.record({ type: 'boostOvertake', carId: 0, passedId: 3 }, 0);
    expect(p.tracker.isUnlocked('boost-pass')).toBe(true);
  });

  it("ignores another car's events", () => {
    const p = new Progression(memory(), false);
    p.record({ type: 'boostOvertake', carId: 5, passedId: 0 }, 0);
    expect(p.tracker.isUnlocked('boost-pass')).toBe(false);
  });

  it('gold on every built-in circuit unlocks Golden Touch', () => {
    const p = new Progression(memory(), false);
    for (const map of BUILTIN_MAPS) p.record({ type: 'medal', carId: 0, circuit: map.id, medal: 'gold' }, 0, true);
    expect(p.tracker.isUnlocked('gold-all')).toBe(true);
  });
});
