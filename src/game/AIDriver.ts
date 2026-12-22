import {
  clamp, emptyInput, setupFactors, type CarInput, type CarState, type Difficulty, type SessionType,
} from '../core/types';
import { gripAvailable, gripDemand, PHYSICS } from '../physics/CarPhysics';
import type { TrackModel } from '../track/TrackModel';
import { drsZoneAt, PUSH } from './PushToPass';

/** How each difficulty drives. Every number is measured against the real
 * physics, so a change in CarPhysics moves all three levels together. */
export interface AIProfile {
  /** Fraction of the car's available grip the driver plans corners at.
   * The car slides from PHYSICS.slideRatio (1.08); about 1.35 is the fastest
   * way round and 1.5 ends off the slot (scripts/grip-sweep.ts), so a brave
   * driver lives a little past 1. */
  gripUse: number;
  /** Top speed on the straights as a fraction of PHYSICS.maxSpeed. */
  topSpeed: number;
  /** Seconds of lookahead lost to reaction: braking starts this late. */
  reaction: number;
  /** Chance per second of a mistake (a hesitation or an overcooked corner). */
  mistakeRate: number;
  /** Willingness to try a pass, and to block a car attacking from behind. */
  aggression: number;
  /** Lights-out reaction window, in seconds. */
  launch: [number, number];
  /** Spread of per-driver talent around the profile (fraction of pace).
   * Mostly downward: a gifted driver gains only a little over the profile,
   * since Hard already plans corners near the deslot edge. */
  talentSpread: number;
  /** How far a driver's form wanders below its best over a race (fraction
   * of pace), so the same two cars trade speed lap by lap. */
  formSwing: number;
}

export const AI_PROFILES: Record<Difficulty, AIProfile> = {
  easy: {
    gripUse: 0.78, topSpeed: 0.82, reaction: 0.34,
    mistakeRate: 0.05, aggression: 0.15, launch: [0.35, 0.85], talentSpread: 0.08, formSwing: 0.06,
  },
  medium: {
    gripUse: 0.98, topSpeed: 0.93, reaction: 0.2,
    mistakeRate: 0.018, aggression: 0.5, launch: [0.2, 0.5], talentSpread: 0.07, formSwing: 0.05,
  },
  hard: {
    gripUse: 1.2, topSpeed: 1, reaction: 0.08,
    mistakeRate: 0.003, aggression: 0.9, launch: [0.12, 0.26], talentSpread: 0.06, formSwing: 0.035,
  },
};

/** What the pit strategy needs to know about the session; a full
 * SessionState satisfies it. */
export interface AISessionInfo {
  type: SessionType;
  totalLaps: number;
  timeLimit?: number;
  clock?: number;
  consumption?: number;
  /** Joker-lap race: one mandatory stop, no fuel or tyre wear. */
  joker?: boolean;
  /** Push-to-pass race and the boost budget per car (seconds). */
  pushToPass?: 'boost' | 'drs';
  boostBudget?: number;
  /** Pursuit race: chase the car ahead (car.pursuit names it), shake off
   * the one behind; no fuel or tyre wear, so no stops. */
  pursuit?: unknown;
}

/** Push-to-pass: attack a car this close ahead (m), defend from one this
 * close behind, and spend spare boost when the budget is this far ahead of
 * the race distance left. */
const PUSH_ATTACK = 25;
const PUSH_DEFEND = 15;
const PUSH_PACE = 0.7;

/** Planning step along the track, in metres. */
const PLAN_STEP = 1.5;
/** Arc length the planner ever looks ahead, in metres. */
const PLAN_MAX = 220;

/** Deceleration (m/s²) a driver can count on when lifting off at `speed`:
 * the motor brake of a shorted controller plus rolling and air drag. */
function liftDecel(speed: number): number {
  return PHYSICS.coastDrag + PHYSICS.motorBrake + PHYSICS.quadraticDrag * speed * speed;
}

/**
 * Highest speed at which a car with `grip` g available holds the corner at
 * s: demand = v²k/g + |Δk|·v·0.22 (+ a lane change) must stay below grip.
 * Solved as a quadratic in v so the entry-angle term is honoured exactly
 * the way gripDemand charges it.
 */
