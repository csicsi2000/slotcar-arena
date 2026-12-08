import { describe, expect, it } from 'vitest';
import { defaultProfile, type PlayerProfile } from '../src/core/Profile';
import type { CarVisual, RaceSnapshot, ResultRow } from '../src/core/types';
import { emptyH2H, headToHead } from '../src/game/HeadToHead';
import { SocialController, type SocialEnv, type SocialFrame } from '../src/game/Social';
import type { DotdResult } from '../src/game/DotdVote';
import type { NetMessage } from '../src/net/P2P';
import { Roster } from '../src/net/Roster';

const ANN = 'ann-0000-0000';
const BEN = 'ben-0000-0000';
const SAM = 'sam-0000-0000';

function profile(name: string, id?: string): PlayerProfile {
  return { ...defaultProfile(), name, ...(id ? { id } : {}) };
}

function car(id: number, extra: Partial<CarVisual> = {}): CarVisual {
  return {
    id, name: `Car ${id}`, colorIndex: id % 8, horn: false, s: 0, lateral: 0, speed: 0, inPit: false, deslotted: false,
    world: { x: 0, z: 0 }, worldY: 0, falling: false, worldAngle: 0, gripLoad: 0, lane: 0, lap: 0, position: 1,
    bestLap: 0, lastLap: 0, laps: [], penalties: 0, wear: 0, slide: 0, finished: false, fuel: 1, pitRequest: false,
    pitTimer: 0, yawOffset: 0, jumpStart: false, ...extra,
  } as CarVisual;
}

function result(carId: number, position: number, extra: Partial<ResultRow> = {}): ResultRow {
  return {
    carId, name: `Car ${carId}`, colorIndex: 0, position, bestLap: 10 + position, totalTime: 60, penaltyTime: 0,
    finishTime: 60 + position, finished: true, laps: 3, lapTimes: [], ...extra,
  };
}

function snap(phase: 'idle' | 'countdown' | 'running' | 'finished', cars: CarVisual[], results: ResultRow[] = [], type = 'race'): RaceSnapshot {
  return {
    t: 0, cars, events: [], grid: cars.map((c) => c.id), mapId: 'test',
    session: {
      type, phase, countdown: 0, clock: 0, timeLimit: 0, totalLaps: 3, results, startTime: 5, startLights: 0,
    },
    safety: { active: false } as RaceSnapshot['safety'],
    weekend: { active: false, stage: null, readyCarIds: [], humanCarIds: [], autoIn: null },
  } as RaceSnapshot;
}

/** A party host with Ann (peer 1, car 1) and Ben (peer 2, car 2) on the grid
 * with one AI (car 100), and Sam watching (peer 3). */
function partyHost(opts: { party?: boolean } = {}) {
  const roster = new Roster();
  roster.admit(1, 1, profile('Ann', ANN), 'tab-a');
  roster.admit(2, 2, profile('Ben', BEN), 'tab-b');
  roster.addSpectator(3, 'Sam', SAM);
  const sent: { to: number | null; msg: NetMessage }[] = [];
  const reactions: string[] = [];
  const frames: SocialFrame[] = [];
  const env: SocialEnv = {
    role: () => 'host',
    party: () => opts.party ?? true,
    hostParty: () => false,
    spectator: () => false,
    localId: () => 0,
    localProfile: () => profile('Host', 'host-0000-0000'),
    roster: () => roster,
    driverIds: () => {
      const ids = new Map<number, string>();
      for (const [peer, carId] of roster.peerCars) {
        const id = roster.profiles.get(peer)?.id;
        if (id) ids.set(carId, id);
      }
      return ids;
    },
    send: (to, msg) => sent.push({ to, msg }),
    sendToHost: () => {},
    toast: () => {},
    hideReactions: () => false,
  };
  const h2h = emptyH2H();
  const social = new SocialController(env, {
    showReaction: (id, name) => reactions.push(`${name}:${id}`),
    frame: (f) => frames.push(f),
  }, h2h);
  const grid = [car(1), car(2), car(100)];
  return { roster, sent, reactions, frames, social, grid, h2h };
}

const sentTo = (sent: { to: number | null; msg: NetMessage }[], peer: number, type: string) =>
  sent.filter((s) => s.to === peer && s.msg.type === type).map((s) => s.msg);

