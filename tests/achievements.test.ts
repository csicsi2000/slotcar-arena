import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENTS, ACHIEVEMENTS_KEY, AchievementTracker, loadAchievements, sanitizeAchievementState,
  type AchievementStorage,
} from '../src/game/Achievements';
import type { RaceEvent, RaceEventBody, SessionResultLine } from '../src/game/RaceEvents';
import { COSMETIC_SLOTS } from '../src/core/Cosmetics';

function memory(initial: Record<string, string> = {}): AchievementStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = v; } };
}

let nextId = 1;
const ev = (body: RaceEventBody, t = nextId): RaceEvent => ({ ...body, id: nextId++, t } as RaceEvent);
const line = (carId: number, position: number, extra: Partial<SessionResultLine> = {}): SessionResultLine => ({
  carId, position, finished: true, laps: 8, deslots: 0, penalty: 0, bestLap: 20 + position, ...extra,
});
const start = (laps = 8): RaceEvent => ev({ type: 'sessionStart', session: 'race', circuit: 'c1', totalLaps: laps, timed: false, weekend: false });
const end = (results: SessionResultLine[], extra: Partial<Extract<RaceEventBody, { type: 'sessionEnd' }>> = {}): RaceEvent =>
  ev({ type: 'sessionEnd', session: 'race', circuit: 'c1', totalLaps: 8, timed: false, weekend: false, results, ...extra });

const ME = 0;
const ids = (defs: { id: string }[]) => defs.map((d) => d.id);

function tracker(store = memory(), circuits = ['c1', 'c2']) {
  return new AchievementTracker(store, () => circuits, () => 1234);
}

describe('achievement definitions', () => {
  it('has a healthy, unique set, including the ones for features built elsewhere', () => {
    expect(ACHIEVEMENTS.length).toBeGreaterThanOrEqual(25);
    expect(new Set(ACHIEVEMENTS.map((a) => a.id)).size).toBe(ACHIEVEMENTS.length);
    for (const id of ['gold-all', 'author-any', 'pursuit-win', 'pursuit-triple', 'boost-pass']) {
      expect(ACHIEVEMENTS.some((a) => a.id === id)).toBe(true);
    }
    for (const a of ACHIEVEMENTS) expect(!!a.test || !!a.progress).toBe(true);
  });

  it('every cosmetic unlocked by an achievement points at a real one', () => {
    for (const { items } of COSMETIC_SLOTS) {
      for (const item of items) {
        if (item.unlock.kind === 'achievement') {
          const id = item.unlock.id;
          expect(ACHIEVEMENTS.some((a) => a.id === id), id).toBe(true);
        }
      }
    }
  });
});

