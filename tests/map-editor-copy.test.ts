import { describe, expect, it } from 'vitest';
import { copyOfMap } from '../src/ui/MapEditor';
import { testMap } from './helpers';

describe('Save as copy in the Track Editor', () => {
  it('stores the copy under a new id and leaves the original untouched', () => {
    const original = { ...testMap(), id: 'custom_orig', name: 'Hairpin Hell' };
    const copy = copyOfMap(original, 'Hairpin Hell', 'custom_new');
    expect(copy.id).toBe('custom_new');
    expect(copy.name).toBe('Hairpin Hell (copy)');
    expect(copy.points).toEqual(original.points);
    copy.points[0].x += 10;
    expect(original.points[0].x).not.toBe(copy.points[0].x);
    expect(original.id).toBe('custom_orig');
  });

  it('keeps a name the player already changed', () => {
    const edited = { ...testMap(), id: 'custom_orig', name: 'Hairpin Hell v2' };
    expect(copyOfMap(edited, 'Hairpin Hell', 'x').name).toBe('Hairpin Hell v2');
  });

  it('stays within the 60-character name limit', () => {
    const long = 'L'.repeat(60);
    const copy = copyOfMap({ ...testMap(), name: long }, long, 'x');
    expect(copy.name.length).toBeLessThanOrEqual(60);
    expect(copy.name.endsWith(' (copy)')).toBe(true);
  });

  it('gets a fresh id when none is given', () => {
    const map = { ...testMap(), id: 'custom_orig' };
    expect(copyOfMap(map, map.name).id).not.toBe('custom_orig');
  });
});

describe('Edit a copy of a built-in circuit', () => {
  it('every built-in copies into a valid custom track', async () => {
    const { BUILTIN_MAPS } = await import('../src/track/builtinMaps');
    const { validateMap } = await import('../src/track/MapFormat');
    for (const map of BUILTIN_MAPS) {
      const copy = copyOfMap(map, map.name);
      expect(copy.id.startsWith('builtin_'), map.name).toBe(false);
      const result = validateMap(copy);
      expect(result.errors, map.name).toEqual([]);
      expect(result.ok, map.name).toBe(true);
    }
  });
});