describe('social: predictions on the party host', () => {
  it('takes picks before lights out and rejects late ones with a notice', () => {
    const { social, sent, grid } = partyHost();
    social.update(snap('idle', grid), 0);
    social.onMessage(1, { type: 'predict', winner: 2 }, 0);
    social.onMessage(3, { type: 'predict', winner: 1, deslot: 100 }, 0);
    // A car that is not on the grid is refused.
    social.onMessage(2, { type: 'predict', winner: 42 }, 0);
    expect(social.predictions.entries.size).toBe(2);
    social.update(snap('countdown', grid), 10);
    social.onMessage(2, { type: 'predict', fastest: 1 }, 20);
    expect(social.predictions.entries.size).toBe(3);
    // Lights out.
    social.update(snap('running', grid), 30);
    expect(social.predictions.locked).toBe(true);
    sent.length = 0;
    social.onMessage(1, { type: 'predict', winner: 1 }, 40);
    expect(social.predictions.entries.get(`id:${ANN}`)?.picks.winner).toBe(2);
    expect(sentTo(sent, 1, 'notice')).toHaveLength(1);
    const state = sentTo(sent, 1, 'predict-state')[0] as Extract<NetMessage, { type: 'predict-state' }>;
    expect(state.open).toBe(false);
    expect(state.mine).toEqual({ winner: 2 });
  });

  it('scores at the flag with the first deslot and keeps the evening board', () => {
    const { social, grid } = partyHost();
    social.update(snap('idle', grid), 0);
    social.onMessage(1, { type: 'predict', winner: 2, deslot: 100 }, 0);
    social.onMessage(3, { type: 'predict', winner: 1, fastest: 1 }, 0);
    social.update(snap('countdown', grid), 1);
    social.update(snap('running', grid), 2);
    social.update(snap('running', [car(1), car(2, { deslotted: true }), car(100, { deslotted: true })]), 3);
    social.update(snap('running', grid), 4);
    social.update(snap('finished', grid, [result(2, 1, { bestLap: 9 }), result(1, 2), result(100, 3)]), 5);
    // Ann: winner right (3), deslot wrong (Ben was first off). Sam: nothing.
    expect(social.leaderboard().map((r) => [r.name, r.points])).toEqual([['Ann', 3], ['Sam', 0]]);
    expect(social.predictions.round).toBe(2);
    expect(social.predictions.locked).toBe(false);
  });

  it('unlocks the picks when a running race is restarted', () => {
    const { social, grid } = partyHost();
    social.update(snap('idle', grid), 0);
    social.onMessage(1, { type: 'predict', winner: 2 }, 0);
    social.update(snap('running', grid), 1);
    expect(social.predictions.locked).toBe(true);
    social.update(snap('countdown', grid), 2);
    expect(social.predictions.locked).toBe(false);
    expect(social.predictions.entries.size).toBe(1);
  });

  it('a guest who reconnects under a new peer id replaces their pick instead of adding one', () => {
    const { social, roster, grid } = partyHost();
    social.update(snap('idle', grid), 0);
    social.onMessage(1, { type: 'predict', winner: 2 }, 0);
    roster.drop(1, 0);
    social.peerLeft(1);
    // Back from the same tab: the host gives the car back to peer 9.
    const carId = roster.reclaimCar('tab-a', 9, () => true, 1);
    roster.admit(9, carId!, profile('Ann', ANN), 'tab-a');
    social.onMessage(9, { type: 'predict', winner: 100 }, 1);
    expect(social.predictions.entries.size).toBe(1);
    expect(social.predictions.entries.get(`id:${ANN}`)?.picks.winner).toBe(100);
    // A message from a peer that is gone counts for nothing.
    social.onMessage(1, { type: 'predict', winner: 1 }, 2);
    expect(social.predictions.entries.get(`id:${ANN}`)?.picks.winner).toBe(100);
  });

  it('ignores predictions outside party mode', () => {
    const { social, grid } = partyHost({ party: false });
    social.update(snap('idle', grid), 0);
    social.onMessage(1, { type: 'predict', winner: 2 }, 0);
    expect(social.predictions.entries.size).toBe(0);
  });
});

