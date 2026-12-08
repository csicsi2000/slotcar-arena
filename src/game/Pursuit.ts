import type { CarPursuit, CarState, PursuitGap, PursuitState, RaceSnapshot, ResultRow } from '../core/types';
import { smoothstep } from '../core/types';
import { penaltyTime, PHYSICS } from '../physics/CarPhysics';
import { LANE_CHANGE_LENGTH, PIT_BRANCH_LENGTH, type TrackModel } from '../track/TrackModel';

/**
 * Pursuit race.
 *
 * The cars start spread evenly round the lap, standing in their slots, and
 * every car chases the one ahead of it (the last chases the first). Cars in
 * the same lane can never pass, so a chaser catches its target by closing
 * up to its bumper in the same lane, or by driving past it in another lane.
 * Either way the caught car is out: it pulls off the racing line onto the
 * verge, the marshal lifts it away, and its chaser takes on the next car
 * round. The last car running wins. If nobody is caught within the lap
 * limit, the car that gained the most ground on its target wins.
 *
 * The roles and the elimination order live in a plain PursuitState that
 * every snapshot carries (a slow field); the distances each car covered
 * ride alongside as `session.pursuitDist`. The host's PursuitDirector moves
 * both on.
 */

/** A slot touching one of these is never chosen if any clean phase exists. */
const HARD = 100;
/** Curvature (1/m) above which a corner counts as tight: a radius under 25 m. */
const TIGHT_CURVATURE = 1 / 25;
/** Clearance kept from a bridge crossing point, metres along the lap. */
const CROSSING_CLEAR = 14;
/** Slack on top of a car length for a same-lane contact to count as a catch
 * (resolveCarContacts holds the trailer exactly one car length back). */
export const CATCH_SLACK = 0.25;
/** Jump start: the offender's slot moves back by this share of the start
 * gap, at most PURSUIT_SETBACK_MAX metres. */
export const PURSUIT_SETBACK_SHARE = 0.25;
export const PURSUIT_SETBACK_MAX = 20;
/** Seconds a caught car takes to pull off onto the verge (the marshal lifts
 * it away after PHYSICS.parkDelay). */
const PULL_OFF_TIME = 1.4;

/** How unsuitable a standing start at `s` is: 0 is clean, HARD or more is a
 * place no car should be staged (a pit branch, a lane-change piece, a
 * bridge crossing, a tight corner). Softer costs prefer straights and keep
 * clear of ramps and the finish line. */
export function slotHazard(track: TrackModel, s: number): number {
  const car = PHYSICS.carLength;
  let cost = 0;
  /** True when s lies from `before` metres ahead of `at` to `after` past it. */
  const near = (at: number, before: number, after: number): boolean => {
    const d = track.signedDistance(at, s);
    return d >= -before && d <= after;
  };
  if (near(track.pitEntryS, car + 4, PIT_BRANCH_LENGTH + 4)) cost += HARD;
  if (near(track.pitExitS, car + 4, PIT_BRANCH_LENGTH + 4)) cost += HARD;
  for (const zone of track.laneChangeZones) {
    if (near(zone.s, car + 3, LANE_CHANGE_LENGTH + 3)) cost += HARD;
  }
  for (const c of track.crossings) {
    if (Math.abs(track.signedDistance(s, c.sA)) < CROSSING_CLEAR
      || Math.abs(track.signedDistance(s, c.sB)) < CROSSING_CLEAR) cost += HARD;
  }
  let k = 0;
  let slope = 0;
  for (const d of [-car, -car / 2, 0, car / 2, car]) {
    const at = track.wrapS(s + d);
    k = Math.max(k, Math.abs(track.curvatureAt(at)));
    slope = Math.max(slope, Math.abs(track.slopeAt(at)));
  }
  if (k > TIGHT_CURVATURE) cost += HARD;
  // Any bend at all is worse than a straight; a ramp is worse still.
  cost += k * 300;
  if (slope > 0.02) cost += 25;
  // Right on the line the first crossing comes at once: harmless, but untidy.
  if (Math.abs(track.signedDistance(0, s)) < car) cost += 5;
  return cost;
}

