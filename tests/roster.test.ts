import { describe, expect, it } from 'vitest';
import { defaultProfile, type PlayerProfile } from '../src/core/Profile';
import { INPUT_TIMEOUT_MS, RECONNECT_GRACE_MS, Roster } from '../src/net/Roster';

function profile(name: string): PlayerProfile {
  return { ...defaultProfile(), name };
}

/** A roster with one racing guest: peer 1 in car 1, token 'tab-a'. */
function withGuest(): Roster {
  const roster = new Roster();
  roster.admit(1, roster.allocateCarId(), profile('Ann'), 'tab-a');
  return roster;
}

const onGrid = () => true;

describe('Roster: joining', () => {
  it('hands out car ids from 1 and lists names', () => {
    const roster = new Roster();
    const a = roster.allocateCarId();
    const b = roster.allocateCarId();
    expect([a, b]).toEqual([1, 2]);
    roster.admit(1, a, profile('Ann'), 'tab-a');
    roster.admit(2, b, profile('Ben'));
    expect(roster.carOf(2)).toBe(2);
    expect(roster.tokens.has(2)).toBe(false);
    expect(roster.nameList()).toEqual(['Ann', 'Ben']);
    expect(roster.knows(1)).toBe(true);
    expect(roster.knows(3)).toBe(false);
  });

  it('numbers new guests on from cars still held by connected or parked guests', () => {
    const roster = withGuest();
    roster.admit(2, 4, profile('Ben'), 'tab-b');
    roster.drop(2, 0);
    roster.resetCarIds();
    expect(roster.allocateCarId()).toBe(5);
    roster.clear();
    roster.resetCarIds();
    expect(roster.allocateCarId()).toBe(1);
  });
});

describe('Roster: spectators', () => {
  it('lists watchers apart from drivers and forgets them on disconnect', () => {
    const roster = withGuest();
    roster.addSpectator(7, 'Sam');
    expect(roster.knows(7)).toBe(true);
    expect(roster.carOf(7)).toBeUndefined();
    expect(roster.nameList()).toEqual(['Ann', 'Sam (watching)']);

    expect(roster.drop(7, 0)).toEqual({ kind: 'spectator', name: 'Sam' });
    expect(roster.knows(7)).toBe(false);
    expect(roster.parked.size).toBe(0);
    // The driver is untouched.
    expect(roster.carOf(1)).toBe(1);
  });
});

describe('Roster: disconnects', () => {
  it('parks a dropped driver\'s car under their token and clears their state', () => {
    const roster = withGuest();
    roster.setLobbyReady(1, true);
    roster.voteRematch(1, true);
    roster.applyInput(1, { throttle: 0.7, laneChangeHeld: false });
    roster.recordPong(1, 100, 140);
    expect(roster.pings.get(1)).toBe(40);

    const left = roster.drop(1, 1000);
    expect(left).toEqual({ kind: 'driver', carId: 1, name: 'Ann', token: 'tab-a', wasReady: true });
    expect(roster.knows(1)).toBe(false);
    expect(roster.profiles.size).toBe(0);
    expect(roster.tokens.size).toBe(0);
    expect(roster.rematchVotes.size).toBe(0);
    expect(roster.lobbyReady.size).toBe(0);
    expect(roster.remoteInputs.size).toBe(0);
    expect(roster.pings.size).toBe(0);
    expect(roster.parked.get('tab-a')).toEqual({ carId: 1, until: 1000 + RECONNECT_GRACE_MS });
  });

  it('does not park a car without a token', () => {
    const roster = new Roster();
    roster.admit(3, 2, profile('Old client'));
    const left = roster.drop(3, 0);
    expect(left).toMatchObject({ kind: 'driver', carId: 2, token: undefined, wasReady: false });
    expect(roster.parked.size).toBe(0);
  });

  it('names an unknown peer by its peer id', () => {
    expect(new Roster().drop(9, 0)).toEqual({ kind: 'driver', carId: undefined, name: 'Player 9', token: undefined, wasReady: false });
  });
});

