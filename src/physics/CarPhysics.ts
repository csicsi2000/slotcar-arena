import type { CarInput, CarState, GameEvent, Penalty, Vec2 } from '../core/types';
import { clamp, lerp, smoothstep, wrapAngle } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

export const PHYSICS = {
  maxSpeed: 66,
  acceleration: 26,
  brakeForce: 40,
  /** Lift-off deceleration — real slot cars have no brake, they just coast down. */
  coastDrag: 4.6,
  quadraticDrag: 0.0034,
  pitSpeed: 18,
  laneChangeTime: 0.5,
  laneCooldown: 0.4,
  /** A press is remembered briefly so it is never lost between two frames. */
  laneWishTime: 0.4,
  /** Footprint is kept close to the (upscaled) visual car so contacts look right. */
  carLength: 4.2,
  carWidth: 1.9,
  /** Base grip in g before wear and bumps are applied. Magnet-downforce cars
   * hook up hard, so the ceiling is deliberately high — deslotting should be
   * the exception, not the routine. Raising this raises the deslot threshold,
   * letting cars carry more speed through corners. Keep in sync with the
   * default grip in TrackModel.cornerSpeedLimit (HUD warnings and AI targets). */
  grip: 3.6,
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
    laneWish: 0,
    laneDir: 1,
    mergeCooldown: 0,
    recoverGrace: 0,
    lateral,
    inPit: track.isPitLane(lane),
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
    deslotTime: 0,
    offCount: 0,
  };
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
  const corner = car.speed * car.speed * kNow / 9.81;
  const entryAngle = Math.abs(kAhead - kNow) * car.speed * 0.22;
  const changing = car.laneT > 0.02 && car.laneT < 0.98;
  const laneDistance = track.laneDistance(car.lane, car.targetLane);
  const laneChange = changing
    ? (laneDistance / PHYSICS.laneChangeTime) / 9.81 * (car.inPit ? 0.7 : 1)
    : 0;
  return corner + entryAngle + laneChange;
}

