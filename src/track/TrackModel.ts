import type { BankZone, ElevationPoint, LaneChangeZone, MapDefinition, Projection, TrackSample, Vec2 } from '../core/types';
import { BASE_GRIP, clamp, lerp, smoothstep, wrapAngle } from '../core/types';
import { findCrossings, type Crossing } from './Crossings';

const SAMPLES_PER_SEGMENT = 48;

/** Road lane-change branch length in metres (shared by physics and renderer). */
export const LANE_CHANGE_LENGTH = 9;
/** Pit-lane and safety-lane entry/exit branch length in metres. */
export const PIT_BRANCH_LENGTH = 16;
/** Sideways gap between the two box lines, and the branch that links them. */
export const PIT_LINE_GAP = 2.6;
export const PIT_LINE_SWITCH_LENGTH = 8;
/** Total length of the dedicated safety-car lane. */
export const SAFETY_LANE_LENGTH = 62;
/**
 * Narrowest a road lane may be. A car is 1.9 m wide, so this leaves room for
 * cars in neighbouring lanes to run side by side with a visible gap. Maps
 * whose width is too small for their lane count are widened to fit.
 */
export const MIN_LANE_WIDTH = 2.6;
/** Flat shelf (kerb and apron) beyond the raised edge of a banked corner. */
export const BANK_SHELF = 1.3;
/** Fall of the grass embankment below that shelf, metres per metre. */
export const BANK_SLOPE = 0.7;
/** Bank angle (radians) below which road counts as flat for placing lanes. */
const BANK_FLAT = 0.002;

/** Index of the bank zone covering lap fraction f, or -1 for none. Zones
 * may wrap past the start line; the first zone listed wins an overlap. */
export function zoneIndex(zones: readonly BankZone[], f: number): number {
  return zones.findIndex((z) => (z.from <= z.to ? f >= z.from && f < z.to : f >= z.from || f < z.to));
}

/** The road width a map is actually built with: its own, or wider if its
 * lanes would otherwise be too narrow for cars to run side by side. */
export function roadWidthFor(map: Pick<MapDefinition, 'width' | 'laneCount'>): number {
  return Math.max(map.width, map.laneCount * MIN_LANE_WIDTH);
}

/**
 * Lateral progress (0..1) along a lane-change branch at fraction t of its
 * length. A smooth S-curve, like the moulded slot of a real lane changer.
 * The renderer draws exactly this curve, so cars visibly follow the switch.
 */
export function branchProfile(t: number): number {
  return smoothstep(t);
}

/** Derivative of branchProfile with respect to t. */
export function branchSlope(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return 6 * x * (1 - x);
}

/**
 * A closed Catmull-Rom centreline with arc-length lookup, curvature, elevation
 * and lane-change markers. Everything downstream works in metres along it.
 */
/** A solid trackside object a deslotted car can hit: a vertical cylinder
 * standing on the table (x, z centre, radius r, height h). */
export interface Obstacle {
  x: number;
  z: number;
  r: number;
  h: number;
}

export class TrackModel {
  readonly map: MapDefinition;
  /**
   * Solid trackside props (tree trunks, tyre stacks, garages, stands,
   * billboards, lamp posts…). The renderer places the props and fills this
   * in when it loads the track; placement is deterministic, so every client
   * gets the same list. Empty when nothing has been rendered (tests, tools).
   */
  obstacles: Obstacle[] = [];
  readonly samples: TrackSample[] = [];
  readonly length: number;
  readonly laneWidth: number;
  readonly pitOffset: number;
  readonly pitEntryS: number;
  readonly pitExitS: number;
  readonly safetySpotS: number;
  readonly laneChangeZones: { s: number; dir: -1 | 0 | 1 }[];
  /** The pit ("box") lane is modelled as one extra lane after the road lanes. */
  readonly pitLane: number;
  /** The second (outer) box line, so a car can pass a queue at the first. */
  readonly pitLane2: number;
  /** Lateral offset of the second box line. */
  readonly pitOffset2: number;
  /** Branch point from the first box line onto the second. */
  readonly pitSwitchS: number;
  /** Where cars stop in the box lane to refuel and change tyres. */
  readonly pitBoxS: number;
  /** Lateral offset of the dedicated safety-car lane (inside of the track). */
  readonly safetyOffset: number;
  /** Start of the safety-car lane (its entry branch begins here). */
  readonly safetyLaneStartS: number;
  /** End of the safety-car lane (its exit branch finishes here). */
  readonly safetyLaneEndS: number;
  /** Self-crossings of the centreline (bridges or flat crossings). */
  readonly crossings: Crossing[];

