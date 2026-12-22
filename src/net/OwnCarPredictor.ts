import type { CarInput, CarState, CarVisual, RaceSnapshot } from '../core/types';
import { clamp, lerp, wrapAngle } from '../core/types';
import {
  PHYSICS, createCar, gripAvailable, gripDemand, laneYaw, stepCar, type PhysicsContext,
} from '../physics/CarPhysics';
import type { TrackModel } from '../track/TrackModel';
import { JOKER_STOP_TIME, SAFETY_PACE } from '../game/RaceManager';

/** Prediction error beyond which host truth replaces the ghost outright
 * (teleports, marshal respawns, grid resets, hard contact shoves). */
const SNAP_S = 5;
/** Time constant over which continuous position error eases to host truth. */
const S_TAU = 0.3;
/** Faster blend for speed, so a blocked or bumped car matches the host's
 * pace before position error can grow to the snap threshold. */
const SPEED_TAU = 0.15;
/** A snapshot older than this pauses prediction: without fresh host truth
 * the ghost would drift while the host itself is stalled (menu, hiccup). */
const STALE_AFTER = 0.5;
/** Time constant over which a correction the ghost adopted outright (a
 * replayed host state, a lane branch it missed) fades from the drawn car,
 * so the physics jumps but the picture glides. */
const VIS_TAU = 0.1;
/** Drawn-position offsets below this are dropped. */
const VIS_EPS = 1e-4;

/**
 * Client-side prediction for the guest's own car.
 *
 * The guest's input needs a round trip through the host's simulation before
 * a plain snapshot buffer would show it, so the guest's own car would answer
 * the throttle a few hundred milliseconds late. Instead the guest runs the
 * very same `stepCar` physics locally, at full frame rate, with the live
 * local input — so the car answers immediately, exactly like the host
 * player's. The host stays the sole authority: every arriving snapshot is
 * folded back into the ghost (`reconcile`), where small errors ease out
 * smoothly and discrete disagreements (a lane the ghost never took, a
 * deslot, a teleport) re-seed it outright.
 *
 * The deslotted free-body flight and the marshal's reslot stay host-only:
 * `CarVisual` carries no velocity for that regime, so while the host says
 * the car is off track the interpolated snapshot view renders it instead,
 * and prediction re-seeds from the authoritative position at reslot.
 */
export class OwnCarPredictor {
  private car: CarState | null = null;
  /** True while the host says the car is off track (see class comment). */
  private suspended = false;
  /** Local arrival time (seconds) of the last reconciled snapshot. */
  private lastReconcile = 0;
  /** Inputs the ghost stepped with, tagged with the sequence number of the
   * input message that carries them to the host. Those the host has not
   * acknowledged yet are replayed on top of each snapshot. */
  private history: { seq: number; dt: number; input: CarInput }[] = [];
  /** The session context of the last predicted frame, for replays. */
  private lastCtx: Omit<PhysicsContext, 'track' | 'cars'> | null = null;
  /** Drawn-minus-physics offsets along the lap and across it. A correction
   * moves the physics ghost at once and parks the jump here, where it fades
   * over VIS_TAU: the guest never sees its car snap back or flick across
   * lanes, yet keeps predicting from the corrected state. */
  private visS = 0;
  private visLat = 0;

  /** Forget everything (map change, leave, reconnect). */
  clear(): void {
    this.visS = 0;
    this.visLat = 0;
    this.car = null;
    this.suspended = false;
    this.lastReconcile = 0;
    this.history = [];
    this.lastCtx = null;
  }

  /** Unacknowledged frames waiting on the host (for tests and the overlay). */
  get pendingFrames(): number { return this.history.length; }

  /**
   * Re-run the frames the host has not seen yet on top of its newest state,
   * so the ghost is corrected toward where the host *will* have the car once
   * those inputs land, not toward where it was a round trip ago.
   */
  private replayFrom(v: CarVisual, track: TrackModel): CarState | null {
    const ack = v.ack;
    if (ack === undefined || !this.lastCtx) return null;
    this.history = this.history.filter((h) => h.seq > ack);
    // Nothing pending: the host's state already is the whole truth.
    const car = this.build(v, track);
    if (this.history.length === 0) return car;
    const ctx: PhysicsContext = { ...this.lastCtx, track, cars: [car] };
    for (const frame of this.history) stepCar(car, frame.input, frame.dt, ctx);
    return car;
  }

