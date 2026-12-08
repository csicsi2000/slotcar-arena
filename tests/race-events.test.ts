import { describe, expect, it } from 'vitest';
import { emptyInput } from '../src/core/types';
import { pitGrade, RaceManager } from '../src/game/RaceManager';
import {
  detectOvertakes, RaceEventInbox, RaceEventLog, sanitizeRaceEvent, sanitizeRaceEvents, type RaceEvent, type OvertakeCar,
} from '../src/game/RaceEvents';
import { createCar, PHYSICS, resolveCarContacts } from '../src/physics/CarPhysics';
import { validateNetMessage } from '../src/net/validate';
import { SnapshotDecoder, SnapshotEncoder } from '../src/net/SnapshotDelta';
import { disableDeslots, makeCtx, makeTrack } from './helpers';

const types = (race: RaceManager) => race.raceLog.recent().map((e) => e.type);

/** Run until the lights are out and the race clock is past `clock`. */
function runTo(race: RaceManager, clock: number): void {
  for (let i = 0; i < 2000 && (race.session.phase !== 'running' || race.session.clock < clock); i++) {
    race.update(0.05, new Map());
  }
}

describe('structured race events', () => {
  it('opens every session with sessionStart and sends events in the snapshot', () => {
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'P1', 0);
    race.startSession('race');
    const snap = race.snapshot();
    const start = snap.raceEvents!.find((e) => e.type === 'sessionStart');
    expect(start).toMatchObject({ type: 'sessionStart', session: 'race', circuit: 'test_oval', totalLaps: 8, timed: false });
    expect(start!.id).toBeGreaterThan(0);
  });

  it('emits a lap event with the lap time, flagging a new best', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    race.startSession('practice');
    race.update(4, new Map());
    const cross = () => {
      car.s = track.wrapS(track.length - 2);
      car.prevS = car.s;
      car.speed = 12;
      race.update(0.2, new Map([[0, { ...emptyInput(), throttle: 0.5 }]]));
    };
    cross();
    for (let i = 0; i < 120; i++) race.update(0.05, new Map());
    cross();
    const laps = race.raceLog.recent().filter((e): e is Extract<RaceEvent, { type: 'lap' }> => e.type === 'lap');
    expect(laps.map((l) => l.lap)).toEqual([1, 2]);
    expect(laps[0].time).toBe(0);
    expect(laps[1].time).toBeGreaterThan(3);
    expect(laps[1].best).toBe(true);
  });

  it('reports a deslot, and a jump start at the lights', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    race.addCar(1, 'P2', 1);
    race.startSession('race');
    // Floor it while the lights are still on.
    for (let i = 0; i < 20; i++) race.update(0.05, new Map([[0, { ...emptyInput(), throttle: 1 }]]));
    expect(types(race)).toContain('jumpStart');
    expect(race.raceLog.recent().find((e) => e.type === 'jumpStart')).toMatchObject({ carId: 0 });

    runTo(race, 1);
    let bendS = 0;
    for (const sample of track.samples) {
      if (Math.abs(sample.curvature) > Math.abs(track.sampleAt(bendS).curvature)) bendS = sample.s;
    }
    car.s = bendS;
    car.prevS = bendS;
    car.speed = 40;
    const saved = PHYSICS.grip;
    PHYSICS.grip = 0.0001;
    try { race.update(0.02, new Map()); } finally { PHYSICS.grip = saved; }
    expect(car.deslotted).toBe(true);
    expect(race.raceLog.recent().filter((e) => e.type === 'deslot')).toHaveLength(1);
  });

  it('detects an overtake made during a lane change', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const a = race.addCar(0, 'A', 0);
    const b = race.addCar(1, 'B', 1);
    race.startSession('race');
    runTo(race, 4);
    // A ahead in lane 0, B behind and switching lanes.
    const place = (car: typeof a, s: number) => { car.s = s; car.prevS = s; car.speed = 0; };
    place(a, 120);
    place(b, 110);
    race.update(0.02, new Map());
    expect(a.position).toBeLessThan(b.position);
    b.targetLane = b.lane === 0 ? 1 : 0;
    b.laneT = 0.4;
    race.update(0.02, new Map());
    place(b, 130);
    race.update(0.02, new Map());
    const pass = race.raceLog.recent().find((e) => e.type === 'overtake');
    expect(pass).toMatchObject({ type: 'overtake', carId: 1, passedId: 0, position: 1, laneSwitch: true });
    expect((pass as Extract<RaceEvent, { type: 'overtake' }>).switchId).toBeGreaterThan(0);
  });

  it('publishes the classification once as sessionEnd', () => {
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'P1', 0);
    race.addCar(100, 'AI 1', 1, true);
    race.robotLevel = (id) => (id === 100 ? 'hard' : undefined);
    race.startSession('race');
    runTo(race, 1);
    race.skipSession();
    race.update(0.02, new Map());
    race.update(0.02, new Map());
    const ends = race.raceLog.recent().filter((e): e is Extract<RaceEvent, { type: 'sessionEnd' }> => e.type === 'sessionEnd');
    expect(ends).toHaveLength(1);
    expect(ends[0].results).toHaveLength(2);
    expect(ends[0].results.find((r) => r.carId === 100)).toMatchObject({ robot: true, ai: 'hard' });
    expect(ends[0].weekend).toBe(false);
  });

  it('lets features layered on top push their own events', () => {
    const race = new RaceManager(makeTrack());
    race.pushEvent({ type: 'medal', carId: 0, circuit: 'test_oval', medal: 'gold' });
    expect(race.snapshot().raceEvents!.at(-1)).toMatchObject({ type: 'medal', medal: 'gold' });
  });

  it('reports genuine contact through the physics hook', () => {
    const track = makeTrack();
    const changer = createCar(0, 'Changer', 0, track, 50, 0);
    const victim = createCar(1, 'Victim', 1, track, 51, 1);
    changer.targetLane = 1;
    changer.laneT = 0.5;
    changer.lateral = (track.laneOffset(0) + track.laneOffset(1)) / 2;
    changer.speed = 20;
    victim.speed = 20;
    const hits: [number, number, number | null][] = [];
    const ctx = makeCtx(track, [changer, victim]);
    ctx.onContact = (t, l, f) => hits.push([t.id, l.id, f?.id ?? null]);
    resolveCarContacts([changer, victim], ctx);
    expect(hits).toHaveLength(1);
    expect(hits[0][2]).toBe(0);
  });

  it('grades a pit stop from its crew-dial presses', () => {
    expect(pitGrade(undefined)).toBe('none');
    expect(pitGrade([3, 3, 3])).toBe('perfect');
    expect(pitGrade([3, 2, 3])).toBe('good');
    expect(pitGrade([3, 1, 3, 3])).toBe('miss');
  });
});

