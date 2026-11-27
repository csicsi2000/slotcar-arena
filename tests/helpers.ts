import type { MapDefinition } from '../src/core/types';
import { TrackModel } from '../src/track/TrackModel';
import { PHYSICS, type PhysicsContext } from '../src/physics/CarPhysics';
import type { CarState } from '../src/core/types';

/** Small, predictable oval with a pit zone and a mix of lane-change markers. */
export function testMap(): MapDefinition {
  return {
    format: 'slotcar-map',
    version: 1,
    id: 'test_oval',
    name: 'Test Oval',
    author: 'tests',
    theme: 'day',
    width: 6.4,
    laneCount: 2,
    pit: { start: 0.01, end: 0.25 },
    safetySpot: 0.1,
    points: [
      { x: -60, z: -30 }, { x: 0, z: -30 }, { x: 60, z: -30 },
      { x: 80, z: 0 }, { x: 60, z: 30 }, { x: 0, z: 30 },
      { x: -60, z: 30 }, { x: -80, z: 0 },
    ],
    laneChanges: [
      { at: 0.10, dir: 0 },
      { at: 0.20, dir: 1 },
      { at: 0.42, dir: 0 },
      { at: 0.63, dir: -1 },
      { at: 0.82, dir: 0 },
    ],
  };
}

export function makeTrack(map = testMap()): TrackModel {
  return new TrackModel(map);
}

export function makeCtx(track: TrackModel, cars: CarState[]): PhysicsContext {
  return {
    track, cars, canDrive: true, safetyActive: false, safetySpeed: 0,
    addPenalty: (car, seconds, reason) => car.penalties.push({ seconds, reason, lap: car.lap }),
    emit: () => {},
    random: () => 0.5,
  };
}

/** Grip should not deslot cars in tests that are about lanes and contact. */
export function disableDeslots(): void {
  PHYSICS.grip = 1000;
}
