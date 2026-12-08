import { describe, expect, it } from 'vitest';
import { emptyInput, type CarInput } from '../src/core/types';
import { RaceManager } from '../src/game/RaceManager';
import { Progression } from '../src/game/Progression';
import { SnapshotDecoder, SnapshotEncoder } from '../src/net/SnapshotDelta';
import { validateNetMessage } from '../src/net/validate';
import { disableDeslots, makeTrack } from './helpers';

/**
 * A guest races on the host's track: the host's RaceManager is the
 * authority and its snapshots cross the real wire path — slow-field deltas,
 * decode, boundary validation — while the guest-side Progression tracks
 * the car id the host assigned. Everything a guest earns must come out of
 * that stream (laps, reactions, finishes, the classification), exactly as
 * it does for the host and in solo.
 */

/** Host (car 0), guest (car 1) and a Hard AI make up the field. */
function field(host: RaceManager, guestFirst: boolean): void {
  if (guestFirst) host.addCar(1, 'Guest', 1);
  host.addCar(0, 'Host', 0);
  if (!guestFirst) host.addCar(1, 'Guest', 1);
  host.addCar(100, 'AI', 0, true);
  host.robotLevel = (id) => (id === 100 ? 'hard' : undefined);
  host.robotReaction = () => 0.3;
}

describe('a guest earns achievements from the host race', () => {
  it('counts its laps and a finished race, and makes the podium', () => {
    disableDeslots();
    const host = new RaceManager(makeTrack());
    host.raceLength = { laps: 2, minutes: 0 };
    field(host, false);

    const guest = driveRace(host, 1, 0.5, 0.5);
    expect(guest.tracker.state.counters).toMatchObject({ laps: 2, races: 1 });
    expect(guest.tracker.isUnlocked('podium')).toBe(true);
  });

  it('a guest that wins from pole against Hard AI unlocks the racing achievements', () => {
    disableDeslots();
    const host = new RaceManager(makeTrack());
    host.raceLength = { laps: 2, minutes: 0 };
    field(host, true);

    const guest = driveRace(host, 1, 1, 0.5);
    expect(guest.tracker.isUnlocked('first-win')).toBe(true);
    expect(guest.tracker.isUnlocked('pole-win')).toBe(true);
    expect(guest.tracker.isUnlocked('beat-hard')).toBe(true);
    expect(guest.tracker.state.counters).toMatchObject({ wins: 1, races: 1 });
    expect(guest.tracker.state.wins).toContain('test_oval');
  });
});

/**
 * Run the host's race frame by frame across the real guest wire path —
 * `SnapshotEncoder` delta, `SnapshotDecoder` fill, `validateNetMessage` —
 * feeding each snapshot to a guest-side `Progression` tracking `carId`, the
 * id the host assigned that guest, until the classification rides out.
 * Throttle is only held once the lights are out: flooring it at the count
 * is a jump start, and the offenders are restaged at the back.
 */
function driveRace(host: RaceManager, carId: number, guestPower: number, rivalPower: number): Progression {
  const encoder = new SnapshotEncoder();
  const decoder = new SnapshotDecoder();
  const guest = new Progression(null, false);
  const power = (id: number) => (id === carId ? guestPower : rivalPower);
  const field = (running: boolean) => new Map(host.cars.map((c) => [c.id, {
    ...emptyInput(), ...(running ? { throttle: power(c.id) } : {}),
  } satisfies CarInput]));
  let n = 0;
  const tick = (dt: number) => {
    const running = host.session.phase === 'running';
    host.update(dt, field(running));
    const decoded = decoder.decode(encoder.encode(host.snapshot()), ++n);
    if (!decoded) return;
    const msg = validateNetMessage({ type: 'state', snapshot: decoded, n });
    if (msg?.type === 'state') guest.observe(msg.snapshot, carId, false);
  };
  host.startSession('race');
  for (let i = 0; i < 12000 && host.session.phase !== 'finished'; i++) tick(0.05);
  expect(host.session.phase).toBe('finished');
  expect(host.getCar(carId)?.finished).toBe(true);
  // One more frame: the classification is flushed and rides the snapshot.
  tick(0.02);
  return guest;
}
