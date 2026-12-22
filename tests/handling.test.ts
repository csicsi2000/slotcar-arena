import { beforeEach, describe, expect, it } from 'vitest';
import { BASE_GRIP, emptyInput, type CarState } from '../src/core/types';
import { createCar, gripAvailable, gripDemand, PHYSICS, stepCar, stepCleanExit, type CleanExit } from '../src/physics/CarPhysics';
import { HANDLING_VERSION, loadBestGhost, saveBestGhost, type GhostLap } from '../src/game/Ghost';
import type { TrackModel } from '../src/track/TrackModel';
import { makeCtx, makeTrack } from './helpers';

const DT = 1 / 60;
beforeEach(() => { PHYSICS.grip = BASE_GRIP; });

/** The tightest place on the track. */
function apex(track: TrackModel): number {
  return track.samples.reduce((a, b) => (Math.abs(b.curvature) > Math.abs(a.curvature) ? b : a)).s;
}

/** Hold a car at `ratio` of its grip at the apex; seconds until it comes off. */
function timeAtRatio(ratio: number, limit = 2): number {
  const track = makeTrack();
  const s = apex(track);
  const car = createCar(0, 'P1', 0, track, s, 0);
  const ctx = makeCtx(track, [car]);
  car.speed = 1;
  const load = () => gripDemand(track, car) / gripAvailable(car);
  while (load() < ratio) car.speed += 0.05;
  const speed = car.speed;
  for (let t = 0; t < limit; t += DT) {
    car.s = s;
    car.speed = speed;
    car.gripPenalty = 0;
    stepCar(car, { ...emptyInput(), throttle: 0.5 }, DT, ctx);
    if (car.deslotted) return t;
  }
  return Infinity;
}

describe('the limit matters', () => {
  it('lets a small slide run, and throws a long or a big one out', () => {
    expect(timeAtRatio(1)).toBe(Infinity);
    const small = timeAtRatio(1.3);
    const big = timeAtRatio(1.8);
    expect(small).toBeGreaterThan(0.35);
    expect(big).toBeLessThan(small);
    expect(timeAtRatio(2.4)).toBeLessThan(0.05);
  });

  it('sliding costs speed that gripping does not', () => {
    const lost = (slide: number) => {
      const track = makeTrack();
      const car = createCar(0, 'P1', 0, track, 5, 0);
      const ctx = makeCtx(track, [car]);
      car.speed = 12;
      car.slide = slide;
      for (let i = 0; i < 12; i++) stepCar(car, { ...emptyInput(), throttle: 1 }, DT, ctx);
      return car.speed;
    };
    expect(lost(0.6)).toBeLessThan(lost(0) - 0.8);
  });
});

describe('clean exit', () => {
  const run = (phases: [ratio: number, slide: number, seconds: number][]) => {
    const car: CleanExit = {};
    let starts = 0;
    for (const [ratio, slide, seconds] of phases) {
      for (let t = 0; t < seconds; t += DT) if (stepCleanExit(car, ratio, slide, DT)) starts++;
    }
    return { starts, left: car.exitBoost ?? 0 };
  };

  it('rewards a bend held at the limit, once, for a moment', () => {
    expect(run([[0.95, 0, 0.6], [0.2, 0, 0.1]])).toMatchObject({ starts: 1 });
    expect(run([[0.95, 0, 0.6], [0.2, 0, 0.1]]).left).toBeGreaterThan(0.5);
    expect(run([[0.95, 0, 0.6], [0.2, 0, 2]])).toEqual({ starts: 1, left: 0 });
  });

  it('gives nothing for a slide, a slow bend or a brief touch of the limit', () => {
    expect(run([[0.95, 0, 0.6], [1.3, 0.2, 0.2], [0.2, 0, 0.5]]).starts).toBe(0);
    expect(run([[0.7, 0, 1], [0.2, 0, 0.5]]).starts).toBe(0);
    expect(run([[0.95, 0, 0.2], [0.2, 0, 0.5]]).starts).toBe(0);
  });

  it('pulls harder on the power', () => {
    const track = makeTrack();
    const speed = (boost: number) => {
      const car: CarState = createCar(0, 'P1', 0, track, 5, 0);
      car.speed = 10;
      car.exitBoost = boost;
      for (let i = 0; i < 30; i++) stepCar(car, { ...emptyInput(), throttle: 1 }, DT, makeCtx(track, [car]));
      return car.speed;
    };
    expect(speed(0.9)).toBeGreaterThan(speed(0) + 0.5);
  });
});

describe('ghosts from before the handling change', () => {
  it('stop being the lap to beat, and are moved aside instead of lost', () => {
    const store = new Map<string, string>();
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    try {
      const old: GhostLap = {
        format: 'slotcar-ghost', version: 1, mapId: 'm', mapName: 'M', driver: 'Me', colorIndex: 0, design: 0,
        setup: { magnet: 0.5, gearing: 0.5 } as GhostLap['setup'], lapTime: 10, date: 1, frames: [0, 0, 1, 0],
      };
      store.set('slotcar.ghost.m', JSON.stringify(old));
      expect(loadBestGhost('m')).toBeNull();
      saveBestGhost({ ...old, lapTime: 11, handling: HANDLING_VERSION });
      expect(loadBestGhost('m')?.lapTime).toBe(11);
      expect(JSON.parse(store.get('slotcar.ghost-old.m')!).lapTime).toBe(10);
    } finally {
      if (had) Object.defineProperty(globalThis, 'localStorage', had);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
