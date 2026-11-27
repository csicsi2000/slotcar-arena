import type { CarInput, CarState, GameEvent, Penalty, Vec2 } from '../core/types';
import { clamp, lerp, smoothstep, wrapAngle } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

export const PHYSICS = {
  maxSpeed: 46,
  acceleration: 17,
  brakeForce: 30,
  /** Lift-off deceleration — real slot cars have no brake, they just coast down. */
  coastDrag: 4.6,
  quadraticDrag: 0.006,
  pitSpeed: 15,
  laneChangeTime: 0.55,
  laneCooldown: 0.45,
  carLength: 4.6,
  carWidth: 1.65,
  /** Base grip in g before wear and bumps are applied. */
  grip: 1.75,
};

export interface PhysicsContext {
  track: TrackModel;
  cars: CarState[];
  canDrive: boolean;
  safetyActive: boolean;
  safetySpeed: number;
  addPenalty: (car: CarState, seconds: number, reason: string) => void;
  emit: (text: string, kind: GameEvent['kind']) => void;
  random: () => number;
}

export function createCar(
  id: number,
  name: string,
  colorIndex: number,
  track: TrackModel,
  s: number,
  lane: number,
): CarState {
  const lateral = track.laneOffset(lane);
  const pos = track.pointAt(s, lateral);
  return {
    id, name, colorIndex,
    s: track.wrapS(s),
    prevS: track.wrapS(s),
    speed: 0,
    lane,
    targetLane: lane,
    laneT: 0,
    laneCooldown: 0,
    lateral,
    inPit: false,
    deslotted: false,
    world: pos,
    worldVel: { x: 0, z: 0 },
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
    dragging: false,
    contactCooldown: 0,
    wear: 0,
    gripPenalty: 0,
    slide: 0,
    offCount: 0,
  };
}

export function penaltyTime(car: CarState): number {
  return car.penalties.reduce((sum, p: Penalty) => sum + p.seconds, 0);
}

/**
 * Grip demand in g. Combines corner curvature, the abruptness of the corner
 * entry (its angle) and the extra lateral load of a lane change.
 */
export function gripDemand(track: TrackModel, car: CarState): number {
  const kNow = Math.abs(track.curvatureAt(car.s));
  const kAhead = Math.abs(track.curvatureAt(track.wrapS(car.s + car.speed * 0.45)));
  const corner = car.speed * car.speed * kNow / 9.81;
  const entryAngle = Math.abs(kAhead - kNow) * car.speed * 0.22;
  const changing = car.laneT > 0.02 && car.laneT < 0.98;
  const laneChange = changing ? car.speed * (track.laneWidth / PHYSICS.laneChangeTime) / 9.81 : 0;
  return corner + entryAngle + laneChange;
}

export function gripAvailable(car: CarState): number {
  return PHYSICS.grip
    * (1 - clamp(car.wear, 0, 1) * 0.2)
    * (1 - clamp(car.gripPenalty * 0.22, 0, 0.6));
}