export function cornerSpeed(track: TrackModel, s: number, grip: number, laneTerm = 0): number {
  const k = Math.abs(track.curvatureAt(s));
  // The entry term looks ahead by speed·0.45 s; probe at a typical corner
  // speed, which is all a planner needs.
  const kAhead = Math.abs(track.curvatureAt(track.wrapS(s + 14)));
  // Banking (see gripDemand): lateral load × cos², gravity helps by sin.
  const bank = track.bankRelief(s);
  const a = k * bank.cos2 / 9.81;
  const b = Math.abs(kAhead - k) * 0.22 + laneTerm;
  const budget = grip + bank.sin;
  if (a < 1e-7) return b > 1e-7 ? budget / b : Infinity;
  return (-b + Math.sqrt(b * b + 4 * a * budget)) / (2 * a);
}

/** A driver: plans its braking from the track ahead, passes at the
 * lane-change points, defends from attacks, and boxes when the race
 * distance calls for it. Difficulty decides how close to the limit it
 * lives, how fast it reacts and how often it makes a mistake. */
export class AIDriver {
  readonly carId: number;
  readonly difficulty: Difficulty;
  readonly profile: AIProfile;
  /** This driver's personal cornering pace around the profile (≈1). */
  private talent: number;
  /** Straight-line pace (≤1): some drivers are quick in corners, others on
   * the straights, so a pass is always on somewhere. */
  private straightPace: number;
  /** Multiplies the profile's reaction time. */
  private reactionScale: number;
  /** Current form (≤1) and where it is drifting to. */
  private form = 1;
  private formTarget = 1;
  private formTimer = 0;
  private mistakeTimer = 0;
  private mistakeKind: 'lift' | 'overcook' = 'lift';
  /** A wanted lane change: the target lane and why. */
  private laneIntent: { lane: number; until: number } | null = null;
  private clock = 0;
  private thinkTimer = 0;
  private lastCars: CarState[] = [];
  /** Seconds left on the current horn blast, and until the next is allowed. */
  private hornTimer = 0;
  private hornCooldown = 3 + Math.random() * 4;
  /** Pit-crew quick-time events: seconds to the next hit, hits this stop. */
  private qteTimer = 0.7;
  /** Joker race: the lap this driver plans to serve its joker on, chosen
   * when the race gets under way (-1 = not chosen yet). */
  private jokerLap = -1;

  /** `neutral` drives the profile exactly as written: no talent spread, no
   * form swings and no mistakes, so the same track always gives the same
   * lap (the medal reference lap, see Medals.ts). */
  constructor(carId: number, difficulty: Difficulty, opts: { neutral?: boolean } = {}) {
    this.carId = carId;
    this.difficulty = difficulty;
    this.profile = opts.neutral
      ? { ...AI_PROFILES[difficulty], mistakeRate: 0, talentSpread: 0, formSwing: 0 }
      : AI_PROFILES[difficulty];
    const spread = this.profile.talentSpread;
    this.talent = 1 + spread * (Math.random() * 1.3 - 1);
    this.straightPace = 1 - Math.random() * spread * 0.7;
    this.reactionScale = 0.9 + Math.random() * 0.6;
    this.form = 1 - Math.random() * this.profile.formSwing;
    this.formTarget = this.form;
    if (opts.neutral) {
      this.talent = 1;
      this.straightPace = 1;
      this.reactionScale = 1;
    }
  }

  /** Form drifts slowly between a driver's best and a bad spell. */
  private updateForm(dt: number): void {
    this.formTimer -= dt;
    if (this.formTimer <= 0) {
      this.formTimer = 4 + Math.random() * 8;
      // Skewed toward good form; now and then a real slump.
      const r = Math.random();
      this.formTarget = 1 - r * r * this.profile.formSwing;
    }
    this.form += (this.formTarget - this.form) * Math.min(1, dt * 0.4);
  }

  /** Lights-out reaction delay for this driver, in seconds. */
  launchDelay(): number {
    const [lo, hi] = this.profile.launch;
    return lo + Math.random() * (hi - lo);
  }

