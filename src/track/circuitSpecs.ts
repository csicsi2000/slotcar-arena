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
 * Every circuit is imaginary — the names and corners are invented — scaled to
 * slot-car size and built from proper track pieces: every corner is ONE
 * constant-radius arc, so the curvature through a bend is a flat plateau and
 * never sharpens mid-turn.
 *
 * Grand-prix style circuits:
 *  - Pinewood Park: the first chicane, the Great Curve, the Mill chicane,
 *    the two Woodland bends, the Ridge esses and the Long Loop.
 *    (driver-clockwise)
 *  - Ardenwald Ring: the Old Mill hairpin, the Red Brook/Steep Rise climb
 *    (with elevation), the hilltop, Riverside, Chapel bend, the Twin Lefts,
 *    Moorland, Sawmill, White Wood and the last chicane. (driver-clockwise)
 *  - Port Lumière: harbour streets — Chapel corner, the Seafront rise, the
 *    Grand Hotel, Belvedere, the Hotel hairpin, the tunnel, the Quay chicane,
 *    the Lido and the Fishmarket. (driver-clockwise)
 *  - Kurogane Eight: the first two corners, the S-curves, the Shrine bends,
 *    the hairpin, the Ladle, then the long back straight OVER the Shrine
 *    link, the Fast Arc and the final chicane — a true figure-eight with a
 *    crossover bridge. (winding 0)
 *  - Lagoa Verde: the Lagoon S, the Sun Curve, the Lake Descent, the
 *    Horseshoe, Little Pine, the Duck Bill, the Dive, the Junction and the
 *    climb back to the line. (driver-anticlockwise)
 *  - Hawksmoor Airfield: Hangar, Windsock, the Tower–Loop–Fuel Dump knot,
 *    the runway straight, Runway End, Radar, the Swift–Swallow–Swoop snake,
 *    the Perimeter, the Dip and the Clubhouse. (driver-clockwise)
 *  - Dustbowl Ring: fourteen corners in a bowl, with the Turn 6–7 chicane
 *    and hardly a straight to rest on. (driver-clockwise)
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
  /** Road lanes (2 when left out). The road is widened to fit them. */
  lanes?: 2 | 3 | 4;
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

const PINEWOOD: CircuitSpec = {
  id: 'builtin_temple_of_speed',
  name: 'Pinewood Park',
  description: 'A temple of speed in the pines: the first chicane, the long Great Curve, the Mill chicane, both Woodland bends, the Ridge esses and the sweeping Long Loop. Flat out wherever you dare.',
  theme: 'day',
  width: 6.6,
  pitFrom: 'pine_pit0',
  pitTo: 'pine_pit1',
  safety: 'pine_safety',
  points: [
    W(95, 70, 11, 'First chicane (right)', { pine_pit0: 0.16, pine_pit1: 0.74, pine_safety: 0.95 }),
    W(106, 76, 11, 'First chicane (left)'),
    W(150, 64, 42, 'Great Curve'),
    W(150, 10, 12, 'Mill chicane (right)'),
    W(162, -7, 12, 'Mill chicane (left)'),
    W(162, -43, 18, 'Woodland 1'),
    W(128, -68, 18, 'Woodland 2'),
    W(-20, -78, 15, 'Ridge (right)'),
    W(-50, -68, 15, 'Ridge (left)'),
    W(-80, -80, 15, 'Ridge (right)'),
    W(-124, -44, 30, 'Long Loop (entry)'),
    W(-132, 70, 34, 'Long Loop'),
  ],
};

