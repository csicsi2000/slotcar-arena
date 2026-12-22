/** Shared types used across every subsystem. */
import type { Cosmetics } from './Cosmetics';
import type { RaceEvent } from '../game/RaceEvents';

import type { SectorTimes } from '../game/Sectors';

export interface Vec2 {
  x: number;
  z: number;
}

export type Theme = 'day' | 'dusk' | 'night';

export interface ElevationPoint {
  /** Fraction of the lap (0..1). */
  at: number;
  /** Height above the table in metres. */
  height: number;
}

export interface LaneChangeZone {
  /** Fraction of the lap (0..1) where the lane-change branch lines sit. */
  at: number;
  /** -1 = only toward the inside lane, +1 = only toward the outside lane, 0 = both. */
  dir: -1 | 0 | 1;
}

/**
 * A stretch of the lap with its own bank angle, overriding the map-wide
 * `banking` there. Inside the zone the tightest corner leans by `banking`
 * degrees and gentler ones proportionally less, exactly like the map-wide
 * value; 0 keeps the stretch flat. Zones may wrap past the start line
 * (`from` > `to`).
 */
export interface BankZone {
  /** Lap fraction (0..1) where the zone starts. */
  from: number;
  /** Lap fraction (0..1) where it ends. */
  to: number;
  /** Bank angle of the zone's tightest corner, degrees (0–30). */
  banking: number;
}

/** The portable, human-editable map file format (version 1). */
export interface MapDefinition {
  format: 'slotcar-map';
  version: 1;
  id: string;
  name: string;
  author: string;
  theme: Theme;
  /** Total drivable width of the main road, in metres. */
  width: number;
  /** Number of slot lanes across the road (normally 2). */
  laneCount: number;
  /** Closed-loop control points in world X/Z metres. */
  points: Vec2[];
  /** Fraction of the lap (0..1) where the pit lane starts / ends. */
  pit: { start: number; end: number };
  description?: string;
  /** Optional elevation profile for bridges and viaducts. */
  elevations?: ElevationPoint[];
  /** Optional lane-change points. */
  laneChanges?: LaneChangeZone[];
  /** Fraction of the lap where the safety car waits in its bay. */
  safetySpot?: number;
  /** Editor-managed: one entry per self-crossing of the centreline, ordered by
   * the arc length of its first pass. 'bridge' raises one pass over the other. */
  crossings?: CrossingMode[];
  /** Optional banked corners: the bank angle in degrees (0–30) that the
   * tightest corners lean in by; gentler corners lean proportionally less
   * and straights stay flat. Banking adds grip, so cars carry more speed. */
  banking?: number;
  /** Optional per-section overrides of `banking` (a flat infield inside a
   * banked bowl, say). Stretches outside every zone use `banking`. */
  bankZones?: BankZone[];
  /** Editor-managed: the set-piece list a piece-built track was made from,
   * so the piece editor can reopen it. Ignored by the game itself. */
  pieces?: TrackPiece[];
}

/** One section of a piece-built track, Carrera-style. */
export interface TrackPiece {
  kind: 'straight' | 'curve';
  /** Straights: length in metres. */
  length?: number;
  /** Curves: radius class 1 (tight) … 4 (sweeping) and the turn in degrees,
   * positive = left. */
  radius?: number;
  angle?: number;
  /** A lane-change point on this piece (straights only): 0 both ways,
   * 1 outward only, -1 inward only. */
  laneChange?: -1 | 0 | 1;
}

export type CrossingMode = 'bridge' | 'flat';

export interface TrackSample {
  pos: Vec2;
  tangent: Vec2;
  normal: Vec2;
  /** Arc length from the start line, in metres. */
  s: number;
  /** Signed curvature (1/radius). Positive = turning toward the normal. */
  curvature: number;
  /** Height above the table, in metres. */
  y: number;
}

export interface Projection {
  s: number;
  /** Signed distance from the centreline along the normal. */
  lateral: number;
  distance: number;
}

