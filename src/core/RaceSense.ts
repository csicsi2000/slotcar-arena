import type { TrackModel } from '../track/TrackModel';
import { jointsCrossed } from '../track/joints';
import type { RivalSound, SoundManager } from '../audio/SoundManager';
import { gripRumble } from './Feel';
import type { InputController } from './Input';
import { PHYSICS, stepCleanExit, type CleanExit } from '../physics/CarPhysics';
import type { CarVisual } from './types';

/** How long the picture holds its breath when your car leaves the slot (s). */
export const HIT_STOP = 0.09;
/** Simulation speed during that moment. */
const HIT_STOP_SCALE = 0.08;

/**
 * What the driver hears and feels beyond their own motor: rivals going by,
 * the joints in the track, the crowd, the pad shaking as grip runs out.
 * It only reads the race, so it can never change a result.
 */
export class RaceSense {
  private distances = new Map<number, { d: number; approach: number }>();
  private lastS: number | null = null;
  private wasOff = false;
  private wasFalling = false;
  private lastPosition = 0;
  private stop = 0;
  private secondOff = false;
  private exit: CleanExit = {};

  /** Our car has just left a bend at the limit and pulls harder for it. */
  get cleanExit(): boolean {
    return (this.exit.exitBoost ?? 0) > 0;
  }

  constructor(private sound: SoundManager, private input: InputController) {}

  /** A new session or circuit: nothing carries over. */
  reset(): void {
    this.distances.clear();
    this.lastS = null;
    this.wasOff = this.wasFalling = false;
    this.lastPosition = 0;
    this.stop = 0;
    this.exit = {};
  }

  /** Freeze the moment of a crash for a few frames. */
  hitStop(): void {
    this.stop = HIT_STOP;
  }

  /** Simulation time for a frame that took `dt` real seconds. */
  scale(dt: number): number {
    if (this.stop <= 0) return dt;
    const held = Math.min(dt, this.stop);
    this.stop -= held;
    return held * HIT_STOP_SCALE + (dt - held);
  }

  /** Split screen: player 2 shares the speakers but has a pad of their own. */
  secondDriver(car: CarVisual | undefined): void {
    if (!car) return;
    if (car.deslotted && !this.secondOff) this.input.rumble(1, 1, 260);
    else if (!car.deslotted) this.input.rumble(1, gripRumble(car.gripLoad, car.slide, car.speed), 90);
    this.secondOff = car.deslotted;
  }

  /** Nothing to hear: a menu, a replay, no car. */
  silence(dt: number): void {
    this.sound.setRivals([]);
    this.sound.crowd(0, dt);
    this.lastS = null;
    this.exit = {};
  }

  /** `haptics` is false when nobody is holding the controls (a broadcast). */
  update(dt: number, own: CarVisual, cars: CarVisual[], track: TrackModel, haptics = true): void {
    const at = own.deslotted ? own.world : track.pointAt(own.s, own.lateral);
    // The driver's right: +lateral is their left (see TrackModel normals).
    const n = track.pointAt(own.s, own.lateral - 1);
    const o = track.pointAt(own.s, own.lateral);
    const right = { x: n.x - o.x, z: n.z - o.z };

    const rivals: RivalSound[] = [];
    for (const car of cars) {
      if (car.id === own.id || car.ghost || car.deslotted || car.speed < 1) {
        this.distances.delete(car.id);
        continue;
      }
      const p = track.pointAt(car.s, car.lateral);
      const dx = p.x - at.x;
      const dz = p.z - at.z;
      const d = Math.hypot(dx, dz);
      const was = this.distances.get(car.id);
      const raw = was && dt > 0 ? (was.d - d) / dt : 0;
      const approach = was ? was.approach + (raw - was.approach) * Math.min(1, dt * 14) : 0;
      this.distances.set(car.id, { d, approach });
      rivals.push({ id: car.id, distance: d, approach, speed: car.speed, pan: (dx * right.x + dz * right.z) / Math.max(4, d) });
    }
    this.sound.setRivals(rivals);

    // The stands line the start straight.
    const toLine = Math.min(own.s, track.length - own.s);
    this.sound.crowd(Math.max(0, 1 - toLine / 110), dt);
    if (this.lastPosition > 0 && own.position < this.lastPosition && !own.deslotted) this.sound.cheer(0.45);
    this.lastPosition = own.position;

    if (own.deslotted) this.exit = {};
    else if (stepCleanExit(this.exit, own.inPit || own.scLimit !== undefined ? 0 : own.gripLoad, own.slide, dt)) this.sound.play('boost', 0.45);

    if (own.deslotted) {
      this.lastS = null;
      if (!this.wasOff) {
        this.sound.play('crash');
        this.sound.cheer(0.8);
        if (haptics) this.input.rumble(0, 1, 260);
      } else if (this.wasFalling && !own.falling) {
        this.sound.play('crash', 0.5);
        if (haptics) this.input.rumble(0, 0.8, 140);
      }
    } else {
      if (this.lastS !== null && own.speed > 2 && jointsCrossed(track.length, this.lastS, own.s) > 0) {
        this.sound.joint(own.speed / PHYSICS.maxSpeed);
      }
      this.lastS = own.s;
      if (haptics) this.input.rumble(0, gripRumble(own.gripLoad, own.slide, own.speed), 90);
    }
    this.wasOff = own.deslotted;
    this.wasFalling = own.falling;
  }
}
