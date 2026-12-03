import type { MapDefinition } from '../core/types';
import { BUILTIN_CORNERS, F1_CIRCUITS, assembleCircuit } from './f1Circuits';
import { ORIGINAL_SPECS } from './circuitSpecs';

export { BUILTIN_CORNERS };

/**
 * Tracks shipped with the game: the grand-prix style circuits (all imaginary) plus the house
 * layouts. All are authored from straights and single-arc corners in
 * circuitSpecs.ts and assembled in f1Circuits.ts.
 */

const ORIGINAL_MAPS: MapDefinition[] = ORIGINAL_SPECS.map((spec) => assembleCircuit(spec).map);

/** Tracks shipped with the game. All are closed loops in X/Z metres. */
export const BUILTIN_MAPS: MapDefinition[] = [
  ...F1_CIRCUITS,
  ...ORIGINAL_MAPS,
];

export function getBuiltinMap(id: string): MapDefinition | undefined {
  return BUILTIN_MAPS.find((m) => m.id === id);
}