  /** Session facts the pit strategy needs; a full SessionState satisfies it. */
  update(
    car: CarState,
    track: TrackModel,
    cars: CarState[],
    dt: number,
    session?: AISessionInfo,
  ): CarInput {
    const input = emptyInput();
    // Deslotted cars are put back by the marshal automatically.
    if (car.deslotted || car.finished) return input;
    const p = this.profile;
    this.lastCars = cars;
    this.clock += dt;
    this.mistakeTimer -= dt;
    this.hornTimer -= dt;
    this.hornCooldown -= dt;
    this.thinkTimer -= dt;
    this.updateForm(dt);

    if (this.mistakeTimer <= 0 && Math.random() < p.mistakeRate * dt) {
      // Most errors are a lift; now and then a driver dives in too hot.
      this.mistakeKind = Math.random() < 0.35 ? 'overcook' : 'lift';
      this.mistakeTimer = this.mistakeKind === 'lift' ? 0.35 + Math.random() * 0.5 : 1.4;
    }

    // ---- Traffic: who is ahead in our lane, who attacks from behind ----
    const ahead = this.carAhead(car, track, cars);
    // Pursuit: the car ahead is the one to catch — touching it in its lane
    // is the catch, so there is no holding back from its bumper.
    const chasing = !!session?.pursuit && session.type === 'race';
    const prey = chasing && !!ahead && ahead.car.id === car.pursuit?.target;
    if (this.thinkTimer <= 0) {
      this.thinkTimer = 0.15;
      if (chasing) this.decidePursuitLane(car, track, cars);
      else this.decideLane(car, track, cars, ahead);
    }

    // ---- Push-to-pass: whether this driver wants the boost / DRS here ----
    const pushMode = session?.type === 'race' && !car.inPit ? session.pushToPass : undefined;
    const wantPush = !!pushMode && this.wantsPush(car, track, cars, session!, pushMode);
    // Planned with the extra top speed, so the car lifts (and lets go of the
    // boost) where the corner ahead needs it.
    const pushScale = !wantPush ? 1 : pushMode === 'boost' ? 1 + PUSH.boostTopSpeed : 1 + PUSH.drsTopSpeed + 0.04;
    const straightTarget = this.straightTarget(car, pushScale);

    // ---- Speed plan ----
    let target = this.plannedSpeed(car, track, pushScale);
    if (ahead && ahead.gap < 14 && !prey) {
      // Stuck behind a slower car in the same lane: it cannot be passed
      // here, so close up and lean on its bumper gently — a ram above the
      // bash speed only costs both cars grip.
      const push = 2 + p.aggression * 4;
      target = Math.min(target, ahead.car.speed + push + Math.max(0, ahead.gap - 5) * 0.8);
      if (ahead.gap < 7 && this.hornCooldown <= 0 && Math.random() < (0.15 + p.aggression * 0.35) * dt * 4) {
        this.hornTimer = 0.25 + Math.random() * 0.3;
        this.hornCooldown = 6 + Math.random() * 6;
      }
    }
    // Pulling out of the lane while still on the leader's bumper is contact
    // during a lane change (+5 s): drop back a few metres before the marker.
    // A stalled car ahead (driver gone) is not waited for: holding back from
    // a car that never moves would leave this one parked short of the marker
    // for good, so it pushes the wreck along instead.
    const stalled = (ahead?.car.idleFor ?? 0) > PHYSICS.stallTime && (ahead?.car.speed ?? 0) < 6;
    if (this.laneIntent && ahead && !stalled && !prey && ahead.car.lane === car.lane && ahead.car.laneT <= 0) {
      const zone = this.nextZone(car, track);
      const needGap = PHYSICS.carLength + 3;
      if (zone && zone.distance < car.speed * 1.4 + 12 && ahead.gap < needGap + 2) {
        target = Math.min(target, ahead.car.speed - (needGap + 2 - ahead.gap) * 1.6);
      }
    }
    if (this.mistakeTimer > 0 && this.mistakeKind === 'lift') target *= 0.6;

    // ---- Pedals ----
    if (car.speed > target + 0.6) {
      input.throttle = 0;
    } else {
      // Controller voltage sets a free-running speed: hold the target and
      // add a little to accelerate toward it.
      const top = PHYSICS.maxSpeed * setupFactors(car.setup).topSpeed;
      input.throttle = clamp(target / top + (target - car.speed) * 0.12, 0, 1);
    }
    // Last-ditch save when the car is already over the edge.
    const ratio = gripDemand(track, car) / gripAvailable(car);
    if (ratio > Math.max(1.15, p.gripUse * 1.25)) {
      input.throttle = 0;
    }

    input.laneChangeHeld = this.holdLaneChange(car, track);
    input.horn = this.hornTimer > 0;
    // Push only on the power with nothing ahead to brake for: never into a
    // corner, never while held up by the car in front.
    input.boost = wantPush && input.throttle >= 0.6 && target >= straightTarget - 0.5;

    // ---- In the box: the shorter queue, then the crew's quick-time hits ----
    if (car.lane === track.pitLane && car.laneT <= 0 && !car.serviced && car.pitTimer <= 0
        && track.forwardDistance(car.s, track.pitSwitchS) < 12) {
      input.laneChangeHeld = this.firstBoxLineBusy(car, track, cars);
    }
    if (car.pitTimer > 0) {
      this.qteTimer -= dt;
      // A miss replays the event, so the crew keeps going until the host
      // lets the car go.
      if (this.qteTimer <= 0) {
        input.pitQte = this.rollQte();
        this.qteTimer = (input.pitQte >= 2 ? 0.45 : 0.9) + Math.random() * 0.4;
      }
    } else {
      this.qteTimer = 0.6 + Math.random() * 0.4;
    }

    // ---- Pit strategy ----
    const needsService = this.needsService(car, track, session);
    const toEntry = track.forwardDistance(car.s, track.pitEntryS);
    if (!car.inPit) {
      if (needsService && !car.pitRequest && toEntry < 260) input.pitToggle = true;
      // The reason for a stop can disappear again once the finish line is
      // close enough to reach on what is left: take the box call back.
      if (!needsService && car.pitRequest) input.pitToggle = true;
    }
    return input;
  }