/** Main authoritative physics step for one car. */
export function stepCar(car: CarState, input: CarInput, dt: number, ctx: PhysicsContext): void {
  car.contactCooldown = Math.max(0, car.contactCooldown - dt);
  car.laneCooldown = Math.max(0, car.laneCooldown - dt);
  car.gripPenalty = Math.max(0, car.gripPenalty - dt);

  if (car.deslotted) {
    stepDeslotted(car, input, dt, ctx);
    return;
  }

  car.totalTime += ctx.canDrive ? dt : 0;

  if (ctx.canDrive && !car.finished) {
    car.speed += PHYSICS.acceleration * clamp(input.throttle, 0, 1) * dt;
    if (input.brake) car.speed -= PHYSICS.brakeForce * dt;
  }

  // No brake required: lifting off produces strong, speed-dependent deceleration.
  car.speed -= (PHYSICS.coastDrag + PHYSICS.quadraticDrag * car.speed * car.speed) * dt;

  if (car.inPit) car.speed = Math.min(car.speed, PHYSICS.pitSpeed);
  if (ctx.safetyActive) car.speed = Math.min(car.speed, ctx.safetySpeed);
  car.speed = clamp(car.speed, 0, PHYSICS.maxSpeed);
  if (car.finished) car.speed = Math.min(car.speed, 5);

  if (input.pitToggle && ctx.canDrive && ctx.track.inPitZone(car.s)) {
    if (car.inPit) {
      car.inPit = false;
      car.lane = nearestLane(ctx.track, car.lateral);
      car.targetLane = car.lane;
      car.laneT = 0;
      ctx.emit(`${car.name} rejoins the track`, 'info');
    } else {
      car.inPit = true;
      car.laneT = 0;
      ctx.emit(`${car.name} enters the pit lane`, 'info');
    }
  }

  // Carrera-style lane change: hold the button, the car switches at the next
  // lane-change point it passes. One-sided zones only allow one direction.
  if (input.laneChangeHeld && !car.inPit && !ctx.safetyActive && ctx.canDrive
      && car.laneT <= 0 && car.laneCooldown <= 0) {
    const zones = ctx.track.crossedLaneChanges(car.prevS, car.s);
    if (zones.length) {
      let dir = zones[0].dir;
      if (dir === 0) dir = car.lane === 0 ? 1 : -1;
      const target = clamp(car.lane + dir, 0, ctx.track.map.laneCount - 1);
      const occupied = target !== car.lane && ctx.cars.some((other) =>
        other.id !== car.id && !other.deslotted && other.lane === target
        && Math.abs(ctx.track.signedDistance(car.s, other.s)) < PHYSICS.carLength);
      if (target !== car.lane && !occupied) {
        car.targetLane = target;
        car.laneT = 0.001;
        car.laneCooldown = PHYSICS.laneCooldown;
        ctx.emit(`${car.name} switches to lane ${target + 1}`, 'info');
      }
    }
  }

  if (car.laneT > 0) {
    car.laneT += dt / PHYSICS.laneChangeTime;
    if (car.laneT >= 1) {
      car.lane = car.targetLane;
      car.laneT = 0;
    }
  }

  if (car.inPit) {
    car.lateral = ctx.track.pitOffset;
  } else {
    const from = ctx.track.laneOffset(car.lane);
    const to = ctx.track.laneOffset(car.targetLane);
    car.lateral = lerp(from, to, smoothstep(car.laneT));
  }

  // Grip model: wear and bumps reduce the available grip; corner angle and
  // lane changes increase demand. Exceeding it first makes the car slide.
  const demand = gripDemand(ctx.track, car);
  const available = gripAvailable(car);
  const ratio = demand / available;
  if (ratio > 0.82 && !car.inPit) {
    car.slide = clamp(car.slide + (ratio - 0.82) * dt * 3.2, 0, 1);
  } else {
    car.slide = Math.max(0, car.slide - dt * 1.8);
  }
  car.wear = clamp(car.wear + dt * car.speed * 0.000075 + car.slide * dt * 0.006, 0, 1);
  car.gripPenalty = Math.max(0, car.gripPenalty + car.slide * dt * 0.4);

  if ((ratio > 1.2 || (car.slide > 0.72 && ratio > 1.0)) && !car.inPit) {
    deslot(car, ctx, ratio > 1.2 ? 'Too fast for the corner' : 'Lost grip mid-corner');
    return;
  }

  car.prevS = car.s;
  car.s = ctx.track.wrapS(car.s + car.speed * dt);

  if (car.inPit && !ctx.track.inPitZone(car.s) && ctx.track.forwardDistance(ctx.track.pitExitS, car.s) < 3) {
    car.inPit = false;
    car.lane = nearestLane(ctx.track, ctx.track.laneOffset(0));
    car.targetLane = car.lane;
    car.lateral = ctx.track.laneOffset(car.lane);
  }

  const pos = ctx.track.pointAt(car.s, car.lateral);
  car.world = pos;
  const changing = car.laneT > 0.02 && car.laneT < 0.98;
  car.worldAngle = ctx.track.headingAt(car.s) + (changing ? wrapAngle(0.14 * (car.targetLane - car.lane)) : 0);

  resolveContacts(car, ctx);
}

function stepDeslotted(car: CarState, input: CarInput, dt: number, ctx: PhysicsContext): void {
  if (input.dragActive && input.recoverAt) {
    car.world = clampToTable(input.recoverAt);
    car.worldVel = { x: 0, z: 0 };
    car.spin = 0;
    car.dragging = true;
  } else {
    if (car.dragging) attemptRecovery(car, ctx);
    const friction = Math.exp(-1.05 * dt);
    car.worldVel.x *= friction;
    car.worldVel.z *= friction;
    car.world = clampToTable({ x: car.world.x + car.worldVel.x * dt, z: car.world.z + car.worldVel.z * dt });
    car.worldAngle = wrapAngle(car.worldAngle + car.spin * dt);
    car.spin *= Math.exp(-2.2 * dt);
  }
}