describe('overtake detection', () => {
  const car = (id: number, position: number, extra: Partial<OvertakeCar> = {}): OvertakeCar => ({
    id, position, lap: 2, inPit: false, deslotted: false, finished: false, ...extra,
  });

  it('finds every car passed and ignores places swapped in the pits or by a deslot', () => {
    const prev = new Map([[1, 1], [2, 2], [3, 3], [4, 4]]);
    const cd = new Map<string, number>();
    const passes = detectOvertakes(prev, [car(4, 1), car(1, 2), car(2, 3, { inPit: true }), car(3, 4)], 10, cd);
    expect(passes.map((p) => p.passedId).sort()).toEqual([1, 3]);
    expect(passes.every((p) => p.carId === 4 && p.position === 1)).toBe(true);
  });

  it('does not count the same pair swapping back and forth', () => {
    const cd = new Map<string, number>();
    expect(detectOvertakes(new Map([[1, 1], [2, 2]]), [car(2, 1), car(1, 2)], 10, cd)).toHaveLength(1);
    expect(detectOvertakes(new Map([[1, 2], [2, 1]]), [car(1, 1), car(2, 2)], 10.1, cd)).toHaveLength(0);
    expect(detectOvertakes(new Map([[1, 1], [2, 2]]), [car(2, 1), car(1, 2)], 11, cd)).toHaveLength(0);
    expect(detectOvertakes(new Map([[1, 1], [2, 2]]), [car(2, 1), car(1, 2)], 17, cd)).toHaveLength(1);
  });
});