  /**
   * Fold the newest authoritative visual for this car into the ghost.
   * Called on every snapshot arrival.
   */
  reconcile(v: CarVisual, track: TrackModel, atWallMs: number): void {
    const at = atWallMs / 1000;
    // Reconcile calls land ~one snapshot apart; ease factors are sized from
    // the actual gap so a slow feed converges at the same rate.
    const dtRec = this.car ? clamp(at - this.lastReconcile, 0.001, 0.2) : 0.033;
    this.lastReconcile = at;
    if (v.deslotted) {
      this.suspended = true;
      this.visS = 0;
      this.visLat = 0;
      return;
    }
    // Target: the host's state with our unacknowledged inputs replayed on
    // top — where the host will have the car once those inputs land.
    const replayed = this.replayFrom(v, track);
    const target = replayed && !replayed.deslotted ? replayed : null;
    if (this.suspended || !this.car) {
      // Fresh seed (first sight, reslot): truth outright, no glide.
      this.car = target ?? this.build(v, track);
      this.suspended = false;
      this.visS = 0;
      this.visLat = 0;
      return;
    }
    const car = this.car;
    if (target) {
      // The clean-exit boost is not sent: the prediction keeps its own count.
      target.cleanHold = car.cleanHold;
      target.exitBoost = car.exitBoost;
      // Same physics, same inputs: the replayed state is the best estimate
      // there is, discrete lane state included. Adopt it, and keep the drawn
      // car where it was by parking the difference in the visual offsets.
      const ds = track.signedDistance(car.s, target.s);
      if (Math.abs(ds) > SNAP_S) {
        // A teleport (marshal, grid reset): no glide across the track.
        this.car = target;
        this.visS = 0;
        this.visLat = 0;
        return;
      }
      this.visS -= ds;
      this.visLat += car.lateral - target.lateral;
      this.clampVisual();
      this.car = target;
      return;
    }
    // An older host without input acks: ease toward its (round-trip stale)
    // state instead.
    const ds = track.signedDistance(car.s, v.s);
    const worldJump = Math.hypot(v.world.x - car.world.x, v.world.z - car.world.z);
    if (Math.abs(ds) > SNAP_S || worldJump > SNAP_S) {
      this.seed(v, track);
      this.visS = 0;
      this.visLat = 0;
      return;
    }
    // Discrete disagreements: the host settled into a lane the ghost never
    // took (a zone crossing the ghost missed) or a pit state it never armed.
    // Truth replaces the ghost, but the drawn car glides across.
    if ((v.lane !== car.lane && v.lane !== car.targetLane) || v.inPit !== car.inPit) {
      const lateral = car.lateral;
      this.seed(v, track);
      this.car!.s = car.s;
      this.car!.speed = car.speed;
      this.visLat += lateral - this.car!.lateral;
      this.clampVisual();
      return;
    }
    // Continuous errors ease out: the host car glides to its true place
    // instead of rubber-banding.
    const posA = 1 - Math.exp(-dtRec / S_TAU);
    const spdA = 1 - Math.exp(-dtRec / SPEED_TAU);
    car.s = track.wrapS(car.s + ds * posA);
    car.speed = lerp(car.speed, v.speed, spdA);
    this.copyHostOwned(car, v);
  }

  /** Keep the visual offsets bounded: a large one is a teleport anyway. */
  private clampVisual(): void {
    if (Math.abs(this.visS) > SNAP_S) this.visS = 0;
    if (Math.abs(this.visLat) > 2 * PHYSICS.carWidth + 4) this.visLat = 0;
  }

  /** Host-owned scalars the ghost's physics reads but cannot predict. */
  private copyHostOwned(car: CarState, v: CarVisual): void {
    car.wear = v.wear;
    car.fuel = v.fuel;
    car.finished = v.finished;
    car.parked = !!v.parked;
    car.pitRequest = v.pitRequest;
    car.pitTimer = v.pitTimer;
    // The tow depends on the other cars, which only the host simulates.
    car.draft = v.draft ?? 0;
    car.tandem = v.tandem ?? 0;
    // The safety-car train's limit depends on the whole queue: host-owned.
    if (v.scLimit !== undefined) {
      car.scLimit = v.scLimit;
      car.scRole = v.scRole;
    } else {
      delete car.scLimit;
      delete car.scRole;
    }
    car.tyreTemp = v.tyreTemp ?? 1;
    // Push-to-pass: the budget and the DRS eligibility are the host's. The
    // ghost spends the budget with the inputs it replays, like the host will.
    if (v.boostLeft !== undefined) car.boostLeft = v.boostLeft;
    else delete car.boostLeft;
    car.drsArmed = !!v.drsArmed;
    car.lap = v.lap;
    car.bestLap = v.bestLap;
    car.lastLap = v.lastLap;
    car.position = v.position;
  }

