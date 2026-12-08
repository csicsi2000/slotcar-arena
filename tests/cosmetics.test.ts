import { describe, expect, it } from 'vitest';
import {
  allowedCosmetics, COSMETIC_SLOTS, cosmeticsKey, DEFAULT_COSMETICS, FINISHES, HORNS, isDefaultCosmetics,
  isUnlocked, LIVERIES, RACING_NUMBERS, racingNumberLabel, sanitizeCosmetics, unlockedItems, type UnlockState,
} from '../src/core/Cosmetics';
import { HORN_VOICES } from '../src/audio/SoundManager';
import { validateNetMessage } from '../src/net/validate';
import { SnapshotDecoder, SnapshotEncoder } from '../src/net/SnapshotDelta';
import { RaceManager } from '../src/game/RaceManager';
import type { Cosmetics } from '../src/core/Cosmetics';
import type { CarVisual } from '../src/core/types';
import { makeTrack } from './helpers';
import { sanitizeProfile } from '../src/core/Profile';
import { cosmeticsPickerHtml } from '../src/ui/CosmeticsPicker';
import type { MedalTier } from '../src/game/RaceEvents';

const none: UnlockState = { achievements: new Set(), medalCount: () => 0 };
function state(achievements: string[], medals: Partial<Record<MedalTier, number>> = {}): UnlockState {
  return { achievements: new Set(achievements), medalCount: (tier) => medals[tier] ?? 0 };
}

describe('cosmetics catalogue', () => {
  it('every slot has exactly one free default and unique ids', () => {
    for (const { slot, items } of COSMETIC_SLOTS) {
      expect(new Set(items.map((i) => i.id)).size, slot).toBe(items.length);
      const free = items.filter((i) => i.unlock.kind === 'free').map((i) => i.id);
      expect(free, slot).toEqual([DEFAULT_COSMETICS[slot]]);
    }
    expect(FINISHES.length).toBeGreaterThanOrEqual(4);
    expect(LIVERIES.length).toBeGreaterThanOrEqual(3);
    expect(RACING_NUMBERS.length).toBeGreaterThanOrEqual(4);
  });

  it('every horn in the catalogue has a synthesized voice', () => {
    expect(Object.keys(HORN_VOICES).sort()).toEqual(HORNS.map((h) => h.id).sort());
  });

  it('labels and keys', () => {
    expect(racingNumberLabel(undefined, 3)).toBe('4');
    expect(racingNumberLabel({ ...DEFAULT_COSMETICS, number: 77 }, 3)).toBe('77');
    expect(cosmeticsKey(undefined)).toBe(cosmeticsKey(DEFAULT_COSMETICS));
    expect(isDefaultCosmetics(DEFAULT_COSMETICS)).toBe(true);
    expect(isDefaultCosmetics({ ...DEFAULT_COSMETICS, livery: 'twin' })).toBe(false);
  });
});

