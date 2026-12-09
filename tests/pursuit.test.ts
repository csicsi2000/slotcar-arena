import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASE_GRIP, emptyInput, type CarInput, type RaceSnapshot } from '../src/core/types';
import { AIDriver } from '../src/game/AIDriver';
import { BroadcastDirector, BroadcastFeed, RaceTiming, type BroadcastMoment } from '../src/game/Broadcast';
import { recordRound, createChampionship } from '../src/game/Championship';
import {
  gapToTarget, maxSlotNudge, PursuitWatcher, pursuitResultText, pursuitStartSlots, slotHazard, slotIsClean,
  PURSUIT_SETBACK_MAX, PURSUIT_SETBACK_SHARE,
} from '../src/game/Pursuit';
import { RaceManager } from '../src/game/RaceManager';
import { PHYSICS } from '../src/physics/CarPhysics';
import { SnapshotDecoder, SnapshotEncoder, KEY_EVERY } from '../src/net/SnapshotDelta';
import { validateNetMessage } from '../src/net/validate';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { disableDeslots, makeTrack } from './helpers';

beforeEach(() => { PHYSICS.grip = BASE_GRIP; });
afterEach(() => { PHYSICS.grip = BASE_GRIP; });

const DT = 1 / 60;

function input(throttle: number): CarInput {
  return { ...emptyInput(), throttle };
}

/** A pursuit with human cars `ids` (start order = slot order). */
/** Brute force: the most cars of `n` evenly spaced (each nudged up to the
 * allowed few metres; two cars not at all) that can stand on clean slots. */
function bestCleanCount(track: TrackModel, n: number): number {
  const spacing = track.length / n;
  const nudge = n === 2 ? 0 : maxSlotNudge(spacing);
  let best = 0;
  for (let o = 0; o < spacing && best < n; o += 0.5) {
    let ok = 0;
    for (let k = 0; k < n; k++) {
      for (let d = -nudge; d <= nudge; d += 0.5) {
        if (slotIsClean(track, track.wrapS(o + k * spacing + d))) { ok++; break; }
      }
    }
    best = Math.max(best, ok);
  }
  return best;
}

function pursuit(ids: number[], laps = 8): RaceManager {
  const race = new RaceManager(makeTrack());
  race.pursuitMode = true;
  race.raceLength = { laps, minutes: 0 };
  ids.forEach((id, i) => race.addCar(id, `Car ${id}`, i, false));
  race.startSession('race');
  return race;
}

/** Sit out the start lights without touching the throttle. */
function toLightsOut(race: RaceManager): void {
  for (let t = 0; t < 10 && race.session.phase === 'countdown'; t += DT) race.update(DT, new Map());
  expect(race.session.phase).toBe('running');
}

/** Drive until the race ends or `seconds` pass, each car at its throttle. */
function drive(race: RaceManager, throttles: Record<number, number>, seconds: number): void {
  for (let t = 0; t < seconds && race.session.phase !== 'finished'; t += DT) {
    const inputs = new Map<number, CarInput>();
    for (const [id, th] of Object.entries(throttles)) inputs.set(Number(id), input(th));
    race.update(DT, inputs);
  }
}

