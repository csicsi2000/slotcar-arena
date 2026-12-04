import type { ElevationPoint, MapDefinition } from '../core/types';
import { withAutoBridges } from './Crossings';
import { ALL_SPECS, F1_SPECS, polygonToElements, type CircuitSpec } from './circuitSpecs';
import { buildTrack, pickLaneChanges, type CornerInfo } from './TrackBuilder';
import { TrackModel, roadWidthFor } from './TrackModel';

/**
 * Assembles the authored circuit specs into playable maps. The corner
 * polygons live in circuitSpecs.ts; this module fillets each one into
 * straights and single-arc corners, then places the box lane, the
 * safety-car bay, lane changes and (for figure-eights) the crossover
 * bridges.
 */

/**
 * Every authored corner polygon is stretched by this factor before it is
 * filleted. Corner radii are kept, so each bend drives exactly as authored
 * while every straight between them grows — bigger circuits with longer
 * straights to race down.
 */
export const CIRCUIT_SCALE = 1.3;

export function assembleCircuit(spec: CircuitSpec): { map: MapDefinition; corners: CornerInfo[] } {
  const elements = polygonToElements(
    spec.points.map((p) => ({ ...p, x: p.x * CIRCUIT_SCALE, z: p.z * CIRCUIT_SCALE })),
  );
  const built = buildTrack(elements);
  const f = built.fractions;
  for (const mark of [spec.pitFrom, spec.pitTo, spec.safety]) {
    if (f[mark] === undefined) throw new Error(`${spec.id}: mark ${mark} is missing from the circuit`);
  }
  for (const knot of spec.elevations ?? []) {
    if (f[knot.mark] === undefined) throw new Error(`${spec.id}: elevation mark ${knot.mark} is missing`);
  }
  let map: MapDefinition = {
    format: 'slotcar-map',
    version: 1,
    id: spec.id,
    name: spec.name,
    author: 'SlotCar Arena',
    theme: spec.theme,
    width: roadWidthFor({ width: spec.width, laneCount: spec.lanes ?? 2 }),
    laneCount: spec.lanes ?? 2,
    points: built.points,
    pit: { start: f[spec.pitFrom], end: f[spec.pitTo] },
    safetySpot: f[spec.safety],
    description: spec.description,
    ...(spec.banking ? { banking: spec.banking } : {}),
  };

  if (spec.bridges) {
    // A figure-eight: find the crossover(s) and stack one pass over the other.
    map = withAutoBridges(map, new TrackModel(map));
  } else if (spec.elevations) {
    const elevations: ElevationPoint[] = [{ at: 0, height: 0 }];
    for (const knot of spec.elevations) elevations.push({ at: f[knot.mark], height: knot.height });
    elevations.sort((a, b) => a.at - b.at);
    map = { ...map, elevations };
  }

  const track = new TrackModel(map);
  map = { ...map, laneChanges: pickLaneChanges(track) };
  return { map, corners: built.corners };
}

const ASSEMBLED = ALL_SPECS.map(assembleCircuit);

/** The grand-prix style circuits (all imaginary: Pinewood Park, Ardenwald Ring, Port Lumière, Kurogane Eight, Lagoa Verde). */
export const F1_CIRCUITS: MapDefinition[] = ASSEMBLED.slice(0, F1_SPECS.length).map((a) => a.map);

/** Author metadata for diagnostics and tests: where each designed corner
 * sits on its circuit (lap-fraction window, radius, direction). */
export const BUILTIN_CORNERS: Record<string, CornerInfo[]> = {};
ALL_SPECS.forEach((spec, i) => { BUILTIN_CORNERS[spec.id] = ASSEMBLED[i].corners; });
