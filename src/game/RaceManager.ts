import type {
  CarInput, CarSetup, CarState, CarVisual, Difficulty, GameEvent, PushToPass, RaceLength, RaceSnapshot, ResultRow,
  SessionState, SessionType, SafetyCarState, WeekendStage,
} from '../core/types';
import { clamp, emptyInput, formatTime, wrapAngle } from '../core/types';
import type { Cosmetics } from '../core/Cosmetics';
import { safetyTrain, trainLeader } from './SafetyTrain';
import { boostBudget, DrsDetector } from './PushToPass';
import { SectorTimer } from './Sectors';
import { detectOvertakes, RaceEventLog, type PitGrade, type RaceEventBody } from './RaceEvents';
import {
  carPursuit, carPursuitGap, clonePursuit, createPursuit, pursuitLapLimit, pursuitRanking, PursuitDirector,
  resultPursuit,
} from './Pursuit';

/** Safety-car pace while leading the field, and its faster run in/out.
 * Exported so the guest's own-car prediction steps with the same cap. */
export const SAFETY_PACE = 26;
const SAFETY_RUN = 38;
/** Seconds the safety car leads the queue before it comes in. */
const SAFETY_DURATION = 22;
/** Pickup window: the safety car pulls out of its bay when the leader is this
 * many metres short of it, so it emerges ahead of the leader. */
const PICKUP_MIN = 40;
const PICKUP_MAX = 140;
/** Pull out anyway after this long (the leader is in the pits or stuck). */
const PICKUP_TIMEOUT = 30;
/** Green flag anyway this long after the safety car went in. */
const RESTART_TIMEOUT = 30;

/** Joker-lap race: the service time of the mandatory stop (crew dial hits
 * shorten it as usual), and the time added to a car that takes the flag
 * without having served its joker at all. */
export const JOKER_STOP_TIME = 2.6;
export const JOKER_PENALTY = 15;
import { branchProfile, PIT_BRANCH_LENGTH, type TrackModel } from '../track/TrackModel';
import {
  createCar, gripAvailable, gripDemand, penaltyTime, PHYSICS,
  resolveCarContacts, stepCar, updateDrafting,
  type PhysicsContext,
} from '../physics/CarPhysics';
import type { Vec2 } from '../core/types';

const SESSION_CONFIG: Record<SessionType, { timeLimit: number; laps: number }> = {
  practice: { timeLimit: 75, laps: 0 },
  qualifying: { timeLimit: 100, laps: 0 },
  // Long enough that fuel and tyre wear force at least one pit stop.
  race: { timeLimit: 0, laps: 8 },
};

/**
 * Fuel burn and tyre wear multiplier for a race of `laps` laps: a sprint of
 * up to four laps runs on one tank, and every longer race is tuned so a
 * tank and a set of tyres last a little over half of it — one pit stop,
 * whatever the distance.
 */
export function raceConsumption(laps: number): number {
  if (laps <= 4) return 1;
  return PHYSICS.fuelLaps / (laps * 0.56);
}

/**
 * Joker-lap race: true when the next pit entry ahead of the car is the last
 * one from which it can still reach its box before the chequered flag — the
 * point where an unserved joker is called in automatically. `lapPace` is the
 * car's lap time, used to guess how far a timed race still runs.
 */
export function jokerLastChance(
  track: TrackModel,
  car: Pick<CarState, 's' | 'lap'>,
  session: Pick<SessionState, 'totalLaps' | 'timeLimit' | 'clock'>,
  chequered: boolean,
  lapPace: number,
): boolean {
  if (car.lap < 1) return false;
  const L = track.length;
  const toLine = track.forwardDistance(car.s, 0);
  let remaining: number;
  if (session.totalLaps > 0) {
    remaining = (session.totalLaps - car.lap) * L + toLine;
  } else if (session.timeLimit > 0) {
    // A timed race ends on the first crossing after the clock runs out.
    if (chequered) remaining = toLine;
    else {
      const lapsOnClock = Math.max(0, session.timeLimit - session.clock) / Math.max(1, lapPace);
      remaining = toLine + Math.ceil(Math.max(0, lapsOnClock * L - toLine) / L) * L;
    }
  } else {
    return false;
  }
  const toBox = track.forwardDistance(car.s, track.pitEntryS)
    + track.forwardDistance(track.pitEntryS, track.pitBoxS);
  // The box must come before the flag on this visit, and there must be no
  // later lap on which it would still do so.
  return toBox < remaining && toBox + L >= remaining;
}

/** Laps a timed race is expected to run, for consumption scaling. */
export function expectedLaps(minutes: number, trackLength: number): number {
  // A brisk average pace round a slot-car circuit.
  return (minutes * 60 * 36) / Math.max(50, trackLength);
}

// ---------- F1 race weekend ----------

/** Seconds between each of the five red start lights. */
const LIGHT_INTERVAL = 1.0;
/** After the fifth light, the lights go out after a random hold in this
 * window (F1 regulations: the delay is unpredictable so nobody can time the
 * start). The host picks the value; guests just render the snapshot. */
const LIGHTS_HOLD_MIN = 0.3;
const LIGHTS_HOLD_MAX = 3.0;
/** A staged car above this speed has physically jumped the start (creeping
 * below it gains nothing and stays legal). The punishment is demotion: the
 * field is restaged with the offender at the back of the grid. */
const JUMP_START_SPEED = 0.8;
/** The grid stage starts the race by itself after this many seconds, so one
 * absent driver can never stall the whole weekend. */
const GRID_AUTO_DELAY = 25;
/** In an all-robot race, after the leader takes the flag the stragglers get
 * this long to cross the line before the race is called. Human drivers are
 * always waited for. */
const FINISH_GRACE = 18;
/** With only AI cars left out on the track — every human has finished or
 * left — nobody is still driving for the result, so the race is called
 * after this short grace instead of watching the robots run out the
 * remaining laps. */
const AI_ONLY_GRACE = 5;

/** A pass made this long after the overtaker's lane change still counts
 * as made "at the lane switch". */
const SWITCH_PASS_WINDOW = 4;

/** Authoritative race simulation. The host always owns one of these. */
export class RaceManager {
  readonly track: TrackModel;
  readonly cars: CarState[] = [];
  session: SessionState;
  safety: SafetyCarState;
  events: GameEvent[] = [];
  /** Structured race events (achievements, awards), sent with snapshots. */
  readonly raceLog = new RaceEventLog();
  /** Difficulty of each AI car, for the session results (set by the game). */
  robotLevel: ((carId: number) => Difficulty | undefined) | null = null;
  /** Event-stream bookkeeping: road order last frame, pass cooldowns, lane
   * changes, crew-dial grades of the stop in progress and deslot counts. */
  private prevPositions = new Map<number, number>();
  private overtakeCooldown = new Map<string, number>();
  private laneSwitches = new Map<number, { seq: number; at: number; active: boolean }>();
  private pitGrades = new Map<number, number[]>();
  private prevOffCount = new Map<number, number>();
  private sessionEndSent = false;
  private sessionWeekend = false;
  grid: number[] = [];
  time = 0;

  // ---------- Race weekend state ----------
  /** True while a chained PRACTICE → QUALIFYING → RACE weekend is running. */
  weekendActive = false;
  weekendStage: WeekendStage | null = null;
  /** Car ids that have pressed READY in the current gated stage. */
  readyCarIds: number[] = [];
  /** Simulation time when the grid stage starts the race by itself. */
  private gridAutoAt = 0;
  /** The random lights-out hold chosen for the current race start. */
  private lightsHold = 0;
  /** Car ids in the order they are currently staged on the grid, pole first.
   * Recorded by resetCarsToGrid so a false-start demotion can reorder it. */
  private stagedOrder: number[] = [];
  /** Human drivers who did not ready up before the grid timer ran out: they
   * sit this race out (no car on track) and return for the next session. */
  private benched: CarState[] = [];
  /** Per-AI launch delay after lights out, so robots react like humans. */
  private robotLaunch = new Map<number, number>();
  /** Cars whose lights-out reaction is not measured yet. */
  private reactionPending = new Set<number>();
  /** Simulation time when the last human left the race (finished or
   * disconnected). Negative while any human car is still out on the track;
   * once set, the race is called after AI_ONLY_GRACE. */
  private aiOnlySince = -1;