describe('pursuit start slots', () => {
  it('spreads the cars evenly round every built-in circuit, clear of the hazards', () => {
    for (const map of BUILTIN_MAPS) {
      const track = new TrackModel(map);
      for (const n of [2, 3, 4, 6, 8]) {
        const slots = pursuitStartSlots(track, n);
        const spacing = track.length / n;
        expect(slots).toHaveLength(n);
        // Even gaps; a slot is only ever nudged a few metres off a hazard.
        for (let k = 1; k < n; k++) {
          expect(Math.abs(slots[k] - slots[k - 1] - spacing)).toBeLessThanOrEqual(2 * maxSlotNudge(spacing) + 1e-6);
        }
        expect(slots[n - 1] - slots[0]).toBeLessThan(track.length);
        // Two and three cars stand clean of pit branches, lane-change pieces,
        // bridge crossings and tight corners whenever any placement allows
        // it (a hairpin-heavy lap like Brackwater Dogbone or Willowmere Esses
        // may not have three clean spots a third of a lap apart).
        if (n <= 3) {
          const clean = slots.filter((s) => slotIsClean(track, s)).length;
          expect(clean, `${map.name} ×${n}`).toBe(bestCleanCount(track, n));
          if (n === 2) expect(slots[1] - slots[0]).toBeCloseTo(spacing, 6);
        }
        // Never worse than simply spacing the cars from the line.
        const cost = (list: number[]) => list.reduce((sum, s) => sum + slotHazard(track, s), 0);
        const naive = Array.from({ length: n }, (_, k) => k * spacing);
        const bad = (list: number[]) => list.filter((s) => !slotIsClean(track, s)).length;
        expect(bad(slots)).toBeLessThanOrEqual(bad(naive));
        if (bad(slots) === 0 && bad(naive) === 0) expect(cost(slots)).toBeLessThanOrEqual(cost(naive) + 1e-6);
      }
    }
  });

  it('rates the hazards it must avoid', () => {
    const track = makeTrack();
    // The pit-entry branch, a lane-change piece and the tightest corner are out.
    expect(slotIsClean(track, track.pitEntryS + 3)).toBe(false);
    expect(slotIsClean(track, track.laneChangeZones[0].s + 2)).toBe(false);
    let tight = 0;
    for (let s = 0; s < track.length; s += 1) {
      if (Math.abs(track.curvatureAt(s)) > Math.abs(track.curvatureAt(tight))) tight = s;
    }
    expect(slotHazard(track, tight)).toBeGreaterThan(slotHazard(track, pursuitStartSlots(track, 2)[0]));
  });

  it('stages the field standing in its slots, not on the grid boxes', () => {
    const race = pursuit([0, 1, 2]);
    const p = race.session.pursuit!;
    expect(p.order).toEqual([0, 1, 2]);
    expect(race.session.consumption).toBe(0);
    expect(race.session.joker).toBeUndefined();
    race.cars.forEach((car) => {
      const k = p.order.indexOf(car.id);
      expect(car.s).toBeCloseTo(race.track.wrapS(p.start[k]), 6);
      expect(car.speed).toBe(0);
      expect(car.lane).toBe(k % race.track.map.laneCount);
    });
    // Each car chases the next, and the last chases the first.
    expect(race.getCar(0)!.pursuit).toMatchObject({ target: 1, chaser: 2 });
    expect(race.getCar(2)!.pursuit).toMatchObject({ target: 0, chaser: 1 });
    expect(race.getCar(0)!.pursuitGap!.gap).toBeCloseTo(race.track.length / 3, 4);
  });

  it('sets a jump starter back towards its chaser instead of sending it to a grid rear', () => {
    const race = pursuit([0, 1]);
    const before = race.session.pursuit!.start[1];
    expect(race.session.pursuit!.setback).toEqual([0, 0]);
    // Car 1 floors it while the lights are still on.
    for (let t = 0; t < 2 && race.session.phase === 'countdown'; t += DT) {
      race.update(DT, new Map([[1, input(1)]]));
      if (race.getCar(1)!.jumpStart) break;
    }
    const car = race.getCar(1)!;
    expect(car.jumpStart).toBe(true);
    const metres = Math.min(PURSUIT_SETBACK_MAX, race.session.pursuit!.spacing * PURSUIT_SETBACK_SHARE);
    expect(race.session.pursuit!.start[1]).toBe(before);
    expect(race.session.pursuit!.setback[1]).toBeCloseTo(metres, 6);
    expect(car.s).toBeCloseTo(race.track.wrapS(before - metres), 6);
    expect(car.speed).toBe(0);
    // Its target is further away, and its chaser closer: ground lost.
    expect(car.pursuitGap!.gained).toBeCloseTo(-metres, 4);
    expect(race.getCar(0)!.pursuitGap!.gained).toBeCloseTo(metres, 4);
    expect(race.events.some((e) => e.text.includes('jump start'))).toBe(true);
  });
});

