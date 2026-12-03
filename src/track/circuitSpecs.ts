import type { SpecElement } from './TrackBuilder';

/**
 * Authored circuit specs — pure data, no building. Each circuit is sketched
 * as a CLOSED POLYGON of corner points: every vertex is a corner of the lap
 * and every edge is a straight. The corner is the fillet of that polygon
 * vertex at the chosen radius, so the driven line is the original polygon
 * with its corners rounded off. Filleting a closed polygon can only produce
 * a closed centreline — tangent offsets are exact — which means no straight
 * can ever be pulled negative or absurd to "close" the lap.
 *
 * Real grand-prix venues are scaled to slot-car size and rebuilt from proper
 * track pieces — every corner is ONE constant-radius arc, so the curvature
 * through a bend is a flat plateau and never sharpens mid-turn:
 *
 *  - Monza: Rettifilio chicane, Curva Grande, Roggia, the Lemos, Ascari,
 *    the Parabolica. (driver-clockwise)
 *  - Spa: La Source, the Eau Rouge/Raidillon climb (with real elevation),
 *    Kemmel, Les Combes, Rivage, Malmedy, the Pouhon double-left, Fagnes,
 *    Stavelot, Blanchimont, the bus stop. (driver-clockwise)
 *  - Monaco: Ste Devote, Beau Rivage, Casino, Mirabeau, the Loews hairpin,
 *    Portier, the tunnel, the Nouvelle chicane, Tabac, the Swimming Pool,
 *    Rascasse, Anthony Noghes. (driver-clockwise)
 *  - Suzuka: First/Second Corner, the S-curves, Degner, the hairpin, Spoon,
 *    then the long back straight OVER the Degner link, 130R and the Casio
 *    chicane — a true figure-eight with a crossover bridge. (winding 0)
 *  - Interlagos: the Senna S, Curva do Sol, the Reta Oposta, Descida do
 *    Lago, Ferradura, Pinheirinho, Bico de Pato, Mergulho, Juncao and the
 *    climb back to the line. (driver-anticlockwise)
 *
 * House circuits:
 *  - Neon City Night: a street figure-eight — the expressway leg is lifted
 *    over the return road, a two-storey interchange between the blocks.
 *  - Alpine Pass GP: the mountain ring — a hairpin at the bottom of the
 *    valley, then the climb through the pass onto the ridge viaduct with
 *    its pillars down in the gorge.
 *  - Sunset Speedway: the classic paperclip — two constant-radius ends and
 *    a dogleg on the back straight.
 *  - Canyon Knot: a trefoil — three lobes and three crossings, every one of
 *    them a bridge, so the lap runs over and under itself.
 *
 * More grand-prix venues:
 *  - Silverstone: Abbey, Farm, the Village–Loop–Aintree knot, Wellington
 *    straight, Brooklands, Luffield, Copse, Maggotts–Becketts–Chapel, Stowe,
 *    Vale and Club. (driver-clockwise)
 *  - Hungaroring: fourteen corners in a bowl, with the Turn 6–7 chicane and
 *    hardly a straight to rest on. (driver-clockwise)
 */

export interface Waypoint {
  x: number;
  z: number;
  /** Fillet radius of this corner in metres. */
  r: number;
  name: string;
  /** Named marks as fractions (0..1) along the straight leading into it. */
  marks?: Record<string, number>;
}

export interface CircuitSpec {
  id: string;
  name: string;
  description: string;
  theme: 'day' | 'dusk' | 'night';
  width: number;
  /** Closed polygon of corner points, in lap order. */
  points: Waypoint[];
  pitFrom: string;
  pitTo: string;
  safety: string;
  /** Generate bridges where the centreline crosses itself (figure-eights). */
  bridges?: boolean;
  /** Manual elevation profile (not for bridge circuits — those generate it). */
  elevations?: { mark: string; height: number }[];
  /** Bank angle of the tightest corners, in degrees (see MapDefinition). */
  banking?: number;
}

const TAU = Math.PI * 2;
const wrapPi = (a: number) => {
  let v = a % TAU;
  if (v > Math.PI) v -= TAU;
  if (v < -Math.PI) v += TAU;
  return v;
};

