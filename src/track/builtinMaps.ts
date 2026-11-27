import type { MapDefinition } from '../core/types';

/** Tracks shipped with the game. All are closed loops in X/Z metres. */
export const BUILTIN_MAPS: MapDefinition[] = [
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_monza_day',
    name: 'Lombardy Speedway',
    author: 'SlotCar Arena',
    theme: 'day',
    width: 7.6,
    laneCount: 3,
    pit: { start: 0.015, end: 0.17 },
    description: 'A fast, flowing circuit with a long main straight and a tight final corner. Brake hard for the last bend.',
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
    width: 7.4,
    laneCount: 2,
    pit: { start: 0.01, end: 0.14 },
    description: 'Street circuit under the streetlights. Narrow lanes, slow hairpins and zero room for mistakes.',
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
    width: 7.8,
    laneCount: 3,
    pit: { start: 0.02, end: 0.16 },
    description: 'A twisting mountain pass with a mix of fast sweepers and technical corners.',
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
    width: 9.2,
    laneCount: 3,
    pit: { start: 0.005, end: 0.13 },
    description: 'A classic oval. Flat out everywhere — manage your tyres and never lift.',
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