describe('cosmetics validation', () => {
  it('maps unknown or malformed values onto the defaults', () => {
    expect(sanitizeCosmetics(null)).toEqual(DEFAULT_COSMETICS);
    expect(sanitizeCosmetics([1, 2])).toEqual(DEFAULT_COSMETICS);
    expect(sanitizeCosmetics({ finish: 'rainbow', horn: 'air', number: '7', livery: { x: 1 } }))
      .toEqual({ ...DEFAULT_COSMETICS, horn: 'air' });
    expect(sanitizeCosmetics({ finish: 'chrome', horn: 'truck', number: 7, livery: 'twin', extra: 'x' }))
      .toEqual({ finish: 'chrome', horn: 'truck', number: 7, livery: 'twin' });
  });

  it('locked choices fall back to the default; unlocked ones stay', () => {
    const want = { finish: 'chrome', horn: 'air', number: 7, livery: 'pinstripe' };
    expect(allowedCosmetics(want, none)).toEqual(DEFAULT_COSMETICS);
    expect(allowedCosmetics(want, state(['weekend-win', 'first-win']))).toEqual({ ...DEFAULT_COSMETICS, finish: 'chrome', number: 7 });
    expect(allowedCosmetics(want, state(['weekend-win', 'first-win', 'honk-100'], { gold: 1 }))).toEqual(want);
  });

  it('medal-count unlocks need enough circuits at that tier or better', () => {
    const gold = FINISHES.find((f) => f.id === 'gold')!.unlock;
    expect(isUnlocked(gold, state([], { gold: 2 }))).toBe(false);
    expect(isUnlocked(gold, state([], { gold: 3 }))).toBe(true);
    expect(unlockedItems(none)).toEqual([]);
    expect(unlockedItems(state([], { gold: 3, bronze: 3 })).map((u) => u.item.id)).toEqual(expect.arrayContaining(['gold', 'beep', 'pinstripe']));
  });

  it('inbound hello, profile and car cosmetics are sanitized (unknown values fall back)', () => {
    const hello = validateNetMessage({ type: 'hello', name: 'Ann', cosmetics: { finish: 'glow', horn: 'kazoo', number: 999, livery: 'side' } });
    expect(hello).toMatchObject({ type: 'hello', cosmetics: { finish: 'glow', horn: 'classic', number: 0, livery: 'side' } });
    const profile = validateNetMessage({ type: 'profile', name: 'Ann', colorIndex: 2, design: 1, cosmetics: { finish: '<script>' } });
    expect(profile).toMatchObject({ type: 'profile', cosmetics: DEFAULT_COSMETICS });
    // Older peers send none: nothing is invented.
    expect(validateNetMessage({ type: 'hello', name: 'Ann' })).not.toHaveProperty('cosmetics');
    expect(validateNetMessage({ type: 'hello', name: 'Ann', cosmetics: 'chrome' })).not.toHaveProperty('cosmetics');
  });

  it('car cosmetics in a snapshot survive the wire and its validation', () => {
    const race = new RaceManager(makeTrack());
    const look: Cosmetics = { finish: 'matte', horn: 'squeeze', number: 13, livery: 'centre' };
    race.addCar(0, 'Ann', 0, false, 1, undefined, look);
    race.addCar(1, 'Bob', 1, false, 2, undefined, { finish: 'lava' } as unknown as Cosmetics);
    race.addCar(2, 'Cat', 2);
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    const wire = JSON.parse(JSON.stringify(enc.encode(race.snapshot())));
    const msg = validateNetMessage({ type: 'state', snapshot: dec.decode(wire, 1), n: 1 });
    const cars = (msg as { snapshot: { cars: CarVisual[] } }).snapshot.cars;
    expect(cars.find((c) => c.id === 0)?.cosmetics).toEqual(look);
    expect(cars.find((c) => c.id === 1)?.cosmetics).toEqual(DEFAULT_COSMETICS);
    expect(cars.find((c) => c.id === 2)?.cosmetics).toBeUndefined();
  });

  it('the saved profile keeps cosmetics, cleaned', () => {
    expect(sanitizeProfile({ name: 'Ann', cosmetics: { finish: 'metallic', horn: 'nope' } }).cosmetics)
      .toEqual({ ...DEFAULT_COSMETICS, finish: 'metallic' });
    expect(sanitizeProfile({ name: 'Ann' })).not.toHaveProperty('cosmetics');
  });
});

describe('racer card picker', () => {
  it('shows locked items greyed with their condition, the current one pressed', () => {
    const html = cosmeticsPickerHtml({ ...DEFAULT_COSMETICS, horn: 'air' }, state(['honk-100']));
    expect(html).toMatch(/aria-disabled="true"[^>]*data-value="chrome"|data-value="chrome"[^>]*aria-disabled="true"/);
    expect(html).toContain('Win the race of a full race weekend');
    expect(html).toMatch(/data-value="air"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-value="air"/);
  });
});

describe('cosmetics on the car model', () => {
  it('a livery and a finish add at most one draw call to the car', async () => {
    const THREE = await import('three');
    if (!(globalThis as { document?: unknown }).document) {
      const ctx = new Proxy({}, {
        get: (_t, key) => (key === 'createLinearGradient' || key === 'createRadialGradient')
          ? () => ({ addColorStop() {} })
          : key === 'measureText' ? () => ({ width: 10 }) : () => {},
        set: () => true,
      });
      (globalThis as { document?: unknown }).document = {
        createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
      };
    }
    const { CarRenderer } = await import('../src/render/CarRenderer');
    const draws = (root: InstanceType<typeof THREE.Object3D>) => {
      let n = 0;
      root.traverseVisible((o) => {
        const m = o as InstanceType<typeof THREE.Mesh>;
        if (m.isMesh) n += Array.isArray(m.material) ? m.geometry.groups.length : 1;
      });
      return n;
    };
    const renderer = new CarRenderer();
    for (const style of [0, 1, 2, 3]) {
      const plain = renderer.buildModel(1, style);
      const dressed = renderer.buildModel(1, style, { finish: 'glow', horn: 'air', number: 77, livery: 'pinstripe' });
      expect(draws(dressed.group), `style ${style}`).toBeLessThanOrEqual(draws(plain.group) + 1);
      plain.dispose();
      dressed.dispose();
    }
  });
});