/** True when a standing start at `s` touches nothing it must avoid. */
export function slotIsClean(track: TrackModel, s: number): boolean {
  return slotHazard(track, s) < HARD;
}

/** Furthest a single slot may be nudged off the even spacing to clear a
 * hazard: a few metres, and never more than a small share of the gap. */
export function maxSlotNudge(spacing: number): number {
  return Math.min(10, spacing * 0.08);
}

/** Hazard sampled every TABLE_STEP metres round the lap, per track. */
const TABLE_STEP = 0.25;
const hazardTables = new WeakMap<TrackModel, Float32Array>();

/** A conservative, fast hazard lookup: the worst of the samples within
 * half a metre, so a slot it calls clean is clean by slotHazard too. */
function hazardAt(track: TrackModel, s: number): number {
  let table = hazardTables.get(track);
  if (!table) {
    const n = Math.ceil(track.length / TABLE_STEP);
    table = new Float32Array(n);
    for (let i = 0; i < n; i++) table[i] = slotHazard(track, i * TABLE_STEP);
    hazardTables.set(track, table);
  }
  const n = table.length;
  const i = Math.round(track.wrapS(s) / TABLE_STEP);
  let worst = 0;
  for (let d = -2; d <= 2; d++) worst = Math.max(worst, table[((i + d) % n + n) % n]);
  return worst;
}

/** The clean spot nearest `s` within `reach` metres, as an offset (null if
 * there is none). */
function nearestClean(track: TrackModel, s: number, reach: number): number | null {
  if (hazardAt(track, s) < HARD) return 0;
  for (let d = 0.5; d <= reach + 1e-9; d += 0.5) {
    const back = hazardAt(track, s - d);
    const ahead = hazardAt(track, s + d);
    if (Math.min(back, ahead) < HARD) return ahead <= back ? d : -d;
  }
  return null;
}

/**
 * Start positions for `n` cars: a lap / n apart, at the phase round the lap
 * where the slots are clearest of pit branches, lane-change pieces, bridge
 * crossings and tight corners. When no phase clears them all (a short,
 * busy circuit and a big field), a slot that still sits on a hazard is
 * nudged to the nearest clean spot within maxSlotNudge — the chase measures
 * ground from the actual start gaps, so a nudge is never an advantage.
 * Ascending; the first slot is near [0, lap / n).
 */
export function pursuitStartSlots(track: TrackModel, n: number): number[] {
  const count = Math.max(1, Math.floor(n));
  const spacing = track.length / count;
  const even = (phase: number) => Array.from({ length: count }, (_, k) => phase + k * spacing);
  let best = 0;
  let bestCost = Infinity;
  for (let phase = 0; phase < spacing; phase += 0.5) {
    let cost = 0;
    for (let k = 0; k < count && cost < bestCost; k++) cost += hazardAt(track, phase + k * spacing);
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      best = phase;
    }
  }
  if (even(best).every((s) => hazardAt(track, s) < HARD)) return even(best);
  // No even phase is clean: find the phase that needs the fewest, smallest
  // nudges (then the lowest soft cost).
  const reach = maxSlotNudge(spacing);
  let bestSlots = even(best);
  let bestScore = Infinity;
  for (let phase = 0; phase < spacing; phase += 0.5) {
    let score = 0;
    const slots = even(phase).map((s) => {
      const d = nearestClean(track, s, reach);
      if (d === null) { score += 1000; return s; }
      score += Math.abs(d) * 4 + hazardAt(track, s + d);
      return s + d;
    });
    if (score < bestScore - 1e-9) {
      bestScore = score;
      bestSlots = slots;
    }
  }
  return bestSlots;
}

/** Lap limit for a pursuit of the chosen race length: the race distance
 * itself, or the laps a timed race is expected to run (at least two). */