  /** Per-car statistics of the current session, for the results tabs. */
  private stats = new Map<number, {
    grid?: number; lapPositions: number[]; pitStops: number[]; topSpeed: number; pitSince: number;
  }>();

  /** Timed race: the clock has run out and the flag is out. */
  private chequered = false;
  /** The car that was leading when the clock ran out: it takes the flag on
   * its next crossing. Captured at expiry, because crossing the line changes
   * the ordering and the previous frame's `position` is stale. */
  private chequeredLeaderId = -1;
  private eventId = 0;
  private recentDeslots: number[] = [];
  /** Wall-clock time of the last safety-car deployment, for the re-deploy cooldown. */
  private lastSafetyDeployAt = -Infinity;
  /** Simulation time the safety car started waiting in its bay for the leader. */
  private safetyHoldSince = 0;
  /** Restart: the car leading when the safety car went in, and its lap then.
   * Green flag when it crosses the line. */
  private restartLeader: { id: number; lap: number; at: number } | null = null;
  /** The safety car is optional; automatic reslotting is penalty enough. */
  safetyCarEnabled = false;
  /** Lights-out reaction of each robot, in seconds (set by the AI drivers,
   * so a Hard field launches sharper than an Easy one). */
  robotReaction: ((carId: number) => number | undefined) | null = null;
  /** Race distance used by every race session started from now on. */
  raceLength: RaceLength = { laps: SESSION_CONFIG.race.laps, minutes: 0 };
  /** Time trial: practice runs without a clock limit, fuel or tyre wear. */
  timeTrial = false;
  /** Race format of every race session started from now on. */
  jokerMode = false;
  /** Push-to-pass option of every race session started from now on (never
   * in a time trial). */
  pushToPass: PushToPass = 'off';
  /** Whether a car may knock the one ahead out of the slot from behind. */
  rearKnockOff = false;
  /** Seconds added for each deslot. */
  deslotPenalty = PHYSICS.deslotPenalty;
  /** DRS detection lines: who crossed them when (DRS races). */
  private drs = new DrsDetector();
  /** Sector splits of every car this session (purple / green / yellow). */
  readonly sectors = new SectorTimer();
  /** Pursuit race: every race session started from now on is a chase
   * (takes precedence over the joker format). */
  pursuitMode = false;
  /** Pursuit hooks (host-authoritative): a chaser caught its target, and
   * the chase was won. Clients can use PursuitWatcher on snapshots. */
  onPursuitCaught: ((chaser: number, caught: number) => void) | null = null;
  onPursuitWon: ((winner: number) => void) | null = null;
  /** The running chase, while the session is a pursuit race. */
  private pursuit: PursuitDirector | null = null;

  constructor(track: TrackModel) {
    this.track = track;
    this.session = {
      type: 'practice',
      phase: 'idle',
      countdown: 0,
      clock: 0,
      timeLimit: SESSION_CONFIG.practice.timeLimit,
      totalLaps: 0,
      results: [],
      startTime: 0,
      startLights: 0,
    };
    this.safety = this.parkedSafetyCar();
  }

  private parkedSafetyCar(): SafetyCarState {
    return {
      active: false, s: this.track.safetySpotS, speed: 0, duration: SAFETY_DURATION,
      remaining: 0, reason: '', spotS: this.track.safetySpotS, deploying: false,
      lateral: this.track.safetyOffset, phase: 'parked', enabled: this.safetyCarEnabled,
    };
  }

  setSafetyCarEnabled(enabled: boolean): void {
    this.safetyCarEnabled = enabled;
    this.safety.enabled = enabled;
    if (!enabled && this.safety.phase !== 'parked') {
      this.safety = this.parkedSafetyCar();
      this.emit('Safety car withdrawn', 'info');
    }
  }

  addCar(
    id: number, name: string, colorIndex: number, robot = false, design?: number, setup?: CarSetup,
    cosmetics?: Cosmetics,
  ): CarState {
    // A driver joining a session that is already under way (a guest who
    // opened the invite mid-race) must not be dropped onto the grid in the
    // middle of traffic: they start from their box and merge out of the pit
    // lane like after a stop. Between sessions the grid slot is fine.
    const live = this.session.phase === 'running';
    // Otherwise take the next free grid box (same spacing as the start
    // grid), so a guest joining while the field is staged lines up behind it.
    const slot = this.cars.length;
    const s = live
      ? this.track.pitBoxS
      : this.track.wrapS(this.track.length - 7 - slot * 7.5);
    const lane = live ? this.track.pitLane : slot % this.track.map.laneCount;
    const car = createCar(id, name, colorIndex, this.track, s, lane, robot, design, setup);
    this.armPushToPass(car);
    if (cosmetics) car.cosmetics = { ...cosmetics };
    if (live) {
      // Fresh car, nothing to service: it rolls straight out of the box. Its
      // first start-line crossing opens lap 1, like a grid start, so a late
      // joiner is simply classified laps behind.
      car.serviced = true;
      // A pursuit has no slot left for a late joiner: they watch this
      // chase from the pits and are in the next race.
      if (this.session.pursuit && this.session.type === 'race') this.emit(`${name} joins — in the pits until the next race (the pursuit is under way)`, 'info');
      else if (this.session.type === 'race') this.emit(`${name} joins the race from the pit lane`, 'info');
      else this.emit(`${name} joins the session from the pit lane`, 'info');
    }
    this.cars.push(car);
    if (!this.grid.includes(id)) this.grid.push(id);
    return car;
  }

  /**
   * Host migration: rebuild the authority from the last snapshot the new
   * host received. Cars come back where they were, with their laps, times,
   * fuel and tyres; `mapId` renumbers cars (the new host's own car must be
   * id 0) and `robots` marks the cars an AI now drives.
   */
  restore(snap: RaceSnapshot, mapId: (id: number) => number, robots: Set<number>): void {
    this.cars.length = 0;
    this.benched = [];
    this.grid = [];
    this.session = {
      ...snap.session,
      results: snap.session.results.map((r) => ({ ...r, carId: mapId(r.carId) })),
    };
    const chase = snap.session.pursuit ? clonePursuit(snap.session.pursuit) : null;
    if (chase) {
      chase.order = chase.order.map(mapId);
      chase.out = chase.out.map((o) => ({ ...o, id: mapId(o.id), by: o.by >= 0 ? mapId(o.by) : -1 }));
      if (chase.winner !== undefined) chase.winner = mapId(chase.winner);
      this.session.pursuit = chase;
    }
    this.pursuit = chase ? new PursuitDirector(chase, snap.session.pursuitDist) : null;
    if (this.pursuit) this.session.pursuitDist = this.pursuit.dist;
    else delete this.session.pursuitDist;
    this.time = snap.t;
    for (const v of snap.cars) {
      if (v.ghost) continue;
      const id = mapId(v.id);
      const car = createCar(id, v.name, v.colorIndex, this.track, v.s, v.lane, robots.has(id), v.design, v.setup);
      car.s = this.track.wrapS(v.s);
      car.prevS = car.s;
      car.speed = v.speed;
      car.lateral = v.lateral;
      car.inPit = v.inPit;
      car.lap = v.lap;
      car.position = v.position;
      car.bestLap = v.bestLap;
      car.lastLap = v.lastLap;
      car.laps = [...v.laps];
      car.fuel = v.fuel;
      car.wear = v.wear;
      car.finished = v.finished;
      car.pitRequest = v.pitRequest;
      car.pitTimer = v.pitTimer;
      car.jokerDone = !!v.jokerDone;
      if (v.cosmetics) car.cosmetics = { ...v.cosmetics };
      if (v.tyreTemp !== undefined) car.tyreTemp = v.tyreTemp;
      if (v.boostLeft !== undefined) car.boostLeft = v.boostLeft;
      if (v.drsArmed) car.drsArmed = true;
      car.lapStartTime = this.time;
      this.sectors.restore(id, v.sectors, snap.session.bestSectors);
      if (v.penalties > 0) car.penalties = [{ seconds: v.penalties, reason: 'carried over', lap: v.lap }];
      this.cars.push(car);
    }
    this.grid = snap.grid.map(mapId).filter((id) => this.cars.some((c) => c.id === id));
    for (const car of this.cars) if (!this.grid.includes(car.id)) this.grid.push(car.id);
    this.safety = { ...snap.safety };
    this.safetyCarEnabled = snap.safety.enabled;
    this.weekendActive = snap.weekend.active;
    this.weekendStage = snap.weekend.stage;
    this.readyCarIds = snap.weekend.readyCarIds.map(mapId);
    this.pursuit?.resume(this.cars);
    this.events = [];
    this.emit('The room changed hands — the race goes on', 'info');
  }

