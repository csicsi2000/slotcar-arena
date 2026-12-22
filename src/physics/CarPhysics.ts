import { stepTyreTemp, tyreTempGrip } from '../game/SafetyTrain';
import { pushFactors, stepPush } from '../game/PushToPass';
import type { CarInput, CarSetup, CarState, GameEvent, Penalty, Vec2 } from '../core/types';
import {
  BASE_GRIP, clamp, DEFAULT_SETUP, defaultDesign, lerp, setupFactors, smoothstep, wrapAngle,
} from '../core/types';
import { branchProfile, branchSlope, PIT_BRANCH_LENGTH, type TrackModel } from '../track/TrackModel';

/** Range of the deslot time penalty a host may choose, in whole seconds. */
export const DESLOT_PENALTY_MIN = 1;
export const DESLOT_PENALTY_MAX = 10;

export const PHYSICS = {
  maxSpeed: 66,
  acceleration: 32,
  /** Rolling resistance and gearing drag, always present. */
  coastDrag: 5.4,
  quadraticDrag: 0.0034,
  /** Electric motor brake when the controller is released. A real slot-car
   * controller shorts the motor on lift-off, so the car scrubs speed hard. */
  motorBrake: 22,
  /** A car whose controller has been released this long counts as stalled
   * (driver disconnected, AFK or stuck): pushed from behind it freewheels
   * like a car with its controller unplugged, so rivals can shove it out of
   * the way instead of being blocked behind it. A racer lifting for a
   * corner is never off the throttle this long. */
  stallTime: 1.5,
  /** Throttle below which the motor brake starts to engage. */
  motorBrakeBand: 0.18,
  /** Speed drops back toward what the controller voltage allows (back-EMF). */
  backEmf: 0.35,
  pitSpeed: 18,
  laneCooldown: 0.4,
  /** A press is remembered briefly so it is never lost between two frames. */
  laneWishTime: 0.4,
  /** Footprint is kept close to the (upscaled) visual car so contacts look right. */
  carLength: 4.2,
  carWidth: 1.9,
  /** Bumper restitution: slot-car bodies are plastic, so a rear-end hit
   * barely bounces — most of the closing speed is absorbed and shared
   * between the two cars instead. */
  pushRestitution: 0.15,
  /** Closing speed (m/s) above which bumper contact counts as a genuine ram
   * (body scrub, grip penalty, bump message). Catching the car ahead below
   * this simply couples the pair — the trailer settles in behind and
   * pushes the leader along. */
  pushBashSpeed: 12,
  /** Relative impact speed (m/s) at which contact during a lane change
   * becomes an incident (penalty, scrub). A switch that merely kisses the
   * bumper of the car already in the lane is not one. */
  incidentSpeed: 5,
  /** Sideways kick (m/s) that throws a car with all its grip in hand out of
   * the slot. A car already leaning on its tyres in a corner needs far less
   * (see knockOffThreshold). */
  knockOffSpeed: 15,
  /** Base grip in g before wear and bumps are applied. Magnet-downforce cars
   * hook up hard, so the ceiling is deliberately high — deslotting should be
   * the exception, not the routine. Raising this raises the deslot threshold,
   * letting cars carry more speed through corners. Keep in sync with the
   * default grip in TrackModel.cornerSpeedLimit (HUD warnings and AI targets). */
  grip: BASE_GRIP,
  /** Demand/grip ratio above which the car starts to slide. */
  slideRatio: 1.08,
  /** Ratio that throws the car out of the slot immediately. Brief spikes
   * below this are forgiven — deslotting needs sustained abuse, not jitter. */
  deslotRatio: 2.1,
  /** Ratio that deslots a car whose slide has built right up: past the slide
   * threshold, how long you overdo it decides, not how much. */
  slideDeslotRatio: 1.1,
  /** Slide (0..1) at which that happens. */
  slideDeslotAt: 0.85,
  /** Speed a sliding car loses (m/s²): per unit of ratio past slideRatio,
   * plus a part for a slide that has built up. Kept moderate on purpose: a
   * strong scrub works as free braking and rescues an overdriven car.
   * The values from here to slideRecover were tuned with
   * scripts/grip-sweep.ts so that the fastest way round is just past the
   * slide threshold, and only a little further ends in a deslot. */
  slideScrub: 25,
  slideScrubHeld: 4,
  /** Share of the motor's pull lost at a full slide: the wheels spin. */
  slideDriveLoss: 0.8,
  /** How fast a slide builds (per second, per unit of ratio past slideRatio)
   * and how fast it is shed again once the tyres grip (per second). */
  slideBuild: 6,
  slideRecover: 1.5,
  /** Clean exit: a corner held this long (s) with this much of the grip in
   * use, never sliding, gives the motor `exitBoost` more pull for
   * `exitBoostTime` seconds on the way out. */
  cleanExitHold: 0.35,
  cleanExitFrom: 0.85,
  cleanExitRelease: 0.6,
  exitBoost: 0.12,
  exitBoostTime: 0.9,
  /** Sliding friction of a car skating across the table off the slot: a
   * constant part (m/s²) plus a part growing with speed (1/s). A plastic body
   * on its side scrubs speed hard, so even a flat-out deslot stops within a
   * few car lengths instead of skating half way across the table. */
  offSlotFriction: 16,
  offSlotDrag: 2.6,
  /** Gravity used when a car drops off an elevated bridge. Slot cars are
   * light and the scene is scaled up, so this is stronger than 9.81. */
  gravity: 24,
  /** How far beyond the road edge the bridge deck reaches (matches the
   * rendered deck), and how far past that the car's centre must get before
   * it tips over the edge. */
  deckOverhang: 0.8,
  deckTipMargin: 0.35,
  /** A marshal puts a deslotted car back after this many seconds. */
  autoReslotDelay: 1.7,
  /** Default seconds added to race time when a car deslots (the host can
   * set it between DESLOT_PENALTY_MIN and DESLOT_PENALTY_MAX). */
  deslotPenalty: 2,
  /** Laps a full tank lasts at full throttle. */
  fuelLaps: 4.5,
  /** Tyre wear accumulated per lap of driving (0..1). */
  wearPerLap: 0.11,
  /** Fraction of grip lost on fully worn tyres. */
  wearGripLoss: 0.35,
  /** Throttle cap once the tank is empty. */
  emptyTankThrottle: 0.3,
  /** Seconds a finished car keeps rolling before it is lifted off the track. */
  parkDelay: 2.2,
};

/**
 * Slipstream and bump drafting. A car running close behind another punches a
 * smaller hole in the air: less drag and a higher top speed, so a chaser can
 * close the gap on the straights. Two cars coupled bumper to bumper run as a
 * tandem and both go faster than either could alone — rivals who work
 * together can reel in a car out front on its own.
 */
export const DRAFT = {
  /** Gap (m, nose to nose) up to which the car ahead gives any tow. */
  range: 26,
  /** Gap below which the tow is at full strength. */
  fullGap: 8,
  /** Below this speed (m/s) there is no air worth cheating. */
  minSpeed: 14,
  /** Top-speed gain at full slipstream. */
  topSpeed: 0.07,
  /** Share of the aero drag removed at full slipstream. */
  dragCut: 0.5,
  /** Top-speed gain for both cars of a bumper-to-bumper tandem. */
  tandemTopSpeed: 0.12,
  /** Nose-to-nose gap still counted as touching for a tandem. */
  tandemSlack: 0.8,
  /** Per-second rates the tow builds up and fades away. */
  rise: 2.5,
  fall: 1.6,
};

/** Top-speed multiplier a car currently gets from the draft. */
export function draftBoost(car: Pick<CarState, 'draft' | 'tandem'>): number {
  return 1 + Math.max(DRAFT.topSpeed * (car.draft ?? 0), DRAFT.tandemTopSpeed * (car.tandem ?? 0));
}