export interface CarInput {
  /** Analog throttle from 0 (coasting) to 1 (full power). */
  throttle: number;
  /** Hold to switch lanes at the next lane-change point (Carrera style).
   * Works for the pit ("box") lane too — it is just another lane. */
  laneChangeHeld: boolean;
  /** Internal/AI pit request. Human players enter the box with laneChangeHeld
   * at the painted pit-entry line — there is no separate pit control. */
  pitToggle: boolean;
  /** Hold to sound the horn. Purely cosmetic — every client hears it. */
  horn: boolean;
  /** One-shot result of a pit-stop quick-time event, judged on the driver's
   * own screen (see PitQte): 0 none, 1 miss, 2 good, 3 perfect. Like
   * pitToggle it is consumed by the frame that reads it. */
  pitQte?: number;
  /** Hold for push-to-pass: extra voltage from the boost budget, or the DRS
   * flap in a zone the car is eligible for (see game/PushToPass). The host
   * owns the budget and the eligibility; this is only the driver's wish. */
  boost?: boolean;
}

export function emptyInput(): CarInput {
  return {
    throttle: 0, laneChangeHeld: false, pitToggle: false, horn: false, pitQte: 0, boost: false,
  };
}

/**
 * A car's tuning, chosen in the garage. Both values run 0..1 with 0.5 the
 * balanced default. A stronger magnet pulls the car into the slot (more
 * corner grip) but drags on the rails (lower top speed, faster tyre wear);
 * a short gear launches hard out of corners but runs out of revs on the
 * straights, a long gear the opposite.
 */
export interface CarSetup {
  magnet: number;
  gear: number;
}

export const DEFAULT_SETUP: CarSetup = { magnet: 0.5, gear: 0.5 };

/** Clamp an untrusted setup (storage, network) into range. */
export function sanitizeSetup(raw: unknown): CarSetup {
  const r = (raw ?? {}) as Partial<CarSetup>;
  const unit = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 1) : 0.5);
  return { magnet: unit(r.magnet), gear: unit(r.gear) };
}

/** What a setup does to the car, as multipliers on the base physics. */
export function setupFactors(setup: CarSetup | undefined): {
  grip: number; topSpeed: number; accel: number; wear: number;
} {
  const m = setup ? clamp(setup.magnet, 0, 1) : 0.5;
  const g = setup ? clamp(setup.gear, 0, 1) : 0.5;
  // Every factor is exactly 1 at the default (0.5 / 0.5) setup. The numbers
  // come from a lap-time sweep over every built-in circuit at 3, 8 and 20
  // laps (tests/setup-balance.test.ts): no grid setup is fastest everywhere.
  //
  // Diminishing returns on the magnet: grip follows a concave curve, so the
  // first half of the range buys three times the grip of the second half.
  // A weak magnet is quicker on flowing circuits (less drag, gentler wear)
  // but deslots far more easily; a strong one wins the twisty ones.
  const pull = 1 - (1 - m) * (1 - m);
  return {
    grip: 0.7 + 0.4 * pull,
    // A little magnetic drag; gearing trades ~9% top speed for a big swing
    // in acceleration, so short gears win tight circuits and long gears
    // the fast ones.
    topSpeed: (1 + 0.03 * (0.5 - m)) * (1 + 0.09 * (g - 0.5)),
    accel: 1 + 0.5 * (0.5 - g),
    // Strong magnets scrub the tyres much faster, so the grip advantage
    // fades over a long race instead of lasting the whole distance.
    wear: 1 + 0.8 * (m - 0.5),
  };
}

export interface Penalty {
  seconds: number;
  reason: string;
  lap: number;
}

