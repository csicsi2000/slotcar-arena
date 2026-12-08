import { GHOST_STEP } from './Ghost';

/**
 * The lift-off coach: there is no brake in a slot car, so the skill is
 * *where* you lift for each corner. After a time-trial lap the coach lays the
 * lap's speed trace over a reference (your ghost or the medal reference
 * lap), finds every lift — the speed peak before a corner, from which the
 * car scrubs off speed — and says, corner by corner, whether you lifted
 * earlier or later than the reference, plus where you deslotted.
 *
 * Everything here is pure: traces are speeds sampled every TRACE_STEP metres
 * of the lap, from the start line.
 */

/** Spacing of trace samples along the lap, in metres. */
export const TRACE_STEP = 2;

export interface SpeedTrace {
  /** Metres between samples. */
  step: number;
  /** Lap length in metres. */
  length: number;
  /** Speed (m/s) at distance i·step into the lap; NaN where unknown. */
  v: number[];
}

/** A recorded lap of the local car. */
export interface LapTrace extends SpeedTrace {
  lapTime: number;
  /** Distances into the lap where the car came off its slot. */
  deslots: number[];
}

/** Resample (distance, speed) points onto the trace grid. Points must run
 * forward in distance; gaps are interpolated, the ends are held. */
export function resampleTrace(points: { d: number; v: number }[], length: number, step = TRACE_STEP): SpeedTrace {
  const n = Math.max(1, Math.ceil(length / step));
  const v = new Array<number>(n).fill(NaN);
  const pts = points.filter((p) => Number.isFinite(p.d) && Number.isFinite(p.v));
  if (pts.length === 0) return { step, length, v };
  let j = 0;
  for (let i = 0; i < n; i++) {
    const x = i * step;
    while (j < pts.length - 2 && pts[j + 1].d < x) j++;
    const a = pts[j];
    const b = pts[Math.min(pts.length - 1, j + 1)];
    if (x <= a.d) v[i] = a.v;
    else if (x >= b.d) v[i] = b.v;
    else v[i] = a.v + ((b.v - a.v) * (x - a.d)) / Math.max(1e-6, b.d - a.d);
  }
  return { step, length, v };
}

/**
 * Speeds from positions sampled every GHOST_STEP seconds: a central
 * difference over ±2 frames irons out the 1 cm rounding of ghost frames.
 * Frames flagged `off` (deslotted) and their neighbours give no speed. The
 * player's lap and the reference both go through this one estimator, so the
 * smoothing shifts their lift points alike and never shows up as a gap.
 */
export function speedPoints(d: number[], off?: boolean[]): { d: number; v: number }[] {
  const n = d.length;
  const points: { d: number; v: number }[] = [];
  const k = 2;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - k);
    const b = Math.min(n - 1, i + k);
    if (b === a) continue;
    if (off && off.slice(a, b + 1).some(Boolean)) continue;
    points.push({ d: d[i], v: Math.max(0, (d[b] - d[a]) / ((b - a) * GHOST_STEP)) });
  }
  return points;
}

/** A ghost's speed trace. */
export function traceFromGhost(frames: number[], length: number, step = TRACE_STEP): SpeedTrace {
  const d: number[] = [];
  for (let i = 0; i < frames.length; i += 2) d.push(frames[i]);
  return resampleTrace(speedPoints(d), length, step);
}

/** Records the local car's laps as speed traces for the coach, sampled on
 * the same clock as a ghost. */
export class LapTraceRecorder {
  private d: number[] = [];
  private off: boolean[] = [];
  private deslots: number[] = [];
  private lastLap = -1;
  private lastS = 0;
  private distance = 0;
  private wasOff = false;
  private nextAt = 0;
  /** The lap in progress was seen from its first frame. */
  private whole = false;

  reset(): void {
    this.d = [];
    this.off = [];
    this.deslots = [];
    this.lastLap = -1;
    this.whole = false;
  }