function draftEligible(car: CarState, ctx: PhysicsContext): boolean {
  return ctx.canDrive && !ctx.safetyActive && !car.deslotted && !car.finished && !car.parked
    && !car.inPit && car.pitTimer <= 0 && car.speed >= DRAFT.minSpeed;
}

/**
 * Work out who is towing whom before the cars move. Each car looks for the
 * nearest car ahead in (or partly in) its lane; the tow builds and fades
 * smoothly so a brief gap does not flicker it on and off.
 */
export function updateDrafting(cars: CarState[], ctx: PhysicsContext, dt: number): void {
  const track = ctx.track;
  const draftTarget = new Map<CarState, number>();
  const tandemTarget = new Map<CarState, number>();
  for (const car of cars) {
    if (!draftEligible(car, ctx)) continue;
    let best = 0;
    for (const other of cars) {
      if (other === car || !draftEligible(other, ctx)) continue;
      const gap = track.forwardDistance(car.s, other.s);
      if (gap <= 0 || gap > DRAFT.range) continue;
      // Full tow straight behind; a car one lane over still breaks a little air.
      const side = Math.abs(car.lateral - other.lateral);
      const lateral = 1 - smoothstep(clamp((side - PHYSICS.carWidth * 0.5) / (track.laneWidth * 1.5), 0, 1));
      if (lateral <= 0) continue;
      const range = 1 - smoothstep(clamp((gap - DRAFT.fullGap) / (DRAFT.range - DRAFT.fullGap), 0, 1));
      best = Math.max(best, range * lateral);
      // Bumpers touching in the same lane: the pair runs as a tandem.
      if (side < PHYSICS.carWidth * 0.5 && gap <= PHYSICS.carLength + DRAFT.tandemSlack) {
        tandemTarget.set(car, 1);
        tandemTarget.set(other, 1);
      }
    }
    draftTarget.set(car, best);
  }
  for (const car of cars) {
    const d = draftTarget.get(car) ?? 0;
    const t = tandemTarget.get(car) ?? 0;
    const prevD = car.draft ?? 0;
    const prevT = car.tandem ?? 0;
    car.draft = d > prevD ? Math.min(d, prevD + DRAFT.rise * dt) : Math.max(d, prevD - DRAFT.fall * dt);
    car.tandem = t > prevT ? Math.min(t, prevT + DRAFT.rise * dt) : Math.max(t, prevT - DRAFT.fall * dt);
  }
}

/** What a pit-stop quick-time event does to the service time left. */
export const PIT_QTE = {
  /** Fraction of the remaining service time kept after a perfect hit. */
  perfect: 0.45,
  /** … after a hit in the green. */
  good: 0.7,
  /** Seconds a fumbled hit adds. */
  miss: 0.6,
  /** Crew events the driver must hit before the car may leave its box. */
  rounds: 3,
  /** Seconds standing in the box after which the crew releases the car
   * anyway, events done or not. Longer than any normal stop, so missing on
   * purpose never pays. */
  releaseAfter: 12,
};

/** Braking a car gets when the safety car cuts its limit, m/s². */
const SC_BRAKE = 40;

export interface PhysicsContext {
  track: TrackModel;
  cars: CarState[];
  canDrive: boolean;
  safetyActive: boolean;
  safetySpeed: number;
  /** Fuel burn and tyre wear multiplier for this session (race length). */
  consumption?: number;
  /** Fixed service time for a stop (joker races, where there is no fuel or
   * tyre wear to work on). Unset: the time depends on the work needed. */
  pitStopTime?: number;
  /** Push-to-pass in force (running race only; see game/PushToPass). */
  pushToPass?: 'boost' | 'drs';
  /** A car may knock the one ahead of it out of the slot from behind (a
   * ram, or switching lanes into its tail). Unset or false: the car ahead is
   * protected — it is never thrown out, never left with the bump's grip
   * loss, and a shove never lifts it past what its slot holds in a corner.
   * The rammer still pays in full. */
  rearKnockOff?: boolean;
  /** Seconds added for a deslot this session (default PHYSICS.deslotPenalty). */
  deslotPenalty?: number;
  addPenalty: (car: CarState, seconds: number, reason: string) => void;
  emit: (text: string, kind: GameEvent['kind']) => void;
  random: () => number;
  /** A genuine car-to-car hit (trailer ran into leader); `atFault` is the
   * car penalised for it, if any. For the structured event stream. */
  onContact?: (trailer: CarState, leader: CarState, atFault: CarState | null) => void;
}

export function createCar(
  id: number,
  name: string,
  colorIndex: number,
  track: TrackModel,
  s: number,
  lane: number,
  robot = false,
  design = defaultDesign(colorIndex),
  setup: CarSetup = DEFAULT_SETUP,
): CarState {
  const lateral = track.laneOffset(lane);
  const pos = track.pointAt(s, lateral);
  return {
    id, name, colorIndex,
    design,
    horn: false,
    robot,
    setup: { ...setup },
    jumpStart: false,
    s: track.wrapS(s),
    prevS: track.wrapS(s),
    speed: 0,
    lane,
    targetLane: lane,
    laneT: 0,
    laneCooldown: 0,
    laneWish: 0,
    laneDir: 1,
    mergeCooldown: 0,
    recoverGrace: 0,
    lateral,
    inPit: track.isPitLane(lane),
    deslotted: false,
    world: pos,
    worldVel: { x: 0, z: 0 },
    worldY: track.sampleAt(s).y,
    worldVelY: 0,
    falling: false,
    worldAngle: track.headingAt(s),
    spin: 0,
    lap: 0,
    lapStartTime: 0,
    lastLap: 0,
    bestLap: 0,
    laps: [],
    totalTime: 0,
    penalties: [],
    finished: false,
    finishTime: 0,
    position: id + 1,
    contactCooldown: 0,
    wear: 0,
    gripPenalty: 0,
    slide: 0,
    deslotTime: 0,
    offCount: 0,
    fuel: 1,
    pitRequest: false,
    pitTimer: 0,
    serviced: false,
    fuelWarned: false,
    laneLatch: false,
    finishedFor: 0,
    parked: false,
    draft: 0,
    tandem: 0,
  };
}

/** Bookkeeping of one car's clean corner exit (see PHYSICS.cleanExitHold). */
export interface CleanExit {
  /** Seconds held at the limit in the bend under way. */
  cleanHold?: number;
  /** Seconds of extra pull left. */
  exitBoost?: number;
}

/** Advance a car's clean-exit state; true on the frame the boost starts. The
 * HUD runs the same rule on a car it only sees, so no extra data is sent. */
export function stepCleanExit(car: CleanExit, ratio: number, slide: number, dt: number): boolean {
  car.exitBoost = Math.max(0, (car.exitBoost ?? 0) - dt);
  if (ratio > PHYSICS.slideRatio || slide > 0.05) {
    car.cleanHold = 0;
    return false;
  }
  const hold = car.cleanHold ?? 0;
  if (ratio >= PHYSICS.cleanExitFrom) car.cleanHold = hold + dt;
  else if (ratio < PHYSICS.cleanExitRelease) {
    car.cleanHold = 0;
    if (hold >= PHYSICS.cleanExitHold) {
      car.exitBoost = PHYSICS.exitBoostTime;
      return true;
    }
  }
  return false;
}

export function penaltyTime(car: CarState): number {
  return car.penalties.reduce((sum: number, p: Penalty) => sum + p.seconds, 0);
}

/**
 * Grip demand in g. Combines corner curvature, the abruptness of the corner
 * entry (its angle) and the extra lateral load of a lane change. Entering or
 * leaving the pit lane is deliberately gentler than a racing lane change.
 */