/**
 * Fillet a closed polygon into straights and constant-radius arcs. The
 * tangent offset of a corner is r·tan(θ/2), so the straight between two
 * corners is the edge length minus the offsets of its two ends. A corner
 * sharper than 165° is rejected: its tangent offset grows without bound and
 * the "corner" is really a hairpin that must be drawn as two corners.
 */
export function polygonToElements(points: Waypoint[]): SpecElement[] {
  const n = points.length;
  if (n < 3) throw new Error('A circuit polygon needs at least three corners');
  const edge = points.map((p, i) => {
    const q = points[(i - 1 + n) % n];
    const dx = p.x - q.x;
    const dz = p.z - q.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) throw new Error(`Corners ${q.name} and ${p.name} sit on top of each other`);
    return { dx, dz, len, ux: dx / len, uz: dz / len };
  });
  const corner = points.map((p, i) => {
    const a = edge[i];
    const b = edge[(i + 1) % n];
    const theta = wrapPi(Math.atan2(a.ux * b.uz - a.uz * b.ux, a.ux * b.ux + a.uz * b.uz));
    const deg = (Math.abs(theta) * 180) / Math.PI;
    if (deg > 165) {
      throw new Error(
        `Corner ${p.name} turns ${deg.toFixed(0)}° — split it into two corners of the polygon`,
      );
    }
    return { theta, deg, dir: (theta > 0 ? 'L' : 'R') as 'L' | 'R' };
  });
  const tangent = points.map((p, i) => p.r * Math.tan(Math.abs(corner[i].theta) / 2));

  const out: SpecElement[] = [];
  for (let i = 0; i < n; i++) {
    const straightLen = edge[i].len - tangent[(i - 1 + n) % n] - tangent[i];
    // Two consecutive corners of the same radius and direction fillet to the
    // same arc; a semicircle end is exactly that, with a zero straight in
    // between. Skip it so the two arcs join tangentially.
    const prev = corner[(i - 1 + n) % n];
    const merges = corner[i].dir === prev.dir
      && points[i].r === points[(i - 1 + n) % n].r
      && Math.abs(straightLen) < 1e-6;
    if (straightLen < -1e-6) {
      throw new Error(
        `Straight into ${points[i].name} is ${straightLen.toFixed(1)} m — `
        + `move the corners apart or use smaller radii`,
      );
    }
    if (!merges && straightLen < 4) {
      throw new Error(
        `Straight into ${points[i].name} is only ${straightLen.toFixed(1)} m — `
        + `give the corner room (its tangent offset is ${tangent[i].toFixed(1)} m)`,
      );
    }
    if (merges && points[i].marks) {
      throw new Error(`Corner ${points[i].name} has named marks but its straight fillets away`);
    }
    if (!merges) {
      if (points[i].marks) {
        out.push({
          t: 'straight',
          len: straightLen,
          name: `straight into ${points[i].name}`,
          marks: points[i].marks,
        });
      } else {
        out.push({ t: 'straight', len: straightLen, name: `straight into ${points[i].name}` });
      }
    }
    if (corner[i].deg >= 0.5) {
      out.push({ t: 'arc', deg: corner[i].deg, r: points[i].r, dir: corner[i].dir, name: points[i].name });
    }
  }
  return out;
}

const W = (
  x: number, z: number, r: number, name: string, marks?: Record<string, number>,
): Waypoint => ({ x, z, r, name, ...(marks ? { marks } : {}) });

/** Sample a Gerono lemniscate (a figure-eight) as a corner polygon. */
function lemniscate(
  a: number, b: number, names: { name: string; r: number }[], phaseDeg = 15,
): Waypoint[] {
  return names.map((c, i) => {
    const t = ((phaseDeg + (i * 360) / names.length) * Math.PI) / 180;
    return {
      x: a * Math.cos(t),
      z: (b / 2) * Math.sin(2 * t),
      r: c.r,
      name: c.name,
    };
  });
}