describe('pursuit catching', () => {
  it('a chaser closing to contact in the same lane catches its target', () => {
    disableDeslots();
    const race = pursuit([0, 1]);
    // Both cars in lane 0: car 0 can only close up to car 1's bumper.
    const prey = race.getCar(1)!;
    prey.lane = 0; prey.targetLane = 0; prey.lateral = race.track.laneOffset(0);
    let gapAtCatch = NaN;
    race.onPursuitCaught = (chaser, caught) => {
      expect([chaser, caught]).toEqual([0, 1]);
      gapAtCatch = race.track.forwardDistance(race.getCar(0)!.s, race.getCar(1)!.s);
    };
    toLightsOut(race);
    drive(race, { 0: 1, 1: 0.35 }, 120);
    expect(race.session.pursuit!.out).toEqual([expect.objectContaining({ id: 1, by: 0 })]);
    // Caught at the bumper, not by passing through it.
    expect(gapAtCatch).toBeGreaterThan(PHYSICS.carLength - 0.5);
    expect(gapAtCatch).toBeLessThan(PHYSICS.carLength + 0.5);
    expect(race.session.phase).toBe('finished');
    expect(race.session.pursuit!.winner).toBe(0);
    expect(race.session.results.map((r) => r.carId)).toEqual([0, 1]);
    expect(race.session.results.every((r) => r.finished)).toBe(true);
    expect(pursuitResultText(race.session.results[1])).toContain('Caught by Car 0');
  });

  it('passing the target in the other lane catches it too', () => {
    disableDeslots();
    const race = pursuit([0, 1]);
    expect(race.getCar(0)!.lane).not.toBe(race.getCar(1)!.lane);
    let passed = false;
    race.onPursuitCaught = () => {
      const gap = gapToTarget(
        { ...race.session.pursuit!, out: [] }, race.session.pursuitDist!, race.track.length, 0,
      );
      passed = gap <= 0;
    };
    toLightsOut(race);
    drive(race, { 0: 1, 1: 0.35 }, 120);
    expect(passed).toBe(true);
    expect(race.session.pursuit!.out[0]).toMatchObject({ id: 1, by: 0 });
    expect(race.session.pursuit!.winner).toBe(0);
  });

  it('a caught car pulls off the racing line and is lifted away, never an obstacle', () => {
    disableDeslots();
    const race = pursuit([0, 1, 2]);
    toLightsOut(race);
    drive(race, { 0: 1, 1: 0.35, 2: 0.35 }, 120);
    const caught = race.getCar(1)!;
    expect(caught.finished).toBe(true);
    // A few seconds on, the marshal has lifted it off the track.
    drive(race, { 0: 1, 2: 0.35 }, 3);
    expect(caught.parked).toBe(true);
  });

  it('classifies the field in elimination order, the last car running first', () => {
    disableDeslots();
    const race = pursuit([0, 1, 2, 3], 20);
    const caught: [number, number][] = [];
    let won = -1;
    race.onPursuitCaught = (a, b) => caught.push([a, b]);
    race.onPursuitWon = (w) => { won = w; };
    const events: { type: string; carId?: number; count?: number }[] = [];
    const push = race.pushEvent.bind(race);
    race.pushEvent = (body) => { events.push(body as (typeof events)[number]); push(body); };
    toLightsOut(race);
    // Car 0 is much quicker: it catches 1, then 2, then 3 round the lap.
    drive(race, { 0: 1, 1: 0.32, 2: 0.32, 3: 0.32 }, 300);
    expect(caught).toEqual([[0, 1], [0, 2], [0, 3]]);
    expect(won).toBe(0);
    // The catches and the win are race events too (achievements), and the
    // shuffling order round the lap is never reported as overtakes.
    expect(events.filter((e) => e.type === 'pursuitCatch').map((e) => e.count)).toEqual([1, 2, 3]);
    expect(events.filter((e) => e.type === 'pursuitWin').map((e) => e.carId)).toEqual([0]);
    expect(events.some((e) => e.type === 'overtake')).toBe(false);
    expect(race.session.pursuit!.out.map((o) => o.id)).toEqual([1, 2, 3]);
    expect(race.session.results.map((r) => r.carId)).toEqual([0, 3, 2, 1]);
    expect(race.session.results.map((r) => r.pursuit?.out)).toEqual([undefined, 3, 2, 1]);
    // Live positions agree with the classification.
    expect(race.cars.find((c) => c.id === 3)!.position).toBe(2);
  });

  it('times out on the lap limit and the car that gained most ground wins', () => {
    disableDeslots();
    const race = pursuit([0, 1, 2], 1);
    expect(race.session.pursuit!.lapLimit).toBe(1);
    toLightsOut(race);
    drive(race, { 0: 0.9, 1: 0.75, 2: 0.7 }, 120);
    const p = race.session.pursuit!;
    expect(race.session.phase).toBe('finished');
    expect(p.out).toHaveLength(0);
    expect(p.timeout).toBe(true);
    const rows = race.session.results;
    const gained = rows.map((r) => r.pursuit!.gained!);
    // Ordered by ground gained; the winner gained the most.
    for (let i = 1; i < gained.length; i++) expect(gained[i - 1]).toBeGreaterThanOrEqual(gained[i]);
    expect(p.winner).toBe(rows[0].carId);
    expect(rows[0].carId).toBe(0);
    expect(rows.every((r) => r.finished)).toBe(true);
    expect(pursuitResultText(rows[0])).toMatch(/m gained/);
  });

  it('a timed race length gives a lap limit of at least two laps', () => {
    const race = new RaceManager(makeTrack());
    race.pursuitMode = true;
    race.raceLength = { laps: 0, minutes: 3 };
    race.addCar(0, 'A', 0);
    race.addCar(1, 'B', 1);
    race.startSession('race');
    expect(race.session.pursuit!.lapLimit).toBeGreaterThanOrEqual(2);
    expect(race.session.timeLimit).toBe(0);
    expect(race.session.totalLaps).toBe(0);
  });
});