export function pursuitLapLimit(laps: number, expectedLaps: number): number {
  if (laps > 0) return Math.max(1, Math.round(laps));
  return Math.max(2, Math.round(expectedLaps));
}

/** A fresh chase: `ids` in start order (slot 0 first). */
export function createPursuit(track: TrackModel, ids: number[], lapLimit: number): PursuitState {
  return {
    order: [...ids],
    start: pursuitStartSlots(track, ids.length),
    setback: ids.map(() => 0),
    spacing: track.length / Math.max(1, ids.length),
    lapLimit,
    lap: 1,
    out: [],
  };
}

export function clonePursuit(p: PursuitState): PursuitState {
  return {
    ...p, order: [...p.order], start: [...p.start], setback: [...p.setback], out: p.out.map((o) => ({ ...o })),
  };
}

/** Where car `k` (order index) stood at lights out: its slot less any
 * jump-start setback. */
function staged(p: PursuitState, k: number): number {
  return p.start[k] - (p.setback[k] ?? 0);
}

export function isOut(p: PursuitState, id: number): boolean {
  return p.out.some((o) => o.id === id);
}

/** Cars still in the chase, in start order. */
export function alive(p: PursuitState): number[] {
  return p.order.filter((id) => !isOut(p, id));
}

/** The car `id` chases: the next car still running round the lap. */
export function targetOf(p: PursuitState, id: number): number {
  const i = p.order.indexOf(id);
  if (i < 0 || isOut(p, id)) return -1;
  const n = p.order.length;
  for (let step = 1; step < n; step++) {
    const other = p.order[(i + step) % n];
    if (!isOut(p, other)) return other;
  }
  return -1;
}

/** The car chasing `id`: the previous car still running round the lap. */
export function chaserOf(p: PursuitState, id: number): number {
  const i = p.order.indexOf(id);
  if (i < 0 || isOut(p, id)) return -1;
  const n = p.order.length;
  for (let step = 1; step < n; step++) {
    const other = p.order[(i - step + n) % n];
    if (!isOut(p, other)) return other;
  }
  return -1;
}

/** Metres from `id` to the car it chases: from where each started plus the
 * distance each has covered (`dist`, per order index), so a pass shows as
 * zero or less. */
export function gapToTarget(p: PursuitState, dist: readonly number[], trackLength: number, id: number): number {
  const t = targetOf(p, id);
  if (t < 0) return Infinity;
  const i = p.order.indexOf(id);
  const j = p.order.indexOf(t);
  const gap = (staged(p, j) + (dist[j] ?? 0)) - (staged(p, i) + (dist[i] ?? 0));
  return j > i ? gap : gap + trackLength;
}

/** Ground `id` has gained on its target since the start, in metres,
 * measured from the slots the two were given (a jump-start setback counts
 * as ground lost, a target's setback as ground gained). */
export function groundGained(p: PursuitState, dist: readonly number[], trackLength: number, id: number): number {
  const t = targetOf(p, id);
  if (t < 0) return 0;
  const i = p.order.indexOf(id);
  const j = p.order.indexOf(t);
  const slotGap = p.start[j] - p.start[i] + (j > i ? 0 : trackLength);
  return slotGap - gapToTarget(p, dist, trackLength, id);
}

/** The speed gaps are turned into seconds with: the car's average pace once
 * it is under way, a typical racing pace before that. */
function refSpeed(p: PursuitState, dist: readonly number[], id: number, clock: number): number {
  const covered = dist[p.order.indexOf(id)] ?? 0;
  return clock > 4 ? Math.max(8, covered / clock) : 28;
}

/** Ranking score: ground gained, less the ground its time penalties are
 * worth at its own pace. */
function score(
  p: PursuitState, dist: readonly number[], trackLength: number, car: CarState | undefined, id: number, clock: number,
): number {
  const penalty = car ? penaltyTime(car) : 0;
  return groundGained(p, dist, trackLength, id) - penalty * refSpeed(p, dist, id, clock);
}