  /** True when more cars wait for the first box than for the second. */
  private firstBoxLineBusy(car: CarState, track: TrackModel, cars: CarState[]): boolean {
    let first = 0;
    let second = 0;
    for (const other of cars) {
      if (other.id === car.id || other.deslotted || other.serviced || !other.inPit) continue;
      const ahead = track.forwardDistance(car.s, other.s);
      if (ahead > track.forwardDistance(car.s, track.pitBoxS) + 3) continue;
      if (other.lane === track.pitLane2 || other.targetLane === track.pitLane2) second++;
      else first++;
    }
    return first > 0 && first > second;
  }

  /** The result of one pit-crew quick-time hit (see CarInput.pitQte). */
  private rollQte(): number {
    const [perfect, good] = this.difficulty === 'hard' ? [0.45, 0.45]
      : this.difficulty === 'medium' ? [0.25, 0.5] : [0.1, 0.45];
    const r = Math.random();
    return r < perfect ? 3 : r < perfect + good ? 2 : 1;
  }

  /** Grip (g) this driver plans with right now. */
  private planGrip(car: CarState): number {
    let use = this.profile.gripUse * this.talent * this.form;
    if (this.mistakeTimer > 0 && this.mistakeKind === 'overcook') use *= 1.3;
    return gripAvailable(car) * use;
  }

  /**
   * The fastest speed from which every corner ahead can still be made:
   * for each point within braking range, the corner speed there plus what
   * lifting can scrub off over the distance to it, minus the
   * reaction distance this driver loses before acting.
   */
  plannedSpeed(car: CarState, track: TrackModel, topScale = 1): number {
    const p = this.profile;
    const grip = this.planGrip(car);
    let target = this.straightTarget(car, topScale);
    if (car.inPit) return Math.min(target, PHYSICS.pitSpeed);
    const decel = liftDecel(car.speed) * 0.85;
    const reactDist = car.speed * p.reaction * this.reactionScale;
    const range = Math.min(PLAN_MAX, reactDist + (car.speed * car.speed) / (2 * decel) + 12);
    // A lane change under way, or wanted at a marker in range, loads the
    // tyres sideways too: plan the corner at the branch with that extra.
    const laneLoad = PHYSICS.carWidth / 9 / 9.81 * 0.9 * 1.7;
    const changing = car.laneT > 0.02 && car.laneT < 0.98;
    const changeZone = this.laneIntent ? this.nextZone(car, track) : null;
    for (let d = 0; d <= range; d += PLAN_STEP) {
      const s = track.wrapS(car.s + d);
      let lane = 0;
      if (changing && d < 9) lane = laneLoad;
      if (changeZone && d >= changeZone.distance && d <= changeZone.distance + 10) lane = laneLoad;
      const vc = cornerSpeed(track, s, grip, lane);
      if (!isFinite(vc)) continue;
      const brakeRoom = Math.max(0, d - reactDist);
      const allowed = Math.sqrt(vc * vc + 2 * decel * brakeRoom);
      if (allowed < target) target = allowed;
    }
    return target;
  }

