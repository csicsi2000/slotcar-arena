import type { CarInput, CarState, CarVisual } from '../core/types';
import { clamp } from '../core/types';
import { LANE_CHANGE_LENGTH, PIT_BRANCH_LENGTH, type TrackModel } from '../track/TrackModel';

/**
 * Push-to-pass, a race option that sits beside the race mode.
 *
 * - **Boost**: every car starts a race with a small budget of extra voltage
 *   (about a second per lap). Holding the boost control spends it: the motor
 *   gets more top speed and more acceleration. Nothing else changes, so a car
 *   boosted into a corner simply arrives faster, demands more grip and
 *   deslots like any car that is too fast. No special penalty.
 * - **DRS**: zones found automatically on the longest straights, each with a
 *   detection line before it. A car that crosses the line within a second of
 *   the car ahead may open its flap (hold the same control) in the zone that
 *   follows: less drag, a little more top speed.
 *
 * The host owns the budget and the eligibility (`CarState.boostLeft`,
 * `CarState.drsArmed`); a guest only sends the wish (`CarInput.boost`).
 */
export const PUSH = {
  /** Boost seconds per race lap, and the budget's floor and ceiling. */
  boostPerLap: 1,
  boostMin: 4,
  boostMax: 20,
  /** Extra top speed and acceleration while boosting (fractions). */
  boostTopSpeed: 0.07,
  boostAccel: 0.2,
  /** Push-to-pass only works on a powered motor. */
  minThrottle: 0.1,
  /** DRS: extra top speed and the share of aero drag the open flap removes. */
  drsTopSpeed: 0.02,
  drsDragCut: 0.3,
  /** Gap to the car ahead at the detection line that makes a car eligible. */
  drsGap: 1.0,
  /** DRS opens from this lap on (lap 1 starts at the first crossing). */
  drsFromLap: 2,
  /** |curvature| (1/m) below which the road counts as straight: flat out at
   * any speed a car can reach. */
  straightCurvature: 0.006,
  /** A short kink gentler than this (radius ≥ 80 m) is taken flat out too,
   * so a straight runs on through it (Brackwater Dogbone's Waist). */
  kinkCurvature: 0.0125,
  /** Longest kink a straight runs through, in metres. */
  kinkLength: 30,
  /** Shortest straight that can carry a zone, in metres. */
  minStraight: 70,
  /** A second zone needs a straight at least this share of the longest. */
  secondZoneShare: 0.55,
  /** Zone starts this far past the corner exit, ends this far before the
   * next corner (braking room). */
  zoneStartAfter: 12,
  zoneEndBefore: 30,
  minZone: 40,
  /** Detection line this far before the zone start. */
  detectionLead: 45,
  /** Window after a push in which a completed pass still counts as made
   * "while boosting" (the pass is often completed a moment after the lift). */
  overtakeWindow: 1.5,
};

export type PushKind = 'boost' | 'drs';

/** Seconds of boost each car gets for a race of `laps` laps. */
export function boostBudget(laps: number): number {
  if (!Number.isFinite(laps) || laps <= 0) return PUSH.boostMin;
  return clamp(Math.round(laps * PUSH.boostPerLap), PUSH.boostMin, PUSH.boostMax);
}

// ---------- Physics ----------

/** What push-to-pass does to the car this frame, as multipliers on the base
 * physics: top speed, acceleration and the share of aero drag removed. */
export interface PushFactors {
  topSpeed: number;
  accel: number;
  dragCut: number;
}

const NO_PUSH: PushFactors = { topSpeed: 1, accel: 1, dragCut: 0 };
const BOOST: PushFactors = { topSpeed: 1 + PUSH.boostTopSpeed, accel: 1 + PUSH.boostAccel, dragCut: 0 };
const DRS: PushFactors = { topSpeed: 1 + PUSH.drsTopSpeed, accel: 1, dragCut: PUSH.drsDragCut };

/** The multipliers for whatever is working on the car right now. */
export function pushFactors(car: Pick<CarState, 'push'>): PushFactors {
  return car.push === 'boost' ? BOOST : car.push === 'drs' ? DRS : NO_PUSH;
}

/**
 * One physics frame of push-to-pass, run by `stepCar` before the motor
 * model. Decides whether boost or DRS works this frame, spends the boost
 * budget, and drops a DRS eligibility the car has driven out of. `allowed`
 * is false where nothing may push (safety car, box lane, finished car).
 * Deterministic from the car, the input and the track, so a guest's
 * own-car prediction replays it exactly like the host runs it.
 */
