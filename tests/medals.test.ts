import { afterEach, describe, expect, it } from 'vitest';
import { PHYSICS } from '../src/physics/CarPhysics';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import {
  BEST_MEDALS_KEY, authorRevealed, bestMedal, clearReferenceMemory, computeReferenceLap, ensureReference,
  knownMedalTimes, loadMedalBook, loadReference, mapLayoutHash, MEDAL_GAPS, medalCounts, medalForLap, medalGhost,
  medalRank, medalTimesFromReference, nextMedal, pinnedReference, recordMedalLap, referenceKey, saveReference,
  scaleGhostFrames, type MedalStorage,
} from '../src/game/Medals';
import { PINNED_MEDALS } from '../src/game/medalTable';
import { GHOST_STEP, ghostTimeAtDistance } from '../src/game/Ghost';
import { progressEvents } from '../src/game/ProgressEvents';
import { testMap } from './helpers';

function memory(initial: Record<string, string> = {}): MedalStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = v; },
    removeItem: (k) => { delete data[k]; },
  };
}

afterEach(() => clearReferenceMemory());

describe('medal targets', () => {
  it('derives author, gold, silver and bronze from the reference, each slower than the last', () => {
    const m = medalTimesFromReference(20.004);
    expect(m.author).toBe(20.01);
    expect(m.gold).toBe(20.9); // 20.004 × 1.04 = 20.80 → up to the tenth
    expect(m.silver).toBe(22.1);
    expect(m.bronze).toBe(24.1);
    expect(m.author).toBeLessThan(m.gold);
    expect(m.gold).toBeLessThan(m.silver);
    expect(m.silver).toBeLessThan(m.bronze);
    // Rounding only ever makes a target easier than its gap.
    for (const medal of ['gold', 'silver', 'bronze'] as const) {
      expect(m[medal]).toBeGreaterThanOrEqual(20.004 * MEDAL_GAPS[medal]);
      expect(m[medal] - 20.004 * MEDAL_GAPS[medal]).toBeLessThan(0.1 + 1e-9);
    }
  });

  it('awards the best medal a lap time beats', () => {
    const m = medalTimesFromReference(20);
    expect(medalForLap(25, m)).toBeNull();
    expect(medalForLap(m.bronze, m)).toBe('bronze');
    expect(medalForLap(m.silver - 0.01, m)).toBe('silver');
    expect(medalForLap(m.gold, m)).toBe('gold');
    expect(medalForLap(19.5, m)).toBe('author');
    expect(medalForLap(0, m)).toBeNull();
  });

  it('chases medals in order and reveals the author time only after gold', () => {
    expect(nextMedal(null)).toBe('bronze');
    expect(nextMedal('silver')).toBe('gold');
    expect(nextMedal('gold')).toBe('author');
    expect(nextMedal('author')).toBeNull();
    expect(authorRevealed('silver')).toBe(false);
    expect(authorRevealed('gold')).toBe(true);
    expect(medalRank(null)).toBe(0);
    expect(medalRank('author')).toBe(4);
  });
});

describe('layout identity', () => {
  it('ignores the name, author, theme and description but not the geometry', () => {
    const map = testMap();
    const base = mapLayoutHash(map);
    expect(mapLayoutHash({ ...map, name: 'Renamed', author: 'x', theme: 'night', description: 'y', id: 'other' })).toBe(base);
    expect(mapLayoutHash({ ...map, points: map.points.map((p, i) => (i === 2 ? { x: p.x + 1, z: p.z } : p)) })).not.toBe(base);
    expect(mapLayoutHash({ ...map, width: 7 })).not.toBe(base);
    // Key order does not matter.
    const reordered = Object.fromEntries(Object.entries(map).reverse()) as typeof map;
    expect(mapLayoutHash(reordered)).toBe(base);
  });

  it('keys cached references by layout and physics, so a retune recomputes them', () => {
    const map = testMap();
    const key = referenceKey(map);
    expect(key).toContain(mapLayoutHash(map));
    const before = PHYSICS.motorBrake;
    PHYSICS.motorBrake = before + 1;
    try {
      expect(referenceKey(map)).not.toBe(key);
    } finally {
      PHYSICS.motorBrake = before;
    }
    expect(referenceKey(map)).toBe(key);
  });
});