  /** This driver's speed on a long straight (`topScale` for a push). */
  private straightTarget(car: CarState, topScale = 1): number {
    return PHYSICS.maxSpeed * setupFactors(car.setup).topSpeed * this.profile.topSpeed
      * this.straightPace * (1 - (1 - this.form) * 0.5) * topScale;
  }

  /**
   * Push-to-pass intent. DRS: whenever eligible inside a zone. Boost: to
   * attack a car just ahead, to defend from one closing in behind (brave
   * drivers only), and otherwise only while the budget left is ahead of the
   * race distance left, so it lasts to the flag.
   */
  private wantsPush(
    car: CarState, track: TrackModel, cars: CarState[], session: AISessionInfo, mode: 'boost' | 'drs',
  ): boolean {
    if (mode === 'drs') return !!car.drsArmed && !!drsZoneAt(track, car.s);
    const left = car.boostLeft ?? 0;
    if (left <= 0.05) return false;
    let ahead = Infinity;
    let behind: CarState | null = null;
    let behindGap = Infinity;
    for (const other of cars) {
      if (other.id === car.id || other.deslotted || other.inPit || other.finished) continue;
      const fwd = track.forwardDistance(car.s, other.s);
      if (fwd < ahead) ahead = fwd;
      const back = track.forwardDistance(other.s, car.s);
      if (back < behindGap) { behindGap = back; behind = other; }
    }
    if (ahead < PUSH_ATTACK) return true;
    if (behind && behindGap < PUSH_DEFEND && this.profile.aggression > 0.3 && behind.speed > car.speed - 0.5) return true;
    const budget = session.boostBudget ?? left;
    let remaining = 1;
    if (session.totalLaps > 0) {
      remaining = clamp((session.totalLaps - Math.max(0, car.lap - 1)) / session.totalLaps, 0, 1);
    } else if (session.timeLimit && session.timeLimit > 0) {
      remaining = clamp(1 - (session.clock ?? 0) / session.timeLimit, 0, 1);
    }
    return left > budget * remaining * PUSH_PACE;
  }

  /** The nearest car in front of us that is, or soon will be, in our path:
   * anything in our lane or the lane we are switching into, and anything
   * whose own lane change sweeps across our line. */
  private carAhead(car: CarState, track: TrackModel, cars: CarState[]): { car: CarState; gap: number } | null {
    let best: { car: CarState; gap: number } | null = null;
    const span = (c: CarState): [number, number] => {
      const a = track.laneOffset(c.lane);
      const b = c.laneT > 0 ? track.laneOffset(c.targetLane) : a;
      return [Math.min(a, b, c.lateral), Math.max(a, b, c.lateral)];
    };
    const [myLo, myHi] = span(car);
    for (const other of cars) {
      if (other.id === car.id || other.deslotted || other.finished) continue;
      const [lo, hi] = span(other);
      if (lo > myHi + PHYSICS.carWidth * 0.9 || hi < myLo - PHYSICS.carWidth * 0.9) continue;
      const gap = track.forwardDistance(car.s, other.s);
      if (gap > 0 && gap < 40 && (!best || gap < best.gap)) best = { car: other, gap };
    }
    return best;
  }

  private nextZone(car: CarState, track: TrackModel): { distance: number; dir: -1 | 0 | 1; s: number } | null {
    let best: { distance: number; dir: -1 | 0 | 1; s: number } | null = null;
    for (const zone of track.laneChangeZones) {
      const distance = track.forwardDistance(car.s, zone.s);
      if (!best || distance < best.distance) best = { distance, dir: zone.dir, s: zone.s };
    }
    return best;
  }