  /**
   * Feed the car every frame (`time` is the session clock). Returns the lap
   * that just ended, when it was seen whole, else null.
   */
  update(
    time: number,
    car: { s: number; lap: number; lastLap: number; deslotted: boolean },
    length: number,
  ): LapTrace | null {
    let done: LapTrace | null = null;
    if (car.lap !== this.lastLap) {
      if (this.whole && this.lastLap >= 1 && car.lap === this.lastLap + 1 && car.lastLap > 0) {
        done = { ...resampleTrace(speedPoints(this.d, this.off), length), lapTime: car.lastLap, deslots: [...this.deslots] };
      }
      this.whole = this.lastLap >= 0 && car.lap >= 1;
      this.d = [];
      this.off = [];
      this.deslots = [];
      this.lastLap = car.lap;
      this.lastS = car.s;
      this.distance = car.s > length / 2 ? car.s - length : car.s;
      this.wasOff = car.deslotted;
      this.nextAt = time;
    }
    if (!this.whole) return done;
    let step = car.s - this.lastS;
    if (step > length / 2) step -= length;
    if (step < -length / 2) step += length;
    this.lastS = car.s;
    // A marshal drop can move the car; never let the distance run backwards.
    this.distance += Math.max(0, step);
    if (car.deslotted && !this.wasOff) this.deslots.push(Math.max(0, this.distance));
    this.wasOff = car.deslotted;
    // While the marshal has the car there is no driving to compare: those
    // frames give no speed, the trace bridges the gap and a marker shows it.
    while (time >= this.nextAt) {
      this.d.push(this.distance);
      this.off.push(car.deslotted);
      this.nextAt += GHOST_STEP;
    }
    return done;
  }
}

// ---------- Lift detection ----------

/** A corner as the speed trace shows it: the car lifts at `lift` (its
 * speed peak) and scrubs speed down to the slowest point `apex`. */
export interface LiftZone {
  lift: number;
  apex: number;
  liftSpeed: number;
  apexSpeed: number;
}

function smooth(v: number[], radius = 1): number[] {
  return v.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = i - radius; j <= i + radius; j++) {
      const x = v[j];
      if (j >= 0 && j < v.length && Number.isFinite(x)) { sum += x; count++; }
    }
    return count ? sum / count : NaN;
  });
}

/**
 * Every lift in a trace: a speed peak followed by a drop of at least
 * `minDrop` m/s before the speed rises again by the same amount. The
 * hysteresis keeps the small wobbles of a held throttle out.
 */
export function findLiftZones(trace: SpeedTrace, minDrop = 2.5): LiftZone[] {
  const v = smooth(trace.v);
  const zones: LiftZone[] = [];
  let peakI = -1;
  let troughI = -1;
  let falling = false;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (!Number.isFinite(x)) continue;
    if (!falling) {
      if (peakI < 0 || x >= v[peakI]) peakI = i;
      else if (v[peakI] - x >= minDrop) {
        falling = true;
        troughI = i;
      }
    } else {
      if (x <= v[troughI]) troughI = i;
      else if (x - v[troughI] >= minDrop) {
        zones.push({ lift: peakI * trace.step, apex: troughI * trace.step, liftSpeed: v[peakI], apexSpeed: v[troughI] });
        falling = false;
        peakI = i;
      }
    }
  }
  if (falling && troughI > peakI) {
    zones.push({ lift: peakI * trace.step, apex: troughI * trace.step, liftSpeed: v[peakI], apexSpeed: v[troughI] });
  }
  return zones;
}

export type LiftVerdict = 'match' | 'early' | 'late' | 'missed' | 'extra';

/** One corner of the comparison. */
export interface CornerCoach {
  /** Corner number, 1-based, in lap order of the reference. */
  corner: number;
  verdict: LiftVerdict;
  /** Where the reference lifted (null for an extra lift of yours). */
  refLift: number | null;
  /** Where you lifted (null when you did not lift there). */
  lift: number | null;
  /** Metres: + you lifted later than the reference, − earlier. */
  delta: number | null;
  /** Slowest point of the corner (yours if you lifted, else the reference's). */
  apex: number;
  apexSpeed: number | null;
  refApexSpeed: number | null;
}

/** Lifts within this many metres of the reference count as a match. */
export const LIFT_TOLERANCE = 5;