export function gripDemand(track: TrackModel, car: CarState): number {
  const kNow = Math.abs(track.curvatureAt(car.s));
  const kAhead = Math.abs(track.curvatureAt(track.wrapS(car.s + car.speed * 0.45)));
  // A banked corner turns part of the sideways load into the road: the
  // lateral demand shrinks with cos²(bank) and gravity helps by sin(bank).
  const bank = track.bankRelief(car.s);
  const corner = Math.max(0, car.speed * car.speed * kNow / 9.81 * bank.cos2 - bank.sin);
  const entryAngle = Math.abs(kAhead - kNow) * car.speed * 0.22;
  const changing = car.laneT > 0.02 && car.laneT < 0.98;
  const laneDistance = track.laneDistance(car.lane, car.targetLane);
  const branch = track.branchLength(car.lane, car.targetLane);
  const laneChange = changing
    ? car.speed * laneDistance / branch / 9.81 * 0.9 * (car.inPit ? 0.7 : 1)
    : 0;
  return corner + entryAngle + laneChange;
}

export function gripAvailable(car: CarState): number {
  return PHYSICS.grip * setupFactors(car.setup).grip
    * (1 - clamp(car.wear, 0, 1) * PHYSICS.wearGripLoss)
    * (1 - clamp(car.gripPenalty * 0.22, 0, 0.6))
    * tyreTempGrip(car.tyreTemp);
}

/** True when another car occupies the lane we want to move into. */
function laneOccupied(car: CarState, targetLane: number, ctx: PhysicsContext): boolean {
  const track = ctx.track;
  const targetLat = track.laneOffset(targetLane);
  for (const other of ctx.cars) {
    if (other.id === car.id || other.deslotted || other.finished) continue;
    if (Math.abs(track.signedDistance(car.s, other.s)) > PHYSICS.carLength + 1.5) continue;
    // A car next to us in the *current* lane must not block entry to the pit
    // lane: the pit is a separate lane, not a continuation of the road.
    if (Math.abs(other.lateral - targetLat) < PHYSICS.carWidth) return true;
    if (other.laneT > 0.25 && Math.abs(track.laneOffset(other.targetLane) - targetLat) < PHYSICS.carWidth) {
      return true;
    }
  }
  return false;
}

/** Seconds of clear road a car leaving the box needs behind the exit line. */
const PIT_EXIT_GAP_TIME = 1.3;

/**
 * True when the road lane the pit exit merges into is free: nobody on (or
 * switching into) that lane is alongside the exit branch, and nobody behind
 * is closing fast enough to reach the merge before the exiting car is out.
 */
function pitExitClear(car: CarState, ctx: PhysicsContext): boolean {
  const track = ctx.track;
  const edge = track.roadEdgeLane;
  const edgeLat = track.laneOffset(edge);
  for (const other of ctx.cars) {
    if (other.id === car.id || other.deslotted || other.parked) continue;
    // Two box lines share one exit: a car merging out of the other line goes
    // first, and of two cars waiting at the line the one nearer to it does
    // (the lower car number on a tie), so they never merge side by side.
    if (track.isPitLane(other.lane) && other.lane !== car.lane) {
      if (other.laneT > 0 && !track.isPitLane(other.targetLane)) return false;
      if (other.laneT <= 0 && track.inPitZone(other.s)) {
        const mine = track.forwardDistance(car.s, track.pitExitS);
        const theirs = track.forwardDistance(other.s, track.pitExitS);
        if (theirs < 8 && (theirs < mine - 0.5 || (Math.abs(theirs - mine) <= 0.5 && other.id < car.id))) return false;
      }
    }
    const onEdge = Math.abs(other.lateral - edgeLat) < PHYSICS.carWidth
      || (other.laneT > 0 && other.targetLane === edge);
    if (!onEdge) continue;
    // Positive: already past the exit line; negative: still approaching it.
    const gap = track.signedDistance(track.pitExitS, other.s);
    if (gap >= 0) {
      if (gap < PIT_BRANCH_LENGTH + PHYSICS.carLength && other.speed < PHYSICS.pitSpeed) return false;
      if (gap < PHYSICS.carLength + 2) return false;
    } else if (-gap < PHYSICS.carLength + 2 + other.speed * PIT_EXIT_GAP_TIME) {
      return false;
    }
  }
  return true;
}

function startLaneChange(
  car: CarState,
  targetLane: number,
  ctx: PhysicsContext,
  branchStartS?: number,
  /** Skip the occupancy check — the box lane always lets cars in. */
  force = false,
): boolean {
  if (targetLane === car.lane || car.laneT > 0.02) return false;
  if (!force && laneOccupied(car, targetLane, ctx)) return false;
  const track = ctx.track;
  car.targetLane = targetLane;
  // The branch starts exactly at the marker; a car that crossed it part-way
  // through the frame is already that far along the switch.
  const already = branchStartS === undefined ? 0 : track.forwardDistance(branchStartS, car.s);
  const length = track.branchLength(car.lane, targetLane);
  car.laneT = clamp(already / length, 0.001, 0.5);
  car.laneCooldown = PHYSICS.laneCooldown;
  if (track.isPitLane(targetLane) && track.isPitLane(car.lane)) ctx.emit(`${car.name} takes the second box line`, 'info');
  else if (track.isPitLane(targetLane)) ctx.emit(`${car.name} turns into the box lane`, 'info');
  else if (track.isPitLane(car.lane)) ctx.emit(`${car.name} merges out of the box lane`, 'good');
  else ctx.emit(`${car.name} switches to lane ${targetLane + 1}`, 'info');
  return true;
}

/** Pick a destination road lane for a lane-change zone. The box lane has its
 * own dedicated entry at the pit-lane line and is never reached from here. */
function chooseTargetLane(
  car: CarState,
  zoneDir: -1 | 0 | 1,
  ctx: PhysicsContext,
): number | null {
  const track = ctx.track;
  const edge = track.roadEdgeLane;
  if (track.isPitLane(car.lane)) return null;

  let dir: number = zoneDir;
  if (dir === 0) {
    dir = car.laneDir;
    if ((dir === 1 && car.lane === edge) || (dir === -1 && car.lane === 0)) dir = -dir;
  }
  const target = clamp(car.lane + dir, 0, edge);
  return target === car.lane ? null : target;
}