  /** Take a car out of the session altogether (a guest who left). */
  removeCar(id: number): void {
    const index = this.cars.findIndex((c) => c.id === id);
    if (index >= 0) this.cars.splice(index, 1);
    this.benched = this.benched.filter((c) => c.id !== id);
    this.readyCarIds = this.readyCarIds.filter((c) => c !== id);
    this.grid = this.grid.filter((c) => c !== id);
  }

  /** Drivers sitting out the current session (missed the READY call). */
  get benchedCarIds(): number[] {
    return this.benched.map((c) => c.id);
  }

  getCar(id: number): CarState | undefined {
    return this.cars.find((c) => c.id === id);
  }

  startSession(type: SessionType, sitOut: number[] = []): void {
    const cfg = SESSION_CONFIG[type];
    this.stats.clear();
    this.sectors.reset();
    // Everyone who sat out the previous session is back for this one, unless
    // they are being benched again right now.
    for (const car of this.benched) if (!this.getCar(car.id)) this.cars.push(car);
    this.benched = [];
    for (const id of sitOut) {
      const index = this.cars.findIndex((c) => c.id === id);
      if (index >= 0) this.benched.push(...this.cars.splice(index, 1));
    }
    // A race start is the full F1 procedure: five red lights at one-second
    // intervals, then lights out after a random hold. Practice and qualifying
    // keep the short plain countdown.
    this.lightsHold = type === 'race'
      ? LIGHTS_HOLD_MIN + Math.random() * (LIGHTS_HOLD_MAX - LIGHTS_HOLD_MIN)
      : 0;
    const countdown = type === 'race' ? LIGHT_INTERVAL * 4 + this.lightsHold : 3.2;
    const timed = type === 'race' && this.raceLength.minutes > 0;
    const trial = this.timeTrial && type === 'practice';
    const laps = type === 'race' ? (timed ? 0 : Math.max(1, Math.round(this.raceLength.laps))) : cfg.laps;
    const push = type === 'race' && !this.timeTrial && this.pushToPass !== 'off' ? this.pushToPass : null;
    // A pursuit runs to its own lap limit (the chosen distance), with no
    // fuel or tyre wear and no chequered flag of the usual kind.
    const chase = type === 'race' && this.pursuitMode;
    this.session = {
      type,
      phase: 'countdown',
      countdown,
      clock: 0,
      timeLimit: chase ? 0 : timed ? this.raceLength.minutes * 60 : trial ? 0 : cfg.timeLimit,
      totalLaps: chase ? 0 : laps,
      results: [],
      startTime: 0,
      startLights: 0,
      consumption: trial ? 0 : type !== 'race' ? 1
        : this.jokerMode || chase ? 0
        : raceConsumption(timed ? expectedLaps(this.raceLength.minutes, this.track.length) : laps),
      ...(type === 'race' && this.jokerMode && !chase ? { joker: true } : {}),
      ...(push ? {
        pushToPass: push,
        boostBudget: boostBudget(timed ? expectedLaps(this.raceLength.minutes, this.track.length) : laps),
      } : {}),
    };
    this.drs.reset();
    this.pursuit = null;
    this.safety = this.parkedSafetyCar();
    this.recentDeslots = [];
    this.lastSafetyDeployAt = -Infinity;
    this.restartLeader = null;
    this.events = [];
    this.eventId = 0;
    this.robotLaunch.clear();
    this.aiOnlySince = -1;
    this.chequered = false;
    this.chequeredLeaderId = -1;
    this.prevPositions.clear();
    this.overtakeCooldown.clear();
    this.laneSwitches.clear();
    this.pitGrades.clear();
    this.prevOffCount.clear();
    this.sessionEndSent = false;
    this.sessionWeekend = this.weekendActive;

    // The race grid comes from qualifying; everyone else (late joiners, cars
    // missing from a stale grid) still gets a slot at the back.
    const order = type === 'race' && this.grid.length
      ? [
        ...this.grid.filter((id) => this.getCar(id)),
        ...this.cars.filter((c) => !this.grid.includes(c.id)).map((c) => c.id),
      ]
      : this.cars.map((c) => c.id);
    this.resetCarsToGrid(order);
    for (const car of this.cars) this.armPushToPass(car);

    if (chase) {
      // The cars start spread evenly round the lap, in grid order.
      const limit = pursuitLapLimit(
        this.raceLength.minutes > 0 ? 0 : this.raceLength.laps,
        expectedLaps(this.raceLength.minutes, this.track.length),
      );
      this.session.pursuit = createPursuit(this.track, order.filter((id) => this.getCar(id)), limit);
      this.pursuit = new PursuitDirector(this.session.pursuit);
      this.session.pursuitDist = this.pursuit.dist;
      this.pursuit.stage(this.cars, this.track);
      this.refreshPursuitViews();
    }

    this.updatePositions();
    this.emit(chase
      ? `PURSUIT starting — ${this.cars.length} cars spread round the lap, ${this.session.pursuit!.lapLimit} laps to catch`
      : `${type.toUpperCase()} starting — grid set`, 'info');
    this.pushEvent({
      type: 'sessionStart', session: type, circuit: this.track.map.id, totalLaps: laps,
      timed: this.session.timeLimit > 0 && laps === 0, weekend: this.weekendActive,
    });
  }

  /** Add a structured race event (also used by features layered on top:
   * medals, pursuit, push-to-pass). */
  pushEvent(body: RaceEventBody): void {
    this.raceLog.push(body, this.time);
  }

  /** Stage every car on the starting grid: pole ahead, staggered per row. */
  private resetCarsToGrid(order: number[]): void {
    this.stagedOrder = [...order];
    order.forEach((id, index) => {
      const car = this.getCar(id);
      if (!car) return;
      const gridS = this.track.wrapS(this.track.length - 7 - index * 7.5);
      car.s = gridS;
      car.prevS = gridS;
      car.speed = 0;
      car.lane = index % this.track.map.laneCount;
      car.targetLane = car.lane;
      car.laneT = 0;
      car.laneCooldown = 0;
      car.laneWish = 0;
      car.laneDir = 1;
      car.mergeCooldown = 0;
      car.recoverGrace = 0;
      car.lateral = this.track.laneOffset(car.lane);
      car.inPit = false;
      car.deslotted = false;
      car.world = this.track.pointAt(gridS, car.lateral);
      car.worldVel = { x: 0, z: 0 };
      car.worldAngle = this.track.headingAt(gridS);
      car.spin = 0;
      car.lap = 0;
      car.lapStartTime = 0;
      car.lastLap = 0;
      car.bestLap = 0;
      car.laps = [];
      car.wear = 0;
      car.gripPenalty = 0;
      car.slide = 0;
      car.draft = 0;
      car.tandem = 0;
      car.deslotTime = 0;
      car.offCount = 0;
      car.fuel = 1;
      car.pitRequest = false;
      car.pitTimer = 0;
      car.pitJobs = 0;
      car.serviced = false;
      car.jokerDone = false;
      car.fuelWarned = false;
      car.totalTime = 0;
      car.penalties = [];
      car.finished = false;
      car.finishTime = 0;
      car.finishedFor = 0;
      car.parked = false;
      car.laneLatch = false;
      car.position = index + 1;
      car.contactCooldown = 0;
      car.jumpStart = false;
      car.inPit = false;
      delete car.pursuit;
      delete car.pursuitGap;
    });
  }

  /** Give a car its push-to-pass state for the session: a full boost
   * budget in a boost race, no DRS eligibility, nothing active. */
  private armPushToPass(car: CarState): void {
    delete car.push;
    car.drsArmed = false;
    if (this.session.pushToPass === 'boost') car.boostLeft = this.session.boostBudget ?? 0;
    else delete car.boostLeft;
  }

