import { describe, expect, it } from 'vitest';
import type { CarInput } from '../src/core/types';
import { AIDriver } from '../src/game/AIDriver';
import { TIMING_LOOPS } from '../src/game/Broadcast';
import { RaceManager } from '../src/game/RaceManager';
import {
  displaySplits, SectorTimer, sectorBoundaries, sectorColor, sectorLoops, SplitWatcher, type SectorTimes,
} from '../src/game/Sectors';
import { SnapshotDecoder, SnapshotEncoder } from '../src/net/SnapshotDelta';
import { validateNetMessage } from '../src/net/validate';
import { makeTrack } from './helpers';

/** Drive a fake car round a lap of `length` m at constant `speed`, feeding
 * the timer like RaceManager does. Returns the session time at the end. */
function driveLap(timer: SectorTimer, id: number, length: number, speed: number, start: number, dt = 1 / 60): number {
  let t = start;
  let s = 0;
  const car = { id, s: 0, prevS: 0, deslotted: false, recoverGrace: 0 };
  while (true) {
    const prev = s;
    s += speed * dt;
    t += dt;
    if (s >= length) {
      const crossing = t - dt + dt * ((length - prev) / (s - prev));
      timer.lineCrossed(id, crossing, true);
      return crossing;
    }
    car.prevS = prev;
    car.s = s;
    timer.update(car, t, dt, length);
  }
}

describe('sector lines', () => {
  it('split the lap in thirds on the broadcast timing loops', () => {
    expect(sectorLoops()).toEqual([TIMING_LOOPS / 3, (TIMING_LOOPS * 2) / 3, TIMING_LOOPS]);
    const [a, b] = sectorBoundaries(300);
    expect(a).toBeCloseTo(100);
    expect(b).toBeCloseTo(200);
  });

  it('colour a split purple, green or yellow against the bests before it', () => {
    expect(sectorColor(10, 0, 0)).toBe(2); // first split of the session
    expect(sectorColor(9.9, 10.2, 10)).toBe(2); // fastest of anyone
    expect(sectorColor(10.1, 10.2, 10)).toBe(1); // own best, not the session's
    expect(sectorColor(10.3, 10.2, 10)).toBe(0); // neither
    expect(sectorColor(10.2, 10.2, 10)).toBe(0); // equalling is not beating
  });
});

describe('SectorTimer', () => {
  it('times three sectors that add up to the lap, with interpolated crossings', () => {
    const timer = new SectorTimer();
    const L = 300;
    timer.lineCrossed(1, 0, false); // the first crossing from the grid starts lap 1
    const end = driveLap(timer, 1, L, 30, 0);
    const t = timer.times(1)!;
    expect(t.cur).toEqual([]);
    expect(t.last).toHaveLength(3);
    for (const split of t.last) expect(split).toBeCloseTo(100 / 30, 6);
    expect(t.last.reduce((a, b) => a + b, 0)).toBeCloseTo(end, 9);
    expect(t.lastC).toEqual([2, 2, 2]);
    expect(t.n).toBe(3);
  });

  it('marks slower laps yellow, own bests green and the session best purple', () => {
    const timer = new SectorTimer();
    const L = 300;
    timer.lineCrossed(1, 0, false);
    timer.lineCrossed(2, 0, false);
    let t1 = driveLap(timer, 1, L, 30, 0); // car 1 sets every session best
    let t2 = driveLap(timer, 2, L, 25, 0); // car 2 is slower: its own bests only
    expect(timer.times(1)!.lastC).toEqual([2, 2, 2]);
    expect(timer.times(2)!.lastC).toEqual([1, 1, 1]);
    t1 = driveLap(timer, 1, L, 28, t1); // slower than its own best
    expect(timer.times(1)!.lastC).toEqual([0, 0, 0]);
    t2 = driveLap(timer, 2, L, 27, t2); // better than before, still not purple
    expect(timer.times(2)!.lastC).toEqual([1, 1, 1]);
    driveLap(timer, 2, L, 31, t2); // now the fastest of all
    expect(timer.times(2)!.lastC).toEqual([2, 2, 2]);
    expect(timer.sessionBest[0]).toBeCloseTo(100 / 31, 6);
    expect(timer.times(1)!.best[0]).toBeCloseTo(100 / 30, 6);
  });

  it('shows the lap in progress once it has a split', () => {
    const timer = new SectorTimer();
    timer.lineCrossed(1, 0, false);
    const car = { id: 1, s: 0, prevS: 0, deslotted: false, recoverGrace: 0 };
    // Cross the first sector line at 100 m inside one step.
    car.prevS = 99;
    car.s = 101;
    const ev = timer.update(car, 4, 0.1, 300)!;
    expect(ev.sector).toBe(0);
    expect(ev.time).toBeCloseTo(3.95, 6);
    const shown = displaySplits(timer.times(1));
    expect(shown.live).toBe(true);
    expect(shown.times).toHaveLength(1);
    // A deslotted car records nothing until it is back in the slot.
    car.prevS = 199;
    car.s = 201;
    expect(timer.update({ ...car, deslotted: true }, 8, 0.1, 300)).toBeNull();
  });

  it('ignores a lap it did not see from the start', () => {
    const timer = new SectorTimer();
    // No line crossing yet (joined mid-lap): no splits at all.
    expect(timer.update({ id: 3, s: 101, prevS: 99, deslotted: false, recoverGrace: 0 }, 1, 0.1, 300)).toBeNull();
    timer.lineCrossed(3, 5, true);
    expect(timer.times(3)!.last).toEqual([]);
  });

  it('carries finished splits over a host migration', () => {
    const timer = new SectorTimer();
    timer.lineCrossed(1, 0, false);
    driveLap(timer, 1, 300, 30, 0);
    const saved = timer.times(1)!;
    const next = new SectorTimer();
    next.restore(1, saved, [...timer.sessionBest]);
    expect(next.times(1)!.last).toEqual(saved.last);
    expect(next.sessionBest).toEqual(timer.sessionBest);
  });
});