describe('pursuit rules', () => {
  it('a deslot never deploys the safety car, but the marshal reslot still costs time', () => {
    const race = pursuit([0, 1]);
    race.setSafetyCarEnabled(true);
    toLightsOut(race);
    PHYSICS.grip = 0.4;
    let deslots = 0;
    for (let t = 0; t < 20; t += DT) {
      race.update(DT, new Map([[0, input(1)], [1, input(1)]]));
      if (race.cars.some((c) => c.deslotted)) deslots++;
      expect(race.safety.active).toBe(false);
      expect(race.safety.phase).toBe('parked');
    }
    expect(deslots).toBeGreaterThan(0);
    expect(race.cars.some((c) => c.offCount > 0)).toBe(true);
    // The host's button does nothing in a pursuit either.
    race.triggerSafetyCar('test');
    expect(race.safety.active).toBe(false);
  });

  it('the same deslot in a classic race does deploy it (control)', () => {
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'A', 0);
    race.setSafetyCarEnabled(true);
    race.startSession('race');
    toLightsOut(race);
    PHYSICS.grip = 0.4;
    let deployed = false;
    for (let t = 0; t < 20 && !deployed; t += DT) {
      race.update(DT, new Map([[0, input(1)]]));
      deployed = race.safety.active;
    }
    expect(deployed).toBe(true);
  });

  it('collision penalties still count against ground gained', () => {
    const race = pursuit([0, 1]);
    toLightsOut(race);
    race.update(DT, new Map());
    const before = race.getCar(0)!.pursuitGap!.gained;
    race.getCar(0)!.penalties.push({ seconds: 5, reason: 'test', lap: 0 });
    race.update(DT, new Map());
    expect(race.getCar(0)!.pursuitGap!.gained).toBeLessThan(before - 5 * 7);
  });

  it('awards no championship points for pursuit unless the championship picks it', () => {
    disableDeslots();
    const race = pursuit([0, 1]);
    toLightsOut(race);
    drive(race, { 0: 1, 1: 0.35 }, 120);
    const results = race.session.results;
    const plain = recordRound(createChampionship('Cup', ['a', 'b']), results, new Set());
    expect(plain.round).toBe(1);
    expect(plain.drivers.every((d) => d.points === 0)).toBe(true);
    const chase = recordRound(createChampionship('Chase Cup', ['a', 'b'], 'race', { pursuit: true }), results, new Set());
    expect(chase.drivers.find((d) => d.name === 'Car 0')!.points).toBe(25);
    expect(chase.drivers.find((d) => d.name === 'Car 1')!.points).toBe(18);
  });
});