/** Main authoritative physics step for one car. */
export function stepCar(car: CarState, input: CarInput, dt: number, ctx: PhysicsContext): void {
  const track = ctx.track;
  const pit = track.pitLane;
  const edge = track.roadEdgeLane;
  const inBoxLane = track.isPitLane(car.lane);

  car.contactCooldown = Math.max(0, car.contactCooldown - dt);
  car.laneCooldown = Math.max(0, car.laneCooldown - dt);
  car.gripPenalty = Math.max(0, car.gripPenalty - dt);
  car.mergeCooldown = Math.max(0, car.mergeCooldown - dt);
  car.recoverGrace = Math.max(0, car.recoverGrace - dt);
  // Keep a held or briefly tapped button alive until the next marker. After
  // turning into the box the button must be let go once before it counts
  // again (see laneLatch).
  if (!input.laneChangeHeld) car.laneLatch = false;
  if (input.laneChangeHeld && !car.laneLatch) car.laneWish = PHYSICS.laneWishTime;
  else car.laneWish = Math.max(0, car.laneWish - dt);

  // A finished car rolls on for a moment, then the marshal lifts it off the
  // track so it never hides the drivers who are still racing.
  if (car.finished) {
    car.finishedFor += dt;
    if (!car.parked && car.finishedFor >= PHYSICS.parkDelay && !car.deslotted) {
      car.parked = true;
      car.speed = 0;
      car.pitTimer = 0;
      car.laneT = 0;
      car.targetLane = car.lane;
    }
  }
  if (car.parked) return;

  // Pit-crew quick-time event: a good hit on the driver's dial speeds the
  // stop up, a fumble costs a little.
  // Only a hit ticks an event off; a miss replays it, so the car cannot
  // leave until every event is done (or the crew's release timeout).
  if (input.pitQte && car.pitTimer > 0) {
    if (input.pitQte >= 2) car.pitJobs = Math.max(0, (car.pitJobs ?? 0) - 1);
    if (input.pitQte >= 3) car.pitTimer *= PIT_QTE.perfect;
    else if (input.pitQte === 2) car.pitTimer *= PIT_QTE.good;
    else car.pitTimer += PIT_QTE.miss;
  }

  // AI drivers (and older network clients) can still arm a box request with
  // pitToggle. Human players only hold the lane-change control at the painted
  // entry line, so there is no separate pit button to learn.
  if (input.pitToggle && !car.finished && !track.isPitLane(car.lane) && !track.isPitLane(car.targetLane)) {
    car.pitRequest = !car.pitRequest;
    ctx.emit(car.pitRequest ? `${car.name}: box, box — pit this lap` : `${car.name} cancels the pit stop`, 'info');
  }

  if (car.deslotted) {
    stepDeslotted(car, dt, ctx);
    return;
  }

  // Finished cars coast but no longer accumulate a race time, otherwise every
  // finisher ends up with the same total and classification is decided by
  // insertion order instead of the order they crossed the line.
  if (!car.finished) car.totalTime += ctx.canDrive ? dt : 0;

  const tune = setupFactors(car.setup);
  const consumption = ctx.consumption ?? 1;
  let throttle = ctx.canDrive && !car.finished ? clamp(input.throttle, 0, 1) : 0;
  // The box lane drives itself: the pit limiter, the stop at the box and the
  // exit guard set the pace, so the driver's hands are free for the crew dial.
  if (ctx.canDrive && !car.finished && (inBoxLane || track.isPitLane(car.targetLane))) throttle = 1;
  if (car.fuel <= 0) throttle = Math.min(throttle, PHYSICS.emptyTankThrottle);
  if (car.pitTimer > 0) throttle = 0;
  // Push-to-pass: boost voltage or an open DRS flap (never in the box lane,
  // under the safety car or after the flag).
  const push = stepPush(car, input, throttle, dt, track, ctx.pushToPass,
    !car.finished && !car.inPit && !inBoxLane && !ctx.safetyActive && car.scLimit === undefined);
  const topSpeed = PHYSICS.maxSpeed * tune.topSpeed * draftBoost(car) * push.topSpeed;

  // Controller voltage sets the motor's free-running speed: full power pulls
  // hard from low speed, while a partly open throttle holds a lower speed.
  const voltageSpeed = throttle * topSpeed;
  if (throttle > 0) {
    const exit = (car.exitBoost ?? 0) > 0 && throttle > 0.5 ? 1 + PHYSICS.exitBoost : 1 - PHYSICS.slideDriveLoss * car.slide;
    car.speed += PHYSICS.acceleration * tune.accel * push.accel * exit * throttle * (1 - 0.45 * car.speed / topSpeed) * dt;
    if (car.speed > voltageSpeed) car.speed -= (car.speed - voltageSpeed) * PHYSICS.backEmf * dt;
  }

  // Releasing the controller shorts the motor — the classic slot-car brake.
  // A stalled car being pushed freewheels instead (see PHYSICS.stallTime).
  car.idleFor = throttle < 0.05 ? (car.idleFor ?? 0) + dt : 0;
  car.pushedFor = Math.max(0, (car.pushedFor ?? 0) - dt);
  const freewheel = car.pushedFor > 0 && car.idleFor > PHYSICS.stallTime;
  const brakeAmount = freewheel ? 0 : 1 - smoothstep(throttle / PHYSICS.motorBrakeBand);
  const aero = PHYSICS.quadraticDrag * (1 - DRAFT.dragCut * (car.draft ?? 0)) * (1 - push.dragCut);
  car.speed -= (PHYSICS.coastDrag + aero * car.speed * car.speed
    + PHYSICS.motorBrake * brakeAmount * Math.min(1, car.speed / 4)) * dt;

  if (inBoxLane || track.isPitLane(car.targetLane)) car.speed = Math.min(car.speed, PHYSICS.pitSpeed);
  // Under the safety car the train sets each car's limit (delta time, the
  // queue, a wave-by); older hosts only send the global pace. Over the limit
  // the car brakes hard rather than snapping down to it.
  const scCap = car.scLimit ?? (ctx.safetyActive ? ctx.safetySpeed : undefined);
  if (scCap !== undefined && car.speed > scCap) car.speed = Math.max(scCap, car.speed - SC_BRAKE * dt);
  car.speed = clamp(car.speed, 0, topSpeed);
  if (car.finished) car.speed = Math.min(car.speed, 5);

  // Pit stop: the car rolls to a halt at its box, is refuelled and gets fresh
  // tyres, then drives on. Service time depends on how much work is needed.
  if (inBoxLane && car.laneT <= 0 && !car.serviced && ctx.canDrive) {
    if (car.pitTimer > 0) {
      car.speed = 0;
      const rate = Math.min(1, dt / Math.max(0.1, car.pitTimer));
      car.fuel = Math.min(1, car.fuel + (1 - car.fuel) * rate);
      car.wear = Math.max(0, car.wear - car.wear * rate);
      car.pitStand = (car.pitStand ?? 0) + dt;
      // Service done but crew events left: the car waits, a hair above zero
      // so it still counts as standing in the box everywhere (HUD, dial, AI).
      // The release timeout is a hard cap on the whole stop: piling up
      // misses can stretch the service, never past it.
      const timedOut = car.pitStand >= PIT_QTE.releaseAfter;
      const waiting = (car.pitJobs ?? 0) > 0 && !timedOut;
      car.pitTimer = timedOut ? 0 : Math.max(waiting ? 0.05 : 0, car.pitTimer - dt);
      if (car.pitTimer <= 0) {
        if ((car.pitJobs ?? 0) > 0) ctx.emit(`${car.name}'s crew releases the car`, 'warn');
        car.pitJobs = 0;
        car.fuel = 1;
        car.wear = 0;
        car.gripPenalty = 0;
        car.serviced = true;
        car.fuelWarned = false;
        ctx.emit(`${car.name} pit stop complete${ctx.pitStopTime ? '' : ' — full tank, fresh tyres'}`, 'good');
      }
    } else {
      const toBox = track.forwardDistance(car.s, track.pitBoxS);
      if (toBox < 40) {
        car.speed = Math.min(car.speed, Math.sqrt(2 * 10 * Math.max(0, toBox - 0.15)) + 0.4);
        if (toBox < 0.6) {
          car.speed = 0;
          car.pitTimer = ctx.pitStopTime ?? 1.4 + (1 - car.fuel) * 4.5 + car.wear * 3.5;
          car.pitJobs = PIT_QTE.rounds;
          car.pitStand = 0;
          ctx.emit(`${car.name} stops in the box`, 'info');
        }
      }
    }
  }

  // Pit exit guard: a car leaving the box waits at the exit line until the
  // road lane it merges into is free of traffic, instead of rolling on past
  // the end of the box-lane groove and getting shoved off the track.
  const exitClear = inBoxLane && car.laneT <= 0 ? pitExitClear(car, ctx) : true;
  if (inBoxLane && car.laneT <= 0 && !exitClear && track.inPitZone(car.s)) {
    const toExit = track.forwardDistance(car.s, track.pitExitS);
    if (toExit < 30) {
      car.speed = Math.min(car.speed, Math.sqrt(2 * 10 * Math.max(0, toExit - 0.3)));
      if (toExit < 0.6) car.speed = 0;
    }
  }

  const oldS = car.s;
  car.prevS = oldS;
  const ds = car.speed * dt;
  car.s = track.wrapS(oldS + ds);

  // Fuel burns with power and distance.
  if (ctx.canDrive && !car.finished) {
    car.fuel = Math.max(0, car.fuel - (ds / track.length) * (0.25 + 0.75 * throttle) * consumption / PHYSICS.fuelLaps);
    if (car.fuel < 0.22 && !car.fuelWarned) {
      car.fuelWarned = true;
      ctx.emit(`${car.name} is low on fuel — box this lap!`, 'warn');
    }
  }

  // A branch started this frame already accounts for the distance past its
  // marker, so only changes that were under way before advance below.
  const wasChanging = car.laneT > 0;

  // Pit entry uses the same control as a lane change: hold (or briefly tap)
  // lane change at the painted line and the branch leads into the box instead
  // of the adjacent road lane — from any road lane, and never blocked by
  // traffic: the box is speed-capped and cars in the same lane cannot pass
  // each other, so a busy pit simply queues. That hold is the human's way in;
  // AI drivers arm pitRequest instead (via pitToggle), so a lane-change wish
  // they merely hold while fighting for position never turns a robot into
  // the box for no reason.
  const wantsBox = car.pitRequest || (car.laneWish > 0 && !car.robot);
  if (wantsBox && car.laneT <= 0 && ctx.canDrive && !car.finished && ds > 0
      && !track.isPitLane(car.lane)) {
    if (track.forwardDistance(oldS, track.pitEntryS) < ds
        && startLaneChange(car, pit, ctx, track.pitEntryS, true)) {
      car.pitRequest = false;
      car.serviced = false;
      car.laneWish = 0;
      car.laneLatch = true;
    }
  }

  // Second box line: a fresh lane-change press before the branch point puts
  // the car on the outer line, past a queue waiting at the first box.
  if (car.lane === pit && car.laneT <= 0 && car.laneWish > 0 && !car.serviced && car.pitTimer <= 0
      && ctx.canDrive && ds > 0 && track.forwardDistance(oldS, track.pitSwitchS) < ds) {
    startLaneChange(car, track.pitLane2, ctx, track.pitSwitchS);
  }

  // At the end of the pit lane the car merges back into the road by itself
  // along the painted exit branch — only once the exit guard above has seen
  // the road lane clear (otherwise the car is held at the line).
  if (inBoxLane && car.laneT <= 0 && !track.inPitZone(car.s)) {
    const merged = exitClear && startLaneChange(car, edge, ctx, track.pitExitS, true);
    if (!merged && track.forwardDistance(track.pitExitS, car.s) > 45) {
      // Safety net for a car that somehow stayed in the box lane for a lap.
      ctx.emit(`${car.name} forced out of the box lane`, 'warn');
      car.lane = edge;
      car.targetLane = edge;
      car.laneT = 0;
      car.lateral = track.laneOffset(edge);
    }
  }

  // Carrera-style lane change: hold the button (or press it briefly) and the
  // car switches at the next lane-change point it crosses. One-sided zones
  // only allow one direction.
  if (car.laneWish > 0 && car.laneT <= 0 && car.laneCooldown <= 0
      && ctx.canDrive && (!ctx.safetyActive || car.scRole === 'wave') && !car.finished && !track.isPitLane(car.lane)) {
    const zones = track.crossedLaneChanges(oldS, car.s);
    for (const zone of zones) {
      const target = chooseTargetLane(car, zone.dir, ctx);
      if (target === null) continue;
      const started = startLaneChange(car, target, ctx, zone.s);
      if (started && zone.dir === 0) car.laneDir = target > car.lane ? -1 : 1;
      if (started) break;
    }
  }

  // Lane changes progress with distance travelled, so the car traces the
  // moulded branch slot exactly, whatever its speed.
  if (wasChanging && car.laneT > 0) {
    car.laneT += ds / track.branchLength(car.lane, car.targetLane);
    if (car.laneT >= 1) {
      if (track.isPitLane(car.lane) && !track.isPitLane(car.targetLane)) car.serviced = false;
      car.lane = car.targetLane;
      car.laneT = 0;
      car.laneCooldown = Math.max(car.laneCooldown, 0.12);
    }
  }

  car.inPit = track.isPitLane(car.lane) || track.isPitLane(car.targetLane);
  car.lateral = lerp(track.laneOffset(car.lane), track.laneOffset(car.targetLane), branchProfile(car.laneT));

  // Grip model: wear and bumps reduce the available grip; corner angle and
  // lane changes increase demand. Exceeding it first makes the car slide.
  const demand = gripDemand(track, car);
  const available = gripAvailable(car);
  const ratio = demand / available;
  if (ratio > PHYSICS.slideRatio && !car.inPit) {
    // Builds with time spent over the limit, so a momentary spike (a spline
    // wiggle, a brush with a rival) fades before it can throw the car out.
    car.slide = clamp(car.slide + (ratio - PHYSICS.slideRatio) * dt * PHYSICS.slideBuild, 0, 1);
    car.speed = Math.max(0, car.speed
      - (PHYSICS.slideScrub * (ratio - PHYSICS.slideRatio) + PHYSICS.slideScrubHeld * car.slide) * dt);
  } else {
    car.slide = Math.max(0, car.slide - dt * PHYSICS.slideRecover);
  }
  stepCleanExit(car, car.inPit || ctx.safetyActive ? 0 : ratio, car.slide, dt);
  if (ctx.canDrive && !car.finished) {
    car.tyreTemp = stepTyreTemp(car.tyreTemp ?? 1, car.scLimit !== undefined, car.speed / PHYSICS.maxSpeed, car.slide, dt);
    car.wear = clamp(
      car.wear + ((ds / track.length) * PHYSICS.wearPerLap * consumption + (consumption > 0 ? car.slide * dt * 0.012 : 0)) * tune.wear,
      0, 1,
    );
  }
  // Sliding heats the tyres, clean laps cool them back down. The decay is
  // essential: without it a single bump (gripPenalty 2.4) cut grip for the
  // rest of the race and caused "random" deslots laps later.
  car.gripPenalty = clamp(car.gripPenalty + (car.slide > 0.05 ? car.slide * 0.15 : -0.5) * dt, 0, 3);

  if ((ratio > PHYSICS.deslotRatio || (car.slide > PHYSICS.slideDeslotAt && ratio > PHYSICS.slideDeslotRatio)) && !car.inPit) {
    deslot(car, ctx, ratio > PHYSICS.deslotRatio ? 'Too fast for the corner' : 'Lost grip mid-corner');
    return;
  }

  car.world = track.pointAt(car.s, car.lateral);
  car.worldAngle = track.headingAt(car.s) + laneYaw(track, car);
}

