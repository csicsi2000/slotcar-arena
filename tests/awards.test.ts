import { describe, expect, it, vi } from 'vitest';
import type { ResultRow } from '../src/core/types';
import {
  AwardsBoard, cleanLapCount, computeAwards, pickDriverOfTheDay, placesGained,
} from '../src/game/Awards';
import type { RaceEvent, RaceEventBody } from '../src/game/RaceEvents';
import { cardGap, drawResultCard, shareBlob, type ShareEnv } from '../src/ui/ResultCard';
import { awardsHtml, podiumAwardsHtml } from '../src/ui/AwardsView';
import { testMap } from './helpers';

function row(carId: number, position: number, extra: Partial<ResultRow> = {}): ResultRow {
  return {
    carId, name: `Driver ${carId}`, colorIndex: carId, position, bestLap: 20, totalTime: 160 + position,
    penaltyTime: 0, finishTime: 160 + position, finished: true, laps: 8,
    lapTimes: [20, 20.2, 20.1, 20.3, 20, 20.1, 20.2, 20], ...extra,
  };
}

let id = 1;
const ev = (body: RaceEventBody): RaceEvent => ({ ...body, id: id++, t: id } as RaceEvent);
const of = (awards: ReturnType<typeof computeAwards>, award: string) => awards.find((a) => a.id === award);

describe('award helpers', () => {
  it('counts clean laps against the median and places gained from the grid', () => {
    expect(cleanLapCount([20, 20.5, 31, 20.2, 0])).toBe(3);
    expect(cleanLapCount([])).toBe(0);
    expect(placesGained(row(1, 2, { grid: 6 }))).toBe(4);
    expect(placesGained(row(1, 4, { grid: 1 }))).toBe(-3);
    expect(placesGained(row(1, 4))).toBe(0);
  });
});

describe('post-race awards', () => {
  const rows = [
    row(0, 1, { grid: 2, topSpeed: 20, pitStops: [3.2] }),
    row(1, 2, { grid: 6, topSpeed: 24, deslots: 1, pitStops: [2.1, 4] }),
    row(2, 3, { grid: 1, deslots: 3, penaltyTime: 2 }),
    row(3, 4, { grid: 3 }),
  ];
  const events = [
    ev({ type: 'overtake', carId: 1, passedId: 3, position: 4, lap: 2, laneSwitch: false }),
    ev({ type: 'overtake', carId: 1, passedId: 0, position: 1, lap: 7, laneSwitch: true, switchId: 2 }),
    ev({ type: 'contact', carId: 3, otherId: 2, atFault: 3 }),
  ];

  it('hands out every race award to the right driver', () => {
    const awards = computeAwards(rows, 'race', events);
    expect(of(awards, 'hardCharger')).toMatchObject({ carId: 1, value: 'P6 → P2 (+4)' });
    expect(of(awards, 'bestOvertake')).toMatchObject({ carId: 1 });
    expect(of(awards, 'bestOvertake')!.value).toContain('on Driver 0');
    expect(of(awards, 'bestOvertake')!.value).toContain('lane switch');
    // Car 0: no deslots, no penalty, no contact. Car 3 was in a contact.
    expect(of(awards, 'cleanestDriver')).toMatchObject({ carId: 0 });
    expect(of(awards, 'gravelCollector')).toMatchObject({ carId: 2, value: '3 offs' });
    expect(of(awards, 'fastestPitStop')).toMatchObject({ carId: 1, value: '2.10 s' });
    expect(of(awards, 'topSpeed')).toMatchObject({ carId: 1, value: '86 km/h' });
    // Four places gained and clean laps beat a win from second.
    expect(of(awards, 'driverOfTheDay')).toMatchObject({ carId: 1, source: 'computed' });
  });

  it('practice and qualifying get no race-only awards', () => {
    const ids = computeAwards(rows, 'qualifying', events).map((a) => a.id);
    expect(ids).not.toContain('driverOfTheDay');
    expect(ids).not.toContain('hardCharger');
    expect(ids).not.toContain('bestOvertake');
    expect(ids).toContain('topSpeed');
  });

  it('leaves out awards nobody earned', () => {
    const quiet = [row(0, 1, { grid: 1 }), row(1, 2, { grid: 2 })];
    const ids = computeAwards(quiet, 'race').map((a) => a.id);
    expect(ids).toEqual(['driverOfTheDay', 'cleanestDriver']);
    expect(computeAwards([], 'race')).toEqual([]);
  });

  it('Driver of the Day: override beats votes, votes beat the stats, ties go to the better score', () => {
    expect(pickDriverOfTheDay(rows, events, { driverOfTheDay: 3 })).toEqual({ carId: 3, source: 'override' });
    // An override naming no car in the results is ignored.
    expect(pickDriverOfTheDay(rows, events, { driverOfTheDay: 42 })?.source).toBe('computed');
    expect(pickDriverOfTheDay(rows, events, { votes: { 2: 5, 3: 1 } })).toEqual({ carId: 2, source: 'vote' });
    expect(pickDriverOfTheDay(rows, events, { votes: new Map([[3, 2], [1, 2]]) })).toEqual({ carId: 1, source: 'vote' });
    expect(pickDriverOfTheDay(rows, events, { votes: { 9: 10 } })?.source).toBe('computed');
    expect(pickDriverOfTheDay(rows, events, { driverOfTheDay: 0, votes: { 2: 5 } })).toEqual({ carId: 0, source: 'override' });
  });

  it('the board keeps the decision, notifies, and forgets it on reset', () => {
    const board = new AwardsBoard();
    const listener = vi.fn();
    board.onChange(listener);
    board.setDriverOfTheDay(2);
    expect(of(board.compute(rows, 'race', events), 'driverOfTheDay')).toMatchObject({ carId: 2, source: 'override', value: 'Chosen by the stewards' });
    board.setDriverOfTheDay(null);
    board.setDriverOfTheDayVotes({ 3: 4 });
    expect(of(board.compute(rows, 'race', events), 'driverOfTheDay')).toMatchObject({ carId: 3, source: 'vote' });
    expect(listener).toHaveBeenCalledTimes(3);
    const v = board.version;
    board.reset();
    expect(board.version).toBe(v + 1);
    expect(of(board.compute(rows, 'race', events), 'driverOfTheDay')!.source).toBe('computed');
    board.reset();
    expect(board.version).toBe(v + 1);
  });

  it('renders the awards strip with names escaped and the player marked', () => {
    const awards = computeAwards([row(0, 1, { name: '<b>Ann</b>' }), row(1, 2)], 'race');
    const html = awardsHtml(awards, 0);
    expect(html).toContain('id="race-awards"');
    expect(html).not.toContain('<b>Ann</b>');
    expect(html).toContain('Driver of the Day');
    expect(podiumAwardsHtml([])).toBe('');
  });
});