/** Explicit recovery used when the pointer is released on a deslotted car. */
export function recoverDeslotted(
  car: CarState,
  track: TrackModel,
  pos: Vec2,
  addPenalty: (car: CarState, seconds: number, reason: string) => void,
  emit: (text: string, kind: GameEvent['kind']) => void,
): boolean {
  if (!car.deslotted) return false;
  car.world = clampToTable(pos);
  car.dragging = false;
  const ctx: PhysicsContext = {
    track, cars: [car], canDrive: true, safetyActive: false, safetySpeed: 0,
    addPenalty, emit, random: Math.random,
  };
  attemptRecovery(car, ctx);
  return !car.deslotted;
}

function attemptRecovery(car: CarState, ctx: PhysicsContext): void {
  car.dragging = false;
  const proj = ctx.track.project(car.world);
  const onPit = ctx.track.inPitZone(proj.s) && Math.abs(proj.lateral - ctx.track.pitOffset) < 3.4;
  const onRoad = Math.abs(proj.lateral) <= ctx.track.map.width / 2 + 1.2;

  if (!onPit && !onRoad) return;

  car.deslotted = false;
  car.s = proj.s;
  car.prevS = proj.s;
  car.speed = 0;
  car.slide = 0;
  car.worldVel = { x: 0, z: 0 };
  car.spin = 0;
  if (onPit) {
    car.inPit = true;
    car.lateral = ctx.track.pitOffset;
    ctx.addPenalty(car, 2, 'Recovered in pit lane');
    ctx.emit(`${car.name} recovered in the pits (+2s)`, 'good');
  } else {
    car.inPit = false;
    car.lane = nearestLane(ctx.track, proj.lateral);
    car.targetLane = car.lane;
    car.laneT = 0;
    car.lateral = ctx.track.laneOffset(car.lane);
    ctx.addPenalty(car, 3, 'Off-track recovery');
    ctx.emit(`${car.name} back on track (+3s)`, 'good');
  }
}

export function deslot(car: CarState, ctx: PhysicsContext, reason: string): void {
  if (car.deslotted) return;
  const sample = ctx.track.sampleAt(car.s);
  const outward = (ctx.random() - 0.5) < 0 ? -1 : 1;
  const pos = ctx.track.pointAt(car.s, car.lateral);
  car.deslotted = true;
  car.dragging = false;
  car.offCount++;
  car.world = pos;
  car.worldVel = {
    x: sample.tangent.x * car.speed * 0.72 + sample.normal.x * car.speed * 0.34 * outward,
    z: sample.tangent.z * car.speed * 0.72 + sample.normal.z * car.speed * 0.34 * outward,
  };
  car.spin = (ctx.random() > 0.5 ? 1 : -1) * (1.6 + ctx.random() * 2.2);
  car.speed = 0;
  car.slide = 1;
  car.laneT = 0;
  car.contactCooldown = 0.5;
  ctx.addPenalty(car, 2, reason);
  ctx.emit(`${car.name} DESLOTTED — ${reason}! Drag the car to the pits.`, 'warn');
}

function resolveContacts(car: CarState, ctx: PhysicsContext): void {
  if (car.contactCooldown > 0) return;
  for (const other of ctx.cars) {
    if (other.id === car.id || other.deslotted || other.finished) continue;
    const ds = Math.abs(ctx.track.signedDistance(car.s, other.s));
    if (ds > PHYSICS.carLength) continue;
    if (Math.abs(car.lateral - other.lateral) > PHYSICS.carWidth) continue;

    const initiator = car.laneT > 0.02 && car.laneT < 0.98 && other.laneT <= 0.02;
    const bothChanging = car.laneT > 0.02 && other.laneT > 0.02;
    const impactSpeed = Math.max(car.speed, other.speed);

    car.speed *= 0.62;
    other.speed *= 0.62;
    car.gripPenalty = 2.6;
    other.gripPenalty = 2.6;
    car.slide = Math.max(car.slide, 0.35);
    other.slide = Math.max(other.slide, 0.35);
    car.contactCooldown = 1.2;
    other.contactCooldown = 1.2;

    if (initiator || bothChanging) {
      ctx.addPenalty(car, 5, 'Unsafe lane change — contact');
      ctx.emit(`${car.name} hits ${other.name} while changing lanes (+5s)`, 'penalty');
      if (impactSpeed > 22) {
        ctx.addPenalty(car, 3, 'Causing a deslot');
        deslot(other, ctx, 'Knocked off by ' + car.name);
      }
    } else {
      ctx.emit(`${car.name} and ${other.name} make contact`, 'warn');
    }
    break;
  }
}

function nearestLane(track: TrackModel, lateral: number): number {
  return clamp(Math.round(lateral / track.laneWidth + (track.map.laneCount - 1) / 2), 0, track.map.laneCount - 1);
}

function clampToTable(p: Vec2): Vec2 {
  return { x: clamp(p.x, -260, 260), z: clamp(p.z, -260, 260) };
}