export interface CarState {
  id: number;
  name: string;
  colorIndex: number;
  /** Body style (index into CAR_DESIGNS), chosen independently of the paint. */
  design: number;
  /** Unlocked looks and horn (finish, livery, number, horn sound). */
  cosmetics?: Cosmetics;
  /** True while the driver holds the horn. */
  horn: boolean;
  /** True for AI drivers: they never ready up and never jump the start. */
  robot: boolean;
  /** Garage setup: magnet strength and gear ratio. */
  setup: CarSetup;
  /** Set once this car false-starts at the lights: it is demoted to the back
   * of the grid and its throttle is ignored until lights out. */
  jumpStart: boolean;
  /** Arc length along the centreline. */
  s: number;
  prevS: number;
  speed: number;
  lane: number;
  targetLane: number;
  laneT: number;
  laneCooldown: number;
  /** Seconds left on a lane-change request, so a short press is never lost
   * between two simulation frames. */
  laneWish: number;
  /** Preferred direction at a two-way lane-change point; alternates. */
  laneDir: 1 | -1;
  /** Seconds left before another automatic pit-lane merge may be announced. */
  mergeCooldown: number;
  /** Brief grace period after recovery to avoid a false lap crossing. */
  recoverGrace: number;
  lateral: number;
  inPit: boolean;
  deslotted: boolean;
  /** Free 2D state while deslotted. */
  world: Vec2;
  worldVel: Vec2;
  /** Height above the table while deslotted — a car falling off a bridge
   * keeps its elevation until gravity brings it down to the table. */
  worldY: number;
  worldVelY: number;
  falling: boolean;
  worldAngle: number;
  spin: number;
  /** Body roll (about the car's own nose-to-tail axis, + tips the roof
   * toward the car's left/+Z side) and pitch (+ = nose up) while deslotted.
   * A car can end up on its side or its roof until the marshal comes. */
  roll?: number;
  rollVel?: number;
  pitch?: number;
  pitchVel?: number;
  /** Where along the lap a deslotted car is skidding (the marshal still puts
   * it back at `s`), used to keep it on a bridge deck until it goes over
   * the edge. */
  slideS?: number;
  lap: number;
  lapStartTime: number;
  lastLap: number;
  bestLap: number;
  laps: number[];
  totalTime: number;
  penalties: Penalty[];
  finished: boolean;
  finishTime: number;
  position: number;
  /** Prevents the same contact from firing penalties every frame. */
  contactCooldown: number;
  /** Clean-exit bookkeeping (see stepCleanExit in CarPhysics). */
  cleanHold?: number;
  exitBoost?: number;
  /** 0..1 accumulated tyre/mechanical wear; reduces grip. */
  wear: number;
  /** Seconds of reduced grip after a bump; also decays. */
  gripPenalty: number;
  /** 0..1 slip amount; 1 means fully sliding. */
  slide: number;
  /** Seconds the controller has been released (0 while driving). */
  idleFor?: number;
  /** Seconds left of being pushed from behind (refreshed every contact). */
  pushedFor?: number;
  /** Seconds since the car deslotted, used for automatic AI recovery. */
  deslotTime: number;
  /** Count of deslots, used by the safety-car director. */
  offCount: number;
  /** 0..1 fuel left in the tank. An empty tank limits power. */
  fuel: number;
  /** Armed at the pit-entry line by a lane-change press (or by an AI pit call). */
  pitRequest: boolean;
  /** Seconds of pit service left while stationary in the box. */
  pitTimer: number;
  /** Set once the car has been serviced on this visit to the box lane. */
  serviced: boolean;
  /** Pit-crew events still to be hit before the car may leave its box. */
  pitJobs?: number;
  /** Joker-lap race: the mandatory pit stop has been served. */
  jokerDone?: boolean;
  /** Seconds the car has stood in its box this stop (crew release timeout). */
  pitStand?: number;
  /** Warning flags so low-fuel / worn-tyre messages are sent only once per stint. */
  fuelWarned: boolean;
  /** Set when the car turns into the box lane: the lane-change control must
   * be released before it counts again, so the hold that took the car into
   * the box does not also send it onto the second box line. */
  laneLatch: boolean;
  /** Seconds since this car took the chequered flag. */
  finishedFor: number;
  /** A finished car is lifted off the track so it cannot hide the drivers
   * who are still racing. */
  parked: boolean;
  /** 0..1 slipstream from a car close ahead: less drag, more top speed. */
  draft?: number;
  /** 0..1 bump-drafting: coupled bumper to bumper, both cars go faster. */
  tandem?: number;
  /** Safety car: the speed limit the train puts on this car (unset when the
   * safety car is in), its role and its place in the queue. */
  scLimit?: number;
  scRole?: 'delta' | 'train' | 'wave' | 'restart';
  scPlace?: number;
  /** Tyre temperature, 0 cold … 1 working (unset = warm). Tyres cool off
   * behind the safety car and cost a little grip until they come back in. */
  tyreTemp?: number;
  /** Push-to-pass (game/PushToPass): seconds of boost left in the budget
   * (boost races), eligibility for the DRS zone ahead (DRS races), and
   * which one is working on the car this frame. Host-owned. */
  boostLeft?: number;
  drsArmed?: boolean;
  push?: 'boost' | 'drs';
  /** Pursuit race: who this car chases and who chases it, and the live gap
   * (host-side, refreshed every frame; see game/Pursuit.ts). */
  pursuit?: CarPursuit;
  pursuitGap?: PursuitGap;
}

