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

  /** Forget everything (map change, leave, reconnect). */
  clear(): void {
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
    if (this.history.length === 0) return null;
    const car = this.build(v, track);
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
      return;
    }
    if (this.suspended || !this.car) {
      this.seed(v, track);
      return;
    }
    const car = this.car;
    // Target: the host's state with our unacknowledged inputs replayed on
    // top. Without an ack (an older host) it is the host state itself.
    const replayed = this.replayFrom(v, track);
    const targetS = replayed && !replayed.deslotted ? replayed.s : v.s;
    const targetSpeed = replayed && !replayed.deslotted ? replayed.speed : v.speed;
    const ds = track.signedDistance(car.s, targetS);
    const worldJump = Math.hypot(v.world.x - car.world.x, v.world.z - car.world.z);
    // Discrete disagreements: the host settled into a lane the ghost never
    // took (a zone crossing the ghost missed), a pit state it never armed,
    // or a plain teleport. Truth replaces the ghost.
    if (Math.abs(ds) > SNAP_S || worldJump > SNAP_S
        || (v.lane !== car.lane && v.lane !== car.targetLane)
        || v.inPit !== car.inPit) {
      this.seed(v, track);
      return;
    }
    // Continuous errors ease out: the host car glides to its true place
    // instead of rubber-banding, and the ease is far faster than any drift
    // the same-physics ghost can accumulate.
    const posA = 1 - Math.exp(-dtRec / S_TAU);
    const spdA = 1 - Math.exp(-dtRec / SPEED_TAU);
    car.s = track.wrapS(car.s + ds * posA);
    car.speed = lerp(car.speed, targetSpeed, spdA);
    // Host-owned scalars the ghost's physics reads but cannot predict.
    car.wear = v.wear;
    car.fuel = v.fuel;
    car.finished = v.finished;
    car.parked = !!v.parked;
    car.pitRequest = v.pitRequest;
    car.pitTimer = v.pitTimer;
    // The tow depends on the other cars, which only the host simulates.
    car.draft = v.draft ?? 0;
    car.tandem = v.tandem ?? 0;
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
    };
    const { track: _t, cars: _c, ...rest } = ctx;
    this.lastCtx = rest;
    if (seq >= 0) {
      this.history.push({ seq, dt, input: { ...input } });
      if (this.history.length > 240) this.history.shift();
    }
    stepCar(car, input, dt, ctx);
    this.keepClearOf(others, track);
    return {
      ...base,
      s: car.s,
      lateral: car.lateral,
      speed: car.speed,
      lane: car.lane,
      inPit: car.inPit,
      deslotted: car.deslotted,
      world: { ...car.world },
      worldY: car.worldY,
      falling: car.falling,
      worldAngle: car.worldAngle,
      ...(car.deslotted ? { roll: car.roll ?? 0, pitch: car.pitch ?? 0 } : {}),
      slide: car.slide,
      gripLoad: car.deslotted ? 0 : gripDemand(track, car) / Math.max(0.001, gripAvailable(car)),
      fuel: car.fuel,
      wear: car.wear,
      pitRequest: car.pitRequest,
      pitTimer: car.pitTimer,
      yawOffset: wrapAngle(car.worldAngle - track.headingAt(car.s)),
    };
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
    car.inPit = v.inPit;
    car.deslotted = false;
    car.world = { ...v.world };
    car.worldY = v.worldY;
    car.worldAngle = v.worldAngle;
    car.wear = v.wear;
    car.fuel = v.fuel;
    car.finished = v.finished;
    car.parked = !!v.parked;
    car.pitRequest = v.pitRequest;
    car.pitTimer = v.pitTimer;
    // The tow depends on the other cars, which only the host simulates.
    car.draft = v.draft ?? 0;
    car.tandem = v.tandem ?? 0;
    car.lap = v.lap;
    car.bestLap = v.bestLap;
    car.lastLap = v.lastLap;
    car.position = v.position;
    // The visual may sit midway through a branch the host started: re-run
    // that branch rather than teleporting its lateral offset.
    car.targetLane = v.inPit && !track.isPitLane(car.lane)
      ? track.pitLane
      : car.lane;
    car.laneT = 0;
    return car;
  }
}