  /** Would `lane` be clear around the marker when we get there? */
  private laneClearAt(car: CarState, track: TrackModel, cars: CarState[], lane: number, zoneS: number): boolean {
    const lat = track.laneOffset(lane);
    const arrive = track.forwardDistance(car.s, zoneS) / Math.max(5, car.speed);
    for (const other of cars) {
      if (other.id === car.id || other.deslotted || other.finished) continue;
      const inLane = Math.abs(other.lateral - lat) < PHYSICS.carWidth
        || (other.laneT > 0 && other.targetLane === lane);
      if (!inLane) continue;
      // Where that car will be when we reach the marker, relative to it.
      const at = track.signedDistance(zoneS, track.wrapS(other.s + other.speed * arrive));
      // Too close alongside, or closing from behind fast enough to hit us
      // while we are half-way across.
      const behindMargin = PHYSICS.carLength + 2 + Math.max(0, other.speed - car.speed) * 0.6;
      // A slower car ahead in that lane is caught during the branch itself.
      const branchTime = 9 / Math.max(5, car.speed);
      const aheadMargin = PHYSICS.carLength + 3 + Math.max(0, car.speed - other.speed) * branchTime * 1.5;
      if (at > -behindMargin && at < aheadMargin) return false;
    }
    return true;
  }

  /** Pick a lane to be in after the next marker: pass, defend, or stay. */
  private decideLane(
    car: CarState,
    track: TrackModel,
    cars: CarState[],
    ahead: { car: CarState; gap: number } | null,
  ): void {
    if (this.laneIntent && this.clock > this.laneIntent.until) this.laneIntent = null;
    if (car.inPit || car.laneT > 0 || track.isPitLane(car.lane)) { this.laneIntent = null; return; }
    if (this.laneIntent && this.laneIntent.lane === car.lane) this.laneIntent = null;
    const zone = this.nextZone(car, track);
    if (!zone || zone.distance > 160) return;
    const edge = track.roadEdgeLane;
    const options: number[] = [];
    if (zone.dir >= 0 && car.lane < edge) options.push(car.lane + 1);
    if (zone.dir <= 0 && car.lane > 0) options.push(car.lane - 1);
    if (!options.length) { this.laneIntent = null; return; }
    const p = this.profile;

    // Attack: somebody slower in our lane ahead, inside striking distance.
    const myPace = this.plannedSpeed(car, track);
    if (ahead && ahead.gap < 30 + p.aggression * 20 && (ahead.gap < 10 || ahead.car.speed < myPace - 1)) {
      for (const lane of options) {
        if (this.laneClearAt(car, track, cars, lane, zone.s) && Math.random() < 0.5 + p.aggression) {
          this.laneIntent = { lane, until: this.clock + 3 };
          return;
        }
      }
    }

    // Defend: an attacker behind in another lane and closing. Moving in
    // front of it at the marker leaves it stuck behind us again.
    if (p.aggression > 0.3) {
      for (const other of cars) {
        if (other.id === car.id || other.deslotted || other.finished || other.inPit) continue;
        const behind = track.forwardDistance(other.s, car.s);
        if (behind <= 0 || behind > 25) continue;
        if (Math.abs(other.lateral - car.lateral) < PHYSICS.carWidth) continue;
        if (other.speed < car.speed - 1) continue;
        const lane = options.find((l) => Math.abs(track.laneOffset(l) - other.lateral) < PHYSICS.carWidth);
        if (lane === undefined) continue;
        // Never squeeze in when the attacker is already alongside.
        if (behind < PHYSICS.carLength + 6 + Math.max(0, other.speed - car.speed)) continue;
        if (!this.laneClearAt(car, track, cars, lane, zone.s)) continue;
        if (Math.random() < p.aggression * 0.8) {
          this.laneIntent = { lane, until: this.clock + 3 };
          return;
        }
      }
    }

    // Keep an intent only while it stays safe.
    if (this.laneIntent && !this.laneClearAt(car, track, cars, this.laneIntent.lane, zone.s)) {
      this.laneIntent = null;
    }
  }