describe('sectors in the race simulation', () => {
  it('are timed on the host and travel through the snapshot stream intact', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    race.timeTrial = true;
    race.addCar(0, 'AI', 0, true);
    race.startSession('practice');
    const driver = new AIDriver(0, 'hard', { neutral: true });
    const car = race.cars[0];
    const dt = 1 / 60;
    for (let i = 0; i < 60 * 120 && car.laps.length < 3; i++) {
      race.update(dt, new Map<number, CarInput>([[0, driver.update(car, track, race.cars, dt, race.session)]]));
    }
    expect(car.laps.length).toBeGreaterThanOrEqual(3);
    const snap = race.snapshot();
    const sectors = snap.cars[0].sectors!;
    // Lap 1 starts at the first crossing, so laps 1..n each have 3 splits.
    expect(sectors.last.reduce((a, b) => a + b, 0)).toBeCloseTo(car.laps[car.laps.length - 1], 6);
    expect(snap.session.bestSectors).toHaveLength(3);
    expect(snap.session.bestSectors!.every((t) => t > 0)).toBe(true);

    // Through the delta encoder (slow fields), the wire validator and back.
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    const wire = JSON.parse(JSON.stringify(enc.encode(snap)));
    const decoded = dec.decode(wire, 0);
    const msg = validateNetMessage({ type: 'state', snapshot: decoded });
    expect(msg && msg.type === 'state' ? msg.snapshot.cars[0].sectors : null).toEqual(sectors);
    expect(msg && msg.type === 'state' ? msg.snapshot.session.bestSectors : null).toEqual(snap.session.bestSectors);

    // A new session starts with clean sector times.
    race.startSession('practice');
    expect(race.snapshot().session.bestSectors).toEqual([0, 0, 0]);
    expect(race.snapshot().cars[0].sectors).toBeUndefined();
  }, 30_000);

  it('rejects malformed sector data from the wire', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    race.addCar(0, 'A', 0);
    const snap = JSON.parse(JSON.stringify(race.snapshot()));
    snap.cars[0].sectors = { cur: [1, 'x', -4, 9, 9], curC: [7, 1], last: 'no', lastC: null, best: [NaN], n: -3 };
    snap.session.bestSectors = [1e9, 2];
    const msg = validateNetMessage({ type: 'state', snapshot: snap });
    const s = msg && msg.type === 'state' ? msg.snapshot.cars[0].sectors! : null;
    expect(s).toEqual({ cur: [1, 0, 0], curC: [0, 1], last: [], lastC: [], best: [0], n: 0 });
    expect(msg && msg.type === 'state' ? msg.snapshot.session.bestSectors : null).toEqual([3600, 2]);
  });
});

describe('SplitWatcher', () => {
  const base = (over: Partial<SectorTimes>): SectorTimes => ({
    cur: [], curC: [], last: [], lastC: [], best: [0, 0, 0], n: 0, ...over,
  });

  it('reports each new split once, with whether it was a personal best', () => {
    const w = new SplitWatcher();
    expect(w.update(base({}))).toBeNull(); // the first look only sets the baseline
    const s1 = w.update(base({ cur: [10], curC: [2], best: [10, 0, 0], n: 1 }));
    expect(s1).toEqual({ sector: 0, time: 10, color: 2, personalBest: true, previousBest: null });
    expect(w.update(base({ cur: [10], curC: [2], best: [10, 0, 0], n: 1 }))).toBeNull();
    const s3 = w.update(base({ cur: [], last: [10, 11, 12], lastC: [2, 0, 1], best: [10, 11, 12], n: 3 }));
    expect(s3).toMatchObject({ sector: 2, time: 12, color: 1, personalBest: true });
    const slow = w.update(base({ cur: [10.5], curC: [0], last: [10, 11, 12], lastC: [2, 0, 1], best: [10, 11, 12], n: 4 }));
    expect(slow).toMatchObject({ sector: 0, personalBest: false, previousBest: 10 });
  });
});
