import { describe, expect, it } from 'vitest';
import { RaceManager } from '../src/game/RaceManager';
import { planMigration, humanCarIds } from '../src/net/HostMigration';
import { Roster } from '../src/net/Roster';
import { validateNetMessage } from '../src/net/validate';
import type { RaceSnapshot } from '../src/core/types';
import { makeTrack } from './helpers';

/** A running race: host car 0, guests 1 and 3, an AI at 100. */
function liveRace(): { race: RaceManager; snap: RaceSnapshot } {
  const race = new RaceManager(makeTrack());
  race.addCar(0, 'Host', 0);
  race.addCar(1, 'Ana', 1);
  race.addCar(3, 'Ben', 3);
  race.addCar(100, 'AI 1', 4, true);
  race.startSession('race');
  for (let i = 0; i < 600; i++) race.update(1 / 60, new Map([[0, { throttle: 0.6, laneChange: false }]]));
  const snap = race.snapshot();
  for (const c of snap.cars) if (c.id === 1 || c.id === 3) c.human = true;
  return { race, snap };
}

describe('host migration', () => {
  it('picks the connected human with the lowest car id as the successor', () => {
    const { snap } = liveRace();
    expect(humanCarIds(snap)).toEqual([1, 3]);
    const plan = planMigration(snap)!;
    expect(plan.successor).toBe(1);
    // The successor drives car 0 now; the old host's car takes its old id.
    expect(plan.mapId(1)).toBe(0);
    expect(plan.mapId(0)).toBe(1);
    expect(plan.mapId(3)).toBe(3);
    expect(plan.mapId(100)).toBe(100);
    expect(plan.claimable).toEqual([3]);
    expect(plan.robots.sort((a, b) => a - b)).toEqual([1, 3, 100]);
  });

  it('has no plan when no human guest is left', () => {
    const { snap } = liveRace();
    for (const c of snap.cars) delete c.human;
    expect(planMigration(snap)).toBeNull();
    // ...but a driver re-hosting by hand can still force themselves in.
    expect(planMigration(snap, 3)!.mapId(3)).toBe(0);
    expect(planMigration(snap, 42)).toBeNull();
  });

  it('carries the race on from the snapshot under the new ids', () => {
    const { race, snap } = liveRace();
    const plan = planMigration(snap)!;
    const heir = new RaceManager(race.track);
    heir.restore(snap, plan.mapId, new Set(plan.robots));
    expect(heir.cars.map((c) => c.id).sort((a, b) => a - b)).toEqual([0, 1, 3, 100]);
    expect(heir.session.phase).toBe('running');
    const before = snap.cars.find((c) => c.id === 1)!;
    const mine = heir.getCar(0)!;
    expect(mine.name).toBe('Ana');
    expect(mine.robot).toBe(false);
    expect(mine.lap).toBe(before.lap);
    expect(mine.s).toBeCloseTo(before.s);
    expect(heir.getCar(1)!.name).toBe('Host');
    expect(heir.getCar(1)!.robot).toBe(true);
    // The restored race keeps running.
    const s0 = mine.s;
    heir.update(0.1, new Map([[0, { throttle: 1, laneChange: false }]]));
    expect(heir.time).toBeGreaterThan(snap.t);
    expect(mine.s).not.toBe(s0);
  });

  it('never hands a restored car id to a new guest', () => {
    const roster = new Roster();
    roster.resetCarIds();
    roster.reserveCarIds([0, 1, 3, 100], 50);
    expect(roster.allocateCarId()).toBe(4);
  });

  it('passes the human flag through validation', () => {
    const { snap } = liveRace();
    const msg = validateNetMessage(JSON.parse(JSON.stringify({ type: 'state', snapshot: snap, n: 1 })));
    expect(msg?.type).toBe('state');
    if (msg?.type !== 'state') return;
    expect(msg.snapshot.cars.filter((c) => c.human).map((c) => c.id)).toEqual([1, 3]);
  });
});
