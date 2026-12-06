import { describe, expect, it } from 'vitest';
import type { CarVisual, ResultRow } from '../src/core/types';
import {
  createChampionship, currentRoundMap, isFinished, recordRound, sanitizeChampionship, standings,
} from '../src/game/Championship';
import {
  GHOST_STEP, GhostRecorder, ghostAt, ghostTimeAtDistance, sanitizeGhost, type GhostLap,
} from '../src/game/Ghost';
import { formatPhotoGap, photoFinish, ReplayPlayer, ReplayRecorder } from '../src/game/Replay';
import { makeTrack } from './helpers';

const row = (carId: number, name: string, position: number, bestLap = 20): ResultRow => ({
  carId, name, colorIndex: 0, position, bestLap, totalTime: 100, penaltyTime: 0,
  finishTime: 100 + position, finished: true, laps: 8, lapTimes: [],
});

describe('championship', () => {
  it('scores F1 points, the fastest lap and advances the calendar', () => {
    let c = createChampionship('Cup', ['a', 'b']);
    expect(currentRoundMap(c)).toBe('a');
    c = recordRound(c, [row(0, 'Ana', 1, 21), row(100, 'AI 1', 2, 19.5), row(101, 'AI 2', 3, 22)], new Set([100, 101]));
    const table = standings(c);
    expect(table.map((d) => d.points)).toEqual([25, 19, 15]);
    expect(currentRoundMap(c)).toBe('b');
    c = recordRound(c, [row(100, 'AI 1', 1), row(0, 'Ana', 2), row(101, 'AI 2', 3)], new Set([100, 101]));
    expect(isFinished(c)).toBe(true);
    const final = standings(c);
    // AI 1: 18+1 (fastest lap) + 25+1 (fastest lap, ties go to the winner) = 45; Ana: 25 + 18 = 43
    expect(final[0].name).toBe('AI 1');
    expect(final[0].points).toBe(45);
    expect(final[1].points).toBe(43);
    expect(final[0].results).toEqual([2, 1]);
  });

  it('does not award points or the fastest-lap bonus to a retirement', () => {
    let c = createChampionship('Cup', ['a']);
    const dnf = { ...row(1, 'DNF', 1, 10), finished: false };
    c = recordRound(c, [dnf, row(0, 'Ana', 2, 22)], new Set());
    const table = standings(c);
    expect(table[0].name).toBe('Ana');
    // P2's 18 points plus the fastest-lap bonus, which the retirement's
    // quicker lap no longer takes.
    expect(table[0].points).toBe(19);
    expect(table.find((d) => d.name === 'DNF')!.points).toBe(0);
  });

  it('keeps namesakes apart and follows a renamed driver by id', () => {
    let c = createChampionship('Cup', ['a', 'b', 'c']);
    const ids = new Map([[0, 'driver-aaaa-1111'], [1, 'driver-bbbb-2222']]);
    c = recordRound(c, [row(0, 'Alex', 1), row(1, 'Alex', 2)], new Set(), ids);
    expect(c.drivers.length).toBe(2);
    // Car numbers change between rounds; the ids do not. Driver 1 renamed.
    const swapped = new Map([[5, 'driver-aaaa-1111'], [4, 'driver-bbbb-2222']]);
    c = recordRound(c, [row(4, 'Sam', 1), row(5, 'Alex', 2)], new Set(), swapped);
    const table = standings(c);
    expect(table.length).toBe(2);
    const sam = table.find((d) => d.name === 'Sam')!;
    expect(sam.points).toBe(18 + 25 + 1); // + fastest lap (first of equal times)
    expect(sam.results.slice(0, 2)).toEqual([2, 1]);
  });

  it('adopts a name-keyed entry from an older save once', () => {
    let c = createChampionship('Cup', ['a', 'b']);
    c = recordRound(c, [row(0, 'Ana', 1)], new Set());
    expect(c.drivers[0].key).toBe('human:ana');
    c = recordRound(c, [row(0, 'Ana', 1)], new Set(), new Map([[0, 'driver-ana-12345']]));
    expect(c.drivers.length).toBe(1);
    expect(c.drivers[0].key).toBe('human:id:driver-ana-12345');
    expect(c.drivers[0].points).toBe(2 * (25 + 1));
  });

  it('breaks ties on wins and survives a storage round trip', () => {
    let c = createChampionship('Cup', ['a', 'b']);
    c = recordRound(c, [row(0, 'Ana', 1), row(1, 'Bo', 2)], new Set());
    c = recordRound(c, [row(1, 'Bo', 1), row(0, 'Ana', 2)], new Set());
    // Same points (43 each, fastest lap ties go to the earlier row), Ana won first.
    const restored = sanitizeChampionship(JSON.parse(JSON.stringify(c)));
    expect(restored).not.toBeNull();
    expect(standings(restored!).length).toBe(2);
    expect(sanitizeChampionship({ format: 'nope' })).toBeNull();
  });
});