  private elevations: ElevationPoint[];
  private knots: number[] = [];
  /** Signed bank angle (radians) per sample: positive lowers the +normal
   * side. A corner with positive curvature bends toward -normal, so its
   * inside is the -normal side and its bank is negative. */
  private banks: number[] = [];
  /** True once any sample leans (map-wide banking or a bank zone). */
  private banked = false;

  constructor(map: MapDefinition) {
    // Everything downstream (physics, renderer, pit and scenery placement)
    // reads track.map.width, so widen the map here once.
    const width = roadWidthFor(map);
    if (width !== map.width) map = { ...map, width };
    this.map = map;
    this.laneWidth = map.width / map.laneCount;
    this.pitLane = map.laneCount;
    this.pitLane2 = map.laneCount + 1;
    this.pitOffset = map.width / 2 + 2.4;
    this.pitOffset2 = this.pitOffset + PIT_LINE_GAP;
    this.safetyOffset = -(map.width / 2 + 2.4);
    this.buildKnots();
    this.elevations = [...(map.elevations ?? [])].sort((a, b) => a.at - b.at);
    this.buildSamples();
    const length = this.samples[this.samples.length - 1].s + this.segmentLength(this.samples.length - 1);
    if (!Number.isFinite(length) || length < 1) {
      throw new Error('Track has no usable length — check the control points');
    }
    this.length = length;
    // Elevation needs `length`, which is only known after sampling; fill it in
    // now so samples[].y is correct (sampleAt also recomputes it on demand).
    for (const sample of this.samples) sample.y = this.heightAtS(sample.s);
    this.crossings = findCrossings(this);
    this.buildBanking();
    // Map file positions are lap fractions; everything downstream uses metres.
    this.laneChangeZones = (map.laneChanges ?? [])
      .map((z) => ({ s: this.wrapS(z.at * this.length), dir: z.dir }))
      .sort((a, b) => a.s - b.s);
    // The box lane and the safety-car lane run beside the road on flat
    // ground; on a banked stretch they would clash with the tilted road and
    // its embankment, so both slide (or the box lane shortens) onto flat road.
    const pitFrom = map.pit.start * this.length;
    const pit = this.clearOfBanking(
      pitFrom,
      this.forwardDistance(pitFrom, map.pit.end * this.length) + PIT_BRANCH_LENGTH,
      PIT_BRANCH_LENGTH * 2 + 24,
    );
    this.pitEntryS = pit.start;
    this.pitExitS = this.wrapS(pit.start + pit.length - PIT_BRANCH_LENGTH);
    const pitLength = this.forwardDistance(this.pitEntryS, this.pitExitS);
    this.pitBoxS = this.wrapS(this.pitEntryS + PIT_BRANCH_LENGTH + (pitLength - PIT_BRANCH_LENGTH) * 0.5);
    this.pitSwitchS = this.wrapS(this.pitEntryS + PIT_BRANCH_LENGTH + 2);
    // The safety car parks in its own lane on the inside of the track, a
    // little after its entry branch; the lane is long enough to accelerate.
    const spot = (map.safetySpot ?? map.pit.start + 0.01) * this.length;
    this.safetyLaneStartS = this.clearOfBanking(spot - PIT_BRANCH_LENGTH - 6, SAFETY_LANE_LENGTH).start;
    this.safetyLaneEndS = this.wrapS(this.safetyLaneStartS + SAFETY_LANE_LENGTH);
    this.safetySpotS = this.wrapS(this.safetyLaneStartS + PIT_BRANCH_LENGTH + 6);
  }

  /** True near a crossing where both passes are at table level. */
  nearFlatCrossing(s: number, margin = 6): boolean {
    const reach = this.map.width / 2 + 2 + margin;
    for (const c of this.crossings) {
      if (Math.abs(this.heightAtS(c.sA) - this.heightAtS(c.sB)) > 0.6) continue;
      const along = reach / Math.max(0.35, Math.sin(c.angle));
      if (Math.abs(this.signedDistance(s, c.sA)) < along || Math.abs(this.signedDistance(s, c.sB)) < along) return true;
    }
    return false;
  }