describe('social: reactions on the host', () => {
  it('relays accepted reactions and rate-limits each sender by identity', () => {
    const { social, sent, reactions, roster } = partyHost();
    for (let i = 0; i < 5; i++) social.onMessage(1, { type: 'react', id: 'fire' }, 1000);
    expect(reactions).toEqual(['Ann:fire', 'Ann:fire', 'Ann:fire']);
    expect(sent.filter((s) => s.msg.type === 'reaction' && s.to === null)).toHaveLength(3);
    // Reconnecting does not refill the bucket.
    roster.drop(1, 0);
    roster.admit(7, 1, profile('Ann', ANN), 'tab-a');
    social.onMessage(7, { type: 'react', id: 'fire' }, 1100);
    expect(reactions).toHaveLength(3);
    // Others are not held back by Ann, and time refills hers.
    social.onMessage(2, { type: 'react', id: 'clap' }, 1100);
    social.onMessage(7, { type: 'react', id: 'wow' }, 2600);
    expect(reactions.slice(3)).toEqual(['Ben:clap', 'Ann:wow']);
  });

  it('drops an unknown reaction id or a sender who never joined', () => {
    const { social, reactions } = partyHost();
    social.onMessage(1, { type: 'react', id: 'rocket' }, 0);
    social.onMessage(55, { type: 'react', id: 'fire' }, 0);
    expect(reactions).toEqual([]);
  });
});

describe('social: Driver of the Day on the party host', () => {
  function finished(social: SocialController, grid: CarVisual[], at = 0) {
    social.update(snap('idle', grid), at);
    social.update(snap('running', grid), at + 1);
    social.update(snap('finished', grid, [result(1, 1), result(2, 2), result(100, 3, { finished: false })]), at + 2);
  }

  it('opens a 15 s vote for the finishers after the flag and tallies one vote per peer', () => {
    const { social, sent, grid } = partyHost();
    const results: DotdResult[] = [];
    social.onDotdResult((r) => results.push(r));
    finished(social, grid, 1000);
    expect(social.dotd.phase).toBe('open');
    expect(social.dotd.candidates.map((c) => c.carId)).toEqual([1, 2]);
    const opened = sentTo(sent, 3, 'dotd')[0] as Extract<NetMessage, { type: 'dotd' }>;
    expect(opened.open).toBe(true);
    expect(opened.endsIn).toBeCloseTo(15, 1);
    sent.length = 0;
    social.onMessage(1, { type: 'dotd-vote', carId: 1 }, 2000); // herself: refused
    expect(sentTo(sent, 1, 'notice')).toHaveLength(1);
    social.onMessage(1, { type: 'dotd-vote', carId: 2 }, 2100);
    social.onMessage(3, { type: 'dotd-vote', carId: 1 }, 2200);
    social.onMessage(3, { type: 'dotd-vote', carId: 2 }, 2300); // Sam changes his mind
    social.onMessage(2, { type: 'dotd-vote', carId: 100 }, 2400); // did not finish
    expect(social.dotd.voteCount).toBe(2);
    social.update(snap('finished', grid, [result(1, 1), result(2, 2)]), 1002 + 15_000);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ winnerCarId: 2, winnerDriverId: BEN, winnerName: 'Car 2', totalVotes: 2 });
    expect(social.dotdResult?.winnerCarId).toBe(2);
    // Late votes do nothing.
    social.onMessage(1, { type: 'dotd-vote', carId: 1 }, 20_000);
    expect(social.dotdResult?.totalVotes).toBe(2);
  });

  it('a new session ends the vote early and still reports it', () => {
    const { social, grid } = partyHost();
    const results: DotdResult[] = [];
    social.onDotdResult((r) => results.push(r));
    finished(social, grid);
    social.onMessage(2, { type: 'dotd-vote', carId: 1 }, 10);
    social.update(snap('countdown', grid), 20);
    expect(results.map((r) => r.winnerCarId)).toEqual([1]);
    expect(social.dotd.phase).toBe('idle');
  });

  it('counts head-to-head records for every pair of the room', () => {
    const { social, grid, h2h } = partyHost();
    social.update(snap('running', grid), 0);
    social.update(snap('finished', grid, [result(2, 1), result(1, 2), result(100, 3)]), 1);
    expect(headToHead(h2h, BEN, ANN)).toEqual({ mine: 1, theirs: 0 });
    // The same classification seen again is not counted twice.
    social.update(snap('running', grid), 2);
    social.update(snap('finished', grid, [result(2, 1), result(1, 2), result(100, 3)]), 3);
    expect(headToHead(h2h, BEN, ANN)).toEqual({ mine: 1, theirs: 0 });
  });
});