/** Sideways speed (m/s, along +normal) of a car following a lane-change branch. */
export function laneLateralSpeed(track: TrackModel, car: CarState): number {
  if (car.laneT <= 0 || car.targetLane === car.lane) return 0;
  const delta = track.laneOffset(car.targetLane) - track.laneOffset(car.lane);
  return car.speed * delta * branchSlope(car.laneT) / track.branchLength(car.lane, car.targetLane);
}

/**
 * Sideways kick a car can take before it leaves the slot. The magnet and
 * guide hold a car on a straight against a hefty shove, but one already
 * using most of its grip in a corner has little left: a tap on its tail is
 * enough. Struck on the nose, the guide blade sits right behind the hit and
 * soaks most of it up, so the car shrugs off more.
 */
export function knockOffThreshold(track: TrackModel, car: CarState, onNose: boolean): number {
  const ratio = gripDemand(track, car) / gripAvailable(car);
  const headroom = clamp(1 - ratio / PHYSICS.deslotRatio, 0.2, 1);
  return PHYSICS.knockOffSpeed * headroom * (onNose ? 1.6 : 1);
}

/**
 * Fastest a shove from behind may make a car go here: the speed at which it
 * would just start to slide. Infinite on a straight.
 */
export function shoveLimit(track: TrackModel, car: CarState): number {
  const own = car.speed;
  const ratioAt = (v: number) => {
    car.speed = v;
    return gripDemand(track, car) / gripAvailable(car);
  };
  let hi = PHYSICS.maxSpeed * 1.5;
  let limit: number;
  if (ratioAt(hi) <= PHYSICS.slideRatio) limit = Infinity;
  else {
    let lo = 0;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (ratioAt(mid) > PHYSICS.slideRatio) hi = mid;
      else lo = mid;
    }
    limit = lo;
  }
  car.speed = own;
  return limit;
}