  /** Punish a false start: restage the whole field on its boxes with the
   * offenders moved behind everyone else. The countdown keeps running; the
   * qualifying grid is left untouched so a race restart stages the original
   * order again. */
  private demoteToGridRear(jumpers: CarState[]): void {
    // Remember who was already flagged — resetCarsToGrid clears the flag on
    // every car it stages, and a demoted driver must stay locked out.
    const flagged = this.cars.filter((c) => c.jumpStart).map((c) => c.id);
    const demoted = new Set(jumpers.map((c) => c.id));
    const order = [
      ...this.stagedOrder.filter((id) => !demoted.has(id)),
      ...jumpers.map((c) => c.id),
    ];
    this.resetCarsToGrid(order);
    for (const id of flagged) {
      const car = this.getCar(id);
      if (car) car.jumpStart = true;
    }
    for (const car of jumpers) {
      this.emit(`${car.name}: jump start — sent to the back of the grid`, 'penalty');
    }
  }

  /** Pursuit false start: restage the field in its slots with each
   * offender set back towards its chaser — ground it has to make up on its
   * target, and ground its chaser no longer has to. */
  private setBackPursuit(jumpers: CarState[]): void {
    const chase = this.pursuit!;
    const flagged = this.cars.filter((c) => c.jumpStart).map((c) => c.id);
    const metres = chase.setBack(jumpers.map((c) => c.id));
    this.resetCarsToGrid(this.stagedOrder);
    chase.stage(this.cars, this.track);
    this.refreshPursuitViews();
    for (const id of flagged) {
      const car = this.getCar(id);
      if (car) car.jumpStart = true;
    }
    for (const car of jumpers) {
      this.emit(`${car.name}: jump start — set back ${Math.round(metres)} m towards the chaser`, 'penalty');
    }
  }

  /** One frame of the chase: distances, catches and the live view of it
   * on every car. */
  private updatePursuit(running: boolean): void {
    const chase = this.pursuit!;
    if (running) {
      const { catches } = chase.update(this.cars, this.track, this.time, this.session.clock);
      for (const c of catches) {
        const chaser = this.getCar(c.chaser);
        const caught = this.getCar(c.caught);
        const left = chase.state.order.length - chase.state.out.length;
        this.emit(`CAUGHT! ${chaser?.name ?? 'A rival'} catches ${caught?.name ?? 'a rival'} — ${caught?.name ?? 'they'} ${left > 1 ? `is out, ${left} left` : 'is out'}`, 'warn');
        this.onPursuitCaught?.(c.chaser, c.caught);
        const count = chase.state.out.filter((o) => o.by === c.chaser).length;
        this.pushEvent({ type: 'pursuitCatch', carId: c.chaser, caughtId: c.caught, count });
      }
      chase.pullOff(this.cars, this.track);
    } else {
      chase.bench(this.cars);
      chase.measure(this.cars, this.track);
    }
    this.refreshPursuitViews();
  }

  /** Every car's role in the chase and its live gap, for its visual. */
  private refreshPursuitViews(): void {
    const chase = this.pursuit;
    if (!chase) return;
    for (const car of this.cars) {
      if (!chase.state.order.includes(car.id)) {
        delete car.pursuit;
        delete car.pursuitGap;
        continue;
      }
      car.pursuit = carPursuit(chase.state, car.id);
      car.pursuitGap = carPursuitGap(chase.state, chase.dist, this.track.length, car.id, this.session.clock, penaltyTime(car));
    }
  }

  /** Pursuit: the race is over once a winner is known — or, with only
   * robots left on track, called on ground gained. */
  private checkPursuitEnd(): void {
    const chase = this.pursuit;
    if (!chase) return;
    const humansRacing = this.cars.some((c) => !c.robot && !c.finished);
    const hasHumans = this.cars.some((c) => !c.robot);
    if (hasHumans && !humansRacing && chase.state.winner === undefined) {
      if (this.aiOnlySince < 0) this.aiOnlySince = this.time;
      if (this.time - this.aiOnlySince > AI_ONLY_GRACE) {
        this.emit('Only AI cars left in the chase — the race is called on ground gained', 'info');
        chase.callIt(this.cars, this.track, this.time, this.session.clock);
      }
    } else {
      this.aiOnlySince = -1;
    }
    const winner = chase.state.winner;
    if (winner === undefined) return;
    this.session.phase = 'finished';
    this.updatePositions();
    this.buildResults();
    if (this.weekendActive) {
      this.weekendStage = 'done';
      this.weekendActive = false;
    }
    const name = this.getCar(winner)?.name ?? 'The last car';
    this.emit(chase.state.timeout
      ? `Lap limit — nobody caught. ${name} gained the most ground and wins the pursuit!`
      : `${name} wins the pursuit — last car running!`, 'good');
    this.emit('Race complete!', 'good');
    this.onPursuitWon?.(winner);
    this.pushEvent({ type: 'pursuitWin', carId: winner });
  }

  // ---------- Race weekend (practice → qualifying → race) ----------

  /** Start a chained F1-style weekend: practice (ready-gated), qualifying,
   * then the race from the qualifying grid. */
  startWeekend(): void {
    this.weekendActive = true;
    this.weekendStage = 'practice';
    this.readyCarIds = [];
    this.startSession('practice');
    this.emit('RACE WEEKEND — practice: press READY when you are set', 'info');
  }

  cancelWeekend(): void {
    this.weekendActive = false;
    this.weekendStage = null;
    this.readyCarIds = [];
  }

  /** A driver toggles READY in the practice or grid stage. When every human
   * is ready, the weekend advances on its own. */
  setReady(carId: number, ready: boolean): void {
    if (!this.weekendActive) return;
    if (this.weekendStage !== 'practice' && this.weekendStage !== 'grid') return;
    const car = this.getCar(carId);
    if (!car || car.robot) return;
    const was = this.readyCarIds.includes(carId);
    if (ready === was) return;
    if (ready) this.readyCarIds.push(carId);
    else this.readyCarIds = this.readyCarIds.filter((id) => id !== carId);
    this.emit(ready ? `${car.name} is ready` : `${car.name} is no longer ready`, 'info');
    if (ready && this.allHumansReady()) this.advanceWeekend();
  }

  private allHumansReady(): boolean {
    const humans = this.cars.filter((c) => !c.robot);
    return humans.length > 0 && humans.every((c) => this.readyCarIds.includes(c.id));
  }

  private advanceWeekend(): void {
    const stage = this.weekendStage;
    this.readyCarIds = [];
    if (stage === 'practice') {
      this.weekendStage = 'qualifying';
      this.emit('All drivers ready — QUALIFYING', 'good');
      this.startSession('qualifying');
    } else if (stage === 'grid') {
      this.weekendStage = 'race';
      this.emit('All drivers ready — forming the grid for the RACE', 'good');
      this.startSession('race');
    }
  }

  /** The grid timer ran out. Only drivers who pressed READY take the start:
   * anyone who did not is benched for this race (their car leaves the grid)
   * and is back for the next session. If nobody at all is ready, the timer
   * simply starts again — a race with no willing driver never starts. */
  private gridTimeUp(): void {
    const humans = this.cars.filter((c) => !c.robot);
    const ready = humans.filter((c) => this.readyCarIds.includes(c.id));
    if (humans.length > 0 && ready.length === 0) {
      this.gridAutoAt = this.time + GRID_AUTO_DELAY;
      this.emit('Nobody is ready — the grid waits for a driver to press READY', 'warn');
      return;
    }
    const sitOut = humans.filter((c) => !this.readyCarIds.includes(c.id));
    this.readyCarIds = [];
    this.weekendStage = 'race';
    this.emit('Grid time is up — lights on!', 'info');
    this.startSession('race', sitOut.map((c) => c.id));
    for (const car of sitOut) {
      this.emit(`${car.name} did not ready up — sitting this race out`, 'warn');
    }
  }

  /** Qualifying is over: publish the results, stage the field on its grid
   * boxes and wait for everyone to ready up (or the auto timer). */
  private enterGridStage(): void {
    this.buildResults();
    this.weekendStage = 'grid';
    this.readyCarIds = [];
    this.session.phase = 'finished';
    this.gridAutoAt = this.time + GRID_AUTO_DELAY;
    this.resetCarsToGrid(this.grid.length ? this.grid : this.cars.map((c) => c.id));
    this.emit('Qualifying complete — the grid is set. Ready up for the race!', 'good');
  }

