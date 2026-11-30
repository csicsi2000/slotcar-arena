import type { CarVisual, RaceSnapshot, SafetyCarState } from '../core/types';
import { clamp, lerp, wrapAngle } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

/** Arrivals further apart than this are host pauses or stalls, not cadence. */
const MAX_TRACKED_GAP = 0.4;
/** History retained beyond the render delay, so brackets always exist. */
const KEEP_SECONDS = 0.6;
const MIN_DELAY = 0.05;
const MAX_DELAY = 0.25;
/**
 * Two snapshots further apart than this are a teleport (marshal respawn,
 * grid reset, session restart) and must be snapped across, not interpolated.
 */
const SNAP_DISTANCE = 25;

interface Entry {
  /** performance.now() at arrival, in seconds. */
  at: number;
  cars: CarVisual[];
  safety: SafetyCarState;
}

/**
 * Guest-side rendering buffer that turns the host's periodic snapshots into
 * smooth motion.
 *
 * Chasing the newest snapshot (dead reckoning plus a fixed-rate exponential
 * correction) wobbles: each arrival shifts the target by a full snapshot's
 * travel, and the correction only half-settles before the next arrival lands
 * — a permanent velocity sawtooth that network jitter turns into stutter.
 * The classic remedy is to render slightly in the past, on a clock driven by
 * the guest's own frame time, and interpolate between the two snapshots that
 * bracket that moment. Arrival jitter then only changes *which* pair is used,
 * never the smooth advance of the render clock.
 *
 * The buffer delay is sized from the observed arrival cadence: 1.5 snapshot
 * periods plus three deviations, clamped to [MIN_DELAY, MAX_DELAY]. When
 * arrivals stall (host menu open, connection hiccup) the newest state is held
 * — the simulation itself is frozen in those cases, so inventing motion would
 * be wrong.
 */
export class SnapshotBuffer {
  private entries: Entry[] = [];
  private primed = false;
  private lastArrival = 0;
  private ewmaInterval = -1;
  private ewmaDev = 0;
  private delay = 0.08;

  /** Store one received snapshot with its local arrival time. */
  push(snapshot: RaceSnapshot, atWallMs: number): void {
    const at = atWallMs / 1000;
    const interval = this.primed ? at - this.lastArrival : -1;
    this.primed = true;
    this.lastArrival = at;
    // A gap longer than any real send period says nothing about the cadence.
    if (interval > 0 && interval < MAX_TRACKED_GAP) {
      this.ewmaInterval = this.ewmaInterval < 0
        ? interval
        : this.ewmaInterval * 0.85 + interval * 0.15;
      this.ewmaDev = this.ewmaDev * 0.85 + Math.abs(interval - this.ewmaInterval) * 0.15;
      this.delay = clamp(this.ewmaInterval * 1.5 + this.ewmaDev * 3 + 0.02, MIN_DELAY, MAX_DELAY);
    }
    this.entries.push({ at, cars: snapshot.cars, safety: snapshot.safety });
    // Keep a window comfortably larger than the largest render delay.
    const cutoff = at - KEEP_SECONDS;
    while (this.entries.length > 2 && this.entries[0].at < cutoff) this.entries.shift();
  }

  /** Drop all history (new track, leave, reconnect). */
  clear(): void {
    this.entries = [];
    this.primed = false;
    this.lastArrival = 0;
    this.ewmaInterval = -1;
    this.ewmaDev = 0;
    this.delay = 0.08;
  }

  /** Current render delay in seconds; sized from measured arrival cadence. */
  get currentDelay(): number {
    return this.delay;
  }

  /**
   * Visual state for the frame whose wall time is `nowWallMs`: the newest
   * state held (starved), the oldest clamped to (warming up), or a
   * wrap-aware interpolation between the bracketing snapshots.
   */
  sample(nowWallMs: number, track: TrackModel): { cars: CarVisual[]; safety: SafetyCarState } | null {
    const entries = this.entries;
    if (entries.length === 0) return null;
    const last = entries[entries.length - 1];
    const renderAt = nowWallMs / 1000 - this.delay;
    if (renderAt >= last.at) return { cars: last.cars, safety: last.safety };
    if (renderAt <= entries[0].at) return { cars: entries[0].cars, safety: entries[0].safety };
    for (let i = entries.length - 1; i > 0; i--) {
      const a = entries[i - 1];
      const b = entries[i];
      if (renderAt >= a.at && renderAt <= b.at) {
        const span = b.at - a.at;
        const f = span > 1e-4 ? (renderAt - a.at) / span : 1;
        return {
          cars: this.lerpCars(a.cars, b.cars, f, track),
          safety: this.lerpSafety(a.safety, b.safety, f, track),
        };
      }
    }
    return { cars: last.cars, safety: last.safety };
  }

  /**
   * Continuous fields interpolate; discrete ones (lane, lap, deslotted,
   * names, lap lists…) come from the newer snapshot. Positions are lerped the
   * short way around the loop, and a jump beyond SNAP_DISTANCE is treated as
   * a teleport. `world` is continuous in the host sim even while slotted, so
   * deslot transitions stay smooth through the same path.
   */
  private lerpCars(a: CarVisual[], b: CarVisual[], f: number, track: TrackModel): CarVisual[] {
    return b.map((bv) => {
      const av = a.find((c) => c.id === bv.id);
      if (!av) return bv;
      const ds = track.signedDistance(av.s, bv.s);
      const worldJump = Math.hypot(bv.world.x - av.world.x, bv.world.z - av.world.z);
      if (Math.abs(ds) > SNAP_DISTANCE || worldJump > SNAP_DISTANCE) return bv;
      return {
        ...bv,
        s: track.wrapS(av.s + ds * f),
        lateral: lerp(av.lateral, bv.lateral, f),
        speed: lerp(av.speed, bv.speed, f),
        slide: lerp(av.slide, bv.slide, f),
        gripLoad: lerp(av.gripLoad, bv.gripLoad, f),
        pitTimer: lerp(av.pitTimer, bv.pitTimer, f),
        worldY: lerp(av.worldY, bv.worldY, f),
        worldAngle: av.worldAngle + wrapAngle(bv.worldAngle - av.worldAngle) * f,
        yawOffset: av.yawOffset + wrapAngle(bv.yawOffset - av.yawOffset) * f,
        world: {
          x: lerp(av.world.x, bv.world.x, f),
          z: lerp(av.world.z, bv.world.z, f),
        },
      };
    });
  }

  private lerpSafety(a: SafetyCarState, b: SafetyCarState, f: number, track: TrackModel): SafetyCarState {
    const ds = track.signedDistance(a.s, b.s);
    if (Math.abs(ds) > SNAP_DISTANCE) return b;
    return {
      ...b,
      s: track.wrapS(a.s + ds * f),
      lateral: lerp(a.lateral, b.lateral, f),
      speed: lerp(a.speed, b.speed, f),
    };
  }
}
