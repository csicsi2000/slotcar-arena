import { describe, expect, it } from 'vitest';
import { CAR_DESIGNS } from '../src/core/types';
import {
  PROFILE_KEY, defaultProfile, loadProfile, sanitizeProfile, saveProfile, type ProfileStorage,
} from '../src/core/Profile';

function memory(initial: Record<string, string> = {}): ProfileStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = v; },
  };
}

describe('player profile', () => {
  it('round-trips name, paint and body through storage', () => {
    const store = memory();
    saveProfile({ name: 'Zoe', colorIndex: 3, design: 5, setup: { magnet: 0.5, gear: 0.5 } }, store);
    expect(loadProfile(store)).toEqual({ name: 'Zoe', colorIndex: 3, design: 5, setup: { magnet: 0.5, gear: 0.5 } });
  });

  it('falls back to defaults for a missing or corrupt entry', () => {
    expect(loadProfile(memory())).toEqual(defaultProfile());
    expect(loadProfile(memory({ [PROFILE_KEY]: '{not json' }))).toEqual(defaultProfile());
  });

  it('migrates the racer name saved before profiles existed', () => {
    expect(loadProfile(memory({ 'slotcar.name': 'Old Timer' })).name).toBe('Old Timer');
  });

  it('clamps untrusted values from storage or the network', () => {
    const p = sanitizeProfile({ name: '   x'.repeat(20), colorIndex: 99, design: -4 });
    expect(p.name.length).toBeLessThanOrEqual(18);
    expect(p.colorIndex).toBe(0);
    expect(p.design).toBeGreaterThanOrEqual(0);
    expect(p.design).toBeLessThan(CAR_DESIGNS.length);
    expect(sanitizeProfile({ name: '', colorIndex: 2, design: 6 })).toEqual({ name: 'Player 1', colorIndex: 2, design: 6, setup: { magnet: 0.5, gear: 0.5 } });
  });
});