  /**
   * Pursuit lane choice. Defend first: with the chaser closing in our lane
   * (where touching us would be the catch), move to another lane so it has
   * to drive all the way past. Otherwise chase: within striking distance,
   * commit to the target's lane so closing up to its bumper is enough — or,
   * already alongside and faster, stay out and drive past it.
   */
  private decidePursuitLane(car: CarState, track: TrackModel, cars: CarState[]): void {
    if (this.laneIntent && this.clock > this.laneIntent.until) this.laneIntent = null;
    if (car.inPit || car.laneT > 0 || track.isPitLane(car.lane)) { this.laneIntent = null; return; }
    if (this.laneIntent && this.laneIntent.lane === car.lane) this.laneIntent = null;
    const zone = this.nextZone(car, track);
    if (!zone || zone.distance > 160) return;
    const edge = track.roadEdgeLane;
    const options: number[] = [];
    if (zone.dir >= 0 && car.lane < edge) options.push(car.lane + 1);
    if (zone.dir <= 0 && car.lane > 0) options.push(car.lane - 1);
    if (!options.length) return;
    const p = this.profile;
    const find = (id: number | undefined) => (id === undefined || id < 0 ? undefined : cars.find((c) => c.id === id));
    const laneOf = (c: CarState) => (c.laneT > 0 ? track.laneOffset(c.targetLane) : c.lateral);
    const chaser = find(car.pursuit?.chaser);
    const prey = find(car.pursuit?.target);

    if (chaser && !chaser.deslotted && !chaser.inPit && !chaser.finished) {
      const behind = track.forwardDistance(chaser.s, car.s);
      const inOurLane = Math.abs(laneOf(chaser) - car.lateral) < PHYSICS.carWidth;
      if (inOurLane && behind < 25 + p.aggression * 25 && chaser.speed > car.speed - 1) {
        const lane = options.find((l) => this.laneClearAt(car, track, cars, l, zone.s));
        if (lane !== undefined && Math.random() < 0.4 + p.aggression * 0.6) {
          this.laneIntent = { lane, until: this.clock + 3 };
          return;
        }
      }
    }

    if (prey && !prey.deslotted && !prey.inPit && !prey.finished) {
      const gap = track.forwardDistance(car.s, prey.s);
      if (gap < 40 + p.aggression * 50) {
        const preyLat = laneOf(prey);
        // Lined up behind it already: hold the lane and close up.
        if (Math.abs(car.lateral - preyLat) < PHYSICS.carWidth) { this.laneIntent = null; return; }
        // Alongside and quicker: driving past it is a catch too.
        if (gap < 12 && car.speed > prey.speed + 0.5) return;
        const lane = options.find((l) => Math.abs(track.laneOffset(l) - preyLat) < PHYSICS.carWidth);
        if (lane !== undefined && this.laneClearAt(car, track, cars, lane, zone.s)) {
          // Commit: keep the intent through the marker even if the prey
          // twitches, rather than dithering between the lanes.
          this.laneIntent = { lane, until: this.clock + 5 };
          return;
        }
      }
    }

    if (this.laneIntent && !this.laneClearAt(car, track, cars, this.laneIntent.lane, zone.s)) {
      this.laneIntent = null;
    }
  }

  /** Hold lane change only on the approach to the wanted marker, and only
   * when the corner there leaves grip for the sideways load. */
  private holdLaneChange(car: CarState, track: TrackModel): boolean {
    if (!this.laneIntent) return false;
    const zone = this.nextZone(car, track);
    if (!zone) return false;
    const reach = Math.max(4, car.speed * 0.3 + 3);
    if (zone.distance > reach) return false;
    // Never pull out while touching the car in front — unless it is a
    // stalled car being shoved along: that is the way past it.
    for (const other of this.lastCars) {
      if (other.id === car.id || other.deslotted || other.lane !== car.lane || other.laneT > 0) continue;
      if ((other.idleFor ?? 0) > PHYSICS.stallTime) continue;
      const gap = track.forwardDistance(car.s, other.s);
      if (gap > 0 && gap < PHYSICS.carLength + 3 && car.speed > other.speed - 1) return false;
    }
    // A zone's direction must lead to the lane we want.
    const dir = this.laneIntent.lane > car.lane ? 1 : -1;
    if (zone.dir !== 0 && zone.dir !== dir) return false;
    // At a two-way marker the car alternates directions; only hold when the
    // alternation sends it our way (or the edge forces it).
    if (zone.dir === 0) {
      let next = car.laneDir;
      if ((next === 1 && car.lane === track.roadEdgeLane) || (next === -1 && car.lane === 0)) next = -next as 1 | -1;
      if (next !== dir) return false;
    }
    const laneDemand = car.speed * track.laneDistance(car.lane, this.laneIntent.lane)
      / track.branchLength(car.lane, this.laneIntent.lane) / 9.81 * 0.9;
    const corner = car.speed * car.speed * Math.abs(track.curvatureAt(zone.s)) / 9.81;
    return corner + laneDemand < gripAvailable(car) * Math.max(1, this.profile.gripUse) * 1.1;
  }