  /** Host shortcut: skip the current weekend stage, or finish a session. */
  skipSession(): void {
    if (this.weekendActive) {
      if (this.weekendStage === 'practice') {
        this.readyCarIds = [];
        this.weekendStage = 'qualifying';
        this.emit('Practice skipped — straight into QUALIFYING', 'info');
        this.startSession('qualifying');
        return;
      }
      if (this.weekendStage === 'qualifying') {
        this.emit('Qualifying skipped', 'info');
        this.enterGridStage();
        return;
      }
      if (this.weekendStage === 'grid') {
        this.readyCarIds = [];
        this.weekendStage = 'race';
        this.emit('Grid time skipped — lights on!', 'info');
        this.startSession('race');
        return;
      }
    }
    if (this.session.phase === 'idle') return;
    this.session.phase = 'finished';
    // Always publish a classification, otherwise the results modal is empty.
    this.buildResults();
  }

  triggerSafetyCar(reason = 'Incident on track'): void {
    if (!this.safetyCarEnabled) return;
    // A safety-car train would bunch a pursuit up into one long catch.
    if (this.session.pursuit && this.session.type === 'race') return;
    if (this.safety.active || this.session.phase !== 'running') return;
    // Remember the deployment time in simulation time. Scanning `events` for
    // the old deployment message cannot work: events are pruned quickly.
    this.lastSafetyDeployAt = this.time;
    // A safety car still returning to its lane just turns back out.
    if (this.safety.phase === 'parked') {
      // It waits in its bay until the leader comes by, then pulls out just
      // ahead of it; until then the whole field runs on delta time.
      this.safety.s = this.track.safetySpotS;
      this.safety.lateral = this.track.safetyOffset;
      this.safety.speed = 0;
      this.safety.phase = 'deploying';
      this.safety.deploying = true;
      this.safety.hold = true;
      this.safetyHoldSince = this.time;
    } else {
      this.safety.phase = 'pacing';
      this.safety.hold = false;
    }
    this.safety.restart = false;
    this.restartLeader = null;
    this.safety.active = true;
    this.safety.remaining = this.safety.duration;
    this.safety.reason = reason;
    this.emit(`SAFETY CAR DEPLOYED — ${reason}. Slow to delta, no overtaking`, 'warn');
  }

  /** Drive the safety car: out of its own lane, pace the field, then home. */
  private updateSafetyCar(dt: number): void {
    const sc = this.safety;
    const track = this.track;
    if (sc.phase === 'parked') return;
    const lane0 = track.laneOffset(0);
    if (sc.hold) {
      // Pickup: pull out once the leader is close enough behind the bay that
      // the safety car comes out ahead of it (or after a lap of waiting).
      const leader = trainLeader(this.cars, track.length);
      const behind = leader ? track.forwardDistance(leader.s, track.safetySpotS) : 0;
      const ready = !leader || (behind >= PICKUP_MIN && behind <= PICKUP_MAX);
      if (!ready && this.time - this.safetyHoldSince < PICKUP_TIMEOUT) return;
      sc.hold = false;
      this.emit(`Safety car out — ${leader ? `picking up ${leader.name}` : 'leading the field'}`, 'info');
    }
    const target = sc.phase === 'pacing' ? SAFETY_PACE : SAFETY_RUN;
    sc.speed += Math.sign(target - sc.speed) * Math.min(Math.abs(target - sc.speed), 22 * dt);
    if (sc.phase === 'returning') {
      // Pull into the safety lane and stop at the bay.
      const toSpot = track.forwardDistance(sc.s, track.safetySpotS);
      if (track.inSafetyLane(sc.s) && toSpot < 40) {
        sc.speed = Math.min(sc.speed, Math.sqrt(2 * 12 * Math.max(0, toSpot)) + 0.3);
      }
    }
    const prev = sc.s;
    sc.s = track.wrapS(sc.s + sc.speed * dt);

    if (sc.phase === 'deploying') {
      sc.lateral = track.inSafetyLane(sc.s) && track.forwardDistance(track.safetySpotS, sc.s) < track.length / 2
        ? track.safetyLaneLateral(sc.s)
        : lane0;
      if (!track.inSafetyLane(sc.s)) {
        sc.phase = 'pacing';
        sc.deploying = false;
        sc.lateral = lane0;
      }
    } else if (sc.phase === 'pacing') {
      sc.lateral = lane0;
      sc.remaining -= dt;
      if (sc.remaining <= 0) {
        // The queue holds behind the leader until it crosses the line.
        sc.deploying = false;
        sc.phase = 'returning';
        sc.restart = true;
        const leader = trainLeader(this.cars, track.length);
        this.restartLeader = leader ? { id: leader.id, lap: leader.lap, at: this.time } : null;
        if (!leader) this.greenFlag();
        else this.emit('Safety car in this lap — hold position until the line', 'info');
      }
    } else if (sc.phase === 'returning') {
      if (track.inSafetyLane(sc.s)) {
        const into = track.forwardDistance(track.safetyLaneStartS, sc.s);
        sc.lateral = into < PIT_BRANCH_LENGTH
          ? lane0 + (track.safetyOffset - lane0) * branchProfile(into / PIT_BRANCH_LENGTH)
          : track.safetyOffset;
        const toSpot = track.forwardDistance(sc.s, track.safetySpotS);
        const passed = track.forwardDistance(prev, track.safetySpotS) < sc.speed * dt + 1e-6;
        if (toSpot < 0.5 || passed) {
          this.safety = this.parkedSafetyCar();
          this.safety.duration = sc.duration;
          // Back in its bay before the leader reached the line: the restart
          // is still on.
          if (sc.restart) {
            this.safety.active = true;
            this.safety.restart = true;
            this.safety.reason = sc.reason;
          }
        }
      } else {
        sc.lateral = lane0;
      }
    }
  }

  /** Put the safety-car train's limits on the cars (or lift them). */
  private applySafetyTrain(): void {
    const slots = this.session.phase === 'running' ? safetyTrain(this.track, this.cars, this.safety) : new Map();
    for (const car of this.cars) {
      const slot = slots.get(car.id);
      if (slot) {
        car.scLimit = slot.limit;
        car.scRole = slot.role;
        car.scPlace = slot.place;
      } else if (car.scLimit !== undefined) {
        delete car.scLimit;
        delete car.scRole;
        delete car.scPlace;
      }
    }
  }

  /** Restart: green flag once the leader crosses the line. */
  private checkRestart(): void {
    if (!this.safety.restart) return;
    const r = this.restartLeader;
    const car = r ? this.getCar(r.id) : undefined;
    // A leader that never gets there (stopped, deslotted) cannot hold the
    // whole field forever.
    if (!r || !car || car.finished || car.parked || car.lap > r.lap || this.time - r.at > RESTART_TIMEOUT) {
      this.greenFlag();
    }
  }

  private greenFlag(): void {
    this.restartLeader = null;
    this.safety.restart = false;
    this.safety.active = false;
    // The re-deploy cooldown runs from the restart, not the call.
    this.lastSafetyDeployAt = this.time;
    this.emit('GREEN FLAG — racing resumes', 'good');
  }