export function gripAvailable(car: CarState): number {
  return PHYSICS.grip
    * (1 - clamp(car.wear, 0, 1) * 0.2)
    * (1 - clamp(car.gripPenalty * 0.22, 0, 0.6));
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

function startLaneChange(
  car: CarState,
  targetLane: number,
  ctx: PhysicsContext,
): boolean {
  if (targetLane === car.lane || car.laneT > 0.02) return false;
  if (laneOccupied(car, targetLane, ctx)) return false;
  car.targetLane = targetLane;
  car.laneT = 0.001;
  car.laneCooldown = PHYSICS.laneCooldown;
  const track = ctx.track;
  if (track.isPitLane(targetLane)) ctx.emit(`${car.name} turns into the box lane`, 'info');
  else if (track.isPitLane(car.lane)) ctx.emit(`${car.name} merges out of the box lane`, 'good');
  else ctx.emit(`${car.name} switches to lane ${targetLane + 1}`, 'info');
  return true;
}

/** Pick a destination lane for a lane-change zone (pit lane included). */
function chooseTargetLane(
  car: CarState,
  zoneDir: -1 | 0 | 1,
  allowPit: boolean,
  ctx: PhysicsContext,
): number | null {
  const track = ctx.track;
  const pit = track.pitLane;
  const edge = track.roadEdgeLane;

  // From the pit lane, the only neighbouring lane is the outer road lane.
  if (car.lane === pit) return edge;

  let dir: number = zoneDir;
  if (dir === 0) {
    dir = car.laneDir;
    if ((dir === 1 && car.lane === edge) || (dir === -1 && car.lane === 0)) dir = -dir;
  }
  // Outward from the edge of the road leads into the pit lane in the pit zone.
  if (dir === 1 && car.lane === edge && allowPit) return pit;
  const target = clamp(car.lane + dir, 0, edge);
  return target === car.lane ? null : target;
}

/** Main authoritative physics step for one car. */
export function stepCar(car: CarState, input: CarInput, dt: number, ctx: PhysicsContext): void {
  const track = ctx.track;
  const pit = track.pitLane;
  const edge = track.roadEdgeLane;

  car.contactCooldown = Math.max(0, car.contactCooldown - dt);
  car.laneCooldown = Math.max(0, car.laneCooldown - dt);
  car.gripPenalty = Math.max(0, car.gripPenalty - dt);
  car.mergeCooldown = Math.max(0, car.mergeCooldown - dt);
  car.recoverGrace = Math.max(0, car.recoverGrace - dt);
  // Keep a held or briefly tapped button alive until the next marker.
  if (input.laneChangeHeld) car.laneWish = PHYSICS.laneWishTime;
  else car.laneWish = Math.max(0, car.laneWish - dt);

  if (car.deslotted) {
    stepDeslotted(car, input, dt, ctx);
    return;
  }

  // Finished cars coast but no longer accumulate a race time, otherwise every
  // finisher ends up with the same total and classification is decided by
  // insertion order instead of the order they crossed the line.
  if (!car.finished) car.totalTime += ctx.canDrive ? dt : 0;

  if (ctx.canDrive && !car.finished) {
    car.speed += PHYSICS.acceleration * clamp(input.throttle, 0, 1) * dt;
    if (input.brake) car.speed -= PHYSICS.brakeForce * dt;
  }

  // No brake required: lifting off produces strong, speed-dependent deceleration.
  car.speed -= (PHYSICS.coastDrag + PHYSICS.quadraticDrag * car.speed * car.speed) * dt;

  if (car.lane === pit || car.targetLane === pit) car.speed = Math.min(car.speed, PHYSICS.pitSpeed);
  if (ctx.safetyActive) car.speed = Math.min(car.speed, ctx.safetySpeed);
  car.speed = clamp(car.speed, 0, PHYSICS.maxSpeed);
  if (car.finished) car.speed = Math.min(car.speed, 5);

  // Explicit pit request (P / gamepad B) works anywhere in the pit zone and
  // treats the box lane exactly like another lane — no teleporting.
  if (input.pitToggle && ctx.canDrive && !car.finished && car.laneT <= 0) {
    if (car.lane === pit) {
      startLaneChange(car, edge, ctx);
    } else if (track.inPitZone(car.s)) {
      startLaneChange(car, pit, ctx);
    }
  }

  const oldS = car.s;
  car.prevS = oldS;
  car.s = track.wrapS(oldS + car.speed * dt);

  // At the end of the pit lane the car merges back into the road by itself.
  // If another car is alongside, it queues at the pit speed limit and retries.
  if (car.lane === pit && car.laneT <= 0 && !track.inPitZone(car.s)) {
    // Retry every frame until the road lane is clear instead of giving up
    // after the first few metres and silently teleporting the car out.
    if (!startLaneChange(car, edge, ctx)
        && track.forwardDistance(track.pitExitS, car.s) > 45) {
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
  // only allow one direction. The pit lane is reachable from the outer lane.
  if (car.laneWish > 0 && car.laneT <= 0 && car.laneCooldown <= 0
      && ctx.canDrive && !ctx.safetyActive && !car.finished) {
    const zones = track.crossedLaneChanges(oldS, car.s);
    for (const zone of zones) {
      const allowPit = track.isPitLane(car.lane)
        || (track.inPitZone(car.s) && zone.dir !== -1);
      const target = chooseTargetLane(car, zone.dir, allowPit, ctx);
      if (target === null) continue;
      const started = startLaneChange(car, target, ctx);
      if (started && zone.dir === 0 && car.lane !== pit && target !== pit) {
        car.laneDir = target > car.lane ? -1 : 1;
      }
      if (started) break;
    }
  }

  if (car.laneT > 0) {
    car.laneT += dt / PHYSICS.laneChangeTime;
    if (car.laneT >= 1) {
      car.lane = car.targetLane;
      car.laneT = 0;
      car.laneCooldown = Math.max(car.laneCooldown, 0.12);
    }
  }

  car.inPit = car.lane === pit || car.targetLane === pit;
  car.lateral = lerp(track.laneOffset(car.lane), track.laneOffset(car.targetLane), smoothstep(car.laneT));

  // Grip model: wear and bumps reduce the available grip; corner angle and
  // lane changes increase demand. Exceeding it first makes the car slide.
  const demand = gripDemand(track, car);
  const available = gripAvailable(car);
  const ratio = demand / available;
  if (ratio > 0.9 && !car.inPit) {
    car.slide = clamp(car.slide + (ratio - 0.9) * dt * 2.6, 0, 1);
  } else {
    car.slide = Math.max(0, car.slide - dt * 2.4);
  }
  if (car.lane === pit && track.inPitZone(car.s)) {
    // The box lane services the car: fresh tyres restore grip.
    car.wear = Math.max(0, car.wear - dt * 0.25);
  }
  car.wear = clamp(car.wear + dt * car.speed * 0.000075 + car.slide * dt * 0.006, 0, 1);
  car.gripPenalty = Math.max(0, car.gripPenalty + car.slide * dt * 0.4);

  if ((ratio > 1.45 || (car.slide > 0.8 && ratio > 1.12)) && !car.inPit) {
    deslot(car, ctx, ratio > 1.45 ? 'Too fast for the corner' : 'Lost grip mid-corner');
    return;
  }

  const pos = track.pointAt(car.s, car.lateral);
  car.world = pos;
  const changing = car.laneT > 0.02 && car.laneT < 0.98;
  const crossAngle = changing
    ? Math.atan2(track.laneDistance(car.lane, car.targetLane) / PHYSICS.laneChangeTime, Math.max(6, car.speed))
    : 0;
  car.worldAngle = track.headingAt(car.s) + (changing ? crossAngle * Math.sign(car.targetLane - car.lane) : 0);
}

/**
 * Resolve car-to-car interaction once per simulation frame, after every car
 * has moved. A car may never overtake another car in the same lane: the
 * trailing car is held one car-length behind and matches the leader's speed.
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
      trailer.s = track.wrapS(trailer.s - overlap);
      // Do not touch prevS: overwriting it here would erase a genuine start-line
      // crossing in the same frame (checkLap already rejects false laps using
      // forwardDistance).
      trailer.speed = Math.min(trailer.speed, leader.speed);
      trailer.world = track.pointAt(trailer.s, trailer.lateral);
      trailer.worldAngle = track.headingAt(trailer.s);

      if (trailer.contactCooldown > 0 || leader.contactCooldown > 0) continue;
      const unsafeChange = (trailer.laneT > 0.02 && trailer.laneT < 0.98)
        || (leader.laneT > 0.02 && leader.laneT < 0.98);
      const impactSpeed = Math.max(trailer.speed, leader.speed);
      trailer.speed *= 0.7;
      leader.speed *= 0.85;
      trailer.gripPenalty = 2.4;
      leader.gripPenalty = 1.4;
      trailer.slide = Math.max(trailer.slide, 0.3);
      leader.slide = Math.max(leader.slide, 0.2);
      trailer.contactCooldown = 1.2;
      leader.contactCooldown = 0.8;

      if (unsafeChange && impactSpeed > 5) {
        ctx.addPenalty(trailer, 5, 'Unsafe lane change — contact');
        ctx.emit(`${trailer.name} hits ${leader.name} while changing lanes (+5s)`, 'penalty');
        if (impactSpeed > 34) deslot(leader, ctx, `Knocked off by ${trailer.name}`);
      } else if (impactSpeed > 26) {
        ctx.emit(`${trailer.name} bumps ${leader.name}`, 'warn');
      }
    }
  }
}

function stepDeslotted(car: CarState, input: CarInput, dt: number, ctx: PhysicsContext): void {
  car.deslotTime += dt;
  if (input.dragActive && input.recoverAt) {
    car.world = clampToTable(input.recoverAt);
    car.worldVel = { x: 0, z: 0 };
    car.spin = 0;
    car.dragging = true;
  } else {
    if (car.dragging) attemptRecovery(car, ctx);
    if (!car.deslotted) return;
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
  const track = ctx.track;
  const proj = track.project(car.world);
  const onPit = track.inPitZone(proj.s) && Math.abs(proj.lateral - track.pitOffset) < 3.4;
  const onRoad = Math.abs(proj.lateral) <= track.map.width / 2 + 1.2;

  if (!onPit && !onRoad) return;

  car.deslotted = false;
  car.deslotTime = 0;
  car.s = proj.s;
  car.prevS = proj.s;
  car.speed = 0;
  car.slide = 0;
  car.laneWish = 0;
  car.laneT = 0;
  car.laneCooldown = 0.5;
  car.recoverGrace = 0.5;
  car.worldVel = { x: 0, z: 0 };
  car.spin = 0;
  if (onPit) {
    car.lane = track.pitLane;
    car.targetLane = track.pitLane;
    car.inPit = true;
    car.lateral = track.pitOffset;
    ctx.addPenalty(car, 2, 'Recovered in the pit lane');
    ctx.emit(`${car.name} recovered in the pits (+2s)`, 'good');
  } else {
    // On-road recovery must stay on the road: nearestLane() can otherwise pick
    // the pit lane for a lateral near the outside edge even outside the pits.
    car.lane = Math.min(nearestLane(track, proj.lateral), track.roadEdgeLane);
    car.targetLane = car.lane;
    car.inPit = false;
    car.lateral = track.laneOffset(car.lane);
    ctx.addPenalty(car, 3, 'Off-track recovery');
    ctx.emit(`${car.name} back on track (+3s)`, 'good');
  }
  car.world = track.pointAt(car.s, car.lateral);
}

export function deslot(car: CarState, ctx: PhysicsContext, reason: string): void {
  if (car.deslotted) return;
  const track = ctx.track;
  const sample = track.sampleAt(car.s);
  const outward = (ctx.random() - 0.5) < 0 ? -1 : 1;
  const pos = track.pointAt(car.s, car.lateral);
  car.deslotted = true;
  car.deslotTime = 0;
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
  car.targetLane = car.lane;
  car.contactCooldown = 0.5;
  ctx.addPenalty(car, 2, reason);
  ctx.emit(`${car.name} DESLOTTED — ${reason}! Drag the car to the pits.`, 'warn');
}

function nearestLane(track: TrackModel, lateral: number): number {
  const edge = track.roadEdgeLane;
  if (lateral > track.laneOffset(edge) + track.laneWidth * 0.6) return track.pitLane;
  return clamp(Math.round(lateral / track.laneWidth + (track.map.laneCount - 1) / 2), 0, edge);
}

/**
 * Snap an arbitrary world position to the closest point on the rail network.
 * Used by the one-tap RESLOT button: the car rejoins on the nearest lane (or
 * the pit lane when it is close to the pits) instead of needing a drag.
 */
export function nearestTrackPosition(track: TrackModel, pos: Vec2): Vec2 {
  const proj = track.project(pos);
  const onPit = track.inPitZone(proj.s) && Math.abs(proj.lateral - track.pitOffset) < 3.4;
  if (onPit) return track.pointAt(proj.s, track.pitOffset);
  const lane = clamp(nearestLane(track, proj.lateral), 0, track.roadEdgeLane);
  return track.pointAt(proj.s, track.laneOffset(lane));
}

function clampToTable(p: Vec2): Vec2 {
  return { x: clamp(p.x, -260, 260), z: clamp(p.z, -260, 260) };
}
