import { describe, expect, it } from 'vitest';
import { validateNetMessage } from '../src/net/validate';
import { testMap } from './helpers';

describe('transport message validation', () => {
  it('clamps and coerces a guest input, dropping NaN and non-booleans', () => {
    const msg = validateNetMessage({
      type: 'input', seq: 7.9, throttle: Number.NaN, laneChangeHeld: 'yes', horn: 1,
      qte: [4.7, 9],
    });
    expect(msg).toEqual({
      type: 'input', seq: 7, throttle: 0, laneChangeHeld: false, horn: false, qte: [4, 3],
    });
  });

  it('clamps a throttle above the legal range', () => {
    const msg = validateNetMessage({ type: 'input', seq: 1, throttle: 50, laneChangeHeld: true });
    expect(msg).toMatchObject({ type: 'input', throttle: 1, laneChangeHeld: true, horn: false });
  });

  it('drops messages that cannot be understood', () => {
    expect(validateNetMessage(null)).toBeNull();
    expect(validateNetMessage({ type: 'nope' })).toBeNull();
    expect(validateNetMessage({ type: 'ping', t: Number.NaN })).toBeNull();
    expect(validateNetMessage({ type: 'profile', colorIndex: 1 })).toBeNull();
    expect(validateNetMessage({ type: 'input', seq: Number.POSITIVE_INFINITY, throttle: 1 })).toBeNull();
    expect(validateNetMessage({ type: 'state', snapshot: { cars: 'nope' } })).toBeNull();
  });

  it('keeps a valid paint/body profile and sanitizes its setup', () => {
    const msg = validateNetMessage({
      type: 'profile', name: 'Ann', colorIndex: 2, design: 3,
      setup: { magnet: 9, gear: -4 },
    });
    expect(msg).toMatchObject({
      type: 'profile', name: 'Ann', colorIndex: 2, design: 3,
      setup: { magnet: 1, gear: 0 },
    });
  });

  it('only accepts map messages that validate as a track', () => {
    expect(validateNetMessage({ type: 'map', map: { format: 'nope' } })).toBeNull();
    const valid = validateNetMessage({ type: 'map', map: testMap() });
    expect(valid?.type).toBe('map');
  });

  it('caps the lobby READY list to finite car ids', () => {
    const msg = validateNetMessage({ type: 'lobby', ready: [1, Number.NaN, 2, '3'], nudge: true });
    expect(msg).toEqual({ type: 'lobby', ready: [1, 2], nudge: true });
  });

  it('rebuilds a prediction, keeping only categories with a car id', () => {
    expect(validateNetMessage({ type: 'predict', winner: 3.7, deslot: 'x', fastest: -4, junk: 1 })).toEqual({
      type: 'predict', winner: 3, fastest: 0,
    });
    expect(validateNetMessage({ type: 'predict', winner: null, deslot: true })).toBeNull();
    expect(validateNetMessage({ type: 'predict' })).toBeNull();
    expect(validateNetMessage({ type: 'predict', winner: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it('caps and coerces the prediction state from the host', () => {
    const msg = validateNetMessage({
      type: 'predict-state', open: 'yes', round: -3,
      picks: [...Array(50)].map((_, i) => ({ name: `P${i}`, winner: i })).concat([{ name: 7 } as never]),
      board: [{ name: 'Ann', points: Number.NaN, races: 2.5 }, 'junk'],
      mine: { winner: '2' },
      last: { winner: 'Ann', deslot: 4, fastest: 'Ben', scores: [{ name: 'Ann', points: 5 }, { points: 3 }] },
    });
    expect(msg).toMatchObject({
      type: 'predict-state', open: false, round: 1,
      board: [{ name: 'Ann', points: 0, races: 2 }],
      mine: { winner: 2 },
      last: { winner: 'Ann', deslot: '', fastest: 'Ben', scores: [{ name: 'Ann', points: 5 }] },
    });
    expect((msg as { picks: unknown[] }).picks).toHaveLength(32);
  });

  it('accepts a Driver of the Day vote only with a car id', () => {
    expect(validateNetMessage({ type: 'dotd-vote', carId: '4' })).toEqual({ type: 'dotd-vote', carId: 4 });
    expect(validateNetMessage({ type: 'dotd-vote', carId: 'four' })).toBeNull();
    expect(validateNetMessage({ type: 'dotd-vote' })).toBeNull();
  });

  it('clamps the vote countdown and drops malformed candidates', () => {
    const msg = validateNetMessage({
      type: 'dotd', open: true, endsIn: 9999,
      candidates: [{ carId: 1, name: 'Ann', colorIndex: 2 }, { carId: 'x', name: 'Bad' }, { carId: 3 }],
      mine: 1, tally: [{ carId: 1, votes: 1e9 }, { votes: 2 }],
    });
    expect(msg).toEqual({
      type: 'dotd', open: true, endsIn: 60,
      candidates: [{ carId: 1, name: 'Ann', colorIndex: 2 }],
      mine: 1, tally: [{ carId: 1, votes: 1e4 }],
    });
    expect(validateNetMessage({ type: 'dotd', endsIn: Number.NaN })).toEqual({ type: 'dotd', open: false, endsIn: 0, candidates: [] });
  });

  it('keeps only driver-id entries with a well-formed id', () => {
    const msg = validateNetMessage({
      type: 'drivers',
      list: [{ carId: 1, pid: 'abcdef12-3456', name: 'Ann' }, { carId: 2, pid: 'bad id!', name: 'Ben' }, { carId: 3, name: 'Cat' }],
    });
    expect(msg).toEqual({ type: 'drivers', list: [{ carId: 1, pid: 'abcdef12-3456', name: 'Ann' }] });
  });
});