  update(dt: number, inputs: Map<number, CarInput>): void {
    this.time += dt;

    // The race countdown is the F1 start procedure: lights come on while the
    // cars are already live on the controller, so a driver *can* jump the
    // start — and is sent to the back of the grid for it.
    const raceCountdown = this.session.phase === 'countdown' && this.session.type === 'race';

    if (this.session.phase === 'countdown') {
      this.session.countdown -= dt;
      if (this.session.type === 'race') {
        const total = LIGHT_INTERVAL * 4 + this.lightsHold;
        const elapsed = total - Math.max(0, this.session.countdown);
        this.session.startLights = Math.min(5, Math.floor(elapsed / LIGHT_INTERVAL) + 1);
      }
      if (this.session.countdown <= 0) {
        this.session.countdown = 0;
        this.session.phase = 'running';
        this.session.startLights = 0;
        this.session.startTime = this.time;
        if (this.session.type === 'race') {
          // The grid as it stands at lights out (after any jump-start demotion).
          this.stagedOrder.forEach((id, i) => { this.statsOf(id).grid = i + 1; });
          // Robots launch with a small human-like reaction time.
          this.session.reactions = [];
          this.reactionPending.clear();
          for (const car of this.cars) {
            if (car.robot) this.robotLaunch.set(car.id, this.robotReaction?.(car.id) ?? 0.1 + Math.random() * 0.5);
            if (!car.deslotted) this.reactionPending.add(car.id);
          }
        }
        this.emit(this.session.type === 'race' ? 'LIGHTS OUT — GO GO GO!' : 'Session underway', 'good');
      }
    }

    const running = this.session.phase === 'running';

    if (running) {
      this.session.clock += dt;
      this.updateSafetyCar(dt);
    }
    this.applySafetyTrain();

    const ctx: PhysicsContext = {
      track: this.track,
      cars: this.cars,
      canDrive: running || raceCountdown,
      safetyActive: this.safety.active,
      safetySpeed: SAFETY_PACE,
      consumption: this.session.consumption ?? 1,
      ...(this.session.joker ? { pitStopTime: JOKER_STOP_TIME } : {}),
      ...(running && this.session.pushToPass ? { pushToPass: this.session.pushToPass } : {}),
      rearKnockOff: this.rearKnockOff,
      deslotPenalty: this.deslotPenalty,
      addPenalty: (car, seconds, reason) => this.addPenalty(car, seconds, reason),
      emit: (text, kind) => this.emit(text, kind),
      random: Math.random,
      onContact: (trailer, leader, atFault) => {
        if (running) this.pushEvent({ type: 'contact', carId: trailer.id, otherId: leader.id, atFault: atFault?.id ?? null });
      },
    };

    const jumpers: CarState[] = [];
    // Slipstream is judged from where the cars stand before anyone moves,
    // so the order cars are stepped in never decides who gets a tow.
    updateDrafting(this.cars, ctx, dt);

    for (const car of this.cars) {
      const wasDeslotted = car.deslotted;
      let input = inputs.get(car.id) ?? emptyInput();
      // The horn is cosmetic and works at any time — even on a dead throttle.
      car.horn = !!input.horn;
      // Robots wait for lights out like every professional; so does a driver
      // who has already been demoted for jumping the start — the throttle is
      // dead until the lights go out, so flooring it again changes nothing.
      const launchLeft = this.robotLaunch.get(car.id) ?? 0;
      if (launchLeft > 0) {
        this.robotLaunch.set(car.id, Math.max(0, launchLeft - dt));
        input = emptyInput();
      } else if (raceCountdown && (car.robot || car.jumpStart)) {
        input = emptyInput();
      }
      if (running) this.measureReaction(car, input);
      if (input.pitQte && car.pitTimer > 0) {
        const grades = this.pitGrades.get(car.id) ?? [];
        grades.push(input.pitQte);
        this.pitGrades.set(car.id, grades);
      }
      stepCar(car, input, dt, ctx);
      this.trackLaneSwitch(car);
      if (running && this.session.joker) this.updateJoker(car);

      // False start: the car moved before the lights went out.
      if (raceCountdown && !car.robot && !car.jumpStart && car.speed > JUMP_START_SPEED) {
        car.jumpStart = true;
        jumpers.push(car);
      }

      if (running && !wasDeslotted && car.deslotted) {
        this.recentDeslots.push(this.time);
        this.recentDeslots = this.recentDeslots.filter((t) => this.time - t < 6);
        const coolingDown = this.time - this.lastSafetyDeployAt < 24;
        // A pursuit has no safety car: the marshal's reslot costs the time.
        if (this.session.type === 'race' && !this.session.pursuit && this.safetyCarEnabled && !coolingDown && (this.recentDeslots.length >= 1)) {
          this.triggerSafetyCar(this.recentDeslots.length >= 2 ? 'Multiple cars off track' : `${car.name} off track`);
        }
      }
    }

    // A false start costs grid position, not time: the field is restaged with
    // the offenders moved behind everyone else. In a pursuit there is no
    // back of the grid: the offender's slot moves back towards its chaser.
    if (jumpers.length > 0) {
      if (this.pursuit) this.setBackPursuit(jumpers);
      else this.demoteToGridRear(jumpers);
      for (const car of jumpers) this.pushEvent({ type: 'jumpStart', carId: car.id });
    }

    // Resolve all car-to-car interaction after everyone moved. This is what
    // stops a faster car from driving through (and passing) a slower car in
    // the same lane, lets it shove the slower car along instead, and applies
    // unsafe lane-change penalties.
    resolveCarContacts(this.cars, ctx);

    // DRS detection lines, timed from where the cars actually travelled.
    if (this.session.pushToPass === 'drs') {
      this.drs.update(this.cars, this.track, this.time, dt, running && !this.safety.active);
    }
    if (this.pursuit) this.updatePursuit(running);

    if (running) {
      // Order on the road first, so a timed race's flag and its live
      // classification are decided by this frame's positions, not the last.
      this.updatePositions();
      for (const car of this.cars) {
        if (car.finished) continue;
        this.checkLap(car, dt);
        this.sectors.update(car, this.time, dt, this.track.length);
      }
      this.checkRestart();
    }

    this.updatePositions();
    if (running) this.recordStats();
    this.observeEvents(running);

    // The grid stage starts the race by itself after its grace period, so one
    // absent driver can never stall the weekend.
    if (this.weekendActive && this.weekendStage === 'grid' && this.time >= this.gridAutoAt) {
      this.gridTimeUp();
    }

    if (running) {
      if (this.session.type === 'practice' || this.session.type === 'qualifying') {
        if (this.session.timeLimit > 0 && this.session.clock >= this.session.timeLimit) {
          if (this.weekendActive && this.session.type === 'practice' && this.weekendStage === 'practice') {
            // In the weekend, practice flows straight into qualifying.
            this.readyCarIds = [];
            this.weekendStage = 'qualifying';
            this.emit('Practice time is up — straight into QUALIFYING', 'good');
            this.startSession('qualifying');
          } else if (this.weekendActive && this.session.type === 'qualifying' && this.weekendStage === 'qualifying') {
            this.emit('Qualifying time is up', 'good');
            this.enterGridStage();
          } else {
            this.session.phase = 'finished';
            this.buildResults();
            this.emit('Session complete', 'good');
          }
        }
      } else if (this.session.pursuit) {
        this.checkPursuitEnd();
      } else if (this.session.totalLaps > 0 || this.session.timeLimit > 0) {
        if (this.session.totalLaps === 0 && this.session.clock >= this.session.timeLimit && !this.chequered) {
          this.chequered = true;
          // Latch the leader *now*: from the next crossing on, the finish is
          // decided by the road order at flag time, not by a stale position
          // that a lead change on the line could flip.
          this.chequeredLeaderId = this.leader()?.id ?? -1;
          this.emit('Time is up — the leader takes the chequered flag next time round', 'info');
        }
        const leader = this.leader();
        const allDone = this.cars.length > 0 && this.cars.every((c) => c.finished);
        // Only AI cars left racing: every human has finished (or left the
        // session, which turns their car over to the robots). Arm the short
        // grace — an all-AI field at lights out (nobody ever entered) is left
        // alone, so a robot-only demo still runs its full distance.
        const humansRacing = this.cars.some((c) => !c.robot && !c.finished);
        const hasHumans = this.cars.some((c) => !c.robot);
        if (hasHumans && !humansRacing) {
          if (this.aiOnlySince < 0) this.aiOnlySince = this.time;
        } else {
          this.aiOnlySince = -1;
        }
        const aiOnlyOver = this.aiOnlySince >= 0 && this.time - this.aiOnlySince > AI_ONLY_GRACE;
        // Every human driver still racing is waited for: the leader's grace
        // only hurries along a field of robots.
        const leaderGraceOver = !humansRacing && !!leader?.finished && this.time - leader.finishTime > FINISH_GRACE;
        if (allDone || leaderGraceOver || aiOnlyOver) {
          if (aiOnlyOver && !allDone) this.emit('Only AI cars left on the track — the race is called', 'info');
          this.session.phase = 'finished';
          this.buildResults();
          if (this.weekendActive) {
            this.weekendStage = 'done';
            this.weekendActive = false;
          }
          this.emit('Race complete!', 'good');
        }
      }
    }

    this.events = this.events.filter((e) => this.time - e.time < 9).slice(-8);
    this.flushSessionEnd();
    this.raceLog.prune(this.time);
  }

  /** Lane changes per car: a counter per switch and when it last ran, so
   * an overtake can be tied to the lane change that made it. */
  private trackLaneSwitch(car: CarState): void {
    const switching = (car.targetLane !== car.lane || car.laneT > 0)
      && !this.track.isPitLane(car.targetLane) && !this.track.isPitLane(car.lane);
    let ls = this.laneSwitches.get(car.id);
    if (!ls) {
      ls = { seq: 0, at: -Infinity, active: false };
      this.laneSwitches.set(car.id, ls);
    }
    if (switching) {
      if (!ls.active) ls.seq++;
      ls.active = true;
      ls.at = this.time;
    } else {
      ls.active = false;
    }
  }