describe('reference lap', () => {
  it('drives a deterministic clean flying lap and records it as ghost frames', () => {
    const map = testMap();
    const a = computeReferenceLap(map)!;
    const b = computeReferenceLap(map)!;
    expect(a).not.toBeNull();
    expect(a.lapTime).toBeGreaterThan(3);
    expect(a.lapTime).toBe(b.lapTime);
    expect(a.frames).not.toBeNull();
    expect(a.frames!.length / 2 * GHOST_STEP).toBeCloseTo(a.lapTime, 0);
  });

  it('does not leave Math.random swapped out', () => {
    const original = Math.random;
    computeReferenceLap(testMap());
    expect(Math.random).toBe(original);
  });

  it('is cached in storage and found again after a reload', async () => {
    const store = memory();
    const map = testMap();
    const ref = await ensureReference(map, store);
    expect(ref).not.toBeNull();
    expect(store.data[referenceKey(map)]).toBeTruthy();
    clearReferenceMemory();
    expect(loadReference(map, store)?.lapTime).toBe(ref!.lapTime);
    expect(knownMedalTimes(map, store)).toEqual(medalTimesFromReference(ref!.lapTime));
    // A corrupt entry is ignored, never trusted.
    clearReferenceMemory();
    store.data[referenceKey(map)] = '{"lapTime":-4}';
    expect(loadReference(map, store)).toBeNull();
    saveReference(map, { lapTime: 12.5, frames: null }, store);
    clearReferenceMemory();
    expect(loadReference(map, store)).toEqual({ lapTime: 12.5, frames: null });
  });

  it('drops references cached under older physics when it saves a new one', () => {
    const store = memory({ 'slotcar.medal-ref.abc.0000dead': '{"lapTime":10,"frames":null}', 'slotcar.other': 'keep' });
    const keyed = Object.assign(store, {
      get length() { return Object.keys(store.data).length; },
      key: (i: number) => Object.keys(store.data)[i] ?? null,
    });
    saveReference(testMap(), { lapTime: 11, frames: null }, keyed);
    expect(Object.keys(store.data).sort()).toEqual([referenceKey(testMap()), 'slotcar.other'].sort());
  });

  it('replays the reference at a medal\'s pace as a ghost', () => {
    const map = testMap();
    const ref = computeReferenceLap(map)!;
    const times = medalTimesFromReference(ref.lapTime);
    const ghost = medalGhost(map, ref, 'silver', times)!;
    expect(ghost.lapTime).toBe(times.silver);
    expect(ghost.driver).toBe('Silver ghost');
    // Same line, slower: the ghost covers the lap in about the silver time.
    const span = ref.frames![ref.frames!.length - 2] - ref.frames![0];
    const t = ghostTimeAtDistance(ghost, span * 0.999)!;
    expect(t).toBeGreaterThan(ref.lapTime * 1.05);
    expect(t).toBeCloseTo(times.silver, 0);
  });

  it('scales ghost frames in time without changing the line', () => {
    const frames: number[] = [];
    for (let i = 0; i <= 30; i++) frames.push(i * 2, 0.5);
    const slow = scaleGhostFrames(frames, 1, 2);
    expect(slow.length / 2).toBe(61);
    expect(slow[0]).toBe(0);
    expect(slow[slow.length - 2]).toBe(60);
    expect(slow[2]).toBeCloseTo(1, 5);
  });
});

