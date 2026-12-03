import { describe, expect, it } from 'vitest';
import type { ResultRow } from '../src/core/types';
import { cleanLaps, lapLeaders, positionTrace, resultTabs } from '../src/ui/ResultsStats';

const row = (carId: number, name: string, position: number, extra: Partial<ResultRow> = {}): ResultRow => ({
  carId, name, colorIndex: carId, position, bestLap: 0, totalTime: 60, penaltyTime: 0,
  finishTime: 60 + position, finished: true, laps: 4, lapTimes: [], ...extra,
});

const race = [
  row(0, 'Ann', 1, { grid: 3, lapPositions: [2, 1, 1], lapTimes: [20.1, 19.8, 25.4], bestLap: 19.8, pitStops: [2.4], topSpeed: 50, deslots: 0 }),
  row(1, 'Bob', 2, { grid: 1, lapPositions: [1, 2, 2], lapTimes: [19.9, 20.4, 20.2], bestLap: 19.9, pitStops: [3.1], topSpeed: 52, deslots: 2 }),
  row(2, '<Cy>', 3, { grid: 2, lapPositions: [3, 3, 3], lapTimes: [21, 21, 21], bestLap: 21, topSpeed: 48, deslots: 0, penaltyTime: 5 }),
];

describe('end-of-session statistics', () => {
  it('traces positions from the grid and finds the lap leaders', () => {
    expect(positionTrace(race[0])).toEqual([3, 2, 1, 1]);
    expect(lapLeaders(race)).toEqual([1, 0, 0]);
  });

  it('leaves pit and incident laps out of the averages', () => {
    expect(cleanLaps([20, 20.2, 31, 19.9])).toEqual([20, 20.2, 19.9]);
  });

  it('offers every tab a race has data for', () => {
    const tabs = resultTabs(race, 'race', 0);
    expect(tabs.map((t) => t.id)).toEqual(['results', 'positions', 'laps', 'pits', 'records']);
    const records = tabs.find((t) => t.id === 'records')!.html;
    expect(records).toContain('Fastest lap');
    expect(records).toContain('Fastest pit stop');
    expect(records).toContain('2.40 s');
    expect(records).toContain('Most places gained');
    expect(records).toContain('Most laps led');
    expect(records).toContain('187 km/h');
    // Names are escaped everywhere.
    expect(tabs.map((t) => t.html).join('')).not.toContain('<Cy>');
  });

  it('skips tabs without data (no laps, no stops, no grid)', () => {
    const tabs = resultTabs([row(0, 'Solo', 1)], 'practice', 0);
    expect(tabs.map((t) => t.id)).toEqual(['results', 'records']);
  });
});