const MONZA: CircuitSpec = {
  id: 'builtin_temple_of_speed',
  name: 'Monza',
  description: 'The Temple of Speed in miniature: the Rettifilio chicane, the long Curva Grande, Roggia, both Lemos, Ascari and the Parabolica. Flat out wherever you dare.',
  theme: 'day',
  width: 6.6,
  pitFrom: 'monza_pit0',
  pitTo: 'monza_pit1',
  safety: 'monza_safety',
  points: [
    W(95, 70, 11, 'Rettifilio (right)', { monza_pit0: 0.16, monza_pit1: 0.74, monza_safety: 0.95 }),
    W(106, 76, 11, 'Rettifilio (left)'),
    W(150, 64, 42, 'Curva Grande'),
    W(150, 10, 12, 'Roggia (right)'),
    W(162, -7, 12, 'Roggia (left)'),
    W(162, -43, 18, 'Lesmo 1'),
    W(128, -68, 18, 'Lesmo 2'),
    W(-20, -78, 15, 'Ascari (right)'),
    W(-50, -68, 15, 'Ascari (left)'),
    W(-80, -80, 15, 'Ascari (right)'),
    W(-124, -44, 30, 'Parabolica (entry)'),
    W(-132, 70, 34, 'Parabolica'),
  ],
};

const SPA: CircuitSpec = {
  id: 'builtin_ardennes_ring',
  name: 'Spa-Francorchamps',
  description: 'The Ardennes roller-coaster: La Source, the climb up Eau Rouge/Raidillon, flat out down Kemmel, the descent to Rivage, the Pouhon double-left, Blanchimont and the bus-stop chicane.',
  theme: 'dusk',
  width: 6.8,
  pitFrom: 'spa_pit0',
  pitTo: 'spa_pit1',
  safety: 'spa_safety',
  elevations: [
    { mark: 'spa_climb', height: 0 },
    { mark: 'spa_summit', height: 3.4 },
    { mark: 'spa_kemmel_end', height: 3.4 },
    { mark: 'spa_valley', height: 0 },
  ],
  points: [
    W(95, 80, 12, 'La Source (in)', { spa_pit0: 0.16, spa_pit1: 0.74, spa_safety: 0.5 }),
    W(112, 72, 10, 'La Source (out)'),
    W(128, 84, 14, 'Eau Rouge', { spa_climb: 0.2 }),
    W(146, 78, 14, 'Raidillon'),
    W(175, -20, 22, 'Les Combes (in)', { spa_summit: 0.12 }),
    W(150, -45, 20, 'Les Combes (out)', { spa_kemmel_end: 0.8 }),
    W(40, -55, 26, 'Rivage'),
    W(-30, -45, 20, 'Malmedy'),
    W(-85, -60, 18, 'Pouhon 1'),
    W(-120, -30, 16, 'Pouhon 2'),
    W(-145, 5, 16, 'Fagnes'),
    W(-165, 45, 16, 'Stavelot'),
    W(-150, 72, 18, 'Blanchimont'),
    W(-125, 86, 12, 'Bus stop (in)', { spa_valley: 0.5 }),
    W(-105, 80, 12, 'Bus stop (out)'),
  ],
};

const MONACO: CircuitSpec = {
  id: 'builtin_harbour_streets',
  name: 'Monaco',
  description: 'The harbour streets, slot-car scale: Ste Devote, up Beau Rivage to Casino, down to Mirabeau and the slowest hairpin of them all, through the tunnel, around the Swimming Pool and out of Rascasse. Walls everywhere — precision only.',
  theme: 'night',
  width: 6.0,
  pitFrom: 'monaco_pit0',
  pitTo: 'monaco_pit1',
  safety: 'monaco_safety',
  points: [
    W(80, 70, 9, 'Ste Devote', { monaco_pit0: 0.18, monaco_pit1: 0.72, monaco_safety: 0.94 }),
    W(98, 58, 10, 'Beau Rivage'),
    W(102, 25, 11, 'Casino'),
    W(82, 6, 9, 'Mirabeau'),
    W(56, 12, 7, 'Loews hairpin'),
    W(46, 30, 9, 'Portier'),
    W(68, 44, 8, 'Tunnel'),
    W(40, 60, 10, 'Nouvelle chicane (in)'),
    W(16, 48, 10, 'Nouvelle chicane (out)'),
    W(-10, 60, 11, 'Tabac'),
    W(-34, 50, 10, 'Swimming Pool (in)'),
    W(-56, 60, 10, 'Swimming Pool (out)'),
    W(-72, 46, 8, 'Rascasse'),
    W(-88, 70, 8, 'Anthony Noghes'),
  ],
};