/** Yaw of the car relative to the track while it follows a lane-change branch. */
export function laneYaw(track: TrackModel, car: CarState): number {
  if (car.laneT <= 0 || car.targetLane === car.lane) return 0;
  const delta = track.laneOffset(car.targetLane) - track.laneOffset(car.lane);
  const slope = delta * branchSlope(car.laneT) / track.branchLength(car.lane, car.targetLane);
  // Moving toward +normal turns the car clockwise in the headingAt convention
  // (the tangent rotates toward -normal as the heading angle grows).
  return -Math.atan(slope);
}

/**
 * Resolve car-to-car interaction once per simulation frame, after every car
 * has moved. A car may never overtake another car in the same lane: the
 * trailing car is held one car-length behind. Contact is a bumper-to-bumper
 * nudge that shares the closing speed between the two cars, so a faster car
 * shoves the one ahead forward instead of just braking down to match it —
 * with the throttle held it keeps pressing, and the pushed leader ends up
 * running faster than its own controller voltage allows (its back-EMF and
 * motor brake are what fight back).
 */
export function resolveCarContacts(cars: CarState[], ctx: PhysicsContext): void {
  const track = ctx.track;
  const active = cars.filter((c) => !c.deslotted && !c.finished);
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      // A pair can deslot/finish while an earlier pair was resolved, so the
      // list snapshot alone is not enough to know both cars are still racing.
      if (a.deslotted || b.deslotted || a.finished || b.finished) continue;
      if (Math.abs(a.lateral - b.lateral) > PHYSICS.carWidth) continue;

      const forwardAB = track.forwardDistance(a.s, b.s);
      const forwardBA = track.forwardDistance(b.s, a.s);
      const bAhead = forwardAB <= forwardBA;
      const gap = bAhead ? forwardAB : forwardBA;
      if (gap > PHYSICS.carLength) continue;

      const leader = bAhead ? b : a;
      const trailer = bAhead ? a : b;
      const overlap = PHYSICS.carLength - gap;
      leader.pushedFor = 0.25;
      // Judge the hit by how fast the cars came together, never by how fast
      // they were going: two cars touching at 60 m/s with nothing between
      // them is a kiss, not a crash.
      const closing = trailer.speed - leader.speed;
      const relLat = Math.abs(laneLateralSpeed(track, trailer) - laneLateralSpeed(track, leader));
      // Mostly alongside, the cars meet flank to flank and the sideways speed
      // is the hit. Nose to tail the bumpers meet square: the closing speed
      // is the hit and the sideways motion only scrubs along the bumper.
      const alongside = gap < PHYSICS.carLength * 0.5;
      const ram = Math.max(0, closing);
      const impact = alongside ? Math.hypot(ram, relLat) : ram + 0.15 * relLat;
      // How hard the struck car is shoved sideways: all of a flank hit, but
      // only a slice of a square ram, which mostly pushes along the slot.
      const kick = alongside ? impact : 0.35 * ram + 0.15 * relLat;

      if (leader.pitTimer > 0) {
        // A car in the mechanic's hands is pinned at its box: the marshal
        // holds it, so the queue behind stops rather than shoving it
        // through its own pit stop.
        trailer.speed = Math.min(trailer.speed, leader.speed);
      } else if (closing > 0) {
        // Inelastic nudge: the closing speed is shared between two equal
        // masses, with a hint of bounce so the pair parts again unless the
        // trailer keeps pressing. Sustained throttle from behind re-closes
        // the gap every frame, so the trailer's motor ends up driving both
        // cars while the leader's own drag resists.
        const share = (1 + PHYSICS.pushRestitution) / 2 * closing;
        // The push is applied after both cars were speed-limited this frame,
        // so cap it here too: a shove never lifts a car past the top speed.
        const leaderTop = PHYSICS.maxSpeed * setupFactors(leader.setup).topSpeed * draftBoost(leader)
          * pushFactors(leader).topSpeed;
        // Without rear knock-offs a shove never lifts the car ahead past the
        // speed its slot can hold here: the trailer's excess is simply lost,
        // so ramming a rival into a corner cannot throw it out.
        const leaderCap = ctx.rearKnockOff ? leaderTop : Math.min(leaderTop, shoveLimit(track, leader));
        leader.speed = Math.min(leader.speed + share, Math.max(leader.speed, leaderCap));
        trailer.speed -= share;
      }

      trailer.s = track.wrapS(trailer.s - overlap);
      // Do not touch prevS: overwriting it here would erase a genuine start-line
      // crossing in the same frame (checkLap already rejects false laps using
      // forwardDistance).
      trailer.world = track.pointAt(trailer.s, trailer.lateral);
      trailer.worldAngle = track.headingAt(trailer.s) + laneYaw(track, trailer);

      if (trailer.contactCooldown > 0 || leader.contactCooldown > 0) continue;
      // Shoving a stalled car (driver disconnected or stuck) out of the way
      // is not a racing incident, even while switching lanes to get past it.
      if ((leader.idleFor ?? 0) > PHYSICS.stallTime) continue;
      // The speed-limited box lane has no racing incidents: cars sorting
      // themselves between the two box lines just queue.
      if (trailer.inPit && leader.inPit) continue;
      const unsafeChange = (trailer.laneT > 0.02 && trailer.laneT < 0.98)
        || (leader.laneT > 0.02 && leader.laneT < 0.98);
      // The event layer is for genuine hits only: a side-swipe during a lane
      // change, or ramming the car ahead at real closing speed. Rolling up
      // gently and settling into a push is racing, not an incident.
      const incident = unsafeChange ? impact >= PHYSICS.incidentSpeed : closing >= PHYSICS.pushBashSpeed;
      if (!incident) continue;
      // The driver who swerved is to blame: a car that changes lanes across
      // the nose of the one behind it earns the penalty, not the innocent car
      // that was simply following its own slot. A plain ram is the rammer's.
      const trailerChanging = trailer.laneT > 0.02 && trailer.laneT < 0.98;
      const culprit = unsafeChange && !trailerChanging ? leader : trailer;
      const victim = culprit === trailer ? leader : trailer;
      // Hit from behind with rear knock-offs off: the car ahead rides it out.
      const spared = !ctx.rearKnockOff && victim === leader;

      // Scrub and grip loss grow with the hit; a firm one costs the full price.
      const severity = clamp(impact / PHYSICS.knockOffSpeed, 0.35, 1);
      trailer.speed *= 1 - 0.3 * severity;
      trailer.gripPenalty = Math.max(trailer.gripPenalty, 2.4 * severity);
      trailer.slide = Math.max(trailer.slide, 0.3 * severity);
      if (!spared) {
        leader.speed *= 1 - 0.15 * severity;
        leader.gripPenalty = Math.max(leader.gripPenalty, 1.4 * severity);
        leader.slide = Math.max(leader.slide, 0.2 * severity);
      }
      trailer.contactCooldown = 1.2;
      leader.contactCooldown = 0.8;

      ctx.onContact?.(trailer, leader, unsafeChange ? culprit : null);
      if (unsafeChange) {
        ctx.addPenalty(culprit, 5, 'Unsafe lane change — contact');
        ctx.emit(`${culprit.name} hits ${victim.name} while changing lanes (+5s)`, 'penalty');
      } else {
        ctx.emit(`${trailer.name} bumps ${leader.name}`, 'warn');
      }
      // Off the slot only when the kick beats what the car's grip can still
      // hold: never from a touch, rarely on a straight, easily for a car
      // already on the limit mid-corner. Nose to tail the trailer takes the
      // hit on its nose, right where the guide blade holds it.
      const trailerNose = !alongside;
      const victimOff = !spared && kick > knockOffThreshold(track, victim, victim === trailer && trailerNose);
      const culpritOff = kick > knockOffThreshold(track, culprit, culprit === trailer && trailerNose);
      if (victimOff) deslot(victim, ctx, `Knocked off by ${culprit.name}`);
      if (culpritOff) deslot(culprit, ctx, `Tangled with ${victim.name}`);
    }
  }
}

