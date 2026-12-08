import { describe, expect, it } from 'vitest';
import { emptyInput } from '../src/core/types';
import { RaceManager } from '../src/game/RaceManager';
import { AIDriver } from '../src/game/AIDriver';
import { DRAFT, PHYSICS } from '../src/physics/CarPhysics';
import { disableDeslots, makeTrack } from './helpers';

describe('RaceManager', () => {
  it('runs a countdown then starts the session', () => {
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'P1', 0);
    race.startSession('practice');
    expect(race.session.phase).toBe('countdown');
    race.update(4, new Map());
    expect(race.session.phase).toBe('running');
  });

  it('counts a lap when the line is crossed and produces results', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    race.startSession('practice');
    race.update(4, new Map());

    car.s = track.wrapS(track.length - 2);
    car.prevS = car.s;
    car.speed = 12;
    race.update(0.2, new Map([[0, { ...emptyInput(), throttle: 0.5 }]]));
    expect(car.lap).toBe(1);

    race.skipSession();
    expect(race.session.phase).toBe('finished');
    expect(race.session.results.length).toBe(1);
  });

  it('enforces the auto safety-car cooldown even after events are pruned', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    race.setSafetyCarEnabled(true);
    race.startSession('race');
    // The F1 start (five lights + a random hold) can run up to 7 s.
    race.update(8, new Map());

    // Force a real physics deslot on the tightest corner.
    let bendS = 0;
    for (const sample of track.samples) {
      if (Math.abs(sample.curvature) > Math.abs(track.sampleAt(bendS).curvature)) bendS = sample.s;
    }
    const forceDeslot = () => {
      car.deslotted = false;
      car.s = bendS;
      car.prevS = bendS;
      car.speed = 40;
      const savedGrip = PHYSICS.grip;
      PHYSICS.grip = 0.0001;
      try { race.update(0.02, new Map()); } finally { PHYSICS.grip = savedGrip; }
      expect(car.deslotted).toBe(true);
    };

    // First deslot deploys the safety car.
    forceDeslot();
    expect(race.safety.active).toBe(true);

    // Run through the whole procedure (pickup, queue, restart) and past the
    // 9 s event-pruning window. The car never moves, so every stage ends on
    // its timeout.
    for (let i = 0; i < 6000 && race.safety.active; i++) race.update(0.02, new Map());
    for (let i = 0; i < 500; i++) race.update(0.02, new Map());
    expect(race.safety.active).toBe(false);

    // A fresh deslot inside the 24 s cooldown must not redeploy.
    forceDeslot();
    expect(race.safety.active).toBe(false);
  });

  it('orders finished cars by their crossing time', () => {
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'A', 0);
    race.addCar(1, 'B', 1);
    race.startSession('race');
    const a = race.getCar(0)!;
    const b = race.getCar(1)!;
    a.finished = true;
    a.finishTime = 120;
    b.finished = true;
    b.finishTime = 100;
    race.skipSession();
    expect(race.session.results[0].carId).toBe(1);
  });

  it.each([6, 10, 14, 20, 30, 45])('an AI driver gets past a stalled car %i m ahead instead of queueing behind it for good', (start) => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const gone = race.addCar(0, 'Disconnected', 0, true);
    const ai = race.addCar(1, 'AI', 1, true);
    const driver = new AIDriver(1, 'medium');
    race.startSession('practice');
    race.update(4, new Map());
    // The stalled car sits in the AI's lane, a little way up the road.
    const lane = ai.lane;
    gone.lane = lane; gone.targetLane = lane; gone.lateral = track.laneOffset(lane);
    gone.s = track.wrapS(ai.s + start); gone.prevS = gone.s; gone.speed = 0;
    let passed = false;
    for (let frame = 0; frame < 60 * 60 && !passed; frame++) {
      race.update(1 / 60, new Map([[1, driver.update(ai, track, race.cars, 1 / 60, race.session)]]));
      // Ahead of the stalled car, by lap distance.
      passed = ai.lap * track.length + ai.s > gone.lap * track.length + gone.s + PHYSICS.carLength;
    }
    expect(passed).toBe(true);
    expect(ai.penalties.length).toBe(0);
  });

  it('runs a full race simulation without cars passing in the same lane', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    for (let id = 0; id < 3; id++) race.addCar(id, `AI ${id}`, id, true);
    const drivers = race.cars.map((c) => new AIDriver(c.id, 'hard'));
    race.startSession('race');
    race.update(4, new Map());
    for (let frame = 0; frame < 600; frame++) {
      const inputs = new Map();
      race.cars.forEach((car, i) => inputs.set(car.id, drivers[i].update(car, track, race.cars, 1 / 60, race.session)));
      race.update(1 / 60, inputs);
      for (const car of race.cars) {
        expect(Number.isFinite(car.s)).toBe(true);
        expect(car.speed).toBeGreaterThanOrEqual(0);
        // A tow (slipstream or a bumper-to-bumper tandem) legitimately lifts
        // the top speed a little above the free-air maximum.
        expect(car.speed).toBeLessThanOrEqual(PHYSICS.maxSpeed * (1 + Math.max(DRAFT.topSpeed, DRAFT.tandemTopSpeed)) + 1e-6);
      }
      for (let i = 0; i < race.cars.length; i++) {
        for (let j = i + 1; j < race.cars.length; j++) {
          const a = race.cars[i];
          const b = race.cars[j];
          if (a.deslotted || b.deslotted || Math.abs(a.lateral - b.lateral) > PHYSICS.carWidth) continue;
          const gap = Math.min(track.forwardDistance(a.s, b.s), track.forwardDistance(b.s, a.s));
          expect(gap).toBeGreaterThanOrEqual(PHYSICS.carLength - 1e-4);
        }
      }
    }
    expect(race.session.phase).toBe('running');
  });

  it('automatically recovers a deslotted AI car after a brief delay', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    const aiCar = race.addCar(100, 'AI 1', 1);
    const driver = new AIDriver(100, 'medium');
    race.startSession('race');
    race.update(4, new Map());

    aiCar.deslotted = true;
    aiCar.world = track.pointAt(25, track.laneOffset(0) + 10);
    for (let i = 0; i < 200 && aiCar.deslotted; i++) {
      const input = driver.update(aiCar, track, race.cars, 0.02);
      race.update(0.02, new Map([[100, input]]));
    }
    expect(aiCar.deslotted).toBe(false);
    expect(aiCar.lateral).toBeCloseTo(track.laneOffset(aiCar.lane), 6);
  });

  it('never deploys the safety car while it is disabled', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    race.addCar(0, 'P1', 0);
    race.startSession('race');
    race.update(4, new Map());
    race.triggerSafetyCar('test');
    expect(race.safety.active).toBe(false);
    expect(race.safety.phase).toBe('parked');
  });

  it('deploys the safety car out of its own lane and parks it again', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    race.addCar(0, 'P1', 0);
    race.setSafetyCarEnabled(true);
    race.startSession('race');
    // The F1 start (five lights + a random hold) can run up to 7 s.
    race.update(8, new Map());
    race.triggerSafetyCar('test');
    expect(race.safety.active).toBe(true);
    expect(race.safety.lateral).toBeCloseTo(track.safetyOffset, 6);
    let joined = false;
    let parked = false;
    for (let i = 0; i < 6000 && !parked; i++) {
      race.update(0.02, new Map());
      if (race.safety.phase === 'pacing') {
        joined = true;
        expect(race.safety.lateral).toBeCloseTo(track.laneOffset(0), 6);
      }
      parked = joined && race.safety.phase === 'parked';
    }
    expect(joined).toBe(true);
    expect(parked).toBe(true);
    expect(race.safety.s).toBeCloseTo(track.safetySpotS, 3);
  });

  it('runs a full race where AI cars pit for fuel and tyres', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    for (let id = 0; id < 2; id++) race.addCar(100 + id, `AI ${id}`, id, true);
    const drivers = race.cars.map((c) => new AIDriver(c.id, 'hard'));
    race.startSession('race');
    // The F1 start (five lights + a random hold) can run up to 7 s.
    race.update(8, new Map());
    let serviced = false;
    for (let frame = 0; frame < 60 * 400 && race.session.phase === 'running'; frame++) {
      const inputs = new Map();
      race.cars.forEach((car, i) => inputs.set(car.id, drivers[i].update(car, track, race.cars, 1 / 60, race.session)));
      race.update(1 / 60, inputs);
      if (race.cars.some((c) => c.pitTimer > 0)) serviced = true;
      for (const car of race.cars) expect(car.fuel).toBeGreaterThan(0);
    }
    expect(serviced).toBe(true);
    expect(race.session.phase).toBe('finished');
    // The results carry the statistics for the end-of-race tabs.
    for (const row of race.session.results) {
      expect(row.grid).toBeGreaterThanOrEqual(1);
      expect(row.lapPositions!.length).toBe(row.lapTimes.length);
      expect(row.topSpeed!).toBeGreaterThan(10);
    }
    const stops = race.session.results.flatMap((r) => r.pitStops ?? []);
    expect(stops.length).toBeGreaterThan(0);
    for (const t of stops) expect(t).toBeGreaterThan(0.2);
  });

  it('calls the race early once only AI cars are left racing', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const human = race.addCar(0, 'P1', 0);
    const ai = race.addCar(100, 'AI 1', 1, true);
    race.startSession('race');
    // The F1 start (five lights + a random hold) can run up to 7 s.
    race.update(8, new Map());

    // The human takes the flag while the AI is still mid-race.
    human.finished = true;
    human.finishTime = race.time;

    // Under the old rule the AI would get a full 18 s grace to run out the
    // distance; with only robots left the race is called after ~5 s.
    let steps = 0;
    while (race.session.phase === 'running' && steps < 200) {
      race.update(0.05, new Map());
      steps++;
    }
    expect(steps).toBeLessThan(200);
    expect(race.session.phase).toBe('finished');
    // The straggling AI is classified by laps without ever crossing the line.
    expect(ai.finished).toBe(false);
    expect(race.session.results[0].carId).toBe(0);
  });

  it('keeps racing while a human is still out on the track', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const human = race.addCar(0, 'P1', 0);
    const ai = race.addCar(100, 'AI 1', 1, true);
    race.startSession('race');
    race.update(8, new Map());

    // The AI leader takes the flag first; the human is still mid-race.
    ai.finished = true;
    ai.finishTime = race.time;

    // Well past the AI-only grace, the race must not be called early.
    for (let i = 0; i < 160; i++) race.update(0.05, new Map());
    expect(race.session.phase).toBe('running');
    expect(human.finished).toBe(false);
  });

  it('waits for every human driver, past the leader grace', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    race.addCar(0, 'P1', 0);
    const slow = race.addCar(1, 'P2', 1);
    race.startSession('race');
    race.update(8, new Map());

    const leader = race.cars[0];
    leader.finished = true;
    leader.finishTime = race.time;
    // 30 s after the leader, well past the 18 s grace: still waiting for P2.
    for (let i = 0; i < 600; i++) race.update(0.05, new Map());
    expect(race.session.phase).toBe('running');
    expect(slow.finished).toBe(false);
  });

  it('lifts a finished car off the track', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const done = race.addCar(0, 'P1', 0);
    race.addCar(1, 'P2', 1);
    race.startSession('race');
    race.update(8, new Map());
    done.finished = true;
    done.finishTime = race.time;
    done.speed = 4;
    race.update(0.05, new Map());
    expect(race.snapshot().cars.find((c) => c.id === 0)?.parked).toBe(false);
    for (let i = 0; i < 60; i++) race.update(0.05, new Map());
    const visual = race.snapshot().cars.find((c) => c.id === 0)!;
    expect(visual.parked).toBe(true);
    expect(visual.speed).toBe(0);
  });

  it('does not call a robot-only field early', () => {
    disableDeslots();
    const race = new RaceManager(makeTrack());
    race.addCar(100, 'AI 1', 0, true);
    race.addCar(101, 'AI 2', 1, true);
    race.startSession('race');
    race.update(8, new Map());
    // No human ever entered this race, so the fast call must not fire.
    for (let i = 0; i < 200; i++) race.update(0.05, new Map());
    expect(race.session.phase).toBe('running');
  });

  it('adds penalties and keeps positions in order', () => {
    const race = new RaceManager(makeTrack());
    const a = race.addCar(0, 'A', 0);
    const b = race.addCar(1, 'B', 1);
    a.s = 100;
    b.s = 80;
    race.update(0.02, new Map());
    expect(a.position).toBeLessThan(b.position);
  });

  it('orders two cars that cross the line in the same frame by when they crossed', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    race.raceLength = { laps: 1, minutes: 0 };
    const a = race.addCar(0, 'A', 0);
    const b = race.addCar(1, 'B', 1);
    race.startSession('race');
    race.update(8, new Map());
    // Both are on their final lap and both will cross inside one long frame.
    // B is closer to the line, so it crossed first even though A was added
    // first and would win an insertion-order tie.
    for (const [car, behind] of [[a, 8], [b, 3]] as const) {
      car.lap = 1;
      car.lapStartTime = race.time - 10;
      car.s = track.wrapS(track.length - behind);
      car.prevS = car.s;
      car.speed = 30;
      car.lateral = track.laneOffset(car.lane);
    }
    const input = new Map([
      [0, { ...emptyInput(), throttle: 1 }],
      [1, { ...emptyInput(), throttle: 1 }],
    ]);
    race.update(0.5, input);
    expect(a.finished).toBe(true);
    expect(b.finished).toBe(true);
    expect(b.finishTime).toBeLessThan(a.finishTime);
    expect(race.session.results[0].carId).toBe(1);
  });

  it('flags the leader latched at the clock expiry, not a lead change on the line', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const a = race.addCar(0, 'A', 0);
    const b = race.addCar(1, 'B', 1);
    race.startSession('race');
    race.update(8, new Map());
    // A is the leader when the clock runs out; latch it.
    race.session.totalLaps = 0;
    race.session.timeLimit = 100;
    race.session.clock = 99.99;
    a.s = 200; a.prevS = 200;
    b.s = 100; b.prevS = 100;
    race.update(0.02, new Map());
    expect(race.session.phase).toBe('running');

    // B now leads and crosses the line first. It must not take the flag: the
    // latched leader does, so a lead change on the line is handled.
    b.s = track.wrapS(track.length - 2); b.prevS = b.s; b.speed = 30;
    b.lateral = track.laneOffset(b.lane);
    a.s = track.wrapS(track.length - 4); a.prevS = a.s; a.speed = 30;
    a.lateral = track.laneOffset(a.lane);
    race.update(0.1, new Map([[0, { ...emptyInput(), throttle: 1 }], [1, { ...emptyInput(), throttle: 1 }]]));
    expect(b.finished).toBe(false);
    expect(a.finished).toBe(false);

    // A has rolled to within a metre of the line; now the latched leader
    // takes the flag.
    a.s = track.wrapS(track.length - 1); a.prevS = a.s; a.speed = 30;
    race.update(0.05, new Map([[0, { ...emptyInput(), throttle: 1 }]]));
    expect(a.finished).toBe(true);
  });

  it('counts a low-speed line crossing instead of timing the car out', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    race.startSession('practice');
    race.update(4, new Map());
    // Creeping over the line at well under 1 m/s on a feathered throttle: the
    // crossing must still count (the old speed threshold dropped it).
    car.s = track.wrapS(track.length - 0.01);
    car.prevS = car.s;
    car.speed = 0.3;
    race.update(0.1, new Map([[0, { ...emptyInput(), throttle: 0.15 }]]));
    expect(car.speed).toBeLessThan(1);
    expect(car.lap).toBe(1);
  });
});

describe('joining a running session', () => {
  it('starts a late joiner from the pit box instead of the grid', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    race.addCar(0, 'Host', 0);
    race.startSession('race');
    while (race.session.phase === 'countdown') race.update(0.05, new Map());
    race.update(0.5, new Map());
    const late = race.addCar(1, 'Late', 1, false, 4);
    expect(late.inPit).toBe(true);
    expect(late.lane).toBe(track.pitLane);
    expect(late.design).toBe(4);
    expect(Math.abs(track.signedDistance(late.s, track.pitBoxS))).toBeLessThan(1e-6);
    // It drives straight out of the box: no service stop for a fresh car.
    const input = new Map([[1, { ...emptyInput(), throttle: 0.6 }]]);
    for (let i = 0; i < 200; i++) race.update(0.05, input);
    expect(race.getCar(1)!.inPit).toBe(false);
    expect(race.getCar(1)!.pitTimer).toBe(0);
  });

  it('lines a between-sessions joiner up on the next grid box', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    race.addCar(0, 'Host', 0);
    const second = race.addCar(1, 'Guest', 1);
    expect(second.inPit).toBe(false);
    expect(track.forwardDistance(second.s, race.getCar(0)!.s)).toBeCloseTo(7.5, 3);
  });
});