  /** Branch length used when moving between two lanes. */
  branchLength(from: number, to: number): number {
    if (this.isPitLane(from) && this.isPitLane(to)) return PIT_LINE_SWITCH_LENGTH;
    return this.isPitLane(from) || this.isPitLane(to) ? PIT_BRANCH_LENGTH : LANE_CHANGE_LENGTH;
  }

  /** True inside the safety-car lane section (where its lane exists). */
  inSafetyLane(s: number): boolean {
    return this.forwardDistance(this.safetyLaneStartS, s) <= SAFETY_LANE_LENGTH;
  }

  /** Lateral position of the safety-car lane groove at s (with its branches). */
  safetyLaneLateral(s: number): number {
    const into = this.forwardDistance(this.safetyLaneStartS, s);
    const lane0 = this.laneOffset(0);
    if (into > SAFETY_LANE_LENGTH) return lane0;
    if (into < PIT_BRANCH_LENGTH) {
      return lane0 + (this.safetyOffset - lane0) * branchProfile(into / PIT_BRANCH_LENGTH);
    }
    const left = SAFETY_LANE_LENGTH - into;
    if (left < PIT_BRANCH_LENGTH) {
      return lane0 + (this.safetyOffset - lane0) * branchProfile(left / PIT_BRANCH_LENGTH);
    }
    return this.safetyOffset;
  }

  /**
   * Centripetal Catmull-Rom (alpha = 0.5). Unlike the uniform variant this
   * cannot form cusps at sharply spaced control points, which is essential
   * because curvature drives the grip model.
   */
  private interpolate(
    p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2,
    t0: number, t1: number, t2: number, t3: number, t: number,
  ): Vec2 {
    const mix = (a: Vec2, b: Vec2, ta: number, tb: number): Vec2 => {
      // No clamping here: the Barry-Goldman recursion extrapolates beyond the
      // adjacent control points, which is what makes the curve C1 continuous.
      const f = (t - ta) / (tb - ta || 1e-9);
      return { x: lerp(a.x, b.x, f), z: lerp(a.z, b.z, f) };
    };
    const a1 = mix(p0, p1, t0, t1);
    const a2 = mix(p1, p2, t1, t2);
    const a3 = mix(p2, p3, t2, t3);
    const b1 = mix(a1, a2, t0, t2);
    const b2 = mix(a2, a3, t1, t3);
    return mix(b1, b2, t1, t2);
  }