function stepDeslotted(car: CarState, dt: number, ctx: PhysicsContext): void {
  car.deslotTime += dt;

  // Off the slot the car skates across the plastic on its tyres and body:
  // sliding friction scrubs speed quickly and the spin dies out.
  const speed = Math.hypot(car.worldVel.x, car.worldVel.z);
  if (speed > 1e-4) {
    const next = Math.max(0, speed - (PHYSICS.offSlotFriction + speed * PHYSICS.offSlotDrag) * dt);
    car.worldVel.x *= next / speed;
    car.worldVel.z *= next / speed;
  }
  // In the air nothing scrubs the speed or the spin; on a surface the
  // friction above does.
  if (car.falling && speed > 1e-4) {
    const before = Math.hypot(car.worldVel.x, car.worldVel.z);
    const keep = speed * Math.exp(-0.15 * dt);
    if (before > 1e-4) { car.worldVel.x *= keep / before; car.worldVel.z *= keep / before; }
  }
  car.world = { x: car.world.x + car.worldVel.x * dt, z: car.world.z + car.worldVel.z * dt };
  keepOnTable(car, ctx.track);
  hitObstacles(car, ctx);
  car.worldAngle = wrapAngle(car.worldAngle + car.spin * dt);
  if (!car.falling) car.spin *= Math.exp(-2.6 * dt);

  // What is under the car: the bridge deck it is skidding on, or the table.
  const deck = deckBelow(car, ctx.track);
  const floor = deck ?? 0;
  if (!car.falling && car.worldY > floor + 0.05) {
    // Went over the edge of the deck (or off the end of a ramp): it drops.
    car.falling = true;
    car.worldVelY = 0;
    // Tipping over the edge: the side that leaves first drops, so the roof
    // rolls toward the drop and the nose dips the way it is travelling.
    const side = sideVelocity(car);
    const fwd = forwardVelocity(car);
    car.rollVel = (car.rollVel ?? 0) + Math.sign(side || 1) * (2.2 + Math.abs(side) * 0.12);
    car.pitchVel = (car.pitchVel ?? 0) - Math.sign(fwd) * Math.min(3, Math.abs(fwd) * 0.08);
  }
  if (car.falling) {
    car.worldVelY -= PHYSICS.gravity * dt;
    car.worldY += car.worldVelY * dt;
    if (car.worldY <= floor) {
      car.worldY = floor;
      const impact = -car.worldVelY;
      if (impact > 7) {
        // Bounce: plastic body on a hard table. The landing knocks speed off
        // and turns some of the drop into tumbling.
        car.worldVelY = impact * 0.22;
        car.worldVel.x *= 0.5;
        car.worldVel.z *= 0.5;
        car.spin *= 0.6;
        car.rollVel = (car.rollVel ?? 0) * 0.55 + Math.sign(car.rollVel || 1) * impact * 0.08;
        car.pitchVel = (car.pitchVel ?? 0) * 0.5;
      } else {
        car.worldVelY = 0;
        car.falling = false;
        car.worldVel.x *= 0.35;
        car.worldVel.z *= 0.35;
        car.rollVel = (car.rollVel ?? 0) * 0.5;
        car.pitchVel = (car.pitchVel ?? 0) * 0.4;
      }
    }
  } else {
    car.worldY = floor;
  }
  stepBodyPose(car, dt);

  // A marshal puts the car back in the slot where it came off — but not while
  // it is still in mid-air.
  if (!car.falling && car.deslotTime >= PHYSICS.autoReslotDelay) {
    placeOnTrack(car, ctx.track, car.s, car.lane);
    ctx.emit(`${car.name} reslotted by the marshal`, 'good');
  }
}

/** Sideways speed of a free car in its own frame (+ toward its left/+Z side). */
function sideVelocity(car: CarState): number {
  return -car.worldVel.x * Math.sin(car.worldAngle) + car.worldVel.z * Math.cos(car.worldAngle);
}

function forwardVelocity(car: CarState): number {
  return car.worldVel.x * Math.cos(car.worldAngle) + car.worldVel.z * Math.sin(car.worldAngle);
}

/**
 * Height of the elevated road surface under a deslotted car, or null when
 * the car is over the table. Follows the car along the lap from where it
 * came off (`slideS`), so on a figure-eight it is the deck it is actually
 * skidding on, not the road underneath.
 */
function deckBelow(car: CarState, track: TrackModel): number | null {
  let s = car.slideS ?? car.s;
  for (let i = 0; i < 3; i++) {
    const sample = track.sampleAt(s);
    const along = (car.world.x - sample.pos.x) * sample.tangent.x + (car.world.z - sample.pos.z) * sample.tangent.z;
    if (Math.abs(along) < 0.01) break;
    s = track.wrapS(s + clamp(along, -20, 20));
  }
  car.slideS = s;
  const sample = track.sampleAt(s);
  const lateral = (car.world.x - sample.pos.x) * sample.normal.x + (car.world.z - sample.pos.z) * sample.normal.z;
  const half = track.map.width / 2;
  // The raised side of a banked turn carries on as a shelf and an embankment
  // down to the ground, so a car sliding off it rides down the bank.
  const banked = track.bankRaisedSide(s) === Math.sign(lateral);
  const edge = half + (banked ? track.bankFootprint(s) : PHYSICS.deckOverhang + PHYSICS.deckTipMargin);
  if (Math.abs(lateral) > edge) return car.falling ? deckCaught(car, track) : null;
  const y = track.surfaceY(s, banked ? lateral : clamp(lateral, -half, half));
  if (y < 0.15) return null;
  // A car skidding along its own road follows the surface up a ramp or a
  // climb (the change per step is small); a falling car only lands on a
  // deck it comes down onto from above.
  if (car.falling ? car.worldY < y - 0.6 : Math.abs(y - car.worldY) > 1.5) return null;
  return y;
}

/**
 * A car dropping off its own deck can come down on another one below it —
 * the next leg of a switchback ladder, the lower level of a stacked bridge —
 * instead of falling through it to the table. Returns that deck's height and
 * makes it the one the car skids along from now on, or null over open air.
 */
function deckCaught(car: CarState, track: TrackModel): number | null {
  const p = track.project(car.world);
  const half = track.map.width / 2;
  if (Math.abs(p.lateral) > half + PHYSICS.deckOverhang) return null;
  const y = track.surfaceY(p.s, clamp(p.lateral, -half, half));
  if (y < 0.15 || car.worldY < y - 0.6) return null;
  car.slideS = p.s;
  return y;
}

/**
 * Roll and pitch of a free car. In the air it tumbles freely; on a surface a
 * box-shaped body is stable on its wheels or its roof and unstable on its
 * side (the sin 2θ term), so a hard enough roll ends with the car upside
 * down — the marshal flips it back.
 */
function stepBodyPose(car: CarState, dt: number): void {
  let roll = car.roll ?? 0;
  let pitch = car.pitch ?? 0;
  let rollVel = car.rollVel ?? 0;
  let pitchVel = car.pitchVel ?? 0;
  if (car.falling) {
    rollVel *= Math.exp(-0.3 * dt);
    pitchVel *= Math.exp(-0.3 * dt);
  } else {
    rollVel += (-22 * Math.sin(2 * roll) - 7 * rollVel) * dt;
    pitchVel += (-30 * Math.sin(2 * pitch) - 9 * pitchVel) * dt;
  }
  roll = wrapAngle(roll + rollVel * dt);
  pitch = wrapAngle(pitch + pitchVel * dt);
  car.roll = roll;
  car.pitch = pitch;
  car.rollVel = rollVel;
  car.pitchVel = pitchVel;
}