describe('roster identity', () => {
  it('names a peer by driver id, else token, and forgets spectators on drop', () => {
    const roster = new Roster();
    roster.admit(1, 1, profile('Ann', ANN), 'tab-a');
    roster.admit(2, 2, profile('Ben'), 'tab-b');
    roster.admit(3, 3, profile('Cat'));
    roster.addSpectator(4, 'Sam', SAM);
    roster.addSpectator(5, 'Tom', undefined, 'tab-t');
    roster.addSpectator(6, 'Old');
    expect([1, 2, 3, 4, 5, 6, 7].map((p) => roster.identity(p))).toEqual([
      `id:${ANN}`, 'tok:tab-b', 'peer:3', `id:${SAM}`, 'tok:tab-t', 'peer:6', null,
    ]);
    expect(roster.nameOf(4)).toBe('Sam');
    roster.drop(4);
    expect(roster.identity(4)).toBeNull();
    expect(roster.spectatorIds.has(4)).toBe(false);
  });
});

describe('social: a guest phone', () => {
  function guest(opts: { spectator?: boolean; hostParty?: boolean } = {}) {
    const toHost: NetMessage[] = [];
    const reactions: string[] = [];
    const env: SocialEnv = {
      role: () => 'guest',
      party: () => false,
      hostParty: () => opts.hostParty ?? true,
      spectator: () => !!opts.spectator,
      localId: () => (opts.spectator ? -1 : 2),
      localProfile: () => profile('Ben', BEN),
      roster: () => new Roster(),
      driverIds: () => new Map(),
      send: () => {},
      sendToHost: (msg) => toHost.push(msg),
      toast: () => {},
      hideReactions: () => false,
    };
    const h2h = emptyH2H();
    let last: SocialFrame | null = null;
    const social = new SocialController(env, {
      showReaction: (id, name) => reactions.push(`${name}:${id}`),
      frame: (f) => { last = f; },
    }, h2h);
    return { social, toHost, reactions, h2h, lastFrame: () => last };
  }

  it('keeps its own head-to-head records from the host\'s driver list', () => {
    const { social, h2h } = guest();
    social.onMessage(0, { type: 'drivers', list: [{ carId: 1, pid: ANN, name: 'Ann' }, { carId: 2, pid: BEN, name: 'Ben' }] });
    const grid = [car(1), car(2), car(100)];
    social.update(snap('running', grid), 0);
    social.update(snap('finished', grid, [result(1, 1), result(100, 2), result(2, 3)]), 1);
    expect(headToHead(h2h, BEN, ANN)).toEqual({ mine: 0, theirs: 1 });
    expect(social.rivalLines()[0]).toMatchObject({ name: 'Ann', mine: 0, theirs: 1 });
    // Ann did not finish the next one: it does not count.
    social.update(snap('running', grid), 2);
    const next = snap('finished', grid, [result(2, 1), result(1, 2, { finished: false })]);
    next.session.startTime = 99;
    social.update(next, 3);
    expect(headToHead(h2h, BEN, ANN)).toEqual({ mine: 0, theirs: 1 });
  });

  it('sends picks and votes, never for its own car', () => {
    const { social, toHost, lastFrame } = guest();
    social.handleAction('predict:winner:1');
    social.handleAction('predict:nonsense:1');
    social.handleAction('predict:winner:abc');
    expect(toHost).toEqual([{ type: 'predict', winner: 1 }]);
    social.onMessage(0, {
      type: 'dotd', open: true, endsIn: 15,
      candidates: [{ carId: 1, name: 'Ann', colorIndex: 0 }, { carId: 2, name: 'Ben', colorIndex: 1 }],
    }, 0);
    social.handleAction('dotd:2');
    social.handleAction('dotd:1');
    expect(toHost.slice(1)).toEqual([{ type: 'dotd-vote', carId: 1 }]);
    social.update(null, 200);
    const vote = lastFrame()?.phoneVote;
    expect(vote?.exclude).toBe(2);
    expect(vote?.mine).toBe(1);
  });

  it('a party phone is a controller: it sends reactions but only a spectator shows them', () => {
    const phone = guest();
    phone.social.onMessage(0, { type: 'reaction', id: 'fire', name: 'Ann' });
    expect(phone.reactions).toEqual([]);
    phone.social.handleAction('react:fire', 0);
    phone.social.handleAction('react:rocket', 0);
    expect(phone.toHost).toEqual([{ type: 'react', id: 'fire' }]);
    const watcher = guest({ spectator: true });
    watcher.social.onMessage(0, { type: 'reaction', id: 'fire', name: 'Ann' });
    expect(watcher.reactions).toEqual(['Ann:fire']);
    const online = guest({ hostParty: false });
    online.social.onMessage(0, { type: 'reaction', id: 'clap', name: 'Ann' });
    expect(online.reactions).toEqual(['Ann:clap']);
  });
});