describe('achievement tracker', () => {
  it('unlocks a race win, a podium and a pole win from the classification', () => {
    const t = tracker();
    t.handle(start(), ME);
    const got = t.handle(end([line(ME, 1, { grid: 1 }), line(1, 2)]), ME);
    expect(ids(got)).toEqual(expect.arrayContaining(['first-win', 'podium', 'pole-win', 'purple-lap']));
    expect(t.state.counters.wins).toBe(1);
    expect(t.state.wins).toEqual(['c1']);
  });

  it('ignores other drivers and spectators', () => {
    const t = tracker();
    expect(t.handle(end([line(ME, 2), line(1, 1)]), 1).map((d) => d.id)).toContain('first-win');
    const t2 = tracker();
    expect(t2.handle(end([line(ME, 1), line(1, 2)]), null)).toEqual([]);
    expect(t2.handle(ev({ type: 'lap', carId: 1, lap: 2, time: 30, best: true }), ME)).toEqual([]);
    expect(t2.state.counters.laps ?? 0).toBe(0);
  });

  it('wins from the back after a jump start, and wins against Hard AI', () => {
    const t = tracker();
    const got = t.handle(end([line(ME, 1, { grid: 4, jumpStart: true }), line(100, 2, { robot: true, ai: 'hard' })]), ME);
    expect(ids(got)).toEqual(expect.arrayContaining(['from-the-back', 'beat-hard']));
    expect(ids(got)).not.toContain('pole-win');
  });

  it('a lonely win on an empty grid is no win', () => {
    const t = tracker();
    expect(t.handle(end([line(ME, 1)]), ME)).toEqual([]);
  });

  it('clean 12-lap race: only with no deslot and at least 12 laps', () => {
    const t = tracker();
    expect(ids(t.handle(end([line(ME, 3, { deslots: 1 }), line(1, 1), line(2, 2)], { totalLaps: 12 }), ME))).not.toContain('clean-12');
    expect(ids(t.handle(end([line(ME, 3), line(1, 1), line(2, 2)], { totalLaps: 8 }), ME))).not.toContain('clean-12');
    expect(ids(t.handle(end([line(ME, 3), line(1, 1), line(2, 2)], { totalLaps: 12 }), ME))).toContain('clean-12');
  });

  it('three passes through one lane switch, not three separate ones', () => {
    const t = tracker();
    t.handle(start(), ME);
    const pass = (switchId: number | undefined, passedId: number) => t.handle(ev({
      type: 'overtake', carId: ME, passedId, position: 3, lap: 2, laneSwitch: switchId !== undefined,
      ...(switchId !== undefined ? { switchId } : {}),
    }), ME);
    pass(1, 5); pass(2, 6); pass(undefined, 7);
    expect(t.isUnlocked('lane-switch-triple')).toBe(false);
    pass(3, 5); pass(3, 6);
    expect(ids(pass(3, 7))).toContain('lane-switch-triple');
    expect(t.state.counters.overtakes).toBe(6);
  });

  it('gentleman racer is lost to a contact in the same session', () => {
    const t = tracker();
    t.handle(start(), ME);
    t.handle(ev({ type: 'contact', carId: 1, otherId: ME, atFault: 1 }), ME);
    expect(ids(t.handle(end([line(ME, 2), line(1, 1)]), ME))).not.toContain('gentleman');
    t.handle(start(), ME);
    expect(ids(t.handle(end([line(ME, 2), line(1, 1)]), ME))).toContain('gentleman');
  });

  it('a perfect crew dial under 2 s makes the pit crew hero', () => {
    const t = tracker();
    expect(ids(t.handle(ev({ type: 'pitStop', carId: ME, duration: 2.4, grade: 'perfect', lap: 4 }), ME))).toEqual(['crew-perfect']);
    expect(ids(t.handle(ev({ type: 'pitStop', carId: ME, duration: 1.8, grade: 'good', lap: 6 }), ME))).toEqual([]);
    expect(ids(t.handle(ev({ type: 'pitStop', carId: ME, duration: 1.8, grade: 'perfect', lap: 8 }), ME))).toEqual(['perfect-pit']);
  });

  it('counts laps, honks and deslots towards their goals with progress', () => {
    const t = tracker();
    for (let i = 0; i < 99; i++) t.handle(ev({ type: 'lap', carId: ME, lap: i + 2, time: 30, best: false }), ME);
    // Out-laps do not count.
    t.handle(ev({ type: 'lap', carId: ME, lap: 1, time: 0, best: false }), ME);
    const century = t.progress().find((p) => p.def.id === 'laps-100')!;
    expect(century).toMatchObject({ unlocked: false, current: 99, goal: 100 });
    expect(ids(t.handle(ev({ type: 'lap', carId: ME, lap: 101, time: 30, best: false }), ME))).toContain('laps-100');
    expect(t.progress().find((p) => p.def.id === 'laps-100')).toMatchObject({ unlocked: true, current: 100, unlockedAt: 1234 });
    for (let i = 0; i < 99; i++) t.honk();
    expect(ids(t.honk())).toEqual(['honk-100']);
    for (let i = 0; i < 10; i++) t.handle(ev({ type: 'deslot', carId: ME, lap: 1 }), ME);
    expect(t.isUnlocked('deslot-10')).toBe(true);
  });

  it('wins on every circuit, weekend and championship', () => {
    const t = tracker(memory(), ['c1', 'c2']);
    t.handle(end([line(ME, 1), line(1, 2)], { circuit: 'c1' }), ME);
    expect(t.progress().find((p) => p.def.id === 'grand-slam')).toMatchObject({ current: 1, goal: 2 });
    expect(ids(t.handle(end([line(ME, 1), line(1, 2)], { circuit: 'c2', weekend: true }), ME)))
      .toEqual(expect.arrayContaining(['grand-slam', 'weekend-win']));
    expect(ids(t.handle(ev({ type: 'championshipEnd', standings: [{ carId: ME, position: 1 }, { carId: 1, position: 2 }] }), ME)))
      .toEqual(['champion']);
  });

  it('medals, pursuit and boost events (emitted by other features) unlock their achievements', () => {
    const t = tracker(memory(), ['c1', 'c2']);
    expect(ids(t.handle(ev({ type: 'medal', carId: ME, circuit: 'c1', medal: 'gold' }), ME))).toEqual(['medal-first']);
    // A worse medal never replaces a better one.
    t.handle(ev({ type: 'medal', carId: ME, circuit: 'c1', medal: 'bronze' }), ME);
    expect(t.state.medals.c1).toBe('gold');
    expect(ids(t.handle(ev({ type: 'medal', carId: ME, circuit: 'c2', medal: 'author' }), ME))).toEqual(['author-any', 'gold-all']);
    expect(t.medalCount('gold')).toBe(2);
    expect(t.medalCount('author')).toBe(1);
    expect(ids(t.handle(ev({ type: 'pursuitWin', carId: ME }), ME))).toEqual(['pursuit-win']);
    expect(ids(t.handle(ev({ type: 'pursuitCatch', carId: ME, caughtId: 3, count: 2 }), ME))).toEqual([]);
    expect(ids(t.handle(ev({ type: 'pursuitCatch', carId: ME, caughtId: 4, count: 3 }), ME))).toEqual(['pursuit-triple']);
    expect(ids(t.handle(ev({ type: 'boostOvertake', carId: ME, passedId: 2 }), ME))).toEqual(['boost-pass']);
  });

  it('never unlocks the same achievement twice, and saves after every change', () => {
    const store = memory();
    const t = tracker(store);
    expect(ids(t.handle(end([line(ME, 1), line(1, 2)]), ME))).toContain('first-win');
    expect(ids(t.handle(end([line(ME, 1), line(1, 2)]), ME))).not.toContain('first-win');
    const again = tracker(store);
    expect(again.isUnlocked('first-win')).toBe(true);
    expect(again.state.counters.wins).toBe(2);
  });
});