describe('Roster: reclaiming a car', () => {
  it('gives a returning guest (same token, new peer id) their parked car back', () => {
    const roster = withGuest();
    roster.drop(1, 1000);
    expect(roster.reclaimCar('tab-a', 5, onGrid, 1000 + RECONNECT_GRACE_MS - 1)).toBe(1);
    // The parked entry is used up.
    expect(roster.parked.size).toBe(0);
    expect(roster.reclaimCar('tab-a', 6, onGrid, 1001)).toBeUndefined();
  });

  it('lets the grace period expire', () => {
    const roster = withGuest();
    roster.drop(1, 1000);
    expect(roster.reclaimCar('tab-a', 5, onGrid, 1000 + RECONNECT_GRACE_MS)).toBeUndefined();
    // An expired car is forgotten, not kept for later.
    expect(roster.parked.size).toBe(0);
  });

  it('takes over a car still registered under the old peer id (drop not noticed yet)', () => {
    const roster = withGuest();
    expect(roster.reclaimCar('tab-a', 5, onGrid, 0)).toBe(1);
    expect(roster.knows(1)).toBe(false);
    expect(roster.tokens.size).toBe(0);
  });

  it('ignores the same peer saying hello again, other tokens and missing tokens', () => {
    const roster = withGuest();
    expect(roster.reclaimCar('tab-a', 1, onGrid, 0)).toBeUndefined();
    expect(roster.reclaimCar('tab-b', 5, onGrid, 0)).toBeUndefined();
    expect(roster.reclaimCar(undefined, 5, onGrid, 0)).toBeUndefined();
    expect(roster.carOf(1)).toBe(1);
  });

  it('only returns a car that is still on the grid', () => {
    const roster = withGuest();
    roster.drop(1, 0);
    expect(roster.reclaimCar('tab-a', 5, () => false, 1)).toBeUndefined();
  });
});

describe('Roster: lobby, rematch and inputs', () => {
  it('counts rematch votes as READY and tallies them against the drivers', () => {
    const roster = withGuest();
    roster.admit(2, roster.allocateCarId(), profile('Ben'), 'tab-b');
    expect(roster.notReadyNames()).toEqual(['Ann', 'Ben']);
    expect(roster.voteRematch(1, true)).toEqual({ name: 'Ann', votes: 1, needed: 2 });
    expect(roster.lobbyReady.has(1)).toBe(true);
    expect(roster.notReadyNames()).toEqual(['Ben']);
    expect(roster.voteRematch(1, false)).toEqual({ name: 'Ann', votes: 0, needed: 2 });
    expect(roster.lobbyReady.has(1)).toBe(false);
    expect(roster.voteRematch(42, true)).toBeNull();
  });

  it('mirrors the host\'s READY list on a guest', () => {
    const roster = new Roster();
    roster.setLobbyReady(3, true);
    roster.replaceLobbyReady([1, 2]);
    expect([...roster.lobbyReady]).toEqual([1, 2]);
  });

  it('never trusts a guest-judged pit-crew grade, only its press time', () => {
    const roster = withGuest();
    roster.applyInput(1, { throttle: 1, laneChangeHeld: true, horn: true, qte: [10, 3] });
    const input = roster.remoteInput(1);
    expect(input).toMatchObject({ throttle: 1, laneChangeHeld: true, horn: true, pitQte: 0 });
    expect(roster.takePress(1)).toBeUndefined();
    roster.applyInput(1, { throttle: 0.5, laneChangeHeld: false, press: [10, 1250] });
    expect(roster.takePress(1)).toBeCloseTo(1.25);
    expect(roster.takePress(1)).toBeUndefined();
    // The same press sequence number is taken once only.
    roster.applyInput(1, { throttle: 0.5, laneChangeHeld: false, press: [10, 1300] });
    expect(roster.takePress(1)).toBeUndefined();
    roster.applyInput(1, { throttle: 0.5, laneChangeHeld: false, press: [11, Number.NaN] });
    expect(roster.takePress(1)).toBeUndefined();
  });

  it('tracks the newest input sequence and counts lost inputs', () => {
    const roster = withGuest();
    roster.applyInput(1, { throttle: 0, laneChangeHeld: false, seq: 4 });
    roster.applyInput(1, { throttle: 0, laneChangeHeld: false, seq: 8 });
    roster.applyInput(1, { throttle: 0, laneChangeHeld: false, seq: 6 });
    expect(roster.lastSeq.get(1)).toBe(8);
    expect(roster.lostInputs.get(1)).toBe(3);
  });

  it('coerces a malformed input instead of letting NaN reach the simulation', () => {
    const roster = withGuest();
    roster.applyInput(1, { throttle: Number.NaN, laneChangeHeld: 'yes' as any, horn: 1 as any });
    const input = roster.remoteInput(1);
    expect(input.throttle).toBe(0);
    expect(input.laneChangeHeld).toBe(false);
    expect(input.horn).toBe(true);
    roster.applyInput(1, { throttle: 9, laneChangeHeld: true, qte: [3, Number.NaN] });
    expect(input.throttle).toBe(1);
    expect(input.pitQte).toBe(0);
  });
});