const ARDENWALD: CircuitSpec = {
  id: 'builtin_ardennes_ring',
  name: 'Ardenwald Ring',
  description: 'The forest roller-coaster: the Old Mill hairpin, the climb up Red Brook and the Steep Rise, flat out along the hilltop, the descent to Riverside, the Twin Lefts, White Wood and the last chicane.',
  theme: 'dusk',
  width: 6.8,
  pitFrom: 'arden_pit0',
  pitTo: 'arden_pit1',
  safety: 'arden_safety',
  elevations: [
    { mark: 'arden_climb', height: 0 },
    { mark: 'arden_summit', height: 3.4 },
    { mark: 'arden_hilltop_end', height: 3.4 },
    { mark: 'arden_valley', height: 0 },
  ],
  points: [
    W(95, 80, 12, 'Old Mill (in)', { arden_pit0: 0.16, arden_pit1: 0.74, arden_safety: 0.5 }),
    W(112, 72, 10, 'Old Mill (out)'),
    W(128, 84, 14, 'Red Brook', { arden_climb: 0.2 }),
    W(146, 78, 14, 'Steep Rise'),
    W(175, -20, 22, 'Hilltop (in)', { arden_summit: 0.12 }),
    W(150, -45, 20, 'Hilltop (out)', { arden_hilltop_end: 0.8 }),
    W(40, -55, 26, 'Riverside'),
    W(-30, -45, 20, 'Chapel bend'),
    W(-85, -60, 18, 'Twin Lefts 1'),
    W(-120, -30, 16, 'Twin Lefts 2'),
    W(-145, 5, 16, 'Moorland'),
    W(-165, 45, 16, 'Sawmill'),
    W(-150, 72, 18, 'White Wood'),
    W(-125, 86, 12, 'Last chicane (in)', { arden_valley: 0.5 }),
    W(-105, 80, 12, 'Last chicane (out)'),
  ],
};

const PORT_LUMIERE: CircuitSpec = {
  id: 'builtin_harbour_streets',
  name: 'Port Lumière',
  description: 'The harbour streets, slot-car scale: Chapel corner, up the Seafront rise to the Grand Hotel, down past Belvedere to the slowest hairpin of them all, through the tunnel, around the Lido and out of the Fishmarket. Walls everywhere — precision only.',
  theme: 'night',
  width: 6.0,
  pitFrom: 'port_pit0',
  pitTo: 'port_pit1',
  safety: 'port_safety',
  points: [
    W(80, 70, 9, 'Chapel corner', { port_pit0: 0.18, port_pit1: 0.72, port_safety: 0.94 }),
    W(98, 58, 10, 'Seafront rise'),
    W(102, 25, 11, 'Grand Hotel'),
    W(82, 6, 9, 'Belvedere'),
    W(56, 12, 7, 'Hotel hairpin'),
    W(46, 30, 9, 'Harbour turn'),
    W(68, 44, 8, 'Tunnel'),
    W(40, 60, 10, 'Quay chicane (in)'),
    W(16, 48, 10, 'Quay chicane (out)'),
    W(-10, 60, 11, 'Kiosk'),
    W(-34, 50, 10, 'Lido (in)'),
    W(-56, 60, 10, 'Lido (out)'),
    W(-72, 46, 8, 'Fishmarket'),
    W(-88, 70, 8, 'Last corner'),
  ],
};

const KUROGANE: CircuitSpec = {
  id: 'builtin_esses_eight',
  name: 'Kurogane Eight',
  description: 'A figure-eight, crossover bridge and all: the first two corners, the flowing S-curves, the Shrine bends, the hairpin, the Ladle, then the long back straight OVER the Shrine link, through the Fast Arc and the final chicane.',
  theme: 'dusk',
  width: 6.4,
  bridges: true,
  pitFrom: 'kuro_pit0',
  pitTo: 'kuro_pit1',
  safety: 'kuro_safety',
  points: (() => {
    const p = lemniscate(160, 150, [
      { name: 'First Corner', r: 30 },
      { name: 'Second Corner', r: 35 },
      { name: 'S-curve 1', r: 20 },
      { name: 'S-curve 2', r: 22 },
      { name: 'S-curve 3', r: 26 },
      { name: 'Shrine 1', r: 16 },
      { name: 'Shrine 2', r: 16 },
      { name: 'Hairpin', r: 14 },
      { name: 'Ladle 1', r: 24 },
      { name: 'Ladle 2', r: 30 },
      { name: 'Fast Arc', r: 35 },
      { name: 'Final chicane', r: 16 },
    ]);
    p[0].marks = { kuro_pit0: 0.18, kuro_pit1: 0.72, kuro_safety: 0.94 };
    return p;
  })(),
};