  /** Deslots and overtakes for the structured event stream. */
  private observeEvents(running: boolean): void {
    for (const car of this.cars) {
      const before = this.prevOffCount.get(car.id) ?? 0;
      if (car.offCount > before) this.pushEvent({ type: 'deslot', carId: car.id, lap: car.lap });
      this.prevOffCount.set(car.id, car.offCount);
    }
    // In a pursuit the order round the lap is not a race order: catches are
    // their own events, and position swaps are not overtakes.
    if (running && this.session.type === 'race' && !this.pursuit && this.session.clock > 3) {
      for (const pass of detectOvertakes(this.prevPositions, this.cars, this.time, this.overtakeCooldown)) {
        const ls = this.laneSwitches.get(pass.carId);
        const atSwitch = !!ls && ls.seq > 0 && this.time - ls.at <= SWITCH_PASS_WINDOW;
        this.pushEvent({
          type: 'overtake', ...pass, laneSwitch: atSwitch, ...(atSwitch && ls ? { switchId: ls.seq } : {}),
        });
      }
    }
    this.prevPositions = new Map(this.cars.map((c) => [c.id, c.position]));
  }

  /** The classification as a structured event, once per session. */
  private flushSessionEnd(): void {
    if (this.session.phase !== 'finished' || this.sessionEndSent || !this.session.results.length) return;
    this.sessionEndSent = true;
    const s = this.session;
    this.pushEvent({
      type: 'sessionEnd', session: s.type, circuit: this.track.map.id, totalLaps: s.totalLaps,
      timed: s.totalLaps === 0 && s.timeLimit > 0, weekend: s.type === 'race' && this.sessionWeekend,
      results: s.results.map((r) => {
        const car = this.getCar(r.carId) ?? this.benched.find((c) => c.id === r.carId);
        const ai = car?.robot ? this.robotLevel?.(r.carId) : undefined;
        return {
          carId: r.carId, position: r.position, ...(r.grid !== undefined ? { grid: r.grid } : {}),
          finished: r.finished, laps: r.lapTimes.length, deslots: r.deslots ?? 0, penalty: r.penaltyTime,
          bestLap: r.bestLap, ...(car?.jumpStart ? { jumpStart: true } : {}),
          ...(car?.robot ? { robot: true } : {}), ...(ai ? { ai } : {}),
        };
      }),
    });
  }

  /** Lights-out reaction: the first throttle after the lights go out (a
   * robot's comes from its launch delay). Measured for a few seconds. */
  private measureReaction(car: CarState, input: CarInput): void {
    if (!this.reactionPending.has(car.id)) return;
    const elapsed = this.time - this.session.startTime;
    if (elapsed > 5) {
      this.reactionPending.clear();
      return;
    }
    if (input.throttle <= 0.05) return;
    this.reactionPending.delete(car.id);
    this.session.reactions = [
      ...(this.session.reactions ?? []),
      { carId: car.id, time: Math.max(0, elapsed), ...(car.jumpStart ? { jump: true } : {}) },
    ];
    this.pushEvent({ type: 'reaction', carId: car.id, time: Math.max(0, elapsed), jump: car.jumpStart });
  }

  private statsOf(id: number) {
    let st = this.stats.get(id);
    if (!st) {
      st = { lapPositions: [], pitStops: [], topSpeed: 0, pitSince: -1 };
      this.stats.set(id, st);
    }
    return st;
  }

  /** Top speed, the position at every lap line and the length of each stop. */
  private recordStats(): void {
    for (const car of this.cars) {
      const st = this.statsOf(car.id);
      if (!car.deslotted && !car.parked) st.topSpeed = Math.max(st.topSpeed, car.speed);
      // Lap 1 starts at the first crossing from the grid; each later crossing
      // completes a lap.
      const completed = Math.max(0, car.lap - 1);
      while (st.lapPositions.length < completed) st.lapPositions.push(car.position);
      if (car.pitTimer > 0 && st.pitSince < 0) {
        st.pitSince = this.time;
        this.pitGrades.delete(car.id);
      }
      if (car.pitTimer <= 0 && st.pitSince >= 0) {
        if (car.serviced) {
          const duration = this.time - st.pitSince;
          st.pitStops.push(duration);
          this.pushEvent({ type: 'pitStop', carId: car.id, duration, grade: pitGrade(this.pitGrades.get(car.id)), lap: car.lap });
        }
        this.pitGrades.delete(car.id);
        st.pitSince = -1;
      }
    }
  }

  private checkLap(car: CarState, dt: number): void {
    const L = this.track.length;
    // Detect the crossing from where the car actually travelled, not from a
    // speed threshold: a car creeping over the line (or reslotted right
    // before it) must still register its lap instead of being timed out.
    // The reslot guard is deliberately short so it only masks the snap of a
    // marshal drop, never a genuine low-speed crossing.
    if (car.recoverGrace > 0 || car.deslotted) return;
    if (!(car.prevS > L * 0.78 && car.s < L * 0.22)) return;
    const travelled = this.track.forwardDistance(car.prevS, car.s);
    if (travelled >= L * 0.4) return;

    // Interpolate when the line was crossed inside this frame. Two cars that
    // cross in the same frame otherwise tie on `this.time`, and the winner
    // falls back to array insertion order.
    const fraction = travelled > 1e-9 ? clamp((L - car.prevS) / travelled, 0, 1) : 1;
    const crossingTime = this.time - dt + dt * fraction;

    car.lap++;
    // The first crossing from the grid starts lap 1; it is not a lap time.
    let timed = 0;
    let best = false;
    if (car.lap === 1) {
      car.lapStartTime = crossingTime;
      this.sectors.lineCrossed(car.id, crossingTime, false);
    } else {
      const lapTime = crossingTime - car.lapStartTime;
      this.sectors.lineCrossed(car.id, crossingTime, lapTime > 3);
      car.lapStartTime = crossingTime;
      if (lapTime > 3) {
        timed = lapTime;
        car.lastLap = lapTime;
        car.laps.push(lapTime);
        if (car.bestLap <= 0 || lapTime < car.bestLap) {
          car.bestLap = lapTime;
          best = true;
          if (this.session.type === 'qualifying') this.emit(`${car.name} sets a ${formatTime(lapTime)} lap`, 'good');
        }
      }
    }
    this.pushEvent({ type: 'lap', carId: car.id, lap: car.lap, time: timed, best });

    // Lap races end after the distance; a timed race ends for the leader
    // latched when the clock ran out on its next crossing, then for everyone
    // else on their next crossing after somebody has finished.
    const lapsDone = this.session.totalLaps > 0 && car.lap > this.session.totalLaps;
    const timeDone = this.session.totalLaps === 0 && this.chequered
      && (car.id === this.chequeredLeaderId || this.cars.some((c) => c.finished));
    if (this.session.type === 'race' && !this.session.pursuit && (lapsDone || timeDone)) {
      if (this.session.joker && !car.jokerDone) this.addPenalty(car, JOKER_PENALTY, 'joker lap not served');
      car.finished = true;
      // Order same-frame finishes by the exact moment they crossed, using
      // the same wall clock as the "leader finished" grace check below.
      car.finishTime = crossingTime + penaltyTime(car);
      this.emit(`${car.name} finishes P${car.position}${penaltyTime(car) > 0 ? ` (+${penaltyTime(car)}s)` : ''}`, 'good');
      this.pushEvent({
        type: 'finish', carId: car.id, position: car.position, grid: this.stats.get(car.id)?.grid ?? null,
        laps: car.laps.length, deslots: car.offCount, penalty: penaltyTime(car), jumpStart: car.jumpStart,
      });
    }
  }

  /** Joker-lap race: credit a served stop, and send a car that has not
   * served its joker into the box on its last chance before the flag. */
  private updateJoker(car: CarState): void {
    if (car.finished || car.jokerDone) return;
    // A stop is served once the crew has finished and the car is rolling
    // out of the box lane (a late joiner who starts from the box counts too).
    if (car.serviced && car.inPit && car.pitTimer <= 0) {
      car.jokerDone = true;
      this.emit(`${car.name} has served the joker`, 'good');
      return;
    }
    if (car.pitRequest || car.inPit || car.deslotted) return;
    const pace = car.lastLap > 0 ? car.lastLap : this.track.length / 36;
    if (jokerLastChance(this.track, car, this.session, this.chequered, pace)) {
      car.pitRequest = true;
      this.emit(`${car.name} has not served the joker — called into the pits`, 'warn');
    }
  }

