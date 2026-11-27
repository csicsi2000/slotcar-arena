import { emptyInput, type CarInput, type CarState, type Difficulty } from '../core/types';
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

  constructor(carId: number, difficulty: Difficulty) {
    this.carId = carId;
    this.difficulty = difficulty;
    this.cfg = SETTINGS[difficulty];
    this.skill = 0.94 + Math.random() * 0.12;
  }

  update(car: CarState, track: TrackModel, cars: CarState[], dt: number): CarInput {
    const input = emptyInput();
    if (car.deslotted || car.finished) return input;

    this.thinkTimer -= dt;
    this.wishTimer -= dt;
    this.mistakeTimer -= dt;

    if (this.thinkTimer <= 0) {
      this.thinkTimer = this.cfg.reaction;
      const corner = track.cornerSpeedLimit(track.wrapS(car.s + car.speed * 0.55));
      const target = Math.min(PHYSICS.maxSpeed * this.cfg.speedFactor, corner * 0.88) * this.skill;

      // Back off when following another car closely in the same lane.
      let blocked = false;
      for (const other of cars) {
        if (other.id === car.id || other.deslotted || other.finished) continue;
        const gap = track.forwardDistance(car.s, other.s);
        if (gap > 0 && gap < 9 && Math.abs(car.lateral - other.lateral) < PHYSICS.carWidth) {
          blocked = true;
          break;
        }
      }
      this.targetSpeed = blocked ? target * 0.82 : target;

      if (Math.random() < this.cfg.mistakeRate * this.cfg.reaction * 4) {
        this.mistakeTimer = 0.4 + Math.random() * 0.7;
      }
    }

    if (this.mistakeTimer > 0) this.targetSpeed *= 0.55;

    if (car.speed > this.targetSpeed * 0.97) input.throttle = 0;
    else input.throttle = Math.max(0, Math.min(1, 0.3 + (this.targetSpeed - car.speed) * 0.11));

    // Hard safety net: back off before the grip model would spit the car off.
    if (gripDemand(track, car) > gripAvailable(car) * 0.84) input.throttle = 0;

    // Decide at lane-change markers whether to use this one.
    const zones = track.crossedLaneChanges(car.prevS, car.s);
    if (zones.length && Math.random() < this.cfg.laneUse + this.cfg.aggression * 0.15) {
      this.wishTimer = 1.4;
    }
    input.laneChangeHeld = this.wishTimer > 0;

    // Pit when badly worn and inside the pit zone.
    if (car.wear > 0.7 && track.inPitZone(car.s) && !car.inPit && Math.random() < 0.02) {
      input.pitToggle = true;
    }
    return input;
  }
}
