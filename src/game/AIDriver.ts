import { emptyInput, type CarInput, type CarState, type Difficulty, type SessionType } from '../core/types';
import { gripAvailable, gripDemand, PHYSICS } from '../physics/CarPhysics';
import type { TrackModel } from '../track/TrackModel';

const SETTINGS: Record<Difficulty, {
  speedFactor: number; reaction: number; aggression: number; mistakeRate: number; laneUse: number;
}> = {
  easy: { speedFactor: 0.70, reaction: 0.42, aggression: 0.15, mistakeRate: 0.055, laneUse: 0.22 },
  medium: { speedFactor: 0.85, reaction: 0.24, aggression: 0.45, mistakeRate: 0.022, laneUse: 0.48 },
  hard: { speedFactor: 0.97, reaction: 0.11, aggression: 0.72, mistakeRate: 0.006, laneUse: 0.72 },
};

/** A simple but credible opponent: it brakes for corners, uses lane-change
 * points, defends its line and occasionally makes a mistake. */
export class AIDriver {
  readonly carId: number;
  readonly difficulty: Difficulty;
  private cfg: typeof SETTINGS.easy;
  private skill: number;
  private wishTimer = 0;
  private thinkTimer = 0;
  private mistakeTimer = 0;
  private targetSpeed = 0;
  /** Seconds left on the current horn blast, and until the next is allowed. */
  private hornTimer = 0;
  private hornCooldown = 3 + Math.random() * 4;

  constructor(carId: number, difficulty: Difficulty) {
    this.carId = carId;
    this.difficulty = difficulty;
    this.cfg = SETTINGS[difficulty];
    this.skill = 0.94 + Math.random() * 0.12;
  }

  /** Session facts the pit strategy needs; a full SessionState satisfies it. */
  update(
    car: CarState,
    track: TrackModel,
    cars: CarState[],
    dt: number,
    session?: { type: SessionType; totalLaps: number },
  ): CarInput {
    const input = emptyInput();
    // Deslotted cars are put back by the marshal automatically.
    if (car.deslotted || car.finished) return input;

    this.thinkTimer -= dt;
    this.wishTimer -= dt;
    this.mistakeTimer -= dt;
    this.hornTimer -= dt;
    this.hornCooldown -= dt;

      if (this.thinkTimer <= 0) {
      this.thinkTimer = this.cfg.reaction;
      const sNow = car.s;
      const s1 = track.wrapS(sNow + car.speed * 0.35);
      const s2 = track.wrapS(sNow + car.speed * 0.72);
      const s3 = track.wrapS(sNow + car.speed * 1.15);
      const corner = Math.min(
        track.cornerSpeedLimit(sNow),
        track.cornerSpeedLimit(s1),
        track.cornerSpeedLimit(s2),
        track.cornerSpeedLimit(s3),
      );
      const wearFactor = 1 - car.wear * PHYSICS.wearGripLoss * 0.5;
      const target = Math.min(PHYSICS.maxSpeed * this.cfg.speedFactor, corner * 0.88 * wearFactor) * this.skill;

      // Back off when following another car closely in the same lane, and wish
      // for a lane change to overtake at the next marker.
      let blocked = false;
      for (const other of cars) {
        if (other.id === car.id || other.deslotted || other.finished) continue;
        const gap = track.forwardDistance(car.s, other.s);
        if (gap > 0 && gap < 12 && Math.abs(car.lateral - other.lateral) < PHYSICS.carWidth) {
          blocked = true;
          if (Math.random() < 0.75 + this.cfg.aggression * 0.25) {
            this.wishTimer = Math.max(this.wishTimer, 1.8);
          }
          // Stuck right behind someone: an impatient toot, now and then.
          if (gap < 7 && this.hornCooldown <= 0 && Math.random() < 0.15 + this.cfg.aggression * 0.35) {
            this.hornTimer = 0.25 + Math.random() * 0.3;
            this.hornCooldown = 6 + Math.random() * 6;
          }
          break;
        }
      }
      this.targetSpeed = blocked ? target * 0.82 : target;

      if (Math.random() < this.cfg.mistakeRate * this.cfg.reaction * 4) {
        this.mistakeTimer = 0.4 + Math.random() * 0.7;
      }
    }

    // A mistake is a brief hesitation, not a permanent change of target.
    // Mutating targetSpeed here would compound on every frame (7-25 times per
    // think tick at 60 fps) and bring the car almost to a standstill.
    const target = this.mistakeTimer > 0 ? this.targetSpeed * 0.55 : this.targetSpeed;

    // The controller sets a voltage (≈ a free-running speed), so hold the
    // throttle near the target speed and add a bit to accelerate toward it.
    if (car.speed > target * 1.04) input.throttle = 0;
    else input.throttle = Math.max(0, Math.min(1, target / PHYSICS.maxSpeed + (target - car.speed) * 0.08));

    // Hard safety net: back off before the grip model would spit the car off.
    if (gripDemand(track, car) > gripAvailable(car) * 0.84) input.throttle = 0;

    // Decide at lane-change markers whether to use this one.
    const zones = track.crossedLaneChanges(car.prevS, car.s);
    if (zones.length && Math.random() < this.cfg.laneUse + this.cfg.aggression * 0.15) {
      this.wishTimer = 1.4;
    }
    input.laneChangeHeld = this.wishTimer > 0;
    input.horn = this.hornTimer > 0;

    // Pit strategy: box for fuel or tyres when the car cannot reach the end of
    // the race without service. The box can be taken from any lane now, so
    // arming the request is all that is needed.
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

  /**
   * True when the car should be boxed: fuel or tyres are past their stop
   * threshold — unless the race can be finished on what is left, in which
   * case there is no reason to stop at all. Without session info (practice,
   * qualifying, tests) the plain thresholds decide.
   */
  private needsService(
    car: CarState,
    track: TrackModel,
    session?: { type: SessionType; totalLaps: number },
  ): boolean {
    let needed = car.fuel < 0.3 || car.wear > 0.65;
    if (needed && session && session.type === 'race' && session.totalLaps > 0) {
      // Distance still to drive, in laps; the finish line is the lap wrap.
      const lapsLeft = Math.max(0, session.totalLaps - car.lap)
        + track.forwardDistance(car.s, 0) / track.length;
      // A tank lasts fuelLaps laps even flat out, so keep a small margin.
      const fuelLasts = car.fuel * PHYSICS.fuelLaps > lapsLeft + 0.15;
      // Grip loss only turns heavy well past the stop threshold.
      const tyresLast = car.wear + lapsLeft * PHYSICS.wearPerLap < 0.8;
      if (fuelLasts && tyresLast) needed = false;
    }
    return needed;
  }
}