describe('achievement storage migration', () => {
  it('starts afresh on missing or corrupt data, keeping a copy of the corrupt text', () => {
    expect(loadAchievements(memory()).state.unlocked).toEqual({});
    const store = memory({ [ACHIEVEMENTS_KEY]: '{oops' });
    expect(loadAchievements(store).state.unlocked).toEqual({});
    expect(store.data[`${ACHIEVEMENTS_KEY}.corrupt`]).toBe('{oops');
    // Storage that throws is no reason to crash.
    const broken: AchievementStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const t = new AchievementTracker(broken, () => []);
    expect(() => t.honk()).not.toThrow();
  });

  it('cleans junk values without losing what it can read', () => {
    const { state } = sanitizeAchievementState({
      version: 1,
      unlocked: { 'first-win': 1700000000000, podium: 'yesterday', '<script>': 5 },
      counters: { laps: 12.7, honks: -4, wins: 'lots', overtakes: Infinity, races: 1e12 },
      wins: ['c1', 'c1', 42, ''],
      medals: { c1: 'gold', c2: 'platinum' },
    });
    expect(state.unlocked).toEqual({ 'first-win': 1700000000000, podium: 0 });
    expect(state.counters).toEqual({ laps: 12, races: 1e9 });
    expect(state.wins).toEqual(['c1']);
    expect(state.medals).toEqual({ c1: 'gold' });
  });

  it('reads an early bare list of ids, and anything that is not an object', () => {
    expect(Object.keys(sanitizeAchievementState(['first-win', 'podium', 7]).state.unlocked)).toEqual(['first-win', 'podium']);
    expect(sanitizeAchievementState('hello').state.unlocked).toEqual({});
    expect(sanitizeAchievementState({ unlocked: ['champion'] }).state.unlocked).toEqual({ champion: 0 });
  });

  it('keeps unknown achievements and fields from a newer version through a save', () => {
    const store = memory({
      [ACHIEVEMENTS_KEY]: JSON.stringify({
        version: 3, unlocked: { 'future-thing': 99 }, counters: { laps: 5 }, wins: [], medals: {}, seasons: [1, 2],
      }),
    });
    const t = tracker(store);
    t.honk();
    const saved = JSON.parse(store.data[ACHIEVEMENTS_KEY]);
    expect(saved.version).toBe(3);
    expect(saved.unlocked['future-thing']).toBe(99);
    expect(saved.seasons).toEqual([1, 2]);
    expect(saved.counters).toEqual({ laps: 5, honks: 1 });
  });
});