describe('event stream plumbing', () => {
  it('dedupes repeated snapshots and keeps the session history', () => {
    const log = new RaceEventLog();
    const inbox = new RaceEventInbox();
    log.push({ type: 'sessionStart', session: 'race', circuit: 'x', totalLaps: 5, timed: false, weekend: false }, 1);
    log.push({ type: 'lap', carId: 0, lap: 1, time: 0, best: false }, 2);
    expect(inbox.ingest(log.recent(), 'x')).toHaveLength(2);
    expect(inbox.ingest(log.recent(), 'x')).toHaveLength(0);
    log.push({ type: 'deslot', carId: 0, lap: 1 }, 3);
    expect(inbox.ingest(log.recent(), 'x').map((e) => e.type)).toEqual(['deslot']);
    expect(inbox.sessionEvents()).toHaveLength(3);
    // A new session clears the history.
    log.push({ type: 'sessionStart', session: 'race', circuit: 'x', totalLaps: 5, timed: false, weekend: false }, 4);
    inbox.ingest(log.recent(), 'x');
    expect(inbox.sessionEvents()).toHaveLength(1);
    // Old events leave the snapshot window.
    log.prune(100);
    expect(log.recent()).toHaveLength(0);
  });

  it('survives the network: validation and snapshot deltas', () => {
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'P1', 0);
    race.startSession('race');
    race.pushEvent({ type: 'overtake', carId: 0, passedId: 1, position: 1, lap: 3, laneSwitch: true, switchId: 2 });
    const snap = race.snapshot();
    const enc = new SnapshotEncoder();
    const dec = new SnapshotDecoder();
    const wire = JSON.parse(JSON.stringify(enc.encode(snap)));
    const msg = validateNetMessage({ type: 'state', snapshot: dec.decode(wire, 1), n: 1 });
    expect(msg?.type).toBe('state');
    const events = (msg as { snapshot: { raceEvents?: RaceEvent[] } }).snapshot.raceEvents!;
    expect(events.map((e) => e.type)).toEqual(['sessionStart', 'overtake']);
    expect(events[1]).toMatchObject({ laneSwitch: true, switchId: 2 });
  });

  it('drops malformed events and clamps the rest', () => {
    expect(sanitizeRaceEvent({ type: 'nope', id: 1, t: 1 })).toBeNull();
    expect(sanitizeRaceEvent({ type: 'lap', id: 1, t: 1 })).toBeNull();
    expect(sanitizeRaceEvent({ type: 'medal', id: 1, t: 1, carId: 0, circuit: 'c', medal: 'platinum' })).toBeNull();
    expect(sanitizeRaceEvent({ type: 'pitStop', id: 2, t: 3, carId: 4, duration: -5, grade: 'great', lap: 'x' }))
      .toEqual({ type: 'pitStop', id: 2, t: 3, carId: 4, duration: 0, grade: 'none', lap: 0 });
    const end = sanitizeRaceEvent({
      type: 'sessionEnd', id: 5, t: 9, session: 'race', circuit: 'c', totalLaps: 5, weekend: true,
      results: [{ carId: 1, position: 1, finished: true, laps: 5, deslots: 0, penalty: 0, bestLap: 20, ai: 'insane' }, 'junk'],
    });
    expect(end).toMatchObject({ type: 'sessionEnd', weekend: true });
    expect((end as Extract<RaceEvent, { type: 'sessionEnd' }>).results).toEqual([
      { carId: 1, position: 1, finished: true, laps: 5, deslots: 0, penalty: 0, bestLap: 20 },
    ]);
    expect(sanitizeRaceEvents('nope')).toEqual([]);
    expect(sanitizeRaceEvents(Array.from({ length: 100 }, (_, i) => ({ type: 'jumpStart', id: i, t: i, carId: 0 })))).toHaveLength(40);
  });
});