  private addPenalty(car: CarState, seconds: number, reason: string): void {
    car.penalties.push({ seconds, reason, lap: car.lap });
    this.emit(`${car.name}: +${seconds}s — ${reason}`, 'penalty');
  }

  private leader(): CarState | undefined {
    return [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) return b.lap - a.lap || a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return (b.lap + b.s / this.track.length) - (a.lap + a.s / this.track.length);
    })[0];
  }

  private updatePositions(): void {
    if (this.session.pursuit) {
      // Live pursuit standings: cars running by ground gained, then the
      // caught cars (the last one caught highest), then anyone parked.
      const ranking = pursuitRanking(
        this.session.pursuit, this.pursuit?.dist ?? [], this.track.length, this.cars, this.session.clock,
      );
      const ranked = ranking.map((id) => this.getCar(id)).filter((c): c is CarState => !!c);
      const rest = this.cars.filter((c) => !ranking.includes(c.id));
      [...ranked, ...rest].forEach((c, i) => { c.position = i + 1; });
      return;
    }
    const order = [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) return b.lap - a.lap || a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return (b.lap + b.s / this.track.length) - (a.lap + a.s / this.track.length);
    });
    order.forEach((c, i) => { c.position = i + 1; });
  }

  private buildResults(): void {
    const session = this.session;
    const sortQualifying = session.type === 'qualifying';
    const rows: ResultRow[] = this.cars.map((c) => ({
      carId: c.id,
      name: c.name,
      colorIndex: c.colorIndex,
      position: c.position,
      bestLap: c.bestLap,
      totalTime: c.totalTime,
      penaltyTime: penaltyTime(c),
      finishTime: c.finishTime,
      finished: c.finished,
      laps: c.lap,
      lapTimes: [...c.laps],
      grid: this.stats.get(c.id)?.grid,
      lapPositions: [...(this.stats.get(c.id)?.lapPositions ?? [])],
      pitStops: [...(this.stats.get(c.id)?.pitStops ?? [])],
      topSpeed: this.stats.get(c.id)?.topSpeed ?? 0,
      deslots: c.offCount,
    }));

    const chase = session.pursuit;
    if (chase && session.type === 'race') {
      // Pursuit: the winner, then by ground gained (a timed-out chase), then
      // the caught cars in reverse elimination order. Every car in the
      // chase is classified; a late joiner who never started is not.
      const dist = this.pursuit?.dist ?? [];
      const ranking = pursuitRanking(chase, dist, this.track.length, this.cars, session.clock);
      const names = new Map(this.cars.map((c) => [c.id, c.name]));
      for (const row of rows) {
        const inChase = chase.order.includes(row.carId);
        row.finished = inChase && (row.finished || chase.winner !== undefined);
        if (inChase) {
          row.pursuit = resultPursuit(chase, dist, this.track.length, row.carId, names, this.getCar(row.carId), session.clock);
        }
      }
      const rank = (id: number) => { const i = ranking.indexOf(id); return i < 0 ? Infinity : i; };
      rows.sort((a, b) => rank(a.carId) - rank(b.carId) || a.position - b.position);
      rows.forEach((r, i) => { r.position = i + 1; });
      session.results = rows;
      return;
    }

    rows.sort((a, b) => {
      if (sortQualifying) {
        const av = a.bestLap > 0 ? a.bestLap : Infinity;
        const bv = b.bestLap > 0 ? b.bestLap : Infinity;
        return av - bv;
      }
      if (a.finished && b.finished) return b.laps - a.laps || a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      // Unfinished cars on the same lap keep their order on the road.
      return b.laps - a.laps || a.position - b.position;
    });
    rows.forEach((r, i) => { r.position = i + 1; });
    session.results = rows;
    if (sortQualifying) this.grid = rows.map((r) => r.carId);
  }

  emit(text: string, kind: GameEvent['kind'] = 'info'): void {
    this.events.push({ id: ++this.eventId, text, kind, time: this.time });
    if (this.events.length > 12) this.events.shift();
  }

  toVisual(car: CarState): CarVisual {
    const sectors = this.sectors.times(car.id);
    return {
      id: car.id,
      name: car.name,
      colorIndex: car.colorIndex,
      design: car.design,
      ...(car.cosmetics ? { cosmetics: { ...car.cosmetics } } : {}),
      setup: car.setup,
      horn: car.horn,
      s: car.s,
      lateral: car.lateral,
      speed: car.speed,
      inPit: car.inPit,
      deslotted: car.deslotted,
      world: { ...car.world },
      worldY: car.worldY,
      falling: car.falling,
      worldAngle: car.worldAngle,
      ...(car.deslotted ? { roll: car.roll ?? 0, pitch: car.pitch ?? 0 } : {}),
      gripLoad: car.deslotted ? 0 : gripDemand(this.track, car) / Math.max(0.001, gripAvailable(car)),
      lane: car.lane,
      targetLane: car.targetLane,
      laneT: car.laneT,
      laneCooldown: car.laneCooldown,
      laneWish: car.laneWish,
      laneLatch: car.laneLatch,
      serviced: car.serviced,
      lap: car.lap,
      position: car.position,
      bestLap: car.bestLap,
      lastLap: car.lastLap,
      laps: [...car.laps],
      penalties: penaltyTime(car),
      wear: car.wear,
      slide: car.slide,
      finished: car.finished,
      fuel: car.fuel,
      pitRequest: car.pitRequest,
      pitTimer: car.pitTimer,
      ...(this.session.joker ? { jokerDone: !!car.jokerDone } : {}),
      yawOffset: car.deslotted ? 0 : wrapAngle(car.worldAngle - this.track.headingAt(car.s)),
      jumpStart: car.jumpStart,
      parked: car.parked,
      draft: car.draft ?? 0,
      tandem: car.tandem ?? 0,
      ...(car.scLimit !== undefined ? { scLimit: car.scLimit, scRole: car.scRole, scPlace: car.scPlace } : {}),
      ...(car.tyreTemp !== undefined && car.tyreTemp < 1 ? { tyreTemp: car.tyreTemp } : {}),
      ...(this.session.pushToPass === 'boost' ? { boostLeft: Math.round((car.boostLeft ?? 0) * 100) / 100 } : {}),
      ...(this.session.pushToPass === 'drs' ? { drsArmed: !!car.drsArmed } : {}),
      ...(car.push ? { push: car.push } : {}),
      ...(sectors ? { sectors } : {}),
      ...(car.pursuit ? { pursuit: { ...car.pursuit } } : {}),
      ...(car.pursuitGap ? { pursuitGap: { ...car.pursuitGap } } : {}),
    };
  }

  snapshot(): RaceSnapshot {
    return {
      t: this.time,
      cars: this.cars.map((c) => this.toVisual(c)),
      session: { ...this.session, results: this.session.results.map((r) => ({ ...r })),
        bestSectors: [...this.sectors.sessionBest],
        ...(this.session.reactions ? { reactions: this.session.reactions.map((r) => ({ ...r })) } : {}),
        ...(this.session.pursuit ? { pursuit: clonePursuit(this.session.pursuit) } : {}),
        ...(this.session.pursuitDist ? { pursuitDist: this.session.pursuitDist.map((d) => Math.round(d * 100) / 100) } : {}) },
      safety: { ...this.safety },
      events: this.events.map((e) => ({ ...e })),
      grid: [...this.grid],
      mapId: this.track.map.id,
      raceEvents: this.raceLog.recent(),
      weekend: {
        active: this.weekendActive,
        stage: this.weekendStage,
        readyCarIds: [...this.readyCarIds],
        humanCarIds: this.cars.filter((c) => !c.robot).map((c) => c.id),
        autoIn: this.weekendActive && this.weekendStage === 'grid'
          ? Math.max(0, this.gridAutoAt - this.time)
          : null,
      },
    };
  }
}

/** One word for a stop's crew-dial presses: any fumble is a miss, every
 * hit in the bright band a perfect stop. */
export function pitGrade(grades: number[] | undefined): PitGrade {
  if (!grades?.length) return 'none';
  if (grades.some((g) => g === 1)) return 'miss';
  return grades.every((g) => g >= 3) ? 'perfect' : 'good';
}