  /** Globally consistent centripetal knot values keep the curve C1 continuous. */
  private buildKnots(): void {
    const pts = this.map.points;
    const n = pts.length;
    this.knots = [0];
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      this.knots.push(this.knots[i] + Math.max(1e-3, Math.hypot(b.x - a.x, b.z - a.z)) ** 0.5);
    }
  }

  private buildSamples(): void {
    const pts = this.map.points;
    const n = pts.length;
    if (n < 4) throw new Error('A track needs at least 4 control points');

    const raw: { pos: Vec2; tangent: Vec2; s: number }[] = [];
    let s = 0;
    let prev: Vec2 | null = null;

    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      const p3 = pts[(i + 2) % n];
      const total = this.knots[n];
      const t0 = i > 0 ? this.knots[i - 1] : this.knots[n - 1] - total;
      const t1 = this.knots[i];
      const t2 = this.knots[i + 1];
      const wrapped = (i + 2) % n;
      const t3 = i + 2 <= n ? this.knots[i + 2] : total + (this.knots[wrapped + 1] - this.knots[wrapped]);

      for (let j = 0; j < SAMPLES_PER_SEGMENT; j++) {
        const u = j / SAMPLES_PER_SEGMENT;
        const t = lerp(t1, t2, u);
        const pos = this.interpolate(p0, p1, p2, p3, t0, t1, t2, t3, t);
        if (prev) s += Math.hypot(pos.x - prev.x, pos.z - prev.z);
        raw.push({ pos, tangent: { x: 1, z: 0 }, s });
        prev = pos;
      }
    }

    // Central-difference tangents: robust even where knot spacing varies.
    for (let i = 0; i < raw.length; i++) {
      const before = raw[(i - 1 + raw.length) % raw.length].pos;
      const after = raw[(i + 1) % raw.length].pos;
      let dx = after.x - before.x;
      let dz = after.z - before.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      raw[i].tangent = { x: dx, z: dz };
    }

    for (const r of raw) {
      this.samples.push({
        pos: r.pos,
        tangent: r.tangent,
        normal: { x: r.tangent.z, z: -r.tangent.x },
        s: r.s,
        curvature: 0,
        // Filled in by the constructor once the total track length is known.
        y: 0,
      });
    }

    // Signed curvature from the final tangents, smoothed by arc length. The
    // raw spline wiggles between unevenly spaced control points, and any
    // wiggle that survives here turns into fake grip demand at speed — the
    // invisible "bump" that deslots a car on a flat straight. Sample spacing
    // varies tenfold between short chicanes and long straights, so the kernel
    // must be metres wide, not a fixed sample count. Two box passes crush the
    // wiggle without blurring real corner apexes, which are far wider.
    const count = this.samples.length;
    const curvatures: number[] = new Array(count).fill(0);
    for (let i = 0; i < count; i++) {
      const a = this.samples[i];
      const b = this.samples[(i + 1) % count];
      const ds = i === count - 1 ? this.segmentLength(count - 1) : b.s - a.s;
      if (ds > 1e-5) {
        const delta = wrapAngle(Math.atan2(b.tangent.z, b.tangent.x) - Math.atan2(a.tangent.z, a.tangent.x));
        curvatures[i] = delta / ds;
      }
    }
    const steps = new Array<number>(count);
    for (let i = 0; i < count; i++) {
      const a = this.samples[i];
      const b = this.samples[(i + 1) % count];
      steps[i] = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z) || 1e-4;
    }
    const SMOOTH_RADIUS = 4.5; // metres averaged on each side
    let source = curvatures;
    for (let pass = 0; pass < 2; pass++) {
      const smoothed = new Array<number>(count);
      for (let i = 0; i < count; i++) {
        let sum = source[i];
        let weight = 1;
        for (let d = 0, j = i; d < SMOOTH_RADIUS;) {
          j = (j + 1) % count;
          d += steps[(j - 1 + count) % count];
          if (d > SMOOTH_RADIUS) break;
          sum += source[j];
          weight += 1;
        }
        for (let d = 0, j = i; d < SMOOTH_RADIUS;) {
          j = (j - 1 + count) % count;
          d += steps[j];
          if (d > SMOOTH_RADIUS) break;
          sum += source[j];
          weight += 1;
        }
        smoothed[i] = sum / weight;
      }
      source = smoothed;
    }
    for (let i = 0; i < count; i++) this.samples[i].curvature = source[i];
  }

  /**
   * Bank angles for a banked map: each corner leans in by an angle that
   * grows with its curvature, up to `map.banking` degrees for the tightest
   * corner on the lap, eased in and out over ~12 m so the road twists
   * smoothly from flat straights into the banking. Flat crossings and
   * bridges stay flat — a banked deck over another road would not fit.
   * A map's `bankZones` give stretches of the lap their own angle (0 keeps
   * one flat); the same easing blends the road across a zone boundary.
   */
  private buildBanking(): void {
    const count = this.samples.length;
    this.banks = new Array(count).fill(0);
    this.banked = false;
    // Every sample belongs to a group: a bank zone (its index) or the rest of
    // the lap (-1), which uses the map-wide angle. Each group scales its own
    // corners against its own tightest one, so a steep bowl and a flat (or
    // gently banked) infield do not borrow each other's reference.
    const zones = this.map.bankZones ?? [];
    const group = this.samples.map((sample) => zoneIndex(zones, sample.s / this.length));
    const degOf = (g: number) => clamp(g < 0 ? this.map.banking ?? 0 : zones[g].banking, 0, 30);
    const kRef = new Map<number, number>();
    for (let i = 0; i < count; i++) {
      kRef.set(group[i], Math.max(kRef.get(group[i]) ?? 0, Math.abs(this.samples[i].curvature)));
    }
    if (![...kRef.keys()].some((g) => degOf(g) > 0 && (kRef.get(g) ?? 0) >= 1e-4)) return;
    const raw = this.samples.map((sample, i) => {
      const maxRad = (degOf(group[i]) * Math.PI) / 180;
      const ref = kRef.get(group[i]) ?? 0;
      if (maxRad <= 0 || ref < 1e-4) return 0;
      // Gentle kinks (radius > ~400 m) do not lean at all.
      const k = Math.abs(sample.curvature);
      if (k < 0.0025 || sample.y > 0.3 || this.nearFlatCrossing(sample.s, 2)) return 0;
      // Lean into the turn: lower the inside (-normal when k > 0).
      return -Math.sign(sample.curvature) * maxRad * Math.min(1, Math.sqrt(k / ref));
    });
    const RADIUS = 12;
    let source = raw;
    for (let pass = 0; pass < 2; pass++) {
      const out = new Array<number>(count);
      for (let i = 0; i < count; i++) {
        let sum = source[i];
        let weight = 1;
        for (const dir of [1, -1]) {
          for (let d = 0, j = i; ;) {
            const prev = j;
            j = (j + dir + count) % count;
            d += Math.abs(this.signedDistance(this.samples[prev].s, this.samples[j].s));
            if (d > RADIUS || j === i) break;
            sum += source[j];
            weight += 1;
          }
        }
        out[i] = sum / weight;
      }
      source = out;
    }
    this.banks = source;
    this.banked = source.some((b) => b !== 0);
  }

  /** True when any stretch of the lap is banked. */
  get hasBanking(): boolean {
    return this.banked;
  }

  /**
   * Place a stretch [start, start + length) clear of banked road, with a few
   * metres to spare at each end. It stays put if it already is clear. Else,
   * in order of preference: slide it a little (up to 40 m either way), then
   * also shorten it toward `minLength`, and only then slide it anywhere on
   * the lap. Failing all that the stretch stays where it was.
   */
  private clearOfBanking(start: number, length: number, minLength = length): { start: number; length: number } {
    const original = { start: this.wrapS(start), length };
    if (!this.banked || !this.banks.some((b) => Math.abs(b) > BANK_FLAT)) return original;
    const margin = 6;
    const flat = (a: number, len: number) => {
      for (let d = -margin; d <= len + margin; d += 1) {
        if (Math.abs(this.bankAt(this.wrapS(a + d))) > BANK_FLAT) return false;
      }
      return true;
    };
    const lengths: number[] = [length];
    while (lengths[lengths.length - 1] > minLength) lengths.push(Math.max(minLength, lengths[lengths.length - 1] * 0.9));
    const search = (len: number, reach: number) => {
      for (let shift = 0; shift <= reach; shift += 1) {
        for (const d of shift === 0 ? [0] : [shift, -shift]) {
          if (flat(start + d, len)) return { start: this.wrapS(start + d), length: len };
        }
      }
      return null;
    };
    for (const reach of [40, this.length / 2]) {
      for (const len of lengths) {
        const found = search(len, reach);
        if (found) return found;
      }
    }
    return original;
  }

  /** Signed bank angle at s, in radians (0 on a flat track). */
  bankAt(s: number): number {
    if (!this.banked) return 0;
    const i = this.indexAtS(s);
    const a = this.samples[i];
    const segLen = this.segmentLength(i);
    const t = segLen > 1e-6 ? clamp((this.wrapS(s) - a.s) / segLen, 0, 1) : 0;
    return lerp(this.banks[i], this.banks[(i + 1) % this.banks.length], t);
  }

  /** How much a bank at s helps a car through the corner: the lateral
   * demand scales by cos² and gravity takes sin off it (in g). Only a bank
   * that leans into the turn helps; banking is always built that way. */
  bankRelief(s: number): { cos2: number; sin: number } {
    const b = Math.abs(this.bankAt(s));
    if (b < 1e-5) return { cos2: 1, sin: 0 };
    const c = Math.cos(b);
    return { cos2: c * c, sin: Math.sin(b) };
  }

  /** Height of the road surface at s and a lateral offset, including the
   * bank. A banked corner tilts across the road with its inside edge resting
   * on the ground and its outside edge raised, like a speedway turn. Beyond
   * the raised edge a flat shelf carries the kerb and apron, then a grass
   * embankment runs down to the ground; beyond the low edge it is flat. */
  surfaceY(s: number, lateral: number): number {
    const y = this.heightAtS(s);
    const bank = this.bankAt(s);
    if (bank === 0) return y;
    const half = this.map.width / 2;
    const tilt = Math.sin(bank);
    let h = Math.abs(tilt) * half - tilt * clamp(lateral, -half, half);
    const beyond = Math.abs(lateral) - half - BANK_SHELF;
    if (beyond > 0) h = Math.max(0, h - beyond * BANK_SLOPE);
    return y + h;
  }

  /** Which side (+1 / -1 along the normal) a banked corner raises at s; 0 when flat. */
  bankRaisedSide(s: number): -1 | 0 | 1 {
    const bank = this.bankAt(s);
    if (Math.abs(bank) < 1e-4) return 0;
    return bank > 0 ? -1 : 1;
  }

  /** How far past the raised road edge the shelf and embankment reach at s. */
  bankFootprint(s: number): number {
    const bank = this.bankAt(s);
    if (Math.abs(bank) < 1e-4) return 0;
    const top = 2 * Math.abs(Math.sin(bank)) * (this.map.width / 2);
    return BANK_SHELF + top / BANK_SLOPE;
  }

  private segmentLength(index: number): number {
    const a = this.samples[index];
    const b = this.samples[(index + 1) % this.samples.length];
    if (index === this.samples.length - 1) return Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
    return b.s - a.s;
  }

  wrapS(s: number): number {
    const L = this.length;
    return ((s % L) + L) % L;
  }

  forwardDistance(a: number, b: number): number {
    return this.wrapS(b - a);
  }

  signedDistance(a: number, b: number): number {
    const d = this.forwardDistance(a, b);
    return d > this.length / 2 ? d - this.length : d;
  }

  /**
   * Pitch of the track surface along the direction of travel at s, in
   * radians: positive on a climb (nose up), negative on a descent. Sampled
   * across a couple of metres either side — roughly one car wheelbase — so
   * a pitched car's axles rest on the gradient the way its wheels do.
   */
  slopeAt(s: number, lateral = 0): number {
    const halfWheelbase = 1.35;
    // The surface height, so a car also pitches up and down the ramps into
    // and out of a banked corner.
    const rise = this.surfaceY(s + halfWheelbase, lateral) - this.surfaceY(s - halfWheelbase, lateral);
    return Math.atan2(rise, halfWheelbase * 2);
  }

  /** Smoothly interpolated track height at an arc length. */
  heightAtS(s: number): number {
    if (this.elevations.length < 2) return this.elevations.length === 1 ? this.elevations[0].height : 0;
    const f = this.wrapS(s) / this.length;
    const pts = this.elevations;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const start = a.at;
      const end = b.at > a.at ? b.at : b.at + 1;
      const value = f < start ? f + 1 : f;
      if (value >= start && value <= end) {
        const t = end > start ? (value - start) / (end - start) : 0;
        return lerp(a.height, b.height, smoothstep(t));
      }
    }
    return 0;
  }

  private indexAtS(s: number): number {
    const target = this.wrapS(s);
    const n = this.samples.length;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[mid].s <= target) lo = mid + 1;
      else hi = mid;
    }
    // A target at or past the last sample's arc length lies in the closing
    // segment, which wraps around to sample 0. Bracketing it with the
    // second-to-last sample instead clamps t to 1: the car freezes at the
    // last sample for that whole stretch and then snaps forward at the wrap
    // — a visible hop every time it crosses the start line.
    return target >= this.samples[n - 1].s ? n - 1 : Math.max(0, lo - 1);
  }

  sampleAt(s: number): TrackSample {
    const i = this.indexAtS(s);
    const a = this.samples[i];
    const b = this.samples[(i + 1) % this.samples.length];
    const segLen = this.segmentLength(i);
    const t = segLen > 1e-6 ? Math.max(0, Math.min(1, (this.wrapS(s) - a.s) / segLen)) : 0;
    const tx = lerp(a.tangent.x, b.tangent.x, t);
    const tz = lerp(a.tangent.z, b.tangent.z, t);
    const tl = Math.hypot(tx, tz) || 1;
    const tangent = { x: tx / tl, z: tz / tl };
    return {
      pos: { x: lerp(a.pos.x, b.pos.x, t), z: lerp(a.pos.z, b.pos.z, t) },
      tangent,
      normal: { x: tangent.z, z: -tangent.x },
      s: this.wrapS(s),
      curvature: lerp(a.curvature, b.curvature, t),
      y: this.heightAtS(s),
    };
  }

  curvatureAt(s: number): number {
    return this.sampleAt(s).curvature;
  }

  /** Maximum safe speed through the corner at s, in m/s. */
  cornerSpeedLimit(s: number, grip = BASE_GRIP): number {
    const k = Math.abs(this.curvatureAt(s));
    if (k < 1e-4) return Infinity;
    const bank = this.bankRelief(s);
    return Math.sqrt(((grip + bank.sin) * 9.81) / (k * bank.cos2));
  }

  pointAt(s: number, lateral = 0): Vec2 {
    const sample = this.sampleAt(s);
    return {
      x: sample.pos.x + sample.normal.x * lateral,
      z: sample.pos.z + sample.normal.z * lateral,
    };
  }

  headingAt(s: number): number {
    const t = this.sampleAt(s).tangent;
    return Math.atan2(t.z, t.x);
  }

  /** Lateral offset of a lane. The pit lane is a normal extra lane. */
  laneOffset(lane: number): number {
    if (lane === this.pitLane2) return this.pitOffset2;
    if (this.isPitLane(lane)) return this.pitOffset;
    return (lane - (this.map.laneCount - 1) / 2) * this.laneWidth;
  }

  isPitLane(lane: number): boolean {
    return lane === this.pitLane || lane === this.pitLane2;
  }

  /** Outermost road lane — the one the pit lane connects to. */
  get roadEdgeLane(): number {
    return this.map.laneCount - 1;
  }

  laneDistance(a: number, b: number): number {
    return Math.abs(this.laneOffset(a) - this.laneOffset(b));
  }

  /** Lane-change zones passed between two consecutive arc lengths. */
  crossedLaneChanges(prevS: number, s: number): { s: number; dir: -1 | 0 | 1 }[] {
    const travelled = this.forwardDistance(prevS, s);
    if (travelled <= 0 || travelled > this.length * 0.5) return [];
    return this.laneChangeZones.filter((zone) => this.forwardDistance(prevS, zone.s) < travelled);
  }

  project(pos: Vec2): Projection {
    let bestDistSq = Infinity;
    let bestS = 0;
    let bestLateral = 0;

    for (let i = 0; i < this.samples.length; i++) {
      const a = this.samples[i];
      const b = this.samples[(i + 1) % this.samples.length];
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const lenSq = dx * dx + dz * dz || 1e-9;
      let t = ((pos.x - a.pos.x) * dx + (pos.z - a.pos.z) * dz) / lenSq;
      t = Math.max(0, Math.min(1, t));
      const px = a.pos.x + dx * t;
      const pz = a.pos.z + dz * t;
      const distSq = (pos.x - px) ** 2 + (pos.z - pz) ** 2;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        const segLen = Math.sqrt(lenSq);
        bestS = this.wrapS(a.s + segLen * t);
        const nx = dz / (segLen || 1);
        const nz = -dx / (segLen || 1);
        bestLateral = (pos.x - px) * nx + (pos.z - pz) * nz;
      }
    }
    return { s: bestS, lateral: bestLateral, distance: Math.sqrt(bestDistSq) };
  }

  inPitZone(s: number): boolean {
    const p = this.wrapS(s);
    const entry = this.wrapS(this.pitEntryS);
    const exit = this.wrapS(this.pitExitS);
    return entry < exit ? p >= entry && p <= exit : p >= entry || p <= exit;
  }

  /** The tabletop the circuit sits on: the track's bounds plus this margin
   * on every side. The renderer draws the table and its rim from it and the
   * physics keeps deslotted cars on it, so the two always agree. */
  static readonly TABLE_MARGIN = 20;

  private tableCache: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;

  tableBounds(): { minX: number; maxX: number; minZ: number; maxZ: number } {
    if (!this.tableCache) {
      const b = this.bounds();
      const m = TrackModel.TABLE_MARGIN;
      this.tableCache = { minX: b.minX - m, maxX: b.maxX + m, minZ: b.minZ - m, maxZ: b.maxZ + m };
    }
    return this.tableCache;
  }

  bounds(): { minX: number; maxX: number; minZ: number; maxZ: number } {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const s of this.samples) {
      minX = Math.min(minX, s.pos.x);
      maxX = Math.max(maxX, s.pos.x);
      minZ = Math.min(minZ, s.pos.z);
      maxZ = Math.max(maxZ, s.pos.z);
    }
    return { minX, maxX, minZ, maxZ };
  }
}