/**
 * Classification order: cars still running ranked by ground gained (the
 * winner first once there is one), then the caught cars, the last one
 * caught highest. Car ids not in the chase are left out.
 */
export function pursuitRanking(
  p: PursuitState, dist: readonly number[], trackLength: number, cars: readonly CarState[], clock: number,
): number[] {
  const byId = new Map(cars.map((c) => [c.id, c]));
  const running = alive(p)
    .map((id) => ({ id, score: score(p, dist, trackLength, byId.get(id), id, clock), index: p.order.indexOf(id) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((r) => r.id);
  if (p.winner !== undefined && running.includes(p.winner)) {
    running.splice(running.indexOf(p.winner), 1);
    running.unshift(p.winner);
  }
  const caught = [...p.out].reverse().map((o) => o.id).filter((id) => p.order.includes(id));
  return [...running, ...caught];
}

/** A car's role in the chase (slow-changing). */
export function carPursuit(p: PursuitState, id: number): CarPursuit {
  const outIndex = p.out.findIndex((o) => o.id === id);
  if (outIndex >= 0) return { target: -1, chaser: -1, out: outIndex + 1 };
  return { target: targetOf(p, id), chaser: chaserOf(p, id) };
}

/** A car's live gap to its target. */
export function carPursuitGap(
  p: PursuitState, dist: readonly number[], trackLength: number, id: number, clock: number, penalty = 0,
): PursuitGap {
  if (isOut(p, id) || targetOf(p, id) < 0) return { gap: 0, time: 0, gained: 0 };
  const gap = Math.max(0, gapToTarget(p, dist, trackLength, id));
  const speed = refSpeed(p, dist, id, clock);
  return { gap, time: gap / speed, gained: groundGained(p, dist, trackLength, id) - penalty * speed };
}

/** True when two in-slot cars overlap sideways enough to touch. */
function sameLane(a: CarState, b: CarState): boolean {
  return !a.deslotted && !b.deslotted && Math.abs(a.lateral - b.lateral) <= PHYSICS.carWidth;
}

export interface PursuitCatch {
  chaser: number;
  caught: number;
}

/**
 * The host's side of the chase: stages the cars, keeps the distance each
 * has covered, spots catches, retires the caught cars and calls the winner.
 * Its state is the session's PursuitState and `dist` the session's
 * pursuitDist, so snapshots carry both.
 */
export class PursuitDirector {
  readonly state: PursuitState;
  /** Metres covered since staging, per order index. */
  readonly dist: number[];
  /** Where each car was last frame, to add up the distance it covers. */
  private lastS = new Map<number, number>();
  /** Late joiners already parked for the rest of this chase. */
  private benched = new Set<number>();

  constructor(state: PursuitState, dist?: readonly number[]) {
    this.state = state;
    this.dist = state.order.map((_, k) => dist?.[k] ?? 0);
  }

  /** Put every car in the chase on its start slot, standing still, and
   * zero the distances. Cars must already be reset (laps, timers…). */
  stage(cars: CarState[], track: TrackModel): void {
    const p = this.state;
    p.order.forEach((id, k) => {
      const car = cars.find((c) => c.id === id);
      this.dist[k] = 0;
      if (!car) return;
      const s = track.wrapS(staged(p, k));
      car.s = s;
      car.prevS = s;
      car.lane = k % track.map.laneCount;
      car.targetLane = car.lane;
      car.laneT = 0;
      car.lateral = track.laneOffset(car.lane);
      car.world = track.pointAt(s, car.lateral);
      car.worldAngle = track.headingAt(s);
      car.speed = 0;
      this.lastS.set(id, s);
    });
    p.lap = 1;
  }

  /** Jump start: move each offender's slot back (towards its chaser, away
   * from its target); returns the metres. Restage the field afterwards. */
  setBack(ids: number[]): number {
    const p = this.state;
    const metres = Math.min(PURSUIT_SETBACK_MAX, p.spacing * PURSUIT_SETBACK_SHARE);
    for (const id of ids) {
      const k = p.order.indexOf(id);
      if (k >= 0) p.setback[k] = (p.setback[k] ?? 0) + metres;
    }
    return metres;
  }

  /** Re-attach after a host migration: distances carry on from here. */
  resume(cars: CarState[]): void {
    for (const car of cars) this.lastS.set(car.id, car.s);
  }

  /** Add up how far every car moved this frame (after contacts). */
  measure(cars: CarState[], track: TrackModel): void {
    const p = this.state;
    let furthest = 0;
    p.order.forEach((id, k) => {
      const car = cars.find((c) => c.id === id);
      if (!car) return;
      const last = this.lastS.get(id) ?? car.s;
      this.dist[k] += track.signedDistance(last, car.s);
      this.lastS.set(id, car.s);
      if (!isOut(p, id)) furthest = Math.max(furthest, this.dist[k]);
    });
    p.lap = Math.max(p.lap, Math.min(p.lapLimit, Math.floor(furthest / track.length) + 1));
    this.furthest = furthest / track.length;
  }

  /** Laps covered by the furthest car still running. */
  private furthest = 0;

  /**
   * One frame of the chase, after the cars moved and contacts were
   * resolved. Returns the catches made this frame; `finished` is true once
   * a winner is known (last car running, or the lap limit).
   */
  update(cars: CarState[], track: TrackModel, time: number, clock: number): { catches: PursuitCatch[]; finished: boolean } {
    const p = this.state;
    const catches: PursuitCatch[] = [];
    if (p.winner !== undefined) return { catches, finished: true };
    this.measure(cars, track);
    const byId = new Map(cars.map((c) => [c.id, c]));
    // A driver who left the room retires from the chase.
    for (const id of p.order) {
      if (!byId.has(id) && !isOut(p, id)) p.out.push({ id, by: -1, lap: p.lap, at: time });
    }
    this.bench(cars);
    for (const id of alive(p)) {
      if (isOut(p, id)) continue;
      const target = targetOf(p, id);
      if (target < 0) continue;
      const chaser = byId.get(id);
      const prey = byId.get(target);
      if (!chaser || !prey || chaser.finished) continue;
      const gap = gapToTarget(p, this.dist, track.length, id);
      const touching = gap <= PHYSICS.carLength + CATCH_SLACK && sameLane(chaser, prey);
      if (gap <= 0 || touching) {
        this.retire(prey, id, time);
        catches.push({ chaser: id, caught: target });
      }
    }
    const left = alive(p);
    if (left.length <= 1) {
      this.finish(cars, left[0], time, false);
      return { catches, finished: true };
    }
    if (this.furthest >= p.lapLimit) {
      this.callIt(cars, track, time, clock);
      return { catches, finished: true };
    }
    return { catches, finished: false };
  }

  /** Someone who joined after the cars were staged has no slot: their car
   * is lifted off the track until the next race. */
  bench(cars: CarState[]): void {
    for (const car of cars) {
      if (this.state.order.includes(car.id) || this.benched.has(car.id)) continue;
      this.benched.add(car.id);
      car.finished = true;
      car.parked = true;
      car.speed = 0;
    }
  }

  /** End the chase now (lap limit, or only robots left): the car that
   * gained the most ground on its target wins. */
  callIt(cars: CarState[], track: TrackModel, time: number, clock: number): void {
    const ranking = pursuitRanking(this.state, this.dist, track.length, cars, clock);
    this.finish(cars, ranking[0], time, true);
  }

  /** A caught car pulls off the racing line onto the verge, then the
   * marshal lifts it away. Call after the cars are stepped each frame. */
  pullOff(cars: CarState[], track: TrackModel): void {
    for (const car of cars) {
      if (!car.finished || car.parked || car.deslotted || car.inPit || !isOut(this.state, car.id)) continue;
      const side = car.lateral >= 0 ? 1 : -1;
      const verge = side * (track.map.width / 2 + 0.4);
      const t = smoothstep(car.finishedFor / PULL_OFF_TIME);
      car.lateral += (verge - car.lateral) * t;
      car.world = track.pointAt(car.s, car.lateral);
    }
  }

  private retire(car: CarState, by: number, time: number): void {
    this.state.out.push({ id: car.id, by, lap: this.state.lap, at: time });
    car.finished = true;
    car.finishTime = time;
    car.finishedFor = 0;
    car.pitRequest = false;
    car.laneWish = 0;
  }

  private finish(cars: CarState[], winner: number | undefined, time: number, timeout: boolean): void {
    const p = this.state;
    if (winner !== undefined) p.winner = winner;
    if (timeout) p.timeout = true;
    for (const id of alive(p)) {
      const car = cars.find((c) => c.id === id);
      if (!car || car.finished) continue;
      car.finished = true;
      car.finishTime = time;
      car.finishedFor = 0;
    }
  }
}

/** Result-row details for the classification. */
export function resultPursuit(
  p: PursuitState, dist: readonly number[], trackLength: number, id: number,
  names: ReadonlyMap<number, string>, car?: CarState, clock = 0,
): NonNullable<ResultRow['pursuit']> {
  const index = p.out.findIndex((o) => o.id === id);
  if (index >= 0) {
    const o = p.out[index];
    return {
      out: index + 1,
      ...(o.by >= 0 ? { by: o.by, byName: names.get(o.by) ?? '' } : {}),
      lap: o.lap,
    };
  }
  return {
    gained: Math.round(score(p, dist, trackLength, car, id, clock) * 10) / 10,
    ...(p.timeout ? { timeout: true } : {}),
  };
}

/** The classification's gap column for a pursuit row. */
export function pursuitResultText(row: Pick<ResultRow, 'position' | 'pursuit'>): string {
  const r = row.pursuit;
  if (!r) return '';
  if (r.out !== undefined) {
    if (r.by === undefined) return 'Retired';
    return `Caught by ${r.byName || 'a rival'}${r.lap ? ` · L${r.lap}` : ''}`;
  }
  if (row.position === 1 && !r.timeout) return 'Last car running';
  const g = r.gained ?? 0;
  return `${g >= 0 ? '+' : '−'}${Math.abs(g).toFixed(1)} m gained`;
}

/** "12.4 m · 0.42 s" for a gap readout. */
export function pursuitGapText(gap: number, time: number): string {
  return `${gap < 100 ? gap.toFixed(1) : Math.round(gap)} m · ${time.toFixed(2)} s`;
}

/** Hooks an integrator can connect (achievements, awards). */
export interface PursuitHooks {
  /** A chaser caught its target. */
  caught?: (chaser: number, caught: number) => void;
  /** The chase is over and `winner` won it. */
  won?: (winner: number) => void;
}

/**
 * Watches snapshots and fires the pursuit hooks once per catch and once per
 * win. Runs on every client (host, guests, party screen), so a guest can
 * credit its own driver without asking the host.
 */
export class PursuitWatcher {
  readonly hooks: PursuitHooks;
  private key = '';
  private seen = 0;
  private won = false;

  constructor(hooks: PursuitHooks = {}) {
    this.hooks = hooks;
  }

  update(snap: Pick<RaceSnapshot, 'session'>): void {
    const p = snap.session.pursuit;
    if (!p || snap.session.type !== 'race') return;
    // A new race (or a restart) starts the count again.
    const key = p.order.join(',');
    if (key !== this.key || p.out.length < this.seen || snap.session.phase === 'countdown') {
      this.key = key;
      this.seen = 0;
      this.won = false;
    }
    while (this.seen < p.out.length) {
      const o = p.out[this.seen++];
      if (o.by >= 0) this.hooks.caught?.(o.by, o.id);
    }
    if (p.winner !== undefined && !this.won) {
      this.won = true;
      this.hooks.won?.(p.winner);
    }
  }
}
