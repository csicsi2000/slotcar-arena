import type { MapDefinition } from '../core/types';
import { withAutoBridges } from './Crossings';
import { TrackModel } from './TrackModel';

/**
 * Grand-prix style layouts, loosely inspired by the character of classic
 * Formula 1 venues (fast straights and chicanes, a forest climb, a tight
 * harbour street circuit and a figure-eight with a crossover bridge),
 * scaled down to slot-car proportions.
 */
const RAW: MapDefinition[] = [
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_temple_of_speed',
    name: 'Temple of Speed',
    author: 'SlotCar Arena',
    theme: 'day',
    width: 6.6,
    laneCount: 2,
    pit: { start: 0.01, end: 0.12 },
    safetySpot: 0.58,
    description: 'Flat-out straights broken by tight chicanes, two quick rights and a long, opening parabolic final bend. Brake late, exit fast.',
    laneChanges: [
      { at: 0.06, dir: 0 }, { at: 0.30, dir: 1 }, { at: 0.52, dir: 0 },
      { at: 0.62, dir: -1 }, { at: 0.75, dir: 0 }, { at: 0.94, dir: 1 },
    ],
    points: [
      { x: -40, z: 0 }, { x: 20, z: 0 }, { x: 70, z: 0 },
      { x: 90, z: 2 }, { x: 104, z: 9 },
      { x: 122, z: -6 }, { x: 130, z: -30 }, { x: 133, z: -56 },
      { x: 126, z: -74 }, { x: 133, z: -90 },
      { x: 128, z: -108 }, { x: 114, z: -117 },
      { x: 90, z: -114 }, { x: 74, z: -122 },
      { x: 30, z: -128 }, { x: -18, z: -126 },
      { x: -38, z: -114 }, { x: -58, z: -128 }, { x: -80, z: -114 },
      { x: -90, z: -104 },
      { x: -114, z: -80 }, { x: -121, z: -48 }, { x: -110, z: -18 }, { x: -88, z: -3 },
    ],
  },
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_ardennes_ring',
    name: 'Ardennes Forest Ring',
    author: 'SlotCar Arena',
    theme: 'dusk',
    width: 6.6,
    laneCount: 2,
    pit: { start: 0.01, end: 0.065 },
    safetySpot: 0.66,
    description: 'A hairpin, a plunging left-right-left and a climb onto the ridge viaduct, then a long loop through the forest back to a fiddly bus-stop chicane.',
    elevations: [
      { at: 0, height: 0 }, { at: 0.17, height: 0 }, { at: 0.25, height: 4.2 },
      { at: 0.36, height: 4.2 }, { at: 0.44, height: 0 },
    ],
    laneChanges: [
      { at: 0.05, dir: 0 }, { at: 0.30, dir: 0 }, { at: 0.48, dir: 1 },
      { at: 0.60, dir: 0 }, { at: 0.72, dir: -1 }, { at: 0.86, dir: 0 },
    ],
    points: [
      { x: -15, z: 0 }, { x: 38, z: 0 },
      { x: 58, z: 3 }, { x: 64, z: 13.5 }, { x: 58, z: 24 },
      { x: 20, z: 27 }, { x: -20, z: 28 },
      { x: -38, z: 33 }, { x: -46, z: 46 }, { x: -44, z: 60 }, { x: -50, z: 76 },
      { x: -52, z: 100 },
      { x: -50, z: 124 }, { x: -34, z: 130 }, { x: -26, z: 146 },
      { x: -14, z: 160 }, { x: 6, z: 154 },
      { x: 26, z: 148 }, { x: 46, z: 158 }, { x: 66, z: 150 },
      { x: 80, z: 136 }, { x: 98, z: 120 }, { x: 105, z: 96 },
      { x: 108, z: 60 }, { x: 106, z: 20 },
      { x: 96, z: -16 }, { x: 70, z: -36 }, { x: 30, z: -42 }, { x: -20, z: -42 },
      { x: -56, z: -40 }, { x: -74, z: -32 }, { x: -82, z: -18 }, { x: -72, z: -5 }, { x: -45, z: 0 },
    ],
  },
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_harbour_streets',
    name: 'Harbour Streets',
    author: 'SlotCar Arena',
    theme: 'night',
    width: 6.0,
    laneCount: 2,
    pit: { start: 0.01, end: 0.09 },
    safetySpot: 0.18,
    description: 'Narrow walls-close street racing: a climb to the square, the slowest hairpin on the calendar, a flyover tunnel and the harbour-front chicanes.',
    elevations: [
      { at: 0, height: 0 }, { at: 0.50, height: 0 }, { at: 0.55, height: 3.6 },
      { at: 0.63, height: 3.6 }, { at: 0.68, height: 0 },
    ],
    laneChanges: [
      { at: 0.05, dir: 0 }, { at: 0.20, dir: 1 }, { at: 0.37, dir: 0 },
      { at: 0.58, dir: 0 }, { at: 0.80, dir: -1 }, { at: 0.93, dir: 0 },
    ],
    points: [
      { x: -40, z: 0 }, { x: 14, z: 0 },
      { x: 30, z: 4 }, { x: 38, z: 20 },
      { x: 40, z: 50 },
      { x: 34, z: 72 }, { x: 18, z: 80 },
      { x: 4, z: 92 },
      { x: 6, z: 106 }, { x: 20, z: 112 },
      { x: 36, z: 116 }, { x: 42, z: 128 }, { x: 34, z: 138 }, { x: 20, z: 138 },
      { x: -10, z: 134 }, { x: -40, z: 136 }, { x: -70, z: 128 },
      { x: -84, z: 120 }, { x: -96, z: 110 }, { x: -108, z: 104 },
      { x: -110, z: 88 },
      { x: -110, z: 72 }, { x: -98, z: 60 }, { x: -100, z: 44 }, { x: -90, z: 32 },
      { x: -86, z: 18 }, { x: -72, z: 8 }, { x: -52, z: 2 },
    ],
  },
  {
    format: 'slotcar-map',
    version: 1,
    id: 'builtin_esses_eight',
    name: 'Esses Figure-Eight',
    author: 'SlotCar Arena',
    theme: 'dusk',
    width: 6.4,
    laneCount: 2,
    pit: { start: 0.01, end: 0.075 },
    safetySpot: 0.5,
    description: 'A figure-eight: snake through the esses, dive under the crossover bridge to the hairpin and the long spoon curve, then fly back over the top.',
    crossings: ['bridge'],
    laneChanges: [
      { at: 0.06, dir: 0 }, { at: 0.24, dir: 1 }, { at: 0.42, dir: 0 },
      { at: 0.55, dir: -1 }, { at: 0.86, dir: 0 }, { at: 0.95, dir: 1 },
    ],
    points: [
      { x: 5, z: 0 }, { x: 34, z: 0 },
      { x: 54, z: 6 }, { x: 62, z: 22 },
      { x: 52, z: 38 }, { x: 34, z: 42 }, { x: 24, z: 54 }, { x: 8, z: 60 },
      { x: -14, z: 74 }, { x: -28, z: 82 },
      { x: -44, z: 96 }, { x: -56, z: 114 }, { x: -50, z: 132 }, { x: -34, z: 136 },
      { x: -8, z: 134 }, { x: 16, z: 140 },
      { x: 40, z: 136 }, { x: 50, z: 120 }, { x: 44, z: 104 },
      { x: 26, z: 84 }, { x: 12, z: 72 }, { x: -14, z: 50 },
      { x: -34, z: 38 }, { x: -50, z: 26 },
      { x: -56, z: 12 }, { x: -46, z: 2 }, { x: -22, z: 0 },
    ],
  },
];

/** Layout sketches are drawn small; this brings them to slot-car scale. */
const SCALE: Record<string, number> = {
  builtin_temple_of_speed: 1.15,
  builtin_ardennes_ring: 1.1,
  builtin_harbour_streets: 1.2,
  builtin_esses_eight: 1.3,
};

/** Maps flagged with crossing modes get their bridges generated at load. */
export const F1_CIRCUITS: MapDefinition[] = RAW.map((raw) => {
  const k = SCALE[raw.id] ?? 1;
  const map = { ...raw, points: raw.points.map((p) => ({ x: p.x * k, z: p.z * k })) };
  return map.crossings ? withAutoBridges(map, new TrackModel(map)) : map;
});