const SUZUKA: CircuitSpec = {
  id: 'builtin_esses_eight',
  name: 'Suzuka',
  description: 'The only figure-eight on the calendar, crossover bridge and all: the First/Second corners, the flowing S-curves, Degner, the hairpin, Spoon, then the long back straight OVER the Degner link, through 130R and the Casio chicane.',
  theme: 'dusk',
  width: 6.4,
  bridges: true,
  pitFrom: 'suzuka_pit0',
  pitTo: 'suzuka_pit1',
  safety: 'suzuka_safety',
  points: (() => {
    const p = lemniscate(160, 150, [
      { name: 'First Corner', r: 30 },
      { name: 'Second Corner', r: 35 },
      { name: 'S-curve 1', r: 20 },
      { name: 'S-curve 2', r: 22 },
      { name: 'S-curve 3', r: 26 },
      { name: 'Degner 1', r: 16 },
      { name: 'Degner 2', r: 16 },
      { name: 'Hairpin', r: 14 },
      { name: 'Spoon 1', r: 24 },
      { name: 'Spoon 2', r: 30 },
      { name: '130R', r: 35 },
      { name: 'Casio chicane', r: 16 },
    ]);
    p[0].marks = { suzuka_pit0: 0.18, suzuka_pit1: 0.72, suzuka_safety: 0.94 };
    return p;
  })(),
};

const INTERLAGOS: CircuitSpec = {
  id: 'builtin_interlagos',
  name: 'Interlagos',
  description: 'Anti-clockwise Sao Paulo: the Senna S drops into Curva do Sol, the Reta Oposta rushes by, Ferradura wraps you round, Bico de Pato bites, and the Juncao climb hauls you back up to the line.',
  theme: 'day',
  width: 6.4,
  pitFrom: 'interlagos_pit0',
  pitTo: 'interlagos_pit1',
  safety: 'interlagos_safety',
  points: [
    W(90, 70, 10, 'Senna S (left)', { interlagos_pit0: 0.18, interlagos_pit1: 0.74, interlagos_safety: 0.94 }),
    W(104, 60, 12, 'Senna S (right)'),
    W(112, 44, 20, 'Curva do Sol'),
    W(112, -20, 24, 'Descida do Lago'),
    W(80, -46, 16, 'Ferradura'),
    W(30, -40, 18, 'Laranjinha'),
    W(-10, -56, 14, 'Pinheirinho'),
    W(-40, -40, 12, 'Bico de Pato'),
    W(-70, -50, 20, 'Mergulho'),
    W(-96, -20, 18, 'Juncao'),
    W(-100, 30, 22, 'subida'),
    W(-70, 70, 18, 'Juncao exit'),
  ],
};

const NEON_CITY: CircuitSpec = {
  id: 'builtin_night_city',
  name: 'Neon City Night',
  description: 'Street racing under the streetlights: 90-degree blocks around the marina, then the elevated expressway — lifted over the return road in a two-storey interchange, with the whole city glowing below.',
  theme: 'night',
  width: 6.0,
  bridges: true,
  pitFrom: 'neon_pit0',
  pitTo: 'neon_pit1',
  safety: 'neon_safety',
  points: [
    W(120, 60, 14, 'Neon Square', { neon_pit0: 0.18, neon_pit1: 0.74, neon_safety: 0.94 }),
    W(60, 34, 20, 'Dockside right'),
    W(0, 30, 20, 'Harbour run'),
    W(-60, -34, 14, 'Canal bend'),
    W(-120, -60, 14, 'Opera corner'),
    W(-120, 60, 14, 'Broadcast loop'),
    W(-60, 34, 20, 'Stadium corner'),
    W(0, -30, 20, 'Backstreet'),
    W(60, -34, 14, 'Chicane'),
    W(120, -60, 14, 'Approach to the line'),
  ],
};