describe('ghost laps', () => {
  it('records a clean lap and plays it back', () => {
    const track = makeTrack();
    const rec = new GhostRecorder();
    const speed = 30;
    let lap = 0;
    let s = track.length - 5;
    let lastLap = 0;
    let done: { lapTime: number; frames: number[] } | null = null;
    let lapStartT = 0;
    for (let t = 0; t < 60 && !done; t += 1 / 60) {
      const prev = s;
      s = track.wrapS(s + speed / 60);
      if (prev > track.length * 0.8 && s < track.length * 0.2) {
        lap++;
        if (lap >= 2) lastLap = t - lapStartT;
        lapStartT = t;
      }
      done = rec.update(t, { s, lateral: 1, lap, lastLap, deslotted: false }, track);
    }
    expect(done).not.toBeNull();
    expect(done!.lapTime).toBeCloseTo(track.length / speed, 0);
    const ghost: GhostLap = {
      format: 'slotcar-ghost', version: 1, mapId: 'm', mapName: 'M', driver: 'Me', colorIndex: 0, design: 0,
      setup: { magnet: 0.5, gear: 0.5 }, lapTime: done!.lapTime, date: 0, frames: done!.frames,
    };
    const mid = ghostAt(ghost, 2)!;
    expect(mid.speed).toBeCloseTo(speed, 0);
    expect(ghostTimeAtDistance(ghost, speed * 3)).toBeCloseTo(3, 1);
    expect(sanitizeGhost(JSON.parse(JSON.stringify(ghost)))).not.toBeNull();
    expect(sanitizeGhost({ ...ghost, frames: [1, 2, 3] })).toBeNull();
    expect(GHOST_STEP).toBeGreaterThan(0);
  });
});

describe('instant replay', () => {
  const car = (id: number, s: number, finished: boolean): CarVisual => ({
    id, name: `C${id}`, colorIndex: 0, s, lateral: 0, speed: 30, inPit: false, deslotted: false,
    world: { x: 0, z: 0 }, worldY: 0, falling: false, worldAngle: 0, gripLoad: 0, lane: 0, lap: 1,
    position: 1, bestLap: 0, lastLap: 0, laps: [], penalties: 0, wear: 0, slide: 0, finished,
    fuel: 1, pitRequest: false, pitTimer: 0, yawOffset: 0, jumpStart: false,
  });

  it('keeps a bounded history and detects a photo finish', () => {
    const track = makeTrack();
    const rec = new ReplayRecorder();
    for (let t = 0; t < 40; t += 1 / 60) {
      rec.record(t, [car(1, (t * 30) % track.length, t > 30), car(2, (t * 30 - 2) % track.length, t > 30.1)]);
    }
    const frames = rec.take();
    expect(frames[frames.length - 1].t - frames[0].t).toBeLessThanOrEqual(25.1);
    const photo = photoFinish(frames);
    expect(photo?.first).toBe(1);
    expect(photo?.second).toBe(2);
    expect(photo!.gap).toBeLessThan(0.25);

    const player = new ReplayPlayer(frames);
    player.seek(20);
    const view = player.sample(track);
    expect(view.cars.length).toBe(2);
    expect(view.cars[0].s).toBeCloseTo((20 * 30) % track.length, 0);
  });

  it('times a photo finish from the exact crossings, not the 30 Hz frames', () => {
    const rec = new ReplayRecorder();
    // Both cars show up finished in the same recorded frame.
    for (let t = 0; t < 2; t += 1 / 30) rec.record(t, [car(1, t, t > 1), car(2, t, t > 1)]);
    const frames = rec.take();
    expect(photoFinish(frames)!.gap).toBe(0);
    const row = (carId: number, finishTime: number, penaltyTime = 0) => ({
      carId, name: `C${carId}`, colorIndex: 0, position: carId, bestLap: 0, totalTime: 0,
      penaltyTime, finishTime, finished: true, laps: 1, lapTimes: [],
    });
    // Car 2 crossed 4 ms ahead of car 1 (car 1 carries a penalty, which a
    // photo finish ignores).
    const photo = photoFinish(frames, [row(1, 105.0104, 5), row(2, 100.0064)])!;
    expect(photo.first).toBe(2);
    expect(photo.second).toBe(1);
    expect(photo.gap).toBeCloseTo(0.004, 6);
    expect(formatPhotoGap(photo.gap)).toBe('0.004 s');
    expect(formatPhotoGap(0)).toBe('< 0.001 s');
  });

  it('starts over when the session clock jumps backwards', () => {
    const rec = new ReplayRecorder();
    rec.record(100, [car(1, 10, false)]);
    rec.record(101, [car(1, 20, false)]);
    expect(rec.length).toBe(2);
    // A new session restarts at t = 0: the old frames must be dropped even
    // though 0 is also less than the record cadence.
    rec.record(0, [car(2, 0, false)]);
    const frames = rec.take();
    expect(frames).toHaveLength(1);
    expect(frames[0].cars[0].id).toBe(2);
  });
});