export function stepPush(
  car: CarState, input: CarInput, throttle: number, dt: number,
  track: TrackModel, mode: PushKind | undefined, allowed: boolean,
): PushFactors {
  delete car.push;
  if (!mode) return NO_PUSH;
  const wants = allowed && !!input.boost && throttle > PUSH.minThrottle;
  if (mode === 'drs') {
    if (car.drsArmed && !inDrsWindow(track, car.s)) car.drsArmed = false;
    if (wants && car.drsArmed && drsZoneAt(track, car.s)) {
      car.push = 'drs';
      return DRS;
    }
    return NO_PUSH;
  }
  const left = car.boostLeft ?? 0;
  if (wants && left > 0) {
    car.boostLeft = Math.max(0, left - dt);
    car.push = 'boost';
    return BOOST;
  }
  return NO_PUSH;
}

// ---------- DRS zones ----------

export interface DrsZone {
  /** Detection line, zone start and zone end (arc length, metres). */
  detectS: number;
  startS: number;
  endS: number;
  /** Zone length in metres. */
  length: number;
}

const zoneCache = new WeakMap<TrackModel, DrsZone[]>();

/**
 * Painted things a DRS line must keep clear of: lane-change pieces, the box
 * lane's and the safety lane's branches across the road, the start line and
 * the grid boxes. Returns true when a line at `s` would sit on one of them.
 */
function markerConflict(track: TrackModel, s: number): boolean {
  const margin = 1.5;
  const near = (from: number, length: number) => {
    const d = track.signedDistance(from, s);
    return d > -margin && d < length + margin;
  };
  // The lane-changer moulding runs 1.6 m either side of its branches.
  for (const zone of track.laneChangeZones) {
    if (near(track.wrapS(zone.s - 1.6), LANE_CHANGE_LENGTH + 3.2)) return true;
  }
  // Box-lane entry (and its painted lead-in line) and exit branches.
  if (near(track.wrapS(track.pitEntryS - 9), PIT_BRANCH_LENGTH + 9)) return true;
  if (near(track.pitExitS, PIT_BRANCH_LENGTH)) return true;
  // Safety-car lane branches.
  if (near(track.safetyLaneStartS, PIT_BRANCH_LENGTH)) return true;
  if (near(track.wrapS(track.safetyLaneEndS - PIT_BRANCH_LENGTH), PIT_BRANCH_LENGTH)) return true;
  // Start / finish line and the eight grid boxes (RaceManager spacing).
  if (near(track.wrapS(-1), 3)) return true;
  for (let i = 0; i < 8; i++) {
    const box = track.wrapS(track.length - 7 - i * 7.5);
    if (near(track.wrapS(box + 0.4), 4.4)) return true;
  }
  return false;
}

/** True when road paint from `s` over `length` metres stays clear of lane
 * changers, pit and safety-lane branches, the start line and the grid. */
export function paintClear(track: TrackModel, s: number, length: number): boolean {
  for (let d = 0; d <= length; d += 0.2) {
    if (markerConflict(track, track.wrapS(s + d))) return false;
  }
  return markerConflict(track, track.wrapS(s + length)) === false;
}

/** The nearest spot to `s` whose paint (which reaches a metre behind the
 * marker: the zone's double line) is clear: searching up to `reach` metres
 * in `dir` (+1 forward, -1 back) and up to `alt` metres the other way.
 * Null if there is none: a line is never painted over a marker. */
function clearSpot(track: TrackModel, s: number, dir: 1 | -1, reach = 60, alt = 0): number | null {
  const clear = (at: number) => paintClear(track, track.wrapS(at - 1), 1.2);
  for (let d = 0; d <= Math.max(reach, alt); d += 0.5) {
    if (d <= reach && clear(s + dir * d)) return track.wrapS(s + dir * d);
    if (d > 0 && d <= alt && clear(s - dir * d)) return track.wrapS(s - dir * d);
  }
  return null;
}

/**
 * The DRS zones of a circuit, found from its curvature: the longest
 * straights (one, or two when the second is long enough; three on very long
 * laps) each carry a zone that starts a little past the corner exit and ends
 * with braking room before the next corner, with a detection line before
 * it. Every line is nudged clear of lane changers, pit branches and the grid
 * so the paint never sits on them. Cached per track.
 */
export function drsZones(track: TrackModel): DrsZone[] {
  const cached = zoneCache.get(track);
  if (cached) return cached;
  const zones = findZones(track);
  zoneCache.set(track, zones);
  return zones;
}