const ALPINE: CircuitSpec = {
  id: 'builtin_alpine',
  name: 'Alpine Pass GP',
  description: 'The mountain ring: long constant-radius sweepers through the gorge, a hairpin at the bottom of the valley, then the climb through the pass onto the ridge viaduct — pillars down in the gorge — before diving back to the final chicane.',
  theme: 'dusk',
  width: 6.8,
  pitFrom: 'alpine_pit0',
  pitTo: 'alpine_pit1',
  safety: 'alpine_safety',
  elevations: [
    { mark: 'alpine_valley', height: 0 },
    { mark: 'alpine_flat', height: 0 },
    { mark: 'alpine_ridge', height: 4.2 },
    { mark: 'alpine_ridge_end', height: 4.2 },
    { mark: 'alpine_descent', height: 0 },
  ],
  points: [
    W(98, 80, 30, 'Gorge sweeper', {
      alpine_pit0: 0.18, alpine_pit1: 0.74, alpine_safety: 0.5, alpine_flat: 0.92,
    }),
    W(130, 55, 26, 'Summit bend'),
    W(120, 10, 24, 'Pass bend'),
    W(60, -10, 20, 'Ridge curve', { alpine_ridge: 0.5 }),
    W(0, -20, 20, 'Ridge viaduct', { alpine_ridge_end: 0.5 }),
    W(-60, -10, 22, 'High valley'),
    W(-100, 20, 11, 'Chicane (in)', { alpine_descent: 0.5 }),
    W(-90, 40, 11, 'Chicane (out)'),
    W(-110, 65, 14, 'Valley hairpin', { alpine_valley: 0.5 }),
    W(-80, 80, 16, 'sweep to the line'),
  ],
};

const SUNSET: CircuitSpec = {
  id: 'builtin_speedway',
  name: 'Sunset Speedway',
  description: 'The classic paperclip: two banked constant-radius ends and a dogleg on the back straight. Nothing to hit, nowhere to hide — pure throttle control and nerve.',
  theme: 'dusk',
  width: 7.2,
  // A speedway gets proper banked ends.
  banking: 24,
  pitFrom: 'sunset_pit0',
  pitTo: 'sunset_pit1',
  safety: 'sunset_safety',
  points: [
    W(110, 0, 22, 'Sunset bend (in)', { sunset_pit0: 0.18, sunset_pit1: 0.74, sunset_safety: 0.94 }),
    W(110, 44, 22, 'Sunset bend (out)'),
    W(10, 44, 30, 'Dogleg right'),
    W(-30, 30, 30, 'Dogleg left'),
    W(-70, 44, 30, 'Dogleg exit'),
    W(-110, 44, 22, 'Horizon bend (in)'),
    W(-110, 0, 22, 'Horizon bend (out)'),
  ],
};


const SILVERSTONE: CircuitSpec = {
  id: 'builtin_silverstone',
  name: 'Silverstone',
  description: 'The old airfield at full tilt: Abbey and Farm, the Village–Loop–Aintree knot, the Wellington straight, Brooklands and Luffield, then the Maggotts–Becketts–Chapel snake down to Stowe, Vale and Club.',
  theme: 'day',
  width: 6.6,
  pitFrom: 'silverstone_pit0',
  pitTo: 'silverstone_pit1',
  safety: 'silverstone_safety',
  points: [
    W(80, 80, 18, 'Abbey', { silverstone_pit0: 0.16, silverstone_pit1: 0.74, silverstone_safety: 0.94 }),
    W(120, 66, 16, 'Farm'),
    W(130, 30, 11, 'Village'),
    W(110, 18, 9, 'The Loop'),
    W(122, -4, 14, 'Aintree'),
    W(150, -60, 22, 'Brooklands'),
    W(120, -80, 14, 'Luffield'),
    W(80, -66, 18, 'Woodcote'),
    W(40, -76, 24, 'Copse'),
    W(10, -50, 16, 'Maggotts'),
    W(-15, -62, 14, 'Becketts'),
    W(-40, -44, 16, 'Chapel'),
    W(-120, -10, 18, 'Stowe'),
    W(-110, 30, 12, 'Vale'),
    W(-90, 40, 14, 'Club'),
  ],
};