/** Pursuit race: a car's place in the chase. Changes only on a catch, so it
 * rides the snapshots as a slow field. */
export interface CarPursuit {
  /** Car being chased (-1 when this car is out or alone). */
  target: number;
  /** Car chasing this one (-1 when out or alone). */
  chaser: number;
  /** 1 for the first car caught, 2 for the next…; absent while running. */
  out?: number;
}

/** Pursuit race: the live gap to the target (changes every frame). */
export interface PursuitGap {
  /** Metres to the target along the track. */
  gap: number;
  /** The same gap in seconds at this car's pace. */
  time: number;
  /** Ground gained on the target since a fair start, metres (penalties
   * count against it). */
  gained: number;
}

/** Pursuit race state, replicated in every snapshot's session (a slow
 * field: it changes on a catch). Cars chase round the lap from equal gaps;
 * a car caught by its chaser is out. */
export interface PursuitState {
  /** Car ids round the lap in start order: each chases the next (the last
   * chases the first). */
  order: number[];
  /** Start slot (unwrapped arc length) per order index: evenly spaced,
   * a slot on a hazard nudged by a few metres at most. */
  start: number[];
  /** Jump-start setback per order index, metres behind the slot. */
  setback: number[];
  /** Even start gap between neighbours: lap length / cars. */
  spacing: number;
  /** Laps (of the furthest car still running) after which the chase times
   * out. */
  lapLimit: number;
  /** Race lap under way (1-based, the furthest car still running). */
  lap: number;
  /** Cars caught, in elimination order (`by` -1: retired, left the room). */
  out: { id: number; by: number; lap: number; at: number }[];
  /** Set once the chase is over. */
  winner?: number;
  /** The chase ran out of laps: the result is decided by ground gained. */
  timeout?: boolean;
}

export interface CarVisual {
  id: number;
  name: string;
  colorIndex: number;
  /** Body style (index into CAR_DESIGNS). Older peers omit it: the renderer
   * then falls back to the classic colour-derived style. */
  design?: number;
  /** Finish, livery, racing number and horn sound. Older peers omit it. */
  cosmetics?: Cosmetics;
  /** True while this car's horn is sounding. */
  horn?: boolean;
  /** Round-trip time to the host in ms (remote human drivers only). */
  ping?: number;
  /** Host: the newest input sequence number it has applied for this
   * (guest) car, so the guest can replay what is still unacknowledged. */
  ack?: number;
  /** Garage setup, so a guest predicts its own car with the right physics. */
  setup?: CarSetup;
  /** A time-trial ghost: drawn translucent, never collides. */
  ghost?: boolean;
  /** Host: a connected guest drives this car (host migration picks the
   * successor among them). */
  human?: boolean;
  s: number;
  lateral: number;
  speed: number;
  inPit: boolean;
  deslotted: boolean;
  world: Vec2;
  worldY: number;
  falling: boolean;
  worldAngle: number;
  /** Deslotted body roll and pitch (radians); absent = upright. */
  roll?: number;
  pitch?: number;
  /** Normalised grip demand / available grip (1 = at the deslot threshold). */
  gripLoad: number;
  lane: number;
  /** Branch state, so a guest predicting its own car can resume a lane
   * change mid-branch instead of restarting it. Older hosts omit them. */
  targetLane?: number;
  laneT?: number;
  laneCooldown?: number;
  laneWish?: number;
  laneLatch?: boolean;
  /** Pit service already done this visit (box lane). */
  serviced?: boolean;
  lap: number;
  position: number;
  bestLap: number;
  lastLap: number;
  laps: number[];
  penalties: number;
  wear: number;
  slide: number;
  finished: boolean;
  fuel: number;
  pitRequest: boolean;
  /** Seconds left of an ongoing pit stop (0 when not stopped in the box). */
  pitTimer: number;
  /** Joker-lap race: true once this car has served its joker stop. */
  jokerDone?: boolean;
  /** Yaw relative to the track tangent (lane changes), in radians. */
  yawOffset: number;
  /** True while this driver is serving a jump-start demotion: the car sits
   * at the back of the grid with a dead throttle until the lights go out. */
  jumpStart: boolean;
  /** Finished and lifted off the track: not drawn. Older hosts omit it. */
  parked?: boolean;
  /** Slipstream (0..1) and bump-draft tandem (0..1). Older hosts omit them. */
  draft?: number;
  tandem?: number;
  /** Safety car: the speed limit the train puts on this car (unset when the
   * safety car is in), its role and its place in the queue. */
  scLimit?: number;
  scRole?: 'delta' | 'train' | 'wave' | 'restart';
  scPlace?: number;
  /** Tyre temperature, 0 cold … 1 working (unset = warm). Tyres cool off
   * behind the safety car and cost a little grip until they come back in. */
  tyreTemp?: number;
  /** Push-to-pass: boost seconds left, DRS eligibility, and what is active
   * this frame. Only sent in push-to-pass races; older hosts omit them. */
  boostLeft?: number;
  drsArmed?: boolean;
  push?: 'boost' | 'drs';
  /** Sector splits and their colours, timed on the host (see Sectors.ts).
   * Older hosts omit them. */
  sectors?: SectorTimes;
  /** Pursuit race: the chase as this car sees it (slow) and its live gap to
   * its target (fast). Older hosts omit them. */
  pursuit?: CarPursuit;
  pursuitGap?: PursuitGap;
}