function findZones(track: TrackModel): DrsZone[] {
  const L = track.length;
  // One probe per metre.
  const n = Math.max(8, Math.floor(L));
  const straight: boolean[] = [];
  const curv: number[] = [];
  for (let i = 0; i < n; i++) curv.push(Math.abs(track.curvatureAt(i * L / n)));
  for (let i = 0; i < n; i++) straight.push(curv[i] < PUSH.straightCurvature);
  // Bridge short, gentle kinks between straight probes: a gap no longer
  // than `kinkLength` whose every probe stays under `kinkCurvature`.
  const maxGap = Math.round(PUSH.kinkLength * n / L);
  for (let i = 0; i < n; i++) {
    if (!straight[i] || straight[(i + 1) % n]) continue;
    let j = 1;
    while (j <= maxGap && !straight[(i + j) % n] && curv[(i + j) % n] < PUSH.kinkCurvature) j++;
    if (j <= maxGap && straight[(i + j) % n]) {
      for (let k = 1; k < j; k++) straight[(i + k) % n] = true;
    }
  }
  const first = straight.indexOf(false);
  if (first < 0) return [];
  // Maximal straight runs, walking once round the lap from a corner.
  const runs: { start: number; length: number }[] = [];
  let runStart = -1;
  for (let k = 1; k <= n; k++) {
    const i = (first + k) % n;
    if (straight[i] && runStart < 0) runStart = i;
    if (!straight[i] && runStart >= 0) {
      const count = (i - runStart + n) % n;
      runs.push({ start: runStart * L / n, length: count * L / n });
      runStart = -1;
    }
  }
  const candidates = runs.filter((r) => r.length >= PUSH.minStraight).sort((a, b) => b.length - a.length);
  if (!candidates.length) return [];
  const maxZones = L > 1500 ? 3 : 2;
  const picked = candidates
    .filter((r, i) => i === 0 || r.length >= candidates[0].length * PUSH.secondZoneShare)
    .slice(0, maxZones);
  const zones: DrsZone[] = [];
  for (const run of picked) {
    // Room to step past a whole starting grid's paint on a pit straight;
    // the length check below keeps the zone inside its straight.
    const startS = clearSpot(track, run.start + PUSH.zoneStartAfter, 1, 120);
    const endS = clearSpot(track, run.start + run.length - PUSH.zoneEndBefore, -1, 120);
    if (startS === null || endS === null) continue;
    const length = track.forwardDistance(startS, endS);
    if (length < PUSH.minZone || length > run.length) continue;
    // The nearest clear spot behind (past a whole starting grid if need
    // be) or a little ahead, but always well before the zone. No clear
    // spot at all (a lap crowded with markers): no zone on this straight.
    const detectS = clearSpot(track, startS - PUSH.detectionLead, -1, 70, PUSH.detectionLead - 20);
    if (detectS === null) continue;
    zones.push({ detectS, startS, endS, length });
  }
  return zones.sort((a, b) => a.startS - b.startS);
}

/** The DRS zone containing `s`, if any. */
export function drsZoneAt(track: TrackModel, s: number): DrsZone | undefined {
  return drsZones(track).find((z) => track.forwardDistance(z.startS, s) <= z.length);
}

/** True between a detection line and the end of its zone: where an
 * eligibility earned at that line still counts. */
export function inDrsWindow(track: TrackModel, s: number): boolean {
  return drsZones(track).some((z) => track.forwardDistance(z.detectS, s) <= track.forwardDistance(z.detectS, z.endS));
}

/**
 * Host only: DRS detection. Every crossing of a detection line is timed
 * (interpolated inside the frame, like the lap line); a car is eligible for
 * the zone that follows when another car crossed the same line no more than
 * `PUSH.drsGap` seconds before it. Cars in the box lane, off the slot or
 * finished neither earn eligibility nor give it to others.
 */
export class DrsDetector {
  private crossings: Map<number, number>[] = [];

  reset(): void {
    this.crossings = [];
  }

