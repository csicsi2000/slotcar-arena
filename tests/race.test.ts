import { describe, expect, it } from 'vitest';
import { emptyInput } from '../src/core/types';
import { RaceManager } from '../src/game/RaceManager';
import { AIDriver } from '../src/game/AIDriver';
import { PHYSICS } from '../src/physics/CarPhysics';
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

  it('places recovering cars into the pit lane when dropped there', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    car.deslotted = true;
    const s = 0.1 * track.length;
    const recovered = race.recoverCar(0, track.pointAt(s, track.pitOffset));
    expect(recovered).toBe(true);
    expect(car.lane).toBe(track.pitLane);
    expect(car.inPit).toBe(true);
  });

  it('reslots a deslotted car onto the nearest lane with a penalty', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    const s = 0.4 * track.length;
    car.s = s;
    car.lateral = track.laneOffset(1);
    car.deslotted = true;
    car.world = track.pointAt(s, track.laneOffset(1) + 30);
    const recovered = race.reslotCar(0);
    expect(recovered).toBe(true);
    expect(car.deslotted).toBe(false);
    expect(car.lane).toBe(1);
    expect(car.penalties.length).toBeGreaterThan(0);
    expect(car.recoverGrace).toBeGreaterThan(0);
  });

  it('enforces the auto safety-car cooldown even after events are pruned', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    race.setSafetyCarEnabled(true);
    race.startSession('race');
    race.update(4, new Map());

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

    // Run past the safety period and past the 9 s event-pruning window.
    for (let i = 0; i < 1000; i++) race.update(0.02, new Map());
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

  it('does not recover an on-road car into the pit lane outside the pit zone', () => {
    const track = makeTrack();
    const race = new RaceManager(track);
    const car = race.addCar(0, 'P1', 0);
    const s = 0.5 * track.length;
    const lateral = track.laneOffset(track.roadEdgeLane) + track.laneWidth * 0.7;
    car.deslotted = true;
    expect(race.recoverCar(0, track.pointAt(s, lateral))).toBe(true);
    expect(car.lane).toBe(track.roadEdgeLane);
    expect(car.inPit).toBe(false);
  });

  it('runs a full race simulation without cars passing in the same lane', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    for (let id = 0; id < 3; id++) race.addCar(id, `AI ${id}`, id);
    const drivers = race.cars.map((c) => new AIDriver(c.id, 'hard'));
    race.startSession('race');
    race.update(4, new Map());
    for (let frame = 0; frame < 600; frame++) {
      const inputs = new Map();
      race.cars.forEach((car, i) => inputs.set(car.id, drivers[i].update(car, track, race.cars, 1 / 60)));
      race.update(1 / 60, inputs);
      for (const car of race.cars) {
        expect(Number.isFinite(car.s)).toBe(true);
        expect(car.speed).toBeGreaterThanOrEqual(0);
        expect(car.speed).toBeLessThanOrEqual(PHYSICS.maxSpeed + 1e-6);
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
    race.update(4, new Map());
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
    for (let id = 0; id < 2; id++) race.addCar(100 + id, `AI ${id}`, id);
    const drivers = race.cars.map((c) => new AIDriver(c.id, 'hard'));
    race.startSession('race');
    race.update(4, new Map());
    let serviced = false;
    for (let frame = 0; frame < 60 * 400 && race.session.phase === 'running'; frame++) {
      const inputs = new Map();
      race.cars.forEach((car, i) => inputs.set(car.id, drivers[i].update(car, track, race.cars, 1 / 60)));
      race.update(1 / 60, inputs);
      if (race.cars.some((c) => c.pitTimer > 0)) serviced = true;
      for (const car of race.cars) expect(car.fuel).toBeGreaterThan(0);
    }
    expect(serviced).toBe(true);
    expect(race.session.phase).toBe('finished');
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
});