export type SessionType = 'practice' | 'qualifying' | 'race';
export type SessionPhase = 'idle' | 'countdown' | 'running' | 'finished';

export interface SessionState {
  type: SessionType;
  phase: SessionPhase;
  countdown: number;
  clock: number;
  timeLimit: number;
  totalLaps: number;
  results: ResultRow[];
  startTime: number;
  /** F1 start: how many of the five red lights are lit (0–5). For races in
   * the countdown phase; 0 again once the lights have gone out. */
  startLights: number;
  /** Fuel burn / tyre wear multiplier for this session, scaled to the race
   * length so every race of five laps or more needs one stop. */
  consumption?: number;
  /** Race start: each driver's reaction to lights out, seconds, in the
   * order they reacted. `jump` marks a driver demoted for a false start. */
  reactions?: { carId: number; time: number; jump?: boolean }[];
  /** Joker-lap race: no fuel burn or tyre wear, but every car must serve one
   * pit stop (the joker) before the flag. Older hosts omit it. */
  joker?: boolean;
  /** Push-to-pass race (game/PushToPass): which variant is on, and the boost
   * budget every car started with, in seconds. Unset: no push-to-pass. */
  pushToPass?: 'boost' | 'drs';
  boostBudget?: number;
  /** Fastest split of anyone per sector this session (0 = none yet). */
  bestSectors?: number[];
  /** Pursuit race: the chase. Older hosts omit it. */
  pursuit?: PursuitState;
  /** Pursuit race: metres each car (per `pursuit.order` index) has covered
   * since it was staged, so a migrating host carries the chase on. */
  pursuitDist?: number[];
}

/** Race format: the classic fuel-and-tyres race, a karting-style joker
 * race where one pit stop is mandatory and unserved jokers are forced in
 * on the last chance before the flag, or a pursuit where cars start spread
 * round the lap and a car caught by its chaser is out. */
export type RaceMode = 'classic' | 'joker' | 'pursuit';

export const RACE_MODE_OPTIONS: { id: RaceMode; label: string; hint: string }[] = [
  { id: 'classic', label: 'Classic', hint: 'Fuel burns and tyres wear: stop when you need to.' },
  { id: 'joker', label: 'Joker lap', hint: 'No fuel or tyre wear, but everyone has 1 pit to go: make one stop. Skip it and you are sent in on the last lap.' },
  { id: 'pursuit', label: 'Pursuit', hint: 'Cars start spread evenly round the lap. Catch the car ahead (touch it in your lane or pass it in the other) and it is out; last car running wins. No fuel or tyre wear.' },
];

/** Push-to-pass: a race option independent of the race mode. Boost gives
 * every car a small budget of extra voltage; DRS opens a drag-cutting flap
 * in zones on the longest straights for a car within a second of the car
 * ahead at the detection line. Never in time trial. */
export type PushToPass = 'off' | 'boost' | 'drs';