const LAGOA_VERDE: CircuitSpec = {
  id: 'builtin_interlagos',
  name: 'Lagoa Verde',
  description: 'Anti-clockwise around the green lagoon: the Lagoon S drops into the Sun Curve, the back straight rushes by, the Horseshoe wraps you round, the Duck Bill bites, and the climb from the Junction hauls you back up to the line.',
  theme: 'day',
  width: 6.4,
  pitFrom: 'lagoa_pit0',
  pitTo: 'lagoa_pit1',
  safety: 'lagoa_safety',
  points: [
    W(90, 70, 10, 'Lagoon S (left)', { lagoa_pit0: 0.18, lagoa_pit1: 0.74, lagoa_safety: 0.94 }),
    W(104, 60, 12, 'Lagoon S (right)'),
    W(112, 44, 20, 'Sun Curve'),
    W(112, -20, 24, 'Lake Descent'),
    W(80, -46, 16, 'Horseshoe'),
    W(30, -40, 18, 'Orange Grove'),
    W(-10, -56, 14, 'Little Pine'),
    W(-40, -40, 12, 'Duck Bill'),
    W(-70, -50, 20, 'The Dive'),
    W(-96, -20, 18, 'Junction'),
    W(-100, 30, 22, 'subida'),
    W(-70, 70, 18, 'Junction exit'),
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


const HAWKSMOOR: CircuitSpec = {
  id: 'builtin_silverstone',
  name: 'Hawksmoor Airfield',
  description: 'The old airfield at full tilt: Hangar and Windsock, the Tower–Loop–Fuel Dump knot, the runway straight, Runway End and Radar, then the Swift–Swallow–Swoop snake down to the Perimeter, the Dip and the Clubhouse.',
  theme: 'day',
  width: 6.6,
  pitFrom: 'hawk_pit0',
  pitTo: 'hawk_pit1',
  safety: 'hawk_safety',
  points: [
    W(80, 80, 18, 'Hangar', { hawk_pit0: 0.16, hawk_pit1: 0.74, hawk_safety: 0.94 }),
    W(120, 66, 16, 'Windsock'),
    W(130, 30, 11, 'Control Tower'),
    W(110, 18, 9, 'The Loop'),
    W(122, -4, 14, 'Fuel Dump'),
    W(150, -60, 22, 'Runway End'),
    W(120, -80, 14, 'Radar'),
    W(80, -66, 18, 'Spinney'),
    W(40, -76, 24, 'Beacon'),
    W(10, -50, 16, 'Swift'),
    W(-15, -62, 14, 'Swallow'),
    W(-40, -44, 16, 'Swoop'),
    W(-120, -10, 18, 'Perimeter'),
    W(-110, 30, 12, 'Dip'),
    W(-90, 40, 14, 'Clubhouse'),
  ],
};

const DUSTBOWL: CircuitSpec = {
  id: 'builtin_hungaroring',
  name: 'Dustbowl Ring',
  description: 'A street circuit without the walls: a dusty bowl of fourteen corners and barely a straight to breathe on. The chicane bites, Turn 4 is flat for the brave, and the last sequence decides every lap.',
  theme: 'day',
  width: 6.2,
  pitFrom: 'dust_pit0',
  pitTo: 'dust_pit1',
  safety: 'dust_safety',
  points: [
    W(70, 60, 14, 'Turn 1', { dust_pit0: 0.16, dust_pit1: 0.74, dust_safety: 0.94 }),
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

/*
 * The big circuits: laid out on a much larger table, with straights two to
 * three times as long as the older layouts. Each puts a near-straight kink
 * just behind the line, so the whole starting grid stands on the main
 * straight instead of in the last corner.
 */

const REDLINE: CircuitSpec = {
  id: 'builtin_redline_motorplex',
  name: 'Redline Motorplex',
  description: 'A modern grand-prix park built for top speed: a huge pit straight, the Turn 1–2 stop, the long right-hander, a chicane, then the back straight before the tight stadium section winds you round to the line.',
  theme: 'day',
  width: 7.0,
  pitFrom: 'red_pit0',
  pitTo: 'red_pit1',
  safety: 'red_safety',
  points: [
    W(215, 130, 16, 'Turn 1', { red_pit0: 0.16, red_pit1: 0.74, red_safety: 0.94 }),
    W(248, 92, 16, 'Turn 2'),
    W(255, -10, 40, 'Long right'),
    W(205, -62, 18, 'Turn 4'),
    W(95, -55, 14, 'Chicane (in)'),
    W(72, -72, 14, 'Chicane (out)'),
    W(-165, -102, 26, 'Back straight end'),
    W(-238, -62, 16, 'Stadium entry'),
    W(-205, -12, 14, 'Stadium 1'),
    W(-130, -2, 14, 'Stadium 2'),
    W(-110, 50, 14, 'Stadium 3'),
    W(-172, 72, 16, 'Stadium exit'),
    W(-245, 126, 22, 'Last corner'),
    W(-150, 132, 90, 'Pit straight kink'),
  ],
};

/** A point `t` of the way from a to b, pushed `side` units to the left of a→b. */
function along(a: [number, number], b: [number, number], t: number, side: number): [number, number] {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len = Math.hypot(dx, dz);
  return [a[0] + dx * t - (dz / len) * side, a[1] + dz * t + (dx / len) * side];
}

const SALTFLAT: CircuitSpec = (() => {
  const t3: [number, number] = [270, 0];
  const t4: [number, number] = [-200, -190];
  const back = (t: number, side: number) => {
    const [x, z] = along(t3, t4, t, side);
    return { x, z };
  };
  const len = Math.hypot(t4[0] - t3[0], t4[1] - t3[1]);
  const c1 = back(0.5 - 20 / len, 0);
  const c2 = back(0.5 - 6 / len, 9);
  const c3 = back(0.5 + 6 / len, 9);
  const c4 = back(0.5 + 20 / len, 0);
  return {
    id: 'builtin_saltflat_superoval',
    name: 'Saltflat Superoval',
    description: 'A banked tri-oval out on the salt: three enormous straights joined by sweeping banked turns, a dogleg past the grandstands and one vicious bus-stop chicane halfway down the back stretch to keep you honest.',
    theme: 'dusk',
    width: 7.4,
    banking: 18,
    pitFrom: 'salt_pit0',
    pitTo: 'salt_pit1',
    safety: 'salt_safety',
    points: [
      W(-200, 190, 55, 'Turn 1', { salt_pit0: 0.12, salt_pit1: 0.7, salt_safety: 0.94 }),
      W(t3[0], t3[1], 50, 'The Point'),
      W(c1.x, c1.z, 10, 'Bus stop (in)'),
      W(c2.x, c2.z, 10, 'Bus stop'),
      W(c3.x, c3.z, 10, 'Bus stop'),
      W(c4.x, c4.z, 10, 'Bus stop (out)'),
      W(t4[0], t4[1], 55, 'Turn 4'),
      W(-224, 0, 150, 'Tri-oval dogleg'),
    ],
  };
})();

const COPPERHEAD: CircuitSpec = {
  id: 'builtin_copperhead_coil',
  name: 'Copperhead Coil',
  description: 'The snake that eats its own tail: one huge lap of the outer ring, a spiral into the inner coil, then a bridge back out over the ring road. Two full turns per lap and two very long straights to pass on.',
  theme: 'night',
  width: 6.8,
  bridges: true,
  pitFrom: 'coil_pit0',
  pitTo: 'coil_pit1',
  safety: 'coil_safety',
  points: [
    W(169, -108, 26, 'Turn 1', { coil_pit0: 0.16, coil_pit1: 0.74, coil_safety: 0.94 }),
    W(173, 108, 26, 'Turn 2'),
    W(-169, 108, 24, 'Turn 3'),
    W(-169, -54, 22, 'Coil entry'),
    W(90, -58, 20, 'Inner coil 1'),
    W(90, 45, 18, 'Inner coil 2'),
    W(-86, 45, 16, 'Inner coil 3'),
    W(-115, -108, 22, 'Over the ring'),
    W(-43, -109.5, 90, 'Start kink'),
  ],
};

const QUADRANT: CircuitSpec = {
  id: 'builtin_quadrant_raceway',
  name: 'Quadrant Raceway',
  description: 'A four-lane superspeedway: one enormous front stretch, four banked turns and room for the whole field to run side by side. Pick your lane, then pick your moment.',
  theme: 'day',
  width: 10.4,
  lanes: 4,
  banking: 14,
  pitFrom: 'quad_pit0',
  pitTo: 'quad_pit1',
  safety: 'quad_safety',
  points: [
    W(140, 0, 38, 'Turn 1', { quad_pit0: 0.18, quad_pit1: 0.74, quad_safety: 0.94 }),
    W(140, 90, 38, 'Turn 2'),
    W(-140, 90, 38, 'Turn 3'),
    W(-140, 0, 38, 'Turn 4'),
  ],
};

const RIVERSIDE: CircuitSpec = {
  id: 'builtin_riverside_club',
  name: 'Riverside Club',
  description: 'A three-lane club circuit along the river: Weir corner, the Boathouse sweep, the tight Chapel kink against the grain and the Willow hairpin before the long run past the pits.',
  theme: 'day',
  width: 7.8,
  lanes: 3,
  pitFrom: 'river_pit0',
  pitTo: 'river_pit1',
  safety: 'river_safety',
  points: [
    W(120, 0, 26, 'Weir corner', { river_pit0: 0.18, river_pit1: 0.74, river_safety: 0.94 }),
    W(140, 70, 24, 'Boathouse'),
    W(60, 95, 30, 'Lock bend'),
    W(10, 60, 22, 'Chapel kink'),
    W(-50, 95, 26, 'Towpath'),
    W(-130, 70, 24, 'Willow hairpin'),
    W(-120, 0, 28, 'Ferry bend'),
  ],
};

const NEON_QUAD: CircuitSpec = {
  id: 'builtin_neon_quad',
  name: 'Neon Quad Arena',
  description: 'Four lanes under the arena lights: two fast sweepers at each end and the Underpass dip in the middle of the back stretch, where the inside lane suddenly becomes the outside one.',
  theme: 'night',
  width: 10.4,
  lanes: 4,
  pitFrom: 'nquad_pit0',
  pitTo: 'nquad_pit1',
  safety: 'nquad_safety',
  points: [
    W(150, 0, 32, 'Turn 1', { nquad_pit0: 0.18, nquad_pit1: 0.74, nquad_safety: 0.94 }),
    W(160, 90, 30, 'Turn 2'),
    W(40, 110, 34, 'Arena bend'),
    W(0, 70, 26, 'Underpass'),
    W(-40, 110, 34, 'Scoreboard bend'),
    W(-160, 90, 30, 'Turn 5'),
    W(-150, 0, 32, 'Turn 6'),
  ],
};

export const F1_SPECS: CircuitSpec[] = [PINEWOOD, ARDENWALD, PORT_LUMIERE, KUROGANE, LAGOA_VERDE, HAWKSMOOR, DUSTBOWL];
export const ORIGINAL_SPECS: CircuitSpec[] = [NEON_CITY, ALPINE, SUNSET, TRIPLE_KNOT, REDLINE, SALTFLAT, COPPERHEAD, QUADRANT, RIVERSIDE, NEON_QUAD];
export const ALL_SPECS: CircuitSpec[] = [...F1_SPECS, ...ORIGINAL_SPECS];