describe('pursuit AI', () => {
  it('chases down a slower car and catches it', () => {
    disableDeslots();
    const race = new RaceManager(makeTrack());
    race.pursuitMode = true;
    race.addCar(100, 'AI', 0, true);
    race.addCar(1, 'Slow', 1, false);
    race.startSession('race');
    const ai = new AIDriver(100, 'hard');
    race.robotReaction = () => 0.2;
    const startLane = race.getCar(100)!.lane;
    let switched = false;
    for (let t = 0; t < 240 && race.session.phase !== 'finished'; t += DT) {
      const car = race.getCar(100)!;
      const inputs = new Map<number, CarInput>([
        [100, ai.update(car, race.track, race.cars, DT, race.session)],
        [1, input(race.session.phase === 'running' ? 0.7 : 0)],
      ]);
      race.update(DT, inputs);
      if (car.lane !== startLane) switched = true;
    }
    expect(race.session.pursuit!.out[0]).toMatchObject({ id: 1, by: 100 });
    expect(race.session.pursuit!.winner).toBe(100);
    // It committed to the target's lane to catch it at the bumper.
    expect(switched).toBe(true);
  });

  it('never boxes in a pursuit (no fuel or tyre wear)', () => {
    disableDeslots();
    const race = pursuit([0], 3);
    race.addCar(100, 'AI', 1, true);
    race.startSession('race');
    const ai = new AIDriver(100, 'medium');
    const car = race.getCar(100)!;
    car.wear = 0.9;
    car.fuel = 0.1;
    let pitted = false;
    for (let t = 0; t < 30; t += DT) {
      const out = ai.update(car, race.track, race.cars, DT, race.session);
      if (out.pitToggle) pitted = true;
      race.update(DT, new Map([[100, out]]));
    }
    expect(pitted).toBe(false);
  });

  it('defends by changing lanes away from a chaser closing in its lane', () => {
    disableDeslots();
    const race = pursuit([0], 8);
    race.addCar(100, 'AI', 1, true);
    race.startSession('race');
    const ai = new AIDriver(100, 'easy');
    toLightsOut(race);
    const prey = race.getCar(100)!;
    const chaser = race.getCar(0)!;
    // Put the chaser 22 m behind the AI in the same lane, already inside an
    // easy driver's defend window (25 m + aggression * 25 m). Starting it
    // farther back made the test depend on the AI's random launch: a quick
    // start held the gap open at top speed and the AI never had to defend.
    const lane = prey.lane;
    chaser.lane = lane; chaser.targetLane = lane; chaser.lateral = race.track.laneOffset(lane);
    chaser.s = race.track.wrapS(prey.s - 22);
    race.update(0, new Map());
    let moved = false;
    for (let t = 0; t < 30 && !moved && race.session.phase !== 'finished'; t += DT) {
      const out = ai.update(prey, race.track, race.cars, DT, race.session);
      // Enough throttle to keep closing, not so much it catches the AI
      // before the next lane-change marker.
      race.update(DT, new Map([[100, out], [0, input(0.85)]]));
      if (prey.lane !== lane || prey.laneT > 0) moved = true;
    }
    expect(moved).toBe(true);
  });
});