  /**
   * True when the car should be boxed: fuel or tyres are past their stop
   * threshold — unless the race can be finished on what is left, in which
   * case there is no reason to stop at all. Without session info (practice,
   * qualifying, tests) the plain thresholds decide.
   */
  private needsService(
    car: CarState,
    track: TrackModel,
    session?: AISessionInfo,
  ): boolean {
    if (session?.joker && session.type === 'race') return this.wantsJoker(car, session);
    // A pursuit has no fuel or tyre wear: a stop only hands the chaser ground.
    if (session?.pursuit && session.type === 'race') return false;
    let needed = car.fuel < 0.3 || car.wear > 0.65;
    const timed = !!session && session.totalLaps === 0 && (session.timeLimit ?? 0) > 0;
    if (session && session.type === 'race' && (session.totalLaps > 0 || timed)) {
      const toLine = track.forwardDistance(car.s, 0) / track.length;
      // Distance still to drive, in laps; the finish line is the lap wrap.
      // A timed race runs until the clock is out plus the lap in progress.
      const pace = car.lastLap > 0 ? car.lastLap : track.length / 36;
      const lapsLeft = timed
        ? Math.max(0, ((session.timeLimit ?? 0) - (session.clock ?? 0)) / pace) + 1
        : Math.max(0, session.totalLaps - car.lap) + toLine;
      const consumption = session.consumption ?? 1;
      const fuelLaps = PHYSICS.fuelLaps / consumption;
      // A tank lasts fuelLaps laps even flat out, so keep a small margin.
      const fuelLasts = car.fuel * fuelLaps > lapsLeft + 0.15;
      // Grip loss only turns heavy well past the stop threshold.
      const tyresLast = car.wear + lapsLeft * PHYSICS.wearPerLap * consumption < 0.8;
      if (needed && fuelLasts && tyresLast) needed = false;
      // A sharp strategist stops once, on the lap that lets one full tank
      // reach the flag, instead of crawling in on fumes and then needing a
      // long refuel anyway. It never stops when the flag is in reach.
      if (!needed && this.profile.aggression > 0.6 && !fuelLasts
          && lapsLeft < fuelLaps * 0.92 && car.fuel < 0.55) {
        needed = true;
      }
    }
    return needed;
  }

  /**
   * Joker-race strategy: each driver picks a lap for its one stop. Drivers
   * starting near the back lean early, to undercut into clean air; the
   * front-runners lean late and hold track position. The host forces the
   * stop on the last chance anyway, so a late plan is never lost.
   */
  private wantsJoker(car: CarState, session: AISessionInfo): boolean {
    if (car.jokerDone) {
      this.jokerLap = -1;
      return false;
    }
    if (car.lap < 1) {
      this.jokerLap = -1;
      return false;
    }
    if (car.pitRequest) return true;
    if (this.jokerLap < 0) {
      const pace = car.lastLap > 0 ? car.lastLap : 20;
      const laps = session.totalLaps > 0 ? session.totalLaps
        : Math.max(2, Math.round((session.timeLimit ?? 0) / pace));
      const field = Math.max(1, this.lastCars.length);
      const back = field > 1 ? (car.position - 1) / (field - 1) : 0.5;
      // 0 = box on lap 1, 1 = box on the last lap; the back of the field
      // skews toward the start, the front toward the end.
      const r = Math.random();
      const bias = back > 0.5 ? r * r : 1 - (1 - r) * (1 - r);
      this.jokerLap = 1 + Math.floor(bias * Math.max(0, laps - 1) + 0.5 * Math.random());
    }
    return car.lap >= this.jokerLap;
  }
}