  /**
   * Advance the ghost one frame from live input and return its visual, or
   * null when the snapshot view must render this car instead (not seeded,
   * suspended off track, or starved of snapshots).
   */
  update(
    dt: number, input: CarInput, snap: RaceSnapshot, track: TrackModel, nowWallMs: number,
    others: readonly CarVisual[] = snap.cars, seq = -1,
  ): CarVisual | null {
    const car = this.car;
    if (!car || this.suspended) return null;
    if (nowWallMs / 1000 - this.lastReconcile > STALE_AFTER) return null;
    const base = snap.cars.find((c) => c.id === car.id);
    if (!base) return null;
    // Gate prediction exactly like the host's simulation loop: cars roll
    // only once a session is running (creeping at the race lights is legal
    // and jumps the start just the same).
    const session = snap.session;
    const canDrive = session.phase === 'running'
      || (session.phase === 'countdown' && session.type === 'race');
    const ctx: PhysicsContext = {
      track,
      // Contacts stay host-owned: the ghost shares the road only with
      // itself, and any resulting disagreement is reconciled away.
      cars: [car],
      canDrive,
      safetyActive: snap.safety.active,
      safetySpeed: SAFETY_PACE,
      addPenalty: () => {},
      emit: () => {},
      random: Math.random,
      consumption: session.consumption ?? 1,
      ...(session.joker ? { pitStopTime: JOKER_STOP_TIME } : {}),
      ...(session.phase === 'running' && session.pushToPass ? { pushToPass: session.pushToPass } : {}),
    };
    const { track: _t, cars: _c, ...rest } = ctx;
    this.lastCtx = rest;
    if (seq >= 0) {
      this.history.push({ seq, dt, input: { ...input } });
      if (this.history.length > 240) this.history.shift();
    }
    stepCar(car, input, dt, ctx);
    this.keepClearOf(others, track);
    // Fade the parked correction out of the drawn car.
    const fade = Math.exp(-Math.max(0, dt) / VIS_TAU);
    this.visS *= fade;
    this.visLat *= fade;
    if (Math.abs(this.visS) < VIS_EPS) this.visS = 0;
    if (Math.abs(this.visLat) < VIS_EPS) this.visLat = 0;
    // Drawn ahead of the physics car must still never sink into the car
    // it follows.
    if (this.visS > 0) this.visS = Math.min(this.visS, this.roomAhead(others, track));
    const offset = !car.deslotted && (this.visS !== 0 || this.visLat !== 0);
    const drawnS = offset ? track.wrapS(car.s + this.visS) : car.s;
    const drawnLat = offset ? car.lateral + this.visLat : car.lateral;
    // The lateral glide leans the nose into its direction of travel, like a
    // branch would; the fade rate gives its sideways speed.
    const latVel = offset ? -this.visLat / VIS_TAU : 0;
    const extraYaw = offset && car.speed > 0.5 ? Math.atan2(latVel, Math.max(car.speed, 4)) * 0.5 : 0;
    const worldAngle = car.worldAngle + extraYaw;
    return {
      ...base,
      s: drawnS,
      lateral: drawnLat,
      speed: car.speed,
      lane: car.lane,
      targetLane: car.targetLane,
      laneT: car.laneT,
      inPit: car.inPit,
      deslotted: car.deslotted,
      world: offset ? track.pointAt(drawnS, drawnLat) : { ...car.world },
      worldY: car.worldY,
      falling: car.falling,
      worldAngle,
      ...(car.deslotted ? { roll: car.roll ?? 0, pitch: car.pitch ?? 0 } : {}),
      slide: car.slide,
      gripLoad: car.deslotted ? 0 : gripDemand(track, car) / Math.max(0.001, gripAvailable(car)),
      fuel: car.fuel,
      wear: car.wear,
      pitRequest: car.pitRequest,
      pitTimer: car.pitTimer,
      ...(car.boostLeft !== undefined ? { boostLeft: car.boostLeft } : {}),
      ...(base.drsArmed !== undefined ? { drsArmed: !!car.drsArmed } : {}),
      push: car.push,
      yawOffset: wrapAngle(worldAngle - track.headingAt(drawnS)),
    };
  }