describe('pursuit replication', () => {
  function wire(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value));
  }

  it('carries the chase through snapshots, slow fields and validation', () => {
    disableDeslots();
    const race = pursuit([0, 1, 2]);
    toLightsOut(race);
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    let last: RaceSnapshot | null = null;
    let omittedSession = false;
    let omittedCar = false;
    for (let n = 1; n <= KEY_EVERY * 2; n++) {
      race.update(1 / 30, new Map([[0, input(1)], [1, input(0.5)], [2, input(0.5)]]));
      const snap = race.snapshot();
      const encoded = wire(enc.encode(snap)) as { session: { pursuit?: unknown }; cars: { pursuit?: unknown }[] };
      // A slow field left out of a delta frame is simply absent on the wire.
      if (snap.session.pursuit && encoded.session.pursuit === undefined) omittedSession = true;
      if (snap.cars.some((c, i) => c.pursuit && encoded.cars[i].pursuit === undefined)) omittedCar = true;
      const msg = validateNetMessage({ type: 'state', snapshot: dec.decode(encoded, n), n });
      expect(msg?.type).toBe('state');
      if (msg?.type !== 'state') continue;
      expect(msg.snapshot.session.pursuit).toEqual(snap.session.pursuit);
      expect(msg.snapshot.session.pursuitDist).toEqual(snap.session.pursuitDist);
      for (const car of snap.cars) {
        const got = msg.snapshot.cars.find((c) => c.id === car.id)!;
        expect(got.pursuit).toEqual(car.pursuit);
        expect(got.pursuitGap!.gap).toBeCloseTo(car.pursuitGap!.gap, 6);
      }
      last = msg.snapshot;
    }
    // The roles and elimination order ride as slow fields.
    expect(omittedSession).toBe(true);
    expect(omittedCar).toBe(true);
    expect(last!.session.pursuit!.order).toEqual([0, 1, 2]);
  });

  it('a migrating host carries the chase on from the last snapshot', () => {
    disableDeslots();
    const race = pursuit([0, 1, 2]);
    toLightsOut(race);
    drive(race, { 0: 1, 1: 0.5, 2: 0.5 }, 4);
    const snap = wire(race.snapshot()) as RaceSnapshot;
    const next = new RaceManager(makeTrack());
    next.restore(snap, (id) => id, new Set());
    expect(next.session.pursuit).toEqual(snap.session.pursuit);
    next.update(DT, new Map());
    const g0 = next.getCar(0)!.pursuitGap!.gap;
    expect(g0).toBeCloseTo(race.getCar(0)!.pursuitGap!.gap, 0);
    drive(next, { 0: 1, 1: 0.35, 2: 0.35 }, 200);
    expect(next.session.pursuit!.out[0]).toMatchObject({ id: 1, by: 0 });
  });

  it('fires the watcher hooks once per catch and once per win', () => {
    disableDeslots();
    const race = pursuit([0, 1]);
    const caught: [number, number][] = [];
    const wins: number[] = [];
    const watcher = new PursuitWatcher({ caught: (a, b) => caught.push([a, b]), won: (w) => wins.push(w) });
    toLightsOut(race);
    for (let t = 0; t < 120 && race.session.phase !== 'finished'; t += DT) {
      race.update(DT, new Map([[0, input(1)], [1, input(0.35)]]));
      watcher.update(race.snapshot());
    }
    watcher.update(race.snapshot());
    watcher.update(race.snapshot());
    expect(caught).toEqual([[0, 1]]);
    expect(wins).toEqual([0]);
  });
});

describe('pursuit party broadcast', () => {
  it('announces catches, favours closing chases and shows the pursuit podium', () => {
    disableDeslots();
    const race = pursuit([0, 1, 2], 20);
    const feed = new BroadcastFeed();
    const director = new BroadcastDirector();
    const timing = new RaceTiming();
    const moments: BroadcastMoment[] = [];
    const chaseCaptions = new Set<string>();
    toLightsOut(race);
    for (let t = 0; t < 300 && race.session.phase !== 'finished'; t += DT) {
      race.update(DT, new Map([[0, input(1)], [1, input(0.32)], [2, input(0.32)]]));
      const snap = race.snapshot();
      timing.update(snap.session.clock, snap.cars, race.track.length);
      for (const m of feed.update(snap)) {
        moments.push(m);
        director.notify(m);
      }
      const call = director.update(DT, snap, timing);
      if (/hunts/.test(call.caption)) chaseCaptions.add(call.caption);
    }
    const snap = race.snapshot();
    for (const m of feed.update(snap)) moments.push(m);
    // One catch moment per elimination, credited to the chaser; no
    // spurious overtakes from the ground-gained ranking.
    const catches = moments.filter((m) => m.kind === 'caught');
    expect(catches.map((m) => [m.carId, m.otherId])).toEqual([[0, 1], [0, 2]]);
    expect(catches.every((m) => m.replay)).toBe(true);
    expect(moments.some((m) => m.kind === 'overtake' || m.kind === 'leader')).toBe(false);
    expect(moments.some((m) => m.kind === 'finish' && m.carId === 0)).toBe(true);
    // The director put the hunt on screen at some point.
    expect([...chaseCaptions].some((c) => c.includes('Car 0 hunts'))).toBe(true);
    // The podium and classification rows carry pursuit text.
    expect(snap.session.results.map((r) => pursuitResultText(r))).toEqual([
      'Last car running', expect.stringMatching(/^Caught by Car 0/), expect.stringMatching(/^Caught by Car 0/),
    ]);
  });
});
