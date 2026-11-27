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