export const PUSH_TO_PASS_OPTIONS: { id: PushToPass; label: string; hint: string }[] = [
  { id: 'off', label: 'Off', hint: 'No push-to-pass.' },
  { id: 'boost', label: 'Boost', hint: 'Every car has a few seconds of extra voltage per race: hold BOOST for more top speed and acceleration. Boosting into a corner deslots you.' },
  { id: 'drs', label: 'DRS', hint: 'Within 1 s of the car ahead at a detection line, hold BOOST in the DRS zone that follows to cut drag and gain top speed.' },
];

/** Race distance: a number of laps, or a timed race in minutes. */
export interface RaceLength {
  laps: number;
  minutes: number;
}

export const RACE_LENGTH_OPTIONS: { id: string; label: string; length: RaceLength }[] = [
  { id: 'l3', label: '3 laps (sprint, no stop)', length: { laps: 3, minutes: 0 } },
  { id: 'l5', label: '5 laps', length: { laps: 5, minutes: 0 } },
  { id: 'l8', label: '8 laps', length: { laps: 8, minutes: 0 } },
  { id: 'l12', label: '12 laps', length: { laps: 12, minutes: 0 } },
  { id: 'l20', label: '20 laps (endurance)', length: { laps: 20, minutes: 0 } },
  { id: 't3', label: '3 minutes', length: { laps: 0, minutes: 3 } },
  { id: 't5', label: '5 minutes', length: { laps: 0, minutes: 5 } },
  { id: 't10', label: '10 minutes', length: { laps: 0, minutes: 10 } },
];

export interface ResultRow {
  carId: number;
  name: string;
  colorIndex: number;
  position: number;
  bestLap: number;
  totalTime: number;
  penaltyTime: number;
  /** Wall-clock crossing time (including penalties), used to order finishers. */
  finishTime: number;
  finished: boolean;
  laps: number;
  lapTimes: number[];
  /** Session statistics for the results tabs. All optional: older hosts
   * (and practice laps before any were recorded) simply leave them out. */
  /** Starting grid slot (races only, 1 = pole). */
  grid?: number;
  /** Race position at the end of each completed lap. */
  lapPositions?: number[];
  /** Seconds the car stood in its box, per pit stop. */
  pitStops?: number[];
  /** Highest speed reached, m/s. */
  topSpeed?: number;
  /** Times the car came off the slot. */
  deslots?: number;
  /** Pursuit race: how this car's chase ended. */
  pursuit?: {
    /** Elimination number (1 = first caught); absent for cars still running at the end. */
    out?: number;
    /** Car that caught it, and its name. */
    by?: number;
    byName?: string;
    /** Race lap it was caught on. */
    lap?: number;
    /** Ground gained on its target, metres (timeout ranking). */
    gained?: number;
    /** The chase timed out (survivors ranked by ground gained). */
    timeout?: boolean;
  };
}

export interface SafetyCarState {
  active: boolean;
  s: number;
  speed: number;
  duration: number;
  remaining: number;
  reason: string;
  /** Where the safety car waits between deployments. */
  spotS: number;
  /** True while driving from its bay to join the track. */
  deploying: boolean;
  /** Lateral offset of the safety car (its own lane while in the bay). */
  lateral: number;
  /** parked in its lane, deploying out of it, pacing the field or returning. */
  phase: 'parked' | 'deploying' | 'pacing' | 'returning';
  /** Whether the race director may deploy the safety car at all. */
  enabled: boolean;
  /** Called, but still in its bay waiting to pull out ahead of the leader. */
  hold?: boolean;
  /** "Safety car in this lap": the queue holds until the leader crosses the
   * line, then the green flag. */
  restart?: boolean;
}

export interface GameEvent {
  id: number;
  text: string;
  kind: 'info' | 'warn' | 'penalty' | 'good';
  time: number;
}

/** The stages of an F1-style race weekend, run back to back. */
export type WeekendStage = 'practice' | 'qualifying' | 'grid' | 'race' | 'done';

/** Race-weekend progress broadcast in every snapshot so every client shows
 * the same stage, ready count and auto-advance countdown. */
export interface WeekendInfo {
  active: boolean;
  stage: WeekendStage | null;
  /** Car ids of drivers that have pressed READY in the current gated stage. */
  readyCarIds: number[];
  /** Car ids of every human driver (AI never readies up). */
  humanCarIds: number[];
  /** Seconds until the grid stage starts the race by itself (null elsewhere). */
  autoIn: number | null;
}