/**
 * Pair your lifts with the reference's corner by corner. Two lifts belong
 * to the same corner when their slowest points are close; a reference
 * corner you took flat (or deslotted in) is 'missed', a lift of yours where
 * the reference stayed flat out is 'extra'.
 */
export function compareLifts(player: SpeedTrace, ref: SpeedTrace, tolerance = LIFT_TOLERANCE): CornerCoach[] {
  const mine = findLiftZones(player);
  const theirs = findLiftZones(ref);
  const used = new Set<number>();
  const out: CornerCoach[] = [];
  theirs.forEach((z, index) => {
    let best = -1;
    let bestGap = Infinity;
    mine.forEach((m, i) => {
      if (used.has(i)) return;
      const gap = Math.abs(m.apex - z.apex);
      // The corner window: apexes close together, or the braking zones overlap.
      const overlap = m.lift <= z.apex + 10 && z.lift <= m.apex + 10;
      if ((gap < 40 || overlap) && gap < bestGap) { best = i; bestGap = gap; }
    });
    if (best < 0) {
      out.push({ corner: index + 1, verdict: 'missed', refLift: z.lift, lift: null, delta: null, apex: z.apex, apexSpeed: null, refApexSpeed: z.apexSpeed });
      return;
    }
    used.add(best);
    const m = mine[best];
    const delta = m.lift - z.lift;
    const verdict: LiftVerdict = Math.abs(delta) <= tolerance ? 'match' : delta < 0 ? 'early' : 'late';
    out.push({ corner: index + 1, verdict, refLift: z.lift, lift: m.lift, delta, apex: m.apex, apexSpeed: m.apexSpeed, refApexSpeed: z.apexSpeed });
  });
  mine.forEach((m, i) => {
    if (used.has(i)) return;
    out.push({ corner: 0, verdict: 'extra', refLift: null, lift: m.lift, delta: null, apex: m.apex, apexSpeed: m.apexSpeed, refApexSpeed: null });
  });
  return out.sort((a, b) => (a.refLift ?? a.lift ?? 0) - (b.refLift ?? b.lift ?? 0));
}

/** Everything the coach panel shows for one lap. */
export interface CoachReport {
  lapTime: number;
  refTime: number;
  refLabel: string;
  length: number;
  player: SpeedTrace;
  ref: SpeedTrace;
  corners: CornerCoach[];
  deslots: number[];
  /** One line of advice: the biggest thing to fix. */
  tip: string;
}

/** The headline advice for a lap. */
export function coachTip(corners: CornerCoach[], deslots: number[]): string {
  if (deslots.length) {
    const near = corners.find((c) => c.lift !== null && Math.abs(c.apex - deslots[0]) < 60);
    return near && near.corner
      ? `You came off at corner ${near.corner} — lift a little earlier there.`
      : 'You came off the slot — that costs the marshal’s delay. Lift earlier where you deslotted.';
  }
  const early = corners.filter((c) => c.verdict === 'early').sort((a, b) => (a.delta ?? 0) - (b.delta ?? 0))[0];
  const late = corners.filter((c) => c.verdict === 'late').sort((a, b) => (b.delta ?? 0) - (a.delta ?? 0))[0];
  const extra = corners.find((c) => c.verdict === 'extra');
  if (early && (!late || Math.abs(early.delta ?? 0) >= Math.abs(late.delta ?? 0))) {
    return `Corner ${early.corner}: you lifted ${Math.round(-(early.delta ?? 0))} m early — hold the throttle longer.`;
  }
  if (late) return `Corner ${late.corner}: you lifted ${Math.round(late.delta ?? 0)} m late — that is on the edge of a deslot.`;
  if (extra) return 'You lifted on a part the reference takes flat out — keep your foot in.';
  return 'Every lift point matches the reference. Now carry more speed through the corners.';
}

export function buildCoachReport(lap: LapTrace, ref: SpeedTrace, refLabel: string, refTime: number): CoachReport {
  const corners = compareLifts(lap, ref);
  return {
    lapTime: lap.lapTime, refTime, refLabel, length: lap.length,
    player: lap, ref, corners, deslots: lap.deslots, tip: coachTip(corners, lap.deslots),
  };
}
