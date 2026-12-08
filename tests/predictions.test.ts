import { describe, expect, it } from 'vitest';
import type { ResultRow } from '../src/core/types';
import { PREDICTION_POINTS, PredictionBook, raceOutcome, scorePicks } from '../src/game/Predictions';

function row(carId: number, position: number, extra: Partial<ResultRow> = {}): ResultRow {
  return {
    carId, name: `Car ${carId}`, colorIndex: 0, position, bestLap: 10 + position, totalTime: 100, penaltyTime: 0,
    finishTime: 100 + position, finished: true, laps: 5, lapTimes: [], ...extra,
  };
}

const onGrid = (ids: number[]) => (id: number) => ids.includes(id);

describe('prediction outcome', () => {
  it('takes the classified winner, the quickest lap and the first deslot', () => {
    const results = [row(3, 1, { bestLap: 12.4 }), row(1, 2, { bestLap: 11.9 }), row(2, 3, { finished: false, bestLap: 0 })];
    expect(raceOutcome(results, 2)).toEqual({ winner: 3, deslot: 2, fastest: 1 });
  });

  it('has no winner when nobody finished and no fastest lap without a timed lap', () => {
    const results = [row(1, 1, { finished: false, bestLap: 0 }), row(2, 2, { finished: false, bestLap: 0 })];
    expect(raceOutcome(results, null)).toEqual({ winner: null, deslot: null, fastest: null });
  });
});

describe('prediction scoring', () => {
  it('adds the points of every correct category', () => {
    const outcome = { winner: 1, deslot: 2, fastest: 3 };
    expect(scorePicks({ winner: 1, deslot: 2, fastest: 3 }, outcome)).toEqual({
      points: PREDICTION_POINTS.winner + PREDICTION_POINTS.deslot + PREDICTION_POINTS.fastest,
      hits: ['winner', 'deslot', 'fastest'],
    });
    expect(scorePicks({ winner: 2, fastest: 3 }, outcome)).toEqual({ points: PREDICTION_POINTS.fastest, hits: ['fastest'] });
    expect(scorePicks({}, outcome).points).toBe(0);
  });

  it('never scores a pick against a category nobody achieved', () => {
    expect(scorePicks({ deslot: 2 }, { winner: 1, deslot: null, fastest: 1 }).points).toBe(0);
  });
});

describe('prediction book', () => {
  it('merges partial picks and refuses cars that are not on the grid', () => {
    const book = new PredictionBook();
    const valid = onGrid([1, 2, 3]);
    expect(book.pick('ann', 'Ann', { winner: 1 }, valid)).toBe('ok');
    expect(book.pick('ann', 'Ann', { deslot: 2 }, valid)).toBe('ok');
    expect(book.entries.get('ann')?.picks).toEqual({ winner: 1, deslot: 2 });
    expect(book.pick('ann', 'Ann', { fastest: 9 }, valid)).toBe('invalid');
    expect(book.pick('ann', 'Ann', {}, valid)).toBe('invalid');
    expect(book.pick('ann', 'Ann', { winner: 1.5 }, valid)).toBe('invalid');
    // A refused pick changes nothing.
    expect(book.entries.get('ann')?.picks).toEqual({ winner: 1, deslot: 2 });
  });

  it('locks at lights out: late picks are rejected until the race resolves', () => {
    const book = new PredictionBook();
    const valid = onGrid([1, 2]);
    book.pick('ann', 'Ann', { winner: 1 }, valid);
    book.lock();
    expect(book.pick('ann', 'Ann', { winner: 2 }, valid)).toBe('locked');
    expect(book.pick('ben', 'Ben', { winner: 2 }, valid)).toBe('locked');
    expect(book.entries.get('ann')?.picks.winner).toBe(1);
    expect(book.entries.has('ben')).toBe(false);
    book.resolve({ winner: 1, deslot: null, fastest: null });
    expect(book.locked).toBe(false);
    expect(book.pick('ben', 'Ben', { winner: 2 }, valid)).toBe('ok');
  });

  it('only scores locked picks, then opens a fresh round', () => {
    const book = new PredictionBook();
    const valid = onGrid([1, 2, 3]);
    book.pick('ann', 'Ann', { winner: 1, fastest: 3 }, valid);
    book.pick('ben', 'Ben', { winner: 2, deslot: 3 }, valid);
    expect(book.resolve({ winner: 1, deslot: 3, fastest: 3 })).toBeNull();
    book.lock();
    const scores = book.resolve({ winner: 1, deslot: 3, fastest: 3 })!;
    expect(scores.map((s) => [s.name, s.points])).toEqual([['Ann', 5], ['Ben', 2]]);
    expect(book.round).toBe(2);
    expect(book.entries.size).toBe(0);
  });

  it('keeps a running leaderboard over the evening and forgets it on reset', () => {
    const book = new PredictionBook();
    const valid = onGrid([1, 2]);
    book.pick('ann', 'Ann', { winner: 1 }, valid);
    book.pick('ben', 'Ben', { winner: 2 }, valid);
    book.lock();
    book.resolve({ winner: 1, deslot: null, fastest: null });
    // Ann renamed between races: the board follows the key, with the new name.
    book.pick('ann', 'Annie', { winner: 1 }, valid);
    book.pick('ben', 'Ben', { winner: 1 }, valid);
    book.lock();
    book.resolve({ winner: 1, deslot: null, fastest: null });
    expect(book.leaderboard().map((r) => [r.name, r.points, r.races])).toEqual([['Annie', 6, 2], ['Ben', 3, 2]]);
    book.reset();
    expect(book.leaderboard()).toEqual([]);
    expect(book.round).toBe(1);
  });

  it('keeps the picks when a locked race is abandoned', () => {
    const book = new PredictionBook();
    book.pick('ann', 'Ann', { winner: 1 }, onGrid([1]));
    book.lock();
    book.unlock();
    expect(book.locked).toBe(false);
    expect(book.entries.get('ann')?.picks.winner).toBe(1);
  });
});