/** Put a deslotted car straight back into a given lane at arc length s. */
export function placeOnTrack(car: CarState, track: TrackModel, s: number, lane: number): void {
  car.deslotted = false;
  car.deslotTime = 0;
  car.s = track.wrapS(s);
  car.prevS = car.s;
  car.speed = 0;
  car.slide = 0;
  car.laneWish = 0;
  car.laneT = 0;
  car.laneCooldown = 0.5;
  // Narrow enough to hide only the snap of the marshal's drop. A car put
  // back just before the line can still register the crossing after this.
  car.recoverGrace = 0.15;
  car.worldVel = { x: 0, z: 0 };
  car.worldY = track.sampleAt(s).y;
  car.worldVelY = 0;
  car.falling = false;
  car.spin = 0;
  car.roll = 0;
  car.rollVel = 0;
  car.pitch = 0;
  car.pitchVel = 0;
  car.lane = lane;
  car.targetLane = lane;
  car.inPit = track.isPitLane(lane);
  car.lateral = track.laneOffset(lane);
  car.world = track.pointAt(car.s, car.lateral);
  car.worldAngle = track.headingAt(car.s);
}

/**
 * Throw a car out of the slot. Momentum carries it along its current heading
 * — i.e. off the outside of the corner, roughly along the tangent — while the
 * tail steps out, so it spins in the direction of the turn (oversteer). A car
 * that loses it in a lane change flies toward the side it was moving to.
 */
export function deslot(car: CarState, ctx: PhysicsContext, reason: string): void {
  if (car.deslotted) return;
  const track = ctx.track;
  const sample = track.sampleAt(car.s);
  const k = sample.curvature;
  const yaw = laneYaw(track, car);
  const heading = track.headingAt(car.s) + yaw;
  const speed = car.speed;

  // Sideways velocity from a lane change in progress (along +normal).
  const latVel = laneLateralSpeed(track, car);
  // In a bend the slot was pulling the car toward the centre of curvature
  // (the -normal side when k > 0). Without it the car runs wide.
  const outward = Math.abs(k) > 2e-3 ? Math.sign(k) : Math.sign(latVel) || (ctx.random() < 0.5 ? -1 : 1);
  const runWide = clamp(Math.abs(k) * speed * 0.5, 0.06, 0.3) * speed;

  car.world = track.pointAt(car.s, car.lateral);
  // On a bridge the car first skids along the deck; it only drops once it
  // actually goes over the edge (see stepDeslotted).
  car.worldY = track.surfaceY(car.s, car.lateral);
  car.falling = false;
  car.worldVelY = 0;
  car.slideS = car.s;
  car.worldVel = {
    x: Math.cos(heading) * speed * 0.92 + sample.normal.x * (outward * runWide + latVel * 0.6),
    z: Math.sin(heading) * speed * 0.92 + sample.normal.z * (outward * runWide + latVel * 0.6),
  };
  car.worldAngle = heading;
  // Tail out: rotation in the turning direction (heading grows when k > 0);
  // in a lane change the nose swings toward the target side.
  const turnSign = Math.abs(k) > 2e-3 ? Math.sign(k) : -outward;
  car.spin = turnSign * (1.4 + speed * 0.07) * (0.85 + ctx.random() * 0.3);
  // The guide pin pops out and the body lurches onto its outside wheels:
  // the roof leans the way the car is sliding, and a really big moment can
  // roll it right over.
  car.roll = 0;
  car.pitch = 0;
  const side = sideVelocity(car);
  car.rollVel = Math.sign(side) * Math.min(9, Math.abs(side) * 0.16 + speed * 0.025) * (0.8 + ctx.random() * 0.4);
  car.pitchVel = 0;

  car.deslotted = true;
  delete car.push;
  car.deslotTime = 0;
  car.offCount++;
  car.speed = 0;
  car.slide = 1;
  car.cleanHold = car.exitBoost = 0;
  car.laneT = 0;
  car.targetLane = car.lane;
  car.contactCooldown = 0.5;
  car.pitRequest = false;
  ctx.addPenalty(car, ctx.deslotPenalty ?? PHYSICS.deslotPenalty, reason);
  ctx.emit(`${car.name} DESLOTTED — ${reason}!`, 'warn');
}

/**
 * Trees, tyre stacks, stands and posts are solid. The car is a capsule (its
 * length along the heading, rounded by half its width); on contact it is
 * pushed clear, loses most of its speed into the prop, and an off-centre hit
 * spins it round (and a hard one tips it), like a real car glancing off.
 */
export function hitObstacles(car: CarState, ctx: PhysicsContext): void {
  const obstacles = ctx.track.obstacles;
  if (!obstacles.length) return;
  const halfW = PHYSICS.carWidth / 2;
  const halfL = PHYSICS.carLength / 2 - halfW;
  const fx = Math.cos(car.worldAngle);
  const fz = Math.sin(car.worldAngle);
  for (const o of obstacles) {
    // Over the top of it (still high above after leaving a bridge).
    if (car.worldY > o.h) continue;
    const dx = o.x - car.world.x;
    const dz = o.z - car.world.z;
    const reach = o.r + halfW + halfL;
    if (dx * dx + dz * dz > reach * reach) continue;
    // Closest point of the car's spine to the obstacle's centre.
    const along = clamp(dx * fx + dz * fz, -halfL, halfL);
    const px = car.world.x + fx * along;
    const pz = car.world.z + fz * along;
    let nx = px - o.x;
    let nz = pz - o.z;
    const dist = Math.hypot(nx, nz);
    const minDist = o.r + halfW;
    if (dist >= minDist) continue;
    if (dist > 1e-6) { nx /= dist; nz /= dist; } else { nx = -fx; nz = -fz; }
    // Push the car out along the contact normal.
    const depth = minDist - dist;
    car.world = { x: car.world.x + nx * depth, z: car.world.z + nz * depth };
    // Velocity into the prop bounces back weakly; sliding along it scrubs.
    const vn = car.worldVel.x * nx + car.worldVel.z * nz;
    if (vn >= 0) continue;
    const impact = -vn;
    const tx = -nz;
    const tz = nx;
    const vt = car.worldVel.x * tx + car.worldVel.z * tz;
    const bounce = 0.25;
    const scrub = 0.55;
    car.worldVel = {
      x: nx * impact * bounce + tx * vt * scrub,
      z: nz * impact * bounce + tz * vt * scrub,
    };
    // Hitting it off-centre turns the car about the contact point.
    // Torque of the contact impulse about the car's centre (r × J, with
    // heading measured the same way round as atan2(z, x)).
    car.spin += along * impact * (fx * nz - fz * nx) * 0.45;
    car.spin = clamp(car.spin, -14, 14);
    // A big hit trips the car over the prop: the wheels stop against it
    // and the roof carries on toward it.
    if (impact > 8) {
      const side = -(nx * -fz + nz * fx);
      car.rollVel = (car.rollVel ?? 0) + Math.sign(side || 1) * Math.min(6, (impact - 8) * 0.25);
    }
  }
}

/**
 * The table has a raised rim: a car skidding into it stops against it and
 * bounces back a little instead of sliding off into thin air.
 */
function keepOnTable(car: CarState, track: TrackModel): void {
  const t = track.tableBounds();
  const pad = PHYSICS.carWidth * 0.6;
  const hit = (min: number, max: number, v: number): [number, boolean] =>
    v < min + pad ? [min + pad, true] : v > max - pad ? [max - pad, true] : [v, false];
  const [x, hitX] = hit(t.minX, t.maxX, car.world.x);
  const [z, hitZ] = hit(t.minZ, t.maxZ, car.world.z);
  car.world = { x, z };
  if (hitX) { car.worldVel.x *= -0.25; car.spin *= 0.5; }
  if (hitZ) { car.worldVel.z *= -0.25; car.spin *= 0.5; }
}
