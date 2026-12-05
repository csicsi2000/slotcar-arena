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
});