describe('pinned medal table', () => {
  it('has an entry for every built-in circuit, for its current layout', () => {
    const stale = BUILTIN_MAPS.filter((map) => pinnedReference(map) === null).map((m) => m.id);
    expect(stale, `Regenerate the table: npx vite-node scripts/medal-table.ts (stale: ${stale.join(', ')})`).toEqual([]);
  });

  it('still matches a fresh reference lap on every built-in circuit', () => {
    const drift: string[] = [];
    for (const map of BUILTIN_MAPS) {
      const pinned = PINNED_MEDALS[map.id]?.reference;
      if (pinned === undefined) continue;
      const fresh = computeReferenceLap(map)!.lapTime;
      // Physics or AI changes that move a reference by more than this mean
      // the pinned targets no longer describe the game.
      const tolerance = Math.max(0.05, pinned * 0.0025);
      if (Math.abs(fresh - pinned) > tolerance) drift.push(`${map.name}: pinned ${pinned.toFixed(3)}, now ${fresh.toFixed(3)}`);
    }
    expect(drift, `Medal references moved — run: npx vite-node scripts/medal-table.ts\n${drift.join('\n')}`).toEqual([]);
  }, 180_000);

  it('serves built-in medal times without simulating', () => {
    const map = BUILTIN_MAPS[0];
    expect(knownMedalTimes(map, memory())).toEqual(medalTimesFromReference(PINNED_MEDALS[map.id].reference));
    // An edited copy of the layout is not covered by the table.
    expect(pinnedReference({ ...map, width: map.width + 1 })).toBeNull();
  });
});

describe('medal book', () => {
  const times = medalTimesFromReference(20);

  it('saves the best medal per circuit and never downgrades it', () => {
    const store = memory();
    const map = testMap();
    expect(recordMedalLap(map, 30, times, store)).toBeNull();
    expect(recordMedalLap(map, times.silver, times, store, 1)).toEqual({ medal: 'silver', previous: null });
    expect(bestMedal(map, loadMedalBook(store))).toBe('silver');
    // A slower bronze lap changes nothing.
    expect(recordMedalLap(map, times.bronze, times, store, 2)).toBeNull();
    expect(loadMedalBook(store)[map.id].medal).toBe('silver');
    // A quicker silver lap is kept as the record but is no new medal.
    expect(recordMedalLap(map, times.silver - 0.2, times, store, 3)).toBeNull();
    expect(loadMedalBook(store)[map.id].lapTime).toBeCloseTo(times.silver - 0.2);
    expect(recordMedalLap(map, 19, times, store, 4)).toEqual({ medal: 'author', previous: 'silver' });
  });

  it('starts over on an edited layout of the same circuit', () => {
    const store = memory();
    const map = testMap();
    recordMedalLap(map, times.gold, times, store);
    const edited = { ...map, width: 7 };
    expect(bestMedal(edited, loadMedalBook(store))).toBeNull();
    expect(recordMedalLap(edited, times.bronze, times, store)).toEqual({ medal: 'bronze', previous: null });
  });

  it('counts medals over the circuits in the library', () => {
    const store = memory();
    const a = testMap();
    const b = { ...testMap(), id: 'other_oval', points: testMap().points.map((p) => ({ x: p.x * 1.2, z: p.z })) };
    recordMedalLap(a, times.gold, times, store);
    recordMedalLap(b, times.bronze, times, store);
    const book = loadMedalBook(store);
    expect(medalCounts([a, b], book)).toEqual({ bronze: 1, silver: 0, gold: 1, author: 0 });
    expect(medalCounts([a], book).gold).toBe(1);
  });

  it('ignores junk in storage', () => {
    const store = memory({ [BEST_MEDALS_KEY]: JSON.stringify({ x: { medal: 'platinum', hash: 'a', lapTime: 1 }, y: 3 }) });
    expect(loadMedalBook(store)).toEqual({});
    expect(loadMedalBook(memory({ [BEST_MEDALS_KEY]: 'not json' }))).toEqual({});
  });
});

describe('progress hooks', () => {
  it('delivers events to listeners until they unsubscribe, and survives a throwing listener', () => {
    const seen: string[] = [];
    const offBad = progressEvents.on('medalEarned', () => { throw new Error('boom'); });
    const off = progressEvents.on('medalEarned', (e) => seen.push(`${e.mapId}:${e.medal}`));
    const err = console.error;
    console.error = () => {};
    try {
      progressEvents.emit('medalEarned', { mapId: 'm', mapName: 'M', medal: 'gold', previous: null, lapTime: 20 });
    } finally {
      console.error = err;
    }
    off();
    offBad();
    progressEvents.emit('medalEarned', { mapId: 'm', mapName: 'M', medal: 'author', previous: 'gold', lapTime: 19 });
    expect(seen).toEqual(['m:gold']);
  });
});