  /** Run after every car has moved this frame. `enabled` is false under the
   * safety car or outside a running race: crossings are still timed, but no
   * car is armed (and any eligibility is taken away). */
  update(cars: readonly CarState[], track: TrackModel, time: number, dt: number, enabled: boolean): void {
    const zones = drsZones(track);
    if (!zones.length) return;
    while (this.crossings.length < zones.length) this.crossings.push(new Map());
    const events: { car: CarState; zone: number; t: number }[] = [];
    for (const car of cars) {
      if (!enabled) car.drsArmed = false;
      if (car.deslotted || car.inPit || car.finished || car.parked) continue;
      const travelled = track.forwardDistance(car.prevS, car.s);
      if (travelled <= 0 || travelled > track.length * 0.5) continue;
      zones.forEach((zone, i) => {
        const into = track.forwardDistance(car.prevS, zone.detectS);
        if (into >= travelled) return;
        events.push({ car, zone: i, t: time - dt + dt * clamp(into / travelled, 0, 1) });
      });
    }
    events.sort((a, b) => a.t - b.t);
    for (const e of events) {
      const seen = this.crossings[e.zone];
      let close = false;
      for (const [id, t] of seen) {
        if (id !== e.car.id && t <= e.t && e.t - t <= PUSH.drsGap) close = true;
      }
      seen.set(e.car.id, e.t);
      e.car.drsArmed = enabled && close && e.car.lap >= PUSH.drsFromLap;
    }
  }
}

// ---------- Hooks for integrators (achievements, stats) ----------

export interface PushUseEvent { carId: number; kind: PushKind }
export interface PushOvertakeEvent { carId: number; passedId: number; kind: PushKind }

/** A tiny emitter: "boost/DRS used" and "overtake completed while boosting".
 * Each `on…` returns its unsubscribe function. */
export class PushToPassHooks {
  private useFns = new Set<(e: PushUseEvent) => void>();
  private passFns = new Set<(e: PushOvertakeEvent) => void>();

  onUse(fn: (e: PushUseEvent) => void): () => void {
    this.useFns.add(fn);
    return () => this.useFns.delete(fn);
  }

  onOvertake(fn: (e: PushOvertakeEvent) => void): () => void {
    this.passFns.add(fn);
    return () => this.passFns.delete(fn);
  }

  emitUse(e: PushUseEvent): void {
    for (const fn of this.useFns) fn(e);
  }

  emitOvertake(e: PushOvertakeEvent): void {
    for (const fn of this.passFns) fn(e);
  }
}

/** The car fields the tracker reads; a CarVisual or a CarState both fit. */
export type PushTrackedCar = Pick<CarVisual, 'id' | 'position' | 'push' | 'inPit' | 'deslotted' | 'finished'>
  & { ghost?: boolean };

/**
 * Turns a stream of car states (host simulation or guest snapshots) into
 * hook events: a "use" when a car starts a boost or opens its DRS, and an
 * "overtake" when a car gains a place on a racing rival (not one in the box
 * lane or off the slot) while pushing, or within `PUSH.overtakeWindow`
 * seconds of letting go. `time` is the session clock.
 */
export class PushToPassTracker {
  readonly hooks: PushToPassHooks;
  private active = new Map<number, PushKind>();
  private lastPush = new Map<number, { kind: PushKind; at: number }>();
  private prevPos = new Map<number, number>();
  private lastTime = -Infinity;

  constructor(hooks = new PushToPassHooks()) {
    this.hooks = hooks;
  }

  reset(): void {
    this.active.clear();
    this.lastPush.clear();
    this.prevPos.clear();
    this.lastTime = -Infinity;
  }

  update(cars: readonly PushTrackedCar[], time: number): void {
    // A new session restarts the clock.
    if (time < this.lastTime) this.reset();
    this.lastTime = time;
    const racing = cars.filter((c) => !c.ghost);
    for (const car of racing) {
      const kind = car.push;
      if (kind) {
        if (this.active.get(car.id) !== kind) this.hooks.emitUse({ carId: car.id, kind });
        this.active.set(car.id, kind);
        this.lastPush.set(car.id, { kind, at: time });
      } else {
        this.active.delete(car.id);
      }
    }
    for (const car of racing) {
      const before = this.prevPos.get(car.id);
      const push = this.lastPush.get(car.id);
      if (before === undefined || car.position >= before || !push || car.inPit || car.deslotted) continue;
      if (time - push.at > PUSH.overtakeWindow) continue;
      for (const other of racing) {
        if (other.id === car.id || other.inPit || other.deslotted || other.finished) continue;
        const otherBefore = this.prevPos.get(other.id);
        if (otherBefore === undefined) continue;
        if (otherBefore < before && other.position > car.position) {
          this.hooks.emitOvertake({ carId: car.id, passedId: other.id, kind: push.kind });
        }
      }
    }
    this.prevPos.clear();
    for (const car of racing) this.prevPos.set(car.id, car.position);
  }
}