const HUNGARORING: CircuitSpec = {
  id: 'builtin_hungaroring',
  name: 'Hungaroring',
  description: 'Monaco without the walls: a dusty bowl of fourteen corners and barely a straight to breathe on. The chicane bites, Turn 4 is flat for the brave, and the last sequence decides every lap.',
  theme: 'day',
  width: 6.2,
  pitFrom: 'hungaroring_pit0',
  pitTo: 'hungaroring_pit1',
  safety: 'hungaroring_safety',
  points: [
    W(70, 60, 14, 'Turn 1', { hungaroring_pit0: 0.16, hungaroring_pit1: 0.74, hungaroring_safety: 0.94 }),
    W(85, 30, 18, 'Turn 2'),
    W(60, 10, 12, 'Turn 3'),
    W(80, -30, 20, 'Turn 4'),
    W(50, -55, 14, 'Turn 5'),
    W(10, -40, 10, 'Chicane (in)'),
    W(-5, -55, 10, 'Chicane (out)'),
    W(-40, -50, 14, 'Turn 8'),
    W(-55, -20, 14, 'Turn 9'),
    W(-15, 2, 12, 'Turn 11'),
    W(-60, 25, 12, 'Turn 12'),
    W(-75, 55, 14, 'Turn 13'),
    W(-50, 70, 16, 'Turn 14'),
  ],
};

/** Sample a trefoil knot's shadow (three lobes, three crossings). */
function trefoil(scale: number, names: { name: string; r: number }[], phaseDeg = 0): Waypoint[] {
  return names.map((c, i) => {
    const t = ((phaseDeg + (i * 360) / names.length) * Math.PI) / 180;
    return {
      x: -scale * (Math.sin(t) + 2 * Math.sin(2 * t)),
      z: scale * (Math.cos(t) - 2 * Math.cos(2 * t)),
      r: c.r,
      name: c.name,
    };
  });
}

const TRIPLE_KNOT: CircuitSpec = {
  id: 'builtin_triple_knot',
  name: 'Canyon Knot',
  description: 'Three lobes, three crossings, three bridges: the canyon road ties itself in a trefoil knot, diving under its own viaducts and climbing back over them. Learn which level you are on.',
  theme: 'dusk',
  width: 6.2,
  bridges: true,
  pitFrom: 'knot_pit0',
  pitTo: 'knot_pit1',
  safety: 'knot_safety',
  points: (() => {
    const p = trefoil(46, [
      { name: 'North lobe (in)', r: 22 }, { name: 'North lobe', r: 20 }, { name: 'North lobe (out)', r: 22 },
      { name: 'Underpass', r: 30 }, { name: 'East lobe (in)', r: 22 }, { name: 'East lobe', r: 20 },
      { name: 'East lobe (out)', r: 22 }, { name: 'Viaduct', r: 30 }, { name: 'West lobe (in)', r: 22 },
      { name: 'West lobe', r: 20 }, { name: 'West lobe (out)', r: 22 }, { name: 'Canyon floor', r: 30 },
    ], 105);
    // The start straight is one of the outer lobe chords, so the grid and the
    // box sit on the canyon floor, clear of all three viaducts.
    p[0].marks = { knot_pit0: 0.04, knot_pit1: 0.76, knot_safety: 0.3 };
    return p;
  })(),
};

export const F1_SPECS: CircuitSpec[] = [MONZA, SPA, MONACO, SUZUKA, INTERLAGOS, SILVERSTONE, HUNGARORING];
export const ORIGINAL_SPECS: CircuitSpec[] = [NEON_CITY, ALPINE, SUNSET, TRIPLE_KNOT];
export const ALL_SPECS: CircuitSpec[] = [...F1_SPECS, ...ORIGINAL_SPECS];