export interface RaceSnapshot {
  t: number;
  cars: CarVisual[];
  session: SessionState;
  safety: SafetyCarState;
  events: GameEvent[];
  grid: number[];
  mapId: string;
  weekend: WeekendInfo;
  /** Structured race events of the last few seconds (achievements,
   * awards). Older hosts omit them. */
  raceEvents?: RaceEvent[];
}

/** Overview = tabletop, follow = chase camera, driver = cockpit view. */
export type CameraMode = 'overview' | 'follow' | 'driver';
export type Difficulty = 'easy' | 'medium' | 'hard';

export interface LocalInputState extends CarInput {
  cameraMode: CameraMode;
}

/** Base magnet-downforce grip in g. Shared by the physics model, the HUD
 * corner warnings and the AI so re-tuning one cannot desync the others. */
export const BASE_GRIP = 5.3;

export const CAR_COLORS = [
  0xff3b5c, 0x3ba7ff, 0xffd23b, 0x4ee36a, 0xb46bff, 0xff8a3b, 0x00d8c8, 0xff5fb0,
];

/** Selectable body styles, in the order CarRenderer builds them. */
export const CAR_DESIGNS = [
  'Formula', 'GT coupé', 'Le Mans prototype', 'Muscle car',
  'Rally hatch', 'Can-Am roadster', 'Vintage cigar',
] as const;

/** The design a car gets when nobody chose one (AI, older peers). */
export function defaultDesign(colorIndex: number): number {
  return ((colorIndex % 4) + 4) % 4;
}

/** Clamp an untrusted design index (from storage or the network). */
export function sanitizeDesign(design: unknown, colorIndex = 0): number {
  return typeof design === 'number' && Number.isInteger(design) && design >= 0 && design < CAR_DESIGNS.length
    ? design
    : defaultDesign(colorIndex);
}

/** Clamp an untrusted paint index (from storage or the network). */
export function sanitizeColor(color: unknown, fallback = 0): number {
  return typeof color === 'number' && Number.isInteger(color) && color >= 0 && color < CAR_COLORS.length
    ? color
    : fallback;
}

export function formatTime(seconds: number): string {
  if (!isFinite(seconds) || seconds <= 0) return '--:--.---';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Normalised tyre-strain feedback, 0..1 — how close the car is to losing
 * grip. It does not wait for an actual slide: it starts building as soon as
 * the corner uses ~42% of the available grip, so the driver hears the limit
 * coming long before the car is in danger. One curve drives both the tyre
 * squeal and the smoke so the two effects always agree. `gripLoad` is
 * demand / available grip (1 = the slide threshold).
 */
export function skidIntensity(slide: number, gripLoad: number, speed: number): number {
  if (speed < 5) return 0;
  const speedFade = clamp(speed / 12, 0, 1);
  const strain = smoothstep((gripLoad - 0.42) / 0.43);
  const slip = clamp(slide, 0, 1);
  return Math.min(1, Math.max(slip, strain * 0.9)) * speedFade;
}

export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Yaw by which a car hangs its tail out in a corner, in heading radians and
 * signed toward the inside of the turn — the pivot-on-the-guide-pin look of a
 * real Carrera Digital 124. It does not wait for a sustained slide: the tail
 * starts stepping out as soon as the corner eats into the grip budget
 * (gripLoad 0.62 → 1.0), so a driver who is merely "a bit too fast" already
 * sees and feels the car drift, and the sustained `slide` state takes over
 * past the limit. One curve feeds the body yaw, the roll and the cockpit
 * camera so all three always agree.
 */
export function driftAngle(
  curvature: number,
  slide: number,
  gripLoad: number,
  speed: number,
  maxSpeed = 66,
): number {
  if (speed < 4 || Math.abs(curvature) < 1e-4) return 0;
  // Tail-out needs racing pace; below ~4 m/s a slot car just follows the slot.
  const speedFade = clamp((speed - 4) / 8, 0, 1);
  const approach = smoothstep((gripLoad - 0.62) / 0.38) * 0.62;
  const slip = Math.max(clamp(slide, 0, 1), approach);
  const magnitude = slip * (0.12 + 0.26 * clamp(speed / maxSpeed, 0, 1));
  return Math.sign(curvature) * magnitude * speedFade;
}

export function uid(prefix = ''): string {
  return prefix + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
}
