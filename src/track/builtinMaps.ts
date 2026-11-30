import type { MapDefinition } from '../core/types';
import { F1_CIRCUITS } from './f1Circuits';

/** Tracks shipped with the game. All are closed loops in X/Z metres. */
export const BUILTIN_MAPS: MapDefinition[] = [
  ...F1_CIRCUITS,
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_monza_day',
    name: 'Lombardy Speedway',
    author: 'SlotCar Arena',
    theme: 'day',
    width: 6.4,
    laneCount: 2,
    pit: { start: 0.01, end: 0.23 },
    safetySpot: 0.17,
    description: 'Fast and flowing, with a raised bridge across the back straight and a tight final corner. Brake hard for the last bend.',
    elevations: [
      { at: 0, height: 0 }, { at: 0.30, height: 0 }, { at: 0.39, height: 5.2 },
      { at: 0.51, height: 5.2 }, { at: 0.60, height: 0 },
    ],
    laneChanges: [
      { at: 0.08, dir: 0 }, { at: 0.21, dir: 1 }, { at: 0.35, dir: 0 },
      { at: 0.55, dir: -1 }, { at: 0.70, dir: 0 }, { at: 0.86, dir: 1 },
    ],
    points: [
      { x: -55, z: 0 }, { x: 0, z: 0 }, { x: 55, z: 0 },
      { x: 90, z: -25 }, { x: 95, z: -65 }, { x: 65, z: -95 },
      { x: 10, z: -102 }, { x: -45, z: -90 }, { x: -85, z: -60 },
      { x: -95, z: -25 }, { x: -80, z: -8 },
    ],
  },
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_night_city',
    name: 'Neon City Night',
    author: 'SlotCar Arena',
    theme: 'night',
    width: 6.2,
    laneCount: 2,
    pit: { start: 0.01, end: 0.20 },
    safetySpot: 0.12,
    description: 'A street circuit under the streetlights. Narrow lanes, an elevated flyover and zero room for mistakes.',
    elevations: [
      { at: 0, height: 0 }, { at: 0.22, height: 0 }, { at: 0.30, height: 6.2 },
      { at: 0.44, height: 6.2 }, { at: 0.54, height: 0 },
    ],
    laneChanges: [
      { at: 0.09, dir: 0 }, { at: 0.26, dir: -1 }, { at: 0.40, dir: 0 },
      { at: 0.62, dir: 1 }, { at: 0.77, dir: -1 }, { at: 0.92, dir: 0 },
    ],
    points: [
      { x: -65, z: 15 }, { x: -15, z: 20 }, { x: 40, z: 18 },
      { x: 75, z: -5 }, { x: 78, z: -40 }, { x: 45, z: -60 },
      { x: 5, z: -62 }, { x: -20, z: -85 }, { x: -60, z: -80 },
      { x: -88, z: -50 }, { x: -88, z: -15 },
    ],
  },
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_alpine',
    name: 'Alpine Pass GP',
    author: 'SlotCar Arena',
    theme: 'dusk',
    width: 6.6,
    laneCount: 2,
    pit: { start: 0.01, end: 0.22 },
    safetySpot: 0.5,
    description: 'A twisting mountain pass with a long viaduct, a dip and a mix of fast sweepers and technical corners.',
    elevations: [
      { at: 0, height: 0 }, { at: 0.12, height: 0 }, { at: 0.21, height: 4.6 },
      { at: 0.34, height: 4.6 }, { at: 0.43, height: 0 }, { at: 0.66, height: 0 },
      { at: 0.74, height: 3.2 }, { at: 0.84, height: 3.2 }, { at: 0.93, height: 0 },
    ],
    laneChanges: [
      { at: 0.06, dir: 0 }, { at: 0.18, dir: 1 }, { at: 0.32, dir: 0 },
      { at: 0.46, dir: -1 }, { at: 0.60, dir: 0 }, { at: 0.72, dir: 1 },
      { at: 0.88, dir: -1 },
    ],
    points: [
      { x: -70, z: 0 }, { x: -20, z: 5 }, { x: 25, z: -15 },
      { x: 60, z: -50 }, { x: 45, z: -85 }, { x: 0, z: -95 },
      { x: -30, z: -70 }, { x: -60, z: -75 }, { x: -85, z: -45 },
      { x: -90, z: -10 },
    ],
  },
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_speedway',
    name: 'Sunset Speedway',
    author: 'SlotCar Arena',
    theme: 'dusk',
    width: 7.2,
    laneCount: 2,
    pit: { start: 0.005, end: 0.20 },
    safetySpot: 0.14,
    description: 'A classic oval with a flyover on the back straight. Flat out everywhere — manage your tyres and never lift.',
    elevations: [
      { at: 0, height: 0 }, { at: 0.38, height: 0 }, { at: 0.46, height: 4.4 },
      { at: 0.56, height: 4.4 }, { at: 0.64, height: 0 },
    ],
    laneChanges: [
      { at: 0.08, dir: 0 }, { at: 0.24, dir: 1 }, { at: 0.42, dir: 0 },
      { at: 0.60, dir: -1 }, { at: 0.76, dir: 0 }, { at: 0.92, dir: 1 },
    ],
    points: [
      { x: -70, z: -30 }, { x: 0, z: -35 }, { x: 70, z: -30 },
      { x: 92, z: 0 }, { x: 70, z: 30 }, { x: 0, z: 35 },
      { x: -70, z: 30 }, { x: -92, z: 0 },
    ],
  },
];

export function getBuiltinMap(id: string): MapDefinition | undefined {
  return BUILTIN_MAPS.find((m) => m.id === id);
}