  /** How far the drawn car may sit ahead of the physics ghost before it
   * would overlap the car it follows. */
  private roomAhead(others: readonly CarVisual[], track: TrackModel): number {
    const car = this.car!;
    let room = Infinity;
    for (const other of others) {
      if (other.id === car.id || other.deslotted || other.finished || other.ghost) continue;
      if (Math.abs(other.lateral - (car.lateral + this.visLat)) > PHYSICS.carWidth) continue;
      const gap = track.forwardDistance(car.s, other.s);
      if (gap < PHYSICS.carLength * 3) room = Math.min(room, Math.max(0, gap - PHYSICS.carLength));
    }
    return room;
  }

  /**
   * Contacts are host-owned, so on its own the ghost would drive straight
   * through the cars around it until the host's correction caught up — and
   * those cars are drawn from the interpolation buffer, a little in the past,
   * so a car being followed closely shows up nearer than it really is. Hold
   * the ghost bumper-to-bumper against the cars exactly as they are drawn,
   * like the host's own contact rule (`resolveCarContacts`): never closer
   * than one car length to a car in the same lane.
   */
  private keepClearOf(others: readonly CarVisual[], track: TrackModel): void {
    const car = this.car;
    if (!car || car.deslotted || car.finished) return;
    let moved = false;
    // The car ahead wins: never drive into it. A car behind that overlaps
    // (it is pushing us) nudges the ghost forward, unless that would put it
    // into the car ahead.
    let aheadLimit = Infinity;
    for (const other of others) {
      if (other.id === car.id || other.deslotted || other.finished || other.ghost) continue;
      if (Math.abs(other.lateral - car.lateral) > PHYSICS.carWidth) continue;
      const gap = track.forwardDistance(car.s, other.s);
      if (gap < PHYSICS.carLength) {
        aheadLimit = Math.min(aheadLimit, gap);
        if (car.speed > other.speed) car.speed = other.speed;
      }
    }
    if (aheadLimit < PHYSICS.carLength) {
      car.s = track.wrapS(car.s - (PHYSICS.carLength - aheadLimit));
      moved = true;
    } else {
      for (const other of others) {
        if (other.id === car.id || other.deslotted || other.finished || other.ghost) continue;
        if (Math.abs(other.lateral - car.lateral) > PHYSICS.carWidth) continue;
        const gap = track.forwardDistance(other.s, car.s);
        if (gap < PHYSICS.carLength) {
          car.s = track.wrapS(car.s + (PHYSICS.carLength - gap));
          if (car.speed < other.speed) car.speed = other.speed;
          moved = true;
        }
      }
    }
    if (!moved) return;
    car.world = track.pointAt(car.s, car.lateral);
    car.worldAngle = track.headingAt(car.s) + laneYaw(track, car);
  }

  /** Replace the ghost with the authoritative visual, aligned in every
   * field the ghost's physics continues from. */
  private seed(v: CarVisual, track: TrackModel): void {
    this.car = this.build(v, track);
    this.suspended = false;
  }

  /** A physics car aligned with an authoritative visual. */
  private build(v: CarVisual, track: TrackModel): CarState {
    const car = createCar(v.id, v.name, v.colorIndex, track, v.s, v.lane, false, v.design, v.setup);
    car.s = track.wrapS(v.s);
    car.prevS = car.s;
    car.speed = v.speed;
    car.lateral = v.lateral;
    // A slide costs speed and drive, so the replay has to start from it.
    car.slide = v.slide;
    car.inPit = v.inPit;
    car.deslotted = false;
    car.world = { ...v.world };
    car.worldY = v.worldY;
    car.worldAngle = v.worldAngle;
    this.copyHostOwned(car, v);
    const validLane = (lane: number | undefined): lane is number => lane !== undefined
      && Number.isFinite(track.laneOffset(lane));
    if (validLane(v.targetLane) && v.laneT !== undefined) {
      // Resume the branch exactly where the host has it, instead of
      // restarting it (which would flick the car back across).
      car.targetLane = v.targetLane;
      car.laneT = v.targetLane === v.lane ? 0 : clamp(v.laneT, 0, 0.999);
      car.laneCooldown = v.laneCooldown ?? 0;
      car.laneWish = v.laneWish ?? 0;
      car.laneLatch = !!v.laneLatch;
      car.serviced = !!v.serviced;
    } else {
      // An older host: the visual may sit midway through a branch it
      // started; re-run that branch rather than teleporting its lateral.
      car.targetLane = v.inPit && !track.isPitLane(car.lane)
        ? track.pitLane
        : car.lane;
      car.laneT = 0;
    }
    return car;
  }
}