describe('result card', () => {
  it('draws without throwing on a stub canvas, and formats the gap column', () => {
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get: (target, key) => {
        if (key in target) return target[key];
        if (key === 'measureText') return (s: string) => ({ width: s.length * 10 });
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
        return (...args: unknown[]) => { calls.push(String(key)); return args; };
      },
      set: (target, key, value) => { target[key] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
    const rows = [row(0, 1), row(1, 2, { finishTime: 163.456 }), row(2, 3, { laps: 7, finished: true })];
    drawResultCard(ctx, { circuit: testMap(), sessionType: 'race', rows, awards: computeAwards(rows, 'race'), localId: 1 });
    expect(calls).toContain('fillText');
    expect(calls).toContain('stroke');
    expect(cardGap(rows, rows[0], false)).toBe('00:20.000');
    expect(cardGap(rows, rows[2], true)).toContain('lap');
  });

  const blob = new Blob(['png'], { type: 'image/png' });
  const makeFile = (b: Blob, name: string) => ({ name, size: b.size }) as unknown as File;

  it('shares through the Web Share API where files can be shared', async () => {
    const share = vi.fn(async () => {});
    const download = vi.fn();
    expect(await shareBlob(blob, 'r.png', 'Result', { canShare: () => true, share, download, makeFile })).toBe('shared');
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ title: 'Result', files: [expect.objectContaining({ name: 'r.png' })] }));
    expect(download).not.toHaveBeenCalled();
  });

  it('downloads when sharing files is unsupported or refused, and respects a cancel', async () => {
    const download = vi.fn();
    const env: ShareEnv = { download, makeFile };
    expect(await shareBlob(blob, 'r.png', 'Result', env)).toBe('downloaded');
    expect(await shareBlob(blob, 'r.png', 'Result', { ...env, canShare: () => false, share: vi.fn() })).toBe('downloaded');
    const refused = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    expect(await shareBlob(blob, 'r.png', 'Result', { ...env, canShare: () => true, share: () => Promise.reject(refused) })).toBe('downloaded');
    expect(download).toHaveBeenCalledTimes(3);
    const abort = Object.assign(new Error('cancel'), { name: 'AbortError' });
    expect(await shareBlob(blob, 'r.png', 'Result', { ...env, canShare: () => true, share: () => Promise.reject(abort) })).toBe('cancelled');
    expect(await shareBlob(blob, 'r.png', 'Result', { makeFile, download: () => { throw new Error('blocked'); } })).toBe('failed');
  });
});