describe('Roster: stale inputs and parked cars', () => {
  it('releases a backgrounded guest\'s throttle after the input timeout', () => {
    const roster = withGuest();
    roster.applyInput(1, { throttle: 0.9, laneChangeHeld: true, horn: true }, 1000);
    expect(roster.decayStaleInputs(1000 + INPUT_TIMEOUT_MS, INPUT_TIMEOUT_MS)).toEqual([]);
    expect(roster.remoteInput(1).throttle).toBe(0.9);

    expect(roster.decayStaleInputs(1001 + INPUT_TIMEOUT_MS, INPUT_TIMEOUT_MS)).toEqual([1]);
    const input = roster.remoteInput(1);
    expect(input).toMatchObject({ throttle: 0, laneChangeHeld: false, horn: false });
    // A fresh input takes control again at once.
    roster.applyInput(1, { throttle: 0.4, laneChangeHeld: false }, 5000);
    expect(roster.remoteInput(1).throttle).toBe(0.4);
  });

  it('expires a parked car exactly once after its grace runs out', () => {
    const roster = withGuest();
    roster.drop(1, 1000);
    expect(roster.expireParked(1000 + RECONNECT_GRACE_MS - 1)).toEqual([]);
    expect(roster.expireParked(1000 + RECONNECT_GRACE_MS)).toEqual([1]);
    expect(roster.expireParked(1000 + RECONNECT_GRACE_MS)).toEqual([]);
  });

  it('clears every trace of the old peer when a car is reclaimed', () => {
    const roster = withGuest();
    roster.applyInput(1, { throttle: 1, laneChangeHeld: false });
    roster.recordPong(1, 0, 20);
    roster.setLobbyReady(1, true);
    roster.voteRematch(1, true);
    // The drop has not been noticed yet, but the transport says the old
    // peer is gone, so the returning tab may take the car.
    expect(roster.reclaimCar('tab-a', 5, onGrid, 0, () => false)).toBe(1);
    expect(roster.remoteInputs.size).toBe(0);
    expect(roster.pings.size).toBe(0);
    expect(roster.lobbyReady.size).toBe(0);
    expect(roster.rematchVotes.size).toBe(0);
    expect(roster.lastInputAt.size).toBe(0);
  });

  it('refuses a token still held by an open connection (duplicate tab)', () => {
    const roster = withGuest();
    expect(roster.reclaimCar('tab-a', 5, onGrid, 0, () => true)).toBeUndefined();
    // The live driver is untouched.
    expect(roster.carOf(1)).toBe(1);
    expect(roster.tokens.get(1)).toBe('tab-a');
  });
});
