import type { CarInput, CarState, GameEvent, Penalty, Vec2 } from '../core/types';
import { clamp, lerp, smoothstep, wrapAngle } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

export const PHYSICS = {
  maxSpeed: 48,
  acceleration: 15.5,
  brakeForce: 34,
  coastDrag: 2.0,
  quadraticDrag: 0.0055,
  pitSpeed: 16,
  laneChangeTime: 0.5,
  laneCooldown: 0.65,
  carLength: 4.2,
  carWidth: 1.55,
  grip: 1.55,
  deslotMargin: 1.04,
  warningRatio: 0.9,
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
    totalTime: 0,
    penalties: [],
    finished: false,
    finishTime: 0,
    position: id + 1,
    dragging: false,
    contactCooldown: 0,
  };
}

export function penaltyTime(car: CarState): number {
  return car.penalties.reduce((sum, p: Penalty) => sum + p.seconds, 0);
}

/** Main authoritative physics step for one car. */
export function stepCar(car: CarState, input: CarInput, dt: number, ctx: PhysicsContext): void {
  car.contactCooldown = Math.max(0, car.contactCooldown - dt);
  car.laneCooldown = Math.max(0, car.laneCooldown - dt);

  if (car.deslotted) {
    stepDeslotted(car, input, dt, ctx);
    return;
  }

  car.totalTime += ctx.canDrive ? dt : 0;

  if (ctx.canDrive && !car.finished) {
    if (input.throttle) car.speed += PHYSICS.acceleration * dt;
    if (input.brake) car.speed -= PHYSICS.brakeForce * dt;
  }

  // Natural drag so lifting off actually slows the car down.
  car.speed -= (PHYSICS.coastDrag + PHYSICS.quadraticDrag * car.speed * car.speed) * dt;

  if (car.inPit) car.speed = Math.min(car.speed, PHYSICS.pitSpeed);
  if (ctx.safetyActive) car.speed = Math.min(car.speed, ctx.safetySpeed);
  car.speed = clamp(car.speed, 0, PHYSICS.maxSpeed);
  if (car.finished) car.speed = Math.min(car.speed, 6);

  // Pit entry / exit toggle.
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

  // Lane changes are locked while the safety car is out or in the pits.
  if (input.laneDelta !== 0 && !car.inPit && !ctx.safetyActive && ctx.canDrive && car.laneT <= 0 && car.laneCooldown <= 0) {
    const target = clamp(car.lane + input.laneDelta, 0, ctx.track.map.laneCount - 1);
    if (target !== car.lane) {
      car.targetLane = target;
      car.laneT = 0.001;
      car.laneCooldown = PHYSICS.laneCooldown;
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

  // Corner grip check with a short look-ahead.
  const lookAhead = ctx.track.wrapS(car.s + car.speed * 0.16);
  const limit = ctx.track.cornerSpeedLimit(lookAhead, PHYSICS.grip);
  const changingLane = car.laneT > 0.02 && car.laneT < 0.98;
  if (car.speed > limit * PHYSICS.deslotMargin || (changingLane && car.speed > limit * 0.96)) {
    deslot(car, ctx, 'Overspeed in corner');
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
  car.worldAngle = ctx.track.headingAt(car.s) + (changingLane ? wrapAngle(0.12 * (car.targetLane - car.lane)) : 0);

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
  const onPit = ctx.track.inPitZone(proj.s) && Math.abs(proj.lateral - ctx.track.pitOffset) < 3.2;
  const onRoad = Math.abs(proj.lateral) <= ctx.track.map.width / 2 + 1.2;

  if (!onPit && !onRoad) return; // dropped in the grass: still deslotted

  car.deslotted = false;
  car.s = proj.s;
  car.prevS = proj.s;
  car.speed = 0;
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
  car.world = pos;
  car.worldVel = {
    x: sample.tangent.x * car.speed * 0.72 + sample.normal.x * car.speed * 0.32 * outward,
    z: sample.tangent.z * car.speed * 0.72 + sample.normal.z * car.speed * 0.32 * outward,
  };
  car.spin = (ctx.random() > 0.5 ? 1 : -1) * (1.6 + ctx.random() * 2.2);
  car.speed = 0;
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

    car.speed *= 0.55;
    other.speed *= 0.55;
    car.contactCooldown = 1.2;
    other.contactCooldown = 1.2;

    if (initiator || bothChanging) {
      ctx.addPenalty(car, 5, 'Unsafe lane change — contact');
      ctx.emit(`${car.name} hits ${other.name} while changing lanes (+5s)`, 'penalty');
      if (impactSpeed > 24) {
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
